import {
  PlatformError,
  resolveEffectiveSalesMode,
} from "@exportshop/commerce-core"
import {
  getCurrencyDecimals,
  normalizeMajorCurrencyAmount,
  requiresExplicitMarketingOptIn,
  type SalesMode,
  type TenantConfig,
  type TenantMarketConfig,
} from "@exportshop/tenant-config"
import type {
  StorefrontAddressInput,
  StorefrontCartDTO,
  StorefrontCartLineDTO,
  StorefrontCategoryDTO,
  StorefrontOrderDTO,
  StorefrontProductDTO,
  StorefrontReturnDTO,
  StorefrontUpstreamEngine,
  StorefrontVariantDTO,
} from "./types.js"

type JsonObject = Record<string, unknown>

type CapabilityStatus = "supported" | "unsupported"

export type MedusaRegionIdResolver = (context: {
  market: TenantMarketConfig
  marketId: string
  currencyCode: string
  countryCode: string | undefined
  locale: string
}) => string | null | undefined | Promise<string | null | undefined>

export interface MedusaHttpUpstreamOptions {
  tenant: TenantConfig
  /** Medusa server origin, for example https://medusa.example.com (no /store suffix). */
  baseUrl: string
  /** Publishable Store API key. Server-side only; never expose it to a browser bundle. */
  publishableKey: string
  /** Optional Admin API key, currently used only when regionLookup is "admin". */
  adminApiKey?: string
  /** Alias for adminApiKey, kept for convenient MEDUSA_API_KEY wiring. */
  apiKey?: string
  timeoutMs?: number
  fetch?: typeof fetch
  /** Alias for fetch, useful when wiring an injected server HTTP client. */
  fetchImpl?: typeof fetch
  /** Explicit region ID for a single-region Medusa instance. */
  regionId?: string
  /** Region IDs keyed by tenant market id (preferred), currency code, or country code. */
  regionIds?: Readonly<Record<string, string>>
  regionIdResolver?: MedusaRegionIdResolver
  /**
   * Store region lookup needs only the publishable key. Set to "admin" when your
   * deployment restricts Store region listing and provides an Admin API key.
   */
  regionLookup?: "store" | "admin"
  /** product_categories is the default; collections is a simpler category model. */
  categorySource?: "product_categories" | "collections"
  pageSize?: number
  maxPages?: number
  lowStockThreshold?: number
  /**
   * Medusa v2 stores prices/totals in major units by default. Use "minor" only
   * for a compatibility proxy or customized Medusa response that still returns cents.
   */
  amountUnit?: "major" | "minor"
}

export const MEDUSA_HTTP_CAPABILITIES: Readonly<
  Record<keyof StorefrontUpstreamEngine, CapabilityStatus>
> = {
  listCategories: "supported",
  getCategoryByHandle: "supported",
  listProducts: "supported",
  getProductByHandle: "supported",
  getCart: "supported",
  createCart: "supported",
  addCartItem: "supported",
  setCartItemQuantity: "supported",
  removeCartItem: "supported",
  setCheckoutAddresses: "supported",
  setShippingMethod: "supported",
  createOrReusePaymentSession: "unsupported",
  completeCheckout: "unsupported",
  getOrder: "unsupported",
  submitReturnRequest: "unsupported",
  submitWaitlist: "unsupported",
  submitInquiry: "unsupported",
  requestEmailOtp: "unsupported",
  verifyEmailOtp: "unsupported",
  authenticateVerifiedOAuthOrHostSso: "unsupported",
  registerUnverifiedCustomer: "unsupported",
  claimGuestOrders: "unsupported",
  getCustomerProfile: "unsupported",
}

const PRODUCT_FIELDS = [
  "*variants.calculated_price",
  "+variants.inventory_quantity",
  "+variants.manage_inventory",
  "+variants.allow_backorder",
  "+categories",
  "+collection",
  "+metadata",
  "+external_id",
].join(",")

// Medusa's cart defaults include line identity/title/handle/SKU, addresses,
// shipping methods and totals. Only request the extra line subtotal explicitly.
const CART_FIELDS = "+items.subtotal"

const SALES_MODE_KEYS = [
  "sales_mode",
  "default_sales_mode",
  "exportshop_sales_mode",
] as const

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null
}

function compactQuery(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value))
  }
  const serialized = params.toString()
  return serialized ? `?${serialized}` : ""
}

function metadataValue(metadata: JsonObject, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = metadata[key]
    if (value !== undefined && value !== null && value !== "") return value
  }
  return undefined
}

function addressFromMedusa(value: unknown): StorefrontAddressInput | null {
  const raw = asObject(value)
  if (!Object.keys(raw).length) return null
  return {
    firstName: asString(raw.first_name) ?? "",
    lastName: asString(raw.last_name) ?? "",
    address1: asString(raw.address_1) ?? "",
    ...(asString(raw.address_2) ? { address2: asString(raw.address_2)! } : {}),
    city: asString(raw.city) ?? "",
    ...(asString(raw.province) ? { province: asString(raw.province)! } : {}),
    postalCode: asString(raw.postal_code) ?? "",
    countryCode: (asString(raw.country_code) ?? "").toLowerCase(),
    ...(asString(raw.phone) ? { phone: asString(raw.phone)! } : {}),
    ...(asString(raw.company) ? { company: asString(raw.company)! } : {}),
  }
}

