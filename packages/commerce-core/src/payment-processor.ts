import { getCurrencyDecimals } from "@exportshop/tenant-config"
import { providerIdentity } from "./external-operation.js"
import type {
  CartCompletionOrchestrator,
  CompleteCartState,
} from "./domain-services.js"
import type { ExternalOperationAdapter } from "./external-operation.js"
import type { RefundPaymentRequest } from "./payment-webhooks.js"
import type {
  WebhookInboxRecord,
  WebhookInboxService,
  WebhookProcessDecision,
} from "./inbox-outbox.js"
import { normalizedEventFromInboxPayload, type NormalizedPaymentEvent } from "./payment-webhooks.js"

export interface PaymentCompletionDependencies {
  /**
   * Loads current cart + locked payment snapshot from the platform/Medusa adapter.
   * Return null while the local cart is not visible yet (P-09 deferral).
   */
  loadCart: (cartId: string) => Promise<CompleteCartState | null>
  deductInventory: (items: Array<{ variantId: string; quantity: number }>) => Promise<void>
  refundAdapter?: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }>
  /** Preferred explicit per-provider refund routing. */
  refundAdapters?: Partial<
    Record<
      "stripe" | "paypal",
      ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }>
    >
  >
  p06Policy?: "auto_refund" | "manual_review"
  /**
   * Server-side PayPal capture lookup. The adapter must verify the capture and
   * return its checkout/order relationship, not merely echo an arbitrary ID.
   */
  resolvePayPalOrderId?: (input: {
    captureId: string
    event: NormalizedPaymentEvent
  }) => Promise<PayPalOrderRelationship | null>
  /** Server-side Stripe Charge lookup used to bind ch_* refunds to pi_* groups. */
  resolveStripeCharge?: (input: {
    chargeId: string
    event: NormalizedPaymentEvent
  }) => Promise<StripeChargeRelationship | null>
}

export interface StripeChargeRelationship {
  chargeId: string
  paymentIntentId: string
  verified: true
}

export interface PayPalOrderRelationship {
  captureId: string
  orderId: string
  cartId: string
  verified: true
}

export type PaymentProcessResult = WebhookProcessDecision & {
  event: NormalizedPaymentEvent | null
}

function ignored(): PaymentProcessResult {
  return { outcome: "ignored", event: null }
}

function defer(reason: string, event: NormalizedPaymentEvent | null): PaymentProcessResult {
  return { outcome: "defer", reason, event }
}

/**
 * Maps verified provider events to the single cart completion entry point.
 * This class deliberately does not query or mutate Medusa itself; the host
 * must provide a real cart loader/inventory/refund adapter.
 */
export class PaymentWebhookProcessor {
  constructor(
    private readonly completion: CartCompletionOrchestrator,
    private readonly deps: PaymentCompletionDependencies
  ) {}

  async processRecord(record: WebhookInboxRecord): Promise<PaymentProcessResult> {
    const event = normalizedEventFromInboxPayload(record.payload)
    let result: PaymentProcessResult | null = null
    let processingError: unknown = null
    try {
      result = await this.processRecordInternal(record)
    } catch (error) {
      processingError = error
    }

    if (event) {
      try {
        await this.completion.ensureOrderNotificationsForEvent(this.notificationRefs(event))
      } catch (compensationError) {
        const deferredReason = result?.outcome === "defer"
          ? result.reason
          : null
        const primaryError = processingError ??
          (deferredReason ? new Error(`Payment processing deferred: ${deferredReason}`) : null)
        if (primaryError) {
          const processingMessage = primaryError instanceof Error
            ? primaryError.message
            : String(primaryError)
          const compensationMessage = compensationError instanceof Error
            ? compensationError.message
            : String(compensationError)
          throw new AggregateError(
            [primaryError, compensationError],
            `${processingMessage}; order-notification compensation failed: ${compensationMessage}`
          )
        }
        throw compensationError
      }
    }
    if (processingError) throw processingError
    if (!result) throw new Error("Payment processor returned no result")
    return result
  }

