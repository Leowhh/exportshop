import crypto from "node:crypto"
import {
  PlatformError,
  type ExternalOperationAdapter,
} from "@exportshop/commerce-core"
import { normalizeMajorCurrencyAmount } from "@exportshop/tenant-config"

/**
 * T-603: Mainland China (CN) Direct-Contracted Cross-Border Payment Acquiring
 * Adapter Skeleton (compatible with Oceanpayment / LianLian Pay).
 * Complies with D-04 for CN legal entities that cannot use Stripe/Airwallex.
 */

export type CnDirectGatewayId = "oceanpayment" | "lianlian"

export interface CnDirectPaymentConfig {
  provider: CnDirectGatewayId
  entityCountry: string
  merchantId: string
  terminalId: string
  secretKey: string
  baseUrl: string
  fetchImpl?: typeof fetch
}

export interface CnDirectRefundRequest {
  providerPaymentId: string
  amount: number
  currency: string
  reason?: string
}

export interface CnDirectOperationResult {
  providerRef: string
  status: string
}

export function verifyCnDirectWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secretKey: string
): boolean {
  if (!signatureHeader || !secretKey) return false
  const expected = crypto
    .createHmac("sha256", secretKey)
    .update(rawBody)
    .digest("hex")
  const a = Buffer.from(signatureHeader.trim().toLowerCase(), "utf8")
  const b = Buffer.from(expected.toLowerCase(), "utf8")
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export class CnDirectPaymentClient {
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch

  constructor(private readonly config: CnDirectPaymentConfig) {
    if (config.entityCountry.trim().toUpperCase() !== "CN") {
      throw new PlatformError(
        "PAYMENT_PROVIDER_UNAVAILABLE",
        `CN direct acquiring gateway (${config.provider}) is intended for CN legal entities.`,
        400,
        { entityCountry: config.entityCountry, provider: config.provider }
      )
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, "")
    this.fetchFn = config.fetchImpl ?? fetch
  }

  createRefundAdapter(): ExternalOperationAdapter<
    CnDirectRefundRequest,
    CnDirectOperationResult
  > {
    return {
      provider: this.config.provider,
      capabilities: { idempotencyKey: true, lookup: true },

      execute: async (req, ctx) => {
        const currency = req.currency.toUpperCase()
        const amount = normalizeMajorCurrencyAmount(req.amount, currency)
        const payload = JSON.stringify({
          merchant_id: this.config.merchantId,
          terminal_id: this.config.terminalId,
          request_id: ctx.idempotencyKey,
          payment_id: req.providerPaymentId,
          amount,
          currency,
          ...(req.reason ? { reason: req.reason } : {}),
        })
        const signature = crypto
          .createHmac("sha256", this.config.secretKey)
          .update(payload)
          .digest("hex")

        const res = await this.fetchFn(`${this.baseUrl}/v1/refunds`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-signature": signature,
            "idempotency-key": ctx.idempotencyKey,
          },
          body: payload,
        })

        if (!res.ok) {
          const err = new Error(
            `${this.config.provider} refund failed (${res.status})`
          ) as Error & { status?: number }
          err.status = res.status
          throw err
        }

        const data = (await res.json()) as { refund_id?: string; status?: string }
        if (!data.refund_id) {
          throw new Error(`${this.config.provider} response missing refund_id`)
        }
        return {
          providerRef: data.refund_id,
          status: data.status ?? "succeeded",
        }
      },

      lookup: async (ctx) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/v1/refunds/lookup?request_id=${encodeURIComponent(ctx.idempotencyKey)}`,
          {
            method: "GET",
            headers: { "x-merchant-id": this.config.merchantId },
          }
        )
        if (res.status === 404) return null
        if (!res.ok) {
          throw new Error(`${this.config.provider} lookup failed (${res.status})`)
        }
        const data = (await res.json()) as { refund_id?: string; status?: string }
        if (!data.refund_id) return null
        return {
          providerRef: data.refund_id,
          status: data.status ?? "succeeded",
        }
      },

      isAlreadyDone: (err) => (err as { status?: number })?.status === 409,
    }
  }
}
