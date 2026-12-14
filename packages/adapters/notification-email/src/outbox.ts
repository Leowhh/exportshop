import {
  EmailConfigurationError,
  UnsupportedEmailTopicError,
} from "./errors.js"
import {
  createEmailProviderFromEnv,
  readEmailBrandName,
  readEmailEnvironment,
} from "./env.js"
import { renderEmail as defaultRenderEmail } from "./templates.js"
import type {
  EmailProvider,
  EmailRenderer,
  EmailTheme,
  RenderEmailOptions,
} from "./types.js"
import type { EmailEnvironment, ProviderFromEnvOptions } from "./env.js"
import type { EmailFetch } from "./http.js"

/** Structural subset of commerce-core OutboxMessageRecord. */
export interface EmailOutboxMessage {
  id: string
  topic: string
  dedupeKey: string
  payload: Record<string, unknown>
}

export interface EmailOutboxDeliveryContext {
  /** OutboxService currently supplies the stable Outbox message ID. */
  downstreamIdempotencyKey: string
}

export type EmailOutboxDispatcher = (
  message: EmailOutboxMessage,
  context?: Partial<EmailOutboxDeliveryContext>
) => Promise<void>

export const EMAIL_OUTBOX_TOPIC_MAP = {
  "notification.order_placed": "order_placed",
  "notification.email_otp": "email_otp",
  "notification.refund_notification": "refund_notification",
} as const satisfies Record<string, EmailTheme>

export type EmailOutboxTopic = keyof typeof EMAIL_OUTBOX_TOPIC_MAP

export interface EmailOutboxDispatcherOptions {
  provider?: EmailProvider
  /** One or more explicitly configured providers. No automatic failover is performed. */
  providers?:
    | EmailProvider
    | readonly EmailProvider[]
    | Readonly<Record<string, EmailProvider>>
  /** Selects a provider by its public `name` when multiple are supplied. */
  providerName?: string
  /** Alias for renderer, matching the requested createEmailOutboxDispatcher API. */
  render?: EmailRenderer
  renderer?: EmailRenderer
  defaultLocale?: string
  brandName?: string
  /** Optional hook for safe delivery telemetry. Never receives the API key or rendered OTP body. */
  onAccepted?: (event: {
    provider: string
    providerMessageId: string | null
    outboxMessageId: string
    dedupeKey: string
    downstreamIdempotencyKey: string
  }) => void
}

function normalizeProviders(
  providers: EmailOutboxDispatcherOptions["providers"]
): EmailProvider[] {
  if (!providers) return []
  if (Array.isArray(providers)) return [...providers]
  if (
    typeof providers === "object" &&
    providers !== null &&
    typeof (providers as EmailProvider).send === "function"
  ) {
    return [providers as EmailProvider]
  }
  return Object.values(providers)
}

function selectProvider(options: EmailOutboxDispatcherOptions): EmailProvider {
  const providers = [
    ...(options.provider ? [options.provider] : []),
    ...normalizeProviders(options.providers),
  ]

  if (providers.length === 0) {
    throw new EmailConfigurationError(
      "createEmailOutboxDispatcher requires a provider or at least one entry in providers."
    )
  }

  if (options.providerName) {
    const found = providers.filter((item) => item.name === options.providerName)
    if (found.length !== 1) {
      throw new EmailConfigurationError(
        `Expected exactly one email provider named "${options.providerName}", found ${found.length}.`
      )
    }
    return found[0]!
  }

  if (providers.length > 1) {
    throw new EmailConfigurationError(
      "Multiple email providers are configured; set providerName explicitly. Automatic failover is disabled."
    )
  }
  return providers[0]!
}

export function topicToEmailTheme(topic: string): EmailTheme {
  const theme = EMAIL_OUTBOX_TOPIC_MAP[topic as EmailOutboxTopic]
  if (!theme) throw new UnsupportedEmailTopicError(topic)
  return theme
}

export function createEmailOutboxDispatcher(
  options: EmailOutboxDispatcherOptions
): EmailOutboxDispatcher {
  const provider = selectProvider(options)
  const renderer = options.render ?? options.renderer ?? defaultRenderEmail

  return async function dispatchEmailOutboxMessage(
    message,
    context = {}
  ): Promise<void> {
    const theme = topicToEmailTheme(message.topic)
    if (
      !message.payload ||
      typeof message.payload !== "object" ||
      Array.isArray(message.payload)
    ) {
      throw new UnsupportedEmailTopicError(message.topic)
    }

    const downstreamIdempotencyKey =
      context.downstreamIdempotencyKey?.trim() || message.id
    if (!downstreamIdempotencyKey) {
      throw new EmailConfigurationError(
        "An Outbox message ID or downstream idempotency key is required."
      )
    }

    const renderOptions: RenderEmailOptions = {
      // payload.locale takes precedence; this only fills a missing locale.
      locale:
        typeof message.payload.locale === "string"
          ? message.payload.locale
          : options.defaultLocale,
      ...(options.brandName !== undefined
        ? { brandName: options.brandName }
        : {}),
    }
    const rendered = await renderer(theme, message.payload, renderOptions)

    const result = await provider.send(
      {
        to: rendered.to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      },
      {
        downstreamIdempotencyKey,
        outboxMessageId: message.id,
        dedupeKey: message.dedupeKey,
      }
    )

    try {
      options.onAccepted?.({
        provider: result.provider,
        providerMessageId: result.providerMessageId,
        outboxMessageId: message.id,
        dedupeKey: message.dedupeKey,
        downstreamIdempotencyKey,
      })
    } catch {
      // Telemetry must not turn an accepted provider request into an Outbox
      // failure and trigger a potentially duplicate retry.
    }
    // Deliberately returns void: OutboxService marks sent only after the
    // provider accepts the request; all errors propagate for retry/dead-letter.
  }
}

export interface EmailOutboxDispatcherFromEnvOptions
  extends ProviderFromEnvOptions {
  env?: EmailEnvironment
  render?: EmailRenderer
  renderer?: EmailRenderer
  providerName?: string
  onAccepted?: EmailOutboxDispatcherOptions["onAccepted"]
}

export function createEmailOutboxDispatcherFromEnv(
  options: EmailOutboxDispatcherFromEnvOptions = {}
): EmailOutboxDispatcher {
  const env = options.env ?? readEmailEnvironment()
  const provider = createEmailProviderFromEnv(env, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  return createEmailOutboxDispatcher({
    provider,
    ...(options.providerName ? { providerName: options.providerName } : {}),
    ...(options.render ? { render: options.render } : {}),
    ...(options.renderer ? { renderer: options.renderer } : {}),
    ...(env.EMAIL_DEFAULT_LOCALE
      ? { defaultLocale: env.EMAIL_DEFAULT_LOCALE }
      : {}),
    ...(readEmailBrandName(env)
      ? { brandName: readEmailBrandName(env) }
      : {}),
    ...(options.onAccepted ? { onAccepted: options.onAccepted } : {}),
  })
}

export type { EmailFetch }
