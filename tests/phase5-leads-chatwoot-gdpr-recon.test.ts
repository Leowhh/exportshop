import { describe, expect, it } from "vitest"
import {
  BusinessLockManager,
  CookieConsentLedger,
  ExternalOperationLedger,
  GdprComplianceService,
  InMemoryLockBackend,
  InquiryLeadAdminService,
  OutboxService,
  PlatformError,
  ReconciliationJobRunner,
  RestockWaitlistAdminService,
  runRetentionCleanup,
  type ExternalOperationRecord,
  type OutboxMessageRecord,
  type WebhookInboxRecord,
} from "../packages/commerce-core/src/index.js"
import { buildInquiryChannelDispatch } from "../packages/adapters/inquiry-channels/src/index.js"
import {
  buildChatwootSidebarOrdersPayload,
  computeChatwootIdentifierHash,
  createChatwootContactSyncAdapter,
  syncChatwootContactIdempotent,
} from "../packages/adapters/support-chatwoot/src/index.js"

describe("Phase 5 · T-501 Inquiry leads (I-06), Waitlist restock (I-07, N-07) & channels", () => {
  it("I-06 / A-02: deduplicates 24h inquiry leads, enforces optimistic follow-up, and builds channel links", () => {
    const svc = new InquiryLeadAdminService()
    const now = new Date("2026-12-14T10:00:00Z")

    const first = svc.createOrMergeLead({
      contact: "buyer@example.com",
      channel: "whatsapp",
      productId: "prod_1",
      productTitle: "Bespoke Limestone Table",
      variantId: "var_1",
      pageUrl: "https://brand.example/products/table",
      locale: "zh-CN",
      now,
    })
    expect(first.mergedExisting).toBe(false)

    // Same contact + variant within 24h merges instead of duplicating
    const dup = svc.createOrMergeLead({
      contact: "BUYER@example.com",
      channel: "whatsapp",
      productId: "prod_1",
      productTitle: "Bespoke Limestone Table",
      variantId: "var_1",
      pageUrl: "https://brand.example/products/table",
      locale: "zh-CN",
      now: new Date(now.getTime() + 60_000),
    })
    expect(dup.mergedExisting).toBe(true)
    expect(dup.lead.id).toBe(first.lead.id)

    // A-02 stale version fails with 409
    expect(() =>
      svc.updateLeadStatus({
        leadId: first.lead.id,
        to: "following_up",
        expectVersion: 99,
      })
    ).toThrowError(PlatformError)

    const updated = svc.updateLeadStatus({
      leadId: first.lead.id,
      to: "following_up",
      expectVersion: 1,
      operatorNote: "Contacted via WhatsApp",
    })
    expect(updated.status).toBe("following_up")
    expect(updated.version).toBe(2)

    // Inquiry channel links
    const wa = buildInquiryChannelDispatch(
      { whatsappPhone: "+1 (415) 555-0199" },
      {
        channel: "whatsapp",
        productTitle: "Bespoke Table",
        pageUrl: "https://brand.example/p/table",
        locale: "zh-CN",
      }
    )
    expect(wa.redirectUrl).toContain("https://wa.me/14155550199?text=")

    const wc = buildInquiryChannelDispatch(
      { wechatId: "atelier_vip", wechatQrUrl: "https://brand.example/qr.png" },
      {
        channel: "wechat",
        productTitle: "Bespoke Table",
        pageUrl: "https://brand.example/p/table",
        locale: "zh-CN",
      }
    )
    expect(wc.wechatCard?.wechatId).toBe("atelier_vip")
  })

  it("I-07 / N-07: deduplicates waitlist by (variantId, email) and fires single-fire Outbox notification on 0 -> available", async () => {
    const locks = new BusinessLockManager(new InMemoryLockBackend())
    const outbox = new OutboxService()
    const svc = new RestockWaitlistAdminService(locks, outbox)

    const s1 = svc.subscribe({
      variantId: "var_lamp",
      productTitle: "Cast Lamp",
      email: "fan@example.com",
      locale: "zh-CN",
    })
    const s2 = svc.subscribe({
      variantId: "var_lamp",
      productTitle: "Cast Lamp",
      email: "FAN@example.com",
      locale: "zh-CN",
    })
    expect(s1.alreadySubscribed).toBe(false)
    expect(s2.alreadySubscribed).toBe(true)

    // Restock 5 -> 10 does NOT trigger (was not out of stock)
    const noop = await svc.onInventoryRestocked({
      variantId: "var_lamp",
      previousAvailable: 5,
      newAvailable: 10,
    })
    expect(noop.triggered).toBe(false)

    // Restock 0 -> 10 triggers single-fire notification
    const fired = await svc.onInventoryRestocked({
      variantId: "var_lamp",
      previousAvailable: 0,
      newAvailable: 10,
    })
    expect(fired.triggered).toBe(true)
    expect(fired.notifiedCount).toBe(1)

    // Second 0 -> 10 restock does NOT re-notify already notified entry (N-07)
    const second = await svc.onInventoryRestocked({
      variantId: "var_lamp",
      previousAvailable: 0,
      newAvailable: 20,
    })
    expect(second.notifiedCount).toBe(0)
  })
})

