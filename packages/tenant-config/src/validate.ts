import { isSupportedCurrency } from "./currencies.js"
import { AdapterRegistry, createDefaultAdapterRegistry } from "./registry.js"
import type {
  AdapterCapabilities,
  AdapterCategory,
  InquiryChannel,
  SalesMode,
  TenantConfig,
  TenantValidationIssue,
  TenantValidationResult,
} from "./types.js"

const VALID_SALES_MODES = new Set<SalesMode>([
  "online_purchase",
  "inquiry",
  "waitlist",
  "showcase_only",
])

const VALID_INQUIRY_CHANNELS = new Set<InquiryChannel>([
  "email",
  "whatsapp",
  "wechat",
])

const TENANT_ID_PATTERN = /^[a-z0-9][a-z0-9-_]{1,62}$/
const ISO2_COUNTRY_PATTERN = /^[A-Za-z]{2}$/

export class TenantConfigValidationError extends Error {
  public readonly issues: readonly TenantValidationIssue[]

  constructor(issues: readonly TenantValidationIssue[]) {
    const summary = issues
      .map((i) => `[${i.code}] (${i.path}): ${i.message}`)
      .join("\n")
    super(`Tenant configuration failed provisioning validation:\n${summary}`)
    this.name = "TenantConfigValidationError"
    this.issues = issues
  }
}

export function defineTenant(config: TenantConfig): TenantConfig {
  return config
}

