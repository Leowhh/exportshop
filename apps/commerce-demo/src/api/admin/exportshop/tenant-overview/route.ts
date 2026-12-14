import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"

type TenantSummaryInput = Parameters<
  typeof import("@exportshop/commerce-core", {
    with: { "resolution-mode": "import" },
  })["buildTenantOverviewSummary"]
>[0]

const DEMO_TENANT_SUMMARY_INPUT: TenantSummaryInput = {
  id: process.env.TENANT_ID?.trim() || "demo-tenant",
  name: process.env.TENANT_NAME?.trim() || "Atelier Cross-Border Flagship",
  entity: {
    country: process.env.TENANT_ENTITY_COUNTRY?.trim() || "HK",
  },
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
        name: "US West Overseas Warehouse (LAX)",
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
    provider: process.env.EMAIL_PROVIDER?.trim() || "resend",
  },
  support: {
    provider: "chatwoot",
  },
  compliance: {
    cookieConsent: true,
    dataExport: true,
  },
}

/**
 * GET /admin/exportshop/tenant-overview
 * Read-only, secret-free summary of active tenant configuration + live Medusa DB stats.
 */
export async function GET(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const { buildTenantOverviewSummary } = await import("@exportshop/commerce-core")
  const overview = buildTenantOverviewSummary(DEMO_TENANT_SUMMARY_INPUT)

  let liveStats = {
    productCount: 0,
    variantCount: 0,
    regionCount: 0,
  }

  try {
    const productModule = req.scope.resolve(Modules.PRODUCT) as {
      listAndCountProducts: (
        f?: Record<string, unknown>,
        c?: Record<string, unknown>
      ) => Promise<[Array<{ variants?: unknown[] }>, number]>
    }
    const regionModule = req.scope.resolve(Modules.REGION) as {
      listAndCountRegions: () => Promise<[unknown[], number]>
    }
    const [[products, productCount], [, regionCount]] = await Promise.all([
      productModule.listAndCountProducts({}, { relations: ["variants"] }),
      regionModule.listAndCountRegions(),
    ])
    const variantCount = products.reduce(
      (sum, p) => sum + (Array.isArray(p.variants) ? p.variants.length : 0),
      0
    )
    liveStats = { productCount, variantCount, regionCount }
  } catch {
    // fallback if modules unavailable
  }

  res.status(200).json({ overview, liveStats })
}