function addressToMedusa(address: StorefrontAddressInput): JsonObject {
  return {
    first_name: address.firstName,
    last_name: address.lastName,
    address_1: address.address1,
    ...(address.address2 ? { address_2: address.address2 } : {}),
    city: address.city,
    ...(address.province ? { province: address.province } : {}),
    postal_code: address.postalCode,
    country_code: address.countryCode.trim().toLowerCase(),
    ...(address.phone ? { phone: address.phone } : {}),
    ...(address.company ? { company: address.company } : {}),
  }
}

function addressesMatch(
  shipping: StorefrontAddressInput | null,
  billing: StorefrontAddressInput | null
): boolean {
  if (!shipping || !billing) return !billing
  const keys: Array<keyof StorefrontAddressInput> = [
    "firstName",
    "lastName",
    "address1",
    "address2",
    "city",
    "province",
    "postalCode",
    "countryCode",
    "phone",
    "company",
  ]
  return keys.every((key) => (shipping[key] ?? "") === (billing[key] ?? ""))
}

/**
 * Server-only Medusa v2 HTTP adapter.
 *
 * It deliberately implements only catalog/cart/checkout-address/shipping today.
 * Payment completion, orders, returns, custom waitlist/inquiry and accounts must
 * be backed by real modules in their respective tasks; here they fail loudly.
 */
export class MedusaHttpUpstreamEngine implements StorefrontUpstreamEngine {
  public readonly capabilities = MEDUSA_HTTP_CAPABILITIES

  private readonly tenant: TenantConfig
  private readonly baseUrl: string
  private readonly publishableKey: string
  private readonly adminApiKey: string | undefined
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly explicitRegionId: string | undefined
  private readonly regionIds: Readonly<Record<string, string>>
  private readonly regionIdResolver: MedusaRegionIdResolver | undefined
  private readonly regionLookup: "store" | "admin"
  private readonly categorySource: "product_categories" | "collections"
  private readonly pageSize: number
  private readonly maxPages: number
  private readonly lowStockThreshold: number
  private readonly amountUnit: "major" | "minor"
  private regionCache: JsonObject[] | null = null

  constructor(options: MedusaHttpUpstreamOptions) {
    const baseUrl = options.baseUrl?.trim().replace(/\/+$/, "")
    const publishableKey = options.publishableKey?.trim()
    if (!baseUrl) throw new TypeError("Medusa baseUrl is required.")
    if (!publishableKey) throw new TypeError("Medusa publishableKey is required.")
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new TypeError("Medusa baseUrl must be an absolute HTTP(S) URL.")
    }

    this.tenant = options.tenant
    this.baseUrl = baseUrl
    this.publishableKey = publishableKey
    this.adminApiKey = options.adminApiKey?.trim() || options.apiKey?.trim() || undefined
    this.timeoutMs = options.timeoutMs ?? 10_000
    this.fetchImpl = options.fetch ?? options.fetchImpl ?? globalThis.fetch
    this.explicitRegionId = options.regionId?.trim() || undefined
    this.regionIds = Object.fromEntries(
      Object.entries(options.regionIds ?? {}).map(([key, value]) => [
        key.trim().toLowerCase(),
        value.trim(),
      ])
    )
    this.regionIdResolver = options.regionIdResolver
    this.regionLookup = options.regionLookup ?? "store"
    this.categorySource = options.categorySource ?? "product_categories"
    this.pageSize = Math.min(100, Math.max(1, options.pageSize ?? 100))
    this.maxPages = Math.max(1, options.maxPages ?? 100)
    this.lowStockThreshold = Math.max(0, options.lowStockThreshold ?? 3)
    this.amountUnit = options.amountUnit ?? "major"

