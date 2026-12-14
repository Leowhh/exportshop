import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

/**
 * GET /admin/exportshop/support
 * Returns sanitized Chatwoot integration status & Dashboard App URLs (no secrets).
 */
export async function GET(
  _req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const chatwootBaseUrl =
    process.env.CHATWOOT_BASE_URL?.trim() || "http://localhost:3001"
  const storefrontUrl =
    process.env.STOREFRONT_URL?.trim() || "http://localhost:3000"

  res.status(200).json({
    chatwootBaseUrl,
    sidebarAppUrl: `${storefrontUrl.replace(/\/+$/, "")}/support/chatwoot-sidebar`,
    websiteTokenConfigured: Boolean(process.env.CHATWOOT_WEBSITE_TOKEN?.trim()),
    hmacConfigured: Boolean(process.env.CHATWOOT_HMAC_SECRET?.trim()),
    dockerCommand: "docker compose --profile chatwoot up -d",
  })
}
