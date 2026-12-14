import { EmailPayloadError, UnsupportedEmailTopicError } from "./errors.js"
import type {
  EmailLocale,
  EmailTheme,
  RenderEmailOptions,
  RenderedEmail,
} from "./types.js"

type Payload = Record<string, unknown>

interface TemplateCopy {
  heading: string
  intro: string
  notice: string
  labels: {
    orderId: string
    refundId: string
    amount: string
    status: string
    reason: string
    customerName: string
    code: string
    expiresIn: string
    purpose: string
  }
  purposes: {
    login: string
    guestOrderLookup: string
  }
  expiry: (minutes: string) => string
}

const COPY: Record<EmailLocale, TemplateCopy> = {
  en: {
    heading: "ExportShop transactional email",
    intro: "",
    notice:
      "If you did not request this message, please contact the store and ignore this email.",
    labels: {
      orderId: "Order ID",
      refundId: "Refund ID",
      amount: "Amount",
      status: "Status",
      reason: "Reason",
      customerName: "Customer",
      code: "Verification code",
      expiresIn: "Expires in",
      purpose: "Purpose",
    },
    purposes: {
      login: "Account sign-in",
      guestOrderLookup: "Guest order lookup",
    },
    expiry: (minutes) => `${minutes} minutes`,
  },
  zh: {
    heading: "ExportShop 事务通知",
    intro: "",
    notice: "如果您没有发起相关操作，请忽略本邮件并联系商店客服。",
    labels: {
      orderId: "订单号",
      refundId: "退款编号",
      amount: "金额",
      status: "状态",
      reason: "原因",
      customerName: "客户",
      code: "验证码",
      expiresIn: "有效期",
      purpose: "用途",
    },
    purposes: {
      login: "登录账户",
      guestOrderLookup: "游客订单查询",
    },
    expiry: (minutes) => `${minutes} 分钟`,
  },
}

const THEME_SET = new Set<EmailTheme>([
  "order_placed",
  "email_otp",
  "refund_notification",
])

export function normalizeEmailLocale(value: unknown): EmailLocale {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase().replaceAll("_", "-")
    if (normalized === "zh" || normalized.startsWith("zh-")) return "zh"
  }
  return "en"
}

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function requiredString(
  payload: Payload,
  field: string,
  options: { singleLine?: boolean; maxLength?: number } = {}
): string {
  const value = payload[field]
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new EmailPayloadError(field, "a non-empty string is required")
  }

  const trimmed = value.trim()
  if (options.singleLine && /[\u0000\r\n]/.test(trimmed)) {
    throw new EmailPayloadError(field, "line breaks and control characters are not allowed")
  }
  if (options.maxLength !== undefined && trimmed.length > options.maxLength) {
    throw new EmailPayloadError(
      field,
      `must contain at most ${options.maxLength} characters`
    )
  }
  return trimmed
}

function optionalString(
  payload: Payload,
  field: string,
  options: { singleLine?: boolean; maxLength?: number } = {}
): string | undefined {
  if (payload[field] === undefined || payload[field] === null) return undefined
  return requiredString(payload, field, options)
}

function requiredAmount(payload: Payload, field: string): number {
  const value = payload[field]
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new EmailPayloadError(field, "a finite, non-negative major-unit number is required")
  }
  return value
}

function requiredCurrency(payload: Payload): string {
  const currency = requiredString(payload, "currencyCode", {
    singleLine: true,
    maxLength: 3,
  }).toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new EmailPayloadError("currencyCode", "a three-letter ISO currency code is required")
  }
  return currency
}

function formatAmount(amount: number, currency: string, locale: EmailLocale): string {
  try {
    return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US", {
      style: "currency",
      currency,
      currencyDisplay: "code",
    })
      .format(amount)
      .replace(/\s+/g, " ")
  } catch {
    throw new EmailPayloadError("currencyCode", "an unsupported ISO currency code was provided")
  }
}

function emailAddress(payload: Payload): string {
  const email = requiredString(payload, "email", {
    singleLine: true,
    maxLength: 254,
  }).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new EmailPayloadError("email", "a valid email address is required")
  }
  return email
}

