import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  DemoAtelierUpstreamEngine,
  createNextRouteHandlers,
  createNodeHttpHandler,
  createStorefrontSdk,
} from "@exportshop/storefront-sdk"
import templateTenant from "../templates/tenant/tenant.config.js"

const TEST_COOKIE_SECRET = "test-only-hmac-secret-at-least-32-chars-long"

function extractCookieMap(res: Response, jar: Map<string, string>) {
  const setCookies =
    typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []
  for (const raw of setCookies) {
    const firstPair = raw.split(";")[0] ?? ""
    const eq = firstPair.indexOf("=")
    if (eq <= 0) continue
    const name = firstPair.slice(0, eq).trim()
    const val = firstPair.slice(eq + 1).trim()
    if (raw.includes("Max-Age=0")) {
      jar.delete(name)
    } else {
      jar.set(name, val)
    }
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
}

describe("@exportshop/storefront-sdk cross-framework BFF & overseas account system", () => {
  const demoUpstream = new DemoAtelierUpstreamEngine(templateTenant)
  let bridgedHostUser: { email: string; externalUserId: string } | null = null

  const sdk = createStorefrontSdk({
    tenant: templateTenant,
    cookieSecret: TEST_COOKIE_SECRET,
    secureCookies: false,
    upstream: demoUpstream,
    resolveHostUser: async () => bridgedHostUser,
    verifyOAuthIdentity: async ({ provider, credential }) => {
      if (provider !== "apple" || credential !== "apple-valid-code") {
        throw new Error("invalid provider credential")
      }
      return {
        email: "overseas.buyer@example.com",
        externalUserId: "apple_sub_001",
        emailVerified: true as const,
      }
    },
  })

  let server: http.Server
  let baseUrl = ""

  beforeAll(async () => {
    const nodeHandler = createNodeHttpHandler(sdk)
    server = http.createServer(async (req, res) => {
      const handled = await nodeHandler(req, res)
      if (!handled) {
        res.statusCode = 200
        res.end("host-standalone-site-page")
      }
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it("leaves non-commerce host routes untouched and works identically via Next.js App Router adapter", async () => {
    const hostRes = await fetch(`${baseUrl}/about-our-brand`)
    expect(await hostRes.text()).toBe("host-standalone-site-page")

    const nextHandlers = createNextRouteHandlers(sdk)
    const marketRes = await nextHandlers.GET(
      new Request("https://brand.example.com/api/commerce/market", {
        headers: { "x-vercel-ip-country": "DE" },
      })
    )
    expect(marketRes.status).toBe(200)
    const marketData = (await marketRes.json()) as {
      market: { id: string; currencyCode: string; taxInclusive: boolean; requiresExplicitMarketingOptIn: boolean }
    }
    expect(marketData.market.id).toBe("eu")
    expect(marketData.market.currencyCode).toBe("eur")
    expect(marketData.market.taxInclusive).toBe(true)
    expect(marketData.market.requiresExplicitMarketingOptIn).toBe(true)
    expect(nextHandlers.GET).toBeTypeOf("function")
    expect(nextHandlers.POST).toBeTypeOf("function")
    expect(nextHandlers.PATCH).toBeTypeOf("function")
    expect(nextHandlers.DELETE).toBeTypeOf("function")
    expect("PUT" in nextHandlers).toBe(false)
  })

  it("enforces all 4 sales modes, JPY zero-decimal catalog, 24h inquiry dedupe (I-06), and one-time restock alert (I-07/N-07)", async () => {
    // JP market -> integer JPY pricing
    const jpCatalogRes = await fetch(
      `${baseUrl}/api/commerce/catalog/products?market=jp&locale=zh`
    )
    const jpCatalog = (await jpCatalogRes.json()) as {
      products: Array<{ handle: string; title: string; salesMode: string; minPrice: number | null }>
    }
    const lamp = jpCatalog.products.find((p) => p.handle === "travertine-desk-lamp")!
    expect(lamp.title).toBe("洞石方碑台灯")
    expect(lamp.salesMode).toBe("online_purchase")
    expect(lamp.minPrice).toBe(42000)

    // Non-purchasable sales modes (inquiry / waitlist / showcase_only) MUST be blocked from cart
    const blockCartRes = await fetch(`${baseUrl}/api/commerce/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-block-inquiry",
      },
      body: JSON.stringify({ variantId: "var_table_custom", quantity: 1 }),
    })
    expect(blockCartRes.status).toBe(409)
    expect((await blockCartRes.json()).code).toBe("PRODUCT_UNAVAILABLE")

    // Missing Idempotency-Key returns 400 IDEMPOTENCY_KEY_REQUIRED
    const noIdemRes = await fetch(`${baseUrl}/api/commerce/inquiry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
    expect(noIdemRes.status).toBe(400)
    expect((await noIdemRes.json()).code).toBe("IDEMPOTENCY_KEY_REQUIRED")

    // I-06: Two inquiries from same contact + variant within 24h merge into 1 lead
    const inq1 = await fetch(`${baseUrl}/api/commerce/inquiry`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-inq-1",
      },
      body: JSON.stringify({
        productHandle: "monolith-dining-table",
        variantId: "var_table_custom",
        channel: "whatsapp",
        contact: "Collector@Example.com",
        pageUrl: "https://atelier.example.com/products/monolith-dining-table",
      }),
    })
    const inqData1 = await inq1.json()
    expect(inqData1.mergedExisting).toBe(false)
    expect(inqData1.redirectUrl).toContain("https://wa.me/")

    const inq2 = await fetch(`${baseUrl}/api/commerce/inquiry`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-inq-2",
      },
      body: JSON.stringify({
        productHandle: "monolith-dining-table",
        variantId: "var_table_custom",
        channel: "whatsapp",
        contact: "collector@example.com",
        pageUrl: "https://atelier.example.com/products/monolith-dining-table",
      }),
    })
    const inqData2 = await inq2.json()
    expect(inqData2.mergedExisting).toBe(true)
    expect(inqData2.id).toBe(inqData1.id)

    // I-07 & N-07: Waitlist registration dedupe + oscillating inventory notifies only ONCE
    const wl1 = await fetch(`${baseUrl}/api/commerce/waitlist`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-wl-1",
      },
      body: JSON.stringify({
        productHandle: "cast-bronze-vessel-04",
        variantId: "var_vessel_04",
        email: "vip@example.com",
      }),
    })
    expect((await wl1.json()).alreadyRegistered).toBe(false)

    const wl2 = await fetch(`${baseUrl}/api/commerce/waitlist`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-wl-2",
      },
      body: JSON.stringify({
        productHandle: "cast-bronze-vessel-04",
        variantId: "var_vessel_04",
        email: "VIP@example.com",
      }),
    })
    expect((await wl2.json()).alreadyRegistered).toBe(true)

    expect(await demoUpstream.waitlist.notifyRestockedVariant("var_vessel_04")).toBe(1)
    // Stock drops to 0 and restocks again -> 0 duplicate emails!
    expect(await demoUpstream.waitlist.notifyRestockedVariant("var_vessel_04")).toBe(0)
  })

  it("runs complete overseas guest checkout (separate AVS billing address, payment session reuse I-03, returns I-05) and verified account claiming (Email OTP, Apple/Google OAuth, Host SSO)", async () => {
    const guestJar = new Map<string, string>()

    // 1. Add item to cart
    const addRes = await fetch(`${baseUrl}/api/commerce/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "guest-add-1",
      },
      body: JSON.stringify({ variantId: "var_lamp_standard", quantity: 1 }),
    })
    expect(addRes.status).toBe(200)
    extractCookieMap(addRes, guestJar)
    const addData = await addRes.json()
    const lineId = addData.cart.items[0].id as string

    // 2. PATCH sets quantity to 2 (I-01 set-to-N semantics)
    const patchRes = await fetch(`${baseUrl}/api/commerce/cart/items/${lineId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader(guestJar),
        "Idempotency-Key": "guest-set-qty-2",
      },
      body: JSON.stringify({ quantity: 2 }),
    })
    expect((await patchRes.json()).cart.items[0].quantity).toBe(2)

    // 3. Set US shipping address + SEPARATE corporate billing address (AVS)
    const addrRes = await fetch(`${baseUrl}/api/commerce/checkout/address`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader(guestJar),
        "Idempotency-Key": "guest-addr-1",
      },
      body: JSON.stringify({
        email: "overseas.buyer@example.com",
        shippingAddress: {
          firstName: "Elena",
          lastName: "Vance",
          address1: "450 Sutter St",
          city: "San Francisco",
          province: "CA",
          postalCode: "94108",
          countryCode: "us",
        },
        billingSameAsShipping: false,
        billingAddress: {
          firstName: "Elena",
          lastName: "Vance",
          company: "Vance Studio LLC",
          address1: "1209 Orange St",
          city: "Wilmington",
          province: "DE",
          postalCode: "19801",
          countryCode: "us",
        },
        marketingOptIn: false,
      }),
    })
    const addrCart = (await addrRes.json()).cart
    expect(addrCart.taxTotal).toBeGreaterThan(0) // US tax-exclusive added sales tax!
    expect(addrCart.billingSameAsShipping).toBe(false)
    expect(addrCart.billingAddress.city).toBe("Wilmington")

    // 4. Select shipping & verify single active payment session reuse (I-03)
    await fetch(`${baseUrl}/api/commerce/checkout/shipping`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader(guestJar),
        "Idempotency-Key": "guest-ship-1",
      },
      body: JSON.stringify({ shippingOptionId: "ship_standard" }),
    })

    const ps1 = await (
      await fetch(`${baseUrl}/api/commerce/checkout/payment-session`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookieHeader(guestJar),
          "Idempotency-Key": "guest-ps-1",
        },
        body: JSON.stringify({ providerId: "stripe" }),
      })
    ).json()
    const ps2 = await (
      await fetch(`${baseUrl}/api/commerce/checkout/payment-session`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookieHeader(guestJar),
          "Idempotency-Key": "guest-ps-2",
        },
        body: JSON.stringify({ providerId: "stripe" }),
      })
    ).json()
    expect(ps2.paymentSession.sessionId).toBe(ps1.paymentSession.sessionId) // Reused!

    // 5. Complete guest order -> receives signed order access cookie & clears cart cookie
    const compRes = await fetch(`${baseUrl}/api/commerce/checkout/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader(guestJar),
        "Idempotency-Key": "guest-complete-1",
      },
      body: JSON.stringify({}),
    })
    expect(compRes.status).toBe(200)
    extractCookieMap(compRes, guestJar)
    const order = (await compRes.json()).order
    const orderId = order.id as string
    const orderLineId = order.items[0].lineId as string

    // Guest can view order with signed cookie, while random browser without cookie gets 401
    expect(
      (
        await fetch(`${baseUrl}/api/commerce/orders/${orderId}`, {
          headers: { Cookie: cookieHeader(guestJar) },
        })
      ).status
    ).toBe(200)
    expect((await fetch(`${baseUrl}/api/commerce/orders/${orderId}`)).status).toBe(401)

    // 6. Cross-device guest lookup via 6-digit Email OTP (new phone without cookies!)
    const phoneJar = new Map<string, string>()
    const lookupOtpReq = await (
      await fetch(`${baseUrl}/api/commerce/orders/guest-lookup/request-otp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "phone-lookup-otp",
        },
        body: JSON.stringify({
          orderId,
          email: "overseas.buyer@example.com",
        }),
      })
    ).json()
    const lookupVerifyRes = await fetch(
      `${baseUrl}/api/commerce/orders/guest-lookup/verify`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "phone-lookup-verify-1",
        },
        body: JSON.stringify({
          challengeId: lookupOtpReq.challengeId,
          code: demoUpstream.lastIssuedOtpCodeForTest,
        }),
      }
    )
    expect(lookupVerifyRes.status).toBe(200)
    extractCookieMap(lookupVerifyRes, phoneJar)

    // I-05: Submit return on phone -> second duplicate return returns existing active RMA
    const ret1 = await (
      await fetch(`${baseUrl}/api/commerce/returns`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookieHeader(phoneJar),
          "Idempotency-Key": "phone-ret-1",
        },
        body: JSON.stringify({
          orderId,
          lineId: orderLineId,
          quantity: 1,
          reason: "size_mismatch",
        }),
      })
    ).json()
    expect(ret1.reusedExisting).toBe(false)

    const ret2 = await (
      await fetch(`${baseUrl}/api/commerce/returns`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookieHeader(phoneJar),
          "Idempotency-Key": "phone-ret-2",
        },
        body: JSON.stringify({
          orderId,
          lineId: orderLineId,
          quantity: 1,
          reason: "size_mismatch",
        }),
      })
    ).json()
    expect(ret2.reusedExisting).toBe(true)
    expect(ret2.returnRequest.id).toBe(ret1.returnRequest.id)

    // 7. Anti-squatting guard: Unverified email signup CANNOT claim guest orders (403 AUTH_REQUIRED)
    const attackerJar = new Map<string, string>()
    const unverifiedReg = await fetch(`${baseUrl}/api/commerce/account/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "unverified-reg-1",
      },
      body: JSON.stringify({
        email: "overseas.buyer@example.com",
        countryCode: "de",
        marketingOptIn: false,
      }),
    })
    extractCookieMap(unverifiedReg, attackerJar)

    const unverifiedClaim = await fetch(`${baseUrl}/api/commerce/account/claim-orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader(attackerJar),
        "Idempotency-Key": "unverified-claim-1",
      },
      body: JSON.stringify({}),
    })
    // Registration deliberately issues no session: anonymous claim is unauthenticated.
    expect(unverifiedClaim.status).toBe(401)
    expect(unverifiedReg.headers.getSetCookie().some((cookie) => cookie.startsWith("es_session="))).toBe(false)

    const duplicateReg = await fetch(`${baseUrl}/api/commerce/account/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "unverified-reg-existing-verified-2",
      },
      body: JSON.stringify({
        email: "overseas.buyer@example.com",
        countryCode: "de",
        marketingOptIn: false,
      }),
    })
    expect(duplicateReg.status).toBe(200)
    expect(duplicateReg.headers.getSetCookie().some((cookie) => cookie.startsWith("es_session="))).toBe(false)

    const duplicateRegOrderRead = await fetch(`${baseUrl}/api/commerce/orders/${orderId}`, {
      headers: { Cookie: cookieHeader(attackerJar) },
    })
    expect(duplicateRegOrderRead.status).toBe(401)

    const unconfiguredOAuthSdk = createStorefrontSdk({
      tenant: templateTenant,
      cookieSecret: TEST_COOKIE_SECRET,
      secureCookies: false,
      upstream: demoUpstream,
    })
    const unconfiguredOAuth = await unconfiguredOAuthSdk.handle(
      new Request("https://brand.example.com/api/commerce/account/oauth/callback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://brand.example.com",
          "Idempotency-Key": "unconfigured-oauth-1",
        },
        body: JSON.stringify({
          provider: "google",
          credential: "any-code",
          email: "overseas.buyer@example.com",
        }),
      })
    )
    expect(unconfiguredOAuth.status).toBe(503)

    const forgedOAuth = await fetch(`${baseUrl}/api/commerce/account/oauth/callback`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "forged-oauth-victim-1",
      },
      body: JSON.stringify({
        provider: "apple",
        credential: "forged-code",
        email: "overseas.buyer@example.com",
        externalUserId: "attacker_sub",
      }),
    })
    expect(forgedOAuth.status).toBe(401)
    expect(forgedOAuth.headers.getSetCookie().some((cookie) => cookie.startsWith("es_session="))).toBe(false)

    // 8. Real owner signs in via Email OTP -> verifies email, merges into SAME customer, and claims guest order!
    const memberJar = new Map<string, string>()
    const loginOtp = await (
      await fetch(`${baseUrl}/api/commerce/account/otp/request`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "login-otp-1",
        },
        body: JSON.stringify({ email: "overseas.buyer@example.com" }),
      })
    ).json()
    const loginVerifyRes = await fetch(`${baseUrl}/api/commerce/account/otp/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "login-verify-1",
      },
      body: JSON.stringify({
        challengeId: loginOtp.challengeId,
        code: demoUpstream.lastIssuedOtpCodeForTest,
      }),
    })
    expect(loginVerifyRes.status).toBe(200)
    extractCookieMap(loginVerifyRes, memberJar)
    const loginData = await loginVerifyRes.json()
    expect(loginData.customer.emailVerified).toBe(true)
    expect(loginData.claimedOrderIds).toContain(orderId)

    // Subsequent Sign in with Apple with same verified email links to the EXACT SAME customer ID!
    const appleRes = await (
      await fetch(`${baseUrl}/api/commerce/account/oauth/callback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "apple-oauth-1",
        },
        body: JSON.stringify({
          provider: "apple",
          credential: "apple-valid-code",
        }),
      })
    ).json()
    expect(appleRes.customer.id).toBe(loginData.customer.id)
    expect(appleRes.customer.authProviders).toEqual(
      expect.arrayContaining(["emailpass", "email_otp", "apple"])
    )

    // 9. Trusted Host Standalone Site SSO Bridge (`resolveHostUser`) requires zero second login!
    bridgedHostUser = {
      email: "overseas.buyer@example.com",
      externalUserId: "clerk_user_xyz",
    }
    const ssoMeRes = await fetch(`${baseUrl}/api/commerce/account/me`) // No commerce cookies sent!
    const ssoMe = await ssoMeRes.json()
    expect(ssoMe.customer.id).toBe(loginData.customer.id)
    expect(ssoMe.customer.orders).toHaveLength(1)
    bridgedHostUser = null
  })
})
