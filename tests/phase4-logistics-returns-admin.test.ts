import crypto from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  buildTenantOverviewSummary,
  BusinessLockManager,
  ExternalOperationLedger,
  FulfillmentPackageService,
  InMemoryLockBackend,
  OptimisticMetadataStore,
  OutboxService,
  planFulfillmentRouting,
  PlatformError,
  resolveEffectiveSalesModeWithPriceFallback,
  ReturnRefundWorkflowService,
  validateCategoryExtension,
  validateProductExtension,
  validateVariantCustoms,
  WebhookInboxService,
  type ExternalOperationAdapter,
  type OriginalPaymentRefundRequest,
  type OriginalPaymentRefundResult,
  type VariantCustomsMetadata,
} from "../packages/commerce-core/src/index.js"
import { defineTenant } from "../packages/tenant-config/src/index.js"
import {
  createDropshipSupplierAdapter,
  parseDropshipTrackingCallback,
  verifyDropshipCallbackSignature,
} from "../packages/adapters/fulfillment-dropship/src/index.js"
import {
  createAfterShipTrackingAdapter,
  createShipStationAdapter,
  normalizeAfterShipWebhook,
  normalizeShipStationWebhook,
  TrackingSyncCoordinator,
  verifyAfterShipWebhookSignature,
} from "../packages/adapters/tracking/src/index.js"

describe("Phase 4 · T-401 SKU customs, sales mode, A-02 optimistic lock & tenant overview", () => {
  it("validates category/product/SKU customs metadata and enforces JPY zero-decimal precision", () => {
    const catOk = validateCategoryExtension({
      default_sales_mode: "online_purchase",
      cover_image: "https://cdn.example.com/cat.jpg",
      rank: 2,
    })
    expect(catOk.valid).toBe(true)
    expect(catOk.value?.default_sales_mode).toBe("online_purchase")

    const prodOk = validateProductExtension({
      sales_mode: "inquiry",
      external_ref: "cms-prod-42",
    })
    expect(prodOk.valid).toBe(true)
    expect(prodOk.value?.external_ref).toBe("cms-prod-42")

    const skuJpy = validateVariantCustoms({
      hs_code: "6109.10.00",
      origin_country: "jp",
      material: "100% Organic Cotton",
      customs_value: 12800.4,
      customs_currency: "jpy",
      weight_grams: 420,
      dimensions_cm: { length: 30, width: 22, height: 6 },
    })
    expect(skuJpy.valid).toBe(true)
    expect(skuJpy.value?.hs_code).toBe("61091000")
    expect(skuJpy.value?.origin_country).toBe("JP")
    expect(skuJpy.value?.customs_value).toBe(12800)

    const skuBad = validateVariantCustoms({
      hs_code: "123",
      origin_country: "USA",
      material: "x",
      customs_value: -5,
      weight_grams: 0,
      dimensions_cm: { length: 10, width: 0, height: 5 },
    })
    expect(skuBad.valid).toBe(false)
    expect(skuBad.issues.length).toBeGreaterThanOrEqual(5)
  })

  it("safely degrades online_purchase without a valid price to inquiry", () => {
    expect(
      resolveEffectiveSalesModeWithPriceFallback({
        productSalesMode: "online_purchase",
        categoryDefaultSalesMode: "showcase_only",
        hasValidPrice: false,
      })
    ).toBe("inquiry")

    expect(
      resolveEffectiveSalesModeWithPriceFallback({
        productSalesMode: undefined,
        categoryDefaultSalesMode: "waitlist",
        hasValidPrice: true,
      })
    ).toBe("waitlist")
  })

  it("A-02: OptimisticMetadataStore rejects stale version edits with 409 conflict", () => {
    const store = new OptimisticMetadataStore<VariantCustomsMetadata>()
    const v1 = store.upsert({
      entityId: "var_1",
      expectVersion: 0,
      nextData: {
        hs_code: "610910",
        origin_country: "CN",
        material: "Cotton",
        customs_value: 40,
        customs_currency: "USD",
        weight_grams: 300,
        dimensions_cm: { length: 20, width: 15, height: 4 },
      },
    })
    expect(v1.data.version).toBe(1)

    const v2 = store.upsert({
      entityId: "var_1",
      expectVersion: 1,
      nextData: { ...v1.data, customs_value: 45 },
    })
    expect(v2.data.version).toBe(2)

    expect(() =>
      store.upsert({
        entityId: "var_1",
        expectVersion: 1,
        nextData: { ...v1.data, customs_value: 99 },
      })
    ).toThrowError(PlatformError)

    try {
      store.upsert({
        entityId: "var_1",
        expectVersion: 1,
        nextData: { ...v1.data, customs_value: 99 },
      })
    } catch (err) {
      expect(err).toBeInstanceOf(PlatformError)
      expect((err as PlatformError).statusCode).toBe(409)
      expect((err as PlatformError).code).toBe("IDEMPOTENCY_CONFLICT")
    }
  })

  it("builds a read-only, secret-free tenant configuration overview", () => {
    const tenant = defineTenant({
      id: "demo-global",
      name: "Demo Global Store",
      entity: { country: "HK" },
      locales: ["en", "de"],
      markets: [
        {
          id: "us",
          currency: "USD",
          countries: ["us"],
          tax: { inclusive: false, provider: "builtin" },
        },
        {
          id: "eu",
          currency: "EUR",
          countries: ["de", "fr"],
          tax: { inclusive: true, provider: "builtin" },
        },
      ],
      payments: ["stripe", "paypal"],
      fulfillment: {
        routing: "nearest_in_stock",
        locations: [
          {
            id: "loc-us",
            countryCode: "US",
            mode: "overseas_warehouse",
            provider: "shipstation",
            serves: ["us"],
            priority: 1,
          },
        ],
        highValue: { threshold: 500, currency: "USD", provider: "shipstation" },
      },
      tracking: "aftership",
      salesModes: ["online_purchase", "inquiry"],
      auth: { methods: ["email_otp", "google"] },
      notification: { provider: "resend", fromEmail: "orders@example.com" },
    })

    const overview = buildTenantOverviewSummary(tenant)
    expect(overview.tenantId).toBe("demo-global")
    expect(overview.markets).toHaveLength(2)
    expect(overview.integrations.paymentProviders).toEqual(["stripe", "paypal"])
    expect(overview.integrations.trackingProvider).toBe("aftership")
    expect(JSON.stringify(overview)).not.toContain("secret")
    expect(JSON.stringify(overview)).not.toContain("apiKey")
  })
})

