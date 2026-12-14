import { CommerceApiError, isCommerceErrorCode, normalizeCommerceError } from "./errors.js"
import {
  createAction,
  serializeActionParameters,
  type IdempotentAction,
} from "./idempotency.js"
import type {
  CartDTO,
  CheckoutAddressInput,
  CompleteCheckoutInput,
  CustomerDTO,
  InquiryInput,
  MarketResponse,
  OrderDTO,
  OtpChallenge,
  OtpVerification,
  PaymentSessionHostInfo,
  ProductDTO,
  ReturnDTO,
  ReturnInput,
  WaitlistInput,
} from "./types.js"

export interface CommerceClientOptions {
  /** Same-origin BFF prefix, default "/api/commerce". */
  basePath?: string
  /** Injectable fetch for tests, SSR adapters, or instrumentation. */
  fetch?: typeof fetch
  /** Included in catalog queries when supplied. Add-to-cart also validates the transaction market. */
  marketId?: string
  locale?: string
  headers?: HeadersInit
}

export interface RequestOptions {
  signal?: AbortSignal
}

export interface MutationOptions extends RequestOptions {
  /** Reuse the same action/key for a retry of the same logical operation. */
  action?: IdempotentAction
}

export interface RetryOptions {
  /** Total attempts including the first. Defaults to 2. */
  maxAttempts?: number
  /** Delay before each retry; defaults to 0. */
  delayMs?: number
  shouldRetry?: (error: CommerceApiError, attempt: number) => boolean | Promise<boolean>
  onRetry?: (error: CommerceApiError, attempt: number) => void
}

export interface ProductListQuery {
  category?: string
  marketId?: string
  locale?: string
}

export interface ShippingOptionInput {
  shippingOptionId: string
}

type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE"

interface ErrorPayload {
  code?: unknown
  error?: unknown
  message?: unknown
  details?: unknown
}

function normalizeBasePath(basePath: string): string {
  const trimmed = basePath.trim()
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    throw new Error("storefront-kit basePath must be a same-origin absolute path such as /api/commerce")
  }
  return trimmed.replace(/\/+$/, "") || "/api/commerce"
}

function isMutation(method: HttpMethod): boolean {
  return method !== "GET"
}

function errorFromPayload(status: number, payload: unknown): CommerceApiError {
  const record = payload && typeof payload === "object" ? (payload as ErrorPayload) : {}
  const fallbackCode =
    status === 401
      ? "AUTH_REQUIRED"
      : status === 429
        ? "RATE_LIMITED"
        : status === 404
          ? "PRODUCT_UNAVAILABLE"
          : status === 409
            ? "REQUEST_IN_PROGRESS"
            : status >= 500
              ? "BACKEND_UNAVAILABLE"
              : "BACKEND_UNAVAILABLE"
  const code = isCommerceErrorCode(record.code) ? record.code : fallbackCode
  const message =
    (typeof record.error === "string" && record.error) ||
    (typeof record.message === "string" && record.message) ||
    `Commerce request failed with status ${status}.`
  const details =
    record.details && typeof record.details === "object" && !Array.isArray(record.details)
      ? (record.details as Record<string, unknown>)
      : undefined
  return new CommerceApiError(code, message, status, details)
}

export class CommerceClient {
  readonly basePath: string
  private readonly fetchImpl: typeof fetch
  private readonly defaultHeaders: HeadersInit
  private readonly defaultMarketId?: string
  private readonly defaultLocale?: string
  private readonly currentActions = new Map<string, IdempotentAction>()

  constructor(options: CommerceClientOptions = {}) {
    this.basePath = normalizeBasePath(options.basePath ?? "/api/commerce")
    const fetchImpl = options.fetch ?? globalThis.fetch
    if (typeof fetchImpl !== "function") {
      throw new Error("A fetch implementation is required for CommerceClient")
    }
    this.fetchImpl = fetchImpl.bind(globalThis)
    this.defaultHeaders = options.headers ?? {}
    if (options.marketId !== undefined) this.defaultMarketId = options.marketId
    if (options.locale !== undefined) this.defaultLocale = options.locale
  }

  /** Always starts a new buyer action and generates a fresh UUID key. */
  beginAction<T>(scope: string, parameters: T): IdempotentAction<T> {
    return createAction(scope, parameters)
  }

  /**
   * Returns the current action for a scope when its parameters are unchanged.
   * Changed parameters rotate to a new UUID; successful actions can be cleared
   * with `completeAction` so a later intentional submission starts fresh.
   */
  actionFor<T>(scope: string, parameters: T): IdempotentAction<T> {
    const signature = serializeActionParameters(parameters)
    const storageKey = `${scope}\u0000${signature}`
    const existing = this.currentActions.get(storageKey)
    if (existing) return existing as IdempotentAction<T>
    const action = createAction(scope, parameters)
    this.currentActions.set(storageKey, action)
    return action
  }

  completeAction(action: IdempotentAction): void {
    this.currentActions.delete(`${action.scope}\u0000${action.signature}`)
  }

