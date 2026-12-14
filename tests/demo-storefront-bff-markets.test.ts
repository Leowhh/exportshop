import { describe, expect, it } from "vitest"
import {
  DemoAtelierUpstreamEngine,
  MedusaHttpUpstreamEngine,
  createStorefrontSdk,
  type StorefrontSdkInstance,
} from "@exportshop/storefront-sdk"
import { demoTenant } from "../apps/demo-storefront/src/lib/demo-tenant"

const SECRET = "demo-storefront-test-secret-at-least-32-chars"

interface CookieJar {
  values: Map<string, string>
}

function setCookies(response: Response, jar: CookieJar) {
  const cookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter((value): value is string => Boolean(value))
  for (const cookie of cookies) {
    const pair = cookie.split(";")[0]
    if (!pair) continue
    const separator = pair.indexOf("=")
    const name = pair.slice(0, separator)
    const value = pair.slice(separator + 1)
    if (cookie.includes("Max-Age=0")) jar.values.delete(name)
    else jar.values.set(name, value)
  }
}

function cookieHeader(jar: CookieJar): string {
  return [...jar.values.entries()].map(([name, value]) => `${name}=${value}`).join("; ")
}

async function request(
  sdk: StorefrontSdkInstance,
  jar: CookieJar,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  key?: string
): Promise<{ status: number; body: any; response: Response }> {
  const headers = new Headers({ accept: "application/json" })
  if (jar.values.size) headers.set("cookie", cookieHeader(jar))
  if (body !== undefined) headers.set("content-type", "application/json")
  if (key) headers.set("idempotency-key", key)
  const response = await sdk.handle(
    new Request(`http://localhost:3000/api/commerce${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  )
  setCookies(response, jar)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null, response }
}

async function completeMarket(marketId: "us" | "eu") {
  const upstream = new DemoAtelierUpstreamEngine(demoTenant)
  const sdk = createStorefrontSdk({
    tenant: demoTenant,
    cookieSecret: SECRET,
    secureCookies: false,
    upstream,
  })
  const jar: CookieJar = { values: new Map() }
  const run = (method: "GET" | "POST", path: string, body?: unknown, key?: string) =>
    request(sdk, jar, method, path, body, key)

  const market = await run("GET", "/market")
  expect(market.status).toBe(200)
  const switched = await run(
    "POST",
    "/market",
    { marketId, locale: "en" },
    `test-${marketId}-market-switch`
  )
  expect(switched.status).toBe(200)

  const catalog = await run("GET", `/catalog/products?market=${marketId}&locale=en`)
  expect(catalog.status).toBe(200)
  const lamp = catalog.body.products.find((product: any) => product.handle === "travertine-desk-lamp")
  expect(lamp.salesMode).toBe("online_purchase")
  const variant = lamp.variants[0]
  const currency = marketId === "us" ? "usd" : "eur"
  expect(variant.currencyCode).toBe(currency)

  const added = await run(
    "POST",
    "/cart/items",
    { variantId: variant.variantId, quantity: 1 },
    `test-${marketId}-add`
  )
  expect(added.status).toBe(200)

  const address =
    marketId === "us"
      ? {
          firstName: "Demo",
          lastName: "Buyer",
          address1: "100 Demo Street",
          city: "New York",
          province: "NY",
          postalCode: "10001",
          countryCode: "us",
        }
      : {
          firstName: "Demo",
          lastName: "Buyer",
          address1: "10 Demo Straße",
          city: "Berlin",
          province: "BE",
          postalCode: "10115",
          countryCode: "de",
        }

  const addressed = await run(
    "POST",
    "/checkout/address",
    {
      email: `${marketId}@example.test`,
      shippingAddress: address,
      billingSameAsShipping: true,
      marketingOptIn: false,
    },
    `test-${marketId}-address`
  )
  expect(addressed.status).toBe(200)

  const shipped = await run(
    "POST",
    "/checkout/shipping",
    { shippingOptionId: "ship_standard" },
    `test-${marketId}-shipping`
  )
  expect(shipped.status).toBe(200)

  const session = await run(
    "POST",
    "/checkout/payment-session",
    { providerId: "stripe" },
    `test-${marketId}-session`
  )
  expect(session.status).toBe(200)
  expect(session.body.paymentSession.providerId).toBe("stripe")

  const completed = await run(
    "POST",
    "/checkout/complete",
    { paymentRef: "demo_complete_test" },
    `test-${marketId}-complete`
  )
  expect(completed.status).toBe(200)
  const order = completed.body.order
  expect(order.paymentStatus).toBe("captured")

  const fetched = await run("GET", `/orders/${order.id}`)
  expect(fetched.status).toBe(200)
  expect(fetched.body.order.id).toBe(order.id)

  // A fresh device has no order-access cookie until OTP verification.
  const freshJar: CookieJar = { values: new Map() }
  const denied = await request(sdk, freshJar, "GET", `/orders/${order.id}`)
  expect(denied.status).toBe(401)

  const otpRequested = await request(
    sdk,
    freshJar,
    "POST",
    "/orders/guest-lookup/request-otp",
    { email: `${marketId}@example.test`, orderId: order.id },
    `test-${marketId}-otp-request`
  )
  expect(otpRequested.status).toBe(200)
  const code = upstream.lastIssuedOtpCodeForTest
  expect(code).toMatch(/^\d{6}$/)

  const otpVerified = await request(
    sdk,
    freshJar,
    "POST",
    "/orders/guest-lookup/verify",
    { challengeId: otpRequested.body.challengeId, code },
    `test-${marketId}-otp-verify`
  )
  expect(otpVerified.status).toBe(200)
  expect(otpVerified.body.order.id).toBe(order.id)

  const fetchedOnNewDevice = await request(sdk, freshJar, "GET", `/orders/${order.id}`)
  expect(fetchedOnNewDevice.status).toBe(200)

  return { order, cart: shipped.body.cart, variant }
}

describe("demo-storefront Medusa capability boundary", () => {
  it("fails explicitly with 503 for unsupported payment/order/OTP/return methods", async () => {
    const upstream = new MedusaHttpUpstreamEngine({
      tenant: demoTenant,
      baseUrl: "https://medusa.example.test",
      publishableKey: "pk_test_not_a_real_key",
    })

    const unsupported: Array<[string, () => Promise<unknown>]> = [
      ["payment session", () => upstream.createOrReusePaymentSession({ cartId: "cart_1", providerId: "stripe" })],
      ["checkout completion", () => upstream.completeCheckout({ cartId: "cart_1", paymentRef: "demo_complete_test" })],
      ["order access", () => upstream.getOrder("ord_1")],
      ["guest OTP", () => upstream.requestEmailOtp({ email: "guest@example.test", locale: "en", purpose: "guest_order_lookup", orderId: "ord_1" })],
      ["return/refund", () => upstream.submitReturnRequest({ orderId: "ord_1", lineId: "line_1", quantity: 1, reason: "demo" })],
    ]

    for (const [capability, invoke] of unsupported) {
      await expect(invoke(), capability).rejects.toMatchObject({
        code: "BACKEND_UNAVAILABLE",
        statusCode: 503,
        details: { supported: false },
      })
    }
  })
})

describe("demo-storefront same-origin SDK market journeys (no Next server)", () => {
  it("never silently reprices a non-empty bag when adding another market's variant", async () => {
    const upstream = new DemoAtelierUpstreamEngine(demoTenant)
    const sdk = createStorefrontSdk({
      tenant: demoTenant,
      cookieSecret: SECRET,
      secureCookies: false,
      upstream,
    })
    const jar: CookieJar = { values: new Map() }
    const run = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, key?: string) =>
      request(sdk, jar, method, path, body, key)

    await run("POST", "/market", { marketId: "us", locale: "en" }, "market-guard-us")
    const usCatalog = await run("GET", "/catalog/products?market=us&locale=en")
    const usVariant = usCatalog.body.products[0].variants[0]
    const added = await run(
      "POST",
      "/cart/items",
      { variantId: usVariant.variantId, quantity: 1 },
      "market-guard-add-us"
    )
    expect(added.status).toBe(200)
    const usCartId = added.body.cart.id
    const usLineId = added.body.cart.items[0].id

    const euCatalog = await run("GET", "/catalog/products?market=eu&locale=zh")
    const euVariant = euCatalog.body.products[0].variants[0]
    const conflict = await run(
      "POST",
      "/cart/items",
      {
        variantId: euVariant.variantId,
        quantity: 1,
        marketId: "eu",
        locale: "zh",
      },
      "market-guard-add-eu-conflict"
    )
    expect(conflict.status).toBe(409)
    expect(conflict.body.code).toBe("PRICE_CHANGED")
    expect(conflict.body.details).toMatchObject({
      cartMarketId: "us",
      requestedMarketId: "eu",
    })

    const unchanged = await run("GET", "/cart")
    expect(unchanged.body.cart.id).toBe(usCartId)
    expect(unchanged.body.cart.marketId).toBe("us")
    expect(unchanged.body.cart.items).toHaveLength(1)

    const removed = await run(
      "DELETE",
      `/cart/items/${encodeURIComponent(usLineId)}`,
      undefined,
      "market-guard-empty-us"
    )
    expect(removed.status).toBe(200)
    expect(removed.body.cart.items).toHaveLength(0)

    // The failed first attempt used this same key/body. PRICE_CHANGED is
    // state-dependent and must not be replayed after the bag is emptied.
    const switched = await run(
      "POST",
      "/cart/items",
      {
        variantId: euVariant.variantId,
        quantity: 1,
        marketId: "eu",
        locale: "zh",
      },
      "market-guard-add-eu-conflict"
    )
    expect(switched.status).toBe(200)
    expect(switched.body.cart.id).not.toBe(usCartId)
    expect(switched.body.cart.marketId).toBe("eu")
    expect(switched.body.cart.locale).toBe("zh")
    expect(switched.body.cart.currencyCode).toBe("eur")
    expect(switched.body.cart.items).toHaveLength(1)

    const freshJar: CookieJar = { values: new Map() }
    const firstEuAdd = await request(
      sdk,
      freshJar,
      "POST",
      "/cart/items",
      { variantId: euVariant.variantId, quantity: 1, marketId: "eu", locale: "zh" },
      "market-guard-first-eu-add"
    )
    expect(firstEuAdd.status).toBe(200)
    expect(firstEuAdd.body.cart.marketId).toBe("eu")
    expect(firstEuAdd.body.cart.locale).toBe("zh")
    expect(firstEuAdd.body.cart.currencyCode).toBe("eur")
    const marketAfterFirstAdd = await request(sdk, freshJar, "GET", "/market")
    expect(marketAfterFirstAdd.body.market.id).toBe("eu")
    expect(marketAfterFirstAdd.body.locale).toBe("zh")
  })

  it("completes US USD tax-exclusive checkout and verifies guest OTP order access", async () => {
    const { order, cart, variant } = await completeMarket("us")
    expect(variant.price).toBe(280)
    expect(cart.taxInclusive).toBe(false)
    expect(cart.taxTotal).toBe(22.4)
    expect(cart.shippingTotal).toBe(15)
    expect(order.totalAmount).toBe(317.4)
  })

  it("completes EU EUR tax-inclusive checkout and verifies guest OTP order access", async () => {
    const { order, cart, variant } = await completeMarket("eu")
    expect(variant.price).toBe(260)
    expect(cart.taxInclusive).toBe(true)
    expect(cart.taxTotal).toBe(0)
    expect(cart.shippingTotal).toBe(12)
    expect(order.totalAmount).toBe(272)
  })
})
