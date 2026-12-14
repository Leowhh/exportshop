// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  DEMO_THEMES,
  THEME_STORAGE_KEY,
  getThemeDefinition,
  readStoredTheme,
  storeTheme,
} from "../apps/demo-storefront/src/lib/themes"
import {
  formatDemoMoney,
  getCartSummaryPresentation,
  getMarketPresentation,
  getShippingOptions,
} from "../apps/demo-storefront/src/lib/markets"
import {
  DEMO_PAYMENT_REFERENCE,
  getPaymentBoundary,
  getRefundBoundary,
} from "../apps/demo-storefront/src/lib/payments"

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  window.localStorage.clear()
})

describe("demo-storefront themes", () => {
  it("defines all three themes with all twelve ExportShop CSS variables", () => {
    expect(Object.keys(DEMO_THEMES)).toEqual(["minimal", "obsidian", "warm"])
    for (const id of ["minimal", "obsidian", "warm"] as const) {
      const theme = getThemeDefinition(id).commerce
      expect(Object.keys(theme)).toHaveLength(12)
      expect(theme.colorBackground).toBeTruthy()
      expect(theme.colorText).toBeTruthy()
      expect(theme.fontFamily).toBeTruthy()
    }
    expect(DEMO_THEMES.minimal.commerce.colorBackground).not.toBe(
      DEMO_THEMES.obsidian.commerce.colorBackground
    )
    expect(DEMO_THEMES.warm.commerce.fontFamily).toContain("Georgia")
  })

  it("persists a selected theme and safely falls back for invalid storage", () => {
    expect(readStoredTheme(undefined)).toBe("minimal")
    storeTheme(window.localStorage, "obsidian")
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("obsidian")
    expect(readStoredTheme(window.localStorage)).toBe("obsidian")
    window.localStorage.setItem(THEME_STORAGE_KEY, "not-a-theme")
    expect(readStoredTheme(window.localStorage)).toBe("minimal")
  })
})

describe("demo-storefront US/EU market presentation", () => {
  it("distinguishes US tax-exclusive USD and EU tax-inclusive EUR copy and amounts", () => {
    const us = getMarketPresentation({ id: "us", currencyCode: "usd", taxInclusive: false }, "en")
    const eu = getMarketPresentation({ id: "eu", currencyCode: "eur", taxInclusive: true }, "en")

    expect(us.currencyCode).toBe("USD")
    expect(us.taxBadge).toContain("Tax exclusive")
    expect(us.taxBody).toContain("8%")
    expect(us.defaultCountryCode).toBe("US")
    expect(eu.currencyCode).toBe("EUR")
    expect(eu.taxBadge).toContain("Tax included")
    expect(eu.taxBody).toContain("No additional tax")
    expect(eu.defaultCountryCode).toBe("DE")

    expect(formatDemoMoney(280, "USD", "en")).toMatch(/\$280\.00/)
    expect(formatDemoMoney(260, "EUR", "en")).toMatch(/€260\.00/)
    expect(formatDemoMoney(280, "USD", "zh")).toContain("280.00")

    const usOptions = getShippingOptions("us")
    const euOptions = getShippingOptions("eu")
    expect(usOptions.map((option) => option.amount)).toEqual([15, 35])
    expect(euOptions.map((option) => option.amount)).toEqual([12, 30])
  })

  it("shows estimated US tax separately from included EU tax", () => {
    const us = getCartSummaryPresentation(
      { currencyCode: "USD", taxInclusive: false, taxTotal: 22.4 },
      "en"
    )
    const eu = getCartSummaryPresentation(
      { currencyCode: "EUR", taxInclusive: true, taxTotal: 0 },
      "en"
    )
    expect(us.taxLabel).toContain("8%")
    expect(us.taxValue).toMatch(/22\.40/)
    expect(eu.taxLabel).toContain("included")
    expect(eu.taxValue).toBe("Included in subtotal")
  })
})

describe("demo-storefront payment and refund honesty", () => {
  it("labels local completion as a non-provider demo reference and disables Medusa completion", () => {
    const demo = getPaymentBoundary("demo")
    const medusa = getPaymentBoundary("medusa")

    expect(demo.allowLocalDemoCompletion).toBe(true)
    expect(demo.confirmationLabel).toContain("no charge")
    expect(demo.description).toContain("does not contact Stripe, PayPal")
    expect(DEMO_PAYMENT_REFERENCE).toBe("demo_complete_test")
    expect(medusa.allowLocalDemoCompletion).toBe(false)
    expect(medusa.description).toContain("503")
    expect(medusa.completionNotice).toContain("No payment was attempted")
  })

  it("keeps refunds blocked for T-403 without claiming success", () => {
    const refund = getRefundBoundary()
    expect(refund.status).toBe("blocked")
    expect(refund.task).toBe("T-403")
    expect(refund.body).toContain("No return request, refund, credit, or provider reversal")
    expect(refund.body).not.toMatch(/refund (succeeded|completed)/i)
  })
})
