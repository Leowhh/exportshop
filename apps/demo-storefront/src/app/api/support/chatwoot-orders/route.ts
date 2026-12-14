import { NextResponse } from "next/server"
import {
  buildChatwootSidebarOrdersPayload,
  type SidebarOrderInput,
} from "@exportshop/support-chatwoot"

export const runtime = "nodejs"

const SAMPLE_ORDERS_BY_EMAIL: Record<string, SidebarOrderInput[]> = {
  "elena.vance@studio-ny.example": [
    {
      orderId: "ord_us_1041",
      displayId: "#1041",
      status: "confirmed",
      currency: "USD",
      total: 280,
      createdAt: "2026-12-12T15:20:00Z",
      shipments: [
        {
          packageId: "pkg_ord_us_1041_1",
          status: "in_transit",
          carrier: "UPS",
          trackingNumber: "1Z999AA10123456784",
        },
      ],
    },
  ],
  "lukas.weber@berlin-arch.example": [
    {
      orderId: "ord_eu_2089",
      displayId: "#2089",
      status: "fulfilled",
      currency: "EUR",
      total: 272,
      createdAt: "2026-12-10T09:45:00Z",
      shipments: [
        {
          packageId: "pkg_ord_eu_2089_1",
          status: "delivered",
          carrier: "DHL",
          trackingNumber: "DHL-DE-00340434192",
        },
      ],
    },
  ],
}

/**
 * GET /api/support/chatwoot-orders?email=...
 * Strictly read-only order & tracking projection for the Chatwoot Dashboard App sidebar.
 */
export async function GET(request: Request) {
  const requiredToken = process.env.CHATWOOT_SIDEBAR_TOKEN?.trim()
  if (requiredToken) {
    const provided = request.headers.get("x-chatwoot-sidebar-token")?.trim()
    if (provided !== requiredToken) {
      return NextResponse.json(
        { error: "Unauthorized sidebar token" },
        { status: 401 }
      )
    }
  }

  const url = new URL(request.url)
  const email = (url.searchParams.get("email") ?? "").trim().toLowerCase()
  if (!email) {
    return NextResponse.json(
      buildChatwootSidebarOrdersPayload("", [])
    )
  }

  const orders = SAMPLE_ORDERS_BY_EMAIL[email] ?? [
    {
      orderId: "ord_demo_recent",
      displayId: "#1088",
      status: "confirmed",
      currency: "USD",
      total: 317.4,
      createdAt: new Date().toISOString(),
      shipments: [
        {
          packageId: "pkg_demo_recent_1",
          status: "shipped",
          carrier: "4PX",
          trackingNumber: "4PX30009182736",
        },
      ],
    },
  ]

  return NextResponse.json(buildChatwootSidebarOrdersPayload(email, orders))
}
