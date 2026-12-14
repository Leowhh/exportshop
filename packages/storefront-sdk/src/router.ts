import {
  PlatformError,
  RequestIdempotencyCoordinator,
} from "@exportshop/commerce-core"
import {
  assertValidTenantConfig,
  requiresExplicitMarketingOptIn,
  type InquiryChannel,
  type TenantConfig,
} from "@exportshop/tenant-config"
import {
  StorefrontCookieManager,
  createPlatformAttemptReference,
  isSameOriginMutatingRequest,
} from "./cookies.js"
import { DemoAtelierUpstreamEngine } from "./demo-upstream.js"
import { SlidingWindowRateLimiter } from "./rate-limit.js"
import type { HostBridgedUser, StorefrontUpstreamEngine } from "./types.js"

export interface StorefrontSdkOptions {
  tenant: TenantConfig
  cookieSecret: string
  /** Route namespace prefix; defaults to "/api/commerce" to avoid host route collisions */
  basePath?: string
  secureCookies?: boolean
  upstream?: StorefrontUpstreamEngine
  idempotency?: RequestIdempotencyCoordinator
  rateLimiter?: SlidingWindowRateLimiter
  /**
   * Optional Trusted Host Standalone Site SSO Bridge:
   * if the host site already has its own authentication (NextAuth, Clerk, Supabase, etc.),
   * returning `{ email, externalUserId }` silently maps the buyer to a verified Customer!
   */
  resolveHostUser?: (req: Request) => Promise<HostBridgedUser | null>
  /**
   * Verifies an OAuth authorization code/token with the provider or a trusted
   * server-side identity broker. The returned email must already be verified.
   * There is intentionally no body-email fallback: an unconfigured provider
   * fails closed with 503 BACKEND_UNAVAILABLE.
   */
  verifyOAuthIdentity?: (input: {
    provider: "google" | "apple"
    credential: string
    redirectUri?: string
    request: Request
  }) => Promise<{ email: string; externalUserId: string; emailVerified: true }>
}

export interface StorefrontSdkInstance {
  readonly basePath: string
  readonly tenant: TenantConfig
  readonly upstream: StorefrontUpstreamEngine
  handle(request: Request): Promise<Response>
}

function jsonResponse(
  body: unknown,
  status = 200,
  options: {
    cacheControl?: string
    setCookies?: string[]
    extraHeaders?: Record<string, string>
  } = {}
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": options.cacheControl ?? "private, no-store",
    ...(options.extraHeaders ?? {}),
  })
  for (const cookie of options.setCookies ?? []) {
    headers.append("Set-Cookie", cookie)
  }
  return new Response(JSON.stringify(body), { status, headers })
}

async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text()
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    throw new PlatformError("IDEMPOTENCY_CONFLICT", "Malformed JSON request body.", 400)
  }
}

