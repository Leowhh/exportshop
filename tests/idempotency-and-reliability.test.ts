import { describe, expect, it } from "vitest"
import {
  BusinessLockManager,
  CartCompletionOrchestrator,
  ExternalOperationLedger,
  ImmutableOrderSnapshotStore,
  InMemoryLockBackend,
  OutboxService,
  PgBossQueueScheduler,
  PlatformError,
  RequestIdempotencyCoordinator,
  WEBHOOK_DEAD_THRESHOLD_MS,
  WebhookInboxService,
  applyMonotonicTransition,
  deriveExternalIdempotencyKey,
  sortLockKeys,
} from "@exportshop/commerce-core"

describe("@exportshop/commerce-core 40-scenario reliability primitives", () => {
  it("handles 20 concurrent identical requests with single execution, detects payload conflict, and allows 5xx retry", async () => {
    const coordinator = new RequestIdempotencyCoordinator()
    let sideEffects = 0

    // 20 concurrent requests with identical Idempotency-Key
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        coordinator.execute(
          {
            method: "POST",
            pathname: "/api/commerce/cart/items",
            scope: "store:cart.line_item.add",
            subject: "cart_1",
            idempotencyKey: "uuid-action-1",
            body: { variantId: "var_1", quantity: 2 },
          },
          async () => {
            sideEffects += 1
            await new Promise((r) => setTimeout(r, 15))
            return { statusCode: 200, body: { ok: true, count: sideEffects } }
          }
        )
      )
    )

    expect(sideEffects).toBe(1)
    const fulfilled = results.filter((r) => r.status === "fulfilled")
    const inProgress = results.filter(
      (r) =>
        r.status === "rejected" &&
        r.reason instanceof PlatformError &&
        r.reason.code === "REQUEST_IN_PROGRESS"
    )
    expect(fulfilled.length + inProgress.length).toBe(20)

    // Subsequent replay returns cached response with Idempotent-Replayed: true
    const replay = await coordinator.execute(
      {
        method: "POST",
        pathname: "/api/commerce/cart/items",
        scope: "store:cart.line_item.add",
        subject: "cart_1",
        idempotencyKey: "uuid-action-1",
        body: { quantity: 2, variantId: "var_1" }, // key order difference should NOT conflict!
      },
      async () => ({ statusCode: 200, body: { ok: false } })
    )
    expect(replay.replayed).toBe(true)
    expect(replay.headers["Idempotent-Replayed"]).toBe("true")
    expect(sideEffects).toBe(1)

    // Same key with mutated payload -> 422 IDEMPOTENCY_CONFLICT
    await expect(
      coordinator.execute(
        {
          method: "POST",
          pathname: "/api/commerce/cart/items",
          scope: "store:cart.line_item.add",
          subject: "cart_1",
          idempotencyKey: "uuid-action-1",
          body: { variantId: "var_1", quantity: 5 },
        },
        async () => ({ statusCode: 200, body: {} })
      )
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", statusCode: 422 })

    // 5xx transient failure is NOT cached and allows safe retry with the same key
    let attempts5xx = 0
    await expect(
      coordinator.execute(
        {
          method: "POST",
          pathname: "/api/commerce/checkout/complete",
          scope: "store:checkout.complete",
          subject: "cart_1",
          idempotencyKey: "uuid-5xx-retry",
          body: {},
        },
        async () => {
          attempts5xx += 1
          throw new Error("Transient DB connection drop")
        }
      )
    ).rejects.toThrow("Transient DB connection drop")

    const retryAfter5xx = await coordinator.execute(
      {
        method: "POST",
        pathname: "/api/commerce/checkout/complete",
        scope: "store:checkout.complete",
        subject: "cart_1",
        idempotencyKey: "uuid-5xx-retry",
        body: {},
      },
      async () => {
        attempts5xx += 1
        return { statusCode: 200, body: { orderId: "ord_recovered" } }
      }
    )
    expect(attempts5xx).toBe(2)
    expect(retryAfter5xx.body).toEqual({ orderId: "ord_recovered" })
  })

  it("enforces deadlock-free lock ordering and protects against expired lock owner mismatch", async () => {
    expect(
      sortLockKeys([
        "variant:v2",
        "payment:p1",
        "variant:v1",
        "cart:c1",
        "order:o1",
      ])
    ).toEqual(["cart:c1", "order:o1", "payment:p1", "variant:v1", "variant:v2"])

    const backend = new InMemoryLockBackend()
    expect(await backend.tryAcquire("cart:c1", "owner-A", 5000)).toBe(true)
    // Wrong owner cannot release owner-A's lock
    expect(await backend.release("cart:c1", "owner-B")).toBe(false)
    expect(await backend.release("cart:c1", "owner-A")).toBe(true)
  })

  it("recovers from 'provider succeeded but response lost' fault injection without double-charging (O-01..O-03)", async () => {
    const ledger = new ExternalOperationLedger()
    const providerSideCharges = new Map<string, string>()
    let executeCalls = 0
    let lookupCalls = 0

    const flakyCaptureAdapter = {
      provider: "stripe",
      capabilities: { idempotencyKey: true, lookup: true },
      async execute(_req: { amount: number }, ctx: { idempotencyKey: string }) {
        executeCalls += 1
        if (!providerSideCharges.has(ctx.idempotencyKey)) {
          providerSideCharges.set(ctx.idempotencyKey, "ch_stripe_999")
        }
        if (executeCalls === 1) {
          throw new Error("ETIMEDOUT: socket hang up after provider committed charge")
        }
        return { providerRef: providerSideCharges.get(ctx.idempotencyKey)! }
      },
      async lookup(ctx: { idempotencyKey: string }) {
        lookupCalls += 1
        const found = providerSideCharges.get(ctx.idempotencyKey)
        return found ? { providerRef: found } : null
      },
    }

    const idemKey = deriveExternalIdempotencyKey({
      type: "payment.capture",
      paymentRecordId: "pay_001",
    })

    // First call times out after provider already succeeded -> marked `unknown`
    const first = await ledger.runExternal(
      {
        opType: "payment.capture",
        entityType: "payment",
        entityId: "pay_001",
        idempotencyKey: idemKey,
        request: { amount: 280 },
      },
      flakyCaptureAdapter
    )
    expect(first.status).toBe("unknown")
    expect(executeCalls).toBe(1)

    // Retry queries `lookup` FIRST, discovers `ch_stripe_999`, and NEVER calls `execute` a second time!
    const retry = await ledger.runExternal(
      {
        opType: "payment.capture",
        entityType: "payment",
        entityId: "pay_001",
        idempotencyKey: idemKey,
        request: { amount: 280 },
      },
      flakyCaptureAdapter
    )
    expect(retry.status).toBe("succeeded")
    expect(retry.providerRef).toBe("ch_stripe_999")
    expect(lookupCalls).toBe(1)
    expect(executeCalls).toBe(1)
  })

  it("deduplicates webhooks (P-01), defers early/out-of-order events up to 48h dead-letter (P-09), and schedules via pg-boss adapter", async () => {
    const pgBossSent: Array<{ name: string; data: object; options?: unknown }> = []
    const pgBossScheduler = new PgBossQueueScheduler({
      async send(name, data, options) {
        pgBossSent.push({ name, data, options })
        return `pgboss_${pgBossSent.length}`
      },
    })

    const deadAlerts: string[] = []
    const inbox = new WebhookInboxService(
      pgBossScheduler,
      new BusinessLockManager(),
      (rec) => deadAlerts.push(rec.id)
    )

    // Invalid signature rejected with 401 without inserting
    await expect(
      inbox.receiveWebhook({
        provider: "stripe",
        rawBody: "{}",
        signatureValid: false,
        eventId: "evt_bad",
        eventType: "payment_intent.succeeded",
        payload: {},
      })
    ).rejects.toMatchObject({ code: "AUTH_REQUIRED", statusCode: 401 })

    const t0 = 1_700_000_000_000
    const first = await inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_100",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_100",
      payload: { id: "evt_100" },
      now: t0,
    })
    expect(first.duplicate).toBe(false)
    expect(pgBossSent).toHaveLength(1)

    // Replay of identical event returns 200 duplicate=true without re-enqueuing
    const replay = await inbox.receiveWebhook({
      provider: "stripe",
      rawBody: "{}",
      signatureValid: true,
      eventId: "evt_100",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_100",
      payload: { id: "evt_100" },
      now: t0 + 1000,
    })
    expect(replay.statusCode).toBe(200)
    expect(replay.duplicate).toBe(true)
    expect(pgBossSent).toHaveLength(1)

    // P-09: Callback arrives before local record -> deferred with 60s first backoff
    const deferred = await inbox.processInboxRecord(
      first.inboxId,
      async () => ({ outcome: "defer", reason: "Local payment record not yet committed" }),
      t0 + 2000
    )
    expect(deferred.status).toBe("deferred")
    expect(deferred.nextRetryAt).toBe(t0 + 2000 + 60_000)

    // After 48 hours still unresolved -> transitions to `dead` and fires alert
    const dead = await inbox.processInboxRecord(
      first.inboxId,
      async () => ({ outcome: "defer", reason: "Still missing after 48h" }),
      t0 + WEBHOOK_DEAD_THRESHOLD_MS + 1
    )
    expect(dead.status).toBe("dead")
    expect(deadAlerts).toEqual([first.inboxId])
  })

  it("handles 3-way concurrent cart completion (P-03/P-04), auto-refunds duplicate second payment (P-05), and enforces immutable snapshots + optimistic locks (N-08, A-02)", async () => {
    const locks = new BusinessLockManager()
    const snapshots = new ImmutableOrderSnapshotStore()
    const outbox = new OutboxService()
    const ledger = new ExternalOperationLedger()
    const orchestrator = new CartCompletionOrchestrator(locks, snapshots, outbox, ledger)

    let inventory = 5
    const refundsIssued: string[] = []
    const refundAdapter = {
      provider: "stripe",
      capabilities: { idempotencyKey: true, lookup: true },
      async execute(req: { paymentRef: string }) {
        refundsIssued.push(req.paymentRef)
        return { providerRef: `re_for_${req.paymentRef}` }
      },
    }

    const baseCart = {
      cartId: "cart_race_1",
      email: "buyer@example.com",
      locale: "en",
      currencyCode: "usd",
      currentCartTotal: 295,
      lockedPaymentSnapshotAmount: 295,
      items: [
        {
          variantId: "var_lamp",
          sku: "AT-LAMP",
          title: "Travertine Lamp",
          quantity: 1,
          unitPrice: 280,
          salesMode: "online_purchase" as const,
          isPublished: true,
          availableInventory: 5,
        },
      ],
      shippingAddress: { countryCode: "us" },
      billingAddress: { countryCode: "us" },
    }

    // 3-way race: webhook + return page + lookup job completing same cart & paymentRef simultaneously
    const [r1, r2, r3] = await Promise.all([
      orchestrator.completeCartOnce({
        cart: baseCart,
        paymentProvider: "stripe",
        paymentRef: "pi_primary",
        paidAmount: 295,
        paidCurrency: "usd",
        refundAdapter,
        deductInventory: async () => {
          inventory -= 1
        },
      }),
      orchestrator.completeCartOnce({
        cart: baseCart,
        paymentProvider: "stripe",
        paymentRef: "pi_primary",
        paidAmount: 295,
        paidCurrency: "usd",
        refundAdapter,
        deductInventory: async () => {
          inventory -= 1
        },
      }),
      orchestrator.completeCartOnce({
        cart: baseCart,
        paymentProvider: "stripe",
        paymentRef: "pi_primary",
        paidAmount: 295,
        paidCurrency: "usd",
        refundAdapter,
        deductInventory: async () => {
          inventory -= 1
        },
      }),
    ])

    expect(inventory).toBe(4) // Deducted only ONCE!
    expect(r1.type === "order" && r2.type === "order" && r3.type === "order").toBe(true)
    if (r1.type === "order" && r2.type === "order") {
      expect(r1.order.orderId).toBe(r2.order.orderId)
      // N-08: Attempting to overwrite order snapshot is rejected
      expect(() => snapshots.writeOnce(r1.order.snapshot)).toThrow(/permanently read-only/)
    }

    // P-05: A second distinct payment (e.g., PayPal tab) arrives for the already-completed cart -> auto-refunded!
    const dupPay = await orchestrator.completeCartOnce({
      cart: baseCart,
      paymentProvider: "paypal",
      paymentRef: "pp_second_charge",
      paidAmount: 295,
      paidCurrency: "usd",
      refundAdapter,
      deductInventory: async () => {
        inventory -= 1
      },
    })
    expect(dupPay.type).toBe("order")
    if (dupPay.type === "order") {
      expect(dupPay.duplicatePaymentAutoRefunded).toBe(true)
    }
    expect(refundsIssued).toEqual(["pp_second_charge"])
    expect(inventory).toBe(4)

    // A-02: Optimistic lock version conflict check
    const adminEntities = new Map([
      ["ord_1", { id: "ord_1", status: "confirmed", version: 2 }],
    ])
    expect(() =>
      applyMonotonicTransition(adminEntities, "order_platform_status", "ord_1", {
        to: "fulfilled",
        expectVersion: 1, // stale version!
      })
    ).toThrow(/modified by another user/)
  })
})
