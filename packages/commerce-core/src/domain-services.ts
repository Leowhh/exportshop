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
  type ExternalOperationAdapter,
} from "./external-operation.js"
import { deriveExternalIdempotencyKey } from "./idempotency.js"
import { OutboxService } from "./inbox-outbox.js"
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
  email: string
  customerId: string | null
  currencyCode: string
  totalAmount: number
  platformStatus: "confirmed" | "payment_received_pending_review"
  snapshot: OrderSnapshot
}

export type CompleteCartOutcome =
  | {
      type: "order"
      order: CompletedOrderRecord
      replayed: boolean
      duplicatePaymentAutoRefunded?: boolean
    }
  | {
      type: "paid_pending_resolution"
      resolution: "auto_refunded" | "manual_review_queued"
      reason: "AMOUNT_MISMATCH" | "INSUFFICIENT_INVENTORY" | "PRODUCT_UNAVAILABLE"
      refundRef?: string | null
    }

export class CartCompletionOrchestrator {
  private readonly ordersByCartId = new Map<string, CompletedOrderRecord>()
  private readonly ordersById = new Map<string, CompletedOrderRecord>()
  private readonly pendingPaidAnomalies: Array<{
    cartId: string
    paymentRef: string
    reason: string
    resolution: string
  }> = []

  constructor(
    private readonly locks: BusinessLockManager,
    private readonly snapshots: ImmutableOrderSnapshotStore,
    private readonly outbox: OutboxService,
    private readonly externalLedger: ExternalOperationLedger
  ) {}