  private notificationRefs(event: NormalizedPaymentEvent): {
    cartId: string | null
    paymentProvider: string
    paymentRefs: Array<string | null | undefined>
  } {
    return {
      cartId: event.cartId,
      paymentProvider: event.provider,
      paymentRefs: [
        event.paymentGroupRef,
        event.paymentRef,
        event.resourceRef,
        event.relatedResourceRef,
        event.providerRefForRefund,
      ],
    }
  }

  private async processRecordInternal(
    record: WebhookInboxRecord
  ): Promise<PaymentProcessResult> {
    const event = normalizedEventFromInboxPayload(record.payload)
    if (!event) return ignored()

    if (event.status === "failed") {
      return { outcome: "ignored", event }
    }
    if (event.status !== "succeeded" && event.status !== "refunded") {
      return { outcome: "ignored", event }
    }
    if (!event.cartId && event.status !== "refunded") return ignored()
    if (!event.paymentRef && event.status !== "refunded") {
      return defer("payment event has no payment reference", event)
    }
    if (
      event.status === "succeeded" &&
      (event.amountMinor === null || !event.currencyCode)
    ) {
      return defer("payment amount or currency is not available yet", event)
    }

    let eventCartId = event.cartId
    let paymentGroupRef = event.paymentGroupRef ?? event.paymentRef
    let orderRelationshipSource: "webhook" | "lookup" = "webhook"
    if (
      event.provider === "paypal" &&
      event.eventType.startsWith("PAYMENT.CAPTURE.") &&
      (event.orderRelationshipVerified !== true || !event.paymentGroupRef)
    ) {
      const captureId = event.providerRefForRefund ?? event.paymentRef
      if (!captureId) return defer("PayPal capture event has no capture reference", event)
      const refundObserved = event.status === "refunded"
      await this.completion.recordUnverifiedPaymentRelationship({
        paymentProvider: event.provider,
        paymentRef: captureId,
        cartId: refundObserved ? eventCartId : null,
        reason: "PAYPAL_ORDER_LOOKUP_PENDING",
        refundObserved,
      })
      if (!this.deps.resolvePayPalOrderId) {
        await this.completion.recordUnverifiedPaymentRelationship({
          paymentProvider: event.provider,
          paymentRef: captureId,
          cartId: refundObserved ? eventCartId : null,
          reason: "PAYPAL_ORDER_LOOKUP_UNAVAILABLE",
          refundObserved,
        })
        return defer(
          `PayPal order relationship for capture ${captureId} is unverified; configure server-side lookup`,
          event
        )
      }
      const relationship = await this.deps.resolvePayPalOrderId({ captureId, event })
      const resolvedOrderId = relationship?.orderId?.trim() ?? ""
      const resolvedCartId = relationship?.cartId?.trim() ?? ""
      if (
        relationship?.verified !== true ||
        relationship.captureId !== captureId ||
        !resolvedCartId ||
        (eventCartId !== null && eventCartId !== resolvedCartId) ||
        !resolvedOrderId ||
        resolvedOrderId === captureId ||
        resolvedOrderId === event.resourceRef
      ) {
        await this.completion.recordUnverifiedPaymentRelationship({
          paymentProvider: event.provider,
          paymentRef: captureId,
          cartId: event.status === "refunded" ? eventCartId : null,
          reason: "PAYPAL_ORDER_LOOKUP_UNAVAILABLE",
          refundObserved: event.status === "refunded",
        })
        return defer(`PayPal order relationship for capture ${captureId} is unverified`, event)
      }
      eventCartId = resolvedCartId
      if (!await this.completion.bindPaymentAlias(event.provider, captureId, resolvedOrderId, eventCartId)) {
        return defer(`PayPal capture ${captureId} conflicts with a known order group`, event)
      }
      paymentGroupRef = resolvedOrderId
      orderRelationshipSource = "lookup"
    }

    if (
      event.provider === "stripe" &&
      event.eventType.startsWith("charge.") &&
      !event.paymentRef?.startsWith("pi_")
    ) {
      const chargeId = event.resourceRef?.startsWith("ch_")
        ? event.resourceRef
        : event.paymentRef?.startsWith("ch_")
          ? event.paymentRef
          : event.resourceRef
      if (!chargeId) return defer("Stripe charge has no resource reference", event)
      const refundObserved = event.status === "refunded"
      await this.completion.recordUnverifiedPaymentRelationship({
        paymentProvider: event.provider,
        paymentRef: chargeId,
        cartId: refundObserved ? eventCartId : null,
        reason: "STRIPE_PAYMENT_RELATIONSHIP_PENDING",
        refundObserved,
      })
      if (!this.deps.resolveStripeCharge) {
        await this.completion.recordUnverifiedPaymentRelationship({
          paymentProvider: event.provider,
          paymentRef: chargeId,
          cartId: event.status === "refunded" ? eventCartId : null,
          reason: "STRIPE_PAYMENT_RELATIONSHIP_UNAVAILABLE",
          refundObserved: event.status === "refunded",
        })
        return defer(
          `Stripe payment relationship for charge ${chargeId} is unverified; configure server-side lookup`,
          event
        )
      }
      const relationship = await this.deps.resolveStripeCharge({ chargeId, event })
      const paymentIntentId = relationship?.paymentIntentId?.trim() ?? ""
      if (
        relationship?.verified !== true ||
        relationship.chargeId !== chargeId ||
        !paymentIntentId ||
        paymentIntentId === chargeId
      ) {
        await this.completion.recordUnverifiedPaymentRelationship({
          paymentProvider: event.provider,
          paymentRef: chargeId,
          cartId: event.status === "refunded" ? eventCartId : null,
          reason: "STRIPE_PAYMENT_RELATIONSHIP_UNAVAILABLE",
          refundObserved: event.status === "refunded",
        })
        return defer(`Stripe payment relationship for charge ${chargeId} is unverified`, event)
      }
      if (!await this.completion.bindPaymentAlias(event.provider, chargeId, paymentIntentId, eventCartId)) {
        return defer(`Stripe charge ${chargeId} conflicts with a known payment group`, event)
      }
      paymentGroupRef = paymentIntentId
      orderRelationshipSource = "lookup"
    }

    if (!paymentGroupRef) {
      await this.completion.recordUnverifiedPaymentRelationship({
        paymentProvider: event.provider,
        paymentRef: event.resourceRef ?? event.eventId,
        cartId: event.status === "refunded" ? eventCartId : null,
        reason: "PAYMENT_GROUP_RELATIONSHIP_MISSING",
        refundObserved: event.status === "refunded",
      })
      return defer("payment group relationship is unverified", event)
    }
    paymentGroupRef = this.completion.resolvePaymentGroup(event.provider, paymentGroupRef)
    const relatedResourceRef =
      event.relatedResourceRef ??
      (event.resourceRef?.startsWith("ch_") ? event.resourceRef : null)
    if (relatedResourceRef) {
      if (!await this.completion.bindPaymentAlias(event.provider, relatedResourceRef, paymentGroupRef, eventCartId)) {
        return defer(`Payment resource ${relatedResourceRef} conflicts with a known order group`, event)
      }
    }

    if (event.status === "succeeded" && this.completion.hasUnresolvedRefundRelationship({
      provider: event.provider,
      cartId: eventCartId,
      paymentRef: paymentGroupRef,
      relatedResourceRef,
    })) {
      return defer("a provider refund relationship is still unresolved; completion is paused", event)
    }

    if (event.status === "refunded") {
      const registered = await this.completion.registerExternalRefund({
        cartId: eventCartId,
        paymentProvider: event.provider,
        paymentRef: paymentGroupRef,
        refundTarget: event.providerRefForRefund ?? event.paymentRef,
        refundAmount:
          event.amountMinor === null || !event.currencyCode
            ? null
            : event.amountMinor / 10 ** getCurrencyDecimals(event.currencyCode),
        refundCurrency: event.currencyCode,
      })
      if (registered.outcome === "deferred") return defer(registered.reason, event)
      return { outcome: "processed", event }
    }

    if (!eventCartId) return ignored()
    const cart = await this.deps.loadCart(eventCartId)
    if (!cart) return defer(`cart ${eventCartId} is not available yet`, event)
    if (event.amountMinor === null || !event.currencyCode) {
      return defer("payment amount or currency is not available yet", event)
    }

    const routedAdapter = this.deps.refundAdapters?.[event.provider]
    const legacyAdapter = this.deps.refundAdapter
    const refundAdapter =
      routedAdapter ??
      (legacyAdapter && providerIdentity(legacyAdapter.provider) === event.provider
        ? legacyAdapter
        : undefined)
    if (!refundAdapter) {
      return defer(`no refund adapter configured for provider ${event.provider}`, event)
    }

    const outcome = await this.completion.completeCartOnce({
      cart,
      paymentProvider: event.provider,
      paymentRef: paymentGroupRef,
      orderRelationshipSource,
      providerRefForRefund: event.providerRefForRefund ?? event.paymentRef ?? undefined,
      relatedResourceRef,
      // The orchestrator uses major units and normalizes by currency decimals.
      paidAmount: event.amountMinor / 10 ** getCurrencyDecimals(event.currencyCode),
      paidCurrency: event.currencyCode,
      p06Policy: this.deps.p06Policy ?? "manual_review",
      refundAdapter,
      deductInventory: this.deps.deductInventory,
    })
    if (
      outcome.type === "paid_pending_resolution" &&
      outcome.reason === "UNVERIFIED_REFUND_RELATIONSHIP"
    ) {
      return defer(
        `refund relationship for ${event.provider}/${paymentGroupRef} is unresolved; completion remains paused`,
        event
      )
    }
    if (outcome.type === "paid_pending_resolution" && outcome.resolution === "refund_pending") {
      return defer(
        `refund for ${event.provider}/${paymentGroupRef} is unresolved and must be retried with its stable key`,
        event
      )
    }
    if (outcome.type === "order" && outcome.unresolvedRelationship === true) {
      return defer(
        `refund relationship for ${event.provider}/${paymentGroupRef} is unresolved; existing order remains on manual hold`,
        event
      )
    }
    if (outcome.type === "order" && outcome.duplicatePaymentRefundPending === true) {
      return defer(
        `duplicate-payment refund for ${event.provider}/${paymentGroupRef} is unresolved`,
        event
      )
    }
    return { outcome: "processed", event }
  }
}

