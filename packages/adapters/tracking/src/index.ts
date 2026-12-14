import crypto from "node:crypto"
import {
  deriveExternalIdempotencyKey,
  type ExternalOperationAdapter,
  type ExternalOperationLedger,
  type FulfillmentPackageService,
  type ShipmentPackageStatus,
  type WebhookInboxService,
} from "@exportshop/commerce-core"

/**
 * T-402: ShipStation & AfterShip tracking registration, webhook verification,
 * event normalization, and monotonic package sync with Outbox buyer alerts.
 */

export interface TrackingRegistrationRequest {
  packageId: string
  orderId: string
  carrier: string
  trackingNumber: string
  buyerEmail?: string
}

export interface TrackingRegistrationResult {
  providerRef: string
  carrier: string
  trackingNumber: string
}

export class TrackingProviderHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly providerCode?: number | string
  ) {
    super(message)
    this.name = "TrackingProviderHttpError"
  }
}

export interface AfterShipAdapterConfig {
  apiKey: string
  baseUrl?: string
  fetchImpl?: typeof fetch
}

export function createAfterShipTrackingAdapter(
  config: AfterShipAdapterConfig
): ExternalOperationAdapter<
  TrackingRegistrationRequest,
  TrackingRegistrationResult
> {
  const fetchFn = config.fetchImpl ?? fetch
  const baseUrl = (config.baseUrl ?? "https://api.aftership.com/tracking/2024-07").replace(
    /\/+$/,
    ""
  )

  return {
    provider: "aftership",
    capabilities: {
      idempotencyKey: true,
      lookup: true,
    },

    async execute(
      req: TrackingRegistrationRequest,
      ctx: { idempotencyKey: string }
    ): Promise<TrackingRegistrationResult> {
      const res = await fetchFn(`${baseUrl}/trackings`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "as-api-key": config.apiKey,
          "idempotency-key": ctx.idempotencyKey,
        },
        body: JSON.stringify({
          slug: req.carrier.toLowerCase(),
          tracking_number: req.trackingNumber,
          order_id: req.orderId,
          custom_fields: { package_id: req.packageId },
          ...(req.buyerEmail ? { emails: [req.buyerEmail] } : {}),
        }),
      })

      if (!res.ok) {
        let code: number | undefined
        try {
          const errJson = (await res.json()) as { meta?: { code?: number } }
          code = errJson.meta?.code
        } catch {
          // ignore parse failure
        }
        throw new TrackingProviderHttpError(
          res.status,
          `AfterShip registration failed (${res.status})`,
          code
        )
      }

      const json = (await res.json()) as {
        data?: { id?: string; tracking?: { id?: string } }
      }
      const id = json.data?.id ?? json.data?.tracking?.id ?? req.trackingNumber
      return {
        providerRef: id,
        carrier: req.carrier.toLowerCase(),
        trackingNumber: req.trackingNumber,
      }
    },

    async lookup(ctx: {
      idempotencyKey: string
      providerRef?: string
    }): Promise<TrackingRegistrationResult | null> {
      // idempotencyKey format: track:{carrier}:{trackingNumber}
      const parts = ctx.idempotencyKey.split(":")
      const carrier = parts[1] ?? ""
      const trackingNumber = parts.slice(2).join(":")
      if (!carrier || !trackingNumber) return null

      const res = await fetchFn(
        `${baseUrl}/trackings/${encodeURIComponent(carrier)}/${encodeURIComponent(trackingNumber)}`,
        {
          method: "GET",
          headers: { "as-api-key": config.apiKey },
        }
      )
      if (res.status === 404) return null
      if (!res.ok) {
        throw new TrackingProviderHttpError(
          res.status,
          `AfterShip lookup failed (${res.status})`
        )
      }

      const json = (await res.json()) as {
        data?: { id?: string; tracking?: { id?: string } }
      }
      const id = json.data?.id ?? json.data?.tracking?.id ?? trackingNumber
      return {
        providerRef: id,
        carrier,
        trackingNumber,
      }
    },

    isAlreadyDone(err: unknown): boolean {
      return (
        err instanceof TrackingProviderHttpError &&
        (err.status === 409 || err.providerCode === 4003)
      )
    },
  }
}