export function validateTenantConfig(
  config: TenantConfig,
  registry: AdapterRegistry = createDefaultAdapterRegistry()
): TenantValidationResult {
  const errors: TenantValidationIssue[] = []
  const warnings: TenantValidationIssue[] = []

  const pushError = (code: string, path: string, message: string) => {
    errors.push({ code, severity: "error", path, message })
  }
  const pushWarning = (code: string, path: string, message: string) => {
    warnings.push({ code, severity: "warning", path, message })
  }

  const checkAdapterIdempotency = (
    adapter: AdapterCapabilities,
    path: string
  ) => {
    if (adapter.isFinancial && !adapter.idempotencyKey && !adapter.lookup) {
      pushError(
        "FINANCIAL_ADAPTER_UNSAFE",
        path,
        `Financial adapter "${adapter.id}" supports neither idempotencyKey nor lookup; provisioning is blocked to prevent duplicate charges/refunds.`
      )
    } else if (!adapter.isFinancial && !adapter.idempotencyKey && !adapter.lookup) {
      pushWarning(
        "NON_FINANCIAL_ADAPTER_NO_IDEMPOTENCY_WARN",
        path,
        `Adapter "${adapter.id}" (${adapter.category}) supports neither idempotencyKey nor lookup. Timed-out operations will require manual reconciliation.`
      )
    }
  }

  const requireAdapter = (
    category: AdapterCategory,
    id: string,
    path: string
  ): AdapterCapabilities | undefined => {
    const found = registry.get(category, id)
    if (!found) {
      pushError(
        "ADAPTER_NOT_REGISTERED",
        path,
        `No ${category} adapter registered with id "${id}".`
      )
      return undefined
    }
    checkAdapterIdempotency(found, path)
    return found
  }

  // 0. Basic tenant identity & locales
  if (!config.id || !TENANT_ID_PATTERN.test(config.id)) {
    pushError(
      "INVALID_TENANT_ID",
      "id",
      `Tenant id "${String(config.id)}" must be lowercase alphanumeric/hyphen/underscore (2-63 chars).`
    )
  }

  const entityCountry = String(config.entity?.country || "").trim().toUpperCase()
  if (!ISO2_COUNTRY_PATTERN.test(entityCountry)) {
    pushError(
      "INVALID_ENTITY_COUNTRY",
      "entity.country",
      `Merchant entity country "${String(config.entity?.country)}" must be a 2-letter ISO country code.`
    )
  }

  if (!Array.isArray(config.locales) || config.locales.length === 0) {
    pushError(
      "LOCALES_REQUIRED",
      "locales",
      "At least one storefront locale must be configured (drives @medusajs/translation)."
    )
  }

  // 1. Entity × Payment provider compatibility & financial adapter capability check
  const validPaymentAdapters: AdapterCapabilities[] = []
  if (!Array.isArray(config.payments) || config.payments.length === 0) {
    pushError(
      "PAYMENTS_REQUIRED",
      "payments",
      "At least one payment provider must be configured."
    )
  } else {
    config.payments.forEach((paymentId, idx) => {
      const path = `payments[${idx}]`
      const adapter = requireAdapter("payment", paymentId, path)
      if (!adapter) return

      if (entityCountry && adapter.disallowedEntityReasons?.[entityCountry]) {
        pushError(
          "ENTITY_PAYMENT_INCOMPATIBLE",
          path,
          adapter.disallowedEntityReasons[entityCountry]!
        )
        return
      }

      if (
        entityCountry &&
        adapter.supportedEntityCountries &&
        adapter.supportedEntityCountries !== "*" &&
        !adapter.supportedEntityCountries.includes(entityCountry)
      ) {
        pushError(
          "ENTITY_PAYMENT_INCOMPATIBLE",
          path,
          `Payment provider "${adapter.id}" does not support merchant entity country "${entityCountry}".`
        )
        return
      }

      validPaymentAdapters.push(adapter)
    })
  }

  // 2. Fulfillment locations & high-value routing check
  const locations = config.fulfillment?.locations ?? []
  const servedMarkets = new Set<string>()
  const seenLocationIds = new Set<string>()

  if (!Array.isArray(locations) || locations.length === 0) {
    pushError(
      "FULFILLMENT_LOCATIONS_REQUIRED",
      "fulfillment.locations",
      "At least one fulfillment stock location must be configured."
    )
  } else {
    locations.forEach((loc, idx) => {
      const basePath = `fulfillment.locations[${idx}]`
      if (!loc.id || !loc.id.trim()) {
        pushError("INVALID_LOCATION_ID", `${basePath}.id`, "Location id is required.")
      } else if (seenLocationIds.has(loc.id)) {
        pushError(
          "DUPLICATE_LOCATION_ID",
          `${basePath}.id`,
          `Duplicate fulfillment location id "${loc.id}".`
        )
      } else {
        seenLocationIds.add(loc.id)
      }

      requireAdapter("fulfillment", loc.provider, `${basePath}.provider`)

      if (!Array.isArray(loc.serves) || loc.serves.length === 0) {
        pushError(
          "LOCATION_SERVES_EMPTY",
          `${basePath}.serves`,
          `Location "${loc.id}" must serve at least one market.`
        )
      } else {
        for (const mId of loc.serves) {
          servedMarkets.add(mId)
        }
      }
    })
  }

  if (config.fulfillment?.highValue) {
    const hv = config.fulfillment.highValue
    if (!Number.isFinite(hv.threshold) || hv.threshold <= 0) {
      pushError(
        "HIGH_VALUE_INVALID_THRESHOLD",
        "fulfillment.highValue.threshold",
        "High-value routing threshold must be a positive number."
      )
    }
    if (!isSupportedCurrency(hv.currency)) {
      pushError(
        "HIGH_VALUE_INVALID_CURRENCY",
        "fulfillment.highValue.currency",
        `Unsupported currency "${hv.currency}" in highValue routing config.`
      )
    }
    requireAdapter("fulfillment", hv.provider, "fulfillment.highValue.provider")
  }

  // 3. Markets: currency, tax completeness, payment coverage, and fulfillment coverage
  if (!Array.isArray(config.markets) || config.markets.length === 0) {
    pushError("MARKETS_REQUIRED", "markets", "At least one target market must be configured.")
  } else {
    const seenMarketIds = new Set<string>()
    const seenCountryToMarket = new Map<string, string>()

    config.markets.forEach((market, idx) => {
      const basePath = `markets[${idx}]`
      if (!market.id || !market.id.trim()) {
        pushError("INVALID_MARKET_ID", `${basePath}.id`, "Market id is required.")
      } else if (seenMarketIds.has(market.id)) {
        pushError(
          "DUPLICATE_MARKET_ID",
          `${basePath}.id`,
          `Duplicate market id "${market.id}".`
        )
      } else {
        seenMarketIds.add(market.id)
      }

      if (!isSupportedCurrency(market.currency)) {
        pushError(
          "MARKET_INVALID_CURRENCY",
          `${basePath}.currency`,
          `Market "${market.id}" uses unsupported or missing currency "${String(market.currency)}".`
        )
      }

      if (!Array.isArray(market.countries) || market.countries.length === 0) {
        pushError(
          "MARKET_COUNTRIES_REQUIRED",
          `${basePath}.countries`,
          `Market "${market.id}" must include at least one ISO-2 country code.`
        )
      } else {
        for (const rawCountry of market.countries) {
          const c = String(rawCountry || "").trim().toLowerCase()
          if (!ISO2_COUNTRY_PATTERN.test(c)) {
            pushError(
              "MARKET_INVALID_COUNTRY",
              `${basePath}.countries`,
              `Invalid ISO-2 country code "${String(rawCountry)}" in market "${market.id}".`
            )
            continue
          }
          const existingOwner = seenCountryToMarket.get(c)
          if (existingOwner && existingOwner !== market.id) {
            pushError(
              "DUPLICATE_MARKET_COUNTRY",
              `${basePath}.countries`,
              `Country "${c}" cannot belong to both market "${existingOwner}" and "${market.id}".`
            )
          } else {
            seenCountryToMarket.set(c, market.id)
          }
        }
      }

      if (!market.tax || typeof market.tax.inclusive !== "boolean" || !market.tax.provider) {
        pushError(
          "MARKET_MISSING_TAX_CONFIG",
          `${basePath}.tax`,
          `Market "${market.id}" must explicitly set tax.inclusive (boolean) and tax.provider.`
        )
      } else {
        requireAdapter("tax", market.tax.provider, `${basePath}.tax.provider`)
      }

      // Check payment coverage for this market
      const marketCountries = (market.countries ?? []).map((c) => c.trim().toLowerCase())
      const compatiblePaymentsForMarket = validPaymentAdapters.filter((pa) => {
        if (!pa.supportedMarketCountries || pa.supportedMarketCountries === "*") {
          return true
        }
        return marketCountries.every((mc) => pa.supportedMarketCountries!.includes(mc))
      })

      if (compatiblePaymentsForMarket.length === 0) {
        pushError(
          "MARKET_NO_PAYMENT",
          basePath,
          `Market "${market.id}" has no compatible payment provider available.`
        )
      }

      // Check fulfillment location coverage for this market
      if (market.id && !servedMarkets.has(market.id)) {
        pushError(
          "MARKET_NO_FULFILLMENT",
          basePath,
          `Market "${market.id}" is not served by any configured fulfillment location.`
        )
      }
    })
  }

  // 4. Sales modes & paired capabilities (e.g., inquiry -> inquiryChannels)
  if (!Array.isArray(config.salesModes) || config.salesModes.length === 0) {
    pushError(
      "SALES_MODES_REQUIRED",
      "salesModes",
      "At least one sales mode must be enabled."
    )
  } else {
    config.salesModes.forEach((mode, idx) => {
      if (!VALID_SALES_MODES.has(mode)) {
        pushError(
          "INVALID_SALES_MODE",
          `salesModes[${idx}]`,
          `Unknown sales mode "${String(mode)}".`
        )
      }
    })

    if (config.salesModes.includes("inquiry")) {
      const channels = config.inquiryChannels ?? []
      if (!Array.isArray(channels) || channels.length === 0) {
        pushError(
          "INQUIRY_CHANNELS_REQUIRED",
          "inquiryChannels",
          `Sales mode "inquiry" is enabled, so at least one inquiryChannel (email | whatsapp | wechat) must be configured.`
        )
      } else {
        channels.forEach((ch, idx) => {
          if (!VALID_INQUIRY_CHANNELS.has(ch)) {
            pushError(
              "INVALID_INQUIRY_CHANNEL",
              `inquiryChannels[${idx}]`,
              `Unknown inquiry channel "${String(ch)}".`
            )
          }
        })
      }
    }
  }

  // 5. Tracking, Auth, Notification, Support adapters
  if (config.tracking) {
    requireAdapter("tracking", config.tracking, "tracking")
  }

  if (!config.auth?.methods?.length) {
    pushError(
      "AUTH_METHODS_REQUIRED",
      "auth.methods",
      "At least one authentication method (e.g. email_otp, emailpass, google, apple) must be enabled."
    )
  } else {
    config.auth.methods.forEach((m, idx) => {
      requireAdapter("auth", m, `auth.methods[${idx}]`)
    })
  }

  if (!config.notification?.provider) {
    pushError(
      "NOTIFICATION_PROVIDER_REQUIRED",
      "notification.provider",
      "A transactional notification provider is required."
    )
  } else {
    requireAdapter("notification", config.notification.provider, "notification.provider")
  }

  if (config.support?.provider) {
    requireAdapter("support", config.support.provider, "support.provider")
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  }
}

export function assertValidTenantConfig(
  config: TenantConfig,
  registry?: AdapterRegistry
): TenantValidationResult {
  const result = validateTenantConfig(config, registry)
  if (!result.valid) {
    throw new TenantConfigValidationError(result.errors)
  }
  return result
}
