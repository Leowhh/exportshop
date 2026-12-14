import crypto from "node:crypto"
import { getCurrencyDecimals } from "@exportshop/tenant-config"
import { PlatformError } from "./errors.js"

export const DEFAULT_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300
export const DEFAULT_PLATFORM_WEBHOOK_MAX_BODY_BYTES = 1_048_576

export type NormalizedPaymentStatus =
  | "succeeded"
  | "failed"
  | "refunded"
  | "unknown"

export interface NormalizedPaymentEvent {
  provider: "stripe" | "paypal"
  eventId: string
  eventType: string
  resourceRef: string | null
  paymentRef: string | null
  /** Stable provider checkout/order identity shared by order and capture events. */
  paymentGroupRef?: string | null
  /** True only when this verified webhook itself supplies the order relationship. */
  orderRelationshipVerified?: boolean
  /** Provider operation/capture identity suitable for a later refund request. */
  providerRefForRefund?: string | null
  /** Charge/capture linked by a successful PI/order event for alias recovery. */
  relatedResourceRef?: string | null
  cartId: string | null
  amountMinor: number | null
  currencyCode: string | null
  status: NormalizedPaymentStatus
}

export interface VerifiedPaymentWebhook {
  event: NormalizedPaymentEvent
  /** Original verified provider event, retained for inbox audit/reconciliation. */
  rawEvent: Record<string, unknown>
}

export interface PaymentWebhookVerifier {
  readonly provider: "stripe" | "paypal"
  verifyAndParse(input: {
    rawBody: string
    headers: Headers | Record<string, string | undefined>
    now?: number
  }): Promise<VerifiedPaymentWebhook>
}

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {}
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function header(
  headers: Headers | Record<string, string | undefined>,
  name: string
): string | null {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name)
  }
  const direct = (headers as Record<string, string | undefined>)[name]
  if (direct !== undefined) return direct
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers as Record<string, string | undefined>)) {
    if (key.toLowerCase() === lower && value !== undefined) return value
  }
  return null
}

function invalidSignature(provider: string): PlatformError {
  return new PlatformError(
    "AUTH_REQUIRED",
    `Invalid or stale ${provider} webhook signature.`,
    401
  )
}

function providerUnavailable(provider: string, reason: string): PlatformError {
  return new PlatformError(
    "PAYMENT_PROVIDER_UNAVAILABLE",
    `${provider} webhook verification is temporarily unavailable: ${reason}`,
    503
  )
}

function safeHexEqual(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual, "utf8")
  const expectedBuffer = Buffer.from(expected, "utf8")
  return actualBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(actualBuffer, expectedBuffer)
}

function parseEventObject(rawBody: string): UnknownRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    throw new PlatformError("AUTH_REQUIRED", "Webhook payload is not valid JSON.", 400)
  }
  const event = asRecord(parsed)
  if (!event || typeof event !== "object" || Array.isArray(parsed)) {
    throw new PlatformError("AUTH_REQUIRED", "Webhook payload must be a JSON object.", 400)
  }
  return event
}