  getOrderById(orderId: string): CompletedOrderRecord | undefined {
    return this.ordersById.get(orderId)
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

  /**
   * Single unified cart completion entry shared by webhook callback, buyer return page,
   * and scheduled payment lookup job (idempotency-design.md Section 4.3).
   */
  async completeCartOnce(params: {
    cart: CompleteCartState
    paymentProvider: string
    paymentRef: string
    paidAmount: number
    paidCurrency: string
    p06Policy?: "auto_refund" | "manual_review"
    refundAdapter: ExternalOperationAdapter<
      { paymentRef: string; amount: number; currency: string; reason: string },
      { providerRef: string }
    >
    deductInventory: (items: Array<{ variantId: string; quantity: number }>) => Promise<void>
  }): Promise<CompleteCartOutcome> {
    const { cart, paymentRef } = params
    const policy = params.p06Policy ?? "auto_refund"

    return this.locks.withLocks(
      [`cart:${cart.cartId}`],
      async () => {
        const existingOrder = this.ordersByCartId.get(cart.cartId)
        if (existingOrder) {
          // I-02 / P-03 / P-04: Same payment reference -> pure idempotent replay
          if (existingOrder.winningPaymentRef === paymentRef) {
            return {
              type: "order",
              order: existingOrder,
              replayed: true,
            }
          }

          // P-05: Second distinct successful payment arrived for an already-completed cart!
          // Automatically issue idempotent full refund for the surplus payment.
          const refundKey = deriveExternalIdempotencyKey({
            type: "payment.refund",
            refundRecordId: `dup_${cart.cartId}_${paymentRef}`,
          })
          await this.externalLedger.runExternal(
            {
              opType: "payment.refund",
              entityType: "refund",
              entityId: `dup_${cart.cartId}_${paymentRef}`,
              idempotencyKey: refundKey,
              request: {
                paymentRef,
                amount: params.paidAmount,
                currency: params.paidCurrency,
                reason: "duplicate_payment_for_completed_cart",
              },
            },
            params.refundAdapter
          )
          this.pendingPaidAnomalies.push({
            cartId: cart.cartId,
            paymentRef,
            reason: "DUPLICATE_PAYMENT_ON_CART",
            resolution: "auto_refunded",
          })

          return {
            type: "order",
            order: existingOrder,
            replayed: true,
            duplicatePaymentAutoRefunded: true,
          }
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

        let anomalyReason:
          | "AMOUNT_MISMATCH"
          | "INSUFFICIENT_INVENTORY"
          | "PRODUCT_UNAVAILABLE"
          | null = null

        if (
          params.paidCurrency.trim().toLowerCase() !==
            cart.currencyCode.trim().toLowerCase() ||
          actualPaid !== expectedAmount ||
          currentTotal !== expectedAmount
        ) {
          anomalyReason = "AMOUNT_MISMATCH"
        } else if (
          cart.items.some(
            (it) => !it.isPublished || it.salesMode !== "online_purchase"
          )
        ) {
          anomalyReason = "PRODUCT_UNAVAILABLE"
        } else if (
          cart.items.some((it) => it.availableInventory < it.quantity)
        ) {
          anomalyReason = "INSUFFICIENT_INVENTORY"
        }

        if (anomalyReason) {
          if (policy === "auto_refund") {
            const refundId = `p06_${cart.cartId}_${paymentRef}`
            const refundRes = await this.externalLedger.runExternal(
              {
                opType: "payment.refund",
                entityType: "refund",
                entityId: refundId,
                idempotencyKey: deriveExternalIdempotencyKey({
                  type: "payment.refund",
                  refundRecordId: refundId,
                }),
                request: {
                  paymentRef,
                  amount: actualPaid,
                  currency: params.paidCurrency,
                  reason: anomalyReason.toLowerCase(),
                },
              },
              params.refundAdapter
            )
            this.pendingPaidAnomalies.push({
              cartId: cart.cartId,
              paymentRef,
              reason: anomalyReason,
              resolution: "auto_refunded",
            })
            return {
              type: "paid_pending_resolution",
              resolution: "auto_refunded",
              reason: anomalyReason,
              refundRef: refundRes.providerRef,
            }
          }

          this.pendingPaidAnomalies.push({
            cartId: cart.cartId,
            paymentRef,
            reason: anomalyReason,
            resolution: "manual_review_queued",
          })
          return {
            type: "paid_pending_resolution",
            resolution: "manual_review_queued",
            reason: anomalyReason,
          }
        }

        // Deduct inventory atomically, create order, write immutable snapshot, enqueue confirmation email
        await params.deductInventory(
          cart.items.map((it) => ({
            variantId: it.variantId,
            quantity: it.quantity,
          }))
        )

        const orderId = `ord_${crypto.randomUUID()}`
        const snapshot = this.snapshots.writeOnce({
          orderId,
          cartId: cart.cartId,
          locale: cart.locale,
          salesModeSnapshot: "online_purchase",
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
          createdAt: new Date().toISOString(),
        })

        const orderRecord: CompletedOrderRecord = {
          orderId,
          cartId: cart.cartId,
          winningPaymentRef: paymentRef,
          email: cart.email.trim().toLowerCase(),
          customerId: cart.customerId ?? null,
          currencyCode: cart.currencyCode.toLowerCase(),
          totalAmount: expectedAmount,
          platformStatus: "confirmed",
          snapshot,
        }

        this.ordersByCartId.set(cart.cartId, orderRecord)
        this.ordersById.set(orderId, orderRecord)

        await this.outbox.enqueue({
          topic: "notification.order_placed",
          dedupeKey: `order_placed:${orderId}:${cart.locale}`,
          payload: {
            orderId,
            email: orderRecord.email,
            locale: cart.locale,
            totalAmount: orderRecord.totalAmount,
            currencyCode: orderRecord.currencyCode,
          },
        })

        return {
          type: "order",
          order: orderRecord,
          replayed: false,
        }
      },
      { ownerId: `complete:${cart.cartId}:${paymentRef}:${crypto.randomUUID()}` }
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
      if (entry.variantId !== variantId || entry.status !== "pending") continue
      const tr = applyMonotonicTransition(this.byId, "waitlist_entry", entry.id, {
        from: ["pending"],
        to: "notified",
        patch: { notifiedAt: now },
      })
      if (tr.ok && !tr.alreadyInTarget) {
        await this.outbox.enqueue({
          topic: "notification.restock_alert",
          dedupeKey: `restock:${entry.id}`,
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