function expiryMinutes(payload: Payload): string {
  const value = payload.expiresInMinutes
  if (value === undefined) return "10"
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new EmailPayloadError(
      "expiresInMinutes",
      "a positive finite number is required when provided"
    )
  }
  return String(value)
}

interface Row {
  label: string
  value: string
  mono?: boolean
}

interface LayoutInput {
  locale: EmailLocale
  brandName: string
  subject: string
  heading: string
  intro: string
  rows: Row[]
  notice?: string
}

function renderLayout(input: LayoutInput): { html: string; text: string } {
  const copy = COPY[input.locale]
  const notice = input.notice ?? copy.notice
  const text = [
    input.heading,
    "",
    input.intro,
    "",
    ...input.rows.map((row) => `${row.label}: ${row.value}`),
    "",
    notice,
  ].join("\n")

  const rowsHtml = input.rows
    .map(
      (row) => `<tr>
  <td style="padding:8px 0;color:#52525b;vertical-align:top">${escapeHtml(row.label)}</td>
  <td style="padding:8px 0 8px 24px;color:#18181b;text-align:right;${
    row.mono ? "font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:20px;letter-spacing:2px" : ""
  }">${escapeHtml(row.value)}</td>
</tr>`
    )
    .join("")

  const html = `<!doctype html>
<html lang="${input.locale === "zh" ? "zh-CN" : "en"}">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;background:#f4f4f5;padding:24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;padding:32px">
      <p style="margin:0 0 20px;color:#71717a;font-size:13px">${escapeHtml(input.brandName)}</p>
      <h1 style="margin:0 0 16px;color:#18181b;font-size:22px;line-height:1.35">${escapeHtml(input.heading)}</h1>
      <p style="margin:0 0 20px;color:#3f3f46;font-size:15px;line-height:1.6">${escapeHtml(input.intro)}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px">${rowsHtml}</table>
      <p style="margin:24px 0 0;border-top:1px solid #e4e4e7;padding-top:16px;color:#71717a;font-size:12px;line-height:1.6">${escapeHtml(notice)}</p>
    </div>
  </body>
</html>`

  return { html, text }
}

function renderOrderPlaced(
  payload: Payload,
  locale: EmailLocale,
  brandName: string
): RenderedEmail {
  const copy = COPY[locale]
  const orderId = requiredString(payload, "orderId", {
    singleLine: true,
    maxLength: 200,
  })
  const amount = formatAmount(
    requiredAmount(payload, "totalAmount"),
    requiredCurrency(payload),
    locale
  )
  const customerName = optionalString(payload, "customerName", { maxLength: 200 })
  const subject =
    locale === "zh"
      ? `订单已提交：${orderId}`
      : `Order placed: ${orderId}`
  const intro =
    locale === "zh"
      ? "感谢您的订购，我们已收到您的订单。以下是订单摘要。"
      : "Thank you for your order. We have received it. Here is your order summary."
  const rows: Row[] = [
    { label: copy.labels.orderId, value: orderId },
    { label: copy.labels.amount, value: amount },
  ]
  if (customerName) {
    rows.unshift({ label: copy.labels.customerName, value: customerName })
  }
  const { html, text } = renderLayout({
    locale,
    brandName,
    subject,
    heading: locale === "zh" ? "订单确认" : "Order confirmation",
    intro,
    rows,
  })
  return {
    theme: "order_placed",
    locale,
    to: emailAddress(payload),
    subject,
    html,
    text,
  }
}

function renderEmailOtp(
  payload: Payload,
  locale: EmailLocale,
  brandName: string
): RenderedEmail {
  const copy = COPY[locale]
  const code = requiredString(payload, "code", {
    singleLine: true,
    maxLength: 128,
  })
  const minutes = expiryMinutes(payload)
  const purpose = optionalString(payload, "purpose", {
    singleLine: true,
    maxLength: 100,
  })
  const orderId = optionalString(payload, "orderId", {
    singleLine: true,
    maxLength: 200,
  })

  let purposeText: string | undefined
  if (purpose === "login") purposeText = copy.purposes.login
  else if (purpose === "guest_order_lookup") purposeText = copy.purposes.guestOrderLookup
  else purposeText = purpose

  const subject =
    locale === "zh" ? "您的邮箱验证码" : "Your email verification code"
  const intro =
    locale === "zh"
      ? "请使用以下验证码继续操作。为保护账户安全，请勿将验证码转发给他人。"
      : "Use the verification code below to continue. For your security, do not share it with anyone."
  const rows: Row[] = [
    { label: copy.labels.code, value: code, mono: true },
    { label: copy.labels.expiresIn, value: copy.expiry(minutes) },
  ]
  if (purposeText) rows.push({ label: copy.labels.purpose, value: purposeText })
  if (orderId) rows.push({ label: copy.labels.orderId, value: orderId })

  const { html, text } = renderLayout({
    locale,
    brandName,
    subject,
    heading: locale === "zh" ? "邮箱验证码" : "Email verification",
    intro,
    rows,
  })
  return {
    theme: "email_otp",
    locale,
    to: emailAddress(payload),
    subject,
    html,
    text,
  }
}

