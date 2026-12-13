export const DEMO_NAMESPACE = "exportshop-demo"

export const DEMO_CURRENCIES = ["usd", "eur", "gbp", "jpy"] as const
export type DemoCurrency = (typeof DEMO_CURRENCIES)[number]

export type DemoSalesMode =
  | "online_purchase"
  | "inquiry"
  | "waitlist"
  | "showcase_only"

export interface DemoMarket {
  key: "us" | "eu" | "uk" | "jp"
  externalRef: string
  name: string
  currencyCode: DemoCurrency
  countries: string[]
  taxInclusive: boolean
  shippingAmount: number
}

export interface DemoCategory {
  externalRef: string
  handle: string
  name: string
  description: string
  defaultSalesMode: DemoSalesMode
  rank: number
  coverImage: string | null
}

export interface DemoProduct {
  externalRef: string
  handle: string
  title: string
  description: string
  categoryHandle: string
  salesMode: DemoSalesMode
  sku: string
  rank: number
  coverImage: string | null
  prices: Record<DemoCurrency, number>
}

/**
 * Mirrors templates/tenant/tenant.config.ts without importing that file from
 * the Medusa runtime. Country codes stay lowercase for Medusa region inputs.
 */
export const DEMO_MARKETS: DemoMarket[] = [
  {
    key: "us",
    externalRef: `${DEMO_NAMESPACE}-region-us`,
    name: "United States",
    currencyCode: "usd",
    countries: ["us"],
    taxInclusive: false,
    // Major currency units for USD/EUR/GBP; integer JPY for the JP market.
    shippingAmount: 12,
  },
  {
    key: "eu",
    externalRef: `${DEMO_NAMESPACE}-region-eu`,
    name: "European Union",
    currencyCode: "eur",
    countries: ["de", "fr", "it", "es", "nl"],
    taxInclusive: true,
    // Major currency units for USD/EUR/GBP; integer JPY for the JP market.
    shippingAmount: 12,
  },
  {
    key: "uk",
    externalRef: `${DEMO_NAMESPACE}-region-uk`,
    name: "United Kingdom",
    currencyCode: "gbp",
    countries: ["gb"],
    taxInclusive: true,
    shippingAmount: 10,
  },
  {
    key: "jp",
    externalRef: `${DEMO_NAMESPACE}-region-jp`,
    name: "Japan",
    currencyCode: "jpy",
    countries: ["jp"],
    taxInclusive: true,
    // JPY has zero decimal places; this is intentionally JPY 1,200.
    shippingAmount: 1200,
  },
]

export const DEMO_CATEGORIES: DemoCategory[] = [
  {
    externalRef: `${DEMO_NAMESPACE}-category-lighting`,
    handle: "demo-lighting",
    name: "Demo Lighting",
    description: "Catalog products configured for direct online purchase.",
    defaultSalesMode: "online_purchase",
    rank: 10,
    coverImage: null,
  },
  {
    externalRef: `${DEMO_NAMESPACE}-category-displays`,
    handle: "demo-displays",
    name: "Demo Displays",
    description: "Catalog products represented by the inquiry sales mode.",
    defaultSalesMode: "inquiry",
    rank: 20,
    coverImage: null,
  },
  {
    externalRef: `${DEMO_NAMESPACE}-category-organizers`,
    handle: "demo-organizers",
    name: "Demo Organizers",
    description: "Catalog products represented by the waitlist sales mode.",
    defaultSalesMode: "waitlist",
    rank: 30,
    coverImage: null,
  },
  {
    externalRef: `${DEMO_NAMESPACE}-category-editions`,
    handle: "demo-editions",
    name: "Demo Editions",
    description: "Catalog products represented by the showcase-only sales mode.",
    defaultSalesMode: "showcase_only",
    rank: 40,
    coverImage: null,
  },
]

export const DEMO_PRODUCTS: DemoProduct[] = [
  {
    externalRef: `${DEMO_NAMESPACE}-product-lamp`,
    handle: "demo-modular-lamp",
    title: "Demo Modular Lamp",
    description:
      "A generic catalog sample for online purchase. No external image is bundled.",
    categoryHandle: "demo-lighting",
    salesMode: "online_purchase",
    sku: "ES-DEMO-LAMP-001",
    rank: 10,
    coverImage: null,
    prices: { usd: 129, eur: 119, gbp: 99, jpy: 19800 },
  },
  {
    externalRef: `${DEMO_NAMESPACE}-product-display-stand`,
    handle: "demo-display-stand",
    title: "Demo Display Stand",
    description:
      "A generic catalog sample for inquiry behavior. The inquiry module is not installed by this seed.",
    categoryHandle: "demo-displays",
    salesMode: "inquiry",
    sku: "ES-DEMO-STAND-001",
    rank: 20,
    coverImage: null,
    prices: { usd: 249, eur: 229, gbp: 199, jpy: 39800 },
  },
  {
    externalRef: `${DEMO_NAMESPACE}-product-travel-organizer`,
    handle: "demo-travel-organizer",
    title: "Demo Travel Organizer",
    description:
      "A generic catalog sample for waitlist behavior. The waitlist module is not installed by this seed.",
    categoryHandle: "demo-organizers",
    salesMode: "waitlist",
    sku: "ES-DEMO-ORGANIZER-001",
    rank: 30,
    coverImage: null,
    prices: { usd: 59, eur: 55, gbp: 45, jpy: 8800 },
  },
  {
    externalRef: `${DEMO_NAMESPACE}-product-collector-case`,
    handle: "demo-collector-case",
    title: "Demo Collector Case",
    description:
      "A generic catalog sample for showcase-only behavior. It is not a real product offer.",
    categoryHandle: "demo-editions",
    salesMode: "showcase_only",
    sku: "ES-DEMO-CASE-001",
    rank: 40,
    coverImage: null,
    prices: { usd: 199, eur: 179, gbp: 159, jpy: 29800 },
  },
]

export const DEMO_SHIPPING_OPTIONS = [
  {
    name: "ExportShop Demo Standard",
    code: "exportshop_demo_standard",
    label: "Standard",
    description: "Demo standard shipping; not a real delivery promise.",
  },
  {
    name: "ExportShop Demo Express",
    code: "exportshop_demo_express",
    label: "Express",
    description: "Demo express shipping; not a real delivery promise.",
  },
] as const

export const DEMO_SALES_CHANNEL_NAME = "Default Sales Channel"
export const DEMO_STOCK_LOCATION_NAME = "ExportShop Demo Warehouse"
export const DEMO_FULFILLMENT_SET_NAME = "ExportShop Demo Delivery"
export const DEMO_SERVICE_ZONE_NAME = "ExportShop Template Markets"
export const DEMO_API_KEY_TITLE = "ExportShop Demo Storefront"

export function buildVariantPrices(
  product: DemoProduct
): Array<{ currency_code: DemoCurrency; amount: number }> {
  return DEMO_CURRENCIES.map((currencyCode) => ({
    currency_code: currencyCode,
    amount: product.prices[currencyCode],
  }))
}
