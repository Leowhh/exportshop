import type { InquiryChannel } from "@exportshop/tenant-config"

/**
 * T-501: Inquiry channel jump-link and localized summary builder for
 * Email (`mailto:`), WhatsApp (`https://wa.me/...`), and WeChat (copyable card).
 */

export interface InquiryChannelConfig {
  email?: string
  whatsappPhone?: string
  wechatId?: string
  wechatQrUrl?: string
}

export interface InquiryMessageInput {
  channel: InquiryChannel
  productTitle: string
  variantTitle?: string
  sku?: string
  pageUrl: string
  locale?: string
  buyerNote?: string
}

export interface InquiryChannelDispatch {
  channel: InquiryChannel
  summaryText: string
  redirectUrl?: string
  wechatCard?: {
    wechatId: string
    qrUrl?: string
    copyText: string
  }
}

export function buildInquirySummaryText(input: InquiryMessageInput): string {
  const isZh = (input.locale ?? "en").toLowerCase().startsWith("zh")
  const variantPart = input.variantTitle ? ` (${input.variantTitle})` : ""
  const skuPart = input.sku ? ` [SKU: ${input.sku}]` : ""
  const notePart = input.buyerNote?.trim()
    ? isZh
      ? `\n备注：${input.buyerNote.trim()}`
      : `\nNote: ${input.buyerNote.trim()}`
    : ""

  if (isZh) {
    return `您好，我希望咨询商品：${input.productTitle}${variantPart}${skuPart}\n页面链接：${input.pageUrl}${notePart}`
  }
  return `Hello, I would like to inquire about: ${input.productTitle}${variantPart}${skuPart}\nPage: ${input.pageUrl}${notePart}`
}

export function buildInquiryChannelDispatch(
  config: InquiryChannelConfig,
  input: InquiryMessageInput
): InquiryChannelDispatch {
  const summaryText = buildInquirySummaryText(input)
  const isZh = (input.locale ?? "en").toLowerCase().startsWith("zh")

  if (input.channel === "whatsapp") {
    const digits = (config.whatsappPhone ?? "").replace(/[^\d]/g, "")
    if (!digits) {
      throw new Error("whatsappPhone is required for whatsapp inquiry channel")
    }
    return {
      channel: "whatsapp",
      summaryText,
      redirectUrl: `https://wa.me/${digits}?text=${encodeURIComponent(summaryText)}`,
    }
  }

  if (input.channel === "wechat") {
    const wechatId = config.wechatId?.trim()
    if (!wechatId) {
      throw new Error("wechatId is required for wechat inquiry channel")
    }
    return {
      channel: "wechat",
      summaryText,
      wechatCard: {
        wechatId,
        ...(config.wechatQrUrl ? { qrUrl: config.wechatQrUrl } : {}),
        copyText: summaryText,
      },
    }
  }

  const email = config.email?.trim()
  if (!email) {
    throw new Error("email is required for email inquiry channel")
  }
  const subject = isZh
    ? `商品咨询：${input.productTitle}`
    : `Product Inquiry: ${input.productTitle}`
  return {
    channel: "email",
    summaryText,
    redirectUrl: `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(summaryText)}`,
  }
}
