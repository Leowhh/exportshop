export const PLATFORM_ERROR_CODES = [
  "INSUFFICIENT_INVENTORY",
  "PRODUCT_UNAVAILABLE",
  "VARIANT_NOT_FOUND",
  "PRICE_CHANGED",
  "SHIPPING_UNAVAILABLE",
  "PAYMENT_FAILED",
  "PAYMENT_PROVIDER_UNAVAILABLE",
  "PAYMENT_RECEIVED_ORDER_PENDING",
  "IDEMPOTENCY_KEY_REQUIRED",
  "IDEMPOTENCY_CONFLICT",
  "REQUEST_IN_PROGRESS",
  "AUTH_REQUIRED",
  "RATE_LIMITED",
  "BACKEND_UNAVAILABLE",
] as const

export type PlatformErrorCode = (typeof PLATFORM_ERROR_CODES)[number]

const DEFAULT_HTTP_STATUS: Record<PlatformErrorCode, number> = {
  INSUFFICIENT_INVENTORY: 409,
  PRODUCT_UNAVAILABLE: 409,
  VARIANT_NOT_FOUND: 404,
  PRICE_CHANGED: 409,
  SHIPPING_UNAVAILABLE: 422,
  PAYMENT_FAILED: 402,
  PAYMENT_PROVIDER_UNAVAILABLE: 503,
  PAYMENT_RECEIVED_ORDER_PENDING: 202,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  IDEMPOTENCY_CONFLICT: 422,
  REQUEST_IN_PROGRESS: 409,
  AUTH_REQUIRED: 401,
  RATE_LIMITED: 429,
  BACKEND_UNAVAILABLE: 503,
}

export class PlatformError extends Error {
  public readonly code: PlatformErrorCode
  public readonly statusCode: number
  public readonly details?: Record<string, unknown>

  constructor(
    code: PlatformErrorCode,
    message: string,
    statusCode?: number,
    details?: Record<string, unknown>
  ) {
    super(message)
    this.name = "PlatformError"
    this.code = code
    this.statusCode = statusCode ?? DEFAULT_HTTP_STATUS[code]
    this.details = details
  }

  toJSON(): { code: PlatformErrorCode; error: string; details?: Record<string, unknown> } {
    return {
      code: this.code,
      error: this.message,
      ...(this.details ? { details: this.details } : {}),
    }
  }
}
