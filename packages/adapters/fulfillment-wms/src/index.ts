import type {
  ExternalOperationAdapter,
  ShipmentPackageStatus,
} from "@exportshop/commerce-core"

/**
 * T-602: Overseas Warehouse WMS Adapter.
 * - Live warehouse inventory snapshot pull
 * - Idempotent outbound dispatch order creation (`ship:{packageId}` + lookup, O-03)
 * - Idempotent outbound cancellation (`ship-cancel:{packageId}`, O-04)
 * - Dispatch tracking webhook parser
 */

export interface WmsAdapterConfig {
  provider?: string
  baseUrl: string
  apiToken: string
  fetchImpl?: typeof fetch
}

export interface WmsOutboundRequest {
  packageId: string
  orderId: string
  warehouseCode: string
  shippingMethod: string
  recipient: {
    name: string
    country: string
    city: string
    postalCode: string
    line1: string
  }
  items: Array<{ sku: string; quantity: number }>
}

export interface WmsOutboundResult {
  providerRef: string
  status: string
  carrier?: string
  trackingNumber?: string
}

export interface WmsInventoryLevel {
  warehouseCode: string
  sku: string
  available: number
  reserved: number
}

export class WmsHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message)
    this.name = "WmsHttpError"
  }
}

export class OverseasWmsClient {
  private readonly provider: string
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch

  constructor(private readonly config: WmsAdapterConfig) {
    this.provider = config.provider ?? "wms"
    this.baseUrl = config.baseUrl.replace(/\/+$/, "")
    this.fetchFn = config.fetchImpl ?? fetch
  }

  async fetchInventorySnapshot(
    warehouseCode: string
  ): Promise<WmsInventoryLevel[]> {
    const res = await this.fetchFn(
      `${this.baseUrl}/warehouses/${encodeURIComponent(warehouseCode)}/inventory`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${this.config.apiToken}` },
      }
    )
    if (!res.ok) {
      throw new WmsHttpError(
        res.status,
        `WMS inventory snapshot failed (${res.status})`
      )
    }
    const data = (await res.json()) as {
      items?: Array<{ sku: string; available: number; reserved?: number }>
    }
    return (data.items ?? []).map((item) => ({
      warehouseCode,
      sku: item.sku,
      available: Math.max(0, Number(item.available) || 0),
      reserved: Math.max(0, Number(item.reserved) || 0),
    }))
  }

  createOutboundAdapter(): ExternalOperationAdapter<
    WmsOutboundRequest,
    WmsOutboundResult
  > {
    return {
      provider: this.provider,
      capabilities: { idempotencyKey: true, lookup: true },

      execute: async (req, ctx) => {
        const res = await this.fetchFn(`${this.baseUrl}/outbound-orders`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.config.apiToken}`,
            "idempotency-key": ctx.idempotencyKey,
          },
          body: JSON.stringify({
            external_order_no: ctx.idempotencyKey,
            order_id: req.orderId,
            warehouse_code: req.warehouseCode,
            shipping_method: req.shippingMethod,
            recipient: req.recipient,
            items: req.items,
          }),
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          throw new WmsHttpError(
            res.status,
            `WMS outbound creation failed (${res.status}): ${text}`,
            res.status === 409 ? "ALREADY_EXISTS" : undefined
          )
        }
        const data = (await res.json()) as {
          wms_order_id?: string
          status?: string
          carrier?: string
          tracking_number?: string
        }
        if (!data.wms_order_id) {
          throw new Error("WMS response missing wms_order_id")
        }
        return {
          providerRef: data.wms_order_id,
          status: data.status ?? "accepted",
          ...(data.carrier ? { carrier: data.carrier } : {}),
          ...(data.tracking_number
            ? { trackingNumber: data.tracking_number }
            : {}),
        }
      },

      lookup: async (ctx) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/outbound-orders/lookup?external_order_no=${encodeURIComponent(ctx.idempotencyKey)}`,
          {
            method: "GET",
            headers: { authorization: `Bearer ${this.config.apiToken}` },
          }
        )
        if (res.status === 404) return null
        if (!res.ok) {
          throw new WmsHttpError(
            res.status,
            `WMS outbound lookup failed (${res.status})`
          )
        }
        const data = (await res.json()) as {
          wms_order_id?: string
          status?: string
          carrier?: string
          tracking_number?: string
        }
        if (!data.wms_order_id) return null
        return {
          providerRef: data.wms_order_id,
          status: data.status ?? "accepted",
          ...(data.carrier ? { carrier: data.carrier } : {}),
          ...(data.tracking_number
            ? { trackingNumber: data.tracking_number }
            : {}),
        }
      },

      isAlreadyDone: (err) =>
        err instanceof WmsHttpError &&
        (err.status === 409 || err.code === "ALREADY_EXISTS"),
    }
  }

  createCancelAdapter(): ExternalOperationAdapter<
    { packageId: string; providerRef: string },
    { providerRef: string; canceled: boolean }
  > {
    return {
      provider: this.provider,
      capabilities: { idempotencyKey: true, lookup: true },

      execute: async (req, ctx) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/outbound-orders/${encodeURIComponent(req.providerRef)}/cancel`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${this.config.apiToken}`,
              "idempotency-key": ctx.idempotencyKey,
            },
          }
        )
        if (!res.ok) {
          throw new WmsHttpError(
            res.status,
            `WMS cancel failed (${res.status})`,
            res.status === 409 ? "ALREADY_CANCELED" : undefined
          )
        }
        return { providerRef: req.providerRef, canceled: true }
      },

      isAlreadyDone: (err) =>
        err instanceof WmsHttpError &&
        (err.status === 409 || err.code === "ALREADY_CANCELED"),
    }
  }
}

export function parseWmsDispatchCallback(payload: Record<string, unknown>): {
  packageId: string
  providerRef: string
  carrier: string
  trackingNumber: string
  status: ShipmentPackageStatus
} {
  const rawRef = String(payload.external_order_no ?? payload.package_id ?? "").trim()
  const packageId = rawRef.replace(/^ship:/, "")
  const providerRef = String(payload.wms_order_id ?? "").trim()
  const carrier = String(payload.carrier ?? "unknown").trim()
  const trackingNumber = String(payload.tracking_number ?? "").trim()
  const rawStatus = String(payload.status ?? "shipped").toLowerCase()

  if (!packageId || !trackingNumber) {
    throw new Error("WMS dispatch callback missing package_id or tracking_number")
  }

  const status: ShipmentPackageStatus =
    rawStatus === "delivered"
      ? "delivered"
      : rawStatus === "in_transit"
        ? "in_transit"
        : rawStatus === "canceled"
          ? "canceled"
          : "shipped"

  return { packageId, providerRef, carrier, trackingNumber, status }
}
