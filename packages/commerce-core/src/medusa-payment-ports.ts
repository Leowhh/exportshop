import {
  normalizeMajorCurrencyAmount,
  toMinorCurrencyUnits,
  type SalesMode,
} from "@exportshop/tenant-config"
import type { CompleteCartState } from "./domain-services.js"
import type { ExternalOperationAdapter } from "./external-operation.js"

export interface RefundRequestPayload {
  paymentRef: string
  amount: number
  currency: string
  reason: string
}

export interface RefundResultPayload {
  providerRef: string
}

export interface MedusaCartLoaderOptions {
  medusaBaseUrl: string
  adminApiKey: string
  fetchImpl?: typeof fetch
}

/**
 * Loads authoritative server-side cart state from Medusa Admin API into `CompleteCartState`
 * so webhook processing NEVER trusts amounts from untrusted payloads (PRD A-08).
 */
export function createMedusaAdminCartLoader(options: MedusaCartLoaderOptions) {
  const baseUrl = options.medusaBaseUrl.replace(/\/+$/, "")
  const fetchFn = options.fetchImpl ?? globalThis.fetch

  return async function loadCart(cartId: string): Promise<CompleteCartState | null> {
    const res = await fetchFn(
      `${baseUrl}/admin/carts/${encodeURIComponent(cartId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Basic ${Buffer.from(`${options.adminApiKey}:`).toString("base64")}`,
          "Content-Type": "application/json",
        },
      }
    )

    if (res.status === 404) return null
    if (!res.ok) {
      throw new Error(`Medusa cart loader failed with HTTP ${res.status} for cart ${cartId}`)
    }

    const data = (await res.json()) as {
      cart?: {
        id: string
        email?: string | null
        customer_id?: string | null
        currency_code?: string
        total?: number
        metadata?: Record<string, unknown>
        items?: Array<{
          variant_id?: string
          variant_sku?: string
          title?: string
          quantity?: number
          unit_price?: number
          metadata?: Record<string, unknown>
        }>
        shipping_address?: Record<string, unknown>
        billing_address?: Record<string, unknown>
      }
    }

    const raw = data.cart
    if (!raw || !raw.email || !raw.currency_code) return null

    const currencyCode = raw.currency_code.toLowerCase()
    const total = normalizeMajorCurrencyAmount(Number(raw.total ?? 0), currencyCode)
    const lockedSnapshot =
      typeof raw.metadata?.locked_payment_snapshot_amount === "number"
        ? normalizeMajorCurrencyAmount(
            raw.metadata.locked_payment_snapshot_amount,
            currencyCode
          )
        : total

    return {
      cartId: raw.id,
      email: raw.email.trim().toLowerCase(),
      customerId: raw.customer_id ?? null,
      locale: String(raw.metadata?.locale ?? "en"),
      currencyCode,
      currentCartTotal: total,
      lockedPaymentSnapshotAmount: lockedSnapshot,
      items: (raw.items ?? []).map((it) => ({
        variantId: String(it.variant_id ?? ""),
        sku: String(it.variant_sku ?? ""),
        title: String(it.title ?? ""),
        quantity: Number(it.quantity ?? 1),
        unitPrice: normalizeMajorCurrencyAmount(Number(it.unit_price ?? 0), currencyCode),
        salesMode: (it.metadata?.sales_mode as SalesMode) ?? "online_purchase",
        isPublished: it.metadata?.unpublished !== true,
        availableInventory: Number(it.metadata?.available_inventory ?? it.quantity ?? 1),
      })),
      shippingAddress: raw.shipping_address ?? {},
      billingAddress: raw.billing_address ?? raw.shipping_address ?? {},
    }
  }
}

/**
 * Stripe refund adapter implementing `ExternalOperationAdapter` with deterministic
 * `Idempotency-Key` header and `lookup` pre-check (O-02).
 */
