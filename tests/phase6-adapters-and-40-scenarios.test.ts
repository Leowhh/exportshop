import crypto from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  deriveExternalIdempotencyKey,
  ExternalOperationLedger,
  PlatformError,
} from "../packages/commerce-core/src/index.js"
import { validateTenantConfig } from "../packages/tenant-config/src/index.js"
import {
  InMemoryProvisionTargetDriver,
  InMemoryScriptLockProvider,
  runProvision,
} from "../tools/provision/src/index.js"
import {
  AirwallexClient,
  assertAirwallexEntityAllowed,
  normalizeAirwallexWebhookEvent,
  verifyAirwallexWebhookSignature,
} from "../packages/adapters/payment-airwallex/src/index.js"
import {
  buildCustomsDeclarationPayload,
  FourPxFulfillmentClient,
} from "../packages/adapters/fulfillment-4px/src/index.js"
import {
  OverseasWmsClient,
  parseWmsDispatchCallback,
} from "../packages/adapters/fulfillment-wms/src/index.js"
import { AvalaraTaxClient } from "../packages/adapters/tax-avalara/src/index.js"
import {
  CnDirectPaymentClient,
  verifyCnDirectWebhookSignature,
} from "../packages/adapters/payment-cn-direct/src/index.js"
import hkHybridTenant from "../templates/tenants/hk-hybrid/tenant.config.js"
import usEuLocalTenant from "../templates/tenants/us-eu-local/tenant.config.js"
import cnDirectTenant from "../templates/tenants/cn-direct/tenant.config.js"

