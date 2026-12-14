import {
  normalizeMajorCurrencyAmount,
  type SalesMode,
  type TenantConfig,
} from "@exportshop/tenant-config"
import { PlatformError } from "./errors.js"

/**
 * T-401: Category / Product / SKU customs & sales-mode extension validation,
 * optimistic-lock metadata store (A-02), and sanitized read-only tenant overview.
 */

export const VALID_SALES_MODES: readonly SalesMode[] = [
  "online_purchase",
  "inquiry",
  "waitlist",
  "showcase_only",
] as const

export interface CategoryExtensionMetadata {
  default_sales_mode: SalesMode
  cover_image?: string
  rank?: number
  version: number
}

export interface ProductExtensionMetadata {
  sales_mode?: SalesMode
  external_ref?: string
  version: number
}

export interface PackageDimensionsCm {
  length: number
  width: number
  height: number
}

export interface VariantCustomsMetadata {
  hs_code: string
  origin_country: string
  material: string
  customs_value: number
  customs_currency: string
  weight_grams: number
  dimensions_cm: PackageDimensionsCm
  version: number
}

export interface ValidationIssue {
  field: string
  message: string
}

export interface ValidationResult<T> {
  valid: boolean
  value?: T
  issues: ValidationIssue[]
}

const ISO2_COUNTRY_RE = /^[A-Z]{2}$/
const ISO3_CURRENCY_RE = /^[A-Z]{3}$/
const HS_CODE_DIGITS_RE = /^\d{6,10}$/

function isSalesMode(value: unknown): value is SalesMode {
  return (
    typeof value === "string" &&
    (VALID_SALES_MODES as readonly string[]).includes(value)
  )
}

function normalizeVersion(value: unknown): number {
  if (value === undefined || value === null) return 1
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return -1
  }
  return value
}

export function validateCategoryExtension(
  input: Record<string, unknown>
): ValidationResult<CategoryExtensionMetadata> {
  const issues: ValidationIssue[] = []

  if (!isSalesMode(input.default_sales_mode)) {
    issues.push({
      field: "default_sales_mode",
      message: `default_sales_mode must be one of: ${VALID_SALES_MODES.join(", ")}`,
    })
  }

  let coverImage: string | undefined
  if (input.cover_image !== undefined && input.cover_image !== "") {
    if (
      typeof input.cover_image !== "string" ||
      (!input.cover_image.startsWith("/") &&
        !input.cover_image.startsWith("https://") &&
        !input.cover_image.startsWith("http://"))
    ) {
      issues.push({
        field: "cover_image",
        message: "cover_image must be a relative path or http(s) URL",
      })
    } else {
      coverImage = input.cover_image.trim()
    }
  }

  let rank: number | undefined
  if (input.rank !== undefined && input.rank !== null && input.rank !== "") {
    const parsedRank = Number(input.rank)
    if (!Number.isInteger(parsedRank) || parsedRank < 0) {
      issues.push({
        field: "rank",
        message: "rank must be a non-negative integer",
      })
    } else {
      rank = parsedRank
    }
  }

  const version = normalizeVersion(input.version)
  if (version < 1) {
    issues.push({
      field: "version",
      message: "version must be a positive integer",
    })
  }

  if (issues.length > 0) {
    return { valid: false, issues }
  }

  return {
    valid: true,
    issues: [],
    value: {
      default_sales_mode: input.default_sales_mode as SalesMode,
      ...(coverImage !== undefined ? { cover_image: coverImage } : {}),
      ...(rank !== undefined ? { rank } : {}),
      version,
    },
  }
}

export function validateProductExtension(
  input: Record<string, unknown>
): ValidationResult<ProductExtensionMetadata> {
  const issues: ValidationIssue[] = []

  let salesMode: SalesMode | undefined
  if (
    input.sales_mode !== undefined &&
    input.sales_mode !== null &&
    input.sales_mode !== ""
  ) {
    if (!isSalesMode(input.sales_mode)) {
      issues.push({
        field: "sales_mode",
        message: `sales_mode must be one of: ${VALID_SALES_MODES.join(", ")}`,
      })
    } else {
      salesMode = input.sales_mode
    }
  }

  let externalRef: string | undefined
  if (
    input.external_ref !== undefined &&
    input.external_ref !== null &&
    input.external_ref !== ""
  ) {
    if (
      typeof input.external_ref !== "string" ||
      input.external_ref.trim().length === 0 ||
      input.external_ref.trim().length > 160
    ) {
      issues.push({
        field: "external_ref",
        message: "external_ref must be a non-empty string up to 160 characters",
      })
    } else {
      externalRef = input.external_ref.trim()
    }
  }

  const version = normalizeVersion(input.version)
  if (version < 1) {
    issues.push({
      field: "version",
      message: "version must be a positive integer",
    })
  }

  if (issues.length > 0) {
    return { valid: false, issues }
  }

  return {
    valid: true,
    issues: [],
    value: {
      ...(salesMode !== undefined ? { sales_mode: salesMode } : {}),
      ...(externalRef !== undefined ? { external_ref: externalRef } : {}),
      version,
    },
  }
}

