export function formatMoney(
  amount: number | null | undefined,
  currencyCode: string | null | undefined,
  locale?: string
): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return "Price unavailable"
  }
  if (!currencyCode) return amount.toFixed(2)
  try {
    return new Intl.NumberFormat(locale || undefined, {
      style: "currency",
      currency: currencyCode.toUpperCase(),
    }).format(amount)
  } catch {
    return `${currencyCode.toUpperCase()} ${amount.toFixed(2)}`
  }
}

export function formatOrderStatus(paymentStatus: string, platformStatus?: string): string {
  if (platformStatus === "manual_hold") return "Manual review — fulfillment on hold"
  if (
    paymentStatus === "awaiting_async_confirmation" ||
    platformStatus === "payment_received_pending_review"
  ) {
    return "Payment confirmation pending"
  }
  if (paymentStatus === "captured" && platformStatus === "confirmed") return "Order confirmed"
  if (paymentStatus === "refunded") return "Refunded"
  return "Order received"
}

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ")
}
