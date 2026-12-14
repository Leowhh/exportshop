import crypto from "node:crypto"
import type {
  DropshipPushRequest,
  DropshipPushResult,
  ExternalOperationAdapter,
  ShipmentPackageStatus,
} from "@exportshop/commerce-core"

/**
 * T-402: Dropship supplier fulfillment adapter with O-08 deduplicated push
 * (`Idempotency-Key: dropship:{packageId}` + lookup-before-retry) and signed
 * tracking callback parser.
 */

export interface DropshipAdapterConfig {
  provider: string
  baseUrl: string
  apiKey: string
  fetchImpl?: typeof fetch
}

export class DropshipHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message)
    this.name = "DropshipHttpError"
  }
}

export function createDropshipSupplierAdapter(
  config: DropshipAdapterConfig
): ExternalOperationAdapter<DropshipPushRequest, DropshipPushResult> {
  const fetchFn = config.fetchImpl ?? fetch
  const baseUrl = config.baseUrl.replace(/\/+$/, "")

  return {
    provider: config.provider,
    capabilities: {
      idempotencyKey: true,
      lookup: true,
    },

    async execute(
      req: DropshipPushRequest,
      ctx: { idempotencyKey: string }
    ): Promise<DropshipPushResult> {
      const res = await fetchFn(`${baseUrl}/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.apiKey}`,
          "idempotency-key": ctx.idempotencyKey,
        },
        body: JSON.stringify({
          external_reference: req.packageId,
          order_id: req.orderId,
          location_id: req.locationId,
          shipping_address: req.shippingAddress,
          items: req.items.map((item) => ({
            line_id: item.lineId,
            variant_id: item.variantId,
            sku: item.sku,
            quantity: item.quantity,
            unit_price: item.unitPrice,
            customs: item.customs,
          })),
        }),
      })

      if (!res.ok) {
        const text = await res.text().catch(() => "")
        throw new DropshipHttpError(
          res.status,
          `Dropship supplier push failed (${res.status}): ${text}`,
          res.status === 409 ? "ALREADY_EXISTS" : undefined
        )
      }

      const data = (await res.json()) as {
        supplier_order_id?: string
        id?: string
        carrier?: string
        tracking_number?: string
      }
      const providerRef = data.supplier_order_id ?? data.id
      if (!providerRef) {
        throw new Error("Dropship supplier response missing supplier_order_id")
      }

      return {
        providerRef,
        ...(data.carrier ? { carrier: data.carrier } : {}),
        ...(data.tracking_number
          ? { trackingNumber: data.tracking_number }
          : {}),
      }
    },

    async lookup(ctx: {
      idempotencyKey: string
      providerRef?: string
    }): Promise<DropshipPushResult | null> {
      const query = ctx.providerRef
        ? `supplier_order_id=${encodeURIComponent(ctx.providerRef)}`
        : `idempotency_key=${encodeURIComponent(ctx.idempotencyKey)}`

      const res = await fetchFn(`${baseUrl}/orders/lookup?${query}`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
        },
      })

      if (res.status === 404) {
        return null
      }
      if (!res.ok) {
        throw new DropshipHttpError(
          res.status,
          `Dropship supplier lookup failed (${res.status})`
        )
      }

      const data = (await res.json()) as {
        supplier_order_id?: string
        id?: string
        carrier?: string
        tracking_number?: string
      }
      const providerRef = data.supplier_order_id ?? data.id
      if (!providerRef) return null

      return {
        providerRef,
        ...(data.carrier ? { carrier: data.carrier } : {}),
        ...(data.tracking_number
          ? { trackingNumber: data.tracking_number }
          : {}),
      }
    },

    isAlreadyDone(err: unknown): boolean {
      return (
        err instanceof DropshipHttpError &&
        (err.status === 409 || err.code === "ALREADY_EXISTS")
      )
    },

    isPermanentFailure(err: unknown): boolean {
      return (
        err instanceof DropshipHttpError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 409 &&
        err.status !== 429
      )
    },
  }
}

export interface DropshipTrackingCallback {
  eventId: string
  packageId: string
  supplierOrderRef: string
  carrier: string
  trackingNumber: string
  status: ShipmentPackageStatus
  checkpointMessage?: string
}

export function verifyDropshipCallbackSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false
  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex")
  const a = Buffer.from(signatureHeader.trim().toLowerCase(), "utf8")
  const b = Buffer.from(expected.toLowerCase(), "utf8")
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function parseDropshipTrackingCallback(
  payload: Record<string, unknown>
): DropshipTrackingCallback {
  const packageId = String(payload.external_reference ?? payload.package_id ?? "").trim()
  const supplierOrderRef = String(payload.supplier_order_id ?? "").trim()
  const carrier = String(payload.carrier ?? "").trim()
  const trackingNumber = String(payload.tracking_number ?? "").trim()
  const rawStatus = String(payload.status ?? "shipped").trim().toLowerCase()

  if (!packageId || !trackingNumber) {
    throw new Error("Dropship callback requires external_reference and tracking_number")
  }

  const statusMap: Record<string, ShipmentPackageStatus> = {
    label_created: "label_created",
    shipped: "shipped",
    in_transit: "in_transit",
    delivered: "delivered",
    canceled: "canceled",
  }
  const status = statusMap[rawStatus] ?? "shipped"
  const eventId =
    typeof payload.event_id === "string" && payload.event_id.trim()
      ? payload.event_id.trim()
      : crypto
          .createHash("sha256")
          .update(`${packageId}:${trackingNumber}:${status}`)
          .digest("hex")

  return {
    eventId,
    packageId,
    supplierOrderRef,
    carrier: carrier || "unknown",
    trackingNumber,
    status,
    ...(typeof payload.message === "string"
      ? { checkpointMessage: payload.message }
      : {}),
  }
}