describe("Phase 5 · T-502 Chatwoot identity HMAC, O-07 contact sync & read-only order sidebar", () => {
  it("O-07: syncs contacts idempotently with contact:{customerId} and projects read-only sidebar orders", async () => {
    const hash = computeChatwootIdentifierHash("cust_1", "chatwoot-hmac-secret")
    expect(hash).toHaveLength(64)

    const ledger = new ExternalOperationLedger()
    let calls = 0
    let seenKey = ""
    const adapter = createChatwootContactSyncAdapter({
      baseUrl: "https://chatwoot.example.test",
      accountId: "1",
      apiAccessToken: "tok",
      inboxId: 5,
      fetchImpl: async (_url, init) => {
        calls += 1
        seenKey = (init?.headers as Record<string, string>)["idempotency-key"] ?? ""
        return new Response(
          JSON.stringify({ payload: { contact: { id: 8801 } } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      },
    })

    const r1 = await syncChatwootContactIdempotent({
      ledger,
      adapter,
      request: {
        customerId: "cust_1",
        email: "buyer@example.com",
        name: "Lin",
        locale: "zh-CN",
      },
    })
    const r2 = await syncChatwootContactIdempotent({
      ledger,
      adapter,
      request: {
        customerId: "cust_1",
        email: "buyer@example.com",
        name: "Lin",
        locale: "zh-CN",
      },
    })
    expect(seenKey).toBe("contact:cust_1")
    expect(calls).toBe(1)
    expect(r1.providerRef).toBe("8801")
    expect(r2.reused).toBe(true)

    const sidebar = buildChatwootSidebarOrdersPayload("BUYER@example.com", [
      {
        orderId: "ord_1",
        displayId: "#1001",
        status: "confirmed",
        currency: "usd",
        total: 280,
        createdAt: "2026-12-14T10:00:00Z",
        shipments: [
          {
            packageId: "pkg_1",
            status: "in_transit",
            carrier: "dhl",
            trackingNumber: "JD123456",
          },
        ],
      },
    ])
    expect(sidebar.readOnly).toBe(true)
    expect(sidebar.customerEmail).toBe("buyer@example.com")
    expect(sidebar.orders[0]?.trackingSummary[0]?.trackingNumber).toBe("JD123456")
  })
})

describe("Phase 5 · T-503 Cookie Consent Ledger & GDPR single-flight N-10 export/deletion", () => {
  it("defaults EU/GB/CA marketing opt-in to false and executes N-10 export & anonymization", async () => {
    const ledger = new CookieConsentLedger()
    expect(ledger.defaultPreferencesForCountry("DE").marketing).toBe(false)
    expect(ledger.defaultPreferencesForCountry("DE").analytics).toBe(false)

    ledger.recordConsent({
      subjectId: "cust_gdpr_1",
      countryCode: "DE",
      analytics: true,
      marketing: false,
    })

    let anonymizedTo = ""
    const locks = new BusinessLockManager(new InMemoryLockBackend())
    const gdpr = new GdprComplianceService(locks, ledger, {
      async loadCustomerProfile(customerId) {
        return {
          customerId,
          email: "eu-buyer@example.com",
          name: "Clara",
          addresses: [{ country: "DE", city: "Berlin" }],
          orders: [
            {
              orderId: "ord_eu_1",
              total: 272,
              currency: "EUR",
              createdAt: "2026-12-14T10:00:00Z",
            },
          ],
          inquiries: [],
          waitlist: [],
        }
      },
      async anonymizeCustomer(_id, email) {
        anonymizedTo = email
      },
    })

    const exp = await gdpr.runDataExport("cust_gdpr_1")
    expect(exp.request.status).toBe("completed")
    expect(exp.request.exportBundle?.consentHistory).toHaveLength(1)
    expect(exp.request.exportBundle?.orders).toHaveLength(1)

    const del = await gdpr.runAccountDeletion("cust_gdpr_1")
    expect(del.request.status).toBe("completed")
    expect(anonymizedTo).toMatch(/^deleted\+[a-f0-9]{16}@anonymized\.local$/)
  })
})

describe("Phase 5 · T-504 5 Reconciliation jobs (N-04, R-09 alert-only) & retention cleanup", () => {
  it("R-09: detects discrepancies across all 5 jobs without ever mutating financial ledgers", async () => {
    const locks = new BusinessLockManager(new InMemoryLockBackend())
    const alerts: string[] = []
    const runner = new ReconciliationJobRunner(locks, (t) => alerts.push(t.category))
    const now = new Date("2026-12-14T12:00:00Z")

    const payRes = await runner.reconcilePayments({
      localPayments: [
        {
          paymentRecordId: "pay_1",
          orderId: "ord_1",
          provider: "stripe",
          providerPaymentId: "pi_1",
          currency: "USD",
          capturedAmount: 100,
        },
      ],
      providerSettlements: [
        {
          provider: "stripe",
          providerPaymentId: "pi_1",
          currency: "USD",
          capturedAmount: 120, // mismatch!
        },
        {
          provider: "stripe",
          providerPaymentId: "pi_orphan",
          currency: "USD",
          capturedAmount: 50,
        },
      ],
      now,
    })
    expect(payRes.discrepancies).toHaveLength(2)
    expect(payRes.discrepancies.every((d) => d.autoMutatedLedger === false)).toBe(true)

    const refRes = await runner.reconcileRefunds({
      localRefunds: [
        {
          refundRecordId: "ref_1",
          provider: "stripe",
          providerRefundId: "re_missing",
          currency: "USD",
          amount: 40,
        },
      ],
      providerRefunds: [],
      now,
    })
    expect(refRes.discrepancies[0]?.category).toBe("MISSING_PROVIDER_REFUND")

    const shipRes = await runner.reconcileShipments({
      packages: [
        {
          packageId: "pkg_old",
          orderId: "ord_1",
          status: "pending",
          createdAtMs: now.getTime() - 72 * 3_600_000,
        },
      ],
      now,
    })
    expect(shipRes.discrepancies[0]?.category).toBe("SHIPMENT_STUCK_WITHOUT_TRACKING")

    const outboxRes = await runner.reconcileOutbox({
      messages: [
        {
          id: "ob_dead",
          topic: "notification.order_placed",
          dedupeKey: "k1",
          payload: {},
          status: "dead",
          attempts: 8,
          nextRetryAt: 0,
          lastError: "SMTP 500",
          createdAt: now.getTime() - 10_000,
          sentAt: null,
        },
      ],
      now,
    })
    expect(outboxRes.discrepancies[0]?.category).toBe("OUTBOX_DEAD_OR_STUCK")

    const stuckRes = await runner.reconcileStuckRecords({
      webhooks: [
        {
          id: "wh_dead",
          provider: "stripe",
          eventId: "evt_dead",
          eventType: "payment_intent.succeeded",
          resourceRef: "pi_x",
          payload: {},
          status: "dead",
          attempts: 10,
          nextRetryAt: null,
          lastError: "timeout",
          receivedAt: now.getTime() - 50 * 3_600_000,
          processedAt: null,
        },
      ],
      externalOps: [
        {
          id: "op_unk",
          provider: "stripe",
          opType: "payment.refund",
          entityType: "refund",
          entityId: "ref_x",
          idempotencyKey: "refund:ref_x",
          request: {},
          status: "unknown",
          providerRef: null,
          attempts: 1,
          lastError: "ETIMEDOUT",
          createdAt: now.getTime() - 3_600_000,
          updatedAt: now.getTime() - 3_600_000,
        },
      ],
      now,
    })
    expect(stuckRes.discrepancies).toHaveLength(2)
    expect(alerts.length).toBe(7)
  })

  it("retention cleanup purges expired records while preserving dead letters and financial external_operations", async () => {
    const locks = new BusinessLockManager(new InMemoryLockBackend())
    const now = new Date("2026-12-14T12:00:00Z")
    const oldMs = now.getTime() - 100 * 24 * 3_600_000

    const idem = new Map<string, { expiresAt: number }>([
      ["k_old", { expiresAt: now.getTime() - 1000 }],
      ["k_fresh", { expiresAt: now.getTime() + 60_000 }],
    ])
    const webhooks = new Map<string, WebhookInboxRecord>([
      [
        "wh_old_ok",
        {
          id: "wh_old_ok",
          provider: "stripe",
          eventId: "e1",
          eventType: "t",
          resourceRef: null,
          payload: {},
          status: "processed",
          attempts: 1,
          nextRetryAt: null,
          lastError: null,
          receivedAt: oldMs,
          processedAt: oldMs,
        },
      ],
      [
        "wh_old_dead",
        {
          id: "wh_old_dead",
          provider: "stripe",
          eventId: "e2",
          eventType: "t",
          resourceRef: null,
          payload: {},
          status: "dead",
          attempts: 5,
          nextRetryAt: null,
          lastError: "err",
          receivedAt: oldMs,
          processedAt: null,
        },
      ],
    ])
    const outbox = new Map<string, OutboxMessageRecord>([
      [
        "ob_old_sent",
        {
          id: "ob_old_sent",
          topic: "t",
          dedupeKey: "d1",
          payload: {},
          status: "sent",
          attempts: 1,
          nextRetryAt: oldMs,
          lastError: null,
          createdAt: oldMs,
          sentAt: oldMs,
        },
      ],
    ])
    const extOps = new Map<string, ExternalOperationRecord>([
      [
        "op_pay_old",
        {
          id: "op_pay_old",
          provider: "stripe",
          opType: "payment.refund",
          entityType: "refund",
          entityId: "r1",
          idempotencyKey: "refund:r1",
          request: {},
          status: "succeeded",
          providerRef: "re_1",
          attempts: 1,
          lastError: null,
          createdAt: oldMs,
          updatedAt: oldMs,
        },
      ],
    ])

    const summary = await runRetentionCleanup({
      locks,
      idempotencyRecords: idem,
      webhooks,
      outboxMessages: outbox,
      externalOps: extOps,
      now,
    })

    expect(summary.purgedIdempotencyCount).toBe(1)
    expect(summary.purgedWebhookCount).toBe(1)
    expect(summary.purgedOutboxCount).toBe(1)
    expect(summary.preservedDeadLettersCount).toBe(1)
    expect(summary.preservedFinancialExternalOpsCount).toBe(1)
    expect(webhooks.has("wh_old_dead")).toBe(true)
    expect(extOps.has("op_pay_old")).toBe(true)
  })
})
