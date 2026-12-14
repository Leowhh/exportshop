import crypto from "node:crypto"
import {
  normalizeMajorCurrencyAmount,
  requiresExplicitMarketingOptIn,
  type InquiryChannel,
  type SalesMode,
} from "@exportshop/tenant-config"
import { PlatformError } from "./errors.js"
import {
  ExternalOperationLedger,
  providerIdentity,
  type ExternalOperationAdapter,
} from "./external-operation.js"
import { canonicalizeJson, deriveExternalIdempotencyKey } from "./idempotency.js"
import { OutboxService } from "./inbox-outbox.js"
import type { RefundPaymentRequest } from "./payment-webhooks.js"
import { BusinessLockManager } from "./locks.js"
import { applyMonotonicTransition } from "./state-machine.js"

// ============================================================================
// 1. Sales Mode Inheritance & Catalog Action Derivation (PRD Section 5.1)
// ============================================================================

const VALID_MODES = new Set<SalesMode>([
  "online_purchase",
  "inquiry",
  "waitlist",
  "showcase_only",
])

export function resolveEffectiveSalesMode(input: {
  productSalesMode?: string | null
  categoryDefaultSalesModels?: ReadonlyArray<string | null | undefined>
  hasValidPrice?: boolean
}): {
  configuredMode: SalesMode
  effectiveMode: SalesMode
  allowedActions: Array<"add_to_cart" | "inquire" | "join_waitlist">
} {
  let configured: SalesMode | null = null
  const pMode = input.productSalesMode?.trim().toLowerCase() as SalesMode | undefined
  if (pMode && VALID_MODES.has(pMode)) {
    configured = pMode
  } else if (input.categoryDefaultSalesModels?.length) {
    for (const cm of input.categoryDefaultSalesModels) {
      const cleaned = cm?.trim().toLowerCase() as SalesMode | undefined
      if (cleaned && VALID_MODES.has(cleaned)) {
        configured = cleaned
        break
      }
    }
  }

  const baseMode: SalesMode = configured ?? "online_purchase"

  // Unpriced online_purchase products degrade safely to inquiry instead of crashing checkout
  if (baseMode === "online_purchase" && input.hasValidPrice === false) {
    return {
      configuredMode: baseMode,
      effectiveMode: "inquiry",
      allowedActions: ["inquire"],
    }
  }

  switch (baseMode) {
    case "online_purchase":
      return {
        configuredMode: baseMode,
        effectiveMode: "online_purchase",
        allowedActions: ["add_to_cart"],
      }
    case "inquiry":
      return {
        configuredMode: baseMode,
        effectiveMode: "inquiry",
        allowedActions: ["inquire"],
      }
    case "waitlist":
      return {
        configuredMode: baseMode,
        effectiveMode: "waitlist",
        allowedActions: ["join_waitlist"],
      }
    case "showcase_only":
      return {
        configuredMode: baseMode,
        effectiveMode: "showcase_only",
        allowedActions: [],
      }
  }
}

// ============================================================================
// 2. Immutable Order Snapshot Service (Scenario N-08)
// ============================================================================

export interface OrderSnapshot {
  readonly orderId: string
  readonly cartId: string
  readonly locale: string
  readonly salesModeSnapshot: SalesMode
  readonly channelRef: string | null
  readonly currencyCode: string
  readonly totalAmount: number
  readonly items: ReadonlyArray<{
    variantId: string
    sku: string
    title: string
    quantity: number
    unitPrice: number
  }>
  readonly shippingAddress: Readonly<Record<string, unknown>>
  readonly billingAddress: Readonly<Record<string, unknown>>
  readonly createdAt: string
}

export class ImmutableOrderSnapshotStore {
  private readonly byOrderId = new Map<string, OrderSnapshot>()

