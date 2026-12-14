import { defineTenant } from "@exportshop/tenant-config"

/**
 * Standard Tenant Template 2 (T-604):
 * US Legal Entity · Local US/EU Warehouses · Avalara US Tax + EU VAT Inclusive
 */
export default defineTenant({
  id: "tpl-us-eu-local",
  name: "US & EU Local Warehouse Template",
  entity: { country: "US" },
  locales: ["en", "de", "fr"],
  markets: [
    {
      id: "us",
      name: "United States",
      currency: "USD",
      countries: ["us"],
      tax: { inclusive: false, provider: "avalara" },
    },
    {
      id: "eu",
      name: "European Union",
      currency: "EUR",
      countries: ["de", "fr", "nl", "be"],
      tax: { inclusive: true, provider: "system" },
    },
  ],
  payments: ["stripe", "paypal"],
  fulfillment: {
    routing: "nearest_in_stock",
    locations: [
      {
        id: "loc-us-nj",
        name: "US East Local Warehouse",
        countryCode: "US",
        mode: "overseas_warehouse",
        provider: "shipstation",
        serves: ["us"],
        priority: 1,
      },
      {
        id: "loc-eu-de",
        name: "Germany EU Fulfillment Center",
        countryCode: "DE",
        mode: "overseas_warehouse",
        provider: "wms",
        serves: ["eu"],
        priority: 1,
      },
    ],
  },
  tracking: "aftership",
  salesModes: ["online_purchase", "waitlist", "showcase_only"],
  auth: {
    methods: ["email_otp", "google", "apple"],
    allowHostSsoBridge: true,
    requireVerifiedEmailForOrderClaim: true,
  },
  notification: {
    provider: "sendgrid",
    fromEmail: "orders@us-eu-local.example.com",
  },
  support: {
    provider: "chatwoot",
  },
  compliance: {
    cookieConsent: true,
    dataExport: true,
  },
})
