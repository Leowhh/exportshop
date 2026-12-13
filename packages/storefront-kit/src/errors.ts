export const COMMERCE_ERROR_CODES = [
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

export type CommerceErrorCode = (typeof COMMERCE_ERROR_CODES)[number]

const ERROR_CODE_SET = new Set<string>(COMMERCE_ERROR_CODES)

export class CommerceApiError extends Error {
  readonly code: CommerceErrorCode
  readonly status: number
  readonly details?: Record<string, unknown>
  readonly retryable: boolean

  constructor(
    code: CommerceErrorCode,
    message: string,
    status = 0,
    details?: Record<string, unknown>,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = "CommerceApiError"
    this.code = code
    this.status = status
    this.retryable =
      code === "REQUEST_IN_PROGRESS" ||
      code === "RATE_LIMITED" ||
      code === "BACKEND_UNAVAILABLE" ||
      status >= 500
    if (details !== undefined) this.details = details
  }

  toJSON(): { code: CommerceErrorCode; error: string; details?: Record<string, unknown> } {
    return {
      code: this.code,
      error: this.message,
      ...(this.details ? { details: this.details } : {}),
    }
  }
}

export function isCommerceErrorCode(value: unknown): value is CommerceErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value)
}

export function normalizeCommerceError(error: unknown): CommerceApiError {
  if (error instanceof CommerceApiError) return error
  if (error instanceof Error) {
    return new CommerceApiError("BACKEND_UNAVAILABLE", error.message || "Request failed.", 0, undefined, {
      cause: error,
    })
  }
  return new CommerceApiError("BACKEND_UNAVAILABLE", "Request failed.")
}
