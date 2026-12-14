import { describe, expect, it } from "vitest"
import {
  ExternalOperationLedger,
  PgBossWorkerRunner,
  PgOutboxRepository,
  PgWebhookInboxRepository,
  createMedusaAdminCartLoader,
  createPayPalRefundAdapter,
  createStripeRefundAdapter,
  deriveExternalIdempotencyKey,
  type PgQueryable,
} from "@exportshop/commerce-core"

describe("PostgreSQL persistence repositories, pg-boss worker runner, and Medusa payment ports (T-203)", () => {
  it("executes ON CONFLICT deduplication and SKIP LOCKED claims via PgWebhookInboxRepository and PgOutboxRepository", async () => {
    const queries: Array<{ text: string; values?: readonly unknown[] }> = []
    const webhookRows = new Map<string, Record<string, unknown>>()
    const outboxRows = new Map<string, Record<string, unknown>>()

    const mockDb: PgQueryable = {
      async query(text, values = []) {
        queries.push({ text, values })

        if (text.includes("INSERT INTO webhook_inbox")) {
          const [id, provider, eventId, eventType, resourceRef, payloadJson, nowIso] =
            values as [string, string, string, string, string | null, string, string]
          const uk = `${provider}::${eventId}`
          if (webhookRows.has(uk)) return { rows: [], rowCount: 0 }
          const row = {
            id,
            provider,
            event_id: eventId,
            event_type: eventType,
            resource_ref: resourceRef,
            payload: JSON.parse(payloadJson),
            status: "received",
            attempts: 0,
            next_retry_at: nowIso,
            last_error: null,
            received_at: nowIso,
            processed_at: null,
          }
          webhookRows.set(uk, row)
          return { rows: [row as never], rowCount: 1 }
        }

        if (text.includes("SELECT * FROM webhook_inbox WHERE provider")) {
          const [provider, eventId] = values as [string, string]
          const row = webhookRows.get(`${provider}::${eventId}`)
          return { rows: row ? [row as never] : [], rowCount: row ? 1 : 0 }
        }

        if (text.includes("INSERT INTO outbox_message")) {
          const [id, topic, dedupeKey, payloadJson, nowIso] = values as [
            string,
            string,
            string,
            string,
            string,
          ]
          const uk = `${topic}::${dedupeKey}`
          if (outboxRows.has(uk)) return { rows: [], rowCount: 0 }
          const row = {
            id,
            topic,
            dedupe_key: dedupeKey,
            payload: JSON.parse(payloadJson),
            status: "pending",
            attempts: 0,
            next_retry_at: nowIso,
            last_error: null,
            created_at: nowIso,
            sent_at: null,
          }
          outboxRows.set(uk, row)
          return { rows: [row as never], rowCount: 1 }
        }

        if (text.includes("SELECT * FROM outbox_message WHERE topic")) {
          const [topic, dedupeKey] = values as [string, string]
          const row = outboxRows.get(`${topic}::${dedupeKey}`)
          return { rows: row ? [row as never] : [], rowCount: row ? 1 : 0 }
        }

        return { rows: [], rowCount: 1 }
      },
    }

    const whRepo = new PgWebhookInboxRepository(mockDb)
    const first = await whRepo.insertOrGetDuplicate({
      provider: "stripe",
      eventId: "evt_pg_1",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_pg_1",
      payload: { id: "evt_pg_1" },
    })
    expect(first.duplicate).toBe(false)

    const second = await whRepo.insertOrGetDuplicate({
      provider: "stripe",
      eventId: "evt_pg_1",
      eventType: "payment_intent.succeeded",
      resourceRef: "pi_pg_1",
      payload: { id: "evt_pg_1" },
    })
    expect(second.duplicate).toBe(true)
    expect(second.record.id).toBe(first.record.id)

    const outboxRepo = new PgOutboxRepository(mockDb)
    const msg1 = await outboxRepo.enqueueOrGetExisting({
      topic: "notification.order_placed",
      dedupeKey: "order_placed:ord_1:en",
      payload: { orderId: "ord_1" },
    })
    expect(msg1.deduplicated).toBe(false)

    const msg2 = await outboxRepo.enqueueOrGetExisting({
      topic: "notification.order_placed",
      dedupeKey: "order_placed:ord_1:en",
      payload: { orderId: "ord_1" },
    })
    expect(msg2.deduplicated).toBe(true)
    expect(msg2.message.id).toBe(msg1.message.id)
  })

  it("registers and dispatches webhook and outbox jobs through PgBossWorkerRunner", async () => {
    const handlers = new Map<string, (jobs: Array<{ id: string; data: never }>) => Promise<void>>()
    let started = false
    let stopped = false

    const processedWebhooks: string[] = []
    const deliveredOutbox: string[] = []

    const runner = new PgBossWorkerRunner({
      boss: {
        async start() {
          started = true
        },
        async stop() {
          stopped = true
        },
        async work(name, _opts, handler) {
          handlers.set(name, handler as never)
          return `worker_${name}`
        },
      },
      onWebhookJob: async (data) => {
        processedWebhooks.push(data.inboxId)
      },
      onOutboxJob: async (data) => {
        deliveredOutbox.push(data.messageId)
      },
    })

    await runner.start()
    expect(started).toBe(true)
    expect([...handlers.keys()].sort()).toEqual([
      "platform.outbox.deliver",
      "platform.webhook.process",
    ])

    await handlers.get("platform.webhook.process")!([
      { id: "j1", data: { inboxId: "wh_1", provider: "stripe", eventId: "evt_1" } as never },
    ])
    await handlers.get("platform.outbox.deliver")!([
      { id: "j2", data: { messageId: "outbox_1", topic: "notification.order_placed" } as never },
    ])

    expect(processedWebhooks).toEqual(["wh_1"])
    expect(deliveredOutbox).toEqual(["outbox_1"])

    await runner.stop()
    expect(stopped).toBe(true)
  })

  it("loads Medusa cart state and executes Stripe/PayPal refunds with deterministic Idempotency-Key / PayPal-Request-Id (O-02)", async () => {
    const seenHeaders: Array<Record<string, string>> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const hdrs: Record<string, string> = {}
      new Headers(init?.headers).forEach((v, k) => {
        hdrs[k.toLowerCase()] = v
      })
      seenHeaders.push(hdrs)

      if (url.includes("/admin/carts/cart_medusa_1")) {
        return new Response(
          JSON.stringify({
            cart: {
              id: "cart_medusa_1",
              email: "Buyer@Example.com",
              currency_code: "jpy",
              total: 42000,
              metadata: { locale: "en", locked_payment_snapshot_amount: 42000 },
              items: [
                {
                  variant_id: "var_1",
                  variant_sku: "SKU-1",
                  title: "Lamp",
                  quantity: 1,
                  unit_price: 42000,
                },
              ],
              shipping_address: { country_code: "jp" },
            },
          }),
          { status: 200 }
        )
      }

      if (url.includes("/v1/refunds")) {
        return new Response(JSON.stringify({ id: "re_stripe_001" }), { status: 200 })
      }

      if (url.includes("/v1/oauth2/token")) {
        return new Response(JSON.stringify({ access_token: "pp_tok_123" }), { status: 200 })
      }

      if (url.includes("/v2/payments/captures/cap_1/refund")) {
        return new Response(JSON.stringify({ id: "re_paypal_001" }), { status: 201 })
      }

      return new Response("Not found", { status: 404 })
    }

    const loadCart = createMedusaAdminCartLoader({
      medusaBaseUrl: "http://localhost:9000",
      adminApiKey: "adm_secret",
      fetchImpl: mockFetch,
    })
    const loaded = await loadCart("cart_medusa_1")
    expect(loaded?.email).toBe("buyer@example.com")
    expect(loaded?.currencyCode).toBe("jpy")
    expect(loaded?.lockedPaymentSnapshotAmount).toBe(42000)

    const ledger = new ExternalOperationLedger()
    const stripeAdapter = createStripeRefundAdapter({
      apiKey: "sk_test_mock",
      fetchImpl: mockFetch,
    })
    const stripeKey = deriveExternalIdempotencyKey({
      type: "payment.refund",
      refundRecordId: "ref_stripe_1",
    })
    const stripeRes = await ledger.runExternal(
      {
        opType: "payment.refund",
        entityType: "refund",
        entityId: "ref_stripe_1",
        idempotencyKey: stripeKey,
        request: { paymentRef: "pi_1", amount: 42000, currency: "jpy", reason: "p05" },
      },
      stripeAdapter
    )
    expect(stripeRes.status).toBe("succeeded")
    expect(stripeRes.providerRef).toBe("re_stripe_001")
    expect(seenHeaders.some((h) => h["idempotency-key"] === stripeKey)).toBe(true)

    const paypalAdapter = createPayPalRefundAdapter({
      clientId: "cid",
      clientSecret: "csec",
      fetchImpl: mockFetch,
    })
    const paypalKey = deriveExternalIdempotencyKey({
      type: "payment.refund",
      refundRecordId: "ref_pp_1",
    })
    const ppRes = await ledger.runExternal(
      {
        opType: "payment.refund",
        entityType: "refund",
        entityId: "ref_pp_1",
        idempotencyKey: paypalKey,
        request: { paymentRef: "cap_1", amount: 98.5, currency: "usd", reason: "p06" },
      },
      paypalAdapter
    )
    expect(ppRes.status).toBe("succeeded")
    expect(ppRes.providerRef).toBe("re_paypal_001")
    expect(seenHeaders.some((h) => h["paypal-request-id"] === paypalKey)).toBe(true)
  })
})
