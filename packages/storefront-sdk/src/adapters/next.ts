import type { StorefrontSdkInstance } from "../router.js"

/**
 * One-line Next.js App Router adapter (`app/api/commerce/[...path]/route.ts`):
 *
 * ```ts
 * export const { GET, POST, PATCH, DELETE } = createNextRouteHandlers(commerceSdk)
 * ```
 */
export function createNextRouteHandlers(sdk: StorefrontSdkInstance) {
  const handler = (req: Request) => sdk.handle(req)
  return {
    GET: handler,
    POST: handler,
    PATCH: handler,
    DELETE: handler,
  }
}
