import { defineTenant } from "@exportshop/tenant-config"

/**
 * Universal overseas brand tenant template (Hong Kong entity, US/EU/UK/JP markets,
 * hybrid domestic direct + US overseas warehouse routing, 4 sales modes, overseas OTP/Google/Apple auth).
 */
export default defineTenant({
  id: "exportshop-atelier",
  name: "ExportShop Atelier",
  entity: { country: "HK" },
  locales: ["en", "zh"],
  markets: [
    {
      id: "us",
      name: "United States",
      currency: "usd",
      countries: ["us"],
      tax: { inclusive: false, provider: "system" },
    },
    {
      id: "eu",
      name: "European Union",
      currency: "eur",
      countries: ["de", "fr", "it", "es", "nl"],
      tax: { inclusive: true, provider: "system" },
    },
    {
      id: "uk",
      name: "United Kingdom",
      currency: "gbp",
      countries: ["gb"],
      tax: { inclusive: true, provider: "system" },
    },
    {
      id: "jp",
      name: "Japan",
      currency: "jpy",
      countries: ["jp"],
      tax: { inclusive: true, provider: "system" },
    },
  ],
  payments: ["stripe", "paypal", "airwallex"],
  fulfillment: {
    locations: [
      {
        id: "cn-sz",
        name: "Shenzhen Direct Hub",
        countryCode: "CN",
        mode: "domestic_direct",
        provider: "4px",
        serves: ["us", "eu", "uk", "jp"],
        priority: 2,
      },
      {
        id: "us-nj",
        name: "New Jersey Warehouse",
        countryCode: "US",
        mode: "overseas_warehouse",
        provider: "shipstation",
        serves: ["us"],
        priority: 1,
      },
    ],
    routing: "nearest_in_stock",
    highValue: {
      threshold: 1000,
      currency: "usd",
      provider: "express_insured",
    },
  },
  tracking: "aftership",
  salesModes: ["online_purchase", "inquiry", "waitlist", "showcase_only"],
  inquiryChannels: ["email", "whatsapp"],
  auth: {
    methods: ["email_otp", "emailpass", "google", "apple"],
    allowHostSsoBridge: true,
    requireVerifiedEmailForOrderClaim: true,
  },
  notification: {
    provider: "resend",
    templates: "./templates/email",
    fromEmail: "orders@atelier.example.com",
  },
  support: {
    provider: "chatwoot",
  },
  compliance: {
    cookieConsent: true,
    dataExport: true,
  },
})