    if (this.regionLookup === "admin" && !this.adminApiKey) {
      throw new TypeError(
        "Medusa adminApiKey (or apiKey) is required when regionLookup is admin."
      )
    }
    if (typeof this.fetchImpl !== "function") {
      throw new TypeError("A fetch implementation is required when global fetch is unavailable.")
    }
  }

  getCapabilities(): Readonly<Record<keyof StorefrontUpstreamEngine, CapabilityStatus>> {
    return this.capabilities
  }

  private resolveMarket(marketId: string): TenantMarketConfig {
    return (
      this.tenant.markets.find((market) => market.id === marketId) ??
      this.tenant.markets[0]!
    )
  }

  private marketForCurrency(currencyCode: string): TenantMarketConfig {
    const normalized = currencyCode.toLowerCase()
    const market = this.tenant.markets.find(
      (candidate) => candidate.currency.toLowerCase() === normalized
    )
    if (!market) {
      throw new PlatformError(
        "BACKEND_UNAVAILABLE",
        `Medusa cart currency "${normalized}" is not configured in tenant markets.`,
        503,
        { provider: "medusa", capability: "cart_mapping", currency: normalized }
      )
    }
    return market
  }

  private countryForMarket(market: TenantMarketConfig): string | undefined {
    return market.countries[0]?.trim().toLowerCase()
  }

  private amount(raw: unknown, currencyCode: string): number | null {
    const value = asNumber(raw)
    if (value === null) return null
    const major =
      this.amountUnit === "minor"
        ? value / 10 ** getCurrencyDecimals(currencyCode)
        : value
    return normalizeMajorCurrencyAmount(major, currencyCode)
  }

  private async request<T = JsonObject>(params: {
    method?: "GET" | "POST" | "DELETE"
    path: string
    query?: Record<string, string | number | undefined>
    body?: JsonObject
    admin?: boolean
    operation: string
  }): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const headers = new Headers({ Accept: "application/json" })
      if (params.admin) {
        headers.set("Authorization", `Bearer ${this.adminApiKey}`)
      } else {
        headers.set("x-publishable-api-key", this.publishableKey)
      }
      if (params.body !== undefined) headers.set("Content-Type", "application/json")
      if (params.query?.locale) headers.set("x-medusa-locale", String(params.query.locale))

      let response: Response
      try {
        response = await this.fetchImpl(
          `${this.baseUrl}${params.path}${compactQuery(params.query ?? {})}`,
          {
            method: params.method ?? "GET",
            headers,
            ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
            signal: controller.signal,
          }
        )
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new PlatformError(
            "BACKEND_UNAVAILABLE",
            "Medusa request timed out.",
            503,
            { provider: "medusa", operation: params.operation, reason: "timeout" }
          )
        }
        throw new PlatformError(
          "BACKEND_UNAVAILABLE",
          "Unable to reach Medusa.",
          503,
          { provider: "medusa", operation: params.operation, reason: "network_error" }
        )
      }

      if (!response.ok) {
        let errorBody: JsonObject = {}
        try {
          errorBody = asObject(await response.json())
        } catch {
          // The upstream status and request ID are still useful without a JSON body.
        }
        this.throwHttpError(response, errorBody, params.operation)
      }

      if (response.status === 204) return {} as T
      try {
        return (await response.json()) as T
      } catch {
        throw new PlatformError(
          "BACKEND_UNAVAILABLE",
          "Medusa returned an invalid JSON response.",
          503,
          { provider: "medusa", operation: params.operation }
        )
      }
    } finally {
      clearTimeout(timer)
    }
  }

  private throwHttpError(
    response: Response,
    body: JsonObject,
    operation: string
  ): never {
    const status = response.status
    const requestId =
      response.headers.get("x-request-id") ??
      response.headers.get("x-medusa-request-id") ??
      asString(body.request_id) ??
      undefined
    const providerCode =
      asString(body.code) ??
      asString(body.type) ??
      asString(asObject(body.error).code) ??
      undefined
    const providerMessage = [
      asString(body.message),
      asString(asObject(body.error).message),
      asString(body.error),
    ]
      .filter((value): value is string => Boolean(value))
      .join(" ")

    const safeDetail = (value: string | null | undefined): string | undefined => {
      if (!value) return undefined
      const redacted = value
        .replaceAll(this.publishableKey, "[redacted]")
        .replaceAll(this.adminApiKey ?? "\0", "[redacted]")
        .slice(0, 160)
      return redacted
    }
    const safeRequestId = safeDetail(requestId)
    const safeProviderCode = safeDetail(providerCode)
    const details: Record<string, unknown> = {
      provider: "medusa",
      operation,
      upstreamStatus: status,
      ...(safeRequestId ? { requestId: safeRequestId } : {}),
      ...(safeProviderCode ? { providerCode: safeProviderCode } : {}),
    }
    const text = `${providerCode ?? ""} ${providerMessage}`.toLowerCase()

    if (status === 401 || status === 403) {
      throw new PlatformError(
        "AUTH_REQUIRED",
        "Medusa rejected the configured server credentials or request authorization.",
        status,
        details
      )
    }
    if (status === 429) {
      const retryAfter = response.headers.get("retry-after")
      throw new PlatformError(
        "RATE_LIMITED",
        "Medusa rate limit exceeded.",
        429,
        { ...details, ...(retryAfter ? { retryAfter } : {}) }
      )
    }
    if (status === 404) {
      const code = /line.item|variant/i.test(operation)
        ? "VARIANT_NOT_FOUND"
        : "PRODUCT_UNAVAILABLE"
      throw new PlatformError(code, "The requested Medusa resource was not found.", 404, details)
    }
    if (status === 409) {
      if (/idempotency/i.test(text)) {
        throw new PlatformError(
          "IDEMPOTENCY_CONFLICT",
          "Medusa rejected a conflicting idempotent request.",
          422,
          details
        )
      }
      if (/price|total.*changed|amount.*mismatch/i.test(text)) {
        throw new PlatformError(
          "PRICE_CHANGED",
          "Medusa reports that the cart price changed.",
          409,
          details
        )
      }
      if (/stock|inventory|insufficient|available quantity|sold out/i.test(text)) {
        throw new PlatformError(
          "INSUFFICIENT_INVENTORY",
          "Medusa reports insufficient inventory.",
          409,
          details
        )
      }
      if (/progress|locked|concurrent/i.test(text)) {
        throw new PlatformError(
          "REQUEST_IN_PROGRESS",
          "Medusa is already processing this cart operation.",
          409,
          details
        )
      }
      throw new PlatformError(
        "PRODUCT_UNAVAILABLE",
        "Medusa rejected the operation due to a conflicting resource state.",
        409,
        details
      )
    }
    if (status === 400 || status === 422) {
      if (/shipping|fulfillment|country|address|region|delivery/i.test(text)) {
        throw new PlatformError(
          "SHIPPING_UNAVAILABLE",
          "Medusa could not fulfill the requested shipping address or method.",
          422,
          details
        )
      }
      if (/stock|inventory|quantity/i.test(text)) {
        throw new PlatformError(
          "INSUFFICIENT_INVENTORY",
          "Medusa rejected the requested item quantity or inventory allocation.",
          409,
          details
        )
      }
      if (/variant|line item|sku/i.test(operation) || /variant|line item|sku/i.test(text)) {
        throw new PlatformError(
          "VARIANT_NOT_FOUND",
          "Medusa rejected the product variant or cart line item.",
          404,
          details
        )
      }
      if (/payment/i.test(text)) {
        throw new PlatformError(
          "PAYMENT_FAILED",
          "Medusa rejected the payment operation.",
          402,
          details
        )
      }
      throw new PlatformError(
        "PRODUCT_UNAVAILABLE",
        "Medusa rejected the request as invalid for the current catalog or cart state.",
        status,
        details
      )
    }

    throw new PlatformError(
      "BACKEND_UNAVAILABLE",
      "Medusa request failed.",
      503,
      details
    )
  }

  private async listAll(
    resource: "products" | "product_categories" | "collections" | "regions",
    params: {
      query?: Record<string, string | number | undefined>
      admin?: boolean
      operation: string
    }
  ): Promise<JsonObject[]> {
    const key = resource === "product_categories" ? "product_categories" : resource
    const httpResource = resource === "product_categories" ? "product-categories" : resource
    const all: JsonObject[] = []
    let offset = 0

    for (let page = 0; page < this.maxPages; page += 1) {
      const data = await this.request<JsonObject>({
        path: params.admin ? `/admin/${httpResource}` : `/store/${httpResource}`,
        query: {
          limit: this.pageSize,
          offset,
          ...(params.query ?? {}),
        },
        ...(params.admin ? { admin: true } : {}),
        operation: params.operation,
      })
      const items = asArray(data[key]).map(asObject)
      all.push(...items)
      const count = asNumber(data.count)
      offset += items.length
      if (items.length === 0) break
      if (count !== null && offset >= count) break
      if (count === null && items.length < this.pageSize) break
      if (page === this.maxPages - 1 && count !== null && offset < count) {
        throw new PlatformError(
          "BACKEND_UNAVAILABLE",
          `Medusa ${resource} pagination exceeded maxPages=${this.maxPages}.`,
          503,
          { provider: "medusa", operation: params.operation, count, fetched: offset }
        )
      }
    }
    return all
  }

  private async resolveRegion(market: TenantMarketConfig, locale: string): Promise<string> {
    const countryCode = this.countryForMarket(market)
    const resolved = this.regionIdResolver
      ? await this.regionIdResolver({
          market,
          marketId: market.id,
          currencyCode: market.currency.toLowerCase(),
          ...(countryCode ? { countryCode } : { countryCode: undefined }),
          locale,
        })
      : undefined
    const configured =
      resolved?.trim() ||
      this.regionIds[market.id] ||
      this.regionIds[market.currency.toLowerCase()] ||
      this.regionIds[this.countryForMarket(market) ?? ""] ||
      this.explicitRegionId

    if (configured) return configured

    if (!this.regionCache) {
      const regions = await this.listAll("regions", {
        admin: this.regionLookup === "admin",
        operation: "regions.list",
        query: this.regionLookup === "store"
          ? { fields: "id,name,currency_code,*countries" }
          : undefined,
      })
      this.regionCache = regions
    }

    const currency = market.currency.toLowerCase()
    const country = this.countryForMarket(market)
    const matchingCurrency = this.regionCache.filter(
      (region) => asString(region.currency_code)?.toLowerCase() === currency
    )
    const byCountry = country
      ? matchingCurrency.find((region) =>
          asArray(region.countries).some(
            (entry) => asString(asObject(entry).iso_2)?.toLowerCase() === country
          )
        )
      : undefined
    const region = byCountry ?? (matchingCurrency.length === 1 ? matchingCurrency[0] : undefined)
    const regionId = asString(region?.id)
    if (!regionId) {
      throw new PlatformError(
        "BACKEND_UNAVAILABLE",
        `No unique Medusa region matches market "${market.id}" and currency "${currency}". Configure regionIdResolver or regionIds.`,
        503,
        { provider: "medusa", capability: "region_resolution", marketId: market.id, currency }
      )
    }
    return regionId
  }

  private categoryFromMedusa(raw: JsonObject, index: number): StorefrontCategoryDTO {
    const metadata = asObject(raw.metadata)
    const coverImage =
      asString(metadataValue(metadata, ["cover_image", "coverImage", "thumbnail"])) ?? null
    const configuredMode = asString(metadataValue(metadata, SALES_MODE_KEYS))
    return {
      id: asString(raw.id) ?? "",
      handle: asString(raw.handle) ?? "",
      title: asString(raw.name) ?? asString(raw.title) ?? "",
      description: asString(raw.description) ?? "",
      coverImage,
      defaultSalesMode: this.validSalesMode(configuredMode) ?? "online_purchase",
      rank: asNumber(raw.rank) ?? index,
    }
  }

  private validSalesMode(value: unknown): SalesMode | null {
    const normalized = asString(value)?.toLowerCase()
    return normalized === "online_purchase" ||
      normalized === "inquiry" ||
      normalized === "waitlist" ||
      normalized === "showcase_only"
      ? normalized
      : null
  }

  async listCategories(params: { locale: string }): Promise<StorefrontCategoryDTO[]> {
    const resource =
      this.categorySource === "collections" ? "collections" : "product_categories"
    const items = await this.listAll(resource, {
      operation: "categories.list",
      query: {
        locale: params.locale,
        ...(this.categorySource === "collections" ? { fields: "id,title,handle,metadata,created_at,updated_at" } : {}),
      },
    })
    return items
      .map((item, index) => this.categoryFromMedusa(item, index))
      .filter((category) => category.id && category.handle)
      .sort((a, b) => a.rank - b.rank)
  }

  async getCategoryByHandle(params: {
    handle: string
    locale: string
  }): Promise<StorefrontCategoryDTO | null> {
    const resource =
      this.categorySource === "collections" ? "collections" : "product_categories"
    const httpResource = resource === "product_categories" ? "product-categories" : resource
    let data: JsonObject
    try {
      data = await this.request<JsonObject>({
        path: `/store/${httpResource}`,
        query: {
          handle: params.handle,
          locale: params.locale,
          limit: 1,
          ...(this.categorySource === "collections"
            ? { fields: "id,title,handle,metadata,created_at,updated_at" }
            : {}),
        },
        operation: "categories.getByHandle",
      })
    } catch (error) {
      if (error instanceof PlatformError && error.statusCode === 404) return null
      throw error
    }
    const first = asArray(data[resource])[0]
    if (!first) return null
    return this.categoryFromMedusa(asObject(first), 0)
  }

  private categoryHandles(product: JsonObject, categories: Map<string, StorefrontCategoryDTO>): string[] {
    if (this.categorySource === "collections") {
      const collection = asObject(product.collection)
      const id = asString(collection.id) ?? asString(product.collection_id)
      const handle =
        asString(collection.handle) ??
        asString(product.collection_handle) ??
        (id ? categories.get(id)?.handle : undefined)
      return handle ? [handle] : []
    }
    return asArray(product.categories)
      .map((entry) => {
        const category = asObject(entry)
        const id = asString(category.id)
        return asString(category.handle) ?? (id ? categories.get(id)?.handle : undefined)
      })
      .filter((handle): handle is string => Boolean(handle))
  }

  private variantFromMedusa(
    raw: JsonObject,
    product: JsonObject,
    currencyCode: string,
    market: TenantMarketConfig
  ): StorefrontVariantDTO {
    const calculatedPrice = asObject(raw.calculated_price)
    const priceCurrency =
      asString(calculatedPrice.currency_code)?.toLowerCase() ?? currencyCode
    if (priceCurrency !== currencyCode && asNumber(calculatedPrice.calculated_amount) !== null) {
      throw new PlatformError(
        "BACKEND_UNAVAILABLE",
        `Medusa returned ${priceCurrency} pricing where ${currencyCode} was requested. Check region configuration.`,
        503,
        { provider: "medusa", capability: "product_pricing", expectedCurrency: currencyCode }
      )
    }

    const price = this.amount(calculatedPrice.calculated_amount, currencyCode)
    const quantity = asNumber(raw.inventory_quantity)
    const manageInventory = asBoolean(raw.manage_inventory) ?? true
    const allowBackorder = asBoolean(raw.allow_backorder) ?? false
    const availableQuantity = manageInventory ? quantity : null
    const inStock = !manageInventory || (quantity ?? 0) > 0
    const inventoryStatus: StorefrontVariantDTO["inventoryStatus"] = !inStock
      ? "out_of_stock"
      : manageInventory && quantity !== null && quantity <= this.lowStockThreshold
        ? "low_stock"
        : "in_stock"
    const taxInclusive =
      asBoolean(calculatedPrice.is_calculated_price_tax_inclusive) ?? market.tax.inclusive

    const productOptions = asArray(product.options).map(asObject)
    const options: Record<string, string> = {}
    for (const entry of asArray(raw.options)) {
      const option = asObject(entry)
      const optionId = asString(option.option_id) ?? asString(option.id)
      const optionTitle =
        asString(productOptions.find((candidate) => asString(candidate.id) === optionId)?.title) ??
        optionId ??
        "Option"
      const value = asString(option.value)
      if (value) options[optionTitle] = value
    }

    return {
      variantId: asString(raw.id) ?? "",
      sku: asString(raw.sku) ?? "",
      title: asString(raw.title) ?? "",
      options,
      price,
      currencyCode,
      taxInclusive,
      availableQuantity,
      inventoryStatus,
      purchasable: price !== null && (inStock || allowBackorder),
    }
  }

  private productFromMedusa(
    raw: JsonObject,
    market: TenantMarketConfig,
    categories: Map<string, StorefrontCategoryDTO>
  ): StorefrontProductDTO {
    const currencyCode = market.currency.toLowerCase()
    const metadata = asObject(raw.metadata)
    const variants = asArray(raw.variants)
      .map((entry) => this.variantFromMedusa(asObject(entry), raw, currencyCode, market))
      .filter((variant) => variant.variantId)
    const prices = variants
      .map((variant) => variant.price)
      .filter((price): price is number => price !== null)
    const minPrice = prices.length ? Math.min(...prices) : null
    const categoryHandles = this.categoryHandles(raw, categories)
    const productMode = this.validSalesMode(
      metadataValue(metadata, SALES_MODE_KEYS)
    )
    const categoryMode = categoryHandles
      .map((handle) => categories.get(handle)?.defaultSalesMode)
      .filter((mode): mode is SalesMode => Boolean(mode))
    const resolved = resolveEffectiveSalesMode({
      productSalesMode: productMode,
      categoryDefaultSalesModels: categoryMode,
      hasValidPrice: minPrice !== null,
    })
    const images = asArray(raw.images)
      .map((entry) => asString(asObject(entry).url))
      .filter((url): url is string => Boolean(url))
    const thumbnail = asString(raw.thumbnail)
    const externalRef =
      asString(raw.external_id) ?? asString(metadata.external_ref) ?? null

    return {
      id: asString(raw.id) ?? "",
      handle: asString(raw.handle) ?? "",
      externalRef,
      title: asString(raw.title) ?? "",
      description: asString(raw.description) ?? "",
      thumbnail,
      images: [...new Set([...(thumbnail ? [thumbnail] : []), ...images])],
      categoryHandles,
      salesMode: resolved.effectiveMode,
      allowedActions: resolved.allowedActions,
      currencyCode,
      taxInclusive: variants[0]?.taxInclusive ?? market.tax.inclusive,
      minPrice,
      variants,
    }
  }

  private async categoryMap(locale: string): Promise<Map<string, StorefrontCategoryDTO>> {
    const categories = await this.listCategories({ locale })
    const byIdOrHandle = new Map<string, StorefrontCategoryDTO>()
    for (const category of categories) {
      byIdOrHandle.set(category.id, category)
      byIdOrHandle.set(category.handle, category)
    }
    return byIdOrHandle
  }

  private async productQuery(
    marketId: string,
    locale: string,
    extra: Record<string, string | number | undefined> = {}
  ): Promise<Record<string, string | number | undefined>> {
    const market = this.resolveMarket(marketId)
    const regionId = await this.resolveRegion(market, locale)
    return {
      region_id: regionId,
      country_code: this.countryForMarket(market),
      locale,
      fields: PRODUCT_FIELDS,
      ...extra,
    }
  }

  async listProducts(params: {
    marketId: string
    locale: string
    categoryHandle?: string
  }): Promise<StorefrontProductDTO[]> {
    const market = this.resolveMarket(params.marketId)
    let categoryFilter: Record<string, string> = {}
    if (params.categoryHandle) {
      const category = await this.getCategoryByHandle({
        handle: params.categoryHandle,
        locale: params.locale,
      })
      if (!category) return []
      categoryFilter =
        this.categorySource === "collections"
          ? { collection_id: category.id }
          : { category_id: category.id }
    }

    const query = await this.productQuery(market.id, params.locale, categoryFilter)
    const products = await this.listAll("products", {
      operation: "products.list",
      query,
    })
    const categories = await this.categoryContextIfNeeded(products, params.locale)
    return products
      .map((product) => this.productFromMedusa(product, market, categories))
      .filter((product) => product.id && product.handle)
  }

  private async categoryContextIfNeeded(
    products: JsonObject[],
    locale: string
  ): Promise<Map<string, StorefrontCategoryDTO>> {
    let needed = false
    for (const product of products) {
      const metadata = asObject(product.metadata)
      if (!this.validSalesMode(metadataValue(metadata, SALES_MODE_KEYS))) needed = true
      const relations = this.categorySource === "collections"
        ? [product.collection ?? { id: product.collection_id }]
        : asArray(product.categories)
      if (relations.some((entry) => {
        const relation = asObject(entry)
        return !asString(relation.handle) && Boolean(asString(relation.id))
      })) {
        needed = true
      }
    }
    return needed ? this.categoryMap(locale) : new Map()
  }

  async getProductByHandle(params: {
    handle: string
    marketId: string
    locale: string
  }): Promise<StorefrontProductDTO | null> {
    const market = this.resolveMarket(params.marketId)
    const query = await this.productQuery(market.id, params.locale, {
      handle: params.handle,
      limit: 1,
    })
    let data: JsonObject
    try {
      data = await this.request<JsonObject>({
        path: "/store/products",
        query,
        operation: "products.getByHandle",
      })
    } catch (error) {
      if (error instanceof PlatformError && error.statusCode === 404) return null
      throw error
    }
    const first = asArray(data.products)[0]
    if (!first) return null
    const raw = asObject(first)
    const categories = await this.categoryContextIfNeeded([raw], params.locale)
    return this.productFromMedusa(raw, market, categories)
  }

  private cartFromMedusa(raw: JsonObject, localeHint?: string): StorefrontCartDTO {
    const currencyCode = asString(raw.currency_code)?.toLowerCase()
    if (!currencyCode) {
      throw new PlatformError(
        "BACKEND_UNAVAILABLE",
        "Medusa cart response is missing currency_code.",
        503,
        { provider: "medusa", capability: "cart_mapping" }
      )
    }
    const metadata = asObject(raw.metadata)
    const configuredMarketId = asString(metadata.exportshop_market_id)
    const market = configuredMarketId
      ? this.resolveMarket(configuredMarketId)
      : this.marketForCurrency(currencyCode)
    const shippingAddress = addressFromMedusa(raw.shipping_address)
    const billingAddress = addressFromMedusa(raw.billing_address)
    const items = asArray(raw.items)
      .map((entry) => this.cartLineFromMedusa(asObject(entry), currencyCode))
      .filter((item) => item.id)
    const shippingMethods = asArray(raw.shipping_methods).map(asObject)
    const selectedShipping = shippingMethods[0]
    // Cart/line tax inclusivity can differ after promotion/tax calculations.
    // The tenant market remains the storefront's display contract for this DTO field.
    const taxInclusive = market.tax.inclusive

    return {
      id: asString(raw.id) ?? "",
      marketId: market.id,
      locale: asString(raw.locale) ?? localeHint ?? this.tenant.locales[0] ?? "en",
      currencyCode,
      taxInclusive,
      email: asString(raw.email)?.toLowerCase() ?? null,
      shippingAddress,
      billingAddress,
      billingSameAsShipping: addressesMatch(shippingAddress, billingAddress),
      marketingOptIn: asBoolean(metadata.marketing_opt_in) ?? false,
      shippingOptionId: asString(selectedShipping?.shipping_option_id),
      shippingTotal: this.amount(raw.shipping_total, currencyCode) ?? 0,
      taxTotal: this.amount(raw.tax_total, currencyCode) ?? 0,
      discountTotal: this.amount(raw.discount_total, currencyCode) ?? 0,
      itemSubtotal: this.amount(raw.item_subtotal, currencyCode) ?? 0,
      total: this.amount(raw.total, currencyCode) ?? 0,
      items,
      // Medusa payment sessions do not expose our clientSecret contract. Never invent one.
      activePaymentSession: null,
      completedOrderId:
        asString(raw.order_id) ??
        asString(raw.completed_order_id) ??
        asString(asObject(raw.order).id),
    }
  }

  private cartLineFromMedusa(raw: JsonObject, currencyCode: string): StorefrontCartLineDTO {
    const variant = asObject(raw.variant)
    const product = asObject(raw.product)
    const unitPrice = this.amount(raw.unit_price, currencyCode) ?? 0
    const quantity = asNumber(raw.quantity) ?? 0
    return {
      id: asString(raw.id) ?? "",
      productId: asString(raw.product_id) ?? asString(product.id) ?? "",
      productHandle:
        asString(raw.product_handle) ?? asString(product.handle) ?? "",
      variantId: asString(raw.variant_id) ?? asString(variant.id) ?? "",
      sku: asString(raw.variant_sku) ?? asString(variant.sku) ?? "",
      title: asString(raw.product_title) ?? asString(raw.title) ?? asString(product.title) ?? "",
      variantTitle:
        asString(raw.variant_title) ?? asString(variant.title) ?? asString(raw.title) ?? "",
      quantity,
      unitPrice,
      subtotal:
        this.amount(raw.subtotal, currencyCode) ??
        normalizeMajorCurrencyAmount(unitPrice * quantity, currencyCode),
    }
  }

  private async fetchCartRaw(cartId: string): Promise<JsonObject | null> {
    try {
      const data = await this.request<JsonObject>({
        path: `/store/carts/${encodeURIComponent(cartId)}`,
        query: { fields: CART_FIELDS },
        operation: "carts.get",
      })
      return asObject(data.cart)
    } catch (error) {
      if (error instanceof PlatformError && error.statusCode === 404) return null
      throw error
    }
  }

  async getCart(cartId: string): Promise<StorefrontCartDTO | null> {
    const raw = await this.fetchCartRaw(cartId)
    if (!raw || asString(raw.completed_at)) return null
    return this.cartFromMedusa(raw)
  }

  async createCart(params: {
    marketId: string
    locale: string
  }): Promise<StorefrontCartDTO> {
    const market = this.resolveMarket(params.marketId)
    const regionId = await this.resolveRegion(market, params.locale)
    const data = await this.request<JsonObject>({
      method: "POST",
      path: "/store/carts",
      query: { locale: params.locale },
      body: {
        region_id: regionId,
        currency_code: market.currency.toLowerCase(),
        locale: params.locale,
        metadata: { exportshop_market_id: market.id },
      },
      operation: "carts.create",
    })
    return this.cartFromMedusa(asObject(data.cart), params.locale)
  }

  private async mutateCart(params: {
    cartId: string
    path: string
    method?: "POST" | "DELETE"
    body?: JsonObject
    operation: string
    unwrapParent?: boolean
  }): Promise<StorefrontCartDTO> {
    const data = await this.request<JsonObject>({
      method: params.method ?? "POST",
      path: params.path,
      query: { fields: CART_FIELDS },
      ...(params.body !== undefined ? { body: params.body } : {}),
      operation: params.operation,
    })
    const cart = asObject(data.cart)
    const parent = asObject(data.parent)
    const parentCart = asObject(parent.cart)
    const raw =
      Object.keys(cart).length > 0
        ? cart
        : Object.keys(parentCart).length > 0
          ? parentCart
          : params.unwrapParent
            ? parent
            : {}
    if (!asString(raw.id)) {
      throw new PlatformError(
        "BACKEND_UNAVAILABLE",
        "Medusa cart response did not contain a cart.",
        503,
        { provider: "medusa", operation: params.operation }
      )
    }
    return this.cartFromMedusa(raw)
  }

  async addCartItem(params: {
    cartId: string
    variantId: string
    quantity: number
  }): Promise<StorefrontCartDTO> {
    return this.mutateCart({
      cartId: params.cartId,
      path: `/store/carts/${encodeURIComponent(params.cartId)}/line-items`,
      body: { variant_id: params.variantId, quantity: params.quantity },
      operation: "carts.addLineItem",
    })
  }

  async setCartItemQuantity(params: {
    cartId: string
    lineId: string
    quantity: number
  }): Promise<StorefrontCartDTO> {
    return this.mutateCart({
      cartId: params.cartId,
      path: `/store/carts/${encodeURIComponent(params.cartId)}/line-items/${encodeURIComponent(params.lineId)}`,
      body: { quantity: params.quantity },
      operation: "carts.updateLineItem",
    })
  }

  async removeCartItem(params: {
    cartId: string
    lineId: string
  }): Promise<StorefrontCartDTO> {
    return this.mutateCart({
      cartId: params.cartId,
      path: `/store/carts/${encodeURIComponent(params.cartId)}/line-items/${encodeURIComponent(params.lineId)}`,
      method: "DELETE",
      operation: "carts.removeLineItem",
      unwrapParent: true,
    })
  }

  async setCheckoutAddresses(params: {
    cartId: string
    email: string
    shippingAddress: StorefrontAddressInput
    billingSameAsShipping?: boolean
    billingAddress?: StorefrontAddressInput
    marketingOptIn?: boolean
  }): Promise<StorefrontCartDTO> {
    const sameAsShipping = params.billingSameAsShipping !== false
    const billing = sameAsShipping
      ? params.shippingAddress
      : (params.billingAddress ?? params.shippingAddress)
    // Medusa's update-cart replaces metadata. Merge the market marker before saving consent.
    const existing = await this.fetchCartRaw(params.cartId)
    if (!existing || asString(existing.completed_at)) {
      throw new PlatformError("PRODUCT_UNAVAILABLE", "Active cart not found.", 404, {
        provider: "medusa",
        capability: "checkout_addresses",
      })
    }
    const existingCart = this.cartFromMedusa(existing)
    const market = this.resolveMarket(existingCart.marketId)
    const shipCountry = params.shippingAddress.countryCode.trim().toLowerCase()
    if (!market.countries.map((country) => country.toLowerCase()).includes(shipCountry)) {
      throw new PlatformError(
        "SHIPPING_UNAVAILABLE",
        `Country "${shipCountry.toUpperCase()}" is not served in market "${market.id}".`,
        422,
        { provider: "medusa", capability: "checkout_addresses", marketId: market.id }
      )
    }
    const strictOptIn = requiresExplicitMarketingOptIn(
      shipCountry,
      this.tenant.compliance?.explicitMarketingOptInCountries
    )
    const optedIn = strictOptIn
      ? params.marketingOptIn === true
      : Boolean(params.marketingOptIn)
    const metadata = {
      ...asObject(existing.metadata),
      marketing_opt_in: optedIn,
    }
    return this.mutateCart({
      cartId: params.cartId,
      path: `/store/carts/${encodeURIComponent(params.cartId)}`,
      body: {
        email: params.email.trim().toLowerCase(),
        shipping_address: addressToMedusa(params.shippingAddress),
        billing_address: addressToMedusa(billing),
        metadata,
      },
      operation: "carts.setCheckoutAddresses",
    })
  }

  async setShippingMethod(params: {
    cartId: string
    shippingOptionId: string
  }): Promise<StorefrontCartDTO> {
    return this.mutateCart({
      cartId: params.cartId,
      path: `/store/carts/${encodeURIComponent(params.cartId)}/shipping-methods`,
      body: { option_id: params.shippingOptionId },
      operation: "carts.setShippingMethod",
    })
  }

  private unsupported(method: keyof StorefrontUpstreamEngine, nextTask: string): never {
    throw new PlatformError(
      "BACKEND_UNAVAILABLE",
      `MedusaHttpUpstreamEngine does not support ${method} yet. Required module/workflow: ${nextTask}.`,
      503,
      { provider: "medusa", capability: method, supported: false, nextTask }
    )
  }

  async createOrReusePaymentSession(_params: {
    cartId: string
    providerId: string
  }): Promise<StorefrontCartDTO> {
    return this.unsupported("createOrReusePaymentSession", "T-203")
  }

  async completeCheckout(_params: {
    cartId: string
    paymentRef?: string
    customerId?: string | null
  }): Promise<StorefrontOrderDTO> {
    return this.unsupported("completeCheckout", "T-203")
  }

  async getOrder(_orderId: string): Promise<StorefrontOrderDTO | null> {
    return this.unsupported("getOrder", "T-203/T-403")
  }

  async submitReturnRequest(_params: {
    orderId: string
    lineId: string
    quantity: number
    reason: string
  }): Promise<{ returnRequest: StorefrontReturnDTO; reusedExisting: boolean }> {
    return this.unsupported("submitReturnRequest", "T-403")
  }

  async submitWaitlist(_params: {
    productHandle: string
    variantId: string
    email: string
    locale: string
  }): Promise<{ id: string; alreadyRegistered: boolean }> {
    return this.unsupported("submitWaitlist", "T-501")
  }

  async submitInquiry(_params: {
    productHandle: string
    variantId: string
    channel: "email" | "whatsapp" | "wechat"
    contact: string
    locale: string
    pageUrl: string
  }): Promise<{
    id: string
    summaryText: string
    redirectUrl: string
    mergedExisting: boolean
  }> {
    return this.unsupported("submitInquiry", "T-501")
  }

  async requestEmailOtp(_params: {
    email: string
    locale: string
    purpose: "login" | "guest_order_lookup"
    orderId?: string
  }): Promise<{ challengeId: string; expiresAt: number }> {
    return this.unsupported("requestEmailOtp", "T-503 or account module")
  }

  async verifyEmailOtp(_params: {
    challengeId: string
    code: string
    countryCode?: string
    marketingOptIn?: boolean
    attemptId?: string
  }): Promise<
    | {
        purpose: "login"
        customer: {
          id: string
          email: string
          emailVerified: boolean
          authProviders: string[]
          marketingOptIn: boolean
        }
        claimedOrderIds: string[]
      }
    | { purpose: "guest_order_lookup"; orderId: string; email: string }
  > {
    return this.unsupported("verifyEmailOtp", "T-503 or account module")
  }

  async authenticateVerifiedOAuthOrHostSso(_params: {
    email: string
    provider: "google" | "apple" | "host_sso"
    externalUserId?: string
    countryCode?: string
    marketingOptIn?: boolean
  }): Promise<{
    customer: {
      id: string
      email: string
      emailVerified: boolean
      authProviders: string[]
      marketingOptIn: boolean
    }
    claimedOrderIds: string[]
  }> {
    return this.unsupported("authenticateVerifiedOAuthOrHostSso", "account module")
  }

  async registerUnverifiedCustomer(_params: {
    email: string
    countryCode?: string
    marketingOptIn?: boolean
  }): Promise<{
    id: string
    email: string
    emailVerified: boolean
    authProviders: string[]
    marketingOptIn: boolean
  }> {
    return this.unsupported("registerUnverifiedCustomer", "account module")
  }

  async claimGuestOrders(_customerId: string): Promise<{ claimedOrderIds: string[] }> {
    return this.unsupported("claimGuestOrders", "account module")
  }

  async getCustomerProfile(_customerId: string): Promise<{
    id: string
    email: string
    emailVerified: boolean
    authProviders: string[]
    marketingOptIn: boolean
    orders: StorefrontOrderDTO[]
  } | null> {
    return this.unsupported("getCustomerProfile", "account module")
  }
}