function stripeAmountToMinor(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

/**
 * Parse a PayPal major-unit amount without binary floating point or silent
 * rounding. Values are normally strings (for example "98.00").
 */
function paypalAmountToMinor(value: unknown, currencyCode: string | null): number | null {
  if (!currencyCode) return null
  if (typeof value !== "number" && typeof value !== "string") return null
  if (typeof value === "number" && !Number.isFinite(value)) return null
  const source = String(value).trim()
  const match = /^(\+?)(\d+)(?:\.(\d+))?$/.exec(source)
  if (!match) return null
  const integerPart = match[2] ?? "0"
  const fractionalPart = match[3] ?? ""
  const decimals = getCurrencyDecimals(currencyCode)
  if (fractionalPart.length > decimals) return null
  const minorText = `${integerPart}${fractionalPart.padEnd(decimals, "0")}`
  const minor = Number(minorText)
  return Number.isSafeInteger(minor) && minor >= 0 ? minor : null
}

export interface StripeWebhookVerifierOptions {
  webhookSecret: string
  toleranceSeconds?: number
}

export class StripeWebhookVerifier implements PaymentWebhookVerifier {
  readonly provider = "stripe" as const
  private readonly secret: string
  private readonly toleranceSeconds: number

  constructor(options: StripeWebhookVerifierOptions) {
    if (!options.webhookSecret?.trim()) {
      throw new Error("Stripe webhookSecret is required; failing closed.")
    }
    this.secret = options.webhookSecret.trim()
    this.toleranceSeconds =
      options.toleranceSeconds ?? DEFAULT_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS
  }

  async verifyAndParse(input: {
    rawBody: string
    headers: Headers | Record<string, string | undefined>
    now?: number
  }): Promise<VerifiedPaymentWebhook> {
    const signatureHeader = header(input.headers, "stripe-signature")
    if (!signatureHeader) throw invalidSignature(this.provider)

    const parts = new Map<string, string[]>()
    for (const item of signatureHeader.split(",")) {
      const separator = item.indexOf("=")
      if (separator < 1) continue
      const key = item.slice(0, separator).trim()
      const value = item.slice(separator + 1).trim()
      if (!key || !value) continue
      parts.set(key, [...(parts.get(key) ?? []), value])
    }

    const timestampText = parts.get("t")?.[0]
    const signatures = parts.get("v1") ?? []
    const timestamp = timestampText ? Number(timestampText) : Number.NaN
    const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000)
    if (
      !Number.isSafeInteger(timestamp) ||
      timestamp <= 0 ||
      Math.abs(nowSeconds - timestamp) > this.toleranceSeconds ||
      signatures.length === 0
    ) {
      throw invalidSignature(this.provider)
    }

    const expected = crypto
      .createHmac("sha256", this.secret)
      .update(`${timestampText}.${input.rawBody}`, "utf8")
      .digest("hex")
    if (!signatures.some((signature) => safeHexEqual(signature, expected))) {
      throw invalidSignature(this.provider)
    }

    const rawEvent = parseEventObject(input.rawBody)
    const eventId = text(rawEvent.id)
    const eventType = text(rawEvent.type)
    if (!eventId || !eventType) throw invalidSignature(this.provider)

    const data = asRecord(rawEvent.data)
    const object = asRecord(data.object)
    const metadata = asRecord(object.metadata)
    const amountMinor =
      stripeAmountToMinor(object.amount) ??
      stripeAmountToMinor(object.amount_received) ??
      stripeAmountToMinor(object.amount_total)
    const currencyCode = text(object.currency)?.toLowerCase() ?? null
    const paymentIntentValue = object.payment_intent
    const expandedPaymentIntent = asRecord(paymentIntentValue)
    const paymentIntentRef =
      text(paymentIntentValue) ??
      (expandedPaymentIntent.object === "payment_intent"
        ? text(expandedPaymentIntent.id)
        : null)
    const objectRef = text(object.id)
    const latestChargeValue =
      object.latest_charge ?? expandedPaymentIntent.latest_charge
    const latestChargeRef =
      text(latestChargeValue) ??
      (asRecord(latestChargeValue).object === "charge"
        ? text(asRecord(latestChargeValue).id)
        : null)
    const isChargeEvent = eventType.startsWith("charge.")
    const paymentRef =
      paymentIntentRef ?? (isChargeEvent ? null : objectRef)
    const relatedResourceRef =
      !isChargeEvent && latestChargeRef?.startsWith("ch_") ? latestChargeRef : null
    const cartId = text(metadata.cart_id) ?? text(object.client_reference_id)
    const status: NormalizedPaymentStatus =
      eventType === "payment_intent.succeeded" ||
      eventType === "checkout.session.async_payment_succeeded" ||
      (eventType === "checkout.session.completed" &&
        text(object.payment_status) === "paid")
        ? "succeeded"
        : eventType === "payment_intent.payment_failed" ||
            eventType === "checkout.session.async_payment_failed"
          ? "failed"
          : eventType.startsWith("charge.refund")
            ? "refunded"
            : "unknown"

    return {
      rawEvent,
      event: {
        provider: this.provider,
        eventId,
        eventType,
        resourceRef: objectRef,
        paymentRef,
        paymentGroupRef: paymentRef,
        providerRefForRefund: isChargeEvent ? objectRef : paymentRef,
        relatedResourceRef,
        cartId,
        amountMinor,
        currencyCode,
        status,
      },
    }
  }
}

export interface PayPalWebhookVerifierOptions {
  webhookId: string
  clientId: string
  clientSecret: string
  apiBaseUrl?: string
  toleranceSeconds?: number
  fetchImpl?: typeof fetch
}

