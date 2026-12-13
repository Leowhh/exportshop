import { afterEach, describe, expect, it, vi } from "vitest"
import {
  DemoAtelierUpstreamEngine,
  StorefrontCookieManager,
  createStorefrontSdk,
  parseCookies,
  verifySignedToken,
  type StorefrontUpstreamEngine,
} from "@exportshop/storefront-sdk"
import templateTenant from "../templates/tenant/tenant.config.js"

const TEST_COOKIE_SECRET = "i2-test-cookie-secret-at-least-32-characters"
const API_ORIGIN = "https://shop.example.com"
const API_BASE = `${API_ORIGIN}/api/commerce`

function createSdk(upstream: StorefrontUpstreamEngine = new DemoAtelierUpstreamEngine(templateTenant)) {
  const sdk = createStorefrontSdk({
    tenant: templateTenant,
    cookieSecret: TEST_COOKIE_SECRET,
    secureCookies: false,
    upstream,
  })
  return { sdk, upstream }
}

function writeRequest(
  path: string,
  options: {
    method?: "POST" | "PATCH" | "DELETE"
    body?: unknown
    idempotencyKey?: string
    cookie?: string
    origin?: string
  } = {}
): Request {
  const headers = new Headers({ "Content-Type": "application/json" })
  if (options.idempotencyKey !== undefined) {
    headers.set("Idempotency-Key", options.idempotencyKey)
  }
  if (options.cookie) headers.set("Cookie", options.cookie)
  if (options.origin) headers.set("Origin", options.origin)
  return new Request(`${API_BASE}${path}`, {
    method: options.method ?? "POST",
    headers,
    body: JSON.stringify(options.body ?? {}),
  })
}

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie()
}

function cookiePair(rawSetCookie: string): string {
  return rawSetCookie.split(";")[0] ?? ""
}

function rawCookieNamed(response: Response, name: string): string {
  const found = setCookies(response).find((cookie) => cookie.startsWith(`${name}=`))
  if (!found) throw new Error(`Missing Set-Cookie named ${name}`)
  return found
}

function readSignedCookie<T>(rawSetCookie: string, name: string): T | null {
  const values = parseCookies(cookiePair(rawSetCookie))
  const token = values[name]
  return token ? verifySignedToken<T>(token, TEST_COOKIE_SECRET) : null
}

