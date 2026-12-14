import crypto from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import {
  BusinessLockManager,
  CartCompletionOrchestrator,
  ExternalOperationLedger,
  ImmutableOrderSnapshotStore,
  InMemoryQueueScheduler,
  OutboxService,
  PaymentWebhookProcessor,
  PayPalWebhookVerifier,
  StripeWebhookVerifier,
  WaitlistService,
  WebhookInboxService,
  deriveExternalIdempotencyKey,
  handlePlatformWebhookRequest,
  normalizedEventFromInboxPayload,
  type CompleteCartState,
  type PayPalOrderRelationship,
  type RefundPaymentRequest,
  type ExternalOperationAdapter,
  type WebhookInboxRecord,
  type WebhookProcessDecision,
} from "@exportshop/commerce-core"

const NOW = Date.parse("2026-12-13T10:00:00.000Z")
const SECRET = "whsec_test_only_not_a_real_secret"

function stripeSignature(body: string, timestamp = Math.floor(NOW / 1000), secret = SECRET) {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex")
  return `t=${timestamp},v1=${digest}`
}

function stripeEvent(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    id: "evt_stripe_001",
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: "pi_stripe_001",
        amount: 9800,
        currency: "usd",
        metadata: { cart_id: "cart_001" },
        ...overrides,
      },
    },
  })
}

function paypalEvent() {
  return {
    id: "WH-PE-001",
    event_type: "PAYMENT.CAPTURE.COMPLETED",
    resource: {
      id: "capture_001",
      custom_id: "cart_001",
      amount: { value: "98.00", currency_code: "USD" },
    },
  }
}

function paypalHeaders() {
  return {
    "paypal-auth-algo": "SHA256withRSA",
    "paypal-cert-url": "https://api.paypal.com/cert.pem",
    "paypal-transmission-id": "transmission_001",
    "paypal-transmission-sig": "signature_001",
    "paypal-transmission-time": new Date(NOW).toISOString(),
  }
}

describe("payment provider signature verification", () => {
  it("accepts a valid Stripe signature and normalizes the event", async () => {
    const rawBody = stripeEvent()
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    const verified = await verifier.verifyAndParse({
      rawBody,
      headers: { "stripe-signature": stripeSignature(rawBody) },
      now: NOW,
    })
    expect(verified.event).toMatchObject({
      provider: "stripe",
      eventId: "evt_stripe_001",
      eventType: "payment_intent.succeeded",
      paymentRef: "pi_stripe_001",
      cartId: "cart_001",
      amountMinor: 9800,
      currencyCode: "usd",
      status: "succeeded",
    })
  })

  it.each([
    ["missing", ""],
    ["wrong secret", stripeSignature(stripeEvent(), Math.floor(NOW / 1000), "whsec_wrong")],
    ["stale", stripeSignature(stripeEvent(), Math.floor(NOW / 1000) - 301)],
  ])("rejects %s Stripe signatures", async (_label, signature) => {
    const rawBody = stripeEvent()
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    await expect(
      verifier.verifyAndParse({
        rawBody,
        headers: signature ? { "stripe-signature": signature } : {},
        now: NOW,
      })
    ).rejects.toMatchObject({ statusCode: 401, code: "AUTH_REQUIRED" })
  })

  it("rejects a modified raw body even when JSON remains valid", async () => {
    const rawBody = stripeEvent()
    const signature = stripeSignature(rawBody)
    const tampered = rawBody.replace("9800", "1")
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    await expect(
      verifier.verifyAndParse({
        rawBody: tampered,
        headers: { "stripe-signature": signature },
        now: NOW,
      })
    ).rejects.toMatchObject({ statusCode: 401 })
  })

  it("fails closed without required Stripe configuration", () => {
    expect(() => new StripeWebhookVerifier({ webhookSecret: "" })).toThrow(/required/)
  })

  it("uses PayPal OAuth and official signature verification rather than trusting JSON", async () => {
    const requests: Request[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      requests.push(request)
      if (request.url.endsWith("/v1/oauth2/token")) {
        return Response.json({ access_token: "sandbox_token", token_type: "Bearer" })
      }
      return Response.json({ verification_status: "SUCCESS" })
    }) as unknown as typeof fetch
    const verifier = new PayPalWebhookVerifier({
      webhookId: "wh_id",
      clientId: "client",
      clientSecret: "secret",
      apiBaseUrl: "https://paypal.test",
      fetchImpl,
    })
    const rawBody = JSON.stringify(paypalEvent())
    const verified = await verifier.verifyAndParse({
      rawBody,
      headers: paypalHeaders(),
      now: NOW,
    })
    expect(verified.event).toMatchObject({
      provider: "paypal",
      eventId: "WH-PE-001",
      paymentRef: "capture_001",
      cartId: "cart_001",
      amountMinor: 9800,
      currencyCode: "usd",
    })
    expect(requests).toHaveLength(2)
    expect(requests[1]?.headers.get("authorization")).toBe("Bearer sandbox_token")
    const verificationBody = JSON.parse(String(await requests[1]?.text())) as {
      webhook_id: string
      transmission_id: string
      webhook_event: { id: string }
    }
    expect(verificationBody.webhook_id).toBe("wh_id")
    expect(verificationBody.transmission_id).toBe("transmission_001")
    expect(verificationBody.webhook_event.id).toBe("WH-PE-001")
  })

  it("normalizes PayPal checkout purchase units and rejects inconsistent totals", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith("/oauth2/token")) {
        return Response.json({ access_token: "token" })
      }
      return Response.json({ verification_status: "SUCCESS" })
    }) as unknown as typeof fetch
    const verifier = new PayPalWebhookVerifier({
      webhookId: "wh_id",
      clientId: "client",
      clientSecret: "secret",
      apiBaseUrl: "https://paypal.test",
      fetchImpl,
    })
    const verify = async (resource: Record<string, unknown>, eventType = "CHECKOUT.ORDER.COMPLETED") =>
      verifier.verifyAndParse({
        rawBody: JSON.stringify({ id: `WH-${eventType}`, event_type: eventType, resource }),
        headers: paypalHeaders(),
        now: NOW,
      })

    const multiUnit = await verify({
      id: "order_001",
      custom_id: "cart_001",
      purchase_units: [
        { amount: { value: "60.00", currency_code: "USD" } },
        { amount: { value: "38.00", currency_code: "USD" } },
      ],
    })
    expect(multiUnit.event).toMatchObject({
      paymentRef: "order_001",
      paymentGroupRef: "order_001",
      providerRefForRefund: "order_001",
      amountMinor: 9800,
      currencyCode: "usd",
    })

    const mixedCurrency = await verify({
      id: "order_mixed",
      purchase_units: [
        { amount: { value: "60.00", currency_code: "USD" } },
        { amount: { value: "38.00", currency_code: "EUR" } },
      ],
    })
    expect(mixedCurrency.event.amountMinor).toBeNull()

    const conflictingTotal = await verify({
      id: "order_conflict",
      amount: { value: "1.00", currency_code: "USD" },
      purchase_units: [{ amount: { value: "98.00", currency_code: "USD" } }],
    })
    expect(conflictingTotal.event.amountMinor).toBeNull()

    const invalidUnit = await verify({
      id: "order_invalid",
      purchase_units: [{ amount: { value: "-98.00", currency_code: "USD" } }],
    })
    expect(invalidUnit.event.amountMinor).toBeNull()

    const conflictingCurrency = await verify({
      id: "order_currency_conflict",
      amount: { value: "98.00", currency_code: "EUR" },
      purchase_units: [{ amount: { value: "98.00", currency_code: "USD" } }],
    })
    expect(conflictingCurrency.event.amountMinor).toBeNull()

    const overPreciseUnit = await verify({
      id: "order_over_precise",
      purchase_units: [{ amount: { value: "10.004", currency_code: "USD" } }],
    })
    expect(overPreciseUnit.event.amountMinor).toBeNull()

    const overPreciseTotal = await verify({
      id: "order_over_precise_total",
      purchase_units: [
        { amount: { value: "5.004", currency_code: "USD" } },
        { amount: { value: "5.004", currency_code: "USD" } },
      ],
    })
    expect(overPreciseTotal.event.amountMinor).toBeNull()

    const invalidTopLevelAmount = await verify({
      id: "order_invalid_top_amount",
      amount: { value: "not-a-number", currency_code: "USD" },
      purchase_units: [{ amount: { value: "10.00", currency_code: "USD" } }],
    })
    expect(invalidTopLevelAmount.event.amountMinor).toBeNull()

    const missingTopLevelAmount = await verify({
      id: "order_no_top_amount",
      purchase_units: [{ amount: { value: "10.00", currency_code: "USD" } }],
    })
    expect(missingTopLevelAmount.event.amountMinor).toBe(1000)

    const numericMajorAmount = await verify({
      id: "order_numeric_major",
      purchase_units: [{ amount: { value: 10, currency_code: "USD" } }],
    })
    expect(numericMajorAmount.event.amountMinor).toBe(1000)

    const numericOverPrecise = await verify({
      id: "order_numeric_over_precise",
      purchase_units: [{ amount: { value: 10.004, currency_code: "USD" } }],
    })
    expect(numericOverPrecise.event.amountMinor).toBeNull()

    const jpy = await verify({
      id: "order_jpy",
      purchase_units: [{ amount: { value: "15000", currency_code: "JPY" } }],
    })
    expect(jpy.event.amountMinor).toBe(15000)
    const invalidJpy = await verify({
      id: "order_jpy_decimal",
      purchase_units: [{ amount: { value: "150.5", currency_code: "JPY" } }],
    })
    expect(invalidJpy.event.amountMinor).toBeNull()

    const captureWithoutOrder = await verify(
      {
        id: "capture_without_order_link",
        custom_id: "cart_001",
        amount: { value: "98.00", currency_code: "USD" },
      },
      "PAYMENT.CAPTURE.COMPLETED"
    )
    expect(captureWithoutOrder.event).toMatchObject({
      paymentRef: "capture_without_order_link",
      paymentGroupRef: null,
      providerRefForRefund: "capture_without_order_link",
    })

    const orderWithCapture = await verify({
      id: "order_001",
      purchase_units: [
        {
          amount: { value: "98.00", currency_code: "USD" },
          payments: { captures: [{ id: "capture_nested_001" }] },
        },
      ],
    })
    expect(orderWithCapture.event.providerRefForRefund).toBe("capture_nested_001")

    const capture = await verify(
      {
        id: "capture_001",
        custom_id: "cart_001",
        amount: { value: "98.00", currency_code: "USD" },
        supplementary_data: { related_ids: { order_id: "order_001" } },
      },
      "PAYMENT.CAPTURE.COMPLETED"
    )
    expect(capture.event).toMatchObject({
      paymentRef: "order_001",
      paymentGroupRef: "order_001",
      providerRefForRefund: "capture_001",
      amountMinor: 9800,
    })
  })

  it("rejects PayPal DENIED verification and missing headers", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith("/oauth2/token")) {
        return Response.json({ access_token: "token" })
      }
      return Response.json({ verification_status: "FAILURE" })
    }) as unknown as typeof fetch
    const verifier = new PayPalWebhookVerifier({
      webhookId: "wh_id",
      clientId: "client",
      clientSecret: "secret",
      apiBaseUrl: "https://paypal.test",
      fetchImpl,
    })
    await expect(
      verifier.verifyAndParse({
        rawBody: JSON.stringify(paypalEvent()),
        headers: paypalHeaders(),
        now: NOW,
      })
    ).rejects.toMatchObject({ statusCode: 401 })
    await expect(
      verifier.verifyAndParse({ rawBody: "{}", headers: {}, now: NOW })
    ).rejects.toMatchObject({ statusCode: 401 })
  })
})

function cartState(overrides: Partial<CompleteCartState> = {}): CompleteCartState {
  return {
    cartId: "cart_001",
    email: "buyer@example.com",
    locale: "en-US",
    currencyCode: "usd",
    currentCartTotal: 98,
    lockedPaymentSnapshotAmount: 98,
    items: [
      {
        variantId: "var_001",
        sku: "SKU-001",
        title: "Lamp",
        quantity: 1,
        unitPrice: 98,
        salesMode: "online_purchase",
        isPublished: true,
        availableInventory: 10,
      },
    ],
    shippingAddress: { countryCode: "US" },
    billingAddress: { countryCode: "US" },
    ...overrides,
  }
}

function paypalRelationship(
  captureId: string,
  orderId: string,
  cartId = "cart_001"
): PayPalOrderRelationship {
  return { captureId, orderId, cartId, verified: true }
}

function testContext() {
  const queue = new InMemoryQueueScheduler()
  const locks = new BusinessLockManager()
  const outbox = new OutboxService(queue)
  const external = new ExternalOperationLedger()
  const snapshots = new ImmutableOrderSnapshotStore()
  const completion = new CartCompletionOrchestrator(
    locks,
    snapshots,
    outbox,
    external
  )
  const inbox = new WebhookInboxService(queue, locks)
  const refundAdapter: ExternalOperationAdapter<
    RefundPaymentRequest,
    { providerRef: string }
  > = {
    provider: "mock-refund",
    capabilities: { idempotencyKey: true, lookup: false },
    execute: vi.fn(async (_request, ctx) => ({ providerRef: `refund:${ctx.idempotencyKey}` })),
  }
  const deductInventory = vi.fn(async () => undefined)
  return { queue, locks, outbox, external, snapshots, completion, inbox, refundAdapter, deductInventory }
}

function refundRoutes(ctx: {
  refundAdapter: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }>
}) {
  return { stripe: ctx.refundAdapter, paypal: ctx.refundAdapter }
}

function expireLockForTest(locks: BusinessLockManager, key: string): void {
  const backend = (locks as unknown as {
    backend?: { forceExpireForTest?: (lockKey: string) => void }
  }).backend
  if (!backend?.forceExpireForTest) {
    throw new Error("Test lock backend does not support forced expiry")
  }
  backend.forceExpireForTest(key)
}

async function receiveAndProcess(
  inbox: WebhookInboxService,
  processor: PaymentWebhookProcessor,
  eventOverrides: Record<string, unknown> = {}
) {
  const event = {
    provider: "stripe",
    eventId: `evt_${Math.random()}`,
    eventType: "payment_intent.succeeded",
    resourceRef: "pi_001",
    paymentRef: "pi_001",
    cartId: "cart_001",
    amountMinor: 9800,
    currencyCode: "usd",
    status: "succeeded",
    ...eventOverrides,
  }
  const received = await inbox.receiveWebhook({
    provider: event.provider === "paypal" ? "paypal" : "stripe",
    rawBody: JSON.stringify(event),
    signatureValid: true,
    eventId: event.eventId,
    eventType: event.eventType,
    resourceRef: event.paymentRef,
    payload: { normalized: event },
    now: NOW,
  })
  const record = await inbox.processInboxRecord(
    received.inboxId,
    (row) => processor.processRecord(row),
    NOW
  )
  return { received, record }
}

describe("persisted payment event validation", () => {
  const valid = {
    provider: "paypal",
    eventId: "evt_persisted",
    eventType: "PAYMENT.CAPTURE.COMPLETED",
    resourceRef: "capture_1",
    paymentRef: "capture_1",
    paymentGroupRef: "order_1",
    orderRelationshipVerified: true,
    providerRefForRefund: "capture_1",
    cartId: "cart_001",
    amountMinor: 9800,
    currencyCode: "usd",
    status: "succeeded",
  }

  it("normalizes event type whitespace before capture routing", () => {
    const normalized = normalizedEventFromInboxPayload({
      normalized: { ...valid, eventType: "  PAYMENT.CAPTURE.COMPLETED  " },
    })
    expect(normalized?.eventType).toBe("PAYMENT.CAPTURE.COMPLETED")
  })

  it("accepts only valid persisted primitive types", () => {
    expect(normalizedEventFromInboxPayload({ normalized: valid })).toMatchObject({
      orderRelationshipVerified: true,
      amountMinor: 9800,
    })
    const invalidOverrides: Array<Record<string, unknown>> = [
      { orderRelationshipVerified: "false" },
      { orderRelationshipVerified: "true" },
      { orderRelationshipVerified: 1 },
      { orderRelationshipVerified: 0 },
      { amountMinor: 9800.4 },
      { amountMinor: "9800" },
      { amountMinor: -1 },
      { cartId: 42 },
      { paymentRef: {} },
      { currencyCode: ["usd"] },
      { status: "processed" },
      { provider: "unknown" },
    ]
    for (const override of invalidOverrides) {
      expect(
        normalizedEventFromInboxPayload({ normalized: { ...valid, ...override } }),
        JSON.stringify(override)
      ).toBeNull()
    }
  })
})