  writeOnce(snapshot: OrderSnapshot): OrderSnapshot {
    if (this.byOrderId.has(snapshot.orderId)) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Order snapshot for "${snapshot.orderId}" already exists and is permanently read-only (N-08).`,
        409
      )
    }
    const frozen = Object.freeze({
      ...snapshot,
      items: Object.freeze(snapshot.items.map((it) => Object.freeze({ ...it }))),
      shippingAddress: Object.freeze({ ...snapshot.shippingAddress }),
      billingAddress: Object.freeze({ ...snapshot.billingAddress }),
    })
    this.byOrderId.set(snapshot.orderId, frozen)
    return frozen
  }

  get(orderId: string): OrderSnapshot | undefined {
    return this.byOrderId.get(orderId)
  }
}

// ============================================================================
// 3. Unified Cart Completion `completeCartOnce` (P-03, P-04, P-05, P-06, I-02, I-04)
// ============================================================================

export interface CompleteCartState {
  cartId: string
  email: string
  customerId?: string | null
  locale: string
  currencyCode: string
  currentCartTotal: number
  lockedPaymentSnapshotAmount: number
  items: Array<{
    variantId: string
    sku: string
    title: string
    quantity: number
    unitPrice: number
    salesMode: SalesMode
    isPublished: boolean
    availableInventory: number
  }>
  shippingAddress: Record<string, unknown>
  billingAddress: Record<string, unknown>
}

export interface CompletedOrderRecord {
  orderId: string
  cartId: string
  winningPaymentRef: string
  /** Provider identity for the winning payment; absent in legacy records. */
  winningPaymentProvider?: string
  /** How the winning PayPal order relationship was established. */
  winningOrderRelationshipSource?: "webhook" | "lookup"
  email: string
  customerId: string | null
  currencyCode: string
  totalAmount: number
  platformStatus: "confirmed" | "payment_received_pending_review" | "manual_hold"
  snapshot: OrderSnapshot
}

export type CompleteCartOutcome =
  | {
      type: "order"
      order: CompletedOrderRecord
      replayed: boolean
      duplicatePaymentAutoRefunded?: boolean
      duplicatePaymentManualReviewQueued?: boolean
      duplicatePaymentRefundPending?: boolean
      unresolvedRelationship?: boolean
    }
  | {
      type: "paid_pending_resolution"
      resolution: "auto_refunded" | "manual_review_queued" | "refund_pending" | "refund_failed"
      reason:
        | "AMOUNT_MISMATCH"
        | "INSUFFICIENT_INVENTORY"
        | "PRODUCT_UNAVAILABLE"
        | "PROVIDER_REFUND_RECEIVED"
        | "UNVERIFIED_REFUND_RELATIONSHIP"
      refundRef?: string | null
    }

type PendingResolutionReason = Extract<
  CompleteCartOutcome,
  { type: "paid_pending_resolution" }
>["reason"]

export interface PaymentAnomalyRecord {
  cartId: string
  paymentProvider?: string
  paymentRef: string
  reason: string
  resolution: string
}

interface PaymentDisposition {
  cartId: string
  paymentProvider: string
  paymentRef: string
  refundTarget: string
  paidAmount: number
  paidCurrency: string
  reason: string
  resolution: "auto_refunded" | "manual_review_queued" | "refund_pending"
  refundRecordId: string | null
  refundRef: string | null
  /** Two historical refund intents collapsed into one payment group. */
  refundIntentConflict?: boolean
  /** A provider refund signal must stop automatic refund even after alias merges. */
  externalRefundObserved?: boolean
  /** Every observed blocking reason survives subsequent alias merges. */
  blockingReasons?: string[]
  /** Immutable first executable refund intent, retained across alias merges. */
  firstRefundIntent?: RefundIntent
  /** All distinct known intents, including conflicting ones, for manual recovery. */
  refundIntents?: RefundIntent[]
  /** Provider-side refund resources observed for this payment group. */
  observedRefundTargets?: string[]
}

interface RefundIntent {
  refundRecordId: string
  refundTarget: string
  paidAmount: number
  paidCurrency: string
  reason: string
  /** Process-local observation order; replaced by durable timestamps in PG. */
  observedOrder?: number
}

export type ExternalRefundRegistration =
  | { outcome: "recorded"; resolution: "auto_refunded" | "manual_review_queued" }
  | { outcome: "deferred"; reason: string }

export interface PaymentRelationshipReview {
  paymentProvider: string
  paymentRef: string
  cartId: string | null
  reason: string
  status: "open" | "resolved"
  refundObserved?: boolean
}

type RefundAdapter = ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }>

function refundIntentFromDisposition(
  disposition: PaymentDisposition
): RefundIntent | null {
  if (!disposition.refundRecordId) return null
  return {
    refundRecordId: disposition.refundRecordId,
    refundTarget: disposition.refundTarget,
    paidAmount: disposition.paidAmount,
    paidCurrency: disposition.paidCurrency,
    reason: disposition.reason,
    observedOrder: disposition.firstRefundIntent?.refundRecordId === disposition.refundRecordId
      ? disposition.firstRefundIntent.observedOrder
      : disposition.refundIntents?.find(
        (intent) => intent.refundRecordId === disposition.refundRecordId
      )?.observedOrder,
  }
}

function collectRefundIntents(
  disposition: PaymentDisposition
): RefundIntent[] {
  const collected = [
    ...(disposition.refundIntents ?? []),
    ...(disposition.firstRefundIntent ? [disposition.firstRefundIntent] : []),
  ]
  const current = refundIntentFromDisposition(disposition)
  if (current) collected.push(current)
  const unique = new Map<string, RefundIntent>()
  for (const intent of collected) {
    const previous = unique.get(intent.refundRecordId)
    if (!previous || (previous.observedOrder === undefined && intent.observedOrder !== undefined)) {
      unique.set(intent.refundRecordId, intent)
    }
  }
  return [...unique.values()]
}

function isP06Reason(
  reason: string
): reason is "AMOUNT_MISMATCH" | "INSUFFICIENT_INVENTORY" | "PRODUCT_UNAVAILABLE" {
  return (
    reason === "AMOUNT_MISMATCH" ||
    reason === "INSUFFICIENT_INVENTORY" ||
    reason === "PRODUCT_UNAVAILABLE"
  )
}

export class CartCompletionOrchestrator {
  private readonly ordersByCartId = new Map<string, CompletedOrderRecord>()
  private readonly ordersById = new Map<string, CompletedOrderRecord>()
  private readonly pendingPaidAnomalies: PaymentAnomalyRecord[] = []
  private readonly paymentDispositions = new Map<string, PaymentDisposition>()
  private readonly ordersByPaymentGroup = new Map<string, CompletedOrderRecord>()
  private readonly frozenCarts = new Map<string, Map<string, string>>()
  private readonly relationshipReviews = new Map<string, PaymentRelationshipReview>()
  private readonly paymentAliases = new Map<string, string>()
  private readonly cartInventoryClaims = new Map<string, string>()
  private readonly paymentInventoryClaims = new Map<string, string>()
  private readonly externalRefundSignals = new Map<
    string,
    { paymentProvider: string; paymentRef: string; refundTarget: string }
  >()
  /** Distinct provider refund resources observed after a group was resolved. */
  private readonly reviewedRefundTargets = new Map<string, Set<string>>()
  /** Payment-group stop for cart/inventory evidence that must be reconciled. */
  private readonly inventoryReconciliationBlocks = new Map<string, Set<string>>()
  private readonly notificationEligibleOrders = new Set<string>()
  private refundObservationSequence = 0
  private readonly inventoryOperations = new Map<
    string,
    {
      operationKey: string
      status: "in_flight" | "deducted" | "unknown"
      itemHash: string
    }
  >()

  constructor(
    private readonly locks: BusinessLockManager,
    private readonly snapshots: ImmutableOrderSnapshotStore,
    private readonly outbox: OutboxService,
    private readonly externalLedger: ExternalOperationLedger
  ) {}

  getOrderById(orderId: string): CompletedOrderRecord | undefined {
    return this.ordersById.get(orderId)
  }

  getOrderByCartId(cartId: string): CompletedOrderRecord | undefined {
    return this.ordersByCartId.get(cartId)
  }

  listOrdersByEmail(email: string): CompletedOrderRecord[] {
    const target = email.trim().toLowerCase()
    return [...this.ordersById.values()].filter(
      (o) => o.email.trim().toLowerCase() === target
    )
  }

  assignCustomerToOrder(orderId: string, customerId: string): void {
    const order = this.ordersById.get(orderId)
    if (order) {
      order.customerId = customerId
    }
  }

  getAnomalies() {
    return [...this.pendingPaidAnomalies]
  }

  getRelationshipReviews() {
    return [...this.relationshipReviews.values()].map((item) => ({ ...item }))
  }

  getInventoryOperationStatus(cartId: string, provider: string, paymentRef: string) {
    void provider
    void paymentRef
    const operationKey = this.inventoryOperationKey(cartId)
    const operation = this.inventoryOperations.get(operationKey)
    return operation ? { ...operation } : null
  }

  private inventoryOperationKey(cartId: string): string {
    return crypto
      .createHash("sha256")
      .update(`inventory.deduct:${cartId}`)
      .digest("hex")
  }

  private cartItemHash(cart: CompleteCartState): string {
    return crypto
      .createHash("sha256")
      .update(canonicalizeJson({
        cartId: cart.cartId,
        email: cart.email,
        customerId: cart.customerId ?? null,
        locale: cart.locale,
        currency: cart.currencyCode.toLowerCase(),
        currentCartTotal: cart.currentCartTotal,
        lockedPaymentSnapshotAmount: cart.lockedPaymentSnapshotAmount,
        items: [...cart.items]
          .map((item) => ({
            variantId: item.variantId,
            sku: item.sku,
            title: item.title,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            salesMode: item.salesMode,
            isPublished: item.isPublished,
          }))
          .sort((left, right) => left.variantId.localeCompare(right.variantId)),
        shippingAddress: cart.shippingAddress,
        billingAddress: cart.billingAddress,
      }))
      .digest("hex")
  }

  /**
   * Explicit reconciliation for an ambiguous inventory response. Never called
   * automatically by webhook replay; a PostgreSQL inventory ledger must enforce
   * the same operation key and expose the same recovery workflow.
   */
  async reconcileInventoryOperation(input: {
    cartId: string
    provider: string
    paymentRef: string
    outcome: "deducted" | "not_deducted"
  }): Promise<void> {
    const provider = providerIdentity(input.provider)
    const initialRef = this.resolvePaymentGroup(provider, input.paymentRef)
    const observed = this.inventoryOperations.get(
      this.inventoryOperationKey(input.cartId)
    )
    if (observed && observed.status !== "unknown") {
      throw new PlatformError(
        observed.status === "in_flight"
          ? "REQUEST_IN_PROGRESS"
          : "IDEMPOTENCY_CONFLICT",
        `Inventory operation is "${observed.status}", not unknown; reconciliation cannot discard it.`,
        409
      )
    }
    await this.locks.withLocks(
      [
        `cart:${input.cartId}`,
        this.paymentStateLock(provider),
        `payment:${this.paymentSignalKey(provider, initialRef)}`,
      ],
      async () => {
        const paymentRef = this.resolvePaymentGroup(provider, input.paymentRef)
        this.assertNoInventoryInFlight(provider, input.paymentRef, paymentRef, input.cartId)
        const operation = this.inventoryOperations.get(
          this.inventoryOperationKey(input.cartId)
        )
        if (!operation) {
          throw new PlatformError(
            "IDEMPOTENCY_CONFLICT",
            "Inventory operation was not found for reconciliation.",
            404
          )
        }
        if (operation.status !== "unknown") {
          throw new PlatformError(
            operation.status === "in_flight"
              ? "REQUEST_IN_PROGRESS"
              : "IDEMPOTENCY_CONFLICT",
            `Inventory operation is "${operation.status}", not unknown; reconciliation cannot discard it.`,
            operation.status === "in_flight" ? 409 : 409
          )
        }
        if (input.outcome === "deducted") {
          operation.status = "deducted"
        } else {
          this.inventoryOperations.delete(operation.operationKey)
        }
      }
    )
  }

  /**
   * Rebuilds in-memory replay/global-payment indexes from committed orders.
   * The future PostgreSQL repository must call this during worker startup;
   * this method does not itself load or migrate historical rows.
   */
  restoreCompletedOrder(order: CompletedOrderRecord): void {
    if (this.ordersById.has(order.orderId)) return
    const existingForCart = this.ordersByCartId.get(order.cartId)
    if (existingForCart && existingForCart.orderId !== order.orderId) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Cart "${order.cartId}" already has a different completed order.`,
        409
      )
    }
    const provider = providerIdentity(
      order.winningPaymentProvider ?? order.snapshot.channelRef
    )
    const paymentRef = this.resolvePaymentGroup(provider, order.winningPaymentRef)
    order.winningPaymentRef = paymentRef
    const paymentKey = this.paymentSignalKey(provider, paymentRef)
    const existingForPayment = this.ordersByPaymentGroup.get(paymentKey)
    if (existingForPayment && existingForPayment.orderId !== order.orderId) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Payment group "${provider}/${paymentRef}" is already claimed by another order.`,
        409
      )
    }
    this.ordersById.set(order.orderId, order)
    this.ordersByCartId.set(order.cartId, order)
    this.ordersByPaymentGroup.set(paymentKey, order)
    this.holdOrderForInventoryReconciliation(provider, paymentRef, order)
  }

  async recordUnverifiedPaymentRelationship(input: {
    paymentProvider: string
    paymentRef: string
    cartId?: string | null
    reason: string
    refundObserved?: boolean
  }): Promise<void> {
    const paymentProvider = providerIdentity(input.paymentProvider)
    const paymentRef = input.paymentRef.trim() || "unknown"
    const cartId = input.cartId?.trim() || null
    const key = `${this.paymentSignalKey(paymentProvider, paymentRef)}::${cartId ?? "*"}`
    await this.locks.withLocks(
      [
        ...(cartId ? [`cart:${cartId}`] : []),
        this.paymentStateLock(paymentProvider),
        `payment:${this.paymentSignalKey(paymentProvider, paymentRef)}`,
      ],
      async () => {
        this.assertNoInventoryInFlight(paymentProvider, paymentRef, paymentRef, cartId ?? undefined)
        const existingReview = this.relationshipReviews.get(key)
        this.relationshipReviews.set(key, {
          paymentProvider,
          paymentRef,
          cartId,
          reason: input.reason,
          status: "open",
          refundObserved: input.refundObserved === true || existingReview?.refundObserved === true,
        })
        // Relationship reviews are matched by payment identity at completion;
        // they must not freeze unrelated payments on the same cart.
      }
    )
  }

  hasUnresolvedRefundRelationship(input: {
    provider: string
    cartId: string | null
    paymentRef: string
    relatedResourceRef?: string | null
  }): boolean {
    const identity = providerIdentity(input.provider)
    const group = this.resolvePaymentGroup(identity, input.paymentRef)
    for (const review of this.relationshipReviews.values()) {
      if (
        review.paymentProvider !== identity ||
        review.status !== "open" ||
        !review.refundObserved
      ) {
        continue
      }
      if (
        input.relatedResourceRef &&
        review.paymentRef === input.relatedResourceRef
      ) {
        return true
      }
      if (this.resolvePaymentGroup(identity, review.paymentRef) === group) {
        return true
      }
    }
    return false
  }

  private releaseCartReviewHold(cartId: string | null, reviewKey: string): void {
    if (!cartId) return
    const holds = this.frozenCarts.get(cartId)
    holds?.delete(reviewKey)
    if (holds?.size === 0) this.frozenCarts.delete(cartId)
  }

  private resolveRelationshipReview(
    provider: string,
    paymentRef: string,
    expectedCartId: string | null
  ): void {
    for (const [reviewKey, review] of this.relationshipReviews) {
      if (
        review.paymentProvider !== provider ||
        review.paymentRef !== paymentRef ||
        review.status !== "open"
      ) {
        continue
      }
      if (review.cartId && review.cartId !== expectedCartId) {
        continue
      }
      review.status = "resolved"
      this.releaseCartReviewHold(review.cartId, reviewKey)
    }
  }

  private dispositionKey(cartId: string, provider: string, paymentRef: string): string {
    void cartId
    return this.paymentSignalKey(provider, paymentRef)
  }

  private paymentSignalKey(provider: string, paymentRef: string): string {
    return `${provider}::${paymentRef}`
  }

  private blockInventoryReconciliation(
    provider: string,
    paymentRef: string,
    cartId: string
  ): void {
    const canonicalRef = this.resolvePaymentGroup(provider, paymentRef)
    const key = this.paymentSignalKey(provider, canonicalRef)
    const cartIds = this.inventoryReconciliationBlocks.get(key) ?? new Set<string>()
    cartIds.add(cartId)
    this.inventoryReconciliationBlocks.set(key, cartIds)
    this.upsertAnomaly({
      cartId,
      paymentProvider: provider,
      paymentRef: canonicalRef,
      reason: "CART_CHANGED_AFTER_INVENTORY_DEDUCTION",
      resolution: "manual_review_queued",
    })
    const order = this.ordersByPaymentGroup.get(key)
    if (order) {
      order.platformStatus = "manual_hold"
      this.upsertAnomaly({
        cartId: order.cartId,
        paymentProvider: provider,
        paymentRef: canonicalRef,
        reason: "CART_CHANGED_AFTER_INVENTORY_DEDUCTION",
        resolution: "manual_review_queued",
      })
    }
  }

  private holdOrderForInventoryReconciliation(
    provider: string,
    paymentRef: string,
    order: CompletedOrderRecord | undefined
  ): void {
    if (!order) return
    const canonicalRef = this.resolvePaymentGroup(provider, paymentRef)
    if (!this.inventoryReconciliationBlocks.has(
      this.paymentSignalKey(provider, canonicalRef)
    )) return
    order.platformStatus = "manual_hold"
    this.upsertAnomaly({
      cartId: order.cartId,
      paymentProvider: provider,
      paymentRef: canonicalRef,
      reason: "CART_CHANGED_AFTER_INVENTORY_DEDUCTION",
      resolution: "manual_review_queued",
    })
  }

  private assertInventoryReconciled(
    provider: string,
    paymentRef: string,
    cartId: string
  ): void {
    const canonicalRef = this.resolvePaymentGroup(provider, paymentRef)
    const cartIds = this.inventoryReconciliationBlocks.get(
      this.paymentSignalKey(provider, canonicalRef)
    )
    if (!cartIds) return
    cartIds.add(cartId)
    this.upsertAnomaly({
      cartId,
      paymentProvider: provider,
      paymentRef: canonicalRef,
      reason: "CART_CHANGED_AFTER_INVENTORY_DEDUCTION",
      resolution: "manual_review_queued",
    })
    throw new PlatformError(
      "IDEMPOTENCY_CONFLICT",
      `Cart/inventory evidence for "${provider}/${canonicalRef}" requires manual reconciliation (affected carts: ${[...cartIds].join(", ")}); no retry may deduct inventory or create an order.`,
      409
    )
  }

  private paymentStateLock(provider: string): string {
    // Serializes in-memory alias migration with completion and refund-signal
    // critical sections. This is not a substitute for Redis/PG cross-instance locks.
    return `payment:000_canonical_state:${providerIdentity(provider)}`
  }

  /** Bind a provider operation/charge ID to its verified checkout/order group. */
  async bindPaymentAlias(
    provider: string,
    alias: string | null | undefined,
    groupRef: string,
    cartId?: string | null
  ): Promise<boolean> {
    if (!alias?.trim() || !groupRef.trim()) return true
    const identity = providerIdentity(provider)
    const aliasRef = alias.trim()
    const requestedTarget = groupRef.trim()
    const initialTarget = this.resolvePaymentGroup(identity, requestedTarget)
    const keys = [
      ...(cartId?.trim() ? [`cart:${cartId.trim()}`] : []),
      this.paymentStateLock(identity),
      `payment:${this.paymentSignalKey(identity, aliasRef)}`,
      `payment:${this.paymentSignalKey(identity, initialTarget)}`,
    ]
    return this.locks.withLocks(keys, async () => {
      // The provider state lock is acquired before this point. Re-resolve after
      // waiting so a ch->mid->final chain never migrates to a stale midpoint.
      const target = this.resolvePaymentGroup(identity, requestedTarget)
      this.assertNoInventoryInFlight(identity, aliasRef, target)
      const key = this.paymentSignalKey(identity, aliasRef)
      const existing = this.paymentAliases.get(key)
      if (
        existing &&
        existing !== aliasRef &&
        this.resolvePaymentGroup(identity, existing) !== target
      ) {
        const existingTarget = this.resolvePaymentGroup(identity, existing)
        this.holdPaymentRelationshipConflict(identity, [existingTarget, target], aliasRef)
        return false
      }
      if (this.wouldCreateAliasCycle(identity, aliasRef, target)) {
        throw new PlatformError(
          "IDEMPOTENCY_CONFLICT",
          `Refusing cyclic payment alias "${aliasRef}" -> "${target}".`,
          409
        )
      }
      try {
        this.assertCanMigratePaymentGroup(identity, aliasRef, target)
      } catch (error) {
        if (error instanceof PlatformError && error.code === "IDEMPOTENCY_CONFLICT") {
          const sourceGroup = this.resolvePaymentGroup(identity, aliasRef)
          this.holdPaymentRelationshipConflict(identity, [sourceGroup, target], aliasRef)
        }
        throw error
      }
      if (aliasRef !== target) this.paymentAliases.set(key, target)
      this.migratePaymentGroup(identity, aliasRef, target)
      for (const review of this.relationshipReviews.values()) {
        if (
          review.paymentProvider === identity &&
          review.paymentRef === aliasRef &&
          review.refundObserved
        ) {
          this.holdOrderForExternalRefund(identity, target, aliasRef)
        }
      }
      const migratedSignal = this.externalRefundSignals.get(
        this.paymentSignalKey(identity, target)
      )
      if (migratedSignal) {
        this.holdOrderForExternalRefund(
          identity,
          target,
          migratedSignal.refundTarget
        )
      }
      this.resolveRelationshipReview(identity, aliasRef, cartId ?? null)
      this.resolveRelationshipReview(identity, target, cartId ?? null)
      return true
    })
  }

  private assertNoInventoryInFlight(
    provider: string,
    aliasRef: string,
    target: string,
    cartId?: string
  ): void {
    const refs = new Set([aliasRef, target])
    for (const [key] of this.paymentInventoryClaims) {
      const separator = key.indexOf("::")
      if (separator < 0 || key.slice(0, separator) !== provider) continue
      const claimedRef = key.slice(separator + 2)
      if (
        claimedRef === aliasRef ||
        claimedRef === target ||
        this.resolvePaymentGroup(provider, claimedRef) === target
      ) {
        refs.add(claimedRef)
      }
    }
    const blockedByPayment = [...refs].some(
      (ref) => this.paymentInventoryClaims.has(this.paymentSignalKey(provider, ref))
    )
    if (blockedByPayment || (cartId && this.cartInventoryClaims.has(cartId))) {
      throw new PlatformError(
        "REQUEST_IN_PROGRESS",
        `Inventory completion is in progress for "${provider}/${target}"; retry after order commit.`,
        409
      )
    }
  }

  private wouldCreateAliasCycle(provider: string, aliasRef: string, target: string): boolean {
    if (aliasRef === target) return false
    let current = target
    const seen = new Set<string>()
    while (current && !seen.has(current)) {
      if (current === aliasRef) return true
      seen.add(current)
      current = this.paymentAliases.get(this.paymentSignalKey(provider, current)) ?? ""
    }
    return current === aliasRef || seen.has(current)
  }

  private holdPaymentRelationshipConflict(
    provider: string,
    groups: Iterable<string>,
    aliasRef: string
  ): void {
    const canonicalGroups = new Set<string>()
    for (const group of groups) {
      const canonical = this.resolvePaymentGroup(provider, group)
      canonicalGroups.add(canonical)
      this.holdOrderForExternalRefund(
        provider,
        canonical,
        aliasRef,
        "PAYMENT_RELATIONSHIP_CONFLICT"
      )
    }
    for (const group of canonicalGroups) {
      const order = this.ordersByPaymentGroup.get(
        this.paymentSignalKey(provider, group)
      )
      if (order) {
        this.upsertAnomaly({
          cartId: order.cartId,
          paymentProvider: provider,
          paymentRef: group,
          reason: "PAYMENT_RELATIONSHIP_CONFLICT",
          resolution: "manual_review_queued",
        })
      }
    }
  }

  private assertCanMigratePaymentGroup(provider: string, aliasRef: string, target: string): void {
    const newKey = this.paymentSignalKey(provider, target)
    const targetOrder = this.ordersByPaymentGroup.get(newKey)
    let claimedOrder = targetOrder
    for (const [key, order] of this.ordersByPaymentGroup) {
      const separator = key.indexOf("::")
      if (separator < 0 || key.slice(0, separator) !== provider || key === newKey) continue
      const wouldJoin =
        order.winningPaymentRef === aliasRef ||
        this.resolvePaymentGroup(provider, order.winningPaymentRef) === target
      if (!wouldJoin) continue
      if (claimedOrder && claimedOrder.orderId !== order.orderId) {
        throw new PlatformError(
          "IDEMPOTENCY_CONFLICT",
          `Payment group "${provider}/${target}" is already claimed by another order.`,
          409
        )
      }
      claimedOrder = order
    }
  }

  private migratePaymentGroup(provider: string, aliasRef: string, target: string): void {
    if (aliasRef === target) return
    const newKey = this.paymentSignalKey(provider, target)
    const belongsToTarget = (key: string): boolean => {
      const separator = key.indexOf("::")
      if (separator < 0 || key.slice(0, separator) !== provider) return false
      const ref = key.slice(separator + 2)
      return ref !== target && this.resolvePaymentGroup(provider, ref) === target
    }

    const ordersToMove = [...this.ordersByPaymentGroup.entries()].filter(([key]) =>
      belongsToTarget(key)
    )
    for (const [key, order] of ordersToMove) {
      if (key !== newKey) this.ordersByPaymentGroup.delete(key)
      order.winningPaymentRef = target
      const claimed = this.ordersByPaymentGroup.get(newKey)
      if (claimed && claimed.orderId !== order.orderId) {
        throw new PlatformError(
          "IDEMPOTENCY_CONFLICT",
          `Payment group "${provider}/${target}" is already claimed by another order.`,
          409
        )
      }
      this.ordersByPaymentGroup.set(newKey, claimed ?? order)
    }

    const dispositionEntries = [...this.paymentDispositions.entries()].filter(
      ([key]) => belongsToTarget(key)
    )
    let merged = this.paymentDispositions.get(newKey)
    for (const [key, disposition] of dispositionEntries) {
      if (!merged) {
        merged = disposition
      } else if (merged !== disposition) {
        const mergedIntents = new Map(
          [...collectRefundIntents(merged), ...collectRefundIntents(disposition)]
            .map((intent) => [intent.refundRecordId, intent])
        )
        merged.refundIntents = [...mergedIntents.values()].sort(
          (a, b) =>
            (a.observedOrder ?? Number.MAX_SAFE_INTEGER) -
            (b.observedOrder ?? Number.MAX_SAFE_INTEGER)
        )
        merged.firstRefundIntent =
          merged.refundIntents[0] ?? merged.firstRefundIntent
        merged.blockingReasons = [...new Set([
          ...(merged.blockingReasons ?? [merged.reason]),
          ...(disposition.blockingReasons ?? [disposition.reason]),
        ])]
        merged.refundIntentConflict =
          merged.refundIntentConflict === true || disposition.refundIntentConflict === true
        merged.externalRefundObserved =
          merged.externalRefundObserved === true ||
          disposition.externalRefundObserved === true ||
          disposition.reason.startsWith("UNVERIFIED_") ||
          disposition.reason === "PROVIDER_REFUND_RECEIVED"
        if (merged.refundIntentConflict || merged.externalRefundObserved) {
          merged.resolution = "manual_review_queued"
        }
        if (
          disposition.refundRecordId &&
          merged.refundRecordId &&
          disposition.refundRecordId !== merged.refundRecordId
        ) {
          merged.refundIntentConflict = true
          merged.resolution = "manual_review_queued"
        } else if (
          merged.resolution !== "auto_refunded" &&
          disposition.resolution === "auto_refunded"
        ) {
          merged.resolution = "auto_refunded"
          merged.refundRef = disposition.refundRef
        } else if (merged.resolution === "refund_pending") {
          merged.resolution = disposition.resolution
          merged.refundRef = disposition.refundRef
        }
        if (
          !merged.refundRecordId &&
          disposition.refundRecordId &&
          !merged.blockingReasons?.some((reason) => reason.startsWith("UNVERIFIED_"))
        ) {
          merged.refundRecordId = disposition.refundRecordId
          if (!merged.externalRefundObserved && !merged.refundIntentConflict) {
            merged.reason = disposition.reason
          }
          merged.refundTarget = disposition.refundTarget
          merged.paidAmount = disposition.paidAmount
          merged.paidCurrency = disposition.paidCurrency
          merged.refundRef = disposition.refundRef
          merged.firstRefundIntent = disposition.firstRefundIntent ?? {
            refundRecordId: disposition.refundRecordId,
            refundTarget: disposition.refundTarget,
            paidAmount: disposition.paidAmount,
            paidCurrency: disposition.paidCurrency,
            reason: disposition.reason,
          }
          if (merged.refundIntentConflict || merged.externalRefundObserved) {
            if (merged.resolution !== "refund_pending") {
              merged.resolution = "manual_review_queued"
            }
          } else {
            merged.resolution = disposition.resolution
          }
        }
      }
      this.paymentDispositions.delete(key)
    }
    if (merged) {
      merged.refundIntents = collectRefundIntents(merged).sort(
        (a, b) =>
          (a.observedOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.observedOrder ?? Number.MAX_SAFE_INTEGER)
      )
      merged.firstRefundIntent = merged.refundIntents[0] ?? merged.firstRefundIntent
      if (merged.firstRefundIntent) {
        const firstIntent = merged.firstRefundIntent
        merged.refundRecordId = firstIntent.refundRecordId
        merged.refundTarget = firstIntent.refundTarget
        merged.paidAmount = firstIntent.paidAmount
        merged.paidCurrency = firstIntent.paidCurrency
      }
      if (merged.refundIntents.length > 1) {
        merged.refundIntentConflict = true
      }
      merged.observedRefundTargets = [
        ...new Set([merged, ...dispositionEntries.map(([, disposition]) => disposition)]
          .flatMap((disposition) => disposition.observedRefundTargets ?? [])),
      ]
      if (merged.observedRefundTargets.length === 0) {
        delete merged.observedRefundTargets
      }
      const unverifiedBlocked = merged.blockingReasons?.some(
        (reason) => reason.startsWith("UNVERIFIED_") || reason === "PROVIDER_REFUND_RECEIVED"
      )
      if (unverifiedBlocked) merged.externalRefundObserved = true
      if (merged.refundIntentConflict || merged.externalRefundObserved) {
        merged.resolution = "manual_review_queued"
      }
      merged.paymentRef = target
      this.paymentDispositions.set(newKey, merged)
    }

    const signalEntries = [...this.externalRefundSignals.entries()].filter(([key]) =>
      belongsToTarget(key)
    )
    if (signalEntries.length > 0) {
      const current = this.externalRefundSignals.get(newKey)
      const first = signalEntries[0]?.[1]
      if (first) {
        this.externalRefundSignals.set(newKey, {
          paymentProvider: provider,
          paymentRef: target,
          refundTarget: current?.refundTarget ?? first.refundTarget,
        })
      }
      for (const [key] of signalEntries) this.externalRefundSignals.delete(key)
    }

    const reviewedTargetEntries = [...this.reviewedRefundTargets.entries()].filter(
      ([key]) => belongsToTarget(key)
    )
    if (reviewedTargetEntries.length > 0) {
      const canonicalTargets = this.reviewedRefundTargets.get(newKey) ?? new Set<string>()
      for (const [key, targets] of reviewedTargetEntries) {
        for (const target of targets) canonicalTargets.add(target)
        this.reviewedRefundTargets.delete(key)
      }
      this.reviewedRefundTargets.set(newKey, canonicalTargets)
    }

    const reconciliationEntries = [...this.inventoryReconciliationBlocks.entries()].filter(
      ([key]) => belongsToTarget(key)
    )
    if (reconciliationEntries.length > 0) {
      const canonicalCarts = this.inventoryReconciliationBlocks.get(newKey) ?? new Set<string>()
      for (const [key, cartIds] of reconciliationEntries) {
        for (const cartId of cartIds) canonicalCarts.add(cartId)
        this.inventoryReconciliationBlocks.delete(key)
      }
      this.inventoryReconciliationBlocks.set(newKey, canonicalCarts)
    }
    // Run after order migration as well: the block may already belong to the
    // target while the order arrives from the source alias.
    this.holdOrderForInventoryReconciliation(
      provider,
      target,
      this.ordersByPaymentGroup.get(newKey)
    )

    for (const anomaly of this.pendingPaidAnomalies) {
      if (
        providerIdentity(anomaly.paymentProvider) === provider &&
        anomaly.paymentRef !== target &&
        this.resolvePaymentGroup(provider, anomaly.paymentRef) === target
      ) {
        anomaly.paymentRef = target
      }
    }
  }

  resolvePaymentGroup(provider: string, paymentRef: string): string {
    const identity = providerIdentity(provider)
    const seen = new Set<string>()
    let current = paymentRef.trim()
    while (current && !seen.has(current)) {
      seen.add(current)
      const mapped = this.paymentAliases.get(this.paymentSignalKey(identity, current))
      if (!mapped || mapped === current) return current
      current = mapped
    }
    if (current && seen.has(current)) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Payment alias cycle detected for "${identity}/${paymentRef}".`,
        409
      )
    }
    return current || paymentRef
  }

  private holdOrderForExternalRefund(
    provider: string,
    paymentRef: string,
    refundTarget: string,
    reason = "LATE_REFUND_RELATIONSHIP"
  ): void {
    const canonicalRef = this.resolvePaymentGroup(provider, paymentRef)
    this.externalRefundSignals.set(this.paymentSignalKey(provider, canonicalRef), {
      paymentProvider: provider,
      paymentRef: canonicalRef,
      refundTarget,
    })
    const order = this.ordersByPaymentGroup.get(
      this.paymentSignalKey(provider, canonicalRef)
    )
    if (!order) return
    order.platformStatus = "manual_hold"
    this.upsertAnomaly({
      cartId: order.cartId,
      paymentProvider: provider,
      paymentRef: canonicalRef,
      reason,
      resolution: "manual_review_queued",
    })
    const disposition = this.paymentDispositions.get(
      this.dispositionKey(order.cartId, provider, canonicalRef)
    )
    if (disposition) {
      disposition.externalRefundObserved = true
      disposition.blockingReasons = [...new Set([
        ...(disposition.blockingReasons ?? [disposition.reason]),
        "PROVIDER_REFUND_RECEIVED",
      ])]
      if (disposition.resolution !== "refund_pending") {
        // A later provider refund is a new stop-ship signal even when an
        // earlier internal P-06 refund already completed successfully.
        disposition.resolution = "manual_review_queued"
      }
    }
  }

  private upsertAnomaly(input: PaymentAnomalyRecord): void {
    const existing = this.pendingPaidAnomalies.find(
      (item) =>
        item.cartId === input.cartId &&
        providerIdentity(item.paymentProvider) === providerIdentity(input.paymentProvider) &&
        item.paymentRef === input.paymentRef &&
        item.reason === input.reason
    )
    if (existing) {
      existing.resolution = input.resolution
      if (!existing.paymentProvider) existing.paymentProvider = input.paymentProvider
    } else {
      this.pendingPaidAnomalies.push({ ...input })
    }
  }

  /**
   * Record a provider-originated refund independently of cart/order visibility.
   * This closes the out-of-order window where a successful payment is deferred,
   * its refund arrives and is ignored, and the original success later completes
   * cart creation.
   */
  async registerExternalRefund(input: {
    cartId?: string | null
    paymentProvider: string
    paymentRef: string
    refundTarget?: string | null
    refundAmount?: number | null
    refundCurrency?: string | null
  }): Promise<ExternalRefundRegistration> {
    const paymentProvider = providerIdentity(input.paymentProvider)
    const initialPaymentRef = this.resolvePaymentGroup(paymentProvider, input.paymentRef)
    const signalKey = this.paymentSignalKey(paymentProvider, initialPaymentRef)
    const cartId = input.cartId?.trim() || null
    const register = async (): Promise<ExternalRefundRegistration> => {
      const paymentRef = this.resolvePaymentGroup(paymentProvider, input.paymentRef)
      if (paymentRef !== initialPaymentRef) {
        throw new PlatformError(
          "REQUEST_IN_PROGRESS",
          `Payment relationship for "${input.paymentRef}" changed while registering refund; retry the webhook.`,
          409
        )
      }
      this.assertNoInventoryInFlight(paymentProvider, input.paymentRef, paymentRef, cartId ?? undefined)
      const refundTarget = input.refundTarget?.trim() || input.paymentRef
      const seenTargets = this.reviewedRefundTargets.get(signalKey) ?? new Set<string>()
      const isNewRefundTarget = !seenTargets.has(refundTarget)
      seenTargets.add(refundTarget)
      this.reviewedRefundTargets.set(signalKey, seenTargets)
      this.holdOrderForExternalRefund(paymentProvider, paymentRef, refundTarget)

      const key = this.dispositionKey(cartId ?? "*", paymentProvider, paymentRef)
      const existing = this.paymentDispositions.get(key)
      const order = this.ordersByPaymentGroup.get(signalKey)
      const auditCartId = cartId ?? existing?.cartId ?? order?.cartId ?? null
      if (!existing && !cartId) {
        // The global signal remains authoritative for a later cart-linked
        // success. There is no disposition/cart yet to mutate or audit.
        return { outcome: "recorded", resolution: "manual_review_queued" }
      }
      const disposition: PaymentDisposition = existing ?? {
        cartId: cartId!,
        paymentProvider,
        paymentRef,
        refundTarget,
        paidAmount: input.refundAmount ?? 0,
        paidCurrency: input.refundCurrency ?? "unknown",
        reason: "PROVIDER_REFUND_RECEIVED",
        resolution: "manual_review_queued",
        refundRecordId: null,
        refundRef: null,
        externalRefundObserved: true,
      }
      // A provider refund event is not our own reconciliation proof. Treat it
      // as a stop-ship signal until amount/partial state is reviewed or T-403
      // completes provider-side reconciliation. This also applies when the
      // webhook omitted cart metadata and an earlier P-06 already auto-refunded.
      if (disposition.resolution !== "refund_pending" || isNewRefundTarget) {
        disposition.resolution = "manual_review_queued"
      }
      disposition.externalRefundObserved = true
      disposition.blockingReasons = [...new Set([
        ...(disposition.blockingReasons ?? [disposition.reason]),
        "PROVIDER_REFUND_RECEIVED",
      ])]
      if (isNewRefundTarget) {
        disposition.observedRefundTargets = [
          ...new Set([...(disposition.observedRefundTargets ?? []), refundTarget]),
        ]
      }
      this.paymentDispositions.set(key, disposition)
      if (auditCartId) {
        this.upsertAnomaly({
          cartId: auditCartId,
          paymentProvider,
          paymentRef,
          reason: "PROVIDER_REFUND_RECEIVED",
          resolution: disposition.resolution,
        })
      }
      return { outcome: "recorded", resolution: "manual_review_queued" as const }
    }

    return this.locks.withLocks(
      [
        ...(cartId ? [`cart:${cartId}`] : []),
        this.paymentStateLock(paymentProvider),
        `payment:${signalKey}`,
      ],
      register
    )
  }

  private holdCartForReview(cartId: string, reviewKey: string, reason: string): void {
    const normalizedCart = cartId.trim()
    const holds = this.frozenCarts.get(normalizedCart) ?? new Map<string, string>()
    holds.set(reviewKey, reason)
    this.frozenCarts.set(normalizedCart, holds)
  }

  /** Conservative cart-level stop-ship while a refund's payment group is unresolved. */
  freezeCartForRefundReview(cartId: string | null | undefined, reason = "UNVERIFIED_REFUND_RELATIONSHIP"): void {
    if (!cartId?.trim()) return
    const normalizedCart = cartId.trim()
    this.holdCartForReview(normalizedCart, `manual:${crypto.randomUUID()}`, reason)
    const order = this.ordersByCartId.get(normalizedCart)
    if (order) {
      order.platformStatus = "manual_hold"
      this.upsertAnomaly({
        cartId: normalizedCart,
        paymentProvider: order.winningPaymentProvider ?? order.snapshot.channelRef ?? "unknown",
        paymentRef: order.winningPaymentRef ?? "unknown",
        reason: "UNVERIFIED_REFUND_RELATIONSHIP",
        resolution: "manual_review_queued",
      })
    }
  }

  private dispositionOutcome(
    disposition: PaymentDisposition,
    existingOrder: CompletedOrderRecord | undefined
  ): CompleteCartOutcome {
    if (isP06Reason(disposition.reason)) {
      const reviewReason = (disposition.blockingReasons ?? []).find(
        (reason): reason is PendingResolutionReason =>
          reason === "PROVIDER_REFUND_RECEIVED" ||
          reason === "UNVERIFIED_REFUND_RELATIONSHIP"
      )
      return {
        type: "paid_pending_resolution",
        resolution:
          disposition.resolution === "auto_refunded"
            ? "auto_refunded"
            : disposition.resolution,
        reason: disposition.resolution === "manual_review_queued" && reviewReason
          ? reviewReason
          : disposition.reason,
        refundRef: disposition.refundRef,
      }
    }
    if (!existingOrder) {
      return {
        type: "paid_pending_resolution",
        resolution: disposition.resolution,
        reason:
          disposition.reason === "PROVIDER_REFUND_RECEIVED" ||
          disposition.reason === "UNVERIFIED_REFUND_RELATIONSHIP"
            ? disposition.reason
            : "AMOUNT_MISMATCH",
        refundRef: disposition.refundRef,
      }
    }
    return {
      type: "order",
      order: existingOrder,
      replayed: true,
      duplicatePaymentAutoRefunded: disposition.resolution === "auto_refunded",
      duplicatePaymentManualReviewQueued:
        disposition.resolution === "manual_review_queued",
      duplicatePaymentRefundPending: disposition.resolution === "refund_pending",
    }
  }

  private async resolveRefundDisposition(input: {
    cart: CompleteCartState
    paymentProvider: string
    paymentRef: string
    refundTarget: string
    paidAmount: number
    paidCurrency: string
    reason: string
    refundRecordId: string
    adapter: RefundAdapter
    allowRefund: boolean
    assertCurrent: () => Promise<void>
  }): Promise<PaymentDisposition> {
    const key = this.dispositionKey(input.cart.cartId, input.paymentProvider, input.paymentRef)
    const globalRefundTargets = this.reviewedRefundTargets.get(
      this.paymentSignalKey(input.paymentProvider, input.paymentRef)
    )
    const globalProviderRefundObserved = (globalRefundTargets?.size ?? 0) > 0
    const existing = this.paymentDispositions.get(key)
    if (existing) {
      existing.blockingReasons = [...new Set([...(existing.blockingReasons ?? [existing.reason]), input.reason])]
      if (input.reason.startsWith("UNVERIFIED_") || globalProviderRefundObserved) {
        existing.externalRefundObserved = true
      }
      if (globalProviderRefundObserved) {
        existing.blockingReasons = [...new Set([
          ...existing.blockingReasons,
          "PROVIDER_REFUND_RECEIVED",
        ])]
        existing.observedRefundTargets = [
          ...new Set([
            ...(existing.observedRefundTargets ?? []),
            ...(globalRefundTargets ?? []),
          ]),
        ]
      }
      if (!existing.firstRefundIntent && existing.refundRecordId) {
        existing.firstRefundIntent = {
          refundRecordId: existing.refundRecordId,
          refundTarget: existing.refundTarget,
          paidAmount: existing.paidAmount,
          paidCurrency: existing.paidCurrency,
          reason: existing.reason,
        }
      }
      if (
        existing.resolution === "auto_refunded" &&
        !existing.externalRefundObserved &&
        !existing.refundIntentConflict &&
        !(existing.blockingReasons ?? []).includes("PROVIDER_REFUND_RECEIVED")
      ) {
        return existing
      }
    }
    const unverifiedBlock = globalProviderRefundObserved || existing?.blockingReasons?.some(
      (reason) =>
        reason.startsWith("UNVERIFIED_") ||
        reason === "PROVIDER_REFUND_RECEIVED" ||
        reason === "UNVERIFIED_REFUND_RELATIONSHIP"
    )
    const hardBlocked = Boolean(
      existing &&
      (existing.refundIntentConflict ||
        existing.blockingReasons?.some(
          (reason) =>
            reason.startsWith("UNVERIFIED_") ||
            reason === "UNVERIFIED_REFUND_RELATIONSHIP"
        ))
    )
    const blocked = Boolean(
      existing &&
      (hardBlocked || existing.externalRefundObserved || unverifiedBlock)
    )
    if (hardBlocked && !existing!.firstRefundIntent) {
      existing!.resolution = "manual_review_queued"
      this.upsertAnomaly({
        cartId: existing!.cartId,
        paymentProvider: existing!.paymentProvider,
        paymentRef: existing!.paymentRef,
        reason: existing!.refundIntentConflict
          ? "REFUND_INTENT_CONFLICT"
          : existing!.reason,
        resolution: existing!.resolution,
      })
      return existing!
    }
    if (blocked && existing && !existing.refundRecordId) {
      existing.resolution = "manual_review_queued"
      this.upsertAnomaly({
        cartId: existing.cartId,
        paymentProvider: existing.paymentProvider,
        paymentRef: existing.paymentRef,
        reason: existing.refundIntentConflict
          ? "REFUND_INTENT_CONFLICT"
          : existing.externalRefundObserved
            ? "PROVIDER_REFUND_RECEIVED"
            : existing.reason,
        resolution: existing.resolution,
      })
      return existing
    }
    if (existing && !blocked && !existing.refundRecordId) {
      return existing
    }

    const disposition: PaymentDisposition = existing ?? {
      cartId: input.cart.cartId,
      paymentProvider: input.paymentProvider,
      paymentRef: input.paymentRef,
      refundTarget: input.refundTarget,
      paidAmount: input.paidAmount,
      paidCurrency: input.paidCurrency,
      reason: input.reason,
      blockingReasons: [input.reason],
      resolution: "refund_pending",
      refundRecordId: input.allowRefund ? input.refundRecordId : null,
      refundRef: null,
    }
    if (disposition.refundRecordId) {
      const currentIntent = refundIntentFromDisposition(disposition)
      if (currentIntent) {
        if (currentIntent.observedOrder === undefined) {
          currentIntent.observedOrder = ++this.refundObservationSequence
        }
        disposition.refundIntents = [
          ...collectRefundIntents(disposition),
          currentIntent,
        ]
      }
      const ordered = collectRefundIntents(disposition).sort(
        (a, b) =>
          (a.observedOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.observedOrder ?? Number.MAX_SAFE_INTEGER)
      )
      disposition.refundIntents = ordered
      disposition.firstRefundIntent = ordered[0] ?? disposition.firstRefundIntent
    }
    this.paymentDispositions.set(key, disposition)

    if ((!input.allowRefund && !disposition.refundRecordId) || !disposition.refundRecordId) {
      disposition.resolution = "manual_review_queued"
      this.upsertAnomaly({
        cartId: disposition.cartId,
        paymentProvider: disposition.paymentProvider,
        paymentRef: disposition.paymentRef,
        reason: disposition.reason,
        resolution: disposition.resolution,
      })
      return disposition
    }

    await input.assertCurrent()
    const firstIntent = disposition.firstRefundIntent!
    const recoveryIntents = hardBlocked
      ? collectRefundIntents(disposition)
      : [firstIntent]
    let refundResult: Awaited<ReturnType<ExternalOperationLedger["runExternal"]>> | null = null
    for (const intent of recoveryIntents) {
      await input.assertCurrent()
      const currentResult = await this.externalLedger.runExternal(
        {
          opType: "payment.refund",
          assertCurrent: input.assertCurrent,
          entityType: "refund",
          entityId: intent.refundRecordId,
          idempotencyKey: deriveExternalIdempotencyKey({
            type: "payment.refund",
            refundRecordId: intent.refundRecordId,
          }),
          allowExecute: !blocked && input.allowRefund,
          request: {
            paymentProvider: disposition.paymentProvider,
            paymentRef: intent.refundTarget,
            amount: intent.paidAmount,
            currency: intent.paidCurrency,
            reason:
              intent.reason === "DUPLICATE_PAYMENT_ON_CART"
                ? "duplicate_payment_for_completed_cart"
                : intent.reason.toLowerCase(),
          },
        },
        input.adapter
      )
      refundResult = currentResult
      if (currentResult.status === "failed" && !hardBlocked) break
    }
    if (!refundResult) {
      throw new Error("Refund recovery has no known intent")
    }
    await input.assertCurrent()
    // A shared provider flight may have started before a refund relationship
    // was registered. Re-evaluate this caller's review state before applying
    // the result; sharing an execution must also share its audit semantics.
    const currentBlockingReasons = disposition.blockingReasons ?? [disposition.reason]
    const reviewBlockedAtCommit = Boolean(
      disposition.externalRefundObserved ||
      disposition.refundIntentConflict ||
      currentBlockingReasons.some(
        (reason) =>
          reason.startsWith("UNVERIFIED_") ||
          reason === "PROVIDER_REFUND_RECEIVED"
      )
    )
    const frozenAtCommit = (this.frozenCarts.get(input.cart.cartId)?.size ?? 0) > 0
    const canAutoResolve =
      !hardBlocked && !reviewBlockedAtCommit && !frozenAtCommit && input.allowRefund
    if (frozenAtCommit) {
      disposition.blockingReasons = [...new Set([
        ...currentBlockingReasons,
        "UNVERIFIED_REFUND_RELATIONSHIP",
      ])]
    }
    disposition.refundRef = refundResult.providerRef
    if (refundResult.status === "succeeded" && canAutoResolve) {
      disposition.resolution = "auto_refunded"
    } else if (
      refundResult.status === "failed" ||
      hardBlocked ||
      (refundResult.status === "succeeded" && !canAutoResolve)
    ) {
      disposition.resolution = "manual_review_queued"
    } else {
      disposition.resolution = "refund_pending"
    }
    this.upsertAnomaly({
      cartId: disposition.cartId,
      paymentProvider: disposition.paymentProvider,
      paymentRef: disposition.paymentRef,
      reason: disposition.reason,
      resolution: disposition.resolution,
    })
    const providerRefundAtCommit =
      currentBlockingReasons.includes("PROVIDER_REFUND_RECEIVED")
    if (providerRefundAtCommit || frozenAtCommit) {
      this.upsertAnomaly({
        cartId: disposition.cartId,
        paymentProvider: disposition.paymentProvider,
        paymentRef: disposition.paymentRef,
        reason: providerRefundAtCommit
          ? "PROVIDER_REFUND_RECEIVED"
          : "UNVERIFIED_REFUND_RELATIONSHIP",
        resolution: disposition.resolution,
      })
    }
    return disposition
  }

  private async ensureOrderPlacedOutbox(order: CompletedOrderRecord): Promise<void> {
    const locale = order.snapshot?.locale
    if (!locale) return
    const dedupeKey = `order_placed:${order.orderId}:${locale}`
    const existing = this.outbox.findByDedupeKey(
      "notification.order_placed",
      dedupeKey
    )
    if (existing) {
      await this.outbox.ensureScheduled(existing.id)
      return
    }
    // Restored historical orders have no notification/outbox replay contract
    // until their original rows are loaded. Never invent a new-order email.
    if (!this.notificationEligibleOrders.has(order.orderId)) return
    await this.outbox.enqueue({
      topic: "notification.order_placed",
      dedupeKey,
      payload: {
        orderId: order.orderId,
        email: order.email,
        locale,
        totalAmount: order.totalAmount,
        currencyCode: order.currencyCode,
      },
    })
  }

  /** Re-schedule order notifications when a provider event must defer. */
  async ensureOrderNotificationsForEvent(input: {
    cartId?: string | null
    paymentProvider: string
    paymentRefs?: Array<string | null | undefined>
  }): Promise<void> {
    const orders = new Map<string, CompletedOrderRecord>()
    if (input.cartId) {
      const order = this.ordersByCartId.get(input.cartId)
      if (order) orders.set(order.orderId, order)
    }
    for (const ref of input.paymentRefs ?? []) {
      if (!ref) continue
      const canonical = this.resolvePaymentGroup(input.paymentProvider, ref)
      const order = this.ordersByPaymentGroup.get(
        this.paymentSignalKey(input.paymentProvider, canonical)
      )
      if (order) orders.set(order.orderId, order)
    }
    for (const order of orders.values()) {
      await this.ensureOrderPlacedOutbox(order)
    }
  }

  /**
   * Single unified cart completion entry shared by webhook callback, buyer return page,
   * and scheduled payment lookup job (idempotency-design.md Section 4.3).
   */
  async completeCartOnce(params: {
    cart: CompleteCartState
    paymentProvider: string
    /** Stable checkout/order identity used for same-payment idempotency. */
    paymentRef: string
    /** Capture/operation identity used only when a refund must be issued. */
    providerRefForRefund?: string
    /** Verified charge/capture linked to this payment for unresolved-review matching. */
    relatedResourceRef?: string | null
    /** Lookup-derived relationships require review before refunding a different group. */
    orderRelationshipSource?: "webhook" | "lookup"
    paidAmount: number
    paidCurrency: string
    p06Policy?: "auto_refund" | "manual_review"
    refundAdapter: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }>
    deductInventory: (items: Array<{ variantId: string; quantity: number }>) => Promise<void>
  }): Promise<CompleteCartOutcome> {
    // Capture the completion input before any external await. Host loaders may
    // reuse/mutate the same object; order snapshots must never pair an old paid
    // amount with newly substituted cart items or addresses.
    const sourceCart = params.cart
    const cart: CompleteCartState = structuredClone(sourceCart)
    params = { ...params, cart }
    const completionCartHash = this.cartItemHash(cart)
    const paymentProvider = providerIdentity(params.paymentProvider)
    const paymentRefAtStart = this.resolvePaymentGroup(paymentProvider, params.paymentRef)
    const refundTarget = params.providerRefForRefund ?? params.paymentRef
    const policy = params.p06Policy ?? "auto_refund"

    return this.locks.withLocks(
      [
        `cart:${cart.cartId}`,
        this.paymentStateLock(paymentProvider),
        `payment:${this.paymentSignalKey(paymentProvider, paymentRefAtStart)}`,
      ],
      async ({ assertCurrent }) => {
        await assertCurrent()
        const paymentRef = this.resolvePaymentGroup(paymentProvider, params.paymentRef)
        if (paymentRef !== paymentRefAtStart) {
          throw new PlatformError(
            "REQUEST_IN_PROGRESS",
            `Payment relationship for "${params.paymentRef}" changed while waiting for completion; retry the webhook.`,
            409
          )
        }
        this.assertInventoryReconciled(paymentProvider, paymentRef, cart.cartId)
        const existingOrder = this.ordersByCartId.get(cart.cartId)
        const orderForPayment = this.ordersByPaymentGroup.get(
          this.paymentSignalKey(paymentProvider, paymentRef)
        )
        if (existingOrder) {
          await this.ensureOrderPlacedOutbox(existingOrder)
        }
        if (orderForPayment && orderForPayment !== existingOrder) {
          await this.ensureOrderPlacedOutbox(orderForPayment)
        }
        const frozenReason = [...(this.frozenCarts.get(cart.cartId)?.values() ?? [])][0]
        const unresolvedRefund = this.hasUnresolvedRefundRelationship({
          provider: paymentProvider,
          cartId: cart.cartId,
          paymentRef,
          relatedResourceRef: params.relatedResourceRef ?? params.providerRefForRefund,
        })
        if (frozenReason || unresolvedRefund) {
          const reason = "UNVERIFIED_REFUND_RELATIONSHIP"
          for (const order of new Set(
            [existingOrder, orderForPayment].filter(
              (order): order is CompletedOrderRecord => Boolean(order)
            )
          )) {
            this.holdOrderForExternalRefund(
              paymentProvider,
              paymentRef,
              params.relatedResourceRef ?? refundTarget,
              reason
            )
            if (order.platformStatus !== "manual_hold") {
              order.platformStatus = "manual_hold"
            }
          }
          const frozen: PaymentDisposition = {
            cartId: cart.cartId,
            paymentProvider,
            paymentRef,
            refundTarget,
            paidAmount: params.paidAmount,
            paidCurrency: params.paidCurrency,
            reason,
            resolution: "manual_review_queued",
            refundRecordId: null,
            refundRef: null,
          }
          this.upsertAnomaly({
            cartId: cart.cartId,
            paymentProvider,
            paymentRef,
            reason,
            resolution: "manual_review_queued",
          })
          const outcome = this.dispositionOutcome(frozen, existingOrder)
          if (outcome.type === "order") outcome.unresolvedRelationship = true
          return outcome
        }
        const dispositionKey = this.dispositionKey(cart.cartId, paymentProvider, paymentRef)
        const priorDisposition = this.paymentDispositions.get(dispositionKey)
        const externalRefund = this.externalRefundSignals.get(
          this.paymentSignalKey(paymentProvider, paymentRef)
        )
        if (externalRefund && priorDisposition?.resolution !== "auto_refunded") {
          if (priorDisposition) {
            priorDisposition.externalRefundObserved = true
            priorDisposition.resolution = "manual_review_queued"
          } else {
            this.paymentDispositions.set(dispositionKey, {
              cartId: cart.cartId,
              paymentProvider,
              paymentRef,
              refundTarget: externalRefund.refundTarget,
              paidAmount: params.paidAmount,
              paidCurrency: params.paidCurrency,
              reason: "PROVIDER_REFUND_RECEIVED",
              resolution: "manual_review_queued",
              refundRecordId: null,
              refundRef: null,
              externalRefundObserved: true,
            })
          }
          this.upsertAnomaly({
            cartId: cart.cartId,
            paymentProvider,
            paymentRef,
            reason: "PROVIDER_REFUND_RECEIVED",
            resolution: "manual_review_queued",
          })
          if (priorDisposition) {
            this.upsertAnomaly({
              cartId: cart.cartId,
              paymentProvider,
              paymentRef,
              reason: priorDisposition.reason,
              resolution: "manual_review_queued",
            })
          }
        }
        if (priorDisposition || externalRefund) {
          if (existingOrder) await this.ensureOrderPlacedOutbox(existingOrder)
          const disposition = this.paymentDispositions.get(dispositionKey)!
          const resolved = await this.resolveRefundDisposition({
            cart,
            paymentProvider,
            paymentRef,
            refundTarget: disposition.refundTarget,
            paidAmount: disposition.paidAmount,
            paidCurrency: disposition.paidCurrency,
            reason: disposition.reason,
            refundRecordId:
              disposition.refundRecordId ??
              `${isP06Reason(disposition.reason) ? "p06" : "dup"}_${cart.cartId}_${paymentProvider}_${paymentRef}`,
            adapter: params.refundAdapter,
            allowRefund:
              disposition.refundRecordId !== null &&
              disposition.externalRefundObserved !== true &&
              disposition.refundIntentConflict !== true &&
              disposition.reason !== "PROVIDER_REFUND_RECEIVED" &&
              disposition.reason !== "UNVERIFIED_REFUND_RELATIONSHIP",
            assertCurrent,
          })
          return this.dispositionOutcome(resolved, existingOrder)
        }

        if (orderForPayment && orderForPayment.cartId !== cart.cartId) {
          await this.ensureOrderPlacedOutbox(orderForPayment)
          const claimed: PaymentDisposition = this.paymentDispositions.get(dispositionKey) ?? {
            cartId: orderForPayment.cartId,
            paymentProvider,
            paymentRef,
            refundTarget,
            paidAmount: params.paidAmount,
            paidCurrency: params.paidCurrency,
            reason: "PAYMENT_GROUP_ALREADY_CLAIMED",
            resolution: "manual_review_queued",
            refundRecordId: null,
            refundRef: null,
          }
          claimed.resolution = "manual_review_queued"
          this.paymentDispositions.set(dispositionKey, claimed)
          this.upsertAnomaly({
            cartId: cart.cartId,
            paymentProvider,
            paymentRef,
            reason: claimed.reason,
            resolution: claimed.resolution,
          })
          return this.dispositionOutcome(claimed, orderForPayment)
        }

        if (existingOrder) {
          await this.ensureOrderPlacedOutbox(existingOrder)
          const winningProvider = providerIdentity(
            existingOrder.winningPaymentProvider ?? existingOrder.snapshot.channelRef
          )
          // I-02 / P-03 / P-04: Same provider and payment group -> idempotent replay.
          if (
            winningProvider === paymentProvider &&
            existingOrder.winningPaymentRef === paymentRef
          ) {
            return {
              type: "order",
              order: existingOrder,
              replayed: true,
            }
          }

          const winningRelationshipSource =
            existingOrder.winningOrderRelationshipSource ??
            (winningProvider === "stripe" ? "webhook" : "unverified")
          if (
            params.orderRelationshipSource === "lookup" ||
            winningRelationshipSource === "lookup" ||
            winningRelationshipSource === "unverified"
          ) {
            const disposition = await this.resolveRefundDisposition({
              cart,
              paymentProvider,
              paymentRef,
              refundTarget,
              paidAmount: params.paidAmount,
              paidCurrency: params.paidCurrency,
              reason: "UNVERIFIED_DISTINCT_PAYMENT_GROUP",
              refundRecordId: `dup_${cart.cartId}_${paymentProvider}_${paymentRef}`,
              adapter: params.refundAdapter,
              allowRefund: false,
              assertCurrent,
            })
            return this.dispositionOutcome(disposition, existingOrder)
          }

          // P-05: only two directly verified, distinct payment groups are
          // eligible for automatic surplus refund.
          const disposition = await this.resolveRefundDisposition({
            cart,
            paymentProvider,
            paymentRef,
            refundTarget,
            paidAmount: params.paidAmount,
            paidCurrency: params.paidCurrency,
            reason: "DUPLICATE_PAYMENT_ON_CART",
            refundRecordId: `dup_${cart.cartId}_${paymentProvider}_${paymentRef}`,
            adapter: params.refundAdapter,
            allowRefund: true,
            assertCurrent,
          })
          return this.dispositionOutcome(disposition, existingOrder)
        }

        // Validate I-04 (cart modified mid-payment / currency or snapshot mismatch) & P-06 (stock/unavailability)
        const expectedAmount = normalizeMajorCurrencyAmount(
          cart.lockedPaymentSnapshotAmount,
          cart.currencyCode
        )
        const currentTotal = normalizeMajorCurrencyAmount(
          cart.currentCartTotal,
          cart.currencyCode
        )
        const actualPaid = normalizeMajorCurrencyAmount(
          params.paidAmount,
          params.paidCurrency
        )

        const amountMismatch =
          params.paidCurrency.trim().toLowerCase() !==
            cart.currencyCode.trim().toLowerCase() ||
          actualPaid !== expectedAmount ||
          currentTotal !== expectedAmount
        const priorInventoryOperation = this.getInventoryOperationStatus(
          cart.cartId,
          paymentProvider,
          paymentRef
        )
        if (
          priorInventoryOperation &&
          (priorInventoryOperation.itemHash !== this.cartItemHash(cart) ||
            (priorInventoryOperation.status === "deducted" &&
              (params.paidCurrency.trim().toLowerCase() !==
                cart.currencyCode.trim().toLowerCase() ||
                actualPaid !== expectedAmount)))
        ) {
          this.blockInventoryReconciliation(paymentProvider, paymentRef, cart.cartId)
          throw new PlatformError(
            "IDEMPOTENCY_CONFLICT",
            `Cart "${cart.cartId}" changed after inventory deduction; manual reconciliation is required.`,
            409
          )
        }
        if (
          priorInventoryOperation?.status === "unknown" ||
          priorInventoryOperation?.status === "in_flight"
        ) {
          this.upsertAnomaly({
            cartId: cart.cartId,
            paymentProvider,
            paymentRef,
            reason: "INVENTORY_DEDUCTION_UNKNOWN",
            resolution: "manual_review_queued",
          })
          throw new PlatformError(
            "REQUEST_IN_PROGRESS",
            `Inventory deduction for "${cart.cartId}/${paymentRef}" has an ambiguous result; reconcile it before retry.`,
            409
          )
        }
        const inventoryDeducted = priorInventoryOperation?.status === "deducted"

        let anomalyReason:
          | "AMOUNT_MISMATCH"
          | "INSUFFICIENT_INVENTORY"
          | "PRODUCT_UNAVAILABLE"
          | null = null

        if (amountMismatch) {
          anomalyReason = "AMOUNT_MISMATCH"
        } else if (
          !inventoryDeducted &&
          cart.items.some(
            (it) => !it.isPublished || it.salesMode !== "online_purchase"
          )
        ) {
          anomalyReason = "PRODUCT_UNAVAILABLE"
        } else if (
          !inventoryDeducted &&
          cart.items.some((it) => it.availableInventory < it.quantity)
        ) {
          anomalyReason = "INSUFFICIENT_INVENTORY"
        }

        if (anomalyReason) {
          const disposition = await this.resolveRefundDisposition({
            cart,
            paymentProvider,
            paymentRef,
            refundTarget,
            paidAmount: actualPaid,
            paidCurrency: params.paidCurrency,
            reason: anomalyReason,
            refundRecordId: `p06_${cart.cartId}_${paymentProvider}_${paymentRef}`,
            adapter: params.refundAdapter,
            allowRefund: policy === "auto_refund",
            assertCurrent,
          })
          return this.dispositionOutcome(disposition, undefined)
        }

        const blockedPayment = this.paymentDispositions.get(dispositionKey)
        if (blockedPayment && blockedPayment.resolution !== "refund_pending") {
          return this.dispositionOutcome(blockedPayment, existingOrder)
        }

        const claimOwner = `inventory_${crypto.randomUUID()}`
        const cartClaimKey = cart.cartId
        const paymentClaimKey = this.paymentSignalKey(paymentProvider, paymentRef)
        this.assertNoInventoryInFlight(paymentProvider, params.paymentRef, paymentRef, cart.cartId)
        this.cartInventoryClaims.set(cartClaimKey, claimOwner)
        this.paymentInventoryClaims.set(paymentClaimKey, claimOwner)

        const inventoryOperation = this.getInventoryOperationStatus(
          cart.cartId,
          paymentProvider,
          paymentRef
        )
        if (inventoryOperation?.status === "unknown" || inventoryOperation?.status === "in_flight") {
          this.upsertAnomaly({
            cartId: cart.cartId,
            paymentProvider,
            paymentRef,
            reason: "INVENTORY_DEDUCTION_UNKNOWN",
            resolution: "manual_review_queued",
          })
          throw new PlatformError(
            "REQUEST_IN_PROGRESS",
            `Inventory deduction for "${cart.cartId}/${paymentRef}" has an ambiguous result; reconcile it before retry.`,
            409
          )
        }

        try {
          if (inventoryOperation?.status !== "deducted") {
            const inventoryKey = this.inventoryOperationKey(cart.cartId)
            this.inventoryOperations.set(
              inventoryKey,
              {
                operationKey: inventoryKey,
                status: "in_flight",
                itemHash: this.cartItemHash(cart),
              }
            )
            try {
              // The in-memory operation identity is stable per cart. A real
              // inventory adapter/PG ledger must enforce the same unique key.
              await params.deductInventory(
                cart.items.map((it) => ({
                  variantId: it.variantId,
                  quantity: it.quantity,
                }))
              )
              await assertCurrent()
              const operation = this.getInventoryOperationStatus(
                cart.cartId,
                paymentProvider,
                paymentRef
              )
              if (operation) {
                this.inventoryOperations.set(operation.operationKey, {
                  ...operation,
                  status: "deducted",
                })
              }
            } catch (error) {
              const operation = this.getInventoryOperationStatus(
                cart.cartId,
                paymentProvider,
                paymentRef
              )
              if (operation) {
                this.inventoryOperations.set(operation.operationKey, {
                  ...operation,
                  status: "unknown",
                })
              }
              this.upsertAnomaly({
                cartId: cart.cartId,
                paymentProvider,
                paymentRef,
                reason: "INVENTORY_DEDUCTION_UNKNOWN",
                resolution: "manual_review_queued",
              })
              throw error
            }
          }
          await assertCurrent()
          const sourceChangedDuringInventory =
            this.cartItemHash(sourceCart) !== completionCartHash
          if (sourceChangedDuringInventory) {
            this.blockInventoryReconciliation(paymentProvider, paymentRef, cart.cartId)
            throw new PlatformError(
              "IDEMPOTENCY_CONFLICT",
              `Cart "${cart.cartId}" changed during inventory completion; manual reconciliation is required.`,
              409
            )
          }
          const frozenAfterInventory = [
            ...(this.frozenCarts.get(cart.cartId)?.values() ?? []),
          ][0]
          const unresolvedAfterInventory =
            this.externalRefundSignals.has(paymentClaimKey) ||
            this.hasUnresolvedRefundRelationship({
              provider: paymentProvider,
              cartId: cart.cartId,
              paymentRef,
              relatedResourceRef: params.relatedResourceRef ?? params.providerRefForRefund,
            })
          if (frozenAfterInventory || unresolvedAfterInventory) {
            const reviewDisposition: PaymentDisposition =
              this.paymentDispositions.get(dispositionKey) ?? {
                cartId: cart.cartId,
                paymentProvider,
                paymentRef,
                refundTarget,
                paidAmount: params.paidAmount,
                paidCurrency: params.paidCurrency,
                reason: "UNVERIFIED_REFUND_RELATIONSHIP",
                blockingReasons: ["UNVERIFIED_REFUND_RELATIONSHIP"],
                resolution: "manual_review_queued",
                refundRecordId: null,
                refundRef: null,
              }
            reviewDisposition.resolution = "manual_review_queued"
            reviewDisposition.blockingReasons = [...new Set([
              ...(reviewDisposition.blockingReasons ?? [reviewDisposition.reason]),
              "UNVERIFIED_REFUND_RELATIONSHIP",
            ])]
            this.paymentDispositions.set(dispositionKey, reviewDisposition)
            this.upsertAnomaly({
              cartId: cart.cartId,
              paymentProvider,
              paymentRef,
              reason: "UNVERIFIED_REFUND_RELATIONSHIP",
              resolution: "manual_review_queued",
            })
            return this.dispositionOutcome(reviewDisposition, existingOrder)
          }
          if (
            this.cartInventoryClaims.get(cartClaimKey) !== claimOwner ||
            this.paymentInventoryClaims.get(paymentClaimKey) !== claimOwner ||
            this.resolvePaymentGroup(paymentProvider, params.paymentRef) !== paymentRef ||
            this.externalRefundSignals.has(paymentClaimKey) ||
            this.hasUnresolvedRefundRelationship({
              provider: paymentProvider,
              cartId: cart.cartId,
              paymentRef,
              relatedResourceRef: params.relatedResourceRef ?? params.providerRefForRefund,
            })
          ) {
            throw new PlatformError(
              "REQUEST_IN_PROGRESS",
              `Payment state changed during inventory completion for cart "${cart.cartId}"; no order snapshot was committed.`,
              409
            )
          }
        const orderId = `ord_${crypto
          .createHash("sha256")
          .update(`order.complete:${cart.cartId}`)
          .digest("hex")
          .slice(0, 40)}`
        const snapshotInput = {
          orderId,
          cartId: cart.cartId,
          locale: cart.locale,
          salesModeSnapshot: "online_purchase" as const,
          channelRef: params.paymentProvider,
          currencyCode: cart.currencyCode.toLowerCase(),
          totalAmount: expectedAmount,
          items: cart.items.map((it) => ({
            variantId: it.variantId,
            sku: it.sku,
            title: it.title,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
          })),
          shippingAddress: cart.shippingAddress,
          billingAddress: cart.billingAddress,
        }
        const previousSnapshot = this.snapshots.get(orderId)
        let snapshot: OrderSnapshot
        if (previousSnapshot) {
          const { createdAt: _createdAt, ...previousContent } = previousSnapshot
          if (canonicalizeJson(previousContent) !== canonicalizeJson(snapshotInput)) {
            throw new PlatformError(
              "IDEMPOTENCY_CONFLICT",
              `Cart "${cart.cartId}" completion content differs from its committed order snapshot.`,
              409
            )
          }
          snapshot = previousSnapshot
        } else {
          snapshot = this.snapshots.writeOnce({
            ...snapshotInput,
            createdAt: new Date().toISOString(),
          })
        }

        const orderRecord: CompletedOrderRecord = {
          orderId,
          cartId: cart.cartId,
          winningPaymentRef: paymentRef,
          winningPaymentProvider: paymentProvider,
          winningOrderRelationshipSource: params.orderRelationshipSource ?? "webhook",
          email: cart.email.trim().toLowerCase(),
          customerId: cart.customerId ?? null,
          currencyCode: cart.currencyCode.toLowerCase(),
          totalAmount: expectedAmount,
          platformStatus: "confirmed",
          snapshot,
        }

        this.ordersByCartId.set(cart.cartId, orderRecord)
        this.ordersById.set(orderId, orderRecord)
        this.ordersByPaymentGroup.set(
          this.paymentSignalKey(paymentProvider, paymentRef),
          orderRecord
        )
        this.holdOrderForInventoryReconciliation(paymentProvider, paymentRef, orderRecord)
        this.notificationEligibleOrders.add(orderRecord.orderId)
        await this.ensureOrderPlacedOutbox(orderRecord)

          return {
            type: "order",
            order: orderRecord,
            replayed: false,
          }
        } finally {
          if (this.cartInventoryClaims.get(cartClaimKey) === claimOwner) {
            this.cartInventoryClaims.delete(cartClaimKey)
          }
          if (this.paymentInventoryClaims.get(paymentClaimKey) === claimOwner) {
            this.paymentInventoryClaims.delete(paymentClaimKey)
          }
        }
      },
      { ownerId: `complete:${cart.cartId}:${paymentRefAtStart}:${crypto.randomUUID()}` }
    )
  }
}

