import { formatMoney, type CartDTO, type MarketDTO } from "@exportshop/storefront-kit"

export type DemoMarketId = "us" | "eu"
export type DemoLocale = "en" | "zh"
export type ShippingOptionId = "ship_standard" | "ship_express"

export interface DemoMarketDefinition {
  id: DemoMarketId
  name: string
  currencyCode: "USD" | "EUR"
  locale: DemoLocale
  defaultCountryCode: "US" | "DE"
  taxInclusive: boolean
  standardShipping: number
  expressShipping: number
}

export const DEMO_MARKET_DEFINITIONS: Readonly<Record<DemoMarketId, DemoMarketDefinition>> = {
  us: {
    id: "us",
    name: "United States",
    currencyCode: "USD",
    locale: "en",
    defaultCountryCode: "US",
    taxInclusive: false,
    standardShipping: 15,
    expressShipping: 35,
  },
  eu: {
    id: "eu",
    name: "European Union",
    currencyCode: "EUR",
    locale: "en",
    defaultCountryCode: "DE",
    taxInclusive: true,
    standardShipping: 12,
    expressShipping: 30,
  },
}

export const DEMO_LOCALES: ReadonlyArray<{ id: DemoLocale; label: string }> = [
  { id: "en", label: "EN" },
  { id: "zh", label: "中文" },
]

export function normalizeLocale(value: unknown): DemoLocale {
  return value === "zh" ? "zh" : "en"
}

export function normalizeMarketId(value: unknown): DemoMarketId {
  if (value === "eu") return "eu"
  if (value === "us") return "us"
  return DEMO_MARKET_DEFINITIONS.us.id
}

export function resolveMarketId(
  market?: Pick<MarketDTO, "id" | "currencyCode" | "taxInclusive"> | null
): DemoMarketId {
  if (market?.id === "eu" || market?.id === "us") return market.id
  const currency = market?.currencyCode?.toUpperCase()
  if (currency === "EUR" || market?.taxInclusive === true) return "eu"
  return "us"
}

export function marketDefinition(
  market?: Pick<MarketDTO, "id" | "currencyCode" | "taxInclusive"> | null
): DemoMarketDefinition {
  return DEMO_MARKET_DEFINITIONS[resolveMarketId(market)]
}

export function formatDemoMoney(
  amount: number | null | undefined,
  currencyCode: string,
  locale: DemoLocale | string = "en"
): string {
  return formatMoney(amount, currencyCode, locale === "zh" ? "zh-CN" : "en-US")
}

export interface MarketPresentation {
  marketId: DemoMarketId
  currencyCode: "USD" | "EUR"
  taxBadge: string
  taxTitle: string
  taxBody: string
  shippingNote: string
  totalNote: string
  defaultCountryCode: "US" | "DE"
}

export function getMarketPresentation(
  market?: Pick<MarketDTO, "id" | "currencyCode" | "taxInclusive"> | null,
  locale: DemoLocale | string = "en"
): MarketPresentation {
  const definition = marketDefinition(market)
  const zh = normalizeLocale(locale) === "zh"

  if (definition.id === "eu") {
    return {
      marketId: "eu",
      currencyCode: "EUR",
      taxBadge: zh ? "欧盟 · EUR · 含税价" : "EU · EUR · Tax included",
      taxTitle: zh ? "增值税已包含在商品价格中" : "VAT included in item prices",
      taxBody: zh
        ? "演示商品价格已含税，结账不会额外加税。订单合计不另加税额；此处不计算或申报具体税率。"
        : "Demo item prices are tax-inclusive. No additional tax is added at checkout; the demo does not calculate or file a country-specific VAT amount.",
      shippingNote: zh
        ? `标准配送 ${formatDemoMoney(definition.standardShipping, "EUR", locale)}；快捷配送 ${formatDemoMoney(definition.expressShipping, "EUR", locale)}。`
        : `Standard ${formatDemoMoney(definition.standardShipping, "EUR", locale)}; express ${formatDemoMoney(definition.expressShipping, "EUR", locale)}.`,
      totalNote: zh
        ? "商品小计已含演示增值税，运费另计。"
        : "Item subtotal includes demo VAT; shipping is added separately.",
      defaultCountryCode: "DE",
    }
  }

  return {
    marketId: "us",
    currencyCode: "USD",
    taxBadge: zh ? "美国 · USD · 价外税" : "US · USD · Tax exclusive",
    taxTitle: zh ? "销售税在地址校验后计算" : "Sales tax is added after address validation",
    taxBody: zh
      ? "演示引擎对支持的美国地址按商品小计加收 8% 估算销售税；不是实际税务申报或地址级税率服务。"
      : "The demo engine adds an estimated 8% sales tax on item subtotal after a supported US address. This is not a live address-level tax or filing service.",
    shippingNote: zh
      ? `标准配送 ${formatDemoMoney(definition.standardShipping, "USD", locale)}；快捷配送 ${formatDemoMoney(definition.expressShipping, "USD", locale)}。`
      : `Standard ${formatDemoMoney(definition.standardShipping, "USD", locale)}; express ${formatDemoMoney(definition.expressShipping, "USD", locale)}.`,
    totalNote: zh
      ? "商品价格不含税；运费和估算销售税在下单前加入。"
      : "Item prices exclude tax. Shipping and estimated sales tax are added before completion.",
    defaultCountryCode: "US",
  }
}

export interface DemoShippingOption {
  id: ShippingOptionId
  label: string
  description: string
  amount: number
  currencyCode: "USD" | "EUR"
}

export function getShippingOptions(marketId: unknown): DemoShippingOption[] {
  const definition = DEMO_MARKET_DEFINITIONS[normalizeMarketId(marketId)]
  return [
    {
      id: "ship_standard",
      label: "Standard demo delivery",
      description: "Tracked concept shipping; no real delivery promise.",
      amount: definition.standardShipping,
      currencyCode: definition.currencyCode,
    },
    {
      id: "ship_express",
      label: "Express demo delivery",
      description: "Faster concept shipping; no real carrier is contacted.",
      amount: definition.expressShipping,
      currencyCode: definition.currencyCode,
    },
  ]
}

export interface CartSummaryPresentation {
  currencyCode: string
  taxLabel: string
  taxValue: string
  taxIncluded: boolean
  totalNote: string
}

export function getCartSummaryPresentation(
  cart: Pick<CartDTO, "currencyCode" | "taxInclusive" | "taxTotal">,
  locale: DemoLocale | string = "en"
): CartSummaryPresentation {
  const guidance = getMarketPresentation(
    { id: cart.taxInclusive ? "eu" : "us", currencyCode: cart.currencyCode, taxInclusive: cart.taxInclusive },
    locale
  )
  const zh = normalizeLocale(locale) === "zh"
  return {
    currencyCode: cart.currencyCode,
    taxLabel: cart.taxInclusive
      ? zh ? "增值税（已含）" : "VAT (included)"
      : zh ? "估算销售税（8%）" : "Estimated sales tax (8%)",
    taxValue: cart.taxInclusive
      ? zh ? "已含在小计" : "Included in subtotal"
      : formatDemoMoney(cart.taxTotal, cart.currencyCode, locale),
    taxIncluded: cart.taxInclusive,
    totalNote: guidance.totalNote,
  }
}

export function createDefaultAddress(marketId: unknown) {
  const countryCode = DEMO_MARKET_DEFINITIONS[normalizeMarketId(marketId)].defaultCountryCode
  return {
    firstName: "",
    lastName: "",
    address1: "",
    address2: "",
    city: "",
    province: "",
    postalCode: "",
    countryCode,
    phone: "",
    company: "",
  }
}