export interface ShipStationAdapterConfig {
  apiKey: string
  apiSecret: string
  baseUrl?: string
  fetchImpl?: typeof fetch
}

export function createShipStationAdapter(
  config: ShipStationAdapterConfig
): ExternalOperationAdapter<
  TrackingRegistrationRequest,
  TrackingRegistrationResult
> {
  const fetchFn = config.fetchImpl ?? fetch
  const baseUrl = (config.baseUrl ?? "https://ssapi.shipstation.com").replace(
    /\/+$/,
    ""
  )
  const authHeader =
    "Basic " +
    Buffer.from(`${config.apiKey}:${config.apiSecret}`, "utf8").toString(
      "base64"
    )

  return {
    provider: "shipstation",
    capabilities: {
      idempotencyKey: false,
      lookup: true,
    },

    async execute(
      req: TrackingRegistrationRequest
    ): Promise<TrackingRegistrationResult> {
      const res = await fetchFn(`${baseUrl}/shipments/createlabel`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: authHeader,
        },
        body: JSON.stringify({
          orderNumber: req.orderId,
          customerReference: req.packageId,
          carrierCode: req.carrier,
          trackingNumber: req.trackingNumber,
        }),
      })

      if (!res.ok) {
        throw new TrackingProviderHttpError(
          res.status,
          `ShipStation request failed (${res.status})`
        )
      }

      const json = (await res.json()) as {
        shipmentId?: string | number
        trackingNumber?: string
      }
      return {
        providerRef: String(json.shipmentId ?? req.packageId),
        carrier: req.carrier.toLowerCase(),
        trackingNumber: json.trackingNumber ?? req.trackingNumber,
      }
    },

    async lookup(ctx: {
      idempotencyKey: string
    }): Promise<TrackingRegistrationResult | null> {
      const parts = ctx.idempotencyKey.split(":")
      const carrier = parts[1] ?? ""
      const trackingNumber = parts.slice(2).join(":")
      if (!trackingNumber) return null

      const res = await fetchFn(
        `${baseUrl}/shipments?trackingNumber=${encodeURIComponent(trackingNumber)}`,
        {
          method: "GET",
          headers: { authorization: authHeader },
        }
      )
      if (res.status === 404) return null
      if (!res.ok) {
        throw new TrackingProviderHttpError(
          res.status,
          `ShipStation lookup failed (${res.status})`
        )
      }

      const json = (await res.json()) as {
        shipments?: Array<{ shipmentId?: string | number; carrierCode?: string }>
      }
      const match = json.shipments?.[0]
      if (!match) return null
      return {
        providerRef: String(match.shipmentId ?? trackingNumber),
        carrier: (match.carrierCode ?? carrier).toLowerCase(),
        trackingNumber,
      }
    },
  }
}