describe("I-2 storefront-sdk write idempotency entry point and response effects", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("rejects every POST/PATCH/DELETE route without a non-empty key and keeps CSRF first", async () => {
    const { sdk } = createSdk()
    const writes: Array<{ path: string; method?: "POST" | "PATCH" | "DELETE" }> = [
      { path: "/market" },
      { path: "/cart" },
      { path: "/cart/items" },
      { path: "/cart/items/line_1", method: "PATCH" },
      { path: "/cart/items/line_1", method: "DELETE" },
      { path: "/checkout/address" },
      { path: "/checkout/shipping" },
      { path: "/checkout/payment-session" },
      { path: "/checkout/complete" },
      { path: "/orders/guest-lookup/request-otp" },
      { path: "/orders/guest-lookup/verify" },
      { path: "/account/otp/request" },
      { path: "/account/otp/verify" },
      { path: "/account/oauth/callback" },
      { path: "/account/register" },
      { path: "/account/claim-orders" },
      { path: "/account/logout" },
      { path: "/returns" },
      { path: "/waitlist" },
      { path: "/inquiry" },
      { path: "/not-a-real-write-route" },
    ]

    for (const route of writes) {
      const response = await sdk.handle(writeRequest(route.path, { method: route.method }))
      expect(response.status, `${route.method ?? "POST"} ${route.path}`).toBe(400)
      const body = (await response.json()) as { code: string }
      expect(body.code, `${route.method ?? "POST"} ${route.path}`).toBe(
        "IDEMPOTENCY_KEY_REQUIRED"
      )
    }

    const blankKey = await sdk.handle(
      writeRequest("/account/logout", { idempotencyKey: "   " })
    )
    expect(blankKey.status).toBe(400)
    expect((await blankKey.json()).code).toBe("IDEMPOTENCY_KEY_REQUIRED")

    const csrf = await sdk.handle(
      writeRequest("/account/logout", { origin: "https://evil.example" })
    )
    expect(csrf.status).toBe(403)
    expect((await csrf.json()).code).toBe("AUTH_REQUIRED")
  })

  it("does not require a key for GET catalog or account requests", async () => {
    const { sdk } = createSdk()

    const catalog = await sdk.handle(new Request(`${API_BASE}/catalog/products`))
    expect(catalog.status).toBe(200)

    const account = await sdk.handle(new Request(`${API_BASE}/account/me`))
    expect(account.status).toBe(200)
    expect(await account.json()).toEqual({ customer: null })
  })

  it("replays account OTP business JSON once and issues a fresh session cookie to each request", async () => {
    const demo = new DemoAtelierUpstreamEngine(templateTenant)
    const { sdk } = createSdk(demo)
    const challenge = await demo.requestEmailOtp({
      email: "i2-otp@example.com",
      locale: "en",
      purpose: "login",
    })
    const code = demo.lastIssuedOtpCodeForTest
    if (!code) throw new Error("Expected a test OTP code")

    const verifySpy = vi.spyOn(demo, "verifyEmailOtp")
    const requestBody = { challengeId: challenge.challengeId, code }
    let now = Date.now()
    vi.spyOn(Date, "now").mockImplementation(() => now)

    const first = await sdk.handle(
      writeRequest("/account/otp/verify", {
        body: requestBody,
        idempotencyKey: "i2-account-otp-replay",
      })
    )
    expect(first.status).toBe(200)
    expect(first.headers.get("Idempotent-Replayed")).toBeNull()
    const firstBody = (await first.json()) as {
      customer: { id: string }
      claimedOrderIds: string[]
    }
    const firstSession = rawCookieNamed(first, "es_session")
    const firstPayload = readSignedCookie<{ customerId: string; exp: number }>(
      firstSession,
      "es_session"
    )
    expect(firstPayload?.customerId).toBe(firstBody.customer.id)

    now += 60_000
    const second = await sdk.handle(
      writeRequest("/account/otp/verify", {
        body: requestBody,
        idempotencyKey: "i2-account-otp-replay",
      })
    )
    expect(second.status).toBe(200)
    expect(second.headers.get("Idempotent-Replayed")).toBe("true")
    expect(await second.json()).toEqual(firstBody)
    expect(verifySpy).toHaveBeenCalledTimes(1)

    const secondSession = rawCookieNamed(second, "es_session")
    expect(secondSession).not.toBe(firstSession)
    const secondPayload = readSignedCookie<{ customerId: string; exp: number }>(
      secondSession,
      "es_session"
    )
    expect(secondPayload?.customerId).toBe(firstBody.customer.id)
    expect(secondPayload?.exp).not.toBe(firstPayload?.exp)

    const conflict = await sdk.handle(
      writeRequest("/account/otp/verify", {
        body: { ...requestBody, code: "000000" },
        idempotencyKey: "i2-account-otp-replay",
      })
    )
    expect(conflict.status).toBe(422)
    expect((await conflict.json()).code).toBe("IDEMPOTENCY_CONFLICT")
    expect(verifySpy).toHaveBeenCalledTimes(1)

    const newKeyReuse = await sdk.handle(
      writeRequest("/account/otp/verify", {
        body: requestBody,
        idempotencyKey: "i2-account-otp-new-key",
      })
    )
    expect(newKeyReuse.status).toBe(401)
    expect((await newKeyReuse.json()).code).toBe("AUTH_REQUIRED")
    expect(verifySpy).toHaveBeenCalledTimes(2)

    const originalKeyStillReplays = await sdk.handle(
      writeRequest("/account/otp/verify", {
        body: requestBody,
        idempotencyKey: "i2-account-otp-replay",
      })
    )
    expect(originalKeyStillReplays.status).toBe(200)
    expect(originalKeyStillReplays.headers.get("Idempotent-Replayed")).toBe("true")
    expect(verifySpy).toHaveBeenCalledTimes(2)
  })

  it("recovers guest OTP after transient failure, then replays cache and rejects a new key", async () => {
    const demo = new DemoAtelierUpstreamEngine(templateTenant)
    let cart = await demo.createCart({ marketId: "us", locale: "en" })
    cart = await demo.addCartItem({
      cartId: cart.id,
      variantId: "var_lamp_standard",
      quantity: 1,
    })
    cart = await demo.setCheckoutAddresses({
      cartId: cart.id,
      email: "i2-guest@example.com",
      shippingAddress: {
        firstName: "Guest",
        lastName: "Buyer",
        address1: "1 Market St",
        city: "San Francisco",
        province: "CA",
        postalCode: "94105",
        countryCode: "us",
      },
      billingSameAsShipping: true,
      marketingOptIn: false,
    })
    cart = await demo.setShippingMethod({ cartId: cart.id, shippingOptionId: "ship_standard" })
    await demo.createOrReusePaymentSession({ cartId: cart.id, providerId: "stripe" })
    const order = await demo.completeCheckout({
      cartId: cart.id,
      paymentRef: "pi_i2_guest_test",
    })
    const challenge = await demo.requestEmailOtp({
      email: "i2-guest@example.com",
      locale: "en",
      purpose: "guest_order_lookup",
      orderId: order.id,
    })
    const code = demo.lastIssuedOtpCodeForTest
    if (!code) throw new Error("Expected a test OTP code")

    const { sdk } = createSdk(demo)
    const verifySpy = vi.spyOn(demo, "verifyEmailOtp")
    const orderSpy = vi.spyOn(demo, "getOrder").mockRejectedValueOnce(
      new Error("transient order read failure")
    )
    const cookies = new StorefrontCookieManager({
      secret: TEST_COOKIE_SECRET,
      secure: false,
    })
    const previousAccess = cookies.buildOrderAccessCookie("ord_previous", [])
    const body = { challengeId: challenge.challengeId, code }
    const orderId = order.id

    const failedFirst = await sdk.handle(
      writeRequest("/orders/guest-lookup/verify", {
        body,
        idempotencyKey: "i2-guest-otp-replay",
      })
    )
    expect(failedFirst.status).toBe(503)
    expect(verifySpy).toHaveBeenCalledTimes(1)

    const first = await sdk.handle(
      writeRequest("/orders/guest-lookup/verify", {
        body,
        idempotencyKey: "i2-guest-otp-replay",
      })
    )
    expect(first.status).toBe(200)
    expect(verifySpy).toHaveBeenCalledTimes(2)
    expect(orderSpy).toHaveBeenCalledTimes(2)
    const firstOrderCookie = rawCookieNamed(first, "es_orders")
    expect(
      readSignedCookie<{ orderIds: string[] }>(firstOrderCookie, "es_orders")?.orderIds
    ).toEqual([orderId])

    const second = await sdk.handle(
      writeRequest("/orders/guest-lookup/verify", {
        body,
        idempotencyKey: "i2-guest-otp-replay",
        cookie: cookiePair(previousAccess),
      })
    )
    expect(second.status).toBe(200)
    expect(second.headers.get("Idempotent-Replayed")).toBe("true")
    const secondOrderCookie = rawCookieNamed(second, "es_orders")
    expect(
      readSignedCookie<{ orderIds: string[] }>(secondOrderCookie, "es_orders")?.orderIds
    ).toEqual([orderId, "ord_previous"])
    expect(verifySpy).toHaveBeenCalledTimes(2)
    expect(orderSpy).toHaveBeenCalledTimes(2)

    const newKeyReuse = await sdk.handle(
      writeRequest("/orders/guest-lookup/verify", {
        body,
        idempotencyKey: "i2-guest-otp-new-key",
      })
    )
    expect(newKeyReuse.status).toBe(401)
    expect((await newKeyReuse.json()).code).toBe("AUTH_REQUIRED")
    expect(verifySpy).toHaveBeenCalledTimes(3)
  })

  it("recovers the same OTP attempt after a transient failure but rejects a different attempt", async () => {
    const demo = new DemoAtelierUpstreamEngine(templateTenant)
    const { sdk } = createSdk(demo)
    const challenge = await demo.requestEmailOtp({
      email: "i2-otp-crash-recovery@example.com",
      locale: "en",
      purpose: "login",
    })
    const code = demo.lastIssuedOtpCodeForTest
    if (!code) throw new Error("Expected a test OTP code")
    const body = { challengeId: challenge.challengeId, code }

    const firstAttempt = await sdk.handle(
      writeRequest("/account/otp/verify", {
        body,
        idempotencyKey: "i2-otp-transient-failure",
      })
    )
    expect(firstAttempt.status).toBe(200)

    // Simulate loss of the coordinator record after OTP consumption. The
    // stable internal attempt derived from the original key can recover it.
    const freshSdk = createSdk(demo).sdk
    const recovered = await freshSdk.handle(
      writeRequest("/account/otp/verify", {
        body,
        idempotencyKey: "i2-otp-transient-failure",
      })
    )
    expect(recovered.status).toBe(200)
    const recoveredBody = (await recovered.json()) as { customer: { id: string } }
    expect(recoveredBody.customer.email).toBe("i2-otp-crash-recovery@example.com")
    expect(rawCookieNamed(recovered, "es_session")).toBeTruthy()

    const differentAttempt = await freshSdk.handle(
      writeRequest("/account/otp/verify", {
        body,
        idempotencyKey: "i2-otp-attacker-new-key",
      })
    )
    expect(differentAttempt.status).toBe(401)
  })

  it("coordinates logout replay and always clears the current session cookie", async () => {
    const { sdk } = createSdk()
    const cookies = new StorefrontCookieManager({
      secret: TEST_COOKIE_SECRET,
      secure: false,
    })
    const firstSession = cookiePair(cookies.buildSessionCookie("cus_i2_first"))
    const secondSession = cookiePair(cookies.buildSessionCookie("cus_i2_second"))

    const first = await sdk.handle(
      writeRequest("/account/logout", {
        idempotencyKey: "i2-logout-replay",
        cookie: firstSession,
      })
    )
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ ok: true })
    expect(rawCookieNamed(first, "es_session")).toContain("Max-Age=0")

    const replay = await sdk.handle(
      writeRequest("/account/logout", {
        idempotencyKey: "i2-logout-replay",
        cookie: secondSession,
      })
    )
    expect(replay.status).toBe(200)
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true")
    expect(await replay.json()).toEqual({ ok: true })
    expect(rawCookieNamed(replay, "es_session")).toContain("Max-Age=0")

    const conflict = await sdk.handle(
      writeRequest("/account/logout", {
        idempotencyKey: "i2-logout-replay",
        body: { changed: true },
        cookie: secondSession,
      })
    )
    expect(conflict.status).toBe(422)
    expect((await conflict.json()).code).toBe("IDEMPOTENCY_CONFLICT")
  })
})