describe("platform webhook HTTP and processing", () => {
  it("rejects bad signatures before creating an inbox record and deduplicates valid events", async () => {
    const { inbox } = testContext()
    const receiveSpy = vi.spyOn(inbox, "receiveWebhook")
    const rawBody = stripeEvent()
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    const options = { inbox, verifiers: { stripe: verifier }, now: () => NOW }

    const invalid = await handlePlatformWebhookRequest(
      "stripe",
      new Request("http://localhost/hooks/platform/stripe", {
        method: "POST",
        body: rawBody,
        headers: { "stripe-signature": stripeSignature(rawBody, Math.floor(NOW / 1000), "bad") },
      }),
      options
    )
    expect(invalid.statusCode).toBe(401)
    expect(receiveSpy).not.toHaveBeenCalled()

    const request = () =>
      new Request("http://localhost/hooks/platform/stripe", {
        method: "POST",
        body: rawBody,
        headers: { "stripe-signature": stripeSignature(rawBody) },
      })
    const first = await handlePlatformWebhookRequest("stripe", request(), options)
    const second = await handlePlatformWebhookRequest("stripe", request(), options)
    expect(first.statusCode).toBe(200)
    expect(first.body.duplicate).toBe(false)
    expect(second.body.duplicate).toBe(true)
    expect(second.body.inboxId).toBe(first.body.inboxId)
    expect(receiveSpy).toHaveBeenCalledTimes(2)
  })

  it("returns 413 for oversized bodies and 405 for GET", async () => {
    const { inbox } = testContext()
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    const result = await handlePlatformWebhookRequest(
      "stripe",
      new Request("http://localhost/hooks/platform/stripe", {
        method: "POST",
        body: "x".repeat(128),
      }),
      { inbox, verifiers: { stripe: verifier }, maxBodyBytes: 64 }
    )
    expect(result.statusCode).toBe(413)
    const get = await handlePlatformWebhookRequest(
      "stripe",
      new Request("http://localhost/hooks/platform/stripe"),
      { inbox, verifiers: { stripe: verifier } }
    )
    expect(get.statusCode).toBe(405)
  })

  it("normalizes a signed PI-less charge refund and blocks the matching PI after lookup", async () => {
    const ctx = testContext()
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    const signedBody = JSON.stringify({
      id: "evt_signed_charge_refund",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_signed_refund_no_pi",
          amount: 9800,
          currency: "usd",
          metadata: { cart_id: "cart_001" },
        },
      },
    })
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge: async ({ chargeId }) => ({
        chargeId,
        paymentIntentId: "pi_signed_after_refund",
        verified: true,
      }),
    })
    const response = await handlePlatformWebhookRequest(
      "stripe",
      new Request("http://localhost/hooks/platform/stripe", {
        method: "POST",
        body: signedBody,
        headers: { "stripe-signature": stripeSignature(signedBody) },
      }),
      { inbox: ctx.inbox, verifiers: { stripe: verifier }, now: () => NOW }
    )
    expect(response.statusCode).toBe(200)
    const inboxId = response.body.inboxId as string
    const record = await ctx.inbox.getRecord(inboxId)!
    expect(record).toBeTruthy()
    const processed = await ctx.inbox.processInboxRecord(
      inboxId,
      (row) => processor.processRecord(row),
      NOW
    )
    expect(processed.status).toBe("processed")
    expect(normalizedEventFromInboxPayload(record!.payload)).toMatchObject({
      resourceRef: "ch_signed_refund_no_pi",
      paymentRef: null,
    })
    const success = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-SIGNED-PI-SUCCESS",
      paymentRef: "pi_signed_after_refund",
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
  })

  it("completes a cart once and replays the same payment without a second order", async () => {
    const ctx = testContext()
    const loadCart = vi.fn(async () => cartState())
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart,
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      p06Policy: "manual_review",
    })
    const first = await receiveAndProcess(ctx.inbox, processor)
    expect(first.record.status).toBe("processed")
    const orderId = ctx.completion.getOrderByCartId("cart_001")?.orderId
    expect(orderId).toBeTruthy()

    const second = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_stripe_002",
    })
    expect(second.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")?.orderId).toBe(orderId)
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(loadCart).toHaveBeenCalledTimes(2)
  })

  it("ignores non-payment and missing-cart-reference events", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
    })
    const failed = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_failed",
      status: "failed",
    })
    expect(failed.record.status).toBe("ignored")
    const noCart = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_no_cart",
      cartId: null,
    })
    expect(noCart.record.status).toBe("ignored")
    expect(ctx.deductInventory).not.toHaveBeenCalled()
  })

  it("defers missing carts without confirming or refunding", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => null,
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
    })
    const { record } = await receiveAndProcess(ctx.inbox, processor)
    expect(record.status).toBe("deferred")
    expect(record.nextRetryAt).toBe(NOW + 60_000)
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
  })

  it("treats PayPal order and capture events as one payment but refunds a distinct second capture", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
    })
    const completionSpy = vi.spyOn(ctx.completion, "completeCartOnce")
    const orderEvent = {
      provider: "paypal",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_001",
      paymentGroupRef: "order_001",
      providerRefForRefund: "order_001",
    }
    const captureEvent = {
      provider: "paypal",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "order_001",
      paymentGroupRef: "order_001",
      orderRelationshipVerified: true,
      providerRefForRefund: "capture_001",
    }

    const first = await receiveAndProcess(ctx.inbox, processor, {
      ...orderEvent,
      eventId: "WH-ORDER-001",
    })
    const second = await receiveAndProcess(ctx.inbox, processor, {
      ...captureEvent,
      eventId: "WH-CAPTURE-001",
    })
    expect(first.record.status).toBe("processed")
    expect(second.record.status).toBe("processed")
    const firstOutcome = await completionSpy.mock.results[0]?.value
    const replayOutcome = await completionSpy.mock.results[1]?.value
    expect(firstOutcome).toMatchObject({ type: "order", replayed: false })
    expect(replayOutcome).toMatchObject({ type: "order", replayed: true })
    expect(replayOutcome.duplicatePaymentAutoRefunded).toBeUndefined()
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)

    const distinct = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-CAPTURE-002",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "order_002",
      paymentGroupRef: "order_002",
      orderRelationshipVerified: true,
      providerRefForRefund: "capture_002",
    })
    expect(distinct.record.status).toBe("processed")
    const duplicateOutcome = await completionSpy.mock.results[2]?.value
    expect(duplicateOutcome).toMatchObject({
      type: "order",
      replayed: true,
      duplicatePaymentAutoRefunded: true,
    })
    expect(ctx.refundAdapter.execute).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ctx.refundAdapter.execute).mock.calls[0]?.[0]).toMatchObject({
      paymentRef: "capture_002",
      reason: "duplicate_payment_for_completed_cart",
    })
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
  })

  it("defers an unverified PayPal capture instead of refunding, then replays after order lookup", async () => {
    const ctx = testContext()
    let resolvedOrderId: string | null = null
    const lookup = vi.fn(async ({ captureId }: { captureId: string }) =>
      resolvedOrderId ? paypalRelationship(captureId, resolvedOrderId) : null
    )
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId: lookup,
    })
    const orderEvent = {
      provider: "paypal",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_missing_related",
      paymentGroupRef: "order_missing_related",
      providerRefForRefund: "order_missing_related",
      eventId: "WH-ORDER-MISSING-LINK",
    }
    const captureEvent = {
      provider: "paypal",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "capture_without_order_link",
      paymentGroupRef: null,
      providerRefForRefund: "capture_without_order_link",
      eventId: "WH-CAPTURE-MISSING-LINK",
    }
    await receiveAndProcess(ctx.inbox, processor, orderEvent)
    const capture = await receiveAndProcess(ctx.inbox, processor, captureEvent)
    expect(capture.record.status).toBe("deferred")
    expect(capture.record.lastError).toContain("order relationship")
    expect(lookup).toHaveBeenCalledWith({
      captureId: "capture_without_order_link",
      event: expect.objectContaining({ paymentGroupRef: null }),
    })
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)

    resolvedOrderId = "order_missing_related"
    const retry = await ctx.inbox.processInboxRecord(
      capture.received.inboxId,
      (row) => processor.processRecord(row),
      capture.record.nextRetryAt ?? NOW + 60_000
    )
    expect(retry.status).toBe("processed")
    const duplicate = await receiveAndProcess(ctx.inbox, processor, captureEvent)
    expect(duplicate.received.inboxId).toBe(capture.received.inboxId)
    expect(duplicate.record.status).toBe("processed")
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getOrderByCartId("cart_001")?.winningPaymentRef).toBe(
      "order_missing_related"
    )
  })

  it("does not process an unverified capture without lookup or when lookup stays unknown", async () => {
    const noLookupCtx = testContext()
    const noLookup = new PaymentWebhookProcessor(noLookupCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: noLookupCtx.deductInventory,
      refundAdapters: refundRoutes(noLookupCtx),
    })
    const event = {
      provider: "paypal",
      eventId: "WH-UNVERIFIED-NO-LOOKUP",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "capture_unknown",
      paymentGroupRef: null,
      providerRefForRefund: "capture_unknown",
    }
    const withoutLookup = await receiveAndProcess(noLookupCtx.inbox, noLookup, event)
    expect(withoutLookup.record.status).toBe("deferred")
    expect(noLookupCtx.deductInventory).not.toHaveBeenCalled()
    expect(noLookupCtx.refundAdapter.execute).not.toHaveBeenCalled()

    const unknownCtx = testContext()
    const unknown = new PaymentWebhookProcessor(unknownCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: unknownCtx.deductInventory,
      refundAdapters: refundRoutes(unknownCtx),
      resolvePayPalOrderId: async () => null,
    })
    await receiveAndProcess(unknownCtx.inbox, unknown, {
      ...event,
      eventId: "WH-KNOWN-ORDER-FIRST",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentGroupRef: "order_known",
      paymentRef: "order_known",
      providerRefForRefund: "order_known",
    })
    const unresolved = await receiveAndProcess(unknownCtx.inbox, unknown, {
      ...event,
      eventId: "WH-UNVERIFIED-UNKNOWN",
    })
    expect(unresolved.record.status).toBe("deferred")
    expect(unknownCtx.completion.getOrderByCartId("cart_001")?.winningPaymentRef).toBe(
      "order_known"
    )
    expect(unknownCtx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(unknownCtx.deductInventory).toHaveBeenCalledTimes(1)
  })

  it("routes whitespace-padded capture event types through verified order lookup", async () => {
    const ctx = testContext()
    const resolvePayPalOrderId = vi.fn(async () => null)
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId,
    })
    const result = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "  WH-PADDED-CAPTURE  ",
      eventType: "  PAYMENT.CAPTURE.COMPLETED  ",
      paymentRef: "capture_padded",
      paymentGroupRef: null,
      providerRefForRefund: "capture_padded",
    })
    expect(result.record.status).toBe("deferred")
    expect(resolvePayPalOrderId).toHaveBeenCalledTimes(1)
    expect(resolvePayPalOrderId.mock.calls[0]?.[0].event).toMatchObject({
      eventId: "WH-PADDED-CAPTURE",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
    })
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
  })

  it("accepts capture-first after verified order lookup and replays the later checkout event", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId: async ({ captureId }) =>
        paypalRelationship(captureId, "order_capture_first"),
    })
    const capture = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-CAPTURE-FIRST",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "capture_first",
      paymentGroupRef: null,
      providerRefForRefund: "capture_first",
    })
    const order = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-ORDER-LATER",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_capture_first",
      paymentGroupRef: "order_capture_first",
      providerRefForRefund: "order_capture_first",
    })
    expect(capture.record.status).toBe("processed")
    expect(order.record.status).toBe("processed")
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
  })

  it("rechecks legacy non-empty capture groups and never refunds a lookup-derived distinct group", async () => {
    const ctx = testContext()
    let cartReady = false
    let lookupOrderId = "order_legacy_retry"
    const lookup = vi.fn(async ({ captureId }: { captureId: string }) =>
      paypalRelationship(captureId, lookupOrderId)
    )
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => (cartReady ? cartState() : null),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId: lookup,
    })
    const legacyCapture = {
      provider: "paypal",
      eventId: "WH-LEGACY-CAPTURE-RETRY",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "capture_without_order_link",
      // Old normalized payloads treated the capture ID as a non-empty group.
      paymentGroupRef: "capture_without_order_link",
      providerRefForRefund: "capture_without_order_link",
    }
    const first = await receiveAndProcess(ctx.inbox, processor, legacyCapture)
    expect(first.record.status).toBe("deferred")
    expect(first.record.lastError).toContain("cart cart_001")
    expect(lookup).toHaveBeenCalledTimes(1)

    cartReady = true
    await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-LEGACY-ORDER-WINS",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_legacy_retry",
      paymentGroupRef: "order_legacy_retry",
      orderRelationshipVerified: true,
      providerRefForRefund: "order_legacy_retry",
    })
    lookupOrderId = "order_from_lookup_not_winner"
    const retried = await ctx.inbox.processInboxRecord(
      first.received.inboxId,
      (row) => processor.processRecord(row),
      first.record.nextRetryAt ?? NOW + 60_000
    )
    expect(retried.status).toBe("deferred")
    expect(retried.attempts).toBe(2)
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(retried.lastError).toContain("conflicts with a known order group")
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getAnomalies()).not.toContainEqual(
      expect.objectContaining({ paymentRef: "order_from_lookup_not_winner" })
    )

    const echoCtx = testContext()
    const echoLookup = vi.fn(async ({ captureId }: { captureId: string }) =>
      paypalRelationship(captureId, captureId)
    )
    const echoProcessor = new PaymentWebhookProcessor(echoCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: echoCtx.deductInventory,
      refundAdapters: refundRoutes(echoCtx),
      resolvePayPalOrderId: echoLookup,
    })
    await receiveAndProcess(echoCtx.inbox, echoProcessor, {
      provider: "paypal",
      eventId: "WH-ECHO-ORDER",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_echo",
      paymentGroupRef: "order_echo",
      orderRelationshipVerified: true,
    })
    const echo = await receiveAndProcess(echoCtx.inbox, echoProcessor, {
      ...legacyCapture,
      eventId: "WH-ECHO-CAPTURE",
    })
    expect(echo.record.status).toBe("deferred")
    expect(echoCtx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(echoCtx.deductInventory).toHaveBeenCalledTimes(1)

    const mismatchCtx = testContext()
    const mismatchProcessor = new PaymentWebhookProcessor(mismatchCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: mismatchCtx.deductInventory,
      refundAdapters: refundRoutes(mismatchCtx),
      resolvePayPalOrderId: async ({ captureId }) => ({
        ...paypalRelationship(captureId, "order_wrong_cart"),
        cartId: "cart_other",
      }),
    })
    const mismatch = await receiveAndProcess(mismatchCtx.inbox, mismatchProcessor, {
      ...legacyCapture,
      eventId: "WH-WRONG-CART-RELATIONSHIP",
    })
    expect(mismatch.record.status).toBe("deferred")
    expect(mismatchCtx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(mismatchCtx.refundAdapter.execute).not.toHaveBeenCalled()
  })

  it("does not auto-refund a direct second group when the winning group came from lookup", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId: async ({ captureId }) =>
        paypalRelationship(captureId, "order_lookup_winner"),
    })
    await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-LOOKUP-WINNER-CAPTURE",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "capture_lookup_winner",
      paymentGroupRef: null,
      providerRefForRefund: "capture_lookup_winner",
    })
    const second = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-DIRECT-SECOND-ORDER",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_direct_second",
      paymentGroupRef: "order_direct_second",
      orderRelationshipVerified: true,
      providerRefForRefund: "capture_direct_second",
    })
    expect(second.record.status).toBe("processed")
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        paymentRef: "order_direct_second",
        reason: "UNVERIFIED_DISTINCT_PAYMENT_GROUP",
        resolution: "manual_review_queued",
      })
    )
  })

  it("distinguishes equal payment references across providers and routes refunds by provider", async () => {
    const ctx = testContext()
    const stripeRefund = {
      ...ctx.refundAdapter,
      provider: "stripe",
      execute: vi.fn(async (_request: RefundPaymentRequest, op: { idempotencyKey: string }) => ({
        providerRef: `stripe_refund:${op.idempotencyKey}`,
      })),
    }
    const paypalRefund = {
      ...ctx.refundAdapter,
      provider: "paypal",
      execute: vi.fn(async (_request: RefundPaymentRequest, op: { idempotencyKey: string }) => ({
        providerRef: `paypal_refund:${op.idempotencyKey}`,
      })),
    }
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: stripeRefund, paypal: paypalRefund },
    })
    await receiveAndProcess(ctx.inbox, processor, {
      provider: "stripe",
      eventId: "WH-SAME-REF-STRIPE",
      paymentRef: "same_id",
      amountMinor: 9800,
    })
    const second = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-SAME-REF-PAYPAL",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "same_id",
      paymentGroupRef: "same_id",
      orderRelationshipVerified: true,
      providerRefForRefund: "paypal_capture_same_id",
      amountMinor: 9800,
    })
    expect(second.record.status).toBe("processed")
    expect(stripeRefund.execute).not.toHaveBeenCalled()
    expect(paypalRefund.execute).toHaveBeenCalledTimes(1)
    expect(vi.mocked(paypalRefund.execute).mock.calls[0]?.[0]).toMatchObject({
      paymentProvider: "paypal",
      paymentRef: "paypal_capture_same_id",
    })
    expect(ctx.completion.getOrderByCartId("cart_001")).toMatchObject({
      winningPaymentProvider: "stripe",
      winningPaymentRef: "same_id",
    })
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
  })

  it("defers unresolved refunds and does not record auto_refunded", async () => {
    const ctx = testContext()
    let failRefund = true
    const failingRefund: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }> = {
      ...ctx.refundAdapter,
      provider: "stripe",
      execute: vi.fn(async (request: RefundPaymentRequest, op: { idempotencyKey: string }) => {
        if (failRefund) throw new Error("refund provider unavailable")
        return { providerRef: `recovered:${op.idempotencyKey}` }
      }),
    }
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: failingRefund },
      p06Policy: "auto_refund",
    })
    const mismatch = await receiveAndProcess(ctx.inbox, processor, { amountMinor: 1 })
    expect(mismatch.record.status).toBe("deferred")
    expect(mismatch.record.lastError).toContain("is unresolved")
    expect(mismatch.record.nextRetryAt).not.toBeNull()
    expect(ctx.completion.getAnomalies()).toMatchObject([
      { reason: "AMOUNT_MISMATCH", resolution: "refund_pending" },
    ])
    expect(ctx.external.listByStatus("unknown")).toHaveLength(1)

    failRefund = false
    const retried = await ctx.inbox.processInboxRecord(
      mismatch.received.inboxId,
      (row) => processor.processRecord(row),
      mismatch.record.nextRetryAt ?? NOW + 60_000
    )
    expect(retried.status).toBe("processed")
    expect(failingRefund.execute).toHaveBeenCalledTimes(2)
    expect(ctx.completion.getAnomalies()).toMatchObject([
      { reason: "AMOUNT_MISMATCH", resolution: "auto_refunded" },
    ])
    expect(ctx.external.listByStatus("succeeded")).toHaveLength(1)
  })

  it("defers failed duplicate-payment refunds and allows stable-key retry", async () => {
    const ctx = testContext()
    let failRefund = true
    const stripeRefund: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }> = {
      ...ctx.refundAdapter,
      provider: "stripe",
      execute: vi.fn(async (_request: RefundPaymentRequest, op: { idempotencyKey: string }) => {
        if (failRefund) throw new Error("temporary refund outage")
        return { providerRef: `dup_recovered:${op.idempotencyKey}` }
      }),
    }
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: stripeRefund },
    })
    await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-DUP-FIRST",
      paymentRef: "pi_winner",
      amountMinor: 9800,
    })
    const duplicate = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-DUP-SECOND",
      paymentRef: "pi_second",
      providerRefForRefund: "pi_second",
      amountMinor: 9800,
    })
    expect(duplicate.record.status).toBe("deferred")
    expect(ctx.completion.getAnomalies()).toMatchObject([
      { reason: "DUPLICATE_PAYMENT_ON_CART", resolution: "refund_pending" },
    ])
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)

    failRefund = false
    const retried = await ctx.inbox.processInboxRecord(
      duplicate.received.inboxId,
      (row) => processor.processRecord(row),
      duplicate.record.nextRetryAt ?? NOW + 60_000
    )
    expect(retried.status).toBe("processed")
    expect(stripeRefund.execute).toHaveBeenCalledTimes(2)
    expect(ctx.completion.getAnomalies()).toMatchObject([
      { reason: "DUPLICATE_PAYMENT_ON_CART", resolution: "auto_refunded" },
    ])
  })

  it("defers when the event provider has no matching refund adapter", async () => {
    const ctx = testContext()
    const stripeOnly = { ...ctx.refundAdapter, provider: "stripe" }
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: stripeOnly },
    })
    const paypal = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-MISSING-PAYPAL-REFUND",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_without_adapter",
      paymentGroupRef: "order_without_adapter",
      orderRelationshipVerified: true,
    })
    expect(paypal.record.status).toBe("deferred")
    expect(paypal.record.lastError).toContain("no refund adapter")
    expect(stripeOnly.execute).not.toHaveBeenCalled()
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
  })

  it("keeps the original P-06 refund intent when another order wins before retry", async () => {
    const ctx = testContext()
    let failAnomalyRefund = true
    const refund = {
      ...ctx.refundAdapter,
      provider: "stripe",
      execute: vi.fn(async (request: RefundPaymentRequest, op: { idempotencyKey: string }) => {
        if (failAnomalyRefund && request.reason === "amount_mismatch") {
          throw new Error("temporary outage")
        }
        return { providerRef: op.idempotencyKey }
      }),
    }
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: refund },
      p06Policy: "auto_refund",
    })
    const anomaly = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-P06-BEFORE-WINNER",
      paymentRef: "pi_anomaly",
      amountMinor: 1,
    })
    expect(anomaly.record.status).toBe("deferred")

    await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-WINNER-AFTER-P06",
      paymentRef: "pi_winner",
      amountMinor: 9800,
    })
    failAnomalyRefund = false
    const retried = await ctx.inbox.processInboxRecord(
      anomaly.received.inboxId,
      (row) => processor.processRecord(row),
      anomaly.record.nextRetryAt ?? NOW + 60_000
    )
    expect(retried.status).toBe("processed")
    expect(refund.execute).toHaveBeenCalledTimes(2)
    const keys = vi.mocked(refund.execute).mock.calls.map((call) => call[1].idempotencyKey)
    expect(new Set(keys).size).toBe(1)
    expect(vi.mocked(refund.execute).mock.calls[1]?.[0].reason).toBe("amount_mismatch")
    expect(ctx.external.listByStatus("succeeded")).toHaveLength(1)
  })

  it("does not let a corrected same-group event bypass an unresolved P-06 refund", async () => {
    const ctx = testContext()
    let failRefund = true
    const refund = {
      ...ctx.refundAdapter,
      provider: "stripe",
      execute: vi.fn(async () => {
        if (failRefund) throw new Error("temporary outage")
        return { providerRef: "refund_once" }
      }),
    }
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: refund },
      p06Policy: "auto_refund",
    })
    const first = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-SAME-GROUP-ANOMALY",
      paymentRef: "pi_same_group_anomaly",
      amountMinor: 1,
    })
    expect(first.record.status).toBe("deferred")
    const second = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-SAME-GROUP-CORRECTED",
      paymentRef: "pi_same_group_anomaly",
      amountMinor: 9800,
    })
    expect(second.record.status).toBe("deferred")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()

    failRefund = false
    const retried = await ctx.inbox.processInboxRecord(
      first.received.inboxId,
      (row) => processor.processRecord(row),
      first.record.nextRetryAt ?? NOW + 60_000
    )
    expect(retried.status).toBe("processed")
    expect(refund.execute).toHaveBeenCalledTimes(3)
    expect(new Set(vi.mocked(refund.execute).mock.calls.map((call) => call[1].idempotencyKey)).size).toBe(1)
    expect(ctx.deductInventory).not.toHaveBeenCalled()
  })

  it("blocks order creation after refund success or unresolved refund even when stock recovers", async () => {
    for (const outcome of ["succeeded", "unknown"] as const) {
      const ctx = testContext()
      let shouldFail = outcome === "unknown"
      const refund = {
        ...ctx.refundAdapter,
        provider: "stripe",
        execute: vi.fn(async (_request: RefundPaymentRequest, op: { idempotencyKey: string }) => {
          if (shouldFail) throw new Error("outage")
          return { providerRef: op.idempotencyKey }
        }),
      }
      let availableInventory = 0
      const processor = new PaymentWebhookProcessor(ctx.completion, {
        loadCart: async () => cartState({ items: [{ ...cartState().items[0]!, availableInventory }] }),
        deductInventory: ctx.deductInventory,
        refundAdapters: { stripe: refund },
        p06Policy: "auto_refund",
      })
      const first = await receiveAndProcess(ctx.inbox, processor, {
        eventId: `WH-REFUND-${outcome}`,
        paymentRef: `pi_refund_${outcome}`,
      })
      expect(first.record.status).toBe(outcome === "unknown" ? "deferred" : "processed")
      availableInventory = 10

      const second = await receiveAndProcess(ctx.inbox, processor, {
        eventId: `WH-REFUND-${outcome}-OTHER-EVENT`,
        paymentRef: `pi_refund_${outcome}`,
      })
      if (outcome === "unknown") {
        expect(second.record.status).toBe("deferred")
        shouldFail = false
        await ctx.inbox.processInboxRecord(
          second.received.inboxId,
          (row) => processor.processRecord(row),
          second.record.nextRetryAt ?? NOW + 60_000
        )
      }
      expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
      expect(ctx.deductInventory).not.toHaveBeenCalled()
      const refundKeys = vi.mocked(refund.execute).mock.calls.map((call) => call[1].idempotencyKey)
      expect(new Set(refundKeys).size).toBe(1)
    }
  })

  it("keeps manual-review P-06 payments blocked on later events", async () => {
    const ctx = testContext()
    let availableInventory = 0
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState({ items: [{ ...cartState().items[0]!, availableInventory }] }),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      p06Policy: "manual_review",
    })
    const first = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-MANUAL-P06",
      paymentRef: "pi_manual_p06",
    })
    expect(first.record.status).toBe("processed")
    availableInventory = 10
    const second = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-MANUAL-P06-LATER",
      paymentRef: "pi_manual_p06",
      amountMinor: 9800,
    })
    expect(second.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
  })

  it("blocks a deferred success after its refund arrives before cart becomes readable", async () => {
    for (const refundAmountMinor of [9800, 1, null] as const) {
      const ctx = testContext()
      let cartAvailable = false
      const processor = new PaymentWebhookProcessor(ctx.completion, {
        loadCart: async () => (cartAvailable ? cartState() : null),
        deductInventory: ctx.deductInventory,
        refundAdapters: { stripe: ctx.refundAdapter },
      })
      const success = await receiveAndProcess(ctx.inbox, processor, {
        eventId: `WH-SUCCESS-BEFORE-REFUND-${refundAmountMinor}`,
        paymentRef: `pi_before_refund_${refundAmountMinor}`,
      })
      expect(success.record.status).toBe("deferred")

      const refund = await receiveAndProcess(ctx.inbox, processor, {
        eventId: `WH-REFUND-BEFORE-CART-${refundAmountMinor}`,
        eventType: "charge.refunded",
        paymentRef: `pi_before_refund_${refundAmountMinor}`,
        amountMinor: refundAmountMinor,
        currencyCode: refundAmountMinor === null ? null : "usd",
        status: "refunded",
      })
      expect(refund.record.status).toBe("processed")
      cartAvailable = true

      const retried = await ctx.inbox.processInboxRecord(
        success.received.inboxId,
        (row) => processor.processRecord(row),
        success.record.nextRetryAt ?? NOW + 60_000
      )
      expect(retried.status).toBe("processed")
      expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
      expect(ctx.deductInventory).not.toHaveBeenCalled()
      expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
      expect(ctx.completion.getAnomalies()).toContainEqual(
        expect.objectContaining({
          paymentProvider: "stripe",
          paymentRef: `pi_before_refund_${refundAmountMinor}`,
          reason: "PROVIDER_REFUND_RECEIVED",
          resolution: "manual_review_queued",
        })
      )

      const otherPayment = await receiveAndProcess(ctx.inbox, processor, {
        eventId: `WH-OTHER-VALID-${refundAmountMinor}`,
        paymentRef: `pi_other_valid_${refundAmountMinor}`,
      })
      expect(otherPayment.record.status).toBe("processed")
      expect(ctx.completion.getOrderByCartId("cart_001")).toMatchObject({
        winningPaymentRef: `pi_other_valid_${refundAmountMinor}`,
      })
      expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    }
  })

  it("associates a PayPal refund with the order group and does not block later failed-payment retry", async () => {
    const ctx = testContext()
    let cartAvailable = false
    const resolvePayPalOrderId = vi.fn(async ({ captureId }: { captureId: string }) =>
      paypalRelationship(captureId, "order_refund_before_success")
    )
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => (cartAvailable ? cartState() : null),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId,
    })
    const refund = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-PP-REFUND-OUT-OF-ORDER",
      eventType: "PAYMENT.CAPTURE.REFUNDED",
      paymentRef: "capture_refund_out_of_order",
      paymentGroupRef: null,
      providerRefForRefund: "capture_refund_out_of_order",
      status: "refunded",
    })
    expect(refund.record.status).toBe("processed")
    expect(resolvePayPalOrderId).toHaveBeenCalledTimes(1)
    cartAvailable = true
    const success = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-PP-SUCCESS-AFTER-REFUND",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_refund_before_success",
      paymentGroupRef: "order_refund_before_success",
      orderRelationshipVerified: true,
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()

    const failed = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-FAILED-THEN-SUCCESS",
      paymentRef: "pi_failed_then_success",
      status: "failed",
    })
    expect(failed.record.status).toBe("ignored")
    const retriedSuccess = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-SUCCESS-AFTER-FAILED",
      paymentRef: "pi_failed_then_success",
    })
    expect(retriedSuccess.record.status).toBe("processed")
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
  })

  it("blocks a later cart-linked success when an earlier refund lacked cart metadata", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const refund = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-REFUND-WITHOUT-CART",
      cartId: null,
      paymentRef: "pi_refund_without_cart",
      status: "refunded",
    })
    expect(refund.record.status).toBe("processed")
    const success = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-SUCCESS-LATER-WITH-CART",
      cartId: "cart_001",
      paymentRef: "pi_refund_without_cart",
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        cartId: "cart_001",
        paymentRef: "pi_refund_without_cart",
        reason: "PROVIDER_REFUND_RECEIVED",
      })
    )
  })

  it("reuses one external operation record when provider aliases change", async () => {
    const ledger = new ExternalOperationLedger()
    const first = {
      provider: "pp_paypal_paypal",
      capabilities: { idempotencyKey: true, lookup: false },
      execute: vi.fn(async () => {
        throw new Error("unknown outcome")
      }),
    } satisfies ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }>
    const request = {
      paymentProvider: "paypal",
      paymentRef: "capture_alias",
      amount: 98,
      currency: "usd",
      reason: "amount_mismatch",
    }
    const params = {
      opType: "payment.refund",
      entityType: "refund",
      entityId: "refund_alias",
      idempotencyKey: "idem_refund_alias",
      request,
    }
    const unknown = await ledger.runExternal(params, first)
    expect(unknown.status).toBe("unknown")

    const second = {
      ...first,
      provider: "paypal",
      execute: vi.fn(async () => ({ providerRef: "refund_confirmed" })),
    }
    const recovered = await ledger.runExternal(params, second)
    expect(recovered.status).toBe("succeeded")
    expect(recovered.record.id).toBe(unknown.record.id)
    expect(recovered.record.attempts).toBe(2)
    expect(ledger.listByStatus("succeeded")).toHaveLength(1)
    expect(ledger.get("paypal", params.idempotencyKey)?.id).toBe(unknown.record.id)
    expect(first.execute).toHaveBeenCalledTimes(1)
    expect(second.execute).toHaveBeenCalledTimes(1)
  })

  it.each([null, "ch_after_charge_lookup"])(
    "binds Stripe charge refund (paymentRef=%s) to its PI group and blocks completion",
    async (legacyPaymentRef) => {
    const ctx = testContext()
    const resolveStripeCharge = vi.fn(async ({ chargeId }: { chargeId: string }) => ({
      chargeId,
      paymentIntentId: "pi_after_charge_lookup",
      verified: true as const,
    }))
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge,
    })
    const refund = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-CHARGE-REFUND-NO-PI",
      eventType: "charge.refunded",
      resourceRef: "ch_after_charge_lookup",
      paymentRef: legacyPaymentRef,
      paymentGroupRef: legacyPaymentRef,
      providerRefForRefund: "ch_after_charge_lookup",
      amountMinor: 9800,
      status: "refunded",
    })
    expect(refund.record.status).toBe("processed")
    expect(resolveStripeCharge).toHaveBeenCalledTimes(1)

    const success = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-PI-AFTER-CHARGE-REFUND",
      paymentRef: "pi_after_charge_lookup",
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        paymentRef: "pi_after_charge_lookup",
        reason: "PROVIDER_REFUND_RECEIVED",
        resolution: "manual_review_queued",
      })
    )
    }
  )

  it("uses lookup cart for a cartless PayPal refund and claims each payment group once globally", async () => {
    const ctx = testContext()
    const resolvePayPalOrderId = vi.fn(async ({ captureId }: { captureId: string }) =>
      paypalRelationship(captureId, "order_cartless_refund", "cart_001")
    )
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId,
    })
    const refund = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-PP-CARTLESS-REFUND",
      eventType: "PAYMENT.CAPTURE.REFUNDED",
      cartId: null,
      paymentRef: "capture_cartless_refund",
      paymentGroupRef: null,
      providerRefForRefund: "capture_cartless_refund",
      status: "refunded",
    })
    expect(refund.record.status).toBe("processed")
    expect(resolvePayPalOrderId).toHaveBeenCalledTimes(1)
    const success = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-PP-ORDER-AFTER-CARTLESS-REFUND",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_cartless_refund",
      paymentGroupRef: "order_cartless_refund",
      orderRelationshipVerified: true,
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.deductInventory).not.toHaveBeenCalled()

    const globalCtx = testContext()
    const firstCart = cartState({ cartId: "cart_a" })
    const secondCart = cartState({ cartId: "cart_b", email: "other@example.com" })
    const first = await globalCtx.completion.completeCartOnce({
      cart: firstCart,
      paymentProvider: "stripe",
      paymentRef: "pi_global_unique",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: globalCtx.refundAdapter,
      deductInventory: globalCtx.deductInventory,
    })
    expect(first.type).toBe("order")
    const second = await globalCtx.completion.completeCartOnce({
      cart: secondCart,
      paymentProvider: "stripe",
      paymentRef: "pi_global_unique",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: globalCtx.refundAdapter,
      deductInventory: globalCtx.deductInventory,
    })
    expect(second.type).toBe("order")
    if (second.type === "order") expect(second.order.cartId).toBe("cart_a")
    expect(globalCtx.completion.getOrderByCartId("cart_b")).toBeUndefined()
    expect(globalCtx.deductInventory).toHaveBeenCalledTimes(1)

    const restoredCtx = testContext()
    restoredCtx.completion.restoreCompletedOrder(first.order)
    const afterRestore = await restoredCtx.completion.completeCartOnce({
      cart: secondCart,
      paymentProvider: "stripe",
      paymentRef: "pi_global_unique",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: restoredCtx.refundAdapter,
      deductInventory: restoredCtx.deductInventory,
    })
    expect(afterRestore.type).toBe("order")
    if (afterRestore.type === "order") expect(afterRestore.order.orderId).toBe(first.order.orderId)
    expect(restoredCtx.completion.getOrderByCartId("cart_b")).toBeUndefined()
    expect(restoredCtx.deductInventory).not.toHaveBeenCalled()
  })

  it("reuses a succeeded record when duplicate legacy aliases collide", async () => {
    const ledger = new ExternalOperationLedger()
    const params = {
      opType: "payment.refund",
      entityType: "refund",
      entityId: "refund_collision",
      idempotencyKey: "idem_refund_collision",
      request: { amount: 98 },
    }
    const failing = {
      provider: "pp_paypal_paypal",
      capabilities: { idempotencyKey: true, lookup: false },
      execute: vi.fn(async () => {
        throw new Error("unknown")
      }),
    }
    await ledger.runExternal(params, failing)
    const succeeded = {
      ...failing,
      provider: "paypal",
      execute: vi.fn(async () => ({ providerRef: "refund_done" })),
    }
    const done = await ledger.runExternal(params, succeeded)
    expect(done.status).toBe("succeeded")

    const recovered = {
      ...failing,
      provider: "paypal_alt",
      execute: vi.fn(async () => ({ providerRef: "should_not_execute" })),
    }
    const replay = await ledger.runExternal(params, recovered)
    expect(replay.status).toBe("succeeded")
    expect(replay.reused).toBe(true)
    expect(recovered.execute).not.toHaveBeenCalled()
    expect(ledger.listByStatus("succeeded")).toHaveLength(1)
    expect(ledger.get("paypal", params.idempotencyKey)?.providerRef).toBe("refund_done")
  })

  it("keeps an open relationship review for cartless unresolved refunds and resolves it after lookup", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const unresolved = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-UNRESOLVED-CHARGE-REFUND",
      eventType: "charge.refunded",
      cartId: null,
      resourceRef: "ch_unresolved_refund",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_unresolved_refund",
      status: "refunded",
    })
    expect(unresolved.record.status).toBe("deferred")
    expect(ctx.completion.getRelationshipReviews()).toContainEqual(
      expect.objectContaining({
        paymentProvider: "stripe",
        paymentRef: "ch_unresolved_refund",
        cartId: null,
        status: "open",
      })
    )

    const withLookup = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge: async ({ chargeId }) => ({
        chargeId,
        paymentIntentId: "pi_unresolved_refund",
        verified: true,
      }),
    })
    const resolved = await receiveAndProcess(ctx.inbox, withLookup, {
      eventId: "WH-RESOLVED-CHARGE-REFUND",
      eventType: "charge.refunded",
      cartId: "cart_001",
      resourceRef: "ch_unresolved_refund",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_unresolved_refund",
      status: "refunded",
    })
    expect(resolved.record.status).toBe("processed")
    const reviews = ctx.completion.getRelationshipReviews()
    expect(reviews.length).toBeGreaterThan(0)
    expect(reviews.every((review) => review.status === "resolved")).toBe(true)
  })

  it("converts an unresolved cartless refund into a stop-ship signal when PI success reveals the charge link", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const refund = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-CARTLESS-UNRESOLVED-THEN-PI",
      eventType: "charge.refunded",
      cartId: null,
      resourceRef: "ch_revealed_by_pi",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_revealed_by_pi",
      status: "refunded",
    })
    expect(refund.record.status).toBe("deferred")
    const success = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-PI-REVEALS-CHARGE",
      eventType: "payment_intent.succeeded",
      resourceRef: "ch_revealed_by_pi",
      paymentRef: "pi_revealed_by_success",
      paymentGroupRef: "pi_revealed_by_success",
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        paymentRef: "pi_revealed_by_success",
        reason: "PROVIDER_REFUND_RECEIVED",
        resolution: "manual_review_queued",
      })
    )
  })

  it("uses snapshot channel for legacy orders and protects unknown legacy PayPal relationships", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
    })
    await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-LEGACY-PP-WIN",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_legacy_pp",
      paymentGroupRef: "order_legacy_pp",
      orderRelationshipVerified: true,
    })
    const order = ctx.completion.getOrderByCartId("cart_001")!
    delete order.winningPaymentProvider
    delete order.winningOrderRelationshipSource

    const sameGroup = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-LEGACY-PP-SAME",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_legacy_pp",
      paymentGroupRef: "order_legacy_pp",
      orderRelationshipVerified: true,
    })
    expect(sameGroup.record.status).toBe("processed")
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()

    const distinct = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-LEGACY-PP-DISTINCT",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "order_distinct",
      paymentGroupRef: "order_distinct",
      orderRelationshipVerified: true,
    })
    expect(distinct.record.status).toBe("processed")
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        paymentProvider: "paypal",
        paymentRef: "order_distinct",
        resolution: "manual_review_queued",
      })
    )

    const stripeCtx = testContext()
    const stripeProcessor = new PaymentWebhookProcessor(stripeCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: stripeCtx.deductInventory,
      refundAdapters: { stripe: stripeCtx.refundAdapter },
    })
    await receiveAndProcess(stripeCtx.inbox, stripeProcessor, {
      eventId: "WH-LEGACY-STRIPE-WIN",
      paymentRef: "pi_legacy_stripe",
    })
    const stripeOrder = stripeCtx.completion.getOrderByCartId("cart_001")!
    delete stripeOrder.winningPaymentProvider
    delete stripeOrder.winningOrderRelationshipSource
    const stripeReplay = await receiveAndProcess(stripeCtx.inbox, stripeProcessor, {
      eventId: "WH-LEGACY-STRIPE-SAME",
      paymentRef: "pi_legacy_stripe",
    })
    expect(stripeReplay.record.status).toBe("processed")
    expect(stripeCtx.refundAdapter.execute).not.toHaveBeenCalled()
  })

  it("isolates anomaly state by provider and applies lookup-winner protection across providers", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
      resolvePayPalOrderId: async ({ captureId }) =>
        paypalRelationship(captureId, "order_lookup_winner"),
    })
    await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-LOOKUP-WINNER-FOR-STRIPE",
      eventType: "PAYMENT.CAPTURE.COMPLETED",
      paymentRef: "capture_lookup_winner",
      paymentGroupRef: null,
      providerRefForRefund: "capture_lookup_winner",
    })
    const stripe = await receiveAndProcess(ctx.inbox, processor, {
      provider: "stripe",
      eventId: "WH-STRIPE-DISTINCT-AFTER-LOOKUP",
      paymentRef: "same_id",
      amountMinor: 9800,
    })
    expect(stripe.record.status).toBe("processed")
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()

    const other = testContext()
    let failStripe = true
    const routes = {
      stripe: {
        ...other.refundAdapter,
        provider: "stripe",
        execute: vi.fn(async () => {
          if (failStripe) throw new Error("stripe outage")
          return { providerRef: "stripe_refund_ok" }
        }),
      },
      paypal: {
        ...other.refundAdapter,
        provider: "paypal",
        execute: vi.fn(async () => ({ providerRef: "paypal_refund_ok" })),
      },
    }
    const mixed = new PaymentWebhookProcessor(other.completion, {
      loadCart: async () => cartState(),
      deductInventory: other.deductInventory,
      refundAdapters: routes,
      p06Policy: "auto_refund",
    })
    await receiveAndProcess(other.inbox, mixed, {
      provider: "stripe",
      eventId: "WH-ANOMALY-STRIPE-SAME",
      paymentRef: "same_id",
      amountMinor: 1,
    })
    failStripe = false
    await receiveAndProcess(other.inbox, mixed, {
      provider: "paypal",
      eventId: "WH-ANOMALY-PAYPAL-SAME",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      paymentRef: "same_id",
      paymentGroupRef: "same_id",
      orderRelationshipVerified: true,
      amountMinor: 1,
    })
    expect(other.completion.getAnomalies()).toHaveLength(2)
    expect(other.completion.getAnomalies()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          paymentProvider: "stripe",
          paymentRef: "same_id",
          resolution: "refund_pending",
        }),
        expect.objectContaining({
          paymentProvider: "paypal",
          paymentRef: "same_id",
          resolution: "auto_refunded",
        }),
      ])
    )
  })

  it("uses manual review for amount mismatch and derives the refund key internally for auto refund", async () => {
    const manualCtx = testContext()
    const manual = new PaymentWebhookProcessor(manualCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: manualCtx.deductInventory,
      refundAdapters: refundRoutes(manualCtx),
      p06Policy: "manual_review",
    })
    const mismatch = await receiveAndProcess(manualCtx.inbox, manual, { amountMinor: 1 })
    expect(mismatch.record.status).toBe("processed")
    expect(manualCtx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(manualCtx.refundAdapter.execute).not.toHaveBeenCalled()

    const autoCtx = testContext()
    const auto = new PaymentWebhookProcessor(autoCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: autoCtx.deductInventory,
      refundAdapters: refundRoutes(autoCtx),
      p06Policy: "auto_refund",
    })
    await receiveAndProcess(autoCtx.inbox, auto, { amountMinor: 1 })
    expect(autoCtx.refundAdapter.execute).toHaveBeenCalledTimes(1)
    const expectedEntityId = "p06_cart_001_stripe_pi_001"
    const expectedKey = deriveExternalIdempotencyKey({
      type: "payment.refund",
      refundRecordId: expectedEntityId,
    })
    expect(autoCtx.external.get("mock-refund", expectedKey)).toMatchObject({
      entityId: expectedEntityId,
      idempotencyKey: expectedKey,
      status: "succeeded",
    })
    expect(expectedKey).not.toContain("evt_")
  })

  it("R8-F1: resolving one charge review cannot release another charge hold on the same cart", async () => {
    const ctx = testContext()
    const unresolved = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const first = await receiveAndProcess(ctx.inbox, unresolved, {
      eventId: "WH-R8-F1-A",
      eventType: "charge.refunded",
      resourceRef: "ch_unresolved_a",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_unresolved_a",
      status: "refunded",
    })
    expect(first.record.status).toBe("deferred")

    const resolving = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge: async ({ chargeId }) => ({
        chargeId,
        paymentIntentId: "pi_other_b",
        verified: true,
      }),
    })
    const second = await receiveAndProcess(ctx.inbox, resolving, {
      eventId: "WH-R8-F1-B",
      eventType: "charge.refunded",
      resourceRef: "ch_other_b",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_other_b",
      status: "refunded",
    })
    expect(second.record.status).toBe("processed")

    const success = await receiveAndProcess(ctx.inbox, resolving, {
      eventId: "WH-R8-F1-PI-A",
      paymentRef: "pi_unrelated_success",
      relatedResourceRef: null,
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeDefined()
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getRelationshipReviews()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ paymentRef: "ch_unresolved_a", status: "open" }),
        expect.objectContaining({ paymentRef: "ch_other_b", status: "resolved" }),
      ])
    )
  })

  it("R8-F2: signed PI latest_charge reveals an earlier cartless refund before completion", async () => {
    const ctx = testContext()
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    const signedBody = JSON.stringify({
      id: "evt_r8_pi_latest_charge",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_signed_latest_charge",
          latest_charge: "ch_signed_latest_charge",
          amount: 9800,
          currency: "usd",
          metadata: { cart_id: "cart_001" },
        },
      },
    })
    const verified = await verifier.verifyAndParse({
      rawBody: signedBody,
      headers: { "stripe-signature": stripeSignature(signedBody) },
      now: NOW,
    })
    expect(verified.event).toMatchObject({
      paymentRef: "pi_signed_latest_charge",
      relatedResourceRef: "ch_signed_latest_charge",
    })
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R8-F2-CARTLESS-REFUND",
      eventType: "charge.refunded",
      cartId: null,
      resourceRef: "ch_signed_latest_charge",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_signed_latest_charge",
      status: "refunded",
    })

    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: signedBody,
      signatureValid: true,
      eventId: verified.event.eventId,
      eventType: verified.event.eventType,
      resourceRef: verified.event.resourceRef,
      payload: { normalized: verified.event },
      now: NOW,
    })
    const processed = await ctx.inbox.processInboxRecord(
      received.inboxId,
      (row) => processor.processRecord(row),
      NOW
    )
    expect(processed.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        paymentRef: "pi_signed_latest_charge",
        reason: "PROVIDER_REFUND_RECEIVED",
      })
    )
  })

  it("R8-F2: PI success cannot create an order while the matching charge lookup is in flight", async () => {
    const ctx = testContext()
    let markLookupStarted: () => void = () => undefined
    const lookupStarted = new Promise<void>((resolve) => {
      markLookupStarted = resolve
    })
    let releaseLookup: () => void = () => undefined
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve
    })
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge: async ({ chargeId }) => {
        markLookupStarted()
        await lookupGate
        return { chargeId, paymentIntentId: "pi_lookup_race", verified: true }
      },
    })

    const pendingRefund = receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R8-RACE-REFUND",
      eventType: "charge.refunded",
      resourceRef: "ch_lookup_race",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_lookup_race",
      status: "refunded",
    })
    await lookupStarted
    const success = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R8-RACE-SUCCESS",
      paymentRef: "pi_lookup_race",
      relatedResourceRef: "ch_lookup_race",
    })
    expect(["processed", "deferred"]).toContain(success.record.status)
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()

    releaseLookup()
    const refund = await pendingRefund
    expect(refund.record.status).toBe("processed")
    const retry = await ctx.inbox.processInboxRecord(
      success.received.inboxId,
      (row) => processor.processRecord(row),
      success.record.nextRetryAt ?? NOW + 60_000
    )
    expect(retry.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
  })

  it("R8-F2: a delayed PayPal order success binds nested capture refund evidence", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
    })
    const refund = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-R8-PP-CARTLESS-REFUND",
      eventType: "PAYMENT.CAPTURE.REFUNDED",
      cartId: null,
      resourceRef: "capture_r8_nested",
      paymentRef: "capture_r8_nested",
      paymentGroupRef: null,
      providerRefForRefund: "capture_r8_nested",
      status: "refunded",
    })
    expect(refund.record.status).toBe("deferred")

    const success = await receiveAndProcess(ctx.inbox, processor, {
      provider: "paypal",
      eventId: "WH-R8-PP-ORDER-NESTED",
      eventType: "CHECKOUT.ORDER.COMPLETED",
      resourceRef: "order_r8_nested",
      paymentRef: "order_r8_nested",
      paymentGroupRef: "order_r8_nested",
      orderRelationshipVerified: true,
      providerRefForRefund: "capture_r8_nested",
      relatedResourceRef: "capture_r8_nested",
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
  })

  it("R8-F3: a permanent refund failure is reused for review and never executed again", async () => {
    const ctx = testContext()
    const adapter = {
      ...ctx.refundAdapter,
      execute: vi.fn(async () => {
        throw new Error("card does not support refunds")
      }),
      isPermanentFailure: () => true,
    } satisfies ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }>
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState({ currentCartTotal: 1, lockedPaymentSnapshotAmount: 1 }),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: adapter },
      p06Policy: "auto_refund",
    })
    const first = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R8-F3-FIRST",
      amountMinor: 1,
    })
    expect(first.record.status).toBe("processed")
    const second = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R8-F3-RETRY",
      amountMinor: 1,
    })
    expect(second.record.status).toBe("processed")
    expect(adapter.execute).toHaveBeenCalledTimes(1)
    expect(ctx.external.listByStatus("failed")).toHaveLength(1)
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ resolution: "manual_review_queued" })
    )
  })

  it("R9-F2: restoring then binding a legacy order migrates its global claim and cart replay", async () => {
    const firstCtx = testContext()
    const firstProcessor = new PaymentWebhookProcessor(firstCtx.completion, {
      loadCart: async () => cartState(),
      deductInventory: firstCtx.deductInventory,
      refundAdapters: { stripe: firstCtx.refundAdapter },
    })
    const first = await receiveAndProcess(firstCtx.inbox, firstProcessor, {
      eventId: "WH-R9-LEGACY-ORDER",
      paymentRef: "ch_legacy_order",
      resourceRef: "ch_legacy_order",
      providerRefForRefund: "ch_legacy_order",
    })
    expect(first.record.status).toBe("processed")
    const order = firstCtx.completion.getOrderByCartId("cart_001")!

    const restoredCtx = testContext()
    restoredCtx.completion.restoreCompletedOrder(order)
    expect(await restoredCtx.completion.bindPaymentAlias(
      "stripe",
      "ch_legacy_order",
      "pi_legacy_revealed",
      "cart_001"
    )).toBe(true)

    const otherCart = cartState({
      cartId: "cart_b",
      email: "buyer-b@example.com",
      items: [{ ...cartState().items[0]!, variantId: "var_b" }],
    })
    const second = await restoredCtx.completion.completeCartOnce({
      cart: otherCart,
      paymentProvider: "stripe",
      paymentRef: "pi_legacy_revealed",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: restoredCtx.refundAdapter,
      deductInventory: restoredCtx.deductInventory,
    })
    expect(second.type).toBe("order")
    if (second.type === "order") expect(second.order.orderId).toBe(order.orderId)
    expect(restoredCtx.completion.getOrderByCartId("cart_b")).toBeUndefined()
    expect(restoredCtx.deductInventory).not.toHaveBeenCalled()

    const replay = await restoredCtx.completion.completeCartOnce({
      cart: cartState(),
      paymentProvider: "stripe",
      paymentRef: "pi_legacy_revealed",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: restoredCtx.refundAdapter,
      deductInventory: restoredCtx.deductInventory,
    })
    expect(replay.type).toBe("order")
    if (replay.type === "order") expect(replay.replayed).toBe(true)
    expect(restoredCtx.refundAdapter.execute).not.toHaveBeenCalled()
  })

  it("R9-F2: binding a P-06 disposition preserves its original hold and stable refund intent", async () => {
    const ctx = testContext()
    let availableInventory = 0
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState({
        items: [{ ...cartState().items[0]!, availableInventory }],
      }),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      p06Policy: "manual_review",
    })
    const first = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R9-P06-OLD",
      paymentRef: "ch_p06_old",
      resourceRef: "ch_p06_old",
    })
    expect(first.record.status).toBe("processed")
    availableInventory = 10
    expect(await ctx.completion.bindPaymentAlias(
      "stripe",
      "ch_p06_old",
      "pi_p06_new",
      "cart_001"
    )).toBe(true)

    const second = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R9-P06-NEW",
      paymentRef: "pi_p06_new",
      resourceRef: "pi_p06_new",
    })
    expect(second.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ paymentRef: "pi_p06_new" })
    )
  })

  it("R9-F3: completion rechecks the canonical group after waiting for its lock", async () => {
    const ctx = testContext()
    const base = ctx.locks.withLocks.bind(ctx.locks)
    let rebound = false
    vi.spyOn(ctx.locks, "withLocks").mockImplementation(async (keys, fn, options) => {
      if (!rebound && keys.some((key) => key.includes("ch_waiting"))) {
        rebound = true
        await ctx.completion.bindPaymentAlias(
          "stripe",
          "ch_waiting",
          "pi_revealed_waiting",
          "cart_001"
        )
      }
      return base(keys, fn, options)
    })
    await expect(ctx.completion.completeCartOnce({
      cart: cartState(),
      paymentProvider: "stripe",
      paymentRef: "ch_waiting",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    })).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS", statusCode: 409 })
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()
  })

  it("R9-F1: checkout session expanded payment_intent latest_charge survives verification", async () => {
    const verifier = new StripeWebhookVerifier({ webhookSecret: SECRET })
    const body = JSON.stringify({
      id: "evt_r9_session_expanded_pi",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_r9_expanded",
          object: "checkout.session",
          payment_intent: {
            id: "pi_nested_expanded",
            object: "payment_intent",
            latest_charge: "ch_nested_pi",
          },
          amount_total: 9800,
          currency: "usd",
          metadata: { cart_id: "cart_001" },
        },
      },
    })
    const event = await verifier.verifyAndParse({
      rawBody: body,
      headers: { "stripe-signature": stripeSignature(body) },
      now: NOW,
    })
    expect(event.event).toMatchObject({
      paymentRef: "pi_nested_expanded",
      relatedResourceRef: "ch_nested_pi",
    })
  })

  it("R9-F4: failed plus unresolved legacy alias records require review before execute", async () => {
    const ctx = testContext()
    const now = Date.now()
    const makeRecord = (id: string, provider: string, status: "failed" | "unknown") => ({
      id,
      provider,
      opType: "refund",
      entityType: "payment",
      entityId: "cart_001",
      idempotencyKey: "refund_r9_conflict",
      request: {},
      status,
      providerRef: null,
      attempts: 1,
      lastError: status === "failed" ? "permanent" : "timeout",
      createdAt: now,
      updatedAt: now,
    })
    ctx.external.restoreRecord(makeRecord("r9_failed", "pp_stripe_stripe", "failed"))
    ctx.external.restoreRecord(makeRecord("r9_unknown", "stripe", "unknown"))
    const adapter = {
      ...ctx.refundAdapter,
      provider: "pp_stripe_stripe",
      execute: vi.fn(async () => ({ providerRef: "refund_should_not_run" })),
    }
    const result = await ctx.external.runExternal({
      opType: "refund",
      entityType: "payment",
      entityId: "cart_001",
      idempotencyKey: "refund_r9_conflict",
      request: {},
    }, adapter)
    expect(result.requiresManualReview).toBe(true)
    expect(adapter.execute).not.toHaveBeenCalled()
  })

  it("R10-F5: unrelated cartless reviews do not block a different payment or cart", async () => {
    const ctx = testContext()
    await ctx.completion.recordUnverifiedPaymentRelationship({
      paymentProvider: "stripe",
      paymentRef: "ch_unrelated_cartless",
      cartId: null,
      reason: "STRIPE_PAYMENT_RELATIONSHIP_PENDING",
      refundObserved: true,
    })
    const otherCart = cartState({
      cartId: "cart_unrelated",
      email: "other@example.com",
      items: [{ ...cartState().items[0]!, variantId: "var_unrelated" }],
    })
    const result = await ctx.completion.completeCartOnce({
      cart: otherCart,
      paymentProvider: "stripe",
      paymentRef: "pi_unrelated",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    expect(result.type).toBe("order")
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
  })

  it("R10-F4: a rejected alias migration leaves neither alias nor order mutation behind", async () => {
    const ctx = testContext()
    const orderA = {
      orderId: "ord_r10_a",
      cartId: "cart_a",
      winningPaymentProvider: "stripe",
      winningPaymentRef: "pi_r10_a",
    } as never
    const orderB = {
      orderId: "ord_r10_b",
      cartId: "cart_b",
      winningPaymentProvider: "stripe",
      winningPaymentRef: "pi_r10_b",
    } as never
    ctx.completion.restoreCompletedOrder(orderA)
    ctx.completion.restoreCompletedOrder(orderB)
    await expect(ctx.completion.bindPaymentAlias(
      "stripe",
      "pi_r10_a",
      "pi_r10_b",
      "cart_a"
    )).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })
    expect(ctx.completion.resolvePaymentGroup("stripe", "pi_r10_a")).toBe("pi_r10_a")
    expect(ctx.completion.resolvePaymentGroup("stripe", "pi_r10_b")).toBe("pi_r10_b")
    expect(ctx.completion.getOrderByCartId("cart_a")?.winningPaymentRef).toBe("pi_r10_a")
  })

  it("R10-F3: repeated merges preserve refund conflict and external-stop markers", async () => {
    const ctx = testContext()
    const cart = cartState()
    const refundAdapter = {
      ...ctx.refundAdapter,
      execute: vi.fn(async () => {
        throw new Error("provider timeout")
      }),
    }
    const winner = await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_winner",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    expect(winner.type).toBe("order")
    const duplicateA = await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "ch_intent_a",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    expect(duplicateA.type).toBe("order")
    if (duplicateA.type === "order") expect(duplicateA.duplicatePaymentRefundPending).toBe(true)
    const duplicateB = await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "ch_intent_b",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    expect(duplicateB.type).toBe("order")
    if (duplicateB.type === "order") expect(duplicateB.duplicatePaymentRefundPending).toBe(true)
    refundAdapter.execute.mockClear()
    await ctx.completion.registerExternalRefund({
      paymentProvider: "stripe",
      paymentRef: "ch_external_only",
      cartId: cart.cartId,
      refundTarget: "ch_external_only",
    })
    await ctx.completion.bindPaymentAlias("stripe", "ch_intent_a", "pi_merged", cart.cartId)
    await ctx.completion.bindPaymentAlias("stripe", "ch_external_only", "pi_merged", cart.cartId)
    await ctx.completion.bindPaymentAlias("stripe", "ch_intent_b", "pi_merged", cart.cartId)
    const disposition = await ctx.completion.resolveRefundDisposition({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_merged",
      refundTarget: "pi_merged",
      paidAmount: 98,
      paidCurrency: "usd",
      reason: "DUPLICATE_PAYMENT_ON_COMPLETED_CART",
      refundRecordId: "dup_cart_001_stripe_pi_merged",
      adapter: ctx.refundAdapter,
      allowRefund: true,
      // Direct private-method probe: this test is not inside a lock callback.
      assertCurrent: async () => undefined,
    })
    expect(disposition.resolution).toBe("manual_review_queued")
    expect(ctx.refundAdapter.execute).not.toHaveBeenCalled()
  })

  it("R10-F2: an expired lock cannot start a second inventory deduction while the first commits", async () => {
    const ctx = testContext()
    let releaseInventory: () => void = () => undefined
    const inventoryGate = new Promise<void>((resolve) => {
      releaseInventory = resolve
    })
    const deduct = vi.fn(async () => {
      await inventoryGate
    })
    const params = {
      cart: cartState(),
      paymentProvider: "stripe",
      paymentRef: "pi_expired_lock",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: deduct,
    } as const
    const first = ctx.completion.completeCartOnce({ ...params })
    await vi.waitFor(() => expect(deduct).toHaveBeenCalledTimes(1))
    await expect(ctx.completion.completeCartOnce({ ...params })).rejects.toMatchObject({
      code: "REQUEST_IN_PROGRESS",
    })
    expect(deduct).toHaveBeenCalledTimes(1)
    releaseInventory()
    const completed = await first
    expect(completed.type).toBe("order")
    expect(ctx.completion.getOrderByCartId("cart_001")?.orderId).toBe(
      completed.type === "order" ? completed.order.orderId : "missing"
    )
  })

  it("R10-F1: bind re-resolves a stale midpoint and migrates the restored order to final PI", async () => {
    const ctx = testContext()
    const order = {
      orderId: "ord_r10_chain",
      cartId: "cart_chain",
      winningPaymentProvider: "stripe",
      winningPaymentRef: "ch_race_chain",
    } as never
    ctx.completion.restoreCompletedOrder(order)
    await ctx.completion.bindPaymentAlias("stripe", "pi_mid_chain", "pi_final_chain")

    const base = ctx.locks.withLocks.bind(ctx.locks)
    let rebound = false
    vi.spyOn(ctx.locks, "withLocks").mockImplementation(async (keys, fn, options) => {
      if (!rebound && keys.some((key) => key.includes("ch_race_chain"))) {
        rebound = true
        await ctx.completion.bindPaymentAlias("stripe", "pi_mid_chain", "pi_final_chain")
      }
      return base(keys, fn, options)
    })
    await ctx.completion.bindPaymentAlias("stripe", "ch_race_chain", "pi_mid_chain", "cart_chain")
    expect(ctx.completion.resolvePaymentGroup("stripe", "ch_race_chain")).toBe("pi_final_chain")
    expect(order.winningPaymentRef).toBe("pi_final_chain")
    const otherCart = cartState({
      cartId: "cart_other_chain",
      email: "other@example.com",
      items: [{ ...cartState().items[0]!, variantId: "var_other_chain" }],
    })
    const replay = await ctx.completion.completeCartOnce({
      cart: otherCart,
      paymentProvider: "stripe",
      paymentRef: "pi_final_chain",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    expect(replay.type).toBe("order")
    if (replay.type === "order") expect(replay.order.orderId).toBe("ord_r10_chain")
    expect(ctx.deductInventory).not.toHaveBeenCalled()
  })

  it("R11-F1: an ambiguous inventory failure is never blindly deducted again", async () => {
    const ctx = testContext()
    let stock = 10
    const deduct = vi.fn(async () => {
      stock -= 1
      throw new Error("inventory response lost after commit")
    })
    const params = {
      cart: cartState(),
      paymentProvider: "stripe",
      paymentRef: "pi_inventory_unknown",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: deduct,
    }
    await expect(ctx.completion.completeCartOnce({ ...params })).rejects.toThrow(
      "inventory response lost after commit"
    )
    expect(ctx.completion.getInventoryOperationStatus(
      "cart_001",
      "stripe",
      "pi_inventory_unknown"
    )?.status).toBe("unknown")
    await expect(ctx.completion.completeCartOnce({ ...params })).rejects.toMatchObject({
      code: "REQUEST_IN_PROGRESS",
    })
    expect(deduct).toHaveBeenCalledTimes(1)
    expect(stock).toBe(9)
    expect(ctx.completion.getOrderByCartId("cart_001")).toBeUndefined()

    await ctx.completion.reconcileInventoryOperation({
      cartId: "cart_001",
      provider: "stripe",
      paymentRef: "pi_inventory_unknown",
      outcome: "deducted",
    })
    const completed = await ctx.completion.completeCartOnce({ ...params })
    expect(completed.type).toBe("order")
    expect(deduct).toHaveBeenCalledTimes(1)
    expect(stock).toBe(9)
  })

  it("R11-F1: snapshot failure and alias migration never deduct the same cart twice", async () => {
    const ctx = testContext()
    const snapshotError = new Error("snapshot store unavailable")
    const writeOnce = vi.spyOn(ctx.snapshots, "writeOnce")
      .mockImplementationOnce(() => { throw snapshotError })
    const params = {
      cart: cartState({ cartId: "cart_snapshot_r11" }),
      paymentProvider: "stripe",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    await expect(ctx.completion.completeCartOnce({
      ...params,
      paymentRef: "pi_before_alias",
    })).rejects.toBe(snapshotError)
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getInventoryOperationStatus(
      params.cart.cartId,
      "stripe",
      "pi_before_alias"
    )?.status).toBe("deducted")

    await ctx.completion.bindPaymentAlias(
      "stripe",
      "pi_before_alias",
      "pi_after_alias",
      params.cart.cartId
    )
    const completed = await ctx.completion.completeCartOnce({
      ...params,
      paymentRef: "pi_after_alias",
    })
    expect(completed.type).toBe("order")
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(writeOnce).toHaveBeenCalledTimes(2)
  })

  it("R11-F1: cart changes after deduction require reconciliation", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_changed_r11" })
    const params = {
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_changed_r11",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    vi.spyOn(ctx.snapshots, "writeOnce").mockImplementationOnce(() => {
      throw new Error("snapshot unavailable")
    })
    await expect(ctx.completion.completeCartOnce(params)).rejects.toThrow("snapshot unavailable")
    await expect(ctx.completion.completeCartOnce({
      ...params,
      cart: cartState({
        cartId: cart.cartId,
        currentCartTotal: 196,
        lockedPaymentSnapshotAmount: 196,
        items: [{ ...cart.items[0]!, quantity: 2, unitPrice: 98 }],
      }),
      paidAmount: 196,
    })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ reason: "CART_CHANGED_AFTER_INVENTORY_DEDUCTION" })
    )
  })

  it("R11-F2: a late verified refund relationship holds an already-created order", async () => {
    const ctx = testContext()
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const refundEvent = {
      eventId: "WH-R11-LATE-REFUND",
      eventType: "charge.refunded",
      cartId: null,
      resourceRef: "ch_late",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_late",
      status: "refunded",
    }
    const refund = await receiveAndProcess(ctx.inbox, processor, refundEvent)
    expect(refund.record.status).toBe("deferred")

    const success = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R11-LATE-SUCCESS",
      paymentRef: "pi_late",
      resourceRef: "pi_late",
      relatedResourceRef: null,
    })
    expect(success.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")?.platformStatus).toBe("confirmed")

    const resolvedProcessor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState(),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge: async () => ({
        chargeId: "ch_late",
        paymentIntentId: "pi_late",
        verified: true,
      }),
    })
    const resolved = await ctx.inbox.processInboxRecord(
      refund.received.inboxId,
      (row) => resolvedProcessor.processRecord(row),
      refund.record.nextRetryAt ?? NOW + 60_000
    )
    expect(resolved.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")?.platformStatus).toBe("manual_hold")
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ reason: "LATE_REFUND_RELATIONSHIP" })
    )
  })

  it("R11-F3: merging an unverified intent into P-06 prevents another refund attempt", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r11_f3" })
    const adapter = {
      ...ctx.refundAdapter,
      execute: vi.fn(async () => {
        throw new Error("refund response lost")
      }),
    }
    const p06 = await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_p06_r11",
      paidAmount: 1,
      paidCurrency: "usd",
      refundAdapter: adapter,
      deductInventory: ctx.deductInventory,
      p06Policy: "auto_refund",
    })
    expect(p06.type).toBe("paid_pending_resolution")
    if (p06.type === "paid_pending_resolution") {
      expect(p06.resolution).toBe("refund_pending")
    }
    expect(adapter.execute).toHaveBeenCalledTimes(1)

    ctx.completion.restoreCompletedOrder({
      orderId: "ord_r11_winner",
      cartId: cart.cartId,
      winningPaymentProvider: "stripe",
      winningPaymentRef: "pi_winner_r11",
      winningOrderRelationshipSource: "webhook",
      snapshot: { channelRef: "stripe" },
      platformStatus: "confirmed",
    } as never)
    const unverified = await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "ch_unverified_r11",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: adapter,
      deductInventory: ctx.deductInventory,
      orderRelationshipSource: "lookup",
    })
    expect(unverified.type).toBe("order")
    if (unverified.type === "order") {
      expect(unverified.duplicatePaymentManualReviewQueued).toBe(true)
      expect(unverified.duplicatePaymentAutoRefunded).not.toBe(true)
    }

    await ctx.completion.bindPaymentAlias(
      "stripe",
      "ch_unverified_r11",
      "pi_p06_r11",
      cart.cartId
    )
    const retry = await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_p06_r11",
      paidAmount: 1,
      paidCurrency: "usd",
      refundAdapter: adapter,
      deductInventory: ctx.deductInventory,
      p06Policy: "auto_refund",
    })
    expect(retry.type).toBe("paid_pending_resolution")
    if (retry.type === "paid_pending_resolution") {
      expect(retry.resolution).toBe("manual_review_queued")
    }
    expect(adapter.execute).toHaveBeenCalledTimes(1)
    expect(ctx.external.listByStatus("unknown")).toHaveLength(1)
  })

  it("R12-F1: deducted inventory is not reassessed as insufficient after snapshot failure", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r12_f1" })
    const deduct = vi.fn(async () => {})
    const adapter = { ...ctx.refundAdapter, execute: vi.fn(ctx.refundAdapter.execute) }
    const params = {
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r12_f1",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: adapter,
      deductInventory: deduct,
      p06Policy: "auto_refund" as const,
    }
    vi.spyOn(ctx.snapshots, "writeOnce").mockImplementationOnce(() => {
      throw new Error("snapshot failed after deduction")
    })
    await expect(ctx.completion.completeCartOnce(params)).rejects.toThrow(
      "snapshot failed after deduction"
    )
    const retry = await ctx.completion.completeCartOnce({
      ...params,
      cart: cartState({
        cartId: cart.cartId,
        items: [{ ...cart.items[0]!, availableInventory: 0 }],
      }),
    })
    expect(retry.type).toBe("order")
    expect(deduct).toHaveBeenCalledTimes(1)
    expect(adapter.execute).not.toHaveBeenCalled()
    expect(ctx.completion.getOrderByCartId(cart.cartId)?.platformStatus).not.toBe("manual_hold")
  })

  it("R12-F2: direct cartless signals and multi-step aliases hold committed orders", async () => {
    const direct = testContext()
    const directResult = await direct.completion.completeCartOnce({
      cart: cartState({ cartId: "cart_r12_direct" }),
      paymentProvider: "stripe",
      paymentRef: "pi_r12_direct",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: direct.refundAdapter,
      deductInventory: direct.deductInventory,
    })
    expect(directResult.type).toBe("order")
    await direct.completion.registerExternalRefund({
      paymentProvider: "stripe",
      paymentRef: "pi_r12_direct",
      cartId: null,
      refundTarget: "ch_r12_direct",
    })
    expect(direct.completion.getOrderByCartId("cart_r12_direct")?.platformStatus).toBe("manual_hold")
    expect(direct.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ reason: "LATE_REFUND_RELATIONSHIP" })
    )

    const chained = testContext()
    await chained.completion.restoreCompletedOrder({
      orderId: "ord_r12_chain",
      cartId: "cart_r12_chain",
      winningPaymentProvider: "stripe",
      winningPaymentRef: "pi_final_r12",
      snapshot: { channelRef: "stripe" },
      platformStatus: "confirmed",
    } as never)
    await chained.completion.bindPaymentAlias("stripe", "ch_r12_chain", "pi_mid_r12", null)
    await chained.completion.registerExternalRefund({
      paymentProvider: "stripe",
      paymentRef: "ch_r12_chain",
      cartId: null,
    })
    await chained.completion.bindPaymentAlias("stripe", "pi_mid_r12", "pi_final_r12", null)
    expect(chained.completion.getOrderByCartId("cart_r12_chain")?.platformStatus).toBe("manual_hold")
    expect(chained.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ reason: "LATE_REFUND_RELATIONSHIP" })
    )
  })

  it("R12-F3: external signal preserves the first unknown refund and permits lookup only", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r12_f3" })
    const execute = vi.fn(async () => { throw new Error("lost refund response") })
    const lookup = vi.fn(async () => null)
    const adapter = {
      ...ctx.refundAdapter,
      capabilities: { idempotencyKey: true, lookup: true },
      execute,
      lookup,
    }
    const params = {
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r12_f3",
      paidAmount: 1,
      paidCurrency: "usd",
      refundAdapter: adapter,
      deductInventory: ctx.deductInventory,
      p06Policy: "auto_refund" as const,
    }
    const first = await ctx.completion.completeCartOnce(params)
    expect(first.type === "paid_pending_resolution" && first.resolution).toBe("refund_pending")
    expect(execute).toHaveBeenCalledTimes(1)
    const firstKey = vi.mocked(execute).mock.calls[0]?.[1].idempotencyKey
    await ctx.completion.registerExternalRefund({
      paymentProvider: "stripe",
      paymentRef: "ch_external_r12_f3",
      cartId: cart.cartId,
      refundTarget: "ch_external_r12_f3",
    })
    await ctx.completion.bindPaymentAlias(
      "stripe",
      "ch_external_r12_f3",
      "pi_r12_f3",
      cart.cartId
    )
    const retry = await ctx.completion.completeCartOnce(params)
    expect(retry.type).toBe("paid_pending_resolution")
    if (retry.type === "paid_pending_resolution") {
      expect(retry.resolution).toBe("refund_pending")
    }
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: firstKey })
    )
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("R12-F4: order replay reschedules an outbox message whose first publish failed", async () => {
    const ctx = testContext()
    const enqueue = vi.spyOn(ctx.queue, "enqueue")
      .mockRejectedValueOnce(new Error("queue unavailable"))
    const params = {
      cart: cartState({ cartId: "cart_r12_f4" }),
      paymentProvider: "stripe",
      paymentRef: "pi_r12_f4",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    await expect(ctx.completion.completeCartOnce(params)).rejects.toThrow("queue unavailable")
    const firstMessage = ctx.outbox.listMessages()[0]
    expect(firstMessage?.status).toBe("pending")
    const replay = await ctx.completion.completeCartOnce(params)
    expect(replay.type).toBe("order")
    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(ctx.outbox.listMessages()).toHaveLength(1)
    expect(ctx.outbox.getMessage(firstMessage!.id)?.status).toBe("pending")
  })

  it("R13-F1: reconciliation cannot delete an in-flight inventory deduction", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r13_f1" })
    let stock = 10
    let enterDeduct!: () => void
    let releaseDeduct!: () => void
    const entered = new Promise<void>((resolve) => { enterDeduct = resolve })
    const gate = new Promise<void>((resolve) => { releaseDeduct = resolve })
    const deduct = vi.fn(async () => {
      stock -= 1
      enterDeduct()
      await gate
      throw new Error("response lost after deduction")
    })
    const params = {
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r13_f1",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: deduct,
    }
    const pending = ctx.completion.completeCartOnce(params)
    await entered
    await expect(ctx.completion.reconcileInventoryOperation({
      cartId: cart.cartId,
      provider: "stripe",
      paymentRef: "pi_r13_f1",
      outcome: "not_deducted",
    })).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS" })
    releaseDeduct()
    await expect(pending).rejects.toThrow("response lost after deduction")
    expect(ctx.completion.getInventoryOperationStatus(
      cart.cartId,
      "stripe",
      "pi_r13_f1"
    )?.status).toBe("unknown")
    await expect(ctx.completion.completeCartOnce(params)).rejects.toMatchObject({
      code: "REQUEST_IN_PROGRESS",
    })
    expect(deduct).toHaveBeenCalledTimes(1)
    expect(stock).toBe(9)
  })

  it("R13-F2: repeated verified lookup binding to the same canonical group still holds the order", async () => {
    const ctx = testContext()
    await ctx.completion.restoreCompletedOrder({
      orderId: "ord_r13_f2",
      cartId: "cart_r13_f2",
      winningPaymentProvider: "stripe",
      winningPaymentRef: "pi_final_r13",
      snapshot: { channelRef: "stripe" },
      platformStatus: "confirmed",
    } as never)
    await ctx.completion.bindPaymentAlias("stripe", "ch_r13_f2", "pi_mid_r13", null)
    await ctx.completion.bindPaymentAlias("stripe", "pi_mid_r13", "pi_final_r13", null)
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cartState({ cartId: "cart_r13_f2" }),
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge: async () => ({
        chargeId: "ch_r13_f2",
        paymentIntentId: "pi_final_r13",
        verified: true,
      }),
    })
    const result = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R13-F2-REFUND",
      eventType: "charge.refunded",
      cartId: null,
      resourceRef: "ch_r13_f2",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_r13_f2",
      status: "refunded",
    })
    expect(result.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_r13_f2")?.platformStatus).toBe("manual_hold")
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ reason: "LATE_REFUND_RELATIONSHIP" })
    )
  })

  it("R13-F3: merging P-06 unknown into UNVERIFIED preserves the first lookup identity", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r13_f3" })
    const execute = vi.fn(async () => { throw new Error("lost refund response") })
    const lookup = vi.fn(async () => null)
    const adapter = {
      ...ctx.refundAdapter,
      capabilities: { idempotencyKey: true, lookup: true },
      execute,
      lookup,
    }
    const p06Params = {
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_p06_r13",
      paidAmount: 1,
      paidCurrency: "usd",
      refundAdapter: adapter,
      deductInventory: ctx.deductInventory,
      p06Policy: "auto_refund" as const,
    }
    const p06 = await ctx.completion.completeCartOnce(p06Params)
    expect(p06.type).toBe("paid_pending_resolution")
    const firstKey = vi.mocked(execute).mock.calls[0]?.[1].idempotencyKey

    await ctx.completion.restoreCompletedOrder({
      orderId: "ord_r13_f3_winner",
      cartId: cart.cartId,
      winningPaymentProvider: "stripe",
      winningPaymentRef: "pi_winner_r13",
      snapshot: { channelRef: "stripe" },
      platformStatus: "confirmed",
    } as never)
    await ctx.completion.completeCartOnce({
      ...p06Params,
      paymentRef: "ch_unverified_r13",
      paidAmount: 98,
      orderRelationshipSource: "lookup" as const,
    })
    await ctx.completion.bindPaymentAlias("stripe", "ch_unverified_r13", "pi_mid_r13", cart.cartId)
    await ctx.completion.bindPaymentAlias("stripe", "pi_p06_r13", "pi_mid_r13", cart.cartId)

    const retry = await ctx.completion.completeCartOnce(p06Params)
    expect(retry.type).toBe("order")
    if (retry.type === "order") {
      expect(retry.duplicatePaymentManualReviewQueued).toBe(true)
    }
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: firstKey,
    }))
    const refundRecord = ctx.external.listByStatus("unknown")[0]
    expect(refundRecord?.request).toMatchObject({
      amount: 1,
      paymentRef: "pi_p06_r13",
    })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("R13-F4: unresolved-review replay still compensates a failed order notification", async () => {
    const ctx = testContext()
    const enqueue = vi.spyOn(ctx.queue, "enqueue")
      .mockRejectedValueOnce(new Error("queue unavailable"))
    const params = {
      cart: cartState({ cartId: "cart_r13_f4" }),
      paymentProvider: "stripe",
      paymentRef: "pi_r13_f4",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    await expect(ctx.completion.completeCartOnce(params)).rejects.toThrow("queue unavailable")
    await ctx.completion.recordUnverifiedPaymentRelationship({
      paymentProvider: "stripe",
      paymentRef: "ch_r13_f4",
      cartId: null,
      reason: "STRIPE_PAYMENT_RELATIONSHIP_PENDING",
      refundObserved: true,
    })
    const replay = await ctx.completion.completeCartOnce({
      ...params,
      relatedResourceRef: "ch_r13_f4",
    })
    expect(replay.type).toBe("order")
    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(ctx.outbox.listMessages()).toHaveLength(1)
  })

  it("R14-F1: a verified relationship conflict holds both known payment groups", async () => {
    const ctx = testContext()
    for (const [orderId, cartId, paymentRef] of [
      ["ord_r14_f1_a", "cart_r14_f1_a", "pi_r14_f1_a"],
      ["ord_r14_f1_b", "cart_r14_f1_b", "pi_r14_f1_b"],
    ] as const) {
      await ctx.completion.restoreCompletedOrder({
        orderId,
        cartId,
        winningPaymentProvider: "stripe",
        winningPaymentRef: paymentRef,
        snapshot: { channelRef: "stripe" },
        platformStatus: "confirmed",
      } as never)
    }
    await ctx.completion.bindPaymentAlias("stripe", "ch_r14_f1", "pi_r14_f1_a", null)
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => null,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      resolveStripeCharge: async () => ({
        chargeId: "ch_r14_f1",
        paymentIntentId: "pi_r14_f1_b",
        verified: true,
      }),
    })

    const result = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R14-F1",
      eventType: "charge.refunded",
      cartId: null,
      resourceRef: "ch_r14_f1",
      paymentRef: null,
      paymentGroupRef: null,
      providerRefForRefund: "ch_r14_f1",
      status: "refunded",
    })

    expect(result.record.status).toBe("deferred")
    expect(ctx.completion.getOrderByCartId("cart_r14_f1_a")?.platformStatus).toBe("manual_hold")
    expect(ctx.completion.getOrderByCartId("cart_r14_f1_b")?.platformStatus).toBe("manual_hold")
    expect(ctx.completion.resolvePaymentGroup("stripe", "ch_r14_f1")).toBe("pi_r14_f1_a")
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ reason: "PAYMENT_RELATIONSHIP_CONFLICT" })
    )
  })

  it("R14-F2a: Processor pre-completion defer still compensates the order outbox", async () => {
    const ctx = testContext()
    const enqueue = vi.spyOn(ctx.queue, "enqueue")
      .mockRejectedValueOnce(new Error("queue unavailable"))
    const params = {
      cart: cartState({ cartId: "cart_r14_f2a" }),
      paymentProvider: "stripe",
      paymentRef: "pi_r14_f2a",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    await expect(ctx.completion.completeCartOnce(params)).rejects.toThrow("queue unavailable")
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => null,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })

    const result = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R14-F2A",
      cartId: "cart_r14_f2a",
      paymentRef: "pi_r14_f2a",
      relatedResourceRef: "ch_r14_f2a",
      providerRefForRefund: "ch_r14_f2a",
    })

    expect(result.record.status).toBe("deferred")
    expect(result.record.processedAt).toBeNull()
    expect(enqueue.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(ctx.outbox.listMessages()).toHaveLength(1)
  })

  it("R14-F2b: review registered while loadCart waits cannot mark an existing order processed", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r14_f2b" })
    await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r14_f2b",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => {
        await ctx.completion.recordUnverifiedPaymentRelationship({
          paymentProvider: "stripe",
          paymentRef: "ch_r14_f2b",
          cartId: null,
          reason: "STRIPE_PAYMENT_RELATIONSHIP_PENDING",
          refundObserved: true,
        })
        return cart
      },
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })

    const result = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R14-F2B",
      cartId: cart.cartId,
      paymentRef: "pi_r14_f2b",
      relatedResourceRef: "ch_r14_f2b",
      providerRefForRefund: "ch_r14_f2b",
    })

    expect(result.record.status).toBe("deferred")
    expect(result.record.processedAt).toBeNull()
    expect(ctx.completion.getOrderByCartId(cart.cartId)?.platformStatus).toBe("manual_hold")
    expect(ctx.completion.getRelationshipReviews()).toContainEqual(
      expect.objectContaining({ paymentRef: "ch_r14_f2b", status: "open" })
    )
  })

  it("R14-F3: duplicate provider delivery repairs failed initial inbox scheduling", async () => {
    const ctx = testContext()
    vi.spyOn(ctx.queue, "enqueue").mockRejectedValueOnce(new Error("queue unavailable"))
    const input = {
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r14_f3_initial",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r14_f3",
      payload: { normalized: { eventId: "evt_r14_f3_initial" } },
      now: NOW,
    }
    await expect(ctx.inbox.receiveWebhook(input)).rejects.toThrow("queue unavailable")

    const duplicate = await ctx.inbox.receiveWebhook(input)
    expect(duplicate.duplicate).toBe(true)
    expect(ctx.queue.scheduledJobs).toHaveLength(1)
    expect(ctx.inbox.getRecord(duplicate.inboxId)).toMatchObject({
      status: "received",
      attempts: 0,
    })
  })

  it("R14-F3: duplicate delivery repairs failed deferred retry scheduling", async () => {
    const ctx = testContext()
    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r14_f3_defer",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r14_f3_defer",
      payload: {},
      now: NOW,
    })
    vi.spyOn(ctx.queue, "enqueue").mockRejectedValueOnce(new Error("queue unavailable"))
    await expect(
      ctx.inbox.processInboxRecord(
        received.inboxId,
        async () => ({ outcome: "defer", reason: "cart not ready" }),
        NOW
      )
    ).rejects.toThrow("queue unavailable")

    await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r14_f3_defer",
      eventType: "payment_intent.succeeded",
      payload: {},
      now: NOW,
    })
    expect(ctx.queue.scheduledJobs.some((job) =>
      String(job.options.singletonKey).includes("attempt:1")
    )).toBe(true)
    expect(ctx.inbox.getRecord(received.inboxId)?.status).toBe("deferred")
  })

  it.each([
    ["A first, merge A then B", ["pi_r14_f4_a", "pi_r14_f4_b"]],
    ["A first, merge B then A", ["pi_r14_f4_b", "pi_r14_f4_a"]],
  ])("R14-F4: all refund intents are read-only replayed in observation order (%s)", async (_label, mergeOrder) => {
    const ctx = testContext()
    const cartId = `cart_r14_f4_${mergeOrder.join("_")}`
    const cart = cartState({
      cartId,
      items: [{
        ...cartState().items[0]!,
        availableInventory: 0,
      }],
    })
    const execute = vi.fn(async () => { throw new Error("lost refund response") })
    const lookup = vi.fn(async () => null)
    const adapter = {
      ...ctx.refundAdapter,
      capabilities: { idempotencyKey: true, lookup: true },
      execute,
      lookup,
    }
    const base = {
      cart,
      paymentProvider: "stripe",
      paidCurrency: "usd",
      refundAdapter: adapter,
      deductInventory: ctx.deductInventory,
    }
    for (const paymentRef of ["pi_r14_f4_a", "pi_r14_f4_b"] as const) {
      const outcome = await ctx.completion.completeCartOnce({
        ...base,
        paymentRef,
        paidAmount: 98,
      })
      expect(outcome).toMatchObject({
        type: "paid_pending_resolution",
        reason: "INSUFFICIENT_INVENTORY",
      })
    }
    await ctx.completion.restoreCompletedOrder({
      orderId: `ord_${cartId}`,
      cartId,
      winningPaymentProvider: "stripe",
      winningPaymentRef: "pi_r14_f4_winner",
      snapshot: { channelRef: "stripe" },
      platformStatus: "confirmed",
    } as never)
    await ctx.completion.completeCartOnce({
      ...base,
      paymentRef: "pi_r14_f4_unverified",
      paidAmount: 98,
      orderRelationshipSource: "lookup",
    })
    for (const paymentRef of mergeOrder) {
      await ctx.completion.bindPaymentAlias("stripe", paymentRef, "pi_r14_f4_group", cartId)
    }
    await ctx.completion.bindPaymentAlias(
      "stripe",
      "pi_r14_f4_unverified",
      "pi_r14_f4_group",
      cartId
    )

    await ctx.completion.completeCartOnce({
      ...base,
      paymentRef: "pi_r14_f4_a",
      paidAmount: 98,
    })

    const recordA = `p06_${cartId}_stripe_pi_r14_f4_a`
    const recordB = `p06_${cartId}_stripe_pi_r14_f4_b`
    const keyA = deriveExternalIdempotencyKey({ type: "payment.refund", refundRecordId: recordA })
    const keyB = deriveExternalIdempotencyKey({ type: "payment.refund", refundRecordId: recordB })
    expect(lookup.mock.calls.map(([request]) => request.idempotencyKey)).toEqual([keyA, keyB])
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it("R15-F1: occupied source and target orders are held when migration precheck rejects", async () => {
    const ctx = testContext()
    for (const [orderId, cartId, paymentRef] of [
      ["ord_r15_f1_a", "cart_r15_f1_a", "ch_r15_f1_source"],
      ["ord_r15_f1_b", "cart_r15_f1_b", "pi_r15_f1_target"],
    ] as const) {
      ctx.completion.restoreCompletedOrder({
        orderId,
        cartId,
        winningPaymentProvider: "stripe",
        winningPaymentRef: paymentRef,
        snapshot: { channelRef: "stripe" },
        platformStatus: "confirmed",
      } as never)
    }

    await expect(ctx.completion.bindPaymentAlias(
      "stripe",
      "ch_r15_f1_source",
      "pi_r15_f1_target",
      "cart_r15_f1_a"
    )).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })

    expect(ctx.completion.resolvePaymentGroup("stripe", "ch_r15_f1_source"))
      .toBe("ch_r15_f1_source")
    expect(ctx.completion.resolvePaymentGroup("stripe", "pi_r15_f1_target"))
      .toBe("pi_r15_f1_target")
    for (const cartId of ["cart_r15_f1_a", "cart_r15_f1_b"]) {
      expect(ctx.completion.getOrderByCartId(cartId)?.platformStatus).toBe("manual_hold")
    }
    expect(ctx.completion.getAnomalies().filter(
      (anomaly) => anomaly.reason === "PAYMENT_RELATIONSHIP_CONFLICT"
    )).toHaveLength(2)
  })

  it("R15-F2: a processed refund event still compensates a failed order notification publish", async () => {
    const ctx = testContext()
    vi.spyOn(ctx.queue, "enqueue").mockRejectedValueOnce(new Error("queue unavailable"))
    const params = {
      cart: cartState({ cartId: "cart_r15_f2_processed" }),
      paymentProvider: "stripe",
      paymentRef: "pi_r15_f2_processed",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    await expect(ctx.completion.completeCartOnce(params)).rejects.toThrow("queue unavailable")
    expect(ctx.outbox.listMessages()).toHaveLength(1)

    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => null,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const result = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "WH-R15-F2-PROCESSED",
      eventType: "charge.refunded",
      cartId: "cart_r15_f2_processed",
      resourceRef: "pi_r15_f2_processed",
      paymentRef: "pi_r15_f2_processed",
      paymentGroupRef: "pi_r15_f2_processed",
      providerRefForRefund: "pi_r15_f2_processed",
      status: "refunded",
    })

    expect(result.record.status).toBe("processed")
    expect(ctx.queue.scheduledJobs.some((job) =>
      job.queueName === "platform.outbox.deliver" &&
      job.payload.messageId === ctx.outbox.listMessages()[0]?.id
    )).toBe(true)
  })

  it("R15-F2: compensation failure preserves the original processing evidence", async () => {
    const ctx = testContext()
    const enqueue = vi.spyOn(ctx.queue, "enqueue")
      .mockRejectedValueOnce(new Error("initial outbox queue down"))
    const params = {
      cart: cartState({ cartId: "cart_r15_f2_error" }),
      paymentProvider: "stripe",
      paymentRef: "pi_r15_f2_error",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    await expect(ctx.completion.completeCartOnce(params)).rejects.toThrow("initial outbox queue down")
    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "WH-R15-F2-ERROR",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r15_f2_error",
      payload: { normalized: {
        provider: "stripe",
        eventId: "WH-R15-F2-ERROR",
        eventType: "payment_intent.succeeded",
        resourceRef: "pi_r15_f2_error",
        cartId: "cart_r15_f2_error",
        paymentRef: "pi_r15_f2_error",
        paymentGroupRef: "pi_r15_f2_error",
        amountMinor: 9800,
        currencyCode: "usd",
        status: "succeeded",
      } },
      now: NOW,
    })
    enqueue.mockRejectedValueOnce(new Error("compensation queue down"))
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => { throw new Error("ORIGINAL_LOADER_EVIDENCE") },
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })

    const record = await ctx.inbox.processInboxRecord(
      received.inboxId,
      (row) => processor.processRecord(row),
      NOW
    )
    const result = { record }
    expect(result.record.status).toBe("deferred")
    expect(result.record.lastError).toContain("ORIGINAL_LOADER_EVIDENCE")
    expect(result.record.lastError).toContain("compensation queue down")
  })

  it("R15-F3: failed outbox retry scheduling can be compensated with its backoff", async () => {
    const ctx = testContext()
    const enqueue = vi.spyOn(ctx.queue, "enqueue")
    const { message } = await ctx.outbox.enqueue({
      topic: "notification.order_placed",
      dedupeKey: "order_r15_f3",
      payload: { orderId: "order_r15_f3" },
      now: NOW,
    })
    enqueue.mockRejectedValueOnce(new Error("retry queue down"))
    await expect(ctx.outbox.deliverMessage(
      message.id,
      async () => { throw new Error("provider unavailable") },
      NOW
    )).rejects.toThrow("retry queue down")

    const pending = ctx.outbox.getMessage(message.id)
    expect(pending?.status).toBe("pending")
    expect(pending?.attempts).toBe(1)
    expect(await ctx.outbox.ensureScheduled(message.id, NOW + 16_000)).toBe(true)
    expect(ctx.queue.scheduledJobs.some((job) =>
      job.queueName === "platform.outbox.deliver" &&
      String(job.options.singletonKey).includes(`attempt:1`)
    )).toBe(true)
  })

  it("R15-F4: concurrent inbox delivery executes once and cannot roll back processed", async () => {
    const ctx = testContext()
    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r15_f4_inbox",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r15_f4_inbox",
      payload: {},
      now: NOW,
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const handler = vi.fn(async () => {
      calls += 1
      if (calls === 1) await gate
      return { outcome: "processed" as const }
    })
    const first = ctx.inbox.processInboxRecord(received.inboxId, handler, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = ctx.inbox.processInboxRecord(received.inboxId, handler, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    const [a, b] = await Promise.all([first, second])

    expect(a.status).toBe("processed")
    expect(b.status).toBe("processed")
    expect(b.processedAt).toBe(NOW)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it("R15-F4: concurrent outbox delivery executes once and duplicate webhook receive joins initial publish", async () => {
    const ctx = testContext()
    const { message } = await ctx.outbox.enqueue({
      topic: "notification.order_placed",
      dedupeKey: "order_r15_f4_outbox",
      payload: { orderId: "order_r15_f4_outbox" },
      now: NOW,
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const dispatcher = vi.fn(async () => {
      calls += 1
      if (calls === 1) await gate
    })
    const first = ctx.outbox.deliverMessage(message.id, dispatcher, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = ctx.outbox.deliverMessage(message.id, dispatcher, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    const [a, b] = await Promise.all([first, second])
    expect(a.status).toBe("sent")
    expect(b.status).toBe("sent")
    expect(dispatcher).toHaveBeenCalledTimes(1)

    const publishQueue = new InMemoryQueueScheduler()
    let releasePublish!: () => void
    const publishGate = new Promise<void>((resolve) => { releasePublish = resolve })
    const gatedQueue = {
      enqueue: vi.fn(async (...args: Parameters<InMemoryQueueScheduler["enqueue"]>) => {
        await publishGate
        return publishQueue.enqueue(...args)
      }),
    }
    const inbox = new WebhookInboxService(gatedQueue as never, ctx.locks)
    const input = {
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r15_f4_receive",
      eventType: "payment_intent.succeeded",
      payload: {},
      now: NOW,
    }
    const firstReceive = inbox.receiveWebhook(input)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const duplicateReceive = inbox.receiveWebhook(input)
    await new Promise((resolve) => setTimeout(resolve, 20))
    releasePublish()
    const [firstResult, duplicateResult] = await Promise.all([firstReceive, duplicateReceive])
    expect(firstResult.duplicate).toBe(false)
    expect(duplicateResult.duplicate).toBe(true)
    expect(gatedQueue.enqueue).toHaveBeenCalledTimes(1)
  })

  it("R16-F1: an expired inbox lease cannot overwrite the successor terminal state", async () => {
    const ctx = testContext()
    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r16_f1_inbox",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r16_f1_inbox",
      payload: {},
      now: NOW,
    })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let calls = 0
    const first = ctx.inbox.processInboxRecord(received.inboxId, async () => {
      calls += 1
      await firstGate
      return { outcome: "defer", reason: "STALE_FIRST_RESULT" }
    }, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expireLockForTest(ctx.locks, `job:webhook-inbox:${received.inboxId}`)
    expireLockForTest(ctx.locks, "payment:pi_r16_f1_inbox")

    const second = await ctx.inbox.processInboxRecord(received.inboxId, async () => {
      calls += 1
      return { outcome: "processed" }
    }, NOW + 1_000)
    expect(second.status).toBe("processed")
    releaseFirst()
    await expect(first).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS" })
    expect(calls).toBe(2)
    expect(ctx.inbox.getRecord(received.inboxId)).toMatchObject({
      status: "processed",
      attempts: 2,
      lastError: null,
    })
  })

  it("R16-F1: an expired outbox lease cannot turn a sent successor back to pending", async () => {
    const ctx = testContext()
    const { message } = await ctx.outbox.enqueue({
      topic: "notification.order_placed",
      dedupeKey: "order_r16_f1_outbox",
      payload: { orderId: "order_r16_f1_outbox" },
      now: NOW,
    })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let calls = 0
    const first = ctx.outbox.deliverMessage(message.id, async () => {
      calls += 1
      await firstGate
      throw new Error("STALE_FIRST_FAILURE")
    }, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const outboxLocks = (ctx.outbox as unknown as { locks: BusinessLockManager }).locks
    expireLockForTest(outboxLocks, `job:outbox-message:${message.id}`)

    const second = await ctx.outbox.deliverMessage(message.id, async () => {
      calls += 1
    }, NOW + 1_000)
    expect(second.status).toBe("sent")
    releaseFirst()
    await expect(first).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS" })
    expect(ctx.outbox.getMessage(message.id)).toMatchObject({
      status: "sent",
      attempts: 2,
      lastError: null,
    })
  })

  it("R16-F2: waiting inbox and outbox callers honor an active backoff", async () => {
    const ctx = testContext()
    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r16_f2_inbox",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r16_f2_inbox",
      payload: {},
      now: NOW,
    })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let calls = 0
    const first = ctx.inbox.processInboxRecord(received.inboxId, async () => {
      calls += 1
      await firstGate
      return { outcome: "defer", reason: "WAIT_FOR_CART" }
    }, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const waiting = ctx.inbox.processInboxRecord(received.inboxId, async () => {
      calls += 1
      return { outcome: "processed" }
    }, NOW + 1_000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    releaseFirst()
    const [firstRecord, waitingRecord] = await Promise.all([first, waiting])
    expect(firstRecord.status).toBe("deferred")
    expect(waitingRecord.status).toBe("deferred")
    expect(waitingRecord.attempts).toBe(1)
    expect(calls).toBe(1)

    const { message } = await ctx.outbox.enqueue({
      topic: "notification.order_placed",
      dedupeKey: "order_r16_f2_outbox",
      payload: { orderId: "order_r16_f2_outbox" },
      now: NOW,
    })
    let releaseOutbox!: () => void
    const outboxGate = new Promise<void>((resolve) => { releaseOutbox = resolve })
    let outboxCalls = 0
    const firstSend = ctx.outbox.deliverMessage(message.id, async () => {
      outboxCalls += 1
      await outboxGate
      throw new Error("PROVIDER_DOWN")
    }, NOW)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const waitingSend = ctx.outbox.deliverMessage(message.id, async () => {
      outboxCalls += 1
    }, NOW + 1_000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    releaseOutbox()
    const [failed, skipped] = await Promise.all([firstSend, waitingSend])
    expect(failed.status).toBe("pending")
    expect(skipped.status).toBe("pending")
    expect(skipped.attempts).toBe(1)
    expect(outboxCalls).toBe(1)
  })

  it("R16-F3: defer plus compensation failure and retry publish failure retain all causes", async () => {
    const ctx = testContext()
    const deferredProcessor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => null,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const deferredEvent = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r16_f3_defer",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r16_f3_defer",
      payload: { normalized: {
        provider: "stripe",
        eventId: "evt_r16_f3_defer",
        eventType: "payment_intent.succeeded",
        resourceRef: "pi_r16_f3_defer",
        cartId: "cart_r16_f3_defer",
        paymentRef: "pi_r16_f3_defer",
        paymentGroupRef: "pi_r16_f3_defer",
        amountMinor: 9800,
        currencyCode: "usd",
        status: "succeeded",
      } },
      now: NOW,
    })
    const compensation = vi.spyOn(ctx.completion, "ensureOrderNotificationsForEvent")
      .mockRejectedValueOnce(new Error("COMP_EVIDENCE"))
    const deferredRecord = await ctx.inbox.processInboxRecord(
      deferredEvent.inboxId,
      (record) => deferredProcessor.processRecord(record),
      NOW
    )
    expect(deferredRecord.status).toBe("deferred")
    expect(deferredRecord.lastError).toContain("cart cart_r16_f3_defer is not available yet")
    expect(deferredRecord.lastError).toContain("COMP_EVIDENCE")
    expect(compensation).toHaveBeenCalledTimes(1)

    const processorWithEvent = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => { throw new Error("ORIGINAL_PROCESSING_EVIDENCE") },
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
    })
    const eventReceived = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r16_f3_chain_event",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r16_f3_chain_event",
      payload: { normalized: {
        provider: "stripe",
        eventId: "evt_r16_f3_chain_event",
        eventType: "payment_intent.succeeded",
        resourceRef: "pi_r16_f3_chain_event",
        cartId: "cart_r16_f3_error",
        paymentRef: "pi_r16_f3_chain_event",
        paymentGroupRef: "pi_r16_f3_chain_event",
        amountMinor: 9800,
        currencyCode: "usd",
        status: "succeeded",
      } },
      now: NOW,
    })
    compensation.mockRejectedValueOnce(new Error("COMP_EVIDENCE"))
    vi.spyOn(ctx.queue, "enqueue").mockRejectedValueOnce(new Error("RETRY_QUEUE_EVIDENCE"))
    await expect(ctx.inbox.processInboxRecord(
      eventReceived.inboxId,
      (record) => processorWithEvent.processRecord(record),
      NOW
    )).rejects.toThrow("RETRY_QUEUE_EVIDENCE")
    const lastError = ctx.inbox.getRecord(eventReceived.inboxId)?.lastError ?? ""
    expect(lastError).toContain("ORIGINAL_PROCESSING_EVIDENCE")
    expect(lastError).toContain("COMP_EVIDENCE")
    expect(lastError).toContain("RETRY_QUEUE_EVIDENCE")
  })

  it("converts JPY minor units with zero decimals and records processor exceptions for retry", async () => {
    const ctx = testContext()
    const jpy = cartState({ currencyCode: "jpy", currentCartTotal: 15000, lockedPaymentSnapshotAmount: 15000 })
    const loadCart = vi.fn(async () => jpy)
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart,
      deductInventory: ctx.deductInventory,
      refundAdapters: refundRoutes(ctx),
    })
    const event = {
      provider: "stripe",
      eventId: "evt_jpy",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_jpy",
      paymentRef: "pi_jpy",
      cartId: "cart_001",
      amountMinor: 15000,
      currencyCode: "jpy",
      status: "succeeded",
    }
    await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: event.eventId,
      eventType: event.eventType,
      resourceRef: event.paymentRef,
      payload: { normalized: event },
    })
    const firstId = [...ctx.queue.scheduledJobs].find((job) => job.payload.eventId === "evt_jpy")
      ?.payload.inboxId as string
    const processed = await ctx.inbox.processInboxRecord(firstId, (row) => processor.processRecord(row))
    expect(processed.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId("cart_001")?.totalAmount).toBe(15000)

    const failing = await receiveAndProcess(ctx.inbox, {
      processRecord: async (): Promise<WebhookProcessDecision> => {
        throw new Error("temporary database unavailable")
      },
    } as unknown as PaymentWebhookProcessor)
    expect(failing.record.status).toBe("deferred")
    expect(failing.record.attempts).toBe(1)
    expect(failing.record.lastError).toContain("temporary database unavailable")
  })

  it("R17-F1: expired refund leases share the in-flight operation and cannot overwrite its successor", async () => {
    const ctx = testContext()
    const unavailableCart = cartState({
      items: [{ ...cartState().items[0]!, availableInventory: 0 }],
    })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let markFirstStarted!: () => void
    const firstStarted = new Promise<void>((resolve) => { markFirstStarted = resolve })
    let calls = 0
    const refund: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }> = {
      ...ctx.refundAdapter,
      execute: vi.fn(async (_request, op) => {
        calls += 1
        if (calls === 1) {
          markFirstStarted()
          await firstGate
          return { providerRef: `refund_first:${op.idempotencyKey}` }
        }
        return { providerRef: `refund_recovered:${op.idempotencyKey}` }
      }),
    }
    const complete = () => ctx.completion.completeCartOnce({
      cart: unavailableCart,
      paymentProvider: "stripe",
      paymentRef: "pi_r17_f1_refund",
      paidAmount: 98,
      paidCurrency: "usd",
      p06Policy: "auto_refund",
      refundAdapter: refund,
      deductInventory: ctx.deductInventory,
    })

    const first = complete()
    await firstStarted
    expireLockForTest(ctx.locks, "cart:cart_001")
    expireLockForTest(ctx.locks, "payment:000_canonical_state:stripe")
    expireLockForTest(ctx.locks, "payment:stripe::pi_r17_f1_refund")

    const second = complete()
    await new Promise((resolve) => setTimeout(resolve, 30))
    // The same stable refund key joins the existing provider call instead of
    // issuing a concurrent second mutation.
    expect(refund.execute).toHaveBeenCalledTimes(1)
    releaseFirst()
    const results = await Promise.allSettled([first, second])
    expect(results[0]?.status).toBe("rejected")
    if (results[0]?.status === "rejected") {
      expect(results[0].reason).toMatchObject({ code: "REQUEST_IN_PROGRESS" })
    }
    expect(results[1]).toMatchObject({
      status: "fulfilled",
      value: { type: "paid_pending_resolution", resolution: "auto_refunded" },
    })
    expect(ctx.external.listByStatus("succeeded")).toHaveLength(1)
    expect(ctx.external.listByStatus("unknown")).toHaveLength(0)

    const recovered = await complete()
    expect(recovered).toMatchObject({
      type: "paid_pending_resolution",
      resolution: "auto_refunded",
    })
    expect(refund.execute).toHaveBeenCalledTimes(1)
    const keys = vi.mocked(refund.execute).mock.calls.map((call) => call[1].idempotencyKey)
    expect(new Set(keys).size).toBe(1)
  })

  it("R17-F2: stale inbox publish completion cannot clear the successor retry-failure marker", async () => {
    const ctx = testContext()
    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r17_f2_inbox",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r17_f2_inbox",
      payload: {},
      now: NOW,
    })
    const realEnqueue = ctx.queue.enqueue.bind(ctx.queue)
    let releaseFirst!: () => void
    const firstPublishGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let markFirstStarted!: () => void
    const firstPublishStarted = new Promise<void>((resolve) => { markFirstStarted = resolve })
    let failSecondPublish = true
    vi.spyOn(ctx.queue, "enqueue").mockImplementation(async (name, payload, options) => {
      if (options.singletonKey.endsWith("attempt:1")) {
        markFirstStarted()
        await firstPublishGate
      }
      if (options.singletonKey.endsWith("attempt:2") && failSecondPublish) {
        throw new Error("SECOND_INBOX_PUBLISH_FAILED")
      }
      return realEnqueue(name, payload, options)
    })

    const first = ctx.inbox.processInboxRecord(received.inboxId, async () => ({
      outcome: "defer",
      reason: "FIRST_ATTEMPT_DEFER",
    }), NOW)
    await firstPublishStarted
    expireLockForTest(ctx.locks, `job:webhook-inbox:${received.inboxId}`)
    expireLockForTest(ctx.locks, "payment:pi_r17_f2_inbox")

    const second = ctx.inbox.processInboxRecord(received.inboxId, async () => ({
      outcome: "defer",
      reason: "SECOND_ATTEMPT_DEFER",
    }), NOW + 60_000)
    await expect(second).rejects.toThrow("SECOND_INBOX_PUBLISH_FAILED")
    releaseFirst()
    await expect(first).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS" })

    failSecondPublish = false
    await expect(ctx.inbox.ensureScheduled(received.inboxId)).resolves.toBe(true)
    expect(ctx.inbox.getRecord(received.inboxId)).toMatchObject({
      status: "deferred",
      attempts: 2,
    })
  })

  it("R17-F2: stale outbox publish completion cannot clear the successor retry-failure marker", async () => {
    const ctx = testContext()
    const { message } = await ctx.outbox.enqueue({
      topic: "notification.order_placed",
      dedupeKey: "order_r17_f2_outbox",
      payload: { orderId: "order_r17_f2_outbox" },
      now: NOW,
    })
    const realEnqueue = ctx.queue.enqueue.bind(ctx.queue)
    let releaseFirst!: () => void
    const firstPublishGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let markFirstStarted!: () => void
    const firstPublishStarted = new Promise<void>((resolve) => { markFirstStarted = resolve })
    let failSecondPublish = true
    vi.spyOn(ctx.queue, "enqueue").mockImplementation(async (name, payload, options) => {
      if (options.singletonKey.endsWith("attempt:1")) {
        markFirstStarted()
        await firstPublishGate
      }
      if (options.singletonKey.endsWith("attempt:2") && failSecondPublish) {
        throw new Error("SECOND_OUTBOX_PUBLISH_FAILED")
      }
      return realEnqueue(name, payload, options)
    })
    const outboxLocks = (ctx.outbox as unknown as { locks: BusinessLockManager }).locks

    const first = ctx.outbox.deliverMessage(message.id, async () => {
      throw new Error("FIRST_DELIVERY_FAILED")
    }, NOW)
    await firstPublishStarted
    expireLockForTest(outboxLocks, `job:outbox-message:${message.id}`)

    const second = ctx.outbox.deliverMessage(message.id, async () => {
      throw new Error("SECOND_DELIVERY_FAILED")
    }, NOW + 15_000)
    await expect(second).rejects.toThrow("SECOND_OUTBOX_PUBLISH_FAILED")
    releaseFirst()
    await expect(first).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS" })

    failSecondPublish = false
    await expect(ctx.outbox.ensureScheduled(message.id, NOW + 15_000)).resolves.toBe(true)
    expect(ctx.outbox.getMessage(message.id)).toMatchObject({
      status: "pending",
      attempts: 2,
    })
  })

  it("R17-F3: legacy two-method lock backends remain callable with local TTL fencing", async () => {
    const owners = new Map<string, { owner: string; expiresAt: number }>()
    const legacyBackend = {
      async tryAcquire(key: string, owner: string, ttlMs: number) {
        const current = owners.get(key)
        if (current && current.expiresAt > Date.now()) return false
        owners.set(key, { owner, expiresAt: Date.now() + ttlMs })
        return true
      },
      async release(key: string, owner: string) {
        if (owners.get(key)?.owner !== owner) return false
        owners.delete(key)
        return true
      },
    }
    const locks = new BusinessLockManager(legacyBackend)
    await locks.withLocks(["cart:r17_legacy"], async ({ assertCurrent }) => {
      await assertCurrent()
    }, { ttlMs: 10, waitMs: 10 })
    await expect(locks.withLocks(["cart:r17_legacy"], async ({ assertCurrent }) => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      await assertCurrent()
    }, { ttlMs: 10, waitMs: 10 })).rejects.toMatchObject({ code: "REQUEST_IN_PROGRESS" })
  })

  it("R18-F1: an external refund appearing during a shared flight forces manual review", async () => {
    const ctx = testContext()
    const cart = cartState({
      cartId: "cart_r18_f1",
      items: [{ ...cartState().items[0]!, availableInventory: 0 }],
    })
    let releaseFirst!: () => void
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const refund: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }> = {
      ...ctx.refundAdapter,
      execute: vi.fn(async (_request, op) => {
        markStarted()
        await gate
        return { providerRef: `refund_shared_r18:${op.idempotencyKey}` }
      }),
    }
    const complete = () => ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r18_f1",
      paidAmount: 98,
      paidCurrency: "usd",
      p06Policy: "auto_refund",
      refundAdapter: refund,
      deductInventory: ctx.deductInventory,
    })

    const first = complete()
    await started
    expireLockForTest(ctx.locks, `cart:${cart.cartId}`)
    expireLockForTest(ctx.locks, "payment:000_canonical_state:stripe")
    expireLockForTest(ctx.locks, "payment:stripe::pi_r18_f1")
    await ctx.completion.registerExternalRefund({
      cartId: cart.cartId,
      paymentProvider: "stripe",
      paymentRef: "pi_r18_f1",
      refundTarget: "ch_external_r18_f1",
    })
    const second = complete()
    await new Promise((resolve) => setTimeout(resolve, 20))
    releaseFirst()

    const results = await Promise.allSettled([first, second])
    expect(results[0]?.status).toBe("rejected")
    expect(results[1]).toMatchObject({
      status: "fulfilled",
      value: { type: "paid_pending_resolution", resolution: "manual_review_queued" },
    })
    expect(refund.execute).toHaveBeenCalledTimes(1)

    const retry = await complete()
    expect(retry).toMatchObject({
      type: "paid_pending_resolution",
      resolution: "manual_review_queued",
    })
    expect(refund.execute).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        reason: "PROVIDER_REFUND_RECEIVED",
        resolution: "manual_review_queued",
      })
    )
    expect(ctx.completion.getAnomalies()).not.toContainEqual(
      expect.objectContaining({ reason: "INSUFFICIENT_INVENTORY", resolution: "auto_refunded" })
    )
  })

  it("R18-F2: a freeze during inventory await prevents confirmed order creation", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r18_f2" })
    let releaseInventory!: () => void
    const gate = new Promise<void>((resolve) => { releaseInventory = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const deductInventory = vi.fn(async () => {
      markStarted()
      await gate
    })
    const pending = ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r18_f2",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory,
    })
    await started
    ctx.completion.freezeCartForRefundReview(cart.cartId, "R18_MANUAL_STOP")
    releaseInventory()
    const outcome = await pending
    expect(outcome).toMatchObject({
      type: "paid_pending_resolution",
      resolution: "manual_review_queued",
    })
    expect(ctx.completion.getOrderByCartId(cart.cartId)).toBeUndefined()

    const replay = await ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r18_f2",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory,
    })
    expect(replay).toMatchObject({
      type: "paid_pending_resolution",
      resolution: "manual_review_queued",
    })
    expect(ctx.completion.getOrderByCartId(cart.cartId)).toBeUndefined()
  })

  it("R18-F3: a duplicate waiting on failed first publish joins compensation", async () => {
    const ctx = testContext()
    const realEnqueue = ctx.queue.enqueue.bind(ctx.queue)
    let releaseFirst!: () => void
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    vi.spyOn(ctx.queue, "enqueue")
      .mockImplementationOnce(async () => {
        markStarted()
        await gate
        throw new Error("R18_FIRST_PUBLISH_FAILED")
      })
      .mockImplementation(async (...args) => realEnqueue(...args))
    const input = {
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r18_f3",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r18_f3",
      payload: {},
      now: NOW,
    }
    const first = ctx.inbox.receiveWebhook(input)
    await started
    const duplicate = ctx.inbox.receiveWebhook(input)
    await new Promise((resolve) => setTimeout(resolve, 20))
    releaseFirst()

    await expect(first).rejects.toThrow("R18_FIRST_PUBLISH_FAILED")
    const duplicateResult = await duplicate
    expect(duplicateResult).toMatchObject({ duplicate: true })
    expect(ctx.queue.enqueue).toHaveBeenCalledTimes(2)
    expect(ctx.inbox.getRecord(duplicateResult.inboxId)).toMatchObject({
      status: "received",
      attempts: 0,
    })
  })

  it("R18-F4: voiding an in-flight outbox message wins over dispatcher success", async () => {
    const ctx = testContext()
    const { message } = await ctx.outbox.enqueue({
      topic: "notification.order_placed",
      dedupeKey: "r18_f4_void",
      payload: { orderId: "ord_r18_f4" },
      now: NOW,
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const delivering = ctx.outbox.deliverMessage(message.id, async () => {
      markStarted()
      await gate
    }, NOW)
    await started
    await expect(ctx.outbox.voidMessage(message.id)).resolves.toBe(true)
    release()
    await expect(delivering).resolves.toMatchObject({ status: "voided" })
    expect(ctx.outbox.getMessage(message.id)).toMatchObject({
      status: "voided",
      sentAt: null,
    })
  })

  it("R18-H1: later restock scans repair a failed first notification publish", async () => {
    const ctx = testContext()
    const waitlist = new WaitlistService(ctx.outbox)
    const registered = waitlist.register({
      productId: "prod_r18_h1",
      variantId: "var_r18_h1",
      email: "buyer@example.com",
      locale: "en",
      now: NOW,
    })
    vi.spyOn(ctx.queue, "enqueue").mockRejectedValueOnce(
      new Error("R18_RESTOCK_PUBLISH_FAILED")
    )
    await expect(waitlist.notifyRestockedVariant("var_r18_h1", NOW)).rejects.toThrow(
      "R18_RESTOCK_PUBLISH_FAILED"
    )
    const message = ctx.outbox.findByDedupeKey(
      "notification.restock_alert",
      `restock:${registered.entry.id}`
    )
    expect(message).toMatchObject({ status: "pending", attempts: 0 })

    await expect(waitlist.notifyRestockedVariant("var_r18_h1", NOW + 1000)).resolves.toBe(0)
    expect(ctx.queue.enqueue).toHaveBeenCalledTimes(2)
    expect(ctx.outbox.getMessage(message!.id)).toMatchObject({ status: "pending" })
    await expect(waitlist.notifyRestockedVariant("var_r18_h1", NOW + 2000)).resolves.toBe(0)
    expect(ctx.queue.enqueue).toHaveBeenCalledTimes(2)
  })

  it("R19-F1: cart mutation during first inventory await cannot create a mixed order", async () => {
    const ctx = testContext()
    const cart = cartState({ cartId: "cart_r19_f1" })
    const originalCartId = cart.cartId
    let releaseInventory!: () => void
    const gate = new Promise<void>((resolve) => { releaseInventory = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const deductInventory = vi.fn(async () => {
      markStarted()
      await gate
    })
    const pending = ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r19_f1",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory,
    })
    await started
    cart.items = [{
      ...cart.items[0]!,
      variantId: "var_after_r19",
      sku: "SKU-AFTER",
      quantity: 3,
    }]
    cart.currentCartTotal = 294
    cart.lockedPaymentSnapshotAmount = 294
    cart.email = "mutated@example.com"
    cart.cartId = "cart_r19_f1_substituted"
    cart.items[0]!.isPublished = false
    cart.shippingAddress = { ...cart.shippingAddress, city: "Mutated City" }
    releaseInventory()

    await expect(pending).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })
    expect(ctx.completion.getOrderByCartId(originalCartId)).toBeUndefined()
    expect(ctx.completion.getOrderByCartId(cart.cartId)).toBeUndefined()
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({ reason: "CART_CHANGED_AFTER_INVENTORY_DEDUCTION" })
    )
  })

  it("R19-F2: a distinct later refund target is reviewed after auto-refund", async () => {
    const ctx = testContext()
    const cart = cartState({
      cartId: "cart_r19_f2",
      items: [{ ...cartState().items[0]!, availableInventory: 0 }],
    })
    const complete = () => ctx.completion.completeCartOnce({
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r19_f2",
      paidAmount: 98,
      paidCurrency: "usd",
      p06Policy: "auto_refund",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    const auto = await complete()
    expect(auto).toMatchObject({ resolution: "auto_refunded" })

    await ctx.completion.registerExternalRefund({
      cartId: cart.cartId,
      paymentProvider: "stripe",
      paymentRef: "pi_r19_f2",
      refundTarget: "ch_second_refund_r19",
      refundAmount: 10,
      refundCurrency: "usd",
    })
    const review = await complete()
    expect(review).toMatchObject({
      type: "paid_pending_resolution",
      resolution: "manual_review_queued",
      reason: "PROVIDER_REFUND_RECEIVED",
    })
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        reason: "PROVIDER_REFUND_RECEIVED",
        resolution: "manual_review_queued",
      })
    )

    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cart,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      p06Policy: "auto_refund",
    })
    const replayed = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_r19_f2_success_replay",
      paymentRef: "pi_r19_f2",
      cartId: cart.cartId,
    })
    expect(replayed.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId(cart.cartId)).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.refundAdapter.execute).toHaveBeenCalledTimes(1)
  })

  it("R19-F3: freeze during a P-06 refund makes the real inbox outcome deferred review", async () => {
    const ctx = testContext()
    const cart = cartState({
      cartId: "cart_r19_f3",
      items: [{ ...cartState().items[0]!, availableInventory: 0 }],
    })
    let releaseRefund!: () => void
    const gate = new Promise<void>((resolve) => { releaseRefund = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const refundAdapter: ExternalOperationAdapter<RefundPaymentRequest, { providerRef: string }> = {
      ...ctx.refundAdapter,
      execute: async (_request, op) => {
        markStarted()
        await gate
        return { providerRef: `refund_r19_f3:${op.idempotencyKey}` }
      },
    }
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cart,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: refundAdapter },
      p06Policy: "auto_refund",
    })
    const received = await ctx.inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_r19_f3",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_r19_f3",
      cartId: cart.cartId,
      paymentRef: "pi_r19_f3",
      amountMinor: 9800,
      currencyCode: "usd",
      status: "succeeded",
      payload: {
        normalized: {
          provider: "stripe",
          eventId: "evt_r19_f3",
          eventType: "payment_intent.succeeded",
          resourceRef: "pi_r19_f3",
          paymentRef: "pi_r19_f3",
          cartId: cart.cartId,
          amountMinor: 9800,
          currencyCode: "usd",
          status: "succeeded",
        },
      },
      now: NOW,
    })
    const processing = ctx.inbox.processInboxRecord(
      received.inboxId,
      (row) => processor.processRecord(row),
      NOW
    )
    await started
    ctx.completion.freezeCartForRefundReview(cart.cartId, "R19_REFUND_FREEZE")
    releaseRefund()
    const record = await processing
    expect(record.status).toBe("deferred")
    expect(record.lastError).toContain("refund relationship")
    expect(record.lastError).toContain("unresolved")
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        reason: "UNVERIFIED_REFUND_RELATIONSHIP",
        resolution: "manual_review_queued",
      })
    )
  })

  it("R20-F1: a cart-change payment-group block survives substitution and restoration", async () => {
    const ctx = testContext()
    const original = cartState({ cartId: "cart_r20_f1" })
    const originalEmail = original.email
    const originalAddress = { ...original.shippingAddress }
    let releaseInventory!: () => void
    const gate = new Promise<void>((resolve) => { releaseInventory = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const deductInventory = vi.fn(async () => {
      markStarted()
      await gate
    })
    const params = {
      cart: original,
      paymentProvider: "stripe",
      paymentRef: "pi_r20_f1",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory,
    }
    const pending = ctx.completion.completeCartOnce(params)
    await started
    original.cartId = "cart_r20_f1_mutated"
    original.email = "substituted@example.com"
    original.shippingAddress = { countryCode: "DE", city: "Berlin" }
    releaseInventory()
    await expect(pending).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })

    const substituted = cartState({
      cartId: "cart_r20_f1_substituted",
      email: "substituted@example.com",
      shippingAddress: { countryCode: "DE", city: "Berlin" },
    })
    await expect(ctx.completion.completeCartOnce({
      ...params,
      cart: substituted,
    })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })

    original.cartId = "cart_r20_f1"
    original.email = originalEmail
    original.shippingAddress = originalAddress
    await expect(ctx.completion.completeCartOnce({
      ...params,
      cart: original,
    })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })

    expect(deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getOrderByCartId("cart_r20_f1")).toBeUndefined()
    expect(ctx.completion.getOrderByCartId("cart_r20_f1_substituted")).toBeUndefined()

    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => original,
      deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      p06Policy: "auto_refund",
    })
    const replayed = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_r20_f1_inbox_retry",
      paymentRef: "pi_r20_f1",
      cartId: "cart_r20_f1",
    })
    expect(replayed.record.status).toBe("deferred")
    expect(replayed.record.lastError).toContain("manual reconciliation")
    expect(deductInventory).toHaveBeenCalledTimes(1)
    expect(ctx.completion.getAnomalies().filter(
      (item) => item.reason === "CART_CHANGED_AFTER_INVENTORY_DEDUCTION"
    ).length).toBeGreaterThan(0)
  })

  it("R20-F2: a cartless second refund cannot be swallowed by auto_refunded", async () => {
    const ctx = testContext()
    const cart = cartState({
      cartId: "cart_r20_f2",
      items: [{ ...cartState().items[0]!, availableInventory: 0 }],
    })
    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => cart,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      p06Policy: "auto_refund",
    })
    const completed = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_r20_f2_success_initial",
      paymentRef: "pi_r20_f2",
      cartId: cart.cartId,
    })
    expect(completed.record.status).toBe("processed")
    expect(ctx.refundAdapter.execute).toHaveBeenCalledTimes(1)

    const refunded = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_r20_f2_cartless_refund",
      eventType: "payment_intent.refunded",
      resourceRef: "pi_r20_f2",
      paymentRef: "pi_r20_f2",
      paymentGroupRef: "pi_r20_f2",
      providerRefForRefund: "ch_second_refund_r20",
      cartId: null,
      amountMinor: 1000,
      status: "refunded",
    })
    expect(refunded.record.status).toBe("processed")
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        cartId: cart.cartId,
        paymentRef: "pi_r20_f2",
        reason: "PROVIDER_REFUND_RECEIVED",
        resolution: "manual_review_queued",
      })
    )

    const replayed = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_r20_f2_success_after_cartless",
      paymentRef: "pi_r20_f2",
      cartId: cart.cartId,
    })
    expect(replayed.record.status).toBe("processed")
    expect(ctx.completion.getOrderByCartId(cart.cartId)).toBeUndefined()
    expect(ctx.deductInventory).not.toHaveBeenCalled()
    expect(ctx.refundAdapter.execute).toHaveBeenCalledTimes(1)
  })

  it("R20-low: alias migration merges observed refund targets into the canonical disposition", async () => {
    const ctx = testContext()
    const cart = cartState({
      cartId: "cart_r20_alias",
      items: [{ ...cartState().items[0]!, availableInventory: 0 }],
    })
    const params = {
      cart,
      paymentProvider: "stripe",
      paymentRef: "pi_r20_alias",
      paidAmount: 98,
      paidCurrency: "usd",
      p06Policy: "auto_refund" as const,
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    }
    expect(await ctx.completion.completeCartOnce(params)).toMatchObject({
      resolution: "auto_refunded",
    })
    await ctx.completion.registerExternalRefund({
      cartId: cart.cartId,
      paymentProvider: "stripe",
      paymentRef: "ch_r20_alias",
      refundTarget: "re_a_r20",
    })
    await ctx.completion.bindPaymentAlias(
      "stripe",
      "ch_r20_alias",
      "pi_r20_alias",
      null
    )
    await ctx.completion.registerExternalRefund({
      cartId: cart.cartId,
      paymentProvider: "stripe",
      paymentRef: "pi_r20_alias",
      refundTarget: "re_b_r20",
    })

    const state = ctx.completion as unknown as {
      paymentDispositions: Map<string, { observedRefundTargets?: string[] }>
      reviewedRefundTargets: Map<string, Set<string>>
    }
    expect(state.paymentDispositions.get("stripe::pi_r20_alias")?.observedRefundTargets)
      .toEqual(expect.arrayContaining(["re_a_r20", "re_b_r20"]))
    expect(state.reviewedRefundTargets.get("stripe::pi_r20_alias"))
      .toEqual(new Set(["re_a_r20", "re_b_r20"]))
  })

  it("R21-F1: alias merge holds an existing canonical order for a reconciliation block", async () => {
    const ctx = testContext()
    const existingCart = cartState({ cartId: "cart_r21_existing" })
    const existing = await ctx.completion.completeCartOnce({
      cart: existingCart,
      paymentProvider: "stripe",
      paymentRef: "pi_r21_existing",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: ctx.deductInventory,
    })
    expect(existing.type).toBe("order")
    if (existing.type !== "order") throw new Error("expected existing order")
    expect(existing.order.platformStatus).toBe("confirmed")

    const lateCart = cartState({ cartId: "cart_r21_late" })
    let releaseInventory!: () => void
    const gate = new Promise<void>((resolve) => { releaseInventory = resolve })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const lateDeduct = vi.fn(async () => {
      markStarted()
      await gate
    })
    const lateCompletion = ctx.completion.completeCartOnce({
      cart: lateCart,
      paymentProvider: "stripe",
      paymentRef: "ch_r21_late",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: ctx.refundAdapter,
      deductInventory: lateDeduct,
    })
    await started
    lateCart.email = "late-mutated@example.com"
    releaseInventory()
    await expect(lateCompletion).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })

    await ctx.completion.bindPaymentAlias(
      "stripe",
      "ch_r21_late",
      "pi_r21_existing",
      null
    )
    expect(existing.order.platformStatus).toBe("manual_hold")
    expect(ctx.completion.getAnomalies()).toContainEqual(
      expect.objectContaining({
        cartId: existingCart.cartId,
        paymentRef: "pi_r21_existing",
        reason: "CART_CHANGED_AFTER_INVENTORY_DEDUCTION",
        resolution: "manual_review_queued",
      })
    )

    const processor = new PaymentWebhookProcessor(ctx.completion, {
      loadCart: async () => existingCart,
      deductInventory: ctx.deductInventory,
      refundAdapters: { stripe: ctx.refundAdapter },
      p06Policy: "auto_refund",
    })
    const replayed = await receiveAndProcess(ctx.inbox, processor, {
      eventId: "evt_r21_existing_replay",
      paymentRef: "pi_r21_existing",
      cartId: existingCart.cartId,
    })
    expect(replayed.record.status).toBe("deferred")
    expect(replayed.record.lastError).toContain("manual reconciliation")
    expect(existing.order.platformStatus).toBe("manual_hold")
    expect(lateDeduct).toHaveBeenCalledTimes(1)
    expect(ctx.deductInventory).toHaveBeenCalledTimes(1)

    // Reverse merge direction: the block already belongs to the target while
    // the confirmed order migrates from the source alias.
    const reverse = testContext()
    const sourceCart = cartState({ cartId: "cart_r21_reverse_source" })
    const sourceResult = await reverse.completion.completeCartOnce({
      cart: sourceCart,
      paymentProvider: "stripe",
      paymentRef: "ch_r21_reverse_source",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: reverse.refundAdapter,
      deductInventory: reverse.deductInventory,
    })
    if (sourceResult.type !== "order") throw new Error("expected source order")
    const targetCart = cartState({ cartId: "cart_r21_reverse_target" })
    let releaseReverse!: () => void
    const reverseGate = new Promise<void>((resolve) => { releaseReverse = resolve })
    let markReverseStarted!: () => void
    const reverseStarted = new Promise<void>((resolve) => { markReverseStarted = resolve })
    const reverseDeduct = vi.fn(async () => {
      markReverseStarted()
      await reverseGate
    })
    const blocked = reverse.completion.completeCartOnce({
      cart: targetCart,
      paymentProvider: "stripe",
      paymentRef: "pi_r21_reverse_target",
      paidAmount: 98,
      paidCurrency: "usd",
      refundAdapter: reverse.refundAdapter,
      deductInventory: reverseDeduct,
    })
    await reverseStarted
    targetCart.email = "reverse-mutated@example.com"
    releaseReverse()
    await expect(blocked).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })
    expect(sourceResult.order.platformStatus).toBe("confirmed")

    await reverse.completion.bindPaymentAlias(
      "stripe",
      "ch_r21_reverse_source",
      "pi_r21_reverse_target",
      null
    )
    expect(sourceResult.order.platformStatus).toBe("manual_hold")
  })
})