export interface LocalQueueWorkerOptions {
  inbox: WebhookInboxService
  processPayment: (record: WebhookInboxRecord) => Promise<WebhookProcessDecision>
  now?: () => number
}

/**
 * Explicit one-shot dispatcher for tests/local development. It drains only one
 * record per call and never claims this is a PostgreSQL-backed pg-boss worker.
 * The host can invoke it from a timer or queue consumer.
 */
export async function processOneDueWebhook(
  options: LocalQueueWorkerOptions,
  inboxId: string
): Promise<WebhookInboxRecord> {
  const now = options.now?.() ?? Date.now()
  const before = options.inbox.getRecord(inboxId)
  if (!before) throw new Error(`Webhook inbox record "${inboxId}" not found.`)
  if (
    before.nextRetryAt !== null &&
    before.nextRetryAt > now &&
    before.status === "deferred"
  ) {
    return before
  }
  return options.inbox.processInboxRecord(inboxId, options.processPayment, now)
}

export async function drainPaymentWebhookIds(
  options: LocalQueueWorkerOptions,
  inboxIds: readonly string[]
): Promise<WebhookInboxRecord[]> {
  const results: WebhookInboxRecord[] = []
  for (const inboxId of inboxIds) {
    results.push(await processOneDueWebhook(options, inboxId))
  }
  return results
}
