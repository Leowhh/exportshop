import { defineTenant } from "@exportshop/tenant-config"

/**
 * Standard Tenant Template 3 (T-604):
 * Mainland China (CN) Legal Entity · Cross-Border Direct Shipping
 * Complies with D-04: NO Stripe or Airwallex online acquiring; uses PayPal + CN direct gateway.
 */
export default defineTenant({
  id: "tpl-cn-direct",
  name: "CN Mainland Direct Export Template",
  entity: { country: "CN" },
  locales: ["en", "zh-CN", "ja"],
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
      countries: ["de", "fr", "nl"],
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
  payments: ["paypal", "oceanpayment"],
  fulfillment: {
    routing: "priority_order",
    locations: [
      {
        id: "loc-cn-sz",
        name: "Shenzhen Direct Export Warehouse",
        countryCode: "CN",
        mode: "domestic_direct",
        provider: "4px",
        serves: ["us", "eu", "jp"],
        priority: 1,
      },
    ],
  },
  tracking: "aftership",
  salesModes: ["online_purchase", "inquiry", "waitlist", "showcase_only"],
  inquiryChannels: ["email", "whatsapp", "wechat"],
  auth: {
    methods: ["email_otp", "emailpass"],
    allowHostSsoBridge: true,
    requireVerifiedEmailForOrderClaim: true,
  },
  notification: {
    provider: "resend",
    fromEmail: "orders@cn-direct.example.com",
  },
  compliance: {
    cookieConsent: true,
    dataExport: true,
  },
})