export class PayPalWebhookVerifier implements PaymentWebhookVerifier {
  readonly provider = "paypal" as const
  private readonly webhookId: string
  private readonly clientId: string
  private readonly clientSecret: string
  private readonly apiBaseUrl: string
  private readonly toleranceSeconds: number
  private readonly fetchImpl: typeof fetch

  constructor(options: PayPalWebhookVerifierOptions) {
    if (
      !options.webhookId?.trim() ||
      !options.clientId?.trim() ||
      !options.clientSecret?.trim()
    ) {
      throw new Error("PayPal webhookId, clientId and clientSecret are required; failing closed.")
    }
    this.webhookId = options.webhookId.trim()
    this.clientId = options.clientId.trim()
    this.clientSecret = options.clientSecret.trim()
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://api-m.paypal.com").replace(/\/$/, "")
    this.toleranceSeconds =
      options.toleranceSeconds ?? DEFAULT_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  private async accessToken(): Promise<string> {
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")
    let response: Response
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}/v1/oauth2/token`, {
        method: "POST",
        headers: {
          authorization: `Basic ${basic}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      })
    } catch {
      throw providerUnavailable(this.provider, "identity request failed")
    }
    if (!response.ok) {
      throw providerUnavailable(this.provider, `identity returned ${response.status}`)
    }
    const body = asRecord(await response.json().catch(() => null))
    const token = text(body.access_token)
    if (!token) throw providerUnavailable(this.provider, "identity response has no token")
    return token
  }

  async verifyAndParse(input: {
    rawBody: string
    headers: Headers | Record<string, string | undefined>
    now?: number
  }): Promise<VerifiedPaymentWebhook> {
    const authAlgo = header(input.headers, "paypal-auth-algo")
    const certUrl = header(input.headers, "paypal-cert-url")
    const transmissionId = header(input.headers, "paypal-transmission-id")
    const transmissionSig = header(input.headers, "paypal-transmission-sig")
    const transmissionTime = header(input.headers, "paypal-transmission-time")
    if (
      !authAlgo ||
      !certUrl ||
      !transmissionId ||
      !transmissionSig ||
      !transmissionTime
    ) {
      throw invalidSignature(this.provider)
    }

    const transmittedAt = Date.parse(transmissionTime)
    const now = input.now ?? Date.now()
    if (
      !Number.isFinite(transmittedAt) ||
      Math.abs(now - transmittedAt) > this.toleranceSeconds * 1000
    ) {
      throw invalidSignature(this.provider)
    }

    const rawEvent = parseEventObject(input.rawBody)
    const eventId = text(rawEvent.id)
    const eventType = text(rawEvent.event_type)
    if (!eventId || !eventType) throw invalidSignature(this.provider)

    const token = await this.accessToken()
    let response: Response
    try {
      response = await this.fetchImpl(
        `${this.apiBaseUrl}/v1/notifications/verify-webhook-signature`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            auth_algo: authAlgo,
            cert_url: certUrl,
            transmission_id: transmissionId,
            transmission_sig: transmissionSig,
            transmission_time: transmissionTime,
            webhook_id: this.webhookId,
            webhook_event: rawEvent,
          }),
        }
      )
    } catch {
      throw providerUnavailable(this.provider, "verification request failed")
    }
    if (!response.ok) {
      throw providerUnavailable(this.provider, `verification returned ${response.status}`)
    }
    const verification = asRecord(await response.json().catch(() => null))
    if (text(verification.verification_status) !== "SUCCESS") {
      throw invalidSignature(this.provider)
    }

    const resource = asRecord(rawEvent.resource)
    const amount = asRecord(resource.amount)
    const purchaseUnits = Array.isArray(resource.purchase_units)
      ? resource.purchase_units.map(asRecord)
      : []

    const topAmountRaw = amount.value ?? resource.amount
    const topAmountProvided = amount.value !== undefined || resource.amount !== undefined
    const topCurrencyRaw = amount.currency_code ?? resource.currency_code
    const topCurrencyProvided =
      amount.currency_code !== undefined || resource.currency_code !== undefined
    const topCurrency = text(topCurrencyRaw)?.toLowerCase() ?? null
    let currencyCode = topCurrency
    let amountMinor: number | null = null

    if (purchaseUnits.length > 0) {
      let unitCurrency: string | null = null
      let summedMinor = 0
      let valid = true
      for (const unit of purchaseUnits) {
        const unitAmount = asRecord(unit.amount)
        const unitCode = text(unitAmount.currency_code)?.toLowerCase() ?? null
        const unitMinor =
          unitCode === null ? null : paypalAmountToMinor(unitAmount.value, unitCode)
        if (
          unitCode === null ||
          unitMinor === null ||
          unitMinor <= 0 ||
          (unitCurrency !== null && unitCurrency !== unitCode) ||
          !Number.isSafeInteger(summedMinor + (unitMinor ?? 0))
        ) {
          valid = false
          break
        }
        unitCurrency = unitCode
        summedMinor += unitMinor
      }

      if (unitCurrency === null || summedMinor <= 0) valid = false
      if (topCurrencyProvided && topCurrency !== unitCurrency) valid = false
      if (topAmountProvided) {
        const topMinor =
          unitCurrency === null ? null : paypalAmountToMinor(topAmountRaw, unitCurrency)
        if (topMinor === null || topMinor !== summedMinor) valid = false
      }

      if (valid && unitCurrency) {
        currencyCode = unitCurrency
        amountMinor = summedMinor
      } else {
        currencyCode = unitCurrency
        amountMinor = null
      }
    } else if (topAmountProvided && topCurrency !== null) {
      amountMinor = paypalAmountToMinor(topAmountRaw, topCurrency)
    }

    const firstPurchaseUnit = purchaseUnits[0] ?? {}
    const supplementary = asRecord(resource.supplementary_data)
    const relatedIds = asRecord(supplementary.related_ids)
    const isCheckoutOrder = eventType === "CHECKOUT.ORDER.COMPLETED"
    const isCapture = eventType === "PAYMENT.CAPTURE.COMPLETED"
    const verifiedOrderId =
      text(relatedIds.order_id) ?? (isCheckoutOrder ? text(resource.id) : null)
    const captureId = isCapture
      ? text(resource.id)
      : (text(relatedIds.capture_id) ??
        (eventType.startsWith("PAYMENT.CAPTURE.") ? text(resource.id) : null))
    const nestedCaptureId =
      text(relatedIds.capture_id) ??
      purchaseUnits
        .flatMap((unit) => {
          const payments = asRecord(unit.payments)
          return Array.isArray(payments.captures) ? payments.captures.map(asRecord) : []
        })
        .map((capture) => text(capture.id))
        .find((id): id is string => id !== null) ??
      null
    const paymentRef = verifiedOrderId ?? text(resource.id)
    const providerRefForRefund =
      captureId ?? nestedCaptureId ?? (isCheckoutOrder ? text(resource.id) : null)
    const cartId =
      text(resource.custom_id) ??
      text(resource.invoice_id) ??
      text(firstPurchaseUnit.custom_id) ??
      text(rawEvent.client_reference_id)
    const status: NormalizedPaymentStatus =
      eventType === "PAYMENT.CAPTURE.COMPLETED" ||
      eventType === "CHECKOUT.ORDER.COMPLETED"
        ? "succeeded"
        : eventType === "PAYMENT.CAPTURE.DENIED" ||
            eventType === "PAYMENT.CAPTURE.FAILED"
          ? "failed"
          : eventType.startsWith("PAYMENT.CAPTURE.REFUNDED")
            ? "refunded"
            : "unknown"

    return {
      rawEvent,
      event: {
        provider: this.provider,
        eventId,
        eventType,
        resourceRef: text(resource.id),
        paymentRef,
        paymentGroupRef: verifiedOrderId,
        orderRelationshipVerified: verifiedOrderId !== null,
        providerRefForRefund,
        relatedResourceRef: !isCapture ? nestedCaptureId : null,
        cartId,
        amountMinor,
        currencyCode,
        status,
      },
    }
  }
}