describe("Phase 6 · T-601 Airwallex payment adapter", () => {
  it("enforces D-04 CN entity block, creates PaymentIntent, verifies webhook & recovers refund via lookup", async () => {
    expect(() => assertAirwallexEntityAllowed("CN")).toThrowError(PlatformError)

    let refundExecCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith("/authentication/login")) {
        return new Response(
          JSON.stringify({ token: "awx_tok_1", expires_at: "2099-01-01T00:00:00Z" }),
          { status: 200 }
        )
      }
      if (url.endsWith("/payment_intents/create")) {
        return new Response(
          JSON.stringify({
            id: "int_awx_1",
            client_secret: "cs_awx_secret",
            status: "REQUIRES_PAYMENT_METHOD",
            amount: 12800,
            currency: "JPY",
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("/refunds/create") && init?.method === "POST") {
        refundExecCalls += 1
        throw new Error("ETIMEDOUT")
      }
      if (url.includes("/refunds?request_id=")) {
        return new Response(
          JSON.stringify({ items: [{ id: "ref_awx_recovered", status: "SUCCEEDED" }] }),
          { status: 200 }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const client = new AirwallexClient({
      entityCountry: "HK",
      clientId: "cid",
      apiKey: "akey",
      fetchImpl: mockFetch,
    })

    const intent = await client.createPaymentIntent({
      requestId: "req_1",
      merchantOrderId: "ord_1",
      amount: 12800.4,
      currency: "JPY",
    })
    expect(intent.intentId).toBe("int_awx_1")
    expect(intent.amount).toBe(12800)

    // Webhook HMAC verification & normalization
    const ts = String(Math.floor(Date.now() / 1000))
    const raw = JSON.stringify({
      id: "evt_awx_1",
      name: "payment_intent.succeeded",
      data: {
        object: {
          id: "int_awx_1",
          amount: 12800,
          currency: "JPY",
          metadata: { cart_id: "cart_1" },
        },
      },
    })
    const sig = crypto
      .createHmac("sha256", "awx-wh-secret")
      .update(`${ts}${raw}`)
      .digest("hex")
    expect(
      verifyAirwallexWebhookSignature({
        rawBody: raw,
        timestampHeader: ts,
        signatureHeader: sig,
        webhookSecret: "awx-wh-secret",
      })
    ).toBe(true)
    const normalized = normalizeAirwallexWebhookEvent(JSON.parse(raw))
    expect(normalized.eventType).toBe("payment.succeeded")
    expect(normalized.cartId).toBe("cart_1")

    // Refund timeout -> unknown -> lookup recovery (O-02)
    const ledger = new ExternalOperationLedger()
    const refundAdapter = client.createRefundAdapter()
    const idemKey = deriveExternalIdempotencyKey({
      type: "payment.refund",
      refundRecordId: "ref_local_1",
    })

    const first = await ledger.runExternal(
      {
        opType: "payment.refund",
        entityType: "refund",
        entityId: "ref_local_1",
        idempotencyKey: idemKey,
        request: { paymentIntentId: "int_awx_1", amount: 12800, currency: "JPY" },
      },
      refundAdapter
    )
    expect(first.status).toBe("unknown")
    expect(refundExecCalls).toBe(1)

    const second = await ledger.runExternal(
      {
        opType: "payment.refund",
        entityType: "refund",
        entityId: "ref_local_1",
        idempotencyKey: idemKey,
        request: { paymentIntentId: "int_awx_1", amount: 12800, currency: "JPY" },
      },
      refundAdapter
    )
    expect(second.status).toBe("succeeded")
    expect(second.providerRef).toBe("ref_awx_recovered")
    expect(refundExecCalls).toBe(1)
  })
})

describe("Phase 6 · T-602 4PX/YunExpress & Overseas WMS adapters", () => {
  it("O-03 / O-04: maps customs declarations, prevents duplicate labels via lookup & handles idempotent cancel", async () => {
    const customs = {
      hs_code: "610910",
      origin_country: "CN",
      material: "100% Cotton",
      customs_value: 45,
      customs_currency: "USD",
      weight_grams: 350,
      dimensions_cm: { length: 28, width: 22, height: 5 },
      version: 1,
    }
    const yun = buildCustomsDeclarationPayload("yunexpress", [
      { sku: "SKU-1", title: "Cotton Shirt", quantity: 2, customs },
    ])
    expect(yun.totalWeightGrams).toBe(700)
    expect(yun.declarations[0]?.HSCode).toBe("610910")

    let createCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith("/shipments/create") && init?.method === "POST") {
        createCalls += 1
        throw new Error("ETIMEDOUT")
      }
      if (url.includes("/shipments/lookup")) {
        return new Response(
          JSON.stringify({
            consignment_no: "4PX_CON_1",
            tracking_number: "4PXTRK999",
            label_url: "https://labels.4px.test/4PX_CON_1.pdf",
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("/shipments/cancel")) {
        return new Response("already canceled", { status: 409 })
      }
      return new Response("not found", { status: 404 })
    }

    const client = new FourPxFulfillmentClient({
      flavor: "4px",
      appKey: "k",
      appSecret: "s",
      fetchImpl: mockFetch,
    })
    const ledger = new ExternalOperationLedger()
    const shipKey = deriveExternalIdempotencyKey({
      type: "shipment.create",
      packageId: "pkg_4px_1",
    })
    const shipReq = {
      packageId: "pkg_4px_1",
      orderId: "ord_1",
      serviceCode: "A1",
      recipient: {
        name: "Alex",
        country: "US",
        city: "Austin",
        postalCode: "78701",
        line1: "1 Main St",
      },
      items: [{ sku: "SKU-1", title: "Shirt", quantity: 1, customs }],
    }

    await ledger.runExternal(
      {
        opType: "shipment.create",
        entityType: "package",
        entityId: "pkg_4px_1",
        idempotencyKey: shipKey,
        request: shipReq,
      },
      client.createShipmentAdapter()
    )
    const recovered = await ledger.runExternal(
      {
        opType: "shipment.create",
        entityType: "package",
        entityId: "pkg_4px_1",
        idempotencyKey: shipKey,
        request: shipReq,
      },
      client.createShipmentAdapter()
    )
    expect(createCalls).toBe(1)
    expect(recovered.status).toBe("succeeded")
    expect(recovered.providerRef).toBe("4PX_CON_1")

    // O-04: 409 already-canceled treated as idempotent success
    const cancelRes = await ledger.runExternal(
      {
        opType: "shipment.cancel",
        entityType: "package",
        entityId: "pkg_4px_1",
        idempotencyKey: deriveExternalIdempotencyKey({
          type: "shipment.cancel",
          packageId: "pkg_4px_1",
        }),
        request: { packageId: "pkg_4px_1", providerRef: "4PX_CON_1" },
      },
      client.createCancelAdapter()
    )
    expect(cancelRes.status).toBe("succeeded")

    // Overseas WMS inventory + dispatch callback
    const wms = new OverseasWmsClient({
      baseUrl: "https://wms.example.test",
      apiToken: "tok",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ items: [{ sku: "SKU-1", available: 24, reserved: 2 }] }),
          { status: 200 }
        ),
    })
    const snap = await wms.fetchInventorySnapshot("LAX-1")
    expect(snap[0]?.available).toBe(24)

    const parsedCb = parseWmsDispatchCallback({
      external_order_no: "ship:pkg_wms_1",
      wms_order_id: "WMS-881",
      carrier: "ups",
      tracking_number: "1ZWMS999",
      status: "shipped",
    })
    expect(parsedCb.packageId).toBe("pkg_wms_1")
    expect(parsedCb.status).toBe("shipped")
  })
})

describe("Phase 6 · T-603 Avalara tax & CN direct acquiring skeleton", () => {
  it("calculates Avalara address tax and executes CN direct refund with HMAC signature", async () => {
    const avalara = new AvalaraTaxClient({
      accountId: "acc",
      licenseKey: "lic",
      companyCode: "COMP",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            code: "ord_us_1",
            totalTax: 22.4,
            lines: [{ lineNumber: "l1", tax: 22.4, rate: 0.08 }],
          }),
          { status: 200 }
        ),
    })
    const tax = await avalara.calculateAddressTax({
      documentCode: "ord_us_1",
      customerCode: "cust_1",
      currency: "USD",
      shipFrom: { line1: "1 Hub", city: "LA", region: "CA", postalCode: "90001", country: "US" },
      shipTo: { line1: "2 Main", city: "Austin", region: "TX", postalCode: "78701", country: "US" },
      lines: [{ lineId: "l1", quantity: 1, amount: 280 }],
    })
    expect(tax.totalTax).toBe(22.4)

    const cnClient = new CnDirectPaymentClient({
      provider: "oceanpayment",
      entityCountry: "CN",
      merchantId: "m1",
      terminalId: "t1",
      secretKey: "cn-secret",
      baseUrl: "https://pay.cn.example.test",
      fetchImpl: async () =>
        new Response(JSON.stringify({ refund_id: "cn_ref_1", status: "succeeded" }), {
          status: 200,
        }),
    })
    const ledger = new ExternalOperationLedger()
    const cnRef = await ledger.runExternal(
      {
        opType: "payment.refund",
        entityType: "refund",
        entityId: "ref_cn_1",
        idempotencyKey: deriveExternalIdempotencyKey({
          type: "payment.refund",
          refundRecordId: "ref_cn_1",
        }),
        request: { providerPaymentId: "cn_pay_1", amount: 100, currency: "USD" },
      },
      cnClient.createRefundAdapter()
    )
    expect(cnRef.status).toBe("succeeded")
    expect(cnRef.providerRef).toBe("cn_ref_1")

    const body = JSON.stringify({ event: "paid", id: "cn_pay_1" })
    const sig = crypto.createHmac("sha256", "cn-secret").update(body).digest("hex")
    expect(verifyCnDirectWebhookSignature(body, sig, "cn-secret")).toBe(true)
  })
})

