export type EmailLocale = "en" | "zh"

export type EmailTheme =
  | "order_placed"
  | "email_otp"
  | "refund_notification"

export interface OrderPlacedEmailPayload {
  email: string
  locale?: string
  orderId: string
  totalAmount: number
  currencyCode: string
  customerName?: string
}

export interface EmailOtpPayload {
  email: string
  locale?: string
  purpose?: "login" | "guest_order_lookup" | string
  orderId?: string
  code: string
  expiresInMinutes?: number
}

export interface RefundNotificationPayload {
  email: string
  locale?: string
  refundId: string
  orderId: string
  amount: number
  currencyCode: string
  status?: string
  /** Optional already-localized status label; escaped like every other dynamic value. */
  statusLabel?: string
  reason?: string
}

export type EmailPayload =
  | OrderPlacedEmailPayload
  | EmailOtpPayload
  | RefundNotificationPayload

export interface RenderEmailOptions {
  /** Controls copy language. Unknown values, including missing values, fall back to English. */
  locale?: string | null
  /** Tenant/store display name. It is escaped before entering HTML. */
  brandName?: string
}

export interface RenderedEmail {
  theme: EmailTheme
  locale: EmailLocale
  to: string
  subject: string
  html: string
  text: string
}

export interface EmailContent {
  to: string
  subject: string
  html: string
  text: string
}

export interface EmailSendContext {
  /** Value supplied by OutboxService.deliverMessage; stable across retries. */
  downstreamIdempotencyKey?: string
  outboxMessageId?: string
  dedupeKey?: string
}

export interface EmailSendResult {
  provider: string
  accepted: true
  providerMessageId: string | null
}

export interface EmailProvider {
  readonly name: string
  send(
    message: EmailContent,
    context?: EmailSendContext
  ): Promise<EmailSendResult>
}

export type EmailRenderer = (
  theme: EmailTheme,
  payload: Record<string, unknown>,
  options?: RenderEmailOptions
) => RenderedEmail | Promise<RenderedEmail>