function renderRefundNotification(
  payload: Payload,
  locale: EmailLocale,
  brandName: string
): RenderedEmail {
  const copy = COPY[locale]
  const refundId = requiredString(payload, "refundId", {
    singleLine: true,
    maxLength: 200,
  })
  const orderId = requiredString(payload, "orderId", {
    singleLine: true,
    maxLength: 200,
  })
  const amount = formatAmount(
    requiredAmount(payload, "amount"),
    requiredCurrency(payload),
    locale
  )
  const status =
    optionalString(payload, "statusLabel", {
      singleLine: true,
      maxLength: 200,
    }) ??
    optionalString(payload, "status", {
      singleLine: true,
      maxLength: 200,
    })
  const reason = optionalString(payload, "reason", { maxLength: 2000 })

  const subject =
    locale === "zh"
      ? `订单 ${orderId} 的退款通知`
      : `Refund notification for order ${orderId}`
  const intro =
    locale === "zh"
      ? "您的订单有一条退款更新。以下为通知记录，具体退款状态以支付渠道和商户后台为准。"
      : "A refund update is available for your order. This is a notification record; the payment provider and merchant ledger remain the source of truth for its status."
  const rows: Row[] = [
    { label: copy.labels.orderId, value: orderId },
    { label: copy.labels.refundId, value: refundId },
    { label: copy.labels.amount, value: amount },
  ]
  if (status) rows.push({ label: copy.labels.status, value: status })
  if (reason) rows.push({ label: copy.labels.reason, value: reason })

  const { html, text } = renderLayout({
    locale,
    brandName,
    subject,
    heading: locale === "zh" ? "退款通知" : "Refund notification",
    intro,
    rows,
  })
  return {
    theme: "refund_notification",
    locale,
    to: emailAddress(payload),
    subject,
    html,
    text,
  }
}

export function renderEmail(
  theme: "order_placed",
  payload: import("./types.js").OrderPlacedEmailPayload,
  options?: RenderEmailOptions
): RenderedEmail
export function renderEmail(
  theme: "email_otp",
  payload: import("./types.js").EmailOtpPayload,
  options?: RenderEmailOptions
): RenderedEmail
export function renderEmail(
  theme: "refund_notification",
  payload: import("./types.js").RefundNotificationPayload,
  options?: RenderEmailOptions
): RenderedEmail
export function renderEmail(
  theme: EmailTheme | string,
  payload: Payload,
  options?: RenderEmailOptions
): RenderedEmail
export function renderEmail(
  theme: EmailTheme | string,
  payload: unknown,
  options: RenderEmailOptions = {}
): RenderedEmail {
  if (!THEME_SET.has(theme as EmailTheme)) {
    throw new UnsupportedEmailTopicError(String(theme))
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new EmailPayloadError("payload", "an object is required")
  }

  const data = payload as Payload
  const locale = normalizeEmailLocale(options.locale ?? data.locale)
  const brandName =
    options.brandName?.trim() ||
    (locale === "zh" ? "商店" : "Store")

  switch (theme) {
    case "order_placed":
      return renderOrderPlaced(data, locale, brandName)
    case "email_otp":
      return renderEmailOtp(data, locale, brandName)
    case "refund_notification":
      return renderRefundNotification(data, locale, brandName)
    default:
      // THEME_SET is the runtime source of truth; keeps this function total.
      throw new UnsupportedEmailTopicError(String(theme))
  }
}