export function validateVariantCustoms(
  input: Record<string, unknown>
): ValidationResult<VariantCustomsMetadata> {
  const issues: ValidationIssue[] = []

  const rawHs = typeof input.hs_code === "string" ? input.hs_code.trim() : ""
  const normalizedHs = rawHs.replace(/[.\-\s]/g, "")
  if (!HS_CODE_DIGITS_RE.test(normalizedHs)) {
    issues.push({
      field: "hs_code",
      message: "hs_code must contain 6 to 10 digits (e.g. 610910 or 6109.10.00)",
    })
  }

  const originCountry =
    typeof input.origin_country === "string"
      ? input.origin_country.trim().toUpperCase()
      : ""
  if (!ISO2_COUNTRY_RE.test(originCountry)) {
    issues.push({
      field: "origin_country",
      message: "origin_country must be a 2-letter ISO country code (e.g. CN, US, JP)",
    })
  }

  const material =
    typeof input.material === "string" ? input.material.trim() : ""
  if (material.length < 2 || material.length > 200) {
    issues.push({
      field: "material",
      message: "material must be between 2 and 200 characters",
    })
  }

  const rawCurrency =
    typeof input.customs_currency === "string" && input.customs_currency.trim()
      ? input.customs_currency.trim().toUpperCase()
      : "USD"
  if (!ISO3_CURRENCY_RE.test(rawCurrency)) {
    issues.push({
      field: "customs_currency",
      message: "customs_currency must be a 3-letter ISO currency code",
    })
  }

  const rawCustomsValue = Number(input.customs_value)
  if (!Number.isFinite(rawCustomsValue) || rawCustomsValue <= 0) {
    issues.push({
      field: "customs_value",
      message: "customs_value must be a positive number",
    })
  }

  const weightGrams = Number(input.weight_grams)
  if (!Number.isFinite(weightGrams) || weightGrams <= 0) {
    issues.push({
      field: "weight_grams",
      message: "weight_grams must be a positive number",
    })
  }

  const dims =
    input.dimensions_cm && typeof input.dimensions_cm === "object"
      ? (input.dimensions_cm as Record<string, unknown>)
      : null
  const length = dims ? Number(dims.length) : NaN
  const width = dims ? Number(dims.width) : NaN
  const height = dims ? Number(dims.height) : NaN

  if (
    !Number.isFinite(length) ||
    length <= 0 ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    issues.push({
      field: "dimensions_cm",
      message: "dimensions_cm.length, width, and height must all be positive numbers",
    })
  }

  const version = normalizeVersion(input.version)
  if (version < 1) {
    issues.push({
      field: "version",
      message: "version must be a positive integer",
    })
  }

  if (issues.length > 0) {
    return { valid: false, issues }
  }

  return {
    valid: true,
    issues: [],
    value: {
      hs_code: normalizedHs,
      origin_country: originCountry,
      material,
      customs_value: normalizeMajorCurrencyAmount(rawCustomsValue, rawCurrency),
      customs_currency: rawCurrency,
      weight_grams: Math.round(weightGrams * 100) / 100,
      dimensions_cm: {
        length: Math.round(length * 100) / 100,
        width: Math.round(width * 100) / 100,
        height: Math.round(height * 100) / 100,
      },
      version,
    },
  }
}

/**
 * Resolves effective product sales mode per PRD §5.1:
 * product override -> category default -> "showcase_only".
 * If resolved mode is "online_purchase" without a valid price, safely degrades
 * to "inquiry" (or "showcase_only" when fallbackMode is set).
 */
export function resolveEffectiveSalesModeWithPriceFallback(options: {
  productSalesMode?: SalesMode | null
  categoryDefaultSalesMode?: SalesMode | null
  hasValidPrice: boolean
  priceMissingFallback?: "inquiry" | "showcase_only"
}): SalesMode {
  const baseMode =
    options.productSalesMode ??
    options.categoryDefaultSalesMode ??
    "showcase_only"

  if (baseMode === "online_purchase" && !options.hasValidPrice) {
    return options.priceMissingFallback ?? "inquiry"
  }

  return baseMode
}

export interface OptimisticMetadataRecord<T extends { version: number }> {
  entityId: string
  data: T
  updatedAt: string
}

/**
 * Optimistic-locking metadata repository for Admin structured editors (A-02).
 * Rejects stale `expectVersion` with 409 IDEMPOTENCY_CONFLICT so concurrent
 * operators cannot silently overwrite each other's customs/sales-mode edits.
 */