// ============================================================================
// 4. Inquiry Lead (I-06 24h Window Dedupe) & Waitlist (I-07, N-07) Services
// ============================================================================

export interface InquiryLeadRecord {
  id: string
  productId: string
  productTitle: string
  variantId: string
  channel: InquiryChannel
  contact: string
  locale: string
  dedupeKey: string
  summaryText: string
  redirectUrl: string
  status: "new" | "following_up" | "converted" | "closed"
  version: number
  createdAt: number
}

export class InquiryLeadService {
  private readonly byDedupeKey = new Map<string, InquiryLeadRecord>()
  private readonly byId = new Map<string, InquiryLeadRecord>()

  constructor(private readonly dedupeWindowMs = 24 * 3_600_000) {}

  submitInquiry(input: {
    productId: string
    productTitle: string
    variantId: string
    variantTitle?: string
    pageUrl: string
    channel: InquiryChannel
    contact: string
    locale: string
    channelTarget: string
    now?: number
  }): { lead: InquiryLeadRecord; mergedExisting: boolean } {
    const now = input.now ?? Date.now()
    const bucket = Math.floor(now / this.dedupeWindowMs)
    const normalizedContact = input.contact.trim().toLowerCase()
    const dedupeKey = crypto
      .createHash("sha256")
      .update(`${normalizedContact}::${input.variantId}::${bucket}`)
      .digest("hex")

    const existing = this.byDedupeKey.get(dedupeKey)
    if (existing) {
      return { lead: { ...existing }, mergedExisting: true }
    }

    const summaryText =
      input.locale.startsWith("zh")
        ? `您好，我想咨询商品「${input.productTitle}」${input.variantTitle ? `（规格：${input.variantTitle}）` : ""}，链接：${input.pageUrl}`
        : `Hello, I would like to inquire about "${input.productTitle}"${input.variantTitle ? ` (Option: ${input.variantTitle})` : ""}. Link: ${input.pageUrl}`

    let redirectUrl = input.pageUrl
    if (input.channel === "whatsapp") {
      const phone = input.channelTarget.replace(/[^\d]/g, "")
      redirectUrl = `https://wa.me/${phone}?text=${encodeURIComponent(summaryText)}`
    } else if (input.channel === "email") {
      redirectUrl = `mailto:${input.channelTarget}?subject=${encodeURIComponent(input.productTitle)}&body=${encodeURIComponent(summaryText)}`
    } else if (input.channel === "wechat") {
      redirectUrl = input.channelTarget
    }

    const lead: InquiryLeadRecord = {
      id: `inq_${crypto.randomUUID()}`,
      productId: input.productId,
      productTitle: input.productTitle,
      variantId: input.variantId,
      channel: input.channel,
      contact: normalizedContact,
      locale: input.locale,
      dedupeKey,
      summaryText,
      redirectUrl,
      status: "new",
      version: 1,
      createdAt: now,
    }

    this.byDedupeKey.set(dedupeKey, lead)
    this.byId.set(lead.id, lead)
    return { lead: { ...lead }, mergedExisting: false }
  }