export function createStripeRefundAdapter(options: {
  apiKey: string
  apiBaseUrl?: string
  fetchImpl?: typeof fetch
}): ExternalOperationAdapter<RefundRequestPayload, RefundResultPayload> {
  const baseUrl = (options.apiBaseUrl ?? "https://api.stripe.com").replace(/\/+$/, "")
  const fetchFn = options.fetchImpl ?? globalThis.fetch

  return {
    provider: "stripe",
    capabilities: {
      idempotencyKey: true,
      lookup: true,
    },
    async execute(req, ctx) {
      const form = new URLSearchParams()
      if (req.paymentRef.startsWith("ch_")) {
        form.set("charge", req.paymentRef)
      } else {
        form.set("payment_intent", req.paymentRef)
      }
      form.set("amount", String(toMinorCurrencyUnits(req.amount, req.currency)))
      form.set("metadata[platform_idempotency_key]", ctx.idempotencyKey)

      const res = await fetchFn(`${baseUrl}/v1/refunds`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": ctx.idempotencyKey,
        },
        body: form.toString(),
      })

      const json = (await res.json()) as {
        id?: string
        error?: { code?: string; message?: string }
      }
      if (!res.ok || !json.id) {
        const err = new Error(json.error?.message ?? `Stripe refund failed (${res.status})`) as Error & {
          status?: number
          code?: string
        }
        err.status = res.status
        err.code = json.error?.code
        throw err
      }

      return { providerRef: json.id }
    },
    async lookup(ctx) {
      if (!ctx.providerRef) return null
      const res = await fetchFn(
        `${baseUrl}/v1/refunds/${encodeURIComponent(ctx.providerRef)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${options.apiKey}` },
        }
      )
      if (res.status === 404) return null
      if (!res.ok) return null
      const json = (await res.json()) as { id?: string; status?: string }
      if (json.id && (json.status === "succeeded" || json.status === "pending")) {
        return { providerRef: json.id }
      }
      return null
    },
    isAlreadyDone(err) {
      const code = (err as { code?: string } | null)?.code
      return code === "charge_already_refunded"
    },
    isPermanentFailure(err) {
      const status = (err as { status?: number } | null)?.status
      return typeof status === "number" && status >= 400 && status < 500 && status !== 429
    },
  }
}

/**
 * PayPal capture refund adapter implementing `ExternalOperationAdapter` with
 * deterministic `PayPal-Request-Id` header and OAuth token exchange (O-02).
 */
export function createPayPalRefundAdapter(options: {
  clientId: string
  clientSecret: string
  apiBaseUrl?: string
  fetchImpl?: typeof fetch
}): ExternalOperationAdapter<RefundRequestPayload, RefundResultPayload> {
  const baseUrl = (options.apiBaseUrl ?? "https://api-m.sandbox.paypal.com").replace(
    /\/+$/,
    ""
  )
  const fetchFn = options.fetchImpl ?? globalThis.fetch

  async function getAccessToken(): Promise<string> {
    const auth = Buffer.from(`${options.clientId}:${options.clientSecret}`).toString(
      "base64"
    )
    const res = await fetchFn(`${baseUrl}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    })
    if (!res.ok) {
      throw new Error(`PayPal OAuth token request failed (${res.status})`)
    }
    const json = (await res.json()) as { access_token?: string }
    if (!json.access_token) throw new Error("PayPal OAuth response missing access_token")
    return json.access_token
  }

  return {
    provider: "paypal",
    capabilities: {
      idempotencyKey: true,
      lookup: true,
    },
    async execute(req, ctx) {
      const token = await getAccessToken()
      const amountValue = normalizeMajorCurrencyAmount(req.amount, req.currency).toFixed(
        req.currency.toLowerCase() === "jpy" ? 0 : 2
      )

      const res = await fetchFn(
        `${baseUrl}/v2/payments/captures/${encodeURIComponent(req.paymentRef)}/refund`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "PayPal-Request-Id": ctx.idempotencyKey,
          },
          body: JSON.stringify({
            amount: {
              value: amountValue,
              currency_code: req.currency.toUpperCase(),
            },
            note_to_payer: req.reason,
          }),
        }
      )

      const json = (await res.json()) as {
        id?: string
        name?: string
        message?: string
      }
      if (!res.ok || !json.id) {
        const err = new Error(json.message ?? `PayPal refund failed (${res.status})`) as Error & {
          status?: number
          code?: string
        }
        err.status = res.status
        err.code = json.name
        throw err
      }
      return { providerRef: json.id }
    },
    async lookup(ctx) {
      if (!ctx.providerRef) return null
      const token = await getAccessToken()
      const res = await fetchFn(
        `${baseUrl}/v2/payments/refunds/${encodeURIComponent(ctx.providerRef)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
        }
      )
      if (!res.ok) return null
      const json = (await res.json()) as { id?: string; status?: string }
      if (json.id && (json.status === "COMPLETED" || json.status === "PENDING")) {
        return { providerRef: json.id }
      }
      return null
    },
    isAlreadyDone(err) {
      const code = (err as { code?: string } | null)?.code
      return code === "CAPTURE_FULLY_REFUNDED"
    },
    isPermanentFailure(err) {
      const status = (err as { status?: number } | null)?.status
      return typeof status === "number" && status >= 400 && status < 500 && status !== 429
    },
  }
}
