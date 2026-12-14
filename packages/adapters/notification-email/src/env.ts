import { EmailConfigurationError } from "./errors.js"
import { ResendEmailProvider } from "./providers/resend.js"
import { SendGridEmailProvider } from "./providers/sendgrid.js"
import { RecordingEmailProvider } from "./testing.js"
import type { EmailFetch } from "./http.js"
import type { EmailProvider } from "./types.js"

export type EmailEnvironment = Record<string, string | undefined>

export interface ProviderFromEnvOptions {
  fetch?: EmailFetch
}

/** Reads process.env without importing node built-ins, keeping this module mock-friendly. */
export function readEmailEnvironment(): EmailEnvironment {
  const runtime = globalThis as {
    process?: { env?: Record<string, string | undefined> }
  }
  return runtime.process?.env ?? {}
}

function requiredFrom(
  env: EmailEnvironment,
  providerPrefix: "RESEND" | "SENDGRID"
): string {
  return env[`${providerPrefix}_FROM`] ?? env.EMAIL_FROM ?? ""
}

function fromName(
  env: EmailEnvironment,
  providerPrefix: "RESEND" | "SENDGRID"
): string | undefined {
  const value = env[`${providerPrefix}_FROM_NAME`] ?? env.EMAIL_FROM_NAME
  return value?.trim() || undefined
}

export function createResendProviderFromEnv(
  env: EmailEnvironment = readEmailEnvironment(),
  options: ProviderFromEnvOptions = {}
): ResendEmailProvider {
  return new ResendEmailProvider({
    apiKey: env.RESEND_API_KEY ?? "",
    from: requiredFrom(env, "RESEND"),
    ...(fromName(env, "RESEND") ? { fromName: fromName(env, "RESEND") } : {}),
    ...(env.EMAIL_REPLY_TO ? { replyTo: env.EMAIL_REPLY_TO } : {}),
    ...(env.RESEND_API_BASE_URL ? { apiBaseUrl: env.RESEND_API_BASE_URL } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
}

export function createSendGridProviderFromEnv(
  env: EmailEnvironment = readEmailEnvironment(),
  options: ProviderFromEnvOptions = {}
): SendGridEmailProvider {
  return new SendGridEmailProvider({
    apiKey: env.SENDGRID_API_KEY ?? "",
    from: requiredFrom(env, "SENDGRID"),
    ...(fromName(env, "SENDGRID")
      ? { fromName: fromName(env, "SENDGRID") }
      : {}),
    ...(env.EMAIL_REPLY_TO ? { replyTo: env.EMAIL_REPLY_TO } : {}),
    ...(env.SENDGRID_API_BASE_URL
      ? { apiBaseUrl: env.SENDGRID_API_BASE_URL }
      : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
}

/**
 * Explicit EMAIL_PROVIDER is recommended. If omitted, exactly one configured
 * API key selects the provider; zero or two keys fail closed.
 */
export function createEmailProviderFromEnv(
  env: EmailEnvironment = readEmailEnvironment(),
  options: ProviderFromEnvOptions = {}
): EmailProvider {
  const selection = env.EMAIL_PROVIDER?.trim().toLowerCase()
  const hasResend = Boolean(env.RESEND_API_KEY?.trim())
  const hasSendGrid = Boolean(env.SENDGRID_API_KEY?.trim())

  if (selection) {
    if (selection === "resend") return createResendProviderFromEnv(env, options)
    if (selection === "sendgrid") {
      return createSendGridProviderFromEnv(env, options)
    }
    if (selection === "noop") {
      const provider = new RecordingEmailProvider()
      return Object.assign(provider, { name: "noop" })
    }
    throw new EmailConfigurationError(
      'EMAIL_PROVIDER must be "resend", "sendgrid" or "noop" (local recording only).'
    )
  }

  if (hasResend === hasSendGrid) {
    throw new EmailConfigurationError(
      hasResend
        ? "Both RESEND_API_KEY and SENDGRID_API_KEY are configured; set EMAIL_PROVIDER explicitly."
        : "No email provider is configured. Set EMAIL_PROVIDER and the corresponding API key."
    )
  }
  return hasResend
    ? createResendProviderFromEnv(env, options)
    : createSendGridProviderFromEnv(env, options)
}

export function readEmailBrandName(
  env: EmailEnvironment = readEmailEnvironment()
): string | undefined {
  const value = env.EMAIL_BRAND_NAME?.trim()
  if (!value) return undefined
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new EmailConfigurationError(
      "EMAIL_BRAND_NAME must be a single-line display name."
    )
  }
  return value.slice(0, 200)
}