export function verifyAfterShipWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string
): boolean {
  if (!signatureHeader || !webhookSecret) return false
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("base64")
  const a = Buffer.from(signatureHeader.trim(), "utf8")
  const b = Buffer.from(expected, "utf8")
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export interface NormalizedTrackingEvent {
  provider: "aftership" | "shipstation"
  eventId: string
  packageId: string
  carrier: string
  trackingNumber: string
  status: ShipmentPackageStatus
  checkpointMessage?: string
}

export function mapExternalTagToShipmentStatus(
  rawTag: string
): ShipmentPackageStatus {
  const tag = rawTag.trim().toLowerCase()
  switch (tag) {
    case "pending":
    case "inforeceived":
    case "label_created":
      return "label_created"
    case "shipped":
    case "ship_notify":
      return "shipped"
    case "intransit":
    case "in_transit":
    case "outfordelivery":
    case "attemptfail":
      return "in_transit"
    case "delivered":
      return "delivered"
    case "canceled":
    case "cancelled":
    case "expired":
      return "canceled"
    default:
      return "in_transit"
  }
}

export function normalizeAfterShipWebhook(
  payload: Record<string, unknown>
): NormalizedTrackingEvent {
  const msg = (payload.msg ?? payload.data ?? payload) as Record<string, unknown>
  const customFields = (msg.custom_fields ?? {}) as Record<string, unknown>
  const packageId = String(
    customFields.package_id ?? msg.package_id ?? ""
  ).trim()
  const carrier = String(msg.slug ?? msg.carrier ?? "unknown").trim()
  const trackingNumber = String(msg.tracking_number ?? "").trim()
  const tag = String(msg.tag ?? "InTransit")
  const status = mapExternalTagToShipmentStatus(tag)
  const eventId = String(
    payload.event_id ??
      crypto
        .createHash("sha256")
        .update(`aftership:${packageId}:${trackingNumber}:${tag}:${String(msg.updated_at ?? "")}`)
        .digest("hex")
  )

  if (!packageId || !trackingNumber) {
    throw new Error("AfterShip webhook missing custom_fields.package_id or tracking_number")
  }

  return {
    provider: "aftership",
    eventId,
    packageId,
    carrier,
    trackingNumber,
    status,
    ...(typeof msg.subtag_message === "string"
      ? { checkpointMessage: msg.subtag_message }
      : {}),
  }
}

export function normalizeShipStationWebhook(
  payload: Record<string, unknown>
): NormalizedTrackingEvent {
  const packageId = String(
    payload.customerReference ?? payload.packageId ?? ""
  ).trim()
  const carrier = String(payload.carrierCode ?? "unknown").trim()
  const trackingNumber = String(payload.trackingNumber ?? "").trim()
  const resourceType = String(payload.resource_type ?? "SHIP_NOTIFY")
  const status = mapExternalTagToShipmentStatus(resourceType)
  const eventId = String(
    payload.event_id ??
      crypto
        .createHash("sha256")
        .update(`shipstation:${packageId}:${trackingNumber}:${resourceType}`)
        .digest("hex")
  )

  if (!packageId || !trackingNumber) {
    throw new Error("ShipStation webhook missing customerReference or trackingNumber")
  }

  return {
    provider: "shipstation",
    eventId,
    packageId,
    carrier,
    trackingNumber,
    status,
    ...(typeof payload.message === "string"
      ? { checkpointMessage: payload.message }
      : {}),
  }
}

/**
 * Orchestrates idempotent tracking registration (`track:{carrier}:{trackingNumber}`)
 * and webhook-driven monotonic package updates + Outbox buyer notifications.
 */
export class TrackingSyncCoordinator {
  constructor(
    private readonly externalLedger: ExternalOperationLedger,
    private readonly webhookInbox: WebhookInboxService,
    private readonly packageService: FulfillmentPackageService
  ) {}

  async registerTracking(
    req: TrackingRegistrationRequest,
    adapter: ExternalOperationAdapter<
      TrackingRegistrationRequest,
      TrackingRegistrationResult
    >
  ) {
    const idempotencyKey = deriveExternalIdempotencyKey({
      type: "tracking.register",
      carrier: req.carrier,
      trackingNumber: req.trackingNumber,
    })

    return this.externalLedger.runExternal(
      {
        opType: "tracking.register",
        entityType: "package",
        entityId: req.packageId,
        idempotencyKey,
        request: req,
      },
      adapter
    )
  }

  async ingestTrackingEvent(event: NormalizedTrackingEvent): Promise<{
    duplicate: boolean
    applied: boolean
    alreadyInTarget: boolean
    outboxEnqueued: boolean
  }> {
    const inbox = await this.webhookInbox.receiveWebhook({
      provider: event.provider,
      rawBody: JSON.stringify(event),
      eventId: event.eventId,
      eventType: `tracking.${event.status}`,
      resourceRef: event.packageId,
      payload: { ...event },
      signatureValid: true,
    })

    if (inbox.duplicate) {
      return {
        duplicate: true,
        applied: false,
        alreadyInTarget: true,
        outboxEnqueued: false,
      }
    }

    const update = await this.packageService.applyTrackingUpdate({
      packageId: event.packageId,
      nextStatus: event.status,
      carrier: event.carrier,
      trackingNumber: event.trackingNumber,
      ...(event.checkpointMessage
        ? { checkpointMessage: event.checkpointMessage }
        : {}),
    })

    return {
      duplicate: false,
      applied: update.applied,
      alreadyInTarget: update.alreadyInTarget,
      outboxEnqueued: update.outboxEnqueued,
    }
  }
}