  /**
   * Bounded retry wrapper. Every attempt receives the exact same action object,
   * so its Idempotency-Key never changes. Non-retryable errors fail immediately.
   * Unknown write outcomes should still be reconciled by order/payment status
   * before any new intentional action.
   */
  async retry<T>(
    action: IdempotentAction,
    operation: (action: IdempotentAction) => Promise<T>,
    options: RetryOptions = {}
  ): Promise<T> {
    const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 2))
    const delayMs = Math.max(0, options.delayMs ?? 0)
    let attempt = 1

    while (true) {
      try {
        return await operation(action)
      } catch (errorValue) {
        const error = normalizeCommerceError(errorValue)
        if (attempt >= maxAttempts) throw error
        const shouldRetry = options.shouldRetry
          ? await options.shouldRetry(error, attempt)
          : error.retryable
        if (!shouldRetry) throw error
        options.onRetry?.(error, attempt)
        if (delayMs > 0) {
          await new Promise<void>((resolve) => globalThis.setTimeout(resolve, delayMs))
        }
        attempt += 1
      }
    }
  }

  async request<T>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    options: RequestOptions & { action?: IdempotentAction } = {}
  ): Promise<T> {
    if (isMutation(method) && !options.action?.key) {
      throw new CommerceApiError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "Write requests require a CommerceClient action with an Idempotency-Key."
      )
    }

    const headers = new Headers(this.defaultHeaders)
    headers.set("Accept", "application/json")
    if (body !== undefined) headers.set("Content-Type", "application/json")
    if (options.action && isMutation(method)) {
      headers.set("Idempotency-Key", options.action.key)
    }

    let response: Response
    try {
      response = await this.fetchImpl(`${this.basePath}${path}`, {
        method,
        credentials: "same-origin",
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(options.signal ? { signal: options.signal } : {}),
      })
    } catch (error) {
      throw normalizeCommerceError(error)
    }

    const text = await response.text()
    let payload: unknown = null
    if (text.trim()) {
      try {
        payload = JSON.parse(text)
      } catch {
        if (!response.ok) {
          throw new CommerceApiError(
            "BACKEND_UNAVAILABLE",
            `Commerce service returned non-JSON response (${response.status}).`,
            response.status
          )
        }
        return text as T
      }
    }

    const payloadRecord =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {}
    const containsBusinessError =
      payloadRecord.error !== undefined && isCommerceErrorCode(payloadRecord.code)
    if (!response.ok || containsBusinessError) {
      throw errorFromPayload(response.status, payload)
    }
    return payload as T
  }

  private query(params: Record<string, string | undefined>): string {
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value) search.set(key, value)
    }
    const serialized = search.toString()
    return serialized ? `?${serialized}` : ""
  }

  getMarket(options: RequestOptions = {}): Promise<MarketResponse> {
    return this.request<MarketResponse>("GET", "/market", undefined, options)
  }

  switchMarket(
    input: { marketId?: string; locale?: string },
    options?: MutationOptions
  ): Promise<{ market: MarketResponse["market"]; locale: string }> {
    const action = options?.action ?? this.beginAction("market.switch", input)
    return this.request("POST", "/market", input, { ...options, action })
  }

  listProducts(query: ProductListQuery = {}, options: RequestOptions = {}): Promise<{
    products: ProductDTO[]
    marketId: string
    locale: string
  }> {
    return this.request(
      "GET",
      `/catalog/products${this.query({
        market: query.marketId ?? this.defaultMarketId,
        locale: query.locale ?? this.defaultLocale,
        category: query.category,
      })}`,
      undefined,
      options
    )
  }

  getProduct(
    handle: string,
    query: Omit<ProductListQuery, "category"> = {},
    options: RequestOptions = {}
  ): Promise<{ product: ProductDTO; marketId: string; locale: string }> {
    return this.request(
      "GET",
      `/catalog/products/${encodeURIComponent(handle)}${this.query({
        market: query.marketId ?? this.defaultMarketId,
        locale: query.locale ?? this.defaultLocale,
      })}`,
      undefined,
      options
    )
  }

  getCart(options: RequestOptions = {}): Promise<{ cart: CartDTO | null }> {
    return this.request("GET", "/cart", undefined, options)
  }

  createCart(
    input: { marketId?: string; locale?: string; reset?: boolean } = {},
    options?: MutationOptions
  ): Promise<{ cart: CartDTO }> {
    const action = options?.action ?? this.beginAction("cart.create", input)
    return this.request("POST", "/cart", input, { ...options, action })
  }

  addCartItem(
    input: { variantId: string; quantity: number; marketId?: string; locale?: string },
    options?: MutationOptions
  ): Promise<{ cart: CartDTO }> {
    const action = options?.action ?? this.beginAction("cart.add_item", input)
    return this.request("POST", "/cart/items", input, { ...options, action })
  }

  setCartItemQuantity(
    lineId: string,
    quantity: number,
    options?: MutationOptions
  ): Promise<{ cart: CartDTO }> {
    const input = { quantity }
    const action = options?.action ?? this.beginAction("cart.set_quantity", { lineId, quantity })
    return this.request("PATCH", `/cart/items/${encodeURIComponent(lineId)}`, input, {
      ...options,
      action,
    })
  }

  removeCartItem(lineId: string, options?: MutationOptions): Promise<{ cart: CartDTO }> {
    const input = { lineId }
    const action = options?.action ?? this.beginAction("cart.remove_item", input)
    return this.request("DELETE", `/cart/items/${encodeURIComponent(lineId)}`, {}, {
      ...options,
      action,
    })
  }

  setCheckoutAddresses(
    input: CheckoutAddressInput,
    options?: MutationOptions
  ): Promise<{ cart: CartDTO }> {
    const action = options?.action ?? this.beginAction("checkout.addresses", input)
    return this.request("POST", "/checkout/address", input, { ...options, action })
  }

  setShippingMethod(
    input: ShippingOptionInput,
    options?: MutationOptions
  ): Promise<{ cart: CartDTO }> {
    const action = options?.action ?? this.beginAction("checkout.shipping", input)
    return this.request("POST", "/checkout/shipping", input, { ...options, action })
  }

  createPaymentSession(
    providerId: string,
    options?: MutationOptions
  ): Promise<PaymentSessionHostInfo> {
    const input = { providerId }
    const action = options?.action ?? this.beginAction("checkout.payment_session", input)
    return this.request("POST", "/checkout/payment-session", input, { ...options, action })
  }

  completeCheckout(
    input: CompleteCheckoutInput = {},
    options?: MutationOptions
  ): Promise<{ order: OrderDTO }> {
    const action = options?.action ?? this.beginAction("checkout.complete", input)
    return this.request("POST", "/checkout/complete", input, { ...options, action })
  }

  getOrder(orderId: string, options: RequestOptions = {}): Promise<{ order: OrderDTO }> {
    return this.request("GET", `/orders/${encodeURIComponent(orderId)}`, undefined, options)
  }

  requestGuestOrderOtp(
    input: { email: string; orderId: string },
    options?: MutationOptions
  ): Promise<OtpChallenge> {
    const action = options?.action ?? this.beginAction("orders.guest_otp_request", input)
    return this.request("POST", "/orders/guest-lookup/request-otp", input, { ...options, action })
  }

  verifyGuestOrderOtp(
    input: { challengeId: string; code: string },
    options?: MutationOptions
  ): Promise<{ order: OrderDTO }> {
    const action = options?.action ?? this.beginAction("orders.guest_otp_verify", input)
    return this.request("POST", "/orders/guest-lookup/verify", input, { ...options, action })
  }

  getAccount(options: RequestOptions = {}): Promise<{ customer: CustomerDTO | null }> {
    return this.request("GET", "/account/me", undefined, options)
  }

  requestAccountOtp(
    input: { email: string },
    options?: MutationOptions
  ): Promise<OtpChallenge> {
    const action = options?.action ?? this.beginAction("account.otp_request", input)
    return this.request("POST", "/account/otp/request", input, { ...options, action })
  }

  verifyAccountOtp(
    input: {
      challengeId: string
      code: string
      countryCode?: string
      marketingOptIn?: boolean
    },
    options?: MutationOptions
  ): Promise<{ customer: CustomerDTO; claimedOrderIds: string[] }> {
    const action = options?.action ?? this.beginAction("account.otp_verify", input)
    return this.request("POST", "/account/otp/verify", input, { ...options, action })
  }

  logout(options?: MutationOptions): Promise<{ ok: true }> {
    const input = {}
    const action = options?.action ?? this.beginAction("account.logout", input)
    return this.request("POST", "/account/logout", input, { ...options, action })
  }

  submitReturn(input: ReturnInput, options?: MutationOptions): Promise<{
    returnRequest: ReturnDTO
    reusedExisting: boolean
  }> {
    const action = options?.action ?? this.beginAction("returns.create", input)
    return this.request("POST", "/returns", input, { ...options, action })
  }

  submitWaitlist(input: WaitlistInput, options?: MutationOptions): Promise<{
    id: string
    alreadyRegistered: boolean
  }> {
    const action = options?.action ?? this.beginAction("waitlist.register", input)
    return this.request("POST", "/waitlist", input, { ...options, action })
  }

  submitInquiry(input: InquiryInput, options?: MutationOptions): Promise<{
    id: string
    summaryText: string
    redirectUrl: string
    mergedExisting: boolean
  }> {
    const action = options?.action ?? this.beginAction("inquiry.submit", input)
    return this.request("POST", "/inquiry", input, { ...options, action })
  }

  /** Useful for custom host flows; all mutations still require an action. */
  rawRequest<T>(
    method: HttpMethod,
    path: string,
    body?: unknown,
    options: RequestOptions & { action?: IdempotentAction } = {}
  ): Promise<T> {
    return this.request(method, path, body, options)
  }
}

export function createCommerceClient(options: CommerceClientOptions = {}): CommerceClient {
  return new CommerceClient(options)
}

/** Standalone UUID action factory for host-managed retry flows. */
export function beginAction<T>(scope: string, parameters: T): IdempotentAction<T> {
  return createAction(scope, parameters)
}

export type { IdempotentAction, OtpVerification }
