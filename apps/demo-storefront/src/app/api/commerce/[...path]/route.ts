import { createNextRouteHandlers } from "@exportshop/storefront-sdk/next"
import { getCommerceSdk } from "../../../../lib/server-commerce"

// Never statically evaluate commerce responses; every request carries its
// signed cart/market/order cookies and must remain private.
export const dynamic = "force-dynamic"

type CommerceHandler = (request: Request) => Promise<Response>

function lazyHandler(method: "GET" | "POST" | "PATCH" | "DELETE"): CommerceHandler {
  return async (request) => {
    const handlers = createNextRouteHandlers(getCommerceSdk())
    return handlers[method](request)
  }
}

// Do not construct the SDK at module scope: next build collects route metadata
// without runtime secrets. Production validation happens on the first request.
export const GET = lazyHandler("GET")
export const POST = lazyHandler("POST")
export const PATCH = lazyHandler("PATCH")
export const DELETE = lazyHandler("DELETE")
