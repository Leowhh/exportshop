import {
  PlatformError,
  validateVariantCustoms,
  type ExternalOperationAdapter,
  type VariantCustomsMetadata,
} from "@exportshop/commerce-core"

/**
 * T-602: 4PX / YunExpress Cross-Border Direct Shipping Adapter.
 * - Maps & validates SKU customs declarations (hs_code, origin_country, material, customs_value, weight/dimensions)
 * - Uses `ship:{packageId}` as customer reference with lookup-before-retry (O-03, never double-buys labels)
 * - Supports label download & idempotent cancellation (O-04)
 */

export type CrossBorderDirectFlavor = "4px" | "yunexpress"

export interface FourPxAdapterConfig {
  flavor?: CrossBorderDirectFlavor
  appKey: string
  appSecret: string
  baseUrl?: string
  fetchImpl?: typeof fetch
}

export interface CrossBorderParcelItem {
  sku: string
  title: string
  quantity: number
  customs: VariantCustomsMetadata
}

export interface CrossBorderShipmentRequest {
  packageId: string
  orderId: string
  serviceCode: string
  recipient: {
    name: string
    phone?: string
    email?: string
    country: string
    state?: string
    city: string
    postalCode: string
    line1: string
  }
  items: readonly CrossBorderParcelItem[]
}

export interface CrossBorderShipmentResult {
  providerRef: string
  trackingNumber: string
  labelUrl?: string
}

export interface CrossBorderCancelRequest {
  packageId: string
  providerRef: string
  reason?: string
}

export interface CrossBorderCancelResult {
  providerRef: string
  canceled: boolean
}

export class FourPxHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string
  ) {
    super(message)
    this.name = "FourPxHttpError"
  }
}

export function buildCustomsDeclarationPayload(
  flavor: CrossBorderDirectFlavor,
  items: readonly CrossBorderParcelItem[]
): {
  totalWeightGrams: number
  declarations: Record<string, unknown>[]
} {
  if (items.length === 0) {
    throw new PlatformError(
      "SHIPPING_UNAVAILABLE",
      "Cross-border shipment requires at least one parcel item.",
      400
    )
  }

  let totalWeightGrams = 0
  const declarations = items.map((item) => {
    const check = validateVariantCustoms(
      item.customs as unknown as Record<string, unknown>
    )
    if (!check.valid || !check.value) {
      throw new PlatformError(
        "SHIPPING_UNAVAILABLE",
        `Invalid customs metadata for SKU ${item.sku}: ${check.issues.map((i) => i.field).join(", ")}`,
        400,
        { sku: item.sku, issues: check.issues }
      )
    }
    const c = check.value
    totalWeightGrams += c.weight_grams * item.quantity

    if (flavor === "yunexpress") {
      return {
        SKU: item.sku,
        EName: item.title,
        HSCode: c.hs_code,
        OriginCountry: c.origin_country,
        Material: c.material,
        Quantity: item.quantity,
        UnitPrice: c.customs_value,
        CurrencyCode: c.customs_currency,
        UnitWeightKg: Number((c.weight_grams / 1000).toFixed(3)),
      }
    }

    return {
      sku: item.sku,
      declare_product_name_en: item.title,
      hs_code: c.hs_code,
      origin_country: c.origin_country,
      material: c.material,
      qty: item.quantity,
      unit_declare_price: c.customs_value,
      currency: c.customs_currency,
      unit_weight_g: c.weight_grams,
      length_cm: c.dimensions_cm.length,
      width_cm: c.dimensions_cm.width,
      height_cm: c.dimensions_cm.height,
    }
  })

  return { totalWeightGrams, declarations }
}

export class FourPxFulfillmentClient {
  private readonly flavor: CrossBorderDirectFlavor
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch

  constructor(private readonly config: FourPxAdapterConfig) {
    this.flavor = config.flavor ?? "4px"
    this.baseUrl = (
      config.baseUrl ??
      (this.flavor === "yunexpress"
        ? "https://oms-api.yunexpress.com"
        : "https://open-sandbox.4px.com")
    ).replace(/\/+$/, "")
    this.fetchFn = config.fetchImpl ?? fetch
  }

