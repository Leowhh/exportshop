import type { IncomingMessage, ServerResponse } from "node:http"
import type { StorefrontSdkInstance } from "../router.js"

async function readNodeRequestBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const method = (req.method ?? "GET").toUpperCase()
  if (method === "GET" || method === "HEAD") return undefined

  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined
}

/**
 * Node `node:http` / Express / Fastify compatible adapter.
 * Returns `true` if the request matched `sdk.basePath` and was handled, `false` otherwise
 * so host standalone site servers can seamlessly fall through to their own routes.
 */
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "upgrade",
])

export function createNodeHttpHandler(sdk: StorefrontSdkInstance) {
  return async function handleNodeRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<boolean> {
    const rawUrl = req.url ?? "/"
    if (!rawUrl.startsWith(sdk.basePath)) {
      return false
    }

    try {
      const proto =
        (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() ??
        "http"
      const host = req.headers.host ?? "localhost"
      const fullUrl = new URL(rawUrl, `${proto}://${host}`).toString()

      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (HOP_BY_HOP_HEADERS.has(k.toLowerCase())) continue
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item)
        } else if (typeof v === "string") {
          headers.set(k, v)
        }
      }

      const bodyBuf = await readNodeRequestBody(req)
      const webReq = new Request(fullUrl, {
        method: req.method ?? "GET",
        headers,
        body: bodyBuf ? new Uint8Array(bodyBuf) : undefined,
      })

      const webRes = await sdk.handle(webReq)

      res.statusCode = webRes.status
      const setCookies =
        typeof webRes.headers.getSetCookie === "function"
          ? webRes.headers.getSetCookie()
          : []
      if (setCookies.length > 0) {
        res.setHeader("Set-Cookie", setCookies)
      }

      webRes.headers.forEach((value, key) => {
        const lower = key.toLowerCase()
        if (lower === "set-cookie" || HOP_BY_HOP_HEADERS.has(lower)) return
        res.setHeader(key, value)
      })

      const arrayBuffer = await webRes.arrayBuffer()
      res.end(Buffer.from(arrayBuffer))
      return true
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500
        res.setHeader("Content-Type", "application/json; charset=utf-8")
      }
      res.end(
        JSON.stringify({
          code: "BACKEND_UNAVAILABLE",
          error: err instanceof Error ? err.message : "Node HTTP bridge failure",
        })
      )
      return true
    }
  }
}