export function createStorefrontSdk(options: StorefrontSdkOptions): StorefrontSdkInstance {
  assertValidTenantConfig(options.tenant)

  const basePath = (options.basePath ?? "/api/commerce").replace(/\/+$/, "")
  const cookies = new StorefrontCookieManager({
    secret: options.cookieSecret,
    secure: options.secureCookies,
  })
  const upstream = options.upstream ?? new DemoAtelierUpstreamEngine(options.tenant)
  const idempotency = options.idempotency ?? new RequestIdempotencyCoordinator()
  const rateLimiter = options.rateLimiter ?? new SlidingWindowRateLimiter(30, 60_000)

  function detectMarketAndLocale(req: Request): { marketId: string; locale: string } {
    const saved = cookies.readMarketPreference(req)
    const defaultLocale = options.tenant.locales[0] ?? "en"
    const defaultMarket = options.tenant.markets[0]!

    let marketId = defaultMarket.id
    if (saved?.marketId && options.tenant.markets.some((m) => m.id === saved.marketId)) {
      marketId = saved.marketId
    } else {
      const geoCountry = (
        req.headers.get("x-vercel-ip-country") ??
        req.headers.get("cf-ipcountry") ??
        ""
      )
        .trim()
        .toLowerCase()
      if (geoCountry) {
        const matched = options.tenant.markets.find((m) =>
          m.countries.some((c) => c.toLowerCase() === geoCountry)
        )
        if (matched) marketId = matched.id
      }
    }

    let locale = defaultLocale
    if (saved?.locale && options.tenant.locales.includes(saved.locale)) {
      locale = saved.locale
    }

    return { marketId, locale }
  }

  async function resolveAuthenticatedCustomerId(req: Request): Promise<string | null> {
    const cookieCustomerId = cookies.readSessionCustomerId(req)
    if (cookieCustomerId) return cookieCustomerId

    if (options.tenant.auth.allowHostSsoBridge && options.resolveHostUser) {
      const bridged = await options.resolveHostUser(req)
      if (bridged?.email && bridged?.externalUserId) {
        const linked = await upstream.authenticateVerifiedOAuthOrHostSso({
          email: bridged.email,
          provider: "host_sso",
          externalUserId: bridged.externalUserId,
        })
        return linked.customer.id
      }
    }

    return null
  }

  function clientIpKey(req: Request, bucket: string): string {
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      req.headers.get("x-real-ip") ??
      "local"
    return `${bucket}:${ip}`
  }

  function assertIdempotencyKey(req: Request): void {
    const idemKey = req.headers.get("idempotency-key")
    if (!idemKey || !idemKey.trim()) {
      throw new PlatformError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "Write requests must include an Idempotency-Key header.",
        400
      )
    }
  }

  async function runIdempotentMutation(
    req: Request,
    scope: string,
    subject: string,
    body: Record<string, unknown>,
    fn: (attemptId: string) => Promise<{
      statusCode?: number
      body: unknown
    }>,
    respond?: (body: unknown) => { setCookies?: string[] }
  ): Promise<Response> {
    assertIdempotencyKey(req)

    const url = new URL(req.url)
    const idempotencyKey = req.headers.get("idempotency-key")?.trim() ?? ""
    const attemptId = createPlatformAttemptReference(scope, subject, idempotencyKey)
    const outcome = await idempotency.execute(
      {
        method: req.method,
        pathname: url.pathname,
        scope,
        subject,
        idempotencyKey,
        body,
      },
      async () => {
        const res = await fn(attemptId)
        return {
          statusCode: res.statusCode ?? 200,
          body: res.body,
        }
      }
    )

    // Only business JSON is cached. Cookie tokens contain request-specific
    // expiry/signature data and must be rebuilt for each HTTP response.
    const responseEffects = respond?.(outcome.body)
    return jsonResponse(outcome.body, outcome.statusCode, {
      setCookies: responseEffects?.setCookies,
      extraHeaders: outcome.headers,
    })
  }

  function sessionCookieForCustomerResult(body: unknown): { setCookies?: string[] } {
    const customerId = (body as { customer?: { id?: unknown } } | null)?.customer?.id
    return typeof customerId === "string"
      ? { setCookies: [cookies.buildSessionCookie(customerId)] }
      : {}
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()

    if (!url.pathname.startsWith(basePath)) {
      return jsonResponse({ code: "VARIANT_NOT_FOUND", error: "Not found" }, 404)
    }

    const subPath = url.pathname.slice(basePath.length) || "/"

    try {
      // CSRF Origin verification on mutating methods
      if (
        (method === "POST" || method === "PATCH" || method === "DELETE") &&
        !isSameOriginMutatingRequest(request)
      ) {
        throw new PlatformError(
          "AUTH_REQUIRED",
          "Cross-origin mutating request rejected.",
          403
        )
      }

      // R-05: reject every write at the unified entry point, including unknown
      // routes and routes that do not otherwise use the idempotency coordinator.
      if (method === "POST" || method === "PATCH" || method === "DELETE") {
        assertIdempotencyKey(request)
      }

      // ----------------------------------------------------------------------
      // 1. Market & Locale Detection / Switching (`/market`)
      // ----------------------------------------------------------------------
      if (subPath === "/market") {
        if (method === "GET") {
          const { marketId, locale } = detectMarketAndLocale(request)
          const market =
            options.tenant.markets.find((m) => m.id === marketId) ??
            options.tenant.markets[0]!
          const primaryCountry = market.countries[0] ?? "us"

          return jsonResponse({
            market: {
              id: market.id,
              name: market.name ?? market.id.toUpperCase(),
              currencyCode: market.currency.toLowerCase(),
              countries: market.countries,
              taxInclusive: market.tax.inclusive,
              requiresExplicitMarketingOptIn: requiresExplicitMarketingOptIn(
                primaryCountry,
                options.tenant.compliance?.explicitMarketingOptInCountries
              ),
            },
            locale,
            availableMarkets: options.tenant.markets.map((m) => ({
              id: m.id,
              name: m.name ?? m.id.toUpperCase(),
              currencyCode: m.currency.toLowerCase(),
              countries: m.countries,
              taxInclusive: m.tax.inclusive,
            })),
            availableLocales: options.tenant.locales,
            enabledPayments: options.tenant.payments,
          })
        }

        if (method === "POST") {
          const body = await parseJsonBody(request)
          return await runIdempotentMutation(request, "store:market.switch", "market", body, async () => {
            const current = detectMarketAndLocale(request)
            const nextMarketId =
              typeof body.marketId === "string" &&
              options.tenant.markets.some((m) => m.id === body.marketId)
                ? body.marketId
                : current.marketId
            const nextLocale =
              typeof body.locale === "string" &&
              options.tenant.locales.includes(body.locale)
                ? body.locale
                : current.locale

            const market = options.tenant.markets.find((m) => m.id === nextMarketId)!
            return {
              body: {
                market: {
                  id: market.id,
                  currencyCode: market.currency.toLowerCase(),
                  taxInclusive: market.tax.inclusive,
                },
                locale: nextLocale,
              },
            }
          }, (body) => {
            const result = body as { locale?: string; market?: { id?: string } }
            if (
              typeof result.market?.id !== "string" ||
              typeof result.locale !== "string"
            ) {
              return {}
            }
            return {
              setCookies: [
                cookies.buildMarketCookie({
                  marketId: result.market.id,
                  locale: result.locale,
                }),
              ],
            }
          })
        }
      }

      // ----------------------------------------------------------------------
      // 2. Public Catalog (`/catalog/*`) - Cacheable Public Responses!
      // ----------------------------------------------------------------------
      if (subPath === "/catalog/categories" && method === "GET") {
        const { locale } = detectMarketAndLocale(request)
        const queryLocale = url.searchParams.get("locale") ?? locale
        const categories = await upstream.listCategories({ locale: queryLocale })
        return jsonResponse(
          { categories, locale: queryLocale },
          200,
          { cacheControl: "public, max-age=60, stale-while-revalidate=300" }
        )
      }

      const catMatch = subPath.match(/^\/catalog\/categories\/([^/]+)$/)
      if (catMatch && method === "GET") {
        const { locale } = detectMarketAndLocale(request)
        const queryLocale = url.searchParams.get("locale") ?? locale
        const category = await upstream.getCategoryByHandle({
          handle: decodeURIComponent(catMatch[1]!),
          locale: queryLocale,
        })
        if (!category) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "Category not found.", 404)
        }
        return jsonResponse(
          { category, locale: queryLocale },
          200,
          { cacheControl: "public, max-age=60, stale-while-revalidate=300" }
        )
      }

      if (subPath === "/catalog/products" && method === "GET") {
        const detected = detectMarketAndLocale(request)
        const marketId = url.searchParams.get("market") ?? detected.marketId
        const locale = url.searchParams.get("locale") ?? detected.locale
        const categoryHandle = url.searchParams.get("category") ?? undefined

        const products = await upstream.listProducts({
          marketId,
          locale,
          categoryHandle,
        })
        return jsonResponse(
          { products, marketId, locale },
          200,
          { cacheControl: "public, max-age=30, stale-while-revalidate=120" }
        )
      }

      const prodMatch = subPath.match(/^\/catalog\/products\/([^/]+)$/)
      if (prodMatch && method === "GET") {
        const detected = detectMarketAndLocale(request)
        const marketId = url.searchParams.get("market") ?? detected.marketId
        const locale = url.searchParams.get("locale") ?? detected.locale

        const product = await upstream.getProductByHandle({
          handle: decodeURIComponent(prodMatch[1]!),
          marketId,
          locale,
        })
        if (!product) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "Product not found.", 404)
        }
        return jsonResponse(
          { product, marketId, locale },
          200,
          { cacheControl: "public, max-age=30, stale-while-revalidate=120" }
        )
      }

      // ----------------------------------------------------------------------
      // 3. Cart Endpoints (`/cart`, `/cart/items`, `/cart/items/:lineId`)
      // ----------------------------------------------------------------------
      if (subPath === "/cart") {
        if (method === "GET") {
          const cartId = cookies.readCartId(request)
          const cart = cartId ? await upstream.getCart(cartId) : null
          return jsonResponse({ cart })
        }

        if (method === "POST") {
          const body = await parseJsonBody(request)
          const { marketId, locale } = detectMarketAndLocale(request)
          const existingId = cookies.readCartId(request)
          return await runIdempotentMutation(
            request,
            "store:cart.create",
            existingId ?? "new_cart",
            body,
            async () => {
              const reset = Boolean(body.reset)
              let cart = !reset && existingId ? await upstream.getCart(existingId) : null
              if (!cart || cart.marketId !== marketId) {
                cart = await upstream.createCart({ marketId, locale })
              }
              return { body: { cart } }
            }, (body) => {
              const result = body as { cart?: { id?: unknown } }
              return typeof result.cart?.id === "string"
                ? { setCookies: [cookies.buildCartCookie(result.cart.id)] }
                : {}
            }
          )
        }
      }

      if (subPath === "/cart/items" && method === "POST") {
        const body = await parseJsonBody(request)
        const detected = detectMarketAndLocale(request)
        // Catalog widgets may preview another market, but a non-empty bag has
        // one transaction currency. Never silently reprice or replace it.
        const requestedMarketId =
          typeof body.marketId === "string" &&
          options.tenant.markets.some((market) => market.id === body.marketId)
            ? body.marketId
            : undefined
        const requestedLocale =
          typeof body.locale === "string" && options.tenant.locales.includes(body.locale)
            ? body.locale
            : undefined
        const marketId = requestedMarketId ?? detected.marketId
        const locale = requestedLocale ?? detected.locale
        const existingCartId = cookies.readCartId(request)

        return await runIdempotentMutation(
          request,
          "store:cart.line_item.add",
          existingCartId ?? "new_cart",
          body,
          async () => {
            const variantId = String(body.variantId ?? "").trim()
            const quantity = Number(body.quantity ?? 1)
            if (!variantId || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
              throw new PlatformError("VARIANT_NOT_FOUND", "Invalid variantId or quantity.", 400)
            }

            let activeCart = existingCartId ? await upstream.getCart(existingCartId) : null
            if (activeCart && activeCart.marketId !== marketId && activeCart.items.length > 0) {
              throw new PlatformError(
                "PRICE_CHANGED",
                "Your shopping bag belongs to another market. Complete it or empty it before changing currency.",
                409,
                { cartMarketId: activeCart.marketId, requestedMarketId: marketId }
              )
            }
            if (!activeCart || activeCart.marketId !== marketId) {
              activeCart = await upstream.createCart({ marketId, locale })
            }

            const updated = await upstream.addCartItem({
              cartId: activeCart.id,
              variantId,
              quantity,
            })
            return { body: { cart: updated } }
          }, (body) => {
            const result = body as { cart?: { id?: unknown; marketId?: unknown; locale?: unknown } }
            const setCookies: string[] = []
            if (typeof result.cart?.id === "string") {
              setCookies.push(cookies.buildCartCookie(result.cart.id))
            }
            // A market-specific add also persists its locale/market for later
            // address/shipping reads, without changing an existing non-empty bag.
            if (requestedMarketId && result.cart?.marketId === requestedMarketId) {
              setCookies.push(
                cookies.buildMarketCookie({
                  marketId: result.cart.marketId,
                  locale:
                    typeof result.cart.locale === "string" ? result.cart.locale : locale,
                })
              )
            }
            return { setCookies }
          }
        )
      }

      const lineMatch = subPath.match(/^\/cart\/items\/([^/]+)$/)
      if (lineMatch && (method === "PATCH" || method === "DELETE")) {
        const lineId = decodeURIComponent(lineMatch[1]!)
        const cartId = cookies.readCartId(request)
        if (!cartId) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "No active shopping bag.", 404)
        }
        const body = method === "PATCH" ? await parseJsonBody(request) : {}

        return await runIdempotentMutation(
          request,
          method === "PATCH" ? "store:cart.line_item.set_qty" : "store:cart.line_item.remove",
          cartId,
          body,
          async () => {
            if (method === "DELETE") {
              const cart = await upstream.removeCartItem({ cartId, lineId })
              return { body: { cart } }
            }
            const quantity = Number(body.quantity)
            if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) {
              throw new PlatformError("IDEMPOTENCY_CONFLICT", "Invalid item quantity.", 400)
            }
            const cart = await upstream.setCartItemQuantity({
              cartId,
              lineId,
              quantity,
            })
            return { body: { cart } }
          }
        )
      }

      // ----------------------------------------------------------------------
      // 4. Stepwise Checkout (`/checkout/*`)
      // ----------------------------------------------------------------------
      if (subPath === "/checkout/address" && method === "POST") {
        const cartId = cookies.readCartId(request)
        if (!cartId) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "No active shopping bag.", 404)
        }
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:checkout.address",
          cartId,
          body,
          async () => {
            const cart = await upstream.setCheckoutAddresses({
              cartId,
              email: String(body.email ?? ""),
              shippingAddress: body.shippingAddress as never,
              billingSameAsShipping:
                body.billingSameAsShipping === undefined
                  ? true
                  : Boolean(body.billingSameAsShipping),
              billingAddress: body.billingAddress as never,
              marketingOptIn: Boolean(body.marketingOptIn),
            })
            return { body: { cart } }
          }
        )
      }

      if (subPath === "/checkout/shipping" && method === "POST") {
        const cartId = cookies.readCartId(request)
        if (!cartId) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "No active shopping bag.", 404)
        }
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:checkout.shipping",
          cartId,
          body,
          async () => {
            const cart = await upstream.setShippingMethod({
              cartId,
              shippingOptionId: String(body.shippingOptionId ?? ""),
            })
            return { body: { cart } }
          }
        )
      }

      if (subPath === "/checkout/payment-session" && method === "POST") {
        const cartId = cookies.readCartId(request)
        if (!cartId) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "No active shopping bag.", 404)
        }
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:checkout.payment_session",
          cartId,
          body,
          async () => {
            const cart = await upstream.createOrReusePaymentSession({
              cartId,
              providerId: String(body.providerId ?? ""),
            })
            return { body: { cart, paymentSession: cart.activePaymentSession } }
          }
        )
      }

      if (subPath === "/checkout/complete" && method === "POST") {
        const cartId = cookies.readCartId(request)
        if (!cartId) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "No active shopping bag.", 404)
        }
        const body = await parseJsonBody(request)
        const customerId = await resolveAuthenticatedCustomerId(request)

        return await runIdempotentMutation(
          request,
          "store:checkout.complete",
          cartId,
          body,
          async () => {
            const order = await upstream.completeCheckout({
              cartId,
              paymentRef: typeof body.paymentRef === "string" ? body.paymentRef : undefined,
              customerId,
            })
            return { body: { order } }
          }, (body) => {
            const result = body as { order?: { id?: unknown } }
            if (typeof result.order?.id !== "string") return {}
            const existingOrderIds = cookies.readAuthorizedOrderIds(request)
            return {
              setCookies: [
                cookies.buildOrderAccessCookie(result.order.id, existingOrderIds),
                cookies.clearCartCookie(),
              ],
            }
          }
        )
      }

      // ----------------------------------------------------------------------
      // 5. Order View & Cross-Device Guest OTP Lookup (`/orders/*`)
      // ----------------------------------------------------------------------
      if (subPath === "/orders/guest-lookup/request-otp" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "guest_otp"))
        const body = await parseJsonBody(request)
        const { locale } = detectMarketAndLocale(request)
        return await runIdempotentMutation(
          request,
          "store:orders.guest_lookup.request_otp",
          String(body.orderId ?? "guest"),
          body,
          async () => {
            const res = await upstream.requestEmailOtp({
              email: String(body.email ?? ""),
              locale,
              purpose: "guest_order_lookup",
              orderId: String(body.orderId ?? ""),
            })
            return { body: res }
          }
        )
      }

      if (subPath === "/orders/guest-lookup/verify" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "guest_otp_verify"))
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:orders.guest_lookup.verify",
          String(body.challengeId ?? "anonymous"),
          body,
          async (attemptId) => {
            const verified = await upstream.verifyEmailOtp({
              challengeId: String(body.challengeId ?? ""),
              code: String(body.code ?? ""),
              attemptId,
            })
            if (verified.purpose !== "guest_order_lookup") {
              throw new PlatformError("AUTH_REQUIRED", "Invalid OTP purpose.", 401)
            }
            const order = await upstream.getOrder(verified.orderId)
            return { body: { order } }
          },
          (responseBody) => {
            const result = responseBody as { order?: { id?: unknown } | null }
            if (typeof result.order?.id !== "string") return {}
            const existingOrderIds = cookies.readAuthorizedOrderIds(request)
            return {
              setCookies: [
                cookies.buildOrderAccessCookie(result.order.id, existingOrderIds),
              ],
            }
          }
        )
      }

      const orderMatch = subPath.match(/^\/orders\/([^/]+)$/)
      if (orderMatch && method === "GET") {
        const orderId = decodeURIComponent(orderMatch[1]!)
        const order = await upstream.getOrder(orderId)
        if (!order) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "Order not found.", 404)
        }

        const authorizedGuestOrders = cookies.readAuthorizedOrderIds(request)
        const customerId = await resolveAuthenticatedCustomerId(request)
        const hasGuestAccess = authorizedGuestOrders.includes(orderId)
        const hasCustomerAccess = Boolean(customerId && order.customerId === customerId)

        if (!hasGuestAccess && !hasCustomerAccess) {
          throw new PlatformError(
            "AUTH_REQUIRED",
            "Order access token or verified account ownership is required.",
            401
          )
        }

        return jsonResponse({ order })
      }

      // ----------------------------------------------------------------------
      // 6. Overseas Account System & Host SSO Bridge (`/account/*`)
      // ----------------------------------------------------------------------
      if (subPath === "/account/me" && method === "GET") {
        const customerId = await resolveAuthenticatedCustomerId(request)
        if (!customerId) {
          return jsonResponse({ customer: null })
        }
        const profile = await upstream.getCustomerProfile(customerId)
        return jsonResponse({ customer: profile })
      }

      if (subPath === "/account/otp/request" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "account_otp"))
        const body = await parseJsonBody(request)
        const { locale } = detectMarketAndLocale(request)
        return await runIdempotentMutation(
          request,
          "store:account.otp.request",
          String(body.email ?? "anon"),
          body,
          async () => {
            const challenge = await upstream.requestEmailOtp({
              email: String(body.email ?? ""),
              locale,
              purpose: "login",
            })
            return { body: challenge }
          }
        )
      }

      if (subPath === "/account/otp/verify" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "account_otp_verify"))
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:account.otp.verify",
          String(body.challengeId ?? "anonymous"),
          body,
          async (attemptId) => {
            const verified = await upstream.verifyEmailOtp({
              challengeId: String(body.challengeId ?? ""),
              code: String(body.code ?? ""),
              countryCode: typeof body.countryCode === "string" ? body.countryCode : undefined,
              marketingOptIn: Boolean(body.marketingOptIn),
              attemptId,
            })
            if (verified.purpose !== "login") {
              throw new PlatformError("AUTH_REQUIRED", "Invalid login OTP challenge.", 401)
            }
            return {
              body: {
                customer: verified.customer,
                claimedOrderIds: verified.claimedOrderIds,
              },
            }
          },
          sessionCookieForCustomerResult
        )
      }

      if (subPath === "/account/oauth/callback" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "account_oauth"))
        const body = await parseJsonBody(request)
        const provider = String(body.provider ?? "").toLowerCase()
        if (provider !== "google" && provider !== "apple") {
          throw new PlatformError("AUTH_REQUIRED", "Unsupported OAuth provider.", 400)
        }
        if (!options.verifyOAuthIdentity) {
          throw new PlatformError(
            "BACKEND_UNAVAILABLE",
            "OAuth identity verification is not configured.",
            503
          )
        }
        const credential =
          typeof body.credential === "string" && body.credential.trim()
            ? body.credential.trim()
            : typeof body.code === "string" && body.code.trim()
              ? body.code.trim()
              : ""
        if (!credential) {
          throw new PlatformError("AUTH_REQUIRED", "Missing OAuth credential.", 401)
        }

        // Resolve provider identity BEFORE entering the idempotency cache:
        // email/externalUserId are untrusted claims and cannot select a subject.
        let identity: { email: string; externalUserId: string; emailVerified: true }
        try {
          identity = await options.verifyOAuthIdentity({
            provider,
            credential,
            ...(typeof body.redirectUri === "string" ? { redirectUri: body.redirectUri } : {}),
            request,
          })
        } catch {
          throw new PlatformError("AUTH_REQUIRED", "OAuth identity could not be verified.", 401)
        }
        if (
          identity.emailVerified !== true ||
          typeof identity.email !== "string" ||
          !identity.email.includes("@") ||
          !identity.externalUserId
        ) {
          throw new PlatformError("AUTH_REQUIRED", "OAuth identity is not verified.", 401)
        }

        return await runIdempotentMutation(
          request,
          "store:account.oauth.callback",
          `${provider}:${identity.externalUserId}`,
          body,
          async () => {
            const linked = await upstream.authenticateVerifiedOAuthOrHostSso({
              email: identity.email,
              provider,
              externalUserId: identity.externalUserId,
              countryCode: typeof body.countryCode === "string" ? body.countryCode : undefined,
              marketingOptIn: Boolean(body.marketingOptIn),
            })
            return {
              body: {
                customer: linked.customer,
                claimedOrderIds: linked.claimedOrderIds,
              },
            }
          },
          sessionCookieForCustomerResult
        )
      }

      if (subPath === "/account/register" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "account_register"))
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:account.register",
          String(body.email ?? "anon"),
          body,
          async () => {
            const customer = await upstream.registerUnverifiedCustomer({
              email: String(body.email ?? ""),
              countryCode:
                typeof body.countryCode === "string" ? body.countryCode : undefined,
              marketingOptIn: Boolean(body.marketingOptIn),
            })
            return { body: { customer } }
          }
          // Registration is not authentication, including when the email
          // already belongs to a verified customer. OTP/OAuth must prove ownership.
        )
      }

      if (subPath === "/account/claim-orders" && method === "POST") {
        const customerId = await resolveAuthenticatedCustomerId(request)
        if (!customerId) {
          throw new PlatformError("AUTH_REQUIRED", "Authentication required.", 401)
        }
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:account.claim_orders",
          customerId,
          body,
          async () => {
            const claimed = await upstream.claimGuestOrders(customerId)
            return { body: claimed }
          }
        )
      }

      if (subPath === "/account/logout" && method === "POST") {
        const body = await parseJsonBody(request)
        return await runIdempotentMutation(
          request,
          "store:account.logout",
          "current_session",
          body,
          async () => ({ body: { ok: true as const } }),
          () => ({ setCookies: [cookies.clearSessionCookie()] })
        )
      }

      // ----------------------------------------------------------------------
      // 7. Self-Service Returns (`/returns`)
      // ----------------------------------------------------------------------
      if (subPath === "/returns" && method === "POST") {
        const body = await parseJsonBody(request)
        const orderId = String(body.orderId ?? "").trim()
        const order = orderId ? await upstream.getOrder(orderId) : null
        if (!order) {
          throw new PlatformError("PRODUCT_UNAVAILABLE", "Order not found.", 404)
        }

        const authorizedGuestOrders = cookies.readAuthorizedOrderIds(request)
        const customerId = await resolveAuthenticatedCustomerId(request)
        if (
          !authorizedGuestOrders.includes(orderId) &&
          !(customerId && order.customerId === customerId)
        ) {
          throw new PlatformError(
            "AUTH_REQUIRED",
            "Not authorized to submit return for this order.",
            401
          )
        }

        return await runIdempotentMutation(
          request,
          "store:returns.create",
          orderId,
          body,
          async () => {
            const res = await upstream.submitReturnRequest({
              orderId,
              lineId: String(body.lineId ?? ""),
              quantity: Number(body.quantity ?? 1),
              reason: String(body.reason ?? "other"),
            })
            return { body: res }
          }
        )
      }

      // ----------------------------------------------------------------------
      // 8. Waitlist & Inquiry (`/waitlist`, `/inquiry`)
      // ----------------------------------------------------------------------
      if (subPath === "/waitlist" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "waitlist"))
        const body = await parseJsonBody(request)
        const { locale } = detectMarketAndLocale(request)
        return await runIdempotentMutation(
          request,
          "store:waitlist.register",
          String(body.email ?? "anon"),
          body,
          async () => {
            const res = await upstream.submitWaitlist({
              productHandle: String(body.productHandle ?? ""),
              variantId: String(body.variantId ?? ""),
              email: String(body.email ?? ""),
              locale,
            })
            return { body: res }
          }
        )
      }

      if (subPath === "/inquiry" && method === "POST") {
        rateLimiter.assertAllowed(clientIpKey(request, "inquiry"))
        const body = await parseJsonBody(request)
        const { locale } = detectMarketAndLocale(request)
        return await runIdempotentMutation(
          request,
          "store:inquiry.submit",
          String(body.contact ?? "anon"),
          body,
          async () => {
            const res = await upstream.submitInquiry({
              productHandle: String(body.productHandle ?? ""),
              variantId: String(body.variantId ?? ""),
              channel: (body.channel as InquiryChannel) ?? "email",
              contact: String(body.contact ?? ""),
              locale,
              pageUrl: String(body.pageUrl ?? request.url),
            })
            return { body: res }
          }
        )
      }

      return jsonResponse({ code: "VARIANT_NOT_FOUND", error: "Endpoint not found" }, 404)
    } catch (err) {
      if (err instanceof PlatformError) {
        return jsonResponse(err.toJSON(), err.statusCode)
      }
      return jsonResponse(
        {
          code: "BACKEND_UNAVAILABLE",
          error: "Commerce service temporarily unavailable.",
        },
        503
      )
    }
  }

  return {
    basePath,
    tenant: options.tenant,
    upstream,
    handle,
  }
}
