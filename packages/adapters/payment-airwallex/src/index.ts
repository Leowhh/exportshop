import crypto from "node:crypto"
import {
  PlatformError,
  type ExternalOperationAdapter,
} from "@exportshop/commerce-core"
import { normalizeMajorCurrencyAmount } from "@exportshop/tenant-config"

/**
 * T-601: Airwallex Payment Provider Adapter for HK / Overseas legal entities.
 * Supports global cards, Apple Pay, Google Pay, and 160+ local payment methods
 * via Airwallex PaymentIntents + Elements, with HMAC webhook verification and
 * lookup-before-retry idempotent capture & refund adapters.
 */

export interface AirwallexConfig {
  entityCountry: string
  clientId: string
  apiKey: string
  /** Sandbox: https://api-demo.airwallex.com | Production: https://api.airwallex.com */
  baseUrl?: string
  fetchImpl?: typeof fetch
}

export class AirwallexHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message)
    this.name = "AirwallexHttpError"
  }
}

/**
 * Enforces D-04 compliance boundary: CN mainland entities may not enable
 * Airwallex online standalone acquiring.
 */
export function assertAirwallexEntityAllowed(entityCountry: string): void {
  if (entityCountry.trim().toUpperCase() === "CN") {
    throw new PlatformError(
      "PAYMENT_PROVIDER_UNAVAILABLE",
      "Airwallex online acquiring is not permitted for CN mainland legal entities (D-04).",
      400,
      { entityCountry: "CN", provider: "airwallex" }
    )
  }
}

export interface AirwallexPaymentIntentInput {
  requestId: string
  merchantOrderId: string
  amount: number
  currency: string
  returnUrl?: string
  metadata?: Record<string, string>
}

export interface AirwallexPaymentIntentResult {
  intentId: string
  clientSecret: string
  status: string
  amount: number
  currency: string
}

export interface AirwallexCaptureRequest {
  paymentIntentId: string
  amount: number
  currency: string
}

export interface AirwallexRefundRequest {
  paymentIntentId: string
  amount: number
  currency: string
  reason?: string
}

export interface AirwallexOperationResult {
  providerRef: string
  status: string
}

export class AirwallexClient {
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch
  private cachedToken: { token: string; expiresAt: number } | null = null

  constructor(private readonly config: AirwallexConfig) {
    assertAirwallexEntityAllowed(config.entityCountry)
    this.baseUrl = (config.baseUrl ?? "https://api-demo.airwallex.com").replace(
      /\/+$/,
      ""
    )
    this.fetchFn = config.fetchImpl ?? fetch
  }

