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

export const SENDGRID_DEFAULT_API_BASE_URL = "https://api.sendgrid.com"

export interface SendGridProviderOptions {
  apiKey: string
  /** Sender email or `"Display Name <sender@example.com>"`. */
  from: string
  fromName?: string
  replyTo?: string
  /**
   * Defaults to https://api.sendgrid.com. Both an origin and an origin ending
   * in /v3 are accepted when pointing at a mock server.
   */
  apiBaseUrl?: string
  fetch?: EmailFetch
}

export class SendGridEmailProvider implements EmailProvider {
  public readonly name = "sendgrid"
  private readonly apiKey: string
  private readonly from: SenderAddress
  private readonly fromName?: string
  private readonly replyTo?: string
  private readonly mailSendUrl: string
  private readonly fetchImpl?: EmailFetch

  constructor(options: SendGridProviderOptions) {
    this.apiKey = validateSecret(options.apiKey, "SENDGRID_API_KEY")
    this.from = parseSender(options.from)
    this.fromName = options.fromName?.trim() || undefined
    if (this.fromName && /[\u0000-\u001f\u007f]/.test(this.fromName)) {
      throw new EmailConfigurationError("SENDGRID_FROM_NAME contains invalid control characters.")
    }
    this.replyTo = validateOptionalEmail(options.replyTo, "EMAIL_REPLY_TO")
    const baseUrl = normalizeApiBaseUrl(
      options.apiBaseUrl,
      SENDGRID_DEFAULT_API_BASE_URL
    )
    this.mailSendUrl = /\/v3$/.test(baseUrl)
      ? `${baseUrl}/mail/send`
      : `${baseUrl}/v3/mail/send`
    this.fetchImpl = options.fetch
  }

  async send(
    message: EmailContent,
    _context: EmailSendContext = {}
  ): Promise<EmailSendResult> {
    const fromName = this.fromName ?? this.from.name
    const body: Record<string, unknown> = {
      personalizations: [
        {
          to: [{ email: message.to }],
        },
      ],
      from: {
        email: this.from.email,
        ...(fromName ? { name: fromName } : {}),
      },
      subject: message.subject,
      content: [
        { type: "text/plain", value: message.text },
        { type: "text/html", value: message.html },
      ],
    }
    if (this.replyTo) body.reply_to = { email: this.replyTo }

    const providerMessageId = await postEmailRequest({
      provider: "SendGrid",
      endpoint: this.mailSendUrl,
      apiKey: this.apiKey,
      fetchImpl: this.fetchImpl,
      body,
      // SendGrid's mail/send API is not documented here as supporting an
      // idempotency key. The Outbox message ID is not sent as a fake guarantee.
    })

    return {
      provider: this.name,
      accepted: true,
      // SendGrid commonly returns its message ID in a response header. This
      // adapter deliberately does not parse/persist response headers.
      providerMessageId,
    }
  }
}
