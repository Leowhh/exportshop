import crypto from "node:crypto"

export interface CookieSecurityConfig {
  secret: string
  secure?: boolean
  cookiePrefix?: string
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url")
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8")
}

function signPayload(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(encodedPayload)
    .digest("base64url")
}

export function createPlatformAttemptReference(
  scope: string,
  subject: string,
  idempotencyKey: string
): string {
  return crypto
    .createHmac("sha256", "exportshop-internal-attempt-reference-v1")
    .update(JSON.stringify({ scope, subject, idempotencyKey }))
    .digest("base64url")
}

export function createSignedToken(payload: unknown, secret: string): string {
  const encoded = base64UrlEncode(JSON.stringify(payload))
  const sig = signPayload(encoded, secret)
  return `${encoded}.${sig}`
}

export function verifySignedToken<T>(token: string | undefined | null, secret: string): T | null {
  if (!token || typeof token !== "string") return null
  const dotIdx = token.indexOf(".")
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null

  const encoded = token.slice(0, dotIdx)
  const providedSig = token.slice(dotIdx + 1)
  const expectedSig = signPayload(encoded, secret)

  const a = Buffer.from(providedSig, "utf8")
  const b = Buffer.from(expectedSig, "utf8")
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null
  }

  try {
    return JSON.parse(base64UrlDecode(encoded)) as T
  } catch {
    return null
  }
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (!cookieHeader) return out
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=")
    if (eqIdx <= 0) continue
    const k = part.slice(0, eqIdx).trim()
    const v = part.slice(eqIdx + 1).trim()
    if (k) {
      try {
        out[k] = decodeURIComponent(v)
      } catch {
        out[k] = v
      }
    }
  }
  return out
}

export function serializeCookie(
  name: string,
  value: string,
  options: {
    maxAgeSeconds?: number
    httpOnly?: boolean
    secure?: boolean
    sameSite?: "Lax" | "Strict" | "None"
    path?: string
  } = {}
): string {
  const segments = [`${name}=${encodeURIComponent(value)}`]
  segments.push(`Path=${options.path ?? "/"}`)
  if (options.maxAgeSeconds !== undefined) {
    segments.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`)
  }
  if (options.httpOnly !== false) {
    segments.push("HttpOnly")
  }
  if (options.secure) {
    segments.push("Secure")
  }
  segments.push(`SameSite=${options.sameSite ?? "Lax"}`)
  return segments.join("; ")
}

export class StorefrontCookieManager {
  private readonly secret: string
  private readonly secure: boolean
  private readonly prefix: string

  constructor(config: CookieSecurityConfig) {
    if (!config.secret || config.secret.length < 16) {
      throw new Error("COMMERCE_COOKIE_SECRET must be at least 16 characters.")
    }
    this.secret = config.secret
    this.secure = config.secure ?? process.env.NODE_ENV === "production"
    this.prefix = config.cookiePrefix ?? "es"
  }

  get names() {
    return {
      cart: `${this.prefix}_cart`,
      orders: `${this.prefix}_orders`,
      session: `${this.prefix}_session`,
      market: `${this.prefix}_market`,
    }
  }

  readCartId(req: Request): string | null {
    const cookies = parseCookies(req.headers.get("cookie"))
    const data = verifySignedToken<{ cartId: string }>(
      cookies[this.names.cart],
      this.secret
    )
    return data?.cartId ?? null
  }

  buildCartCookie(cartId: string): string {
    const token = createSignedToken({ cartId }, this.secret)
    return serializeCookie(this.names.cart, token, {
      maxAgeSeconds: 30 * 86_400,
      httpOnly: true,
      secure: this.secure,
      sameSite: "Lax",
    })
  }

  clearCartCookie(): string {
    return serializeCookie(this.names.cart, "", {
      maxAgeSeconds: 0,
      httpOnly: true,
      secure: this.secure,
      sameSite: "Lax",
    })
  }

  readAuthorizedOrderIds(req: Request): string[] {
    const cookies = parseCookies(req.headers.get("cookie"))
    const data = verifySignedToken<{ orderIds: string[] }>(
      cookies[this.names.orders],
      this.secret
    )
    return Array.isArray(data?.orderIds) ? data.orderIds : []
  }

  buildOrderAccessCookie(newOrderId: string, existingIds: readonly string[]): string {
    const merged = [...new Set([newOrderId, ...existingIds])].slice(0, 20)
    const token = createSignedToken({ orderIds: merged }, this.secret)
    return serializeCookie(this.names.orders, token, {
      maxAgeSeconds: 90 * 86_400,
      httpOnly: true,
      secure: this.secure,
      sameSite: "Lax",
    })
  }

  readSessionCustomerId(req: Request): string | null {
    const cookies = parseCookies(req.headers.get("cookie"))
    const data = verifySignedToken<{ customerId: string; exp: number }>(
      cookies[this.names.session],
      this.secret
    )
    if (!data?.customerId || data.exp < Date.now()) return null
    return data.customerId
  }

  buildSessionCookie(customerId: string, ttlSeconds = 14 * 86_400): string {
    const token = createSignedToken(
      { customerId, exp: Date.now() + ttlSeconds * 1000 },
      this.secret
    )
    return serializeCookie(this.names.session, token, {
      maxAgeSeconds: ttlSeconds,
      httpOnly: true,
      secure: this.secure,
      sameSite: "Lax",
    })
  }

  clearSessionCookie(): string {
    return serializeCookie(this.names.session, "", {
      maxAgeSeconds: 0,
      httpOnly: true,
      secure: this.secure,
      sameSite: "Lax",
    })
  }

  readMarketPreference(req: Request): { marketId?: string; locale?: string } | null {
    const cookies = parseCookies(req.headers.get("cookie"))
    return verifySignedToken<{ marketId?: string; locale?: string }>(
      cookies[this.names.market],
      this.secret
    )
  }

  buildMarketCookie(pref: { marketId: string; locale: string }): string {
    const token = createSignedToken(pref, this.secret)
    return serializeCookie(this.names.market, token, {
      maxAgeSeconds: 365 * 86_400,
      httpOnly: false,
      secure: this.secure,
      sameSite: "Lax",
    })
  }
}

export function isSameOriginMutatingRequest(req: Request): boolean {
  const origin = req.headers.get("origin")
  if (!origin) {
    // Same-origin fetch without Origin header (e.g., server-side test or standard same-site navigation)
    const secFetchSite = req.headers.get("sec-fetch-site")
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      return false
    }
    return true
  }
  try {
    const reqUrl = new URL(req.url)
    const originUrl = new URL(origin)
    return originUrl.host === reqUrl.host
  } catch {
    return false
  }
}
