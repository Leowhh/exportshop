import { NextResponse } from "next/server"
import { computeChatwootIdentifierHash } from "@exportshop/support-chatwoot"

export const runtime = "nodejs"

/**
 * GET /api/support/chatwoot-config?identifier=...
 * Returns public Chatwoot widget settings and optional server-computed HMAC
 * identity verification hash. Secrets never leave the server (R-03).
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const identifier = url.searchParams.get("identifier")?.trim() || ""

  const baseUrl =
    process.env.CHATWOOT_BASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_CHATWOOT_BASE_URL?.trim() ||
    ""
  const websiteToken =
    process.env.CHATWOOT_WEBSITE_TOKEN?.trim() ||
    process.env.NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN?.trim() ||
    ""
  const hmacSecret = process.env.CHATWOOT_HMAC_SECRET?.trim() || ""

  const configured = Boolean(baseUrl && websiteToken)
  const identifierHash =
    configured && identifier && hmacSecret
      ? computeChatwootIdentifierHash(identifier, hmacSecret)
      : undefined

  return NextResponse.json({
    mode: configured ? "chatwoot" : "local_preview",
    baseUrl: baseUrl || "http://localhost:3001",
    websiteToken: configured ? websiteToken : null,
    hmacEnabled: Boolean(hmacSecret),
    ...(identifierHash ? { identifierHash } : {}),
  })
}