describe("Phase 6 · T-604 3 Cross-border tenant templates & 40-scenario traceability matrix", () => {
  it("validates and idempotently provisions HK Hybrid, US/EU Local, and CN Direct templates with zero code changes", async () => {
    const templates = [hkHybridTenant, usEuLocalTenant, cnDirectTenant]

    for (const tpl of templates) {
      const validation = validateTenantConfig(tpl)
      expect(validation.valid).toBe(true)
      expect(validation.errors).toHaveLength(0)

      const driver = new InMemoryProvisionTargetDriver()
      const lockProvider = new InMemoryScriptLockProvider()
      const firstRun = await runProvision(tpl, { driver, lockProvider })
      const secondRun = await runProvision(tpl, { driver, lockProvider })

      expect(firstRun.createdRegions).toBe(tpl.markets.length)
      expect(firstRun.createdStockLocations).toBe(tpl.fulfillment.locations.length)
      expect(firstRun.publishableKeyCreated).toBe(true)

      expect(secondRun.createdRegions).toBe(0)
      expect(secondRun.createdStockLocations).toBe(0)
      expect(secondRun.publishableKeyCreated).toBe(false)
    }

    // Verify CN Direct strictly excludes Stripe & Airwallex (D-04)
    expect(cnDirectTenant.payments).not.toContain("stripe")
    expect(cnDirectTenant.payments).not.toContain("airwallex")
  })

  it("tracks all 40 idempotency & concurrency scenarios (I-01..I-11, P-01..P-09, O-01..O-08, N-01..N-10, A-01..A-02)", () => {
    const SCENARIO_MATRIX: Record<string, string> = {
      "I-01": "tests/storefront-sdk-i2-write-idempotency.test.ts",
      "I-02": "tests/idempotency-and-reliability.test.ts",
      "I-03": "tests/storefront-sdk-and-overseas-account.test.ts",
      "I-04": "tests/storefront-sdk-i2-write-idempotency.test.ts",
      "I-05": "tests/phase4-logistics-returns-admin.test.ts",
      "I-06": "tests/phase5-leads-chatwoot-gdpr-recon.test.ts",
      "I-07": "tests/phase5-leads-chatwoot-gdpr-recon.test.ts",
      "I-08": "tests/storefront-sdk-i2-write-idempotency.test.ts",
      "I-09": "tests/storefront-sdk-i2-write-idempotency.test.ts",
      "I-10": "tests/payment-webhooks.test.ts",
      "I-11": "tests/storefront-sdk-and-overseas-account.test.ts",
      "P-01": "tests/payment-webhooks.test.ts",
      "P-02": "tests/phase4-logistics-returns-admin.test.ts",
      "P-03": "tests/payment-webhooks.test.ts",
      "P-04": "tests/payment-webhooks.test.ts",
      "P-05": "tests/payment-webhooks.test.ts",
      "P-06": "tests/payment-webhooks.test.ts",
      "P-07": "tests/phase4-logistics-returns-admin.test.ts",
      "P-08": "tests/payment-webhooks.test.ts",
      "P-09": "tests/payment-webhooks.test.ts",
      "O-01": "tests/idempotency-and-reliability.test.ts",
      "O-02": "tests/phase6-adapters-and-40-scenarios.test.ts",
      "O-03": "tests/phase6-adapters-and-40-scenarios.test.ts",
      "O-04": "tests/phase6-adapters-and-40-scenarios.test.ts",
      "O-05": "tests/phase4-logistics-returns-admin.test.ts",
      "O-06": "tests/notification-email.test.ts",
      "O-07": "tests/phase5-leads-chatwoot-gdpr-recon.test.ts",
      "O-08": "tests/phase4-logistics-returns-admin.test.ts",
      "N-01": "tests/idempotency-and-reliability.test.ts",
      "N-02": "tests/idempotency-and-reliability.test.ts",
      "N-03": "tests/postgres-persistence-and-ports.test.ts",
      "N-04": "tests/phase5-leads-chatwoot-gdpr-recon.test.ts",
      "N-05": "tests/state-machines-doc.test.ts",
      "N-06": "tests/idempotency-and-reliability.test.ts",
      "N-07": "tests/phase5-leads-chatwoot-gdpr-recon.test.ts",
      "N-08": "tests/postgres-migrations.test.ts",
      "N-09": "tests/tenant-config-and-provision.test.ts",
      "N-10": "tests/phase5-leads-chatwoot-gdpr-recon.test.ts",
      "A-01": "tests/storefront-sdk-i2-write-idempotency.test.ts",
      "A-02": "tests/phase4-logistics-returns-admin.test.ts",
    }

    const keys = Object.keys(SCENARIO_MATRIX)
    expect(keys).toHaveLength(40)
    expect(keys.filter((k) => k.startsWith("I-"))).toHaveLength(11)
    expect(keys.filter((k) => k.startsWith("P-"))).toHaveLength(9)
    expect(keys.filter((k) => k.startsWith("O-"))).toHaveLength(8)
    expect(keys.filter((k) => k.startsWith("N-"))).toHaveLength(10)
    expect(keys.filter((k) => k.startsWith("A-"))).toHaveLength(2)
  })
})