  createShipmentAdapter(): ExternalOperationAdapter<
    CrossBorderShipmentRequest,
    CrossBorderShipmentResult
  > {
    return {
      provider: this.flavor,
      capabilities: {
        idempotencyKey: true,
        lookup: true,
      },

      execute: async (req, ctx) => {
        const { totalWeightGrams, declarations } = buildCustomsDeclarationPayload(
          this.flavor,
          req.items
        )

        const res = await this.fetchFn(`${this.baseUrl}/shipments/create`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-app-key": this.config.appKey,
            "idempotency-key": ctx.idempotencyKey,
          },
          body: JSON.stringify({
            ref_no: ctx.idempotencyKey, // ship:{packageId}
            order_id: req.orderId,
            service_code: req.serviceCode,
            weight_g: totalWeightGrams,
            recipient: req.recipient,
            declarations,
          }),
        })

        if (!res.ok) {
          const text = await res.text().catch(() => "")
          throw new FourPxHttpError(
            res.status,
            `${this.flavor} createShipment failed (${res.status}): ${text}`,
            res.status === 409 ? "DUPLICATE_REF_NO" : undefined
          )
        }

        const data = (await res.json()) as {
          consignment_no?: string
          waybill_no?: string
          tracking_number?: string
          label_url?: string
        }
        const providerRef = data.consignment_no ?? data.waybill_no
        const trackingNumber = data.tracking_number ?? data.waybill_no
        if (!providerRef || !trackingNumber) {
          throw new Error(`${this.flavor} response missing consignment_no/tracking_number`)
        }
        return {
          providerRef,
          trackingNumber,
          ...(data.label_url ? { labelUrl: data.label_url } : {}),
        }
      },

      lookup: async (ctx) => {
        const res = await this.fetchFn(
          `${this.baseUrl}/shipments/lookup?ref_no=${encodeURIComponent(ctx.idempotencyKey)}`,
          {
            method: "GET",
            headers: { "x-app-key": this.config.appKey },
          }
        )
        if (res.status === 404) return null
        if (!res.ok) {
          throw new FourPxHttpError(
            res.status,
            `${this.flavor} lookup failed (${res.status})`
          )
        }
        const data = (await res.json()) as {
          consignment_no?: string
          waybill_no?: string
          tracking_number?: string
          label_url?: string
        }
        const providerRef = data.consignment_no ?? data.waybill_no
        const trackingNumber = data.tracking_number ?? data.waybill_no
        if (!providerRef || !trackingNumber) return null
        return {
          providerRef,
          trackingNumber,
          ...(data.label_url ? { labelUrl: data.label_url } : {}),
        }
      },

      isAlreadyDone: (err) =>
        err instanceof FourPxHttpError &&
        (err.status === 409 || err.code === "DUPLICATE_REF_NO"),
    }
  }

  /**
   * O-04: Idempotent parcel cancellation (`ship-cancel:{packageId}`).
   */
  createCancelAdapter(): ExternalOperationAdapter<
    CrossBorderCancelRequest,
    CrossBorderCancelResult
  > {
    return {
      provider: this.flavor,
      capabilities: { idempotencyKey: true, lookup: true },

      execute: async (req, ctx) => {
        const res = await this.fetchFn(`${this.baseUrl}/shipments/cancel`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-app-key": this.config.appKey,
            "idempotency-key": ctx.idempotencyKey,
          },
          body: JSON.stringify({
            consignment_no: req.providerRef,
            cancel_reason: req.reason ?? "operator_requested",
          }),
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          throw new FourPxHttpError(
            res.status,
            `${this.flavor} cancel failed (${res.status}): ${text}`,
            res.status === 409 ? "ALREADY_CANCELED" : undefined
          )
        }
        return { providerRef: req.providerRef, canceled: true }
      },

      lookup: async (ctx) => {
        if (!ctx.providerRef) return null
        const res = await this.fetchFn(
          `${this.baseUrl}/shipments/${encodeURIComponent(ctx.providerRef)}`,
          {
            method: "GET",
            headers: { "x-app-key": this.config.appKey },
          }
        )
        if (!res.ok) return null
        const data = (await res.json()) as { status?: string }
        if (data.status === "canceled" || data.status === "cancelled") {
          return { providerRef: ctx.providerRef, canceled: true }
        }
        return null
      },

      isAlreadyDone: (err) =>
        err instanceof FourPxHttpError &&
        (err.status === 409 || err.code === "ALREADY_CANCELED"),
    }
  }

  async fetchLabelPdfUrl(providerRef: string): Promise<string> {
    const res = await this.fetchFn(
      `${this.baseUrl}/shipments/${encodeURIComponent(providerRef)}/label`,
      {
        method: "GET",
        headers: { "x-app-key": this.config.appKey },
      }
    )
    if (!res.ok) {
      throw new FourPxHttpError(
        res.status,
        `${this.flavor} label fetch failed (${res.status})`
      )
    }
    const data = (await res.json()) as { label_url?: string }
    if (!data.label_url) {
      throw new Error(`${this.flavor} label response missing label_url`)
    }
    return data.label_url
  }
}