export interface RefundPaymentRequest {
  paymentProvider: string
  paymentRef: string
  amount: number
  currency: string
  reason: string
}

function nullableText(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value === "string" && value.trim()) return value.trim()
  return undefined
}

/**
 * Validate persisted/inbox JSON at the trust boundary. Legacy optional fields
 * remain absent; malformed types must never reach payment completion.
 */
export function normalizedEventFromInboxPayload(
  payload: Record<string, unknown>
): NormalizedPaymentEvent | null {
  const normalized = payload.normalized
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) return null
  const value = normalized as UnknownRecord
  const providers = ["stripe", "paypal"] as const
  const statuses = ["succeeded", "failed", "refunded", "unknown"] as const
  if (
    !providers.includes(value.provider as (typeof providers)[number]) ||
    typeof value.eventId !== "string" ||
    !value.eventId.trim() ||
    typeof value.eventType !== "string" ||
    !value.eventType.trim() ||
    !statuses.includes(value.status as (typeof statuses)[number])
  ) {
    return null
  }
  const result: UnknownRecord = { ...value }
  result.eventId = value.eventId.trim()
  result.eventType = value.eventType.trim()

  const nullableStringFields = [
    "resourceRef",
    "paymentRef",
    "paymentGroupRef",
    "providerRefForRefund",
    "relatedResourceRef",
    "cartId",
    "currencyCode",
  ] as const
  for (const field of nullableStringFields) {
    if (!(field in value)) continue
    const parsed = nullableText(value[field])
    if (parsed === undefined) return null
    result[field] = parsed
  }
  if (
    !("resourceRef" in value) ||
    !("paymentRef" in value) ||
    !("cartId" in value) ||
    !("amountMinor" in value) ||
    !("currencyCode" in value)
  ) {
    return null
  }

  if (
    value.amountMinor !== null &&
    !(
      typeof value.amountMinor === "number" &&
      Number.isSafeInteger(value.amountMinor) &&
      value.amountMinor >= 0
    )
  ) {
    return null
  }
  if (
    "orderRelationshipVerified" in value &&
    typeof value.orderRelationshipVerified !== "boolean"
  ) {
    return null
  }

  return result as unknown as NormalizedPaymentEvent
}

