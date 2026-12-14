import { defineTenant } from "@exportshop/tenant-config"

/**
 * Standard Tenant Template 1 (T-604):
 * Hong Kong (HK) Legal Entity · Hybrid Fulfillment (CN Direct 4PX + US Overseas Warehouse)
 */
export default defineTenant({
  id: "tpl-hk-hybrid",
  name: "HK Hybrid Cross-Border Template",
  entity: { country: "HK" },
  locales: ["en", "zh-CN", "de", "ja"],
  markets: [
    {
      id: "us",
      name: "United States",
      currency: "USD",
      countries: ["us"],
      tax: { inclusive: false, provider: "system" },
    },
    {
      id: "eu",
      name: "European Union",
      currency: "EUR",
      countries: ["de", "fr", "nl", "it", "es"],
      tax: { inclusive: true, provider: "system" },
    },
    {
      id: "gb",
      name: "United Kingdom",
      currency: "GBP",
      countries: ["gb"],
      tax: { inclusive: true, provider: "system" },
    },
    {
      id: "jp",
      name: "Japan",
      currency: "JPY",
      countries: ["jp"],
      tax: { inclusive: true, provider: "system" },
    },
  ],
  payments: ["stripe", "airwallex", "paypal"],
  fulfillment: {
    routing: "nearest_in_stock",
    locations: [
      {
        id: "loc-us-lax",
        name: "US West Overseas Warehouse",
        countryCode: "US",
        mode: "overseas_warehouse",
        provider: "shipstation",
        serves: ["us"],
        priority: 1,
      },
      {
        id: "loc-cn-sz",
        name: "Shenzhen Direct Cross-Border Hub",
        countryCode: "CN",
        mode: "domestic_direct",
        provider: "4px",
        serves: ["us", "eu", "gb", "jp"],
        priority: 2,
      },
    ],
    highValue: {
      threshold: 500,
      currency: "USD",
      provider: "shipstation",
    },
  },
  tracking: "aftership",
  salesModes: ["online_purchase", "inquiry", "waitlist", "showcase_only"],
  inquiryChannels: ["email", "whatsapp", "wechat"],
  auth: {
    methods: ["email_otp", "emailpass", "google", "apple"],
    allowHostSsoBridge: true,
    requireVerifiedEmailForOrderClaim: true,
  },
  notification: {
    provider: "resend",
    fromEmail: "orders@hk-hybrid.example.com",
  },
  support: {
    provider: "chatwoot",
  },
  compliance: {
    cookieConsent: true,
    dataExport: true,
  },
})