  updateStatus(
    leadId: string,
    toStatus: "following_up" | "converted" | "closed",
    expectVersion?: number
  ): InquiryLeadRecord {
    const res = applyMonotonicTransition(this.byId, "inquiry_lead", leadId, {
      to: toStatus,
      expectVersion,
    })
    if (!res.ok || !res.record) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Illegal inquiry lead status transition to "${toStatus}".`,
        409
      )
    }
    this.byDedupeKey.set(res.record.dedupeKey, res.record)
    return { ...res.record }
  }
}

export interface WaitlistEntryRecord {
  id: string
  productId: string
  variantId: string
  email: string
  locale: string
  status: string
  version: number
  createdAt: number
  notifiedAt: number | null
}

export class WaitlistService {
  private readonly byId = new Map<string, WaitlistEntryRecord>()
  private readonly uniqueVariantEmail = new Map<string, string>()

  constructor(private readonly outbox: OutboxService) {}

  register(input: {
    productId: string
    variantId: string
    email: string
    locale: string
    now?: number
  }): { entry: WaitlistEntryRecord; alreadyRegistered: boolean } {
    const normalizedEmail = input.email.trim().toLowerCase()
    const uk = `${input.variantId}::${normalizedEmail}`
    const existingId = this.uniqueVariantEmail.get(uk)
    if (existingId) {
      return {
        entry: { ...this.byId.get(existingId)! },
        alreadyRegistered: true,
      }
    }

    const entry: WaitlistEntryRecord = {
      id: `wl_${crypto.randomUUID()}`,
      productId: input.productId,
      variantId: input.variantId,
      email: normalizedEmail,
      locale: input.locale,
      status: "pending",
      version: 1,
      createdAt: input.now ?? Date.now(),
      notifiedAt: null,
    }
    this.byId.set(entry.id, entry)
    this.uniqueVariantEmail.set(uk, entry.id)
    return { entry: { ...entry }, alreadyRegistered: false }
  }

  /**
   * Triggered when variant inventory changes from 0 -> >0 (Scenario N-07):
   * transitions `pending -> notified` monotonically so oscillating stock never double-notifies.
   */
  async notifyRestockedVariant(variantId: string, now = Date.now()): Promise<number> {
    let notifiedCount = 0
    for (const entry of this.byId.values()) {
      if (entry.variantId !== variantId) continue
      const dedupeKey = `restock:${entry.id}`
      if (entry.status === "notified") {
        // The monotonic entry transition may have committed before the first
        // queue publish failed. Later restock scans must repair that Outbox
        // message instead of skipping the notified entry forever.
        const existing = this.outbox.findByDedupeKey(
          "notification.restock_alert",
          dedupeKey
        )
        if (existing?.status === "pending") {
          await this.outbox.ensureScheduled(existing.id, now)
        }
        continue
      }
      if (entry.status !== "pending") continue
      const tr = applyMonotonicTransition(this.byId, "waitlist_entry", entry.id, {
        from: ["pending"],
        to: "notified",
        patch: { notifiedAt: now },
      })
      if (tr.ok && !tr.alreadyInTarget) {
        await this.outbox.enqueue({
          topic: "notification.restock_alert",
          dedupeKey,
          payload: {
            waitlistEntryId: entry.id,
            variantId: entry.variantId,
            productId: entry.productId,
            email: entry.email,
            locale: entry.locale,
          },
          now,
        })
        notifiedCount += 1
      }
    }
    return notifiedCount
  }
}

// ============================================================================
// 5. Overseas Account System: Email OTP, Verified OAuth/Host SSO & Safe Order Claim
// ============================================================================

export interface CustomerAccountRecord {
  id: string
  email: string
  emailVerified: boolean
  authProviders: Set<string>
  externalUserIds: Set<string>
  marketingOptIn: boolean
  marketingConsentAt: string | null
  countryCode: string | null
  createdAt: string
}

interface OneTimeOtpChallenge {
  id: string
  email: string
  codeHash: string
  purpose: "login" | "guest_order_lookup"
  orderId?: string
  consumed: boolean
  consumedByAttemptId?: string
  consumedResult?:
    | { purpose: "login"; customer: CustomerAccountRecord; claimedOrderIds: string[] }
    | { purpose: "guest_order_lookup"; orderId: string; email: string }
  expiresAt: number
}

export class OverseasAccountService {
  private readonly customersByEmail = new Map<string, CustomerAccountRecord>()
  private readonly customersById = new Map<string, CustomerAccountRecord>()
  private readonly challenges = new Map<string, OneTimeOtpChallenge>()

  constructor(
    private readonly outbox: OutboxService,
    private readonly orders: CartCompletionOrchestrator
  ) {}

  private hashCode(code: string): string {
    return crypto.createHash("sha256").update(code.trim()).digest("hex")
  }

  /**
   * Issues a 6-digit passwordless Email OTP (for login or cross-device guest order lookup)
   * and delivers it asynchronously via the platform Outbox (zero international SMS cost).
   */
  async requestEmailOtp(input: {
    email: string
    locale: string
    purpose: "login" | "guest_order_lookup"
    orderId?: string
    fixedCodeForTest?: string
    now?: number
  }): Promise<{ challengeId: string; expiresAt: number }> {
    const email = input.email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new PlatformError("AUTH_REQUIRED", "Invalid email address format.", 400)
    }

    if (input.purpose === "guest_order_lookup") {
      if (!input.orderId) {
        throw new PlatformError("AUTH_REQUIRED", "Order ID is required for guest lookup.", 400)
      }
      const order = this.orders.getOrderById(input.orderId)
      if (!order || order.email !== email) {
        throw new PlatformError(
          "AUTH_REQUIRED",
          "Order not found for the provided email address.",
          404
        )
      }
    }

    const now = input.now ?? Date.now()
    const code =
      input.fixedCodeForTest ??
      String(crypto.randomInt(100_000, 1_000_000))
    const challengeId = `otp_${crypto.randomUUID()}`
    const expiresAt = now + 10 * 60_000

    this.challenges.set(challengeId, {
      id: challengeId,
      email,
      codeHash: this.hashCode(code),
      purpose: input.purpose,
      orderId: input.orderId,
      consumed: false,
      expiresAt,
    })

    await this.outbox.enqueue({
      topic: "notification.email_otp",
      dedupeKey: `otp:${challengeId}`,
      payload: {
        email,
        locale: input.locale,
        purpose: input.purpose,
        code,
        expiresInMinutes: 10,
      },
      now,
    })

    return { challengeId, expiresAt }
  }

  /**
   * Verifies a one-time Email OTP (Scenario I-09 single-use token):
   * - On login purpose: creates or links verified Customer and auto-claims historical guest orders!
   * - On guest_order_lookup purpose: grants verified read/return access to that specific order!
   */
  verifyEmailOtp(input: {
    challengeId: string
    code: string
    countryCode?: string
    marketingOptIn?: boolean
    /**
     * Stable platform-internal attempt reference (not a client-supplied key).
     * The same attempt may recover the first verification result after a crash;
     * a different attempt may not consume an already-used OTP again.
     */
    attemptId?: string
    now?: number
  }):
    | { purpose: "login"; customer: CustomerAccountRecord; claimedOrderIds: string[]; alreadyConsumed: boolean }
    | { purpose: "guest_order_lookup"; orderId: string; email: string; alreadyConsumed: boolean } {
    const ch = this.challenges.get(input.challengeId)
    if (!ch) {
      throw new PlatformError("AUTH_REQUIRED", "Verification challenge not found.", 401)
    }

    const now = input.now ?? Date.now()
    if (ch.expiresAt < now) {
      throw new PlatformError("AUTH_REQUIRED", "Verification code has expired.", 401)
    }

    if (this.hashCode(input.code) !== ch.codeHash) {
      throw new PlatformError("AUTH_REQUIRED", "Incorrect verification code.", 401)
    }

    // I-09: an OTP can be consumed once. Only the same platform-internal
    // attempt may recover its recorded result; a new key/attempt must fail.
    if (ch.consumed) {
      if (
        !input.attemptId ||
        ch.consumedByAttemptId !== input.attemptId ||
        !ch.consumedResult
      ) {
        throw new PlatformError(
          "AUTH_REQUIRED",
          "Verification code has already been used. Request a new code.",
          401
        )
      }
      return { ...ch.consumedResult, alreadyConsumed: true }
    }

    const attemptId = input.attemptId ?? `otp-direct-${crypto.randomUUID()}`
    ch.consumed = true
    ch.consumedByAttemptId = attemptId

    if (ch.purpose === "guest_order_lookup") {
      const result = {
        purpose: "guest_order_lookup" as const,
        orderId: ch.orderId!,
        email: ch.email,
      }
      ch.consumedResult = result
      return { ...result, alreadyConsumed: false }
    }

    const { customer, claimedOrderIds } = this.upsertVerifiedCustomer({
      email: ch.email,
      provider: "email_otp",
      countryCode: input.countryCode,
      marketingOptIn: input.marketingOptIn,
    })

    const result = {
      purpose: "login" as const,
      customer,
      claimedOrderIds,
    }
    ch.consumedResult = result
    return { ...result, alreadyConsumed: false }
  }

  /**
   * Registers an unverified email/password customer.
   * Note: Unverified email accounts do NOT auto-claim historical guest orders
   * until email ownership is verified (prevents address-leak account squatting!).
   */
  registerUnverifiedEmailCustomer(input: {
    email: string
    countryCode?: string
    marketingOptIn?: boolean
  }): CustomerAccountRecord {
    const email = input.email.trim().toLowerCase()
    const existing = this.customersByEmail.get(email)
    if (existing) {
      return this.cloneCustomer(existing)
    }

    const strictOptIn = requiresExplicitMarketingOptIn(input.countryCode ?? "")
    const optedIn = strictOptIn ? input.marketingOptIn === true : Boolean(input.marketingOptIn)

    const customer: CustomerAccountRecord = {
      id: `cus_${crypto.randomUUID()}`,
      email,
      emailVerified: false,
      authProviders: new Set(["emailpass"]),
      externalUserIds: new Set(),
      marketingOptIn: optedIn,
      marketingConsentAt: optedIn ? new Date().toISOString() : null,
      countryCode: input.countryCode?.trim().toLowerCase() ?? null,
      createdAt: new Date().toISOString(),
    }

    this.customersByEmail.set(email, customer)
    this.customersById.set(customer.id, customer)
    return this.cloneCustomer(customer)
  }

  /**
   * Links or creates a verified Customer from Google OAuth, Sign in with Apple,
   * Email OTP, or the Trusted Host Site SSO Bridge (`resolveHostUser`),
   * and safely claims all historical guest orders for that verified email (I-11).
   */
  upsertVerifiedCustomer(input: {
    email: string
    provider: "email_otp" | "google" | "apple" | "host_sso"
    externalUserId?: string
    countryCode?: string
    marketingOptIn?: boolean
  }): { customer: CustomerAccountRecord; claimedOrderIds: string[] } {
    const email = input.email.trim().toLowerCase()
    let customer = this.customersByEmail.get(email)

    const strictOptIn = requiresExplicitMarketingOptIn(input.countryCode ?? "")
    const optedIn = strictOptIn ? input.marketingOptIn === true : Boolean(input.marketingOptIn)

    if (!customer) {
      customer = {
        id: `cus_${crypto.randomUUID()}`,
        email,
        emailVerified: true,
        authProviders: new Set([input.provider]),
        externalUserIds: new Set(input.externalUserId ? [input.externalUserId] : []),
        marketingOptIn: optedIn,
        marketingConsentAt: optedIn ? new Date().toISOString() : null,
        countryCode: input.countryCode?.trim().toLowerCase() ?? null,
        createdAt: new Date().toISOString(),
      }
      this.customersByEmail.set(email, customer)
      this.customersById.set(customer.id, customer)
    } else {
      customer.emailVerified = true
      customer.authProviders.add(input.provider)
      if (input.externalUserId) {
        customer.externalUserIds.add(input.externalUserId)
      }
      if (input.marketingOptIn === true && !customer.marketingOptIn) {
        customer.marketingOptIn = true
        customer.marketingConsentAt = new Date().toISOString()
      }
    }

    const claimedOrderIds = this.claimGuestOrdersForCustomer(customer.id)
    return { customer: this.cloneCustomer(customer), claimedOrderIds }
  }

  /**
   * Claims historical guest orders matching the customer's email (Scenario I-11).
   * Rejects with `AUTH_REQUIRED` if `emailVerified === false` to prevent address disclosure!
   */
  claimGuestOrdersForCustomer(customerId: string): string[] {
    const customer = this.customersById.get(customerId)
    if (!customer) {
      throw new PlatformError("AUTH_REQUIRED", "Customer account not found.", 401)
    }
    if (!customer.emailVerified) {
      throw new PlatformError(
        "AUTH_REQUIRED",
        "Email ownership must be verified via OTP or OAuth before claiming historical guest orders.",
        403
      )
    }

    const matchingOrders = this.orders.listOrdersByEmail(customer.email)
    const claimed: string[] = []
    for (const ord of matchingOrders) {
      if (!ord.customerId || ord.customerId === customer.id) {
        this.orders.assignCustomerToOrder(ord.orderId, customer.id)
        claimed.push(ord.orderId)
      }
    }
    return claimed
  }

  getCustomerById(customerId: string): CustomerAccountRecord | undefined {
    const found = this.customersById.get(customerId)
    return found ? this.cloneCustomer(found) : undefined
  }

  private cloneCustomer(c: CustomerAccountRecord): CustomerAccountRecord {
    return {
      ...c,
      authProviders: new Set(c.authProviders),
      externalUserIds: new Set(c.externalUserIds),
    }
  }
}
