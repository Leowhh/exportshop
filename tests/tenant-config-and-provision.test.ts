import { describe, expect, it } from "vitest"
import {
  AdapterRegistry,
  TenantConfigValidationError,
  buildMedusaConfigPlan,
  defineTenant,
  getCurrencyDecimals,
  normalizeMajorCurrencyAmount,
  requiresExplicitMarketingOptIn,
  validateTenantConfig,
} from "@exportshop/tenant-config"
import {
  InMemoryProvisionTargetDriver,
  InMemoryScriptLockProvider,
  runProvision,
} from "@exportshop/provision"
import templateTenant from "../templates/tenant/tenant.config.js"

describe("@exportshop/tenant-config & @exportshop/provision", () => {
  it("validates standard HK hybrid-fulfillment template and generates Medusa v2 plan with @medusajs/translation", () => {
    const validation = validateTenantConfig(templateTenant)
    expect(validation.valid).toBe(true)
    expect(validation.errors).toHaveLength(0)

    const plan = buildMedusaConfigPlan(templateTenant, {
      redisUrl: "redis://localhost:6379",
    })
    expect(plan.featureFlags.translation).toBe(true)
    expect(plan.locales.defaultLocale).toBe("en")
    expect(plan.locales.supportedLocales).toEqual(["en", "zh"])
    expect(plan.infrastructure.useRedis).toBe(true)

    const stripeProvider = plan.providers.payment.find((p) => p.id === "stripe")
    expect(stripeProvider?.options.automaticPaymentMethods).toBe(true)
  })

  it("blocks Mainland China (CN) entity from configuring Stripe or Airwallex online checkout, while allowing PayPal & Oceanpayment", () => {
    const invalidCnTenant = defineTenant({
      ...templateTenant,
      id: "cn-brand-invalid",
      entity: { country: "CN" },
      payments: ["stripe", "airwallex", "paypal"],
    })

    const res = validateTenantConfig(invalidCnTenant)
    expect(res.valid).toBe(false)
    const codes = res.errors.map((e) => e.code)
    expect(codes.filter((c) => c === "ENTITY_PAYMENT_INCOMPATIBLE")).toHaveLength(2)

    const validCnTenant = defineTenant({
      ...templateTenant,
      id: "cn-brand-valid",
      entity: { country: "CN" },
      payments: ["paypal", "oceanpayment"],
    })
    expect(validateTenantConfig(validCnTenant).valid).toBe(true)
  })

  it("enforces market fulfillment coverage, inquiry channels, and blocks unsafe financial adapters", () => {
    const registry = new AdapterRegistry()
    registry.register({
      id: "unsafe-pay",
      category: "payment",
      displayName: "Unsafe Payment Gateway",
      isFinancial: true,
      idempotencyKey: false,
      lookup: false,
      supportedEntityCountries: "*",
    })

    const brokenTenant = defineTenant({
      ...templateTenant,
      id: "broken-tenant",
      payments: ["unsafe-pay"],
      fulfillment: {
        routing: "nearest_in_stock",
        locations: [
          {
            id: "us-only",
            mode: "overseas_warehouse",
            provider: "dropship", // non-financial without idempotencyKey/lookup -> warning
            serves: ["us"], // eu, uk, jp left unserved!
          },
        ],
      },
      salesModes: ["online_purchase", "inquiry"],
      inquiryChannels: [], // missing channels when inquiry enabled!
    })

    const res = validateTenantConfig(brokenTenant, registry)
    expect(res.valid).toBe(false)
    const errorCodes = new Set(res.errors.map((e) => e.code))
    expect(errorCodes.has("FINANCIAL_ADAPTER_UNSAFE")).toBe(true)
    expect(errorCodes.has("MARKET_NO_FULFILLMENT")).toBe(true)
    expect(errorCodes.has("INQUIRY_CHANNELS_REQUIRED")).toBe(true)

    const warnCodes = new Set(res.warnings.map((w) => w.code))
    expect(warnCodes.has("NON_FINANCIAL_ADAPTER_NO_IDEMPOTENCY_WARN")).toBe(true)
  })

  it("handles zero-decimal currencies (JPY) and GDPR/CASL marketing opt-in rules accurately", () => {
    expect(getCurrencyDecimals("jpy")).toBe(0)
    expect(getCurrencyDecimals("usd")).toBe(2)
    expect(normalizeMajorCurrencyAmount(42000.6, "jpy")).toBe(42001)
    expect(normalizeMajorCurrencyAmount(98.456, "usd")).toBe(98.46)

    expect(requiresExplicitMarketingOptIn("de")).toBe(true)
    expect(requiresExplicitMarketingOptIn("gb")).toBe(true)
    expect(requiresExplicitMarketingOptIn("ca")).toBe(true)
    expect(requiresExplicitMarketingOptIn("us")).toBe(false)
  })

  it("executes provisioning idempotently across reruns and enforces exclusive script locks (N-09)", async () => {
    const driver = new InMemoryProvisionTargetDriver()
    const lockProvider = new InMemoryScriptLockProvider()

    const firstRun = await runProvision(templateTenant, { driver, lockProvider })
    expect(firstRun.createdRegions).toBe(4)
    expect(firstRun.createdStockLocations).toBe(2)
    expect(firstRun.publishableKeyCreated).toBe(true)

    // Rerun against same state -> 0 duplicates created
    const secondRun = await runProvision(templateTenant, { driver, lockProvider })
    expect(secondRun.createdRegions).toBe(0)
    expect(secondRun.reusedRegions).toBe(4)
    expect(secondRun.createdStockLocations).toBe(0)
    expect(secondRun.reusedStockLocations).toBe(2)
    expect(secondRun.publishableKeyCreated).toBe(false)
    expect(secondRun.publishableKeyToken).toBe(firstRun.publishableKeyToken)

    // Exclusive lock prevents overlapping provisioning runs
    const heldLock = await lockProvider.acquire(
      `script:provision:${templateTenant.id}`,
      "other-runner"
    )
    expect(heldLock.acquired).toBe(true)
    await expect(
      runProvision(templateTenant, { driver, lockProvider, ownerId: "new-runner" })
    ).rejects.toThrow(/PROVISION_LOCKED/)
    await heldLock.release()

    // Invalid config fails fast with TenantConfigValidationError
    await expect(
      runProvision({ ...templateTenant, entity: { country: "CN" } })
    ).rejects.toBeInstanceOf(TenantConfigValidationError)
  })
})
