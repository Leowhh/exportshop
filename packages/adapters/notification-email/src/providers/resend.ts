import { EmailConfigurationError } from "../errors.js"
import {
  normalizeApiBaseUrl,
  parseSender,
  postEmailRequest,
  validateOptionalEmail,
  validateSecret,
  type EmailFetch,
  type SenderAddress,
} from "../http.js"
import type {
  EmailContent,
  EmailProvider,
  EmailSendContext,
  EmailSendResult,
} from "../types.js"

export const RESEND_DEFAULT_API_BASE_URL = "https://api.resend.com"

export interface ResendProviderOptions {
  apiKey: string
  /** Sender email or `"Display Name <sender@example.com>"`. */
  from: string
  fromName?: string
  replyTo?: string
  /** Defaults to https://api.resend.com; useful with a local mock HTTPS/HTTP endpoint. */
  apiBaseUrl?: string
  fetch?: EmailFetch
}

export class ResendEmailProvider implements EmailProvider {
  public readonly name = "resend"
  private readonly apiKey: string
  private readonly from: SenderAddress
  private readonly fromName?: string
  private readonly replyTo?: string
  private readonly apiBaseUrl: string
  private readonly fetchImpl?: EmailFetch

  constructor(options: ResendProviderOptions) {
    this.apiKey = validateSecret(options.apiKey, "RESEND_API_KEY")
    this.from = parseSender(options.from)
    this.fromName = options.fromName?.trim() || undefined
    if (this.fromName && /[\u0000-\u001f\u007f]/.test(this.fromName)) {
      throw new EmailConfigurationError("RESEND_FROM_NAME contains invalid control characters.")
    }
    this.replyTo = validateOptionalEmail(options.replyTo, "EMAIL_REPLY_TO")
    this.apiBaseUrl = normalizeApiBaseUrl(
      options.apiBaseUrl,
      RESEND_DEFAULT_API_BASE_URL
    )
    this.fetchImpl = options.fetch
  }

  async send(
    message: EmailContent,
    context: EmailSendContext = {}
  ): Promise<EmailSendResult> {
    const fromName = this.fromName ?? this.from.name
    const from = fromName ? `${fromName} <${this.from.email}>` : this.from.email
    const idempotencyKey =
      context.downstreamIdempotencyKey ?? context.outboxMessageId

    const body: Record<string, unknown> = {
      from,
      to: [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
    }
    if (this.replyTo) body.reply_to = this.replyTo

    const providerMessageId = await postEmailRequest({
      provider: "Resend",
      endpoint: `${this.apiBaseUrl}/emails`,
      apiKey: this.apiKey,
      fetchImpl: this.fetchImpl,
      body,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    })

    return {
      provider: this.name,
      accepted: true,
      providerMessageId,
    }
  }
}