export class OptimisticMetadataStore<T extends { version: number }> {
  private readonly records = new Map<string, OptimisticMetadataRecord<T>>()

  get(entityId: string): OptimisticMetadataRecord<T> | undefined {
    const rec = this.records.get(entityId)
    return rec ? structuredClone(rec) : undefined
  }

  upsert(options: {
    entityId: string
    expectVersion?: number
    nextData: Omit<T, "version">
    now?: Date
  }): OptimisticMetadataRecord<T> {
    const existing = this.records.get(options.entityId)
    const nowIso = (options.now ?? new Date()).toISOString()

    if (existing) {
      if (
        options.expectVersion !== undefined &&
        existing.data.version !== options.expectVersion
      ) {
        throw new PlatformError(
          "IDEMPOTENCY_CONFLICT",
          "Record has been modified by another operator. Please refresh and try again.",
          409,
          {
            reason: "VERSION_CONFLICT",
            entityId: options.entityId,
            expectedVersion: options.expectVersion,
            actualVersion: existing.data.version,
          }
        )
      }

      const nextRecord: OptimisticMetadataRecord<T> = {
        entityId: options.entityId,
        data: {
          ...options.nextData,
          version: existing.data.version + 1,
        } as T,
        updatedAt: nowIso,
      }
      this.records.set(options.entityId, nextRecord)
      return structuredClone(nextRecord)
    }

    if (options.expectVersion !== undefined && options.expectVersion !== 0) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        "Record does not exist yet at the expected version. Please refresh.",
        409,
        {
          reason: "VERSION_CONFLICT",
          entityId: options.entityId,
          expectedVersion: options.expectVersion,
          actualVersion: 0,
        }
      )
    }

    const created: OptimisticMetadataRecord<T> = {
      entityId: options.entityId,
      data: {
        ...options.nextData,
        version: 1,
      } as T,
      updatedAt: nowIso,
    }
    this.records.set(options.entityId, created)
    return structuredClone(created)
  }
}

export interface TenantConfigOverview {
  tenantId: string
  tenantName: string
  legalEntityCountry: string
  defaultLocale: string
  locales: string[]
  salesModes: SalesMode[]
  markets: Array<{
    id: string
    name: string
    currency: string
    taxInclusive: boolean
    taxProvider: string
    countries: string[]
  }>
  stockLocations: Array<{
    id: string
    name: string
    countryCode?: string
    mode: string
    provider: string
    serves: string[]
    priority?: number
  }>
  routingStrategy: string
  highValue?: {
    threshold: number
    currency: string
    provider: string
  }
  integrations: {
    paymentProviders: string[]
    taxProviders: string[]
    trackingProvider?: string
    notificationProvider: string
    supportProvider?: string
  }
}

/**
 * Produces a strictly read-only, secret-free summary of a TenantConfig
 * suitable for the Medusa Admin Tenant Overview page (T-401).
 */
export function buildTenantOverviewSummary(
  tenant: TenantConfig
): TenantConfigOverview {
  const taxSet = new Set<string>()

  const markets = tenant.markets.map((market) => {
    taxSet.add(market.tax.provider)
    return {
      id: market.id,
      name: market.name ?? market.id,
      currency: market.currency,
      taxInclusive: market.tax.inclusive,
      taxProvider: market.tax.provider,
      countries: [...market.countries],
    }
  })

  const stockLocations = tenant.fulfillment.locations.map((loc) => ({
    id: loc.id,
    name: loc.name ?? loc.id,
    ...(loc.countryCode ? { countryCode: loc.countryCode } : {}),
    mode: loc.mode,
    provider: loc.provider,
    serves: [...loc.serves],
    ...(loc.priority !== undefined ? { priority: loc.priority } : {}),
  }))

  return {
    tenantId: tenant.id,
    tenantName: tenant.name ?? tenant.id,
    legalEntityCountry: tenant.entity.country,
    defaultLocale: tenant.locales[0] ?? "en",
    locales: [...tenant.locales],
    salesModes: [...tenant.salesModes],
    markets,
    stockLocations,
    routingStrategy: tenant.fulfillment.routing,
    ...(tenant.fulfillment.highValue
      ? {
          highValue: {
            threshold: tenant.fulfillment.highValue.threshold,
            currency: tenant.fulfillment.highValue.currency,
            provider: tenant.fulfillment.highValue.provider,
          },
        }
      : {}),
    integrations: {
      paymentProviders: [...tenant.payments],
      taxProviders: [...taxSet],
      ...(tenant.tracking ? { trackingProvider: tenant.tracking } : {}),
      notificationProvider: tenant.notification.provider,
      ...(tenant.support?.provider
        ? { supportProvider: tenant.support.provider }
        : {}),
    },
  }
}
