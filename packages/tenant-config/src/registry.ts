import type { AdapterCapabilities, AdapterCategory } from "./types.js"

const BUILTIN_ADAPTERS: readonly AdapterCapabilities[] = [
  // Payment Adapters
  {
    id: "stripe",
    category: "payment",
    displayName: "Stripe (Payment Element + LPMs)",
    isFinancial: true,
    idempotencyKey: true,
    lookup: true,
    supportedEntityCountries: [
      "HK",
      "SG",
      "JP",
      "AU",
      "NZ",
      "US",
      "CA",
      "GB",
      "IE",
      "DE",
      "FR",
      "NL",
      "ES",
      "IT",
      "AT",
      "BE",
      "CH",
      "SE",
      "NO",
      "DK",
      "FI",
      "PL",
      "PT",
      "AE",
    ],
    disallowedEntityReasons: {
      CN: "Stripe does not support Mainland China (CN) merchant entities for standalone checkout acquiring. Use a Hong Kong/overseas entity, PayPal, or a Mainland direct-acquiring gateway (e.g., oceanpayment).",
    },
    supportedMarketCountries: "*",
    supportsPartialRefund: true,
    supportsAsyncDelayedPayment: true,
    medusaProviderResolve: "@medusajs/medusa/payment-stripe",
    defaultOptions: {
      automaticPaymentMethods: true,
    },
  },
  {
    id: "paypal",
    category: "payment",
    displayName: "PayPal Commerce (Smart Buttons & Pay Later)",
    isFinancial: true,
    idempotencyKey: true,
    lookup: true,
    supportedEntityCountries: "*",
    supportedMarketCountries: "*",
    supportsPartialRefund: true,
    supportsAsyncDelayedPayment: false,
    medusaProviderResolve: "@alphabite/medusa-paypal",
  },
  {
    id: "airwallex",
    category: "payment",
    displayName: "Airwallex Online Payments (Cards, Apple/Google Pay & 160+ LPMs)",
    isFinancial: true,
    idempotencyKey: true,
    lookup: true,
    supportedEntityCountries: [
      "HK",
      "SG",
      "AU",
      "NZ",
      "GB",
      "US",
      "NL",
      "DE",
      "FR",
      "IE",
      "ES",
      "IT",
      "BE",
      "JP",
      "CA",
    ],
    disallowedEntityReasons: {
      CN: "Airwallex Global Accounts support Mainland China (CN) entities for marketplace payouts/B2B, but standalone Online Payments (Checkout acquiring) requires a Hong Kong (HK) or supported overseas entity.",
    },
    supportedMarketCountries: "*",
    supportsPartialRefund: true,
    supportsAsyncDelayedPayment: true,
    medusaProviderResolve: "@exportshop/payment-airwallex",
  },
  {
    id: "oceanpayment",
    category: "payment",
    displayName: "Oceanpayment (Mainland China & HK Cross-Border Direct Acquiring)",
    isFinancial: true,
    idempotencyKey: false,
    lookup: true,
    supportedEntityCountries: ["CN", "HK"],
    supportedMarketCountries: "*",
    supportsPartialRefund: true,
    supportsAsyncDelayedPayment: true,
    medusaProviderResolve: "@exportshop/payment-oceanpayment",
  },
  {
    id: "lianlian",
    category: "payment",
    displayName: "LianLian Global Checkout (Mainland China & HK Direct Acquiring)",
    isFinancial: true,
    idempotencyKey: true,
    lookup: true,
    supportedEntityCountries: ["CN", "HK", "SG"],
    supportedMarketCountries: "*",
    supportsPartialRefund: true,
    supportsAsyncDelayedPayment: true,
    medusaProviderResolve: "@exportshop/payment-lianlian",
  },

  // Tax Adapters
  {
    id: "system",
    category: "tax",
    displayName: "Medusa Built-in Tax Rates",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "tp_system",
  },
  {
    id: "avalara",
    category: "tax",
    displayName: "Avalara AvaTax Address-Level Tax",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@u11d/medusa-avalara",
  },

  // Fulfillment Adapters
  {
    id: "manual",
    category: "fulfillment",
    displayName: "Medusa Manual Fulfillment",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    supportsMultiPackage: true,
    medusaProviderResolve: "@medusajs/medusa/fulfillment-manual",
  },
  {
    id: "4px",
    category: "fulfillment",
    displayName: "4PX Cross-Border Direct Parcels",
    isFinancial: false,
    idempotencyKey: false,
    lookup: true,
    supportsMultiPackage: true,
    medusaProviderResolve: "@exportshop/fulfillment-4px",
  },
  {
    id: "yunexpress",
    category: "fulfillment",
    displayName: "YunExpress Cross-Border Direct Parcels",
    isFinancial: false,
    idempotencyKey: false,
    lookup: true,
    supportsMultiPackage: true,
    medusaProviderResolve: "@exportshop/fulfillment-yunexpress",
  },
  {
    id: "shipstation",
    category: "fulfillment",
    displayName: "ShipStation Overseas Warehouse & Commercial Express",
    isFinancial: false,
    idempotencyKey: false,
    lookup: true,
    supportsMultiPackage: true,
    medusaProviderResolve: "@exportshop/fulfillment-shipstation",
  },
  {
    id: "express_insured",
    category: "fulfillment",
    displayName: "High-Value Insured Commercial Express (DHL/FedEx via ShipStation)",
    isFinancial: false,
    idempotencyKey: false,
    lookup: true,
    supportsMultiPackage: true,
    medusaProviderResolve: "@exportshop/fulfillment-shipstation",
  },
  {
    id: "wms",
    category: "fulfillment",
    displayName: "Third-Party Overseas Warehouse WMS",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    supportsMultiPackage: true,
    medusaProviderResolve: "@exportshop/fulfillment-wms",
  },
  {
    id: "dropship",
    category: "fulfillment",
    displayName: "Dropship Supplier Portal / Email Push",
    isFinancial: false,
    idempotencyKey: false,
    lookup: false,
    supportsMultiPackage: false,
    medusaProviderResolve: "@exportshop/fulfillment-dropship",
  },

  // Tracking Adapters
  {
    id: "aftership",
    category: "tracking",
    displayName: "AfterShip Multi-Carrier Tracking Aggregator",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@exportshop/tracking-aftership",
  },

  // Notification Adapters
  {
    id: "resend",
    category: "notification",
    displayName: "Resend Transactional Email",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@exportshop/notification-resend",
  },
  {
    id: "sendgrid",
    category: "notification",
    displayName: "SendGrid Transactional Email",
    isFinancial: false,
    idempotencyKey: false,
    lookup: false,
    medusaProviderResolve: "@medusajs/medusa/notification-sendgrid",
  },

  // Support Adapters
  {
    id: "chatwoot",
    category: "support",
    displayName: "Chatwoot Open-Source Live Chat & Order Sidebar App",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@exportshop/support-chatwoot",
  },

  // Auth Adapters
  {
    id: "email_otp",
    category: "auth",
    displayName: "Passwordless Email 6-Digit OTP / Magic Link",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@exportshop/commerce-core/auth-email-otp",
  },
  {
    id: "emailpass",
    category: "auth",
    displayName: "Email & Password Authentication",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@medusajs/medusa/auth-emailpass",
  },
  {
    id: "google",
    category: "auth",
    displayName: "Google OAuth 2.0 Sign-In",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@medusajs/medusa/auth-google",
  },
  {
    id: "apple",
    category: "auth",
    displayName: "Sign in with Apple",
    isFinancial: false,
    idempotencyKey: true,
    lookup: true,
    medusaProviderResolve: "@exportshop/commerce-core/auth-apple",
  },
]

export class AdapterRegistry {
  private readonly adapters = new Map<string, AdapterCapabilities>()

  constructor(initial: readonly AdapterCapabilities[] = BUILTIN_ADAPTERS) {
    for (const adapter of initial) {
      this.register(adapter)
    }
  }

  private makeKey(category: AdapterCategory, id: string): string {
    return `${category}:${id.trim().toLowerCase()}`
  }

  register(capability: AdapterCapabilities): this {
    const normalizedId = capability.id.trim().toLowerCase()
    this.adapters.set(this.makeKey(capability.category, normalizedId), {
      ...capability,
      id: normalizedId,
    })
    return this
  }

  get(category: AdapterCategory, id: string): AdapterCapabilities | undefined {
    if (!id) return undefined
    return this.adapters.get(this.makeKey(category, id))
  }

  listByCategory(category: AdapterCategory): AdapterCapabilities[] {
    const result: AdapterCapabilities[] = []
    for (const item of this.adapters.values()) {
      if (item.category === category) {
        result.push(item)
      }
    }
    return result
  }
}

export function createDefaultAdapterRegistry(): AdapterRegistry {
  return new AdapterRegistry()
}
