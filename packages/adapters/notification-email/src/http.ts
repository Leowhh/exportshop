import { EmailConfigurationError, EmailProviderError } from "./errors.js"

export type EmailFetch = typeof fetch

export interface SenderAddress {
  email: string
  name?: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function validateSecret(value: unknown, variableName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new EmailConfigurationError(`${variableName} is required for email delivery.`)
  }
  const secret = value.trim()
  if (/[\u0000-\u001f\u007f]/.test(secret)) {
    throw new EmailConfigurationError(`${variableName} contains invalid control characters.`)
  }
  return secret
}

export function parseSender(value: unknown): SenderAddress {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new EmailConfigurationError("EMAIL_FROM (or provider from option) is required.")
  }
  const sender = value.trim()
  if (/[\u0000-\u001f\u007f]/.test(sender) || sender.length > 320) {
    throw new EmailConfigurationError("The email sender must be one valid line of at most 320 characters.")
  }

  const match = /^(.*?)\s*<([^<>]+)>$/.exec(sender)
  const email = (match?.[2] ?? sender).trim().toLowerCase()
  const rawName = match?.[1]?.trim()
  const name = rawName?.replace(/^"(.*)"$/, "$1").trim() || undefined

  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    throw new EmailConfigurationError("The email sender address is not valid.")
  }
  if (name && /[\u0000-\u001f\u007f]/.test(name)) {
    throw new EmailConfigurationError("The email sender display name contains invalid characters.")
  }
  return name ? { email, name } : { email }
}

export function validateOptionalEmail(
  value: unknown,
  variableName: string
): string | undefined {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") {
    throw new EmailConfigurationError(`${variableName} must be an email address.`)
  }
  const email = value.trim().toLowerCase()
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    throw new EmailConfigurationError(`${variableName} must be a valid email address.`)
  }
  return email
}

export function normalizeApiBaseUrl(value: unknown, fallback: string): string {
  if (value === undefined || value === null || value === "") return fallback
  if (typeof value !== "string") {
    throw new EmailConfigurationError("Email provider apiBaseUrl must be an absolute http(s) URL.")
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new EmailConfigurationError(
      "Email provider apiBaseUrl must be an absolute http(s) URL."
    )
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new EmailConfigurationError(
      "Email provider apiBaseUrl must be an absolute http(s) URL without credentials, query string, or fragment."
    )
  }
  return url.toString().replace(/\/+$/, "")
}

export function resolveFetch(fetchImpl: EmailFetch | undefined): EmailFetch {
  const resolved = fetchImpl ?? globalThis.fetch
  if (typeof resolved !== "function") {
    throw new EmailConfigurationError(
      "No fetch implementation is available for email delivery; inject one explicitly."
    )
  }
  return resolved
}

export interface PostEmailOptions {
  provider: "Resend" | "SendGrid"
  endpoint: string
  apiKey: string
  fetchImpl: EmailFetch | undefined
  body: Record<string, unknown>
  idempotencyKey?: string
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

export async function postEmailRequest(
  options: PostEmailOptions
): Promise<string | null> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.apiKey}`,
    "Content-Type": "application/json",
  }
  if (options.idempotencyKey) {
    if (
      options.idempotencyKey.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(options.idempotencyKey)
    ) {
      throw new EmailProviderError({
        provider: options.provider,
        message: "The downstream idempotency key is not a valid HTTP header value.",
      })
    }
    headers["Idempotency-Key"] = options.idempotencyKey
  }

  const fetchFn = resolveFetch(options.fetchImpl)
  let response: Response
  try {
    response = await fetchFn(options.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(options.body),
    })
  } catch {
    throw new EmailProviderError({
      provider: options.provider,
      message: `${options.provider} request failed before a provider response was received.`,
      retryable: true,
    })
  }

  const status = response.status
  if (typeof status !== "number" || !Number.isFinite(status)) {
    throw new EmailProviderError({
      provider: options.provider,
      message: `${options.provider} returned an invalid HTTP response.`,
      retryable: true,
    })
  }

  if (status < 200 || status >= 300) {
    throw new EmailProviderError({
      provider: options.provider,
      statusCode: status,
      retryable: retryableStatus(status),
      message: `${options.provider} rejected the email request with HTTP ${status}.`,
    })
  }

  let responseBody: unknown = null
  try {
    responseBody = await response.json()
  } catch {
    // A 2xx response is accepted even when the provider returns no JSON body.
  }

  if (
    responseBody !== null &&
    typeof responseBody === "object" &&
    "id" in responseBody &&
    typeof responseBody.id === "string" &&
    responseBody.id.length <= 500
  ) {
    return responseBody.id
  }
  return null
}