  async getAccessToken(now = Date.now()): Promise<string> {
    if (this.cachedToken && this.cachedToken.expiresAt > now + 60_000) {
      return this.cachedToken.token
    }
    const res = await this.fetchFn(`${this.baseUrl}/api/v1/authentication/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-client-id": this.config.clientId,
        "x-api-key": this.config.apiKey,
      },
    })
    if (!res.ok) {
      throw new AirwallexHttpError(
        res.status,
        `Airwallex auth failed (${res.status})`
      )
    }
    const json = (await res.json()) as { token?: string; expires_at?: string }
    if (!json.token) {
      throw new Error("Airwallex auth response missing token")
    }
    const expiresAt = json.expires_at
      ? Date.parse(json.expires_at)
      : now + 25 * 60_000
    this.cachedToken = { token: json.token, expiresAt }
    return json.token
  }

  async createPaymentIntent(
    input: AirwallexPaymentIntentInput
  ): Promise<AirwallexPaymentIntentResult> {
    const token = await this.getAccessToken()
    const currency = input.currency.toUpperCase()
    const amount = normalizeMajorCurrencyAmount(input.amount, currency)

    const res = await this.fetchFn(
      `${this.baseUrl}/api/v1/pa/payment_intents/create`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          request_id: input.requestId,
          merchant_order_id: input.merchantOrderId,
          amount,
          currency,
          ...(input.returnUrl ? { return_url: input.returnUrl } : {}),
          ...(input.metadata ? { metadata: input.metadata } : {}),
        }),
      }
    )

    if (!res.ok) {
      const text = await res.text().catch(() => "")
      throw new AirwallexHttpError(
        res.status,
        `Airwallex createPaymentIntent failed (${res.status}): ${text}`
      )
    }

    const data = (await res.json()) as {
      id?: string
      client_secret?: string
      status?: string
      amount?: number
      currency?: string
    }
    if (!data.id || !data.client_secret) {
      throw new Error("Airwallex PaymentIntent response missing id/client_secret")
    }
    return {
      intentId: data.id,
      clientSecret: data.client_secret,
      status: data.status ?? "REQUIRES_PAYMENT_METHOD",
      amount: data.amount ?? amount,
      currency: (data.currency ?? currency).toUpperCase(),
    }
  }

  createCaptureAdapter(): ExternalOperationAdapter<
    AirwallexCaptureRequest,
    AirwallexOperationResult
  > {
    return {
      provider: "airwallex",
      capabilities: { idempotencyKey: true, lookup: true },

      execute: async (req, ctx) => {
        const token = await this.getAccessToken()
        const currency = req.currency.toUpperCase()
        const amount = normalizeMajorCurrencyAmount(req.amount, currency)
        const res = await this.fetchFn(
          `${this.baseUrl}/api/v1/pa/payment_intents/${encodeURIComponent(req.paymentIntentId)}/capture`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              request_id: ctx.idempotencyKey,
              amount,
            }),
          }
        )
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          throw new AirwallexHttpError(
            res.status,
            `Airwallex capture failed (${res.status}): ${text}`,
            res.status === 409 ? "ALREADY_CAPTURED" : undefined
          )
        }
        const data = (await res.json()) as { id?: string; status?: string }
        return {
          providerRef: data.id ?? req.paymentIntentId,
          status: data.status ?? "SUCCEEDED",
        }
      },

      lookup: async (ctx) => {
        if (!ctx.providerRef) return null
        const token = await this.getAccessToken()
        const res = await this.fetchFn(
          `${this.baseUrl}/api/v1/pa/payment_intents/${encodeURIComponent(ctx.providerRef)}`,
          {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
          }
        )
        if (res.status === 404) return null
        if (!res.ok) {
          throw new AirwallexHttpError(
            res.status,
            `Airwallex intent lookup failed (${res.status})`
          )
        }
        const data = (await res.json()) as { id?: string; status?: string }
        if (data.status !== "SUCCEEDED") return null
        return {
          providerRef: data.id ?? ctx.providerRef,
          status: data.status,
        }
      },

      isAlreadyDone: (err) =>
        err instanceof AirwallexHttpError &&
        (err.status === 409 || err.code === "ALREADY_CAPTURED"),
    }
  }

  createRefundAdapter(): ExternalOperationAdapter<
    AirwallexRefundRequest,
    AirwallexOperationResult
  > {
    return {
      provider: "airwallex",
      capabilities: { idempotencyKey: true, lookup: true },

      execute: async (req, ctx) => {
        const token = await this.getAccessToken()
        const currency = req.currency.toUpperCase()
        const amount = normalizeMajorCurrencyAmount(req.amount, currency)
        const res = await this.fetchFn(`${this.baseUrl}/api/v1/pa/refunds/create`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            request_id: ctx.idempotencyKey,
            payment_intent_id: req.paymentIntentId,
            amount,
            ...(req.reason ? { reason: req.reason } : {}),
          }),
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          throw new AirwallexHttpError(
            res.status,
            `Airwallex refund failed (${res.status}): ${text}`,
            res.status === 409 ? "ALREADY_REFUNDED" : undefined
          )
        }
        const data = (await res.json()) as { id?: string; status?: string }
        if (!data.id) {
          throw new Error("Airwallex refund response missing id")
        }
        return {
          providerRef: data.id,
          status: data.status ?? "RECEIVED",
        }
      },

      lookup: async (ctx) => {
        const token = await this.getAccessToken()
        const res = await this.fetchFn(
          `${this.baseUrl}/api/v1/pa/refunds?request_id=${encodeURIComponent(ctx.idempotencyKey)}`,
          {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
          }
        )
        if (res.status === 404) return null
        if (!res.ok) {
          throw new AirwallexHttpError(
            res.status,
            `Airwallex refund lookup failed (${res.status})`
          )
        }
        const data = (await res.json()) as {
          items?: Array<{ id?: string; status?: string }>
        }
        const found = data.items?.[0]
        if (!found?.id) return null
        return {
          providerRef: found.id,
          status: found.status ?? "SUCCEEDED",
        }
      },

      isAlreadyDone: (err) =>
        err instanceof AirwallexHttpError &&
        (err.status === 409 || err.code === "ALREADY_REFUNDED"),
    }
  }
}

export function verifyAirwallexWebhookSignature(input: {
  rawBody: string
  timestampHeader: string | undefined
  signatureHeader: string | undefined
  webhookSecret: string
  toleranceSeconds?: number
  nowMs?: number
}): boolean {
  if (!input.timestampHeader || !input.signatureHeader || !input.webhookSecret) {
    return false
  }
  const ts = Number(input.timestampHeader)
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000)
  const tolerance = input.toleranceSeconds ?? 300
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > tolerance) {
    return false
  }
  const valueToDigest = `${input.timestampHeader}${input.rawBody}`
  const expected = crypto
    .createHmac("sha256", input.webhookSecret)
    .update(valueToDigest)
    .digest("hex")
  const a = Buffer.from(input.signatureHeader.trim().toLowerCase(), "utf8")
  const b = Buffer.from(expected.toLowerCase(), "utf8")
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export interface NormalizedAirwallexWebhookEvent {
  provider: "airwallex"
  eventId: string
  eventType: "payment.succeeded" | "payment.failed" | "refund.succeeded" | "ignored"
  paymentRef: string
  refundRef?: string
  currency?: string
  amount?: number
  cartId?: string
}

export function normalizeAirwallexWebhookEvent(
  payload: Record<string, unknown>
): NormalizedAirwallexWebhookEvent {
  const eventId = String(payload.id ?? "").trim()
  const name = String(payload.name ?? "").trim()
  const data = (payload.data ?? {}) as Record<string, unknown>
  const obj = (data.object ?? data) as Record<string, unknown>
  const metadata = (obj.metadata ?? {}) as Record<string, unknown>

  if (!eventId) {
    throw new Error("Airwallex webhook missing event id")
  }

  let eventType: NormalizedAirwallexWebhookEvent["eventType"] = "ignored"
  if (name === "payment_intent.succeeded") eventType = "payment.succeeded"
  else if (name === "payment_intent.payment_failed") eventType = "payment.failed"
  else if (name === "refund.succeeded") eventType = "refund.succeeded"

  const paymentRef = String(
    obj.payment_intent_id ?? obj.id ?? ""
  ).trim()

  return {
    provider: "airwallex",
    eventId,
    eventType,
    paymentRef,
    ...(name === "refund.succeeded" && typeof obj.id === "string"
      ? { refundRef: obj.id }
      : {}),
    ...(typeof obj.currency === "string"
      ? { currency: obj.currency.toUpperCase() }
      : {}),
    ...(typeof obj.amount === "number" ? { amount: obj.amount } : {}),
    ...(typeof metadata.cart_id === "string"
      ? { cartId: metadata.cart_id }
      : {}),
  }
}