export interface PlatformWebhookHandlerOptions {
  inbox: import("./inbox-outbox.js").WebhookInboxService
  verifiers: Record<string, PaymentWebhookVerifier | undefined>
  maxBodyBytes?: number
  now?: () => number
}

export interface PlatformWebhookHttpResult {
  statusCode: number
  body: Record<string, unknown>
}

/**
 * Provider-agnostic Web Standard handler. Medusa/Next/Node adapters only need
 * to pass the unmodified request body. Webhook calls are authenticated by the
 * provider signature, never by the browser Idempotency-Key middleware.
 */
export async function handlePlatformWebhookRequest(
  provider: string,
  request: Request,
  options: PlatformWebhookHandlerOptions
): Promise<PlatformWebhookHttpResult> {
  if (request.method !== "POST") {
    return { statusCode: 405, body: { error: "Method not allowed." } }
  }
  const normalizedProvider = provider.trim().toLowerCase()
  const verifier = options.verifiers[normalizedProvider]
  if (!verifier) {
    if (normalizedProvider === "stripe" || normalizedProvider === "paypal") {
      return {
        statusCode: 503,
        body: {
          code: "PAYMENT_PROVIDER_UNAVAILABLE",
          error: `${normalizedProvider} webhook verification is not configured.`,
        },
      }
    }
    return { statusCode: 404, body: { error: "Unknown webhook provider." } }
  }

  const maxBytes = options.maxBodyBytes ?? DEFAULT_PLATFORM_WEBHOOK_MAX_BODY_BYTES
  const contentLength = Number(request.headers.get("content-length") ?? "0")
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { statusCode: 413, body: { error: "Webhook payload too large." } }
  }
  const rawBuffer = Buffer.from(await request.arrayBuffer())
  if (rawBuffer.byteLength > maxBytes) {
    return { statusCode: 413, body: { error: "Webhook payload too large." } }
  }
  const rawBody = rawBuffer.toString("utf8")

  let verified: VerifiedPaymentWebhook
  try {
    verified = await verifier.verifyAndParse({
      rawBody,
      headers: request.headers,
      ...(options.now ? { now: options.now() } : {}),
    })
  } catch (error) {
    if (error instanceof PlatformError) {
      return {
        statusCode: error.statusCode,
        body: error.toJSON(),
      }
    }
    return {
      statusCode: 400,
      body: { code: "AUTH_REQUIRED", error: "Webhook verification failed." },
    }
  }

  const { event, rawEvent } = verified
  const received = await options.inbox.receiveWebhook({
    provider: normalizedProvider,
    rawBody,
    signatureValid: true,
    eventId: event.eventId,
    eventType: event.eventType,
    resourceRef: event.resourceRef,
    payload: { normalized: event, event: rawEvent },
  })
  return {
    statusCode: received.statusCode,
    body: {
      received: true,
      duplicate: received.duplicate,
      inboxId: received.inboxId,
    },
  }
}