describe("Phase 4 · T-402 Multi-location routing, O-08 dropship push & tracking sync", () => {
  it("routes across overseas warehouse + domestic hub + isolated dropship + high-value insured upgrade", () => {
    const plan = planFulfillmentRouting({
      orderId: "ord_route_1",
      destinationCountry: "us",
      currency: "USD",
      orderSubtotal: 620,
      routingStrategy: "nearest_in_stock",
      highValue: {
        threshold: 500,
        currency: "USD",
        provider: "shipstation",
      },
      locations: [
        {
          id: "loc-us-lax",
          name: "US West Warehouse",
          countryCode: "US",
          mode: "overseas_warehouse",
          provider: "manual",
          serves: ["us"],
          priority: 1,
        },
        {
          id: "loc-cn-sz",
          name: "Shenzhen Hub",
          countryCode: "CN",
          mode: "domestic_direct",
          provider: "manual",
          serves: ["us", "eu"],
          priority: 2,
        },
        {
          id: "loc-ds-1",
          name: "Dropship Supplier A",
          countryCode: "US",
          mode: "dropship",
          provider: "dropship-supplier-a",
          serves: ["us"],
          priority: 3,
        },
      ],
      inventoryByLocation: {
        "loc-us-lax": { var_jacket: 1 },
        "loc-cn-sz": { var_jacket: 5 },
        "loc-ds-1": { var_lamp: 10 },
      },
      items: [
        { lineId: "l1", variantId: "var_jacket", quantity: 2, unitPrice: 250 },
        { lineId: "l2", variantId: "var_lamp", quantity: 1, unitPrice: 120 },
      ],
    })

    expect(plan.unfulfillableLines).toHaveLength(0)
    expect(plan.packages).toHaveLength(3)

    const usPkg = plan.packages.find((p) => p.locationId === "loc-us-lax")!
    const cnPkg = plan.packages.find((p) => p.locationId === "loc-cn-sz")!
    const dsPkg = plan.packages.find((p) => p.locationId === "loc-ds-1")!

    expect(usPkg.items[0]?.quantity).toBe(1)
    expect(usPkg.isHighValueInsured).toBe(true)
    expect(usPkg.provider).toBe("shipstation")
    expect(usPkg.mode).toBe("express_insured")

    expect(cnPkg.items[0]?.quantity).toBe(1)
    expect(cnPkg.isHighValueInsured).toBe(true)

    expect(dsPkg.isDropship).toBe(true)
    expect(dsPkg.isHighValueInsured).toBe(false)
    expect(dsPkg.provider).toBe("dropship-supplier-a")
    expect(dsPkg.items[0]?.variantId).toBe("var_lamp")
  })

  it("O-08: dropship push recovers from timeout via lookup without double-pushing and parses signed callback", async () => {
    const ledger = new ExternalOperationLedger()
    const outbox = new OutboxService()
    const pkgService = new FulfillmentPackageService(ledger, outbox)

    let executeCalls = 0
    let lookupCalls = 0
    let capturedIdempotencyKey = ""

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith("/orders") && init?.method === "POST") {
        executeCalls += 1
        capturedIdempotencyKey =
          (init.headers as Record<string, string>)["idempotency-key"] ?? ""
        // Simulate network timeout on first push even though supplier created it
        throw new Error("ETIMEDOUT")
      }
      if (url.includes("/orders/lookup")) {
        lookupCalls += 1
        return new Response(
          JSON.stringify({
            supplier_order_id: "sup_ord_9001",
            carrier: "ups",
            tracking_number: "1Z999AA10123456784",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const adapter = createDropshipSupplierAdapter({
      provider: "dropship-supplier-a",
      baseUrl: "https://supplier.example.test",
      apiKey: "test-key",
      fetchImpl: mockFetch,
    })

    const pkg = {
      packageId: "pkg_ord1_ds_1",
      orderId: "ord_1",
      locationId: "loc-ds-1",
      locationName: "Dropship Supplier A",
      mode: "dropship" as const,
      provider: "dropship-supplier-a",
      isDropship: true,
      isHighValueInsured: false,
      items: [{ lineId: "l1", variantId: "var_lamp", quantity: 1, unitPrice: 120 }],
    }
    const addr = {
      name: "Alex",
      country: "US",
      city: "Seattle",
      postalCode: "98101",
      line1: "100 Pine St",
    }

    // Attempt 1: times out -> unknown
    await pkgService.pushDropshipPackage({
      pkg,
      shippingAddress: addr,
      adapter,
      buyer: { email: "buyer@example.com", locale: "en" },
    })
    expect(executeCalls).toBe(1)
    expect(capturedIdempotencyKey).toBe("dropship:pkg_ord1_ds_1")

    // Attempt 2: probes lookup first, finds sup_ord_9001, does NOT re-execute POST
    const retry = await pkgService.pushDropshipPackage({
      pkg,
      shippingAddress: addr,
      adapter,
      buyer: { email: "buyer@example.com", locale: "en" },
    })
    expect(executeCalls).toBe(1)
    expect(lookupCalls).toBe(1)
    expect(retry.providerRef).toBe("sup_ord_9001")

    // Signed supplier tracking callback verification
    const rawCb = JSON.stringify({
      external_reference: "pkg_ord1_ds_1",
      supplier_order_id: "sup_ord_9001",
      carrier: "ups",
      tracking_number: "1Z999AA10123456784",
      status: "shipped",
    })
    const sig = crypto
      .createHmac("sha256", "supplier-secret")
      .update(rawCb)
      .digest("hex")
    expect(verifyDropshipCallbackSignature(rawCb, sig, "supplier-secret")).toBe(true)
    expect(verifyDropshipCallbackSignature(rawCb, "bad-sig", "supplier-secret")).toBe(false)
    const parsed = parseDropshipTrackingCallback(JSON.parse(rawCb))
    expect(parsed.packageId).toBe("pkg_ord1_ds_1")
    expect(parsed.status).toBe("shipped")
  })

  it("registers tracking on AfterShip/ShipStation, enforces monotonic P-02 updates & writes Outbox buyer alerts", async () => {
    const ledger = new ExternalOperationLedger()
    const inbox = new WebhookInboxService()
    const outbox = new OutboxService()
    const pkgService = new FulfillmentPackageService(ledger, outbox)
    const sync = new TrackingSyncCoordinator(ledger, inbox, pkgService)

    pkgService.registerPackage(
      {
        packageId: "pkg_track_1",
        orderId: "ord_track_1",
        locationId: "loc-us-lax",
        locationName: "US West",
        mode: "overseas_warehouse",
        provider: "shipstation",
        isDropship: false,
        isHighValueInsured: false,
        items: [],
      },
      { email: "buyer@example.com", locale: "en" }
    )

    const afterShipFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ data: { id: "as_trk_1" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    const afterShip = createAfterShipTrackingAdapter({
      apiKey: "as-key",
      fetchImpl: afterShipFetch,
    })
    const reg = await sync.registerTracking(
      {
        packageId: "pkg_track_1",
        orderId: "ord_track_1",
        carrier: "DHL",
        trackingNumber: "JD0146000039441",
        buyerEmail: "buyer@example.com",
      },
      afterShip
    )
    expect(reg.status).toBe("succeeded")
    expect(reg.providerRef).toBe("as_trk_1")

    const shipStationFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ shipmentId: 7788, trackingNumber: "1ZSHIP" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    const shipStation = createShipStationAdapter({
      apiKey: "k",
      apiSecret: "s",
      fetchImpl: shipStationFetch,
    })
    const ssReg = await sync.registerTracking(
      {
        packageId: "pkg_track_1",
        orderId: "ord_track_1",
        carrier: "ups",
        trackingNumber: "1ZSHIP",
      },
      shipStation
    )
    expect(ssReg.status).toBe("succeeded")
    expect(ssReg.providerRef).toBe("7788")

    // Verify AfterShip HMAC signature & normalize webhook
    const rawAs = JSON.stringify({
      event_id: "evt_as_delivered",
      msg: {
        slug: "dhl",
        tracking_number: "JD0146000039441",
        tag: "Delivered",
        custom_fields: { package_id: "pkg_track_1" },
        subtag_message: "Delivered to front porch",
      },
    })
    const asSig = crypto
      .createHmac("sha256", "as-webhook-secret")
      .update(rawAs)
      .digest("base64")
    expect(verifyAfterShipWebhookSignature(rawAs, asSig, "as-webhook-secret")).toBe(true)

    // ShipStation shipped event -> transitions pending -> shipped & enqueues Outbox
    const ssEvent = normalizeShipStationWebhook({
      event_id: "evt_ss_shipped",
      customerReference: "pkg_track_1",
      carrierCode: "dhl",
      trackingNumber: "JD0146000039441",
      resource_type: "SHIP_NOTIFY",
    })
    const r1 = await sync.ingestTrackingEvent(ssEvent)
    expect(r1.applied).toBe(true)
    expect(r1.outboxEnqueued).toBe(true)

    // AfterShip delivered event -> transitions shipped -> delivered & enqueues Outbox
    const asDelivered = normalizeAfterShipWebhook(JSON.parse(rawAs))
    const r2 = await sync.ingestTrackingEvent(asDelivered)
    expect(r2.applied).toBe(true)
    expect(r2.outboxEnqueued).toBe(true)
    expect(pkgService.packages.get("pkg_track_1")?.status).toBe("delivered")

    // P-02: Late out-of-order InTransit webhook MUST NOT regress delivered -> in_transit
    const lateInTransit = normalizeAfterShipWebhook({
      event_id: "evt_as_late_transit",
      msg: {
        slug: "dhl",
        tracking_number: "JD0146000039441",
        tag: "InTransit",
        custom_fields: { package_id: "pkg_track_1" },
      },
    })
    const r3 = await sync.ingestTrackingEvent(lateInTransit)
    expect(r3.applied).toBe(false)
    expect(r3.outboxEnqueued).toBe(false)
    expect(pkgService.packages.get("pkg_track_1")?.status).toBe("delivered")

    // Duplicate webhook event_id is ignored
    const dup = await sync.ingestTrackingEvent(asDelivered)
    expect(dup.duplicate).toBe(true)
  })
})

describe("Phase 4 · T-403 Self-service RMA (I-05), A-02 review & P-07 idempotent refund", () => {
  it("enforces I-05 active-line uniqueness, A-02 review lock, P-07 cumulative cap & timeout lookup recovery", async () => {
    const locks = new BusinessLockManager(new InMemoryLockBackend())
    const ledger = new ExternalOperationLedger()
    const outbox = new OutboxService()
    const service = new ReturnRefundWorkflowService(locks, ledger, outbox)

    service.registerCapturedPayment({
      paymentRecordId: "pay_ord_rma_1",
      orderId: "ord_rma_1",
      provider: "stripe",
      providerPaymentId: "pi_ord_rma_1",
      currency: "USD",
      capturedAmount: 200,
    })

    // I-05: Duplicate active RMA on same (orderId, lineId) reuses existing RMA
    const first = await service.requestReturn({
      orderId: "ord_rma_1",
      lineId: "line_1",
      quantity: 1,
      maxReturnableQuantity: 2,
      unitPrice: 100,
      currency: "USD",
      reason: "Wrong size",
      buyerEmail: "buyer@example.com",
      locale: "en",
    })
    expect(first.reusedExisting).toBe(false)
    expect(first.returnRequest.status).toBe("requested")

    const second = await service.requestReturn({
      orderId: "ord_rma_1",
      lineId: "line_1",
      quantity: 1,
      maxReturnableQuantity: 2,
      unitPrice: 100,
      currency: "USD",
      reason: "Wrong size duplicate click",
      buyerEmail: "buyer@example.com",
    })
    expect(second.reusedExisting).toBe(true)
    expect(second.returnRequest.id).toBe(first.returnRequest.id)

    // A-02: Stale version on review fails with 409
    expect(() =>
      service.reviewReturn({
        returnId: first.returnRequest.id,
        decision: "approve",
        expectVersion: 99,
      })
    ).toThrowError(PlatformError)

    const approved = service.reviewReturn({
      returnId: first.returnRequest.id,
      decision: "approve",
      expectVersion: first.returnRequest.version,
      reviewerNote: "Approved for warehouse receipt",
    })
    expect(approved.status).toBe("approved")
    expect(approved.version).toBe(2)

    // P-07: Over-refund exceeding captured amount (250 > 200) is rejected before calling provider
    let providerCalls = 0
    const flakeyAdapter: ExternalOperationAdapter<
      OriginalPaymentRefundRequest,
      OriginalPaymentRefundResult
    > = {
      provider: "stripe",
      capabilities: { idempotencyKey: true, lookup: true },
      async execute() {
        providerCalls += 1
        // Simulate timeout on first real refund call
        throw new Error("GATEWAY_TIMEOUT")
      },
      async lookup() {
        return { providerRef: "re_stripe_recovered_1", status: "succeeded" }
      },
    }

    await expect(
      service.receiveAndRefund({
        returnId: approved.id,
        paymentRecordId: "pay_ord_rma_1",
        expectVersion: approved.version,
        refundAmount: 250,
        refundAdapter: flakeyAdapter,
      })
    ).rejects.toThrowError(/exceeds captured payment/i)
    expect(providerCalls).toBe(0)

    // Now refund 100: first attempt times out -> status stays `received` (v3)
    const afterCapCheck = service.returns.get(approved.id)!
    await expect(
      service.receiveAndRefund({
        returnId: approved.id,
        paymentRecordId: "pay_ord_rma_1",
        expectVersion: afterCapCheck.version,
        refundAmount: 100,
        refundAdapter: flakeyAdapter,
      })
    ).rejects.toThrowError(/did not complete/i)
    expect(providerCalls).toBe(1)
    expect(service.returns.get(approved.id)?.status).toBe("received")

    // Retry: ExternalOperationLedger runs lookup first, recovers re_stripe_recovered_1 without calling execute again
    const completed = await service.receiveAndRefund({
      returnId: approved.id,
      paymentRecordId: "pay_ord_rma_1",
      expectVersion: service.returns.get(approved.id)!.version,
      refundAmount: 100,
      refundAdapter: flakeyAdapter,
    })
    expect(providerCalls).toBe(1)
    expect(completed.returnRequest.status).toBe("completed")
    expect(completed.returnRequest.providerRefundRef).toBe("re_stripe_recovered_1")
    expect(completed.paymentRecord.status).toBe("partially_refunded")
    expect(completed.paymentRecord.refundedAmount).toBe(100)
    expect(completed.outboxEnqueued).toBe(true)

    // Replaying receiveAndRefund on an already completed RMA is a safe idempotent no-op
    const replay = await service.receiveAndRefund({
      returnId: approved.id,
      paymentRecordId: "pay_ord_rma_1",
      expectVersion: completed.returnRequest.version,
      refundAmount: 100,
      refundAdapter: flakeyAdapter,
    })
    expect(replay.reusedExternalRefund).toBe(true)
    expect(providerCalls).toBe(1)
  })
})
