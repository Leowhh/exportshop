import { defineTenant, type TenantConfig } from "@exportshop/tenant-config"

/**
 * Minimal US/EU fixture for the standalone demo. It intentionally contains
 * only the two markets exercised by Phase A; the broader template remains in
 * /templates/tenant.
 */
export const demoTenant: TenantConfig = defineTenant({
  id: "exportshop-demo-storefront",
  name: "ExportShop Demo Storefront",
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
  ],
  // The ID is a tenant fixture only. Demo checkout never calls this provider.
  payments: ["stripe"],
  fulfillment: {
    locations: [
      {
        id: "demo-hub",
        name: "Demo fulfillment hub",
        countryCode: "HK",
        mode: "domestic_direct",
        provider: "4px",
        serves: ["us", "eu"],
        priority: 1,
      },
    ],
    routing: "nearest_in_stock",
  },
  salesModes: ["online_purchase", "inquiry", "waitlist", "showcase_only"],
  inquiryChannels: ["email", "whatsapp"],
  auth: {
    methods: ["email_otp"],
    requireVerifiedEmailForOrderClaim: true,
  },
  notification: {
    provider: "resend",
    fromEmail: "orders@example.test",
  },
  compliance: {
    cookieConsent: true,
    dataExport: false,
  },
})
