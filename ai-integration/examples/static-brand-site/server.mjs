import { readFile } from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createNodeHttpHandler,
  createStorefrontSdk,
} from "../../../packages/storefront-sdk/dist/index.js"
import { defineTenant } from "../../../packages/tenant-config/dist/index.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..", "..", "..")
const kitDistDir = path.join(repoRoot, "packages", "storefront-kit", "dist")

const staticSiteTenant = defineTenant({
  id: "static-brand-demo",
  name: "Nordic Studio Demo",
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
      countries: ["de", "fr", "nl"],
      tax: { inclusive: true, provider: "system" },
    },
  ],
  payments: ["stripe", "paypal"],
  fulfillment: {
    locations: [
      {
        id: "hk-main",
        mode: "domestic_direct",
        provider: "manual",
        serves: ["us", "eu"],
      },
    ],
    routing: "nearest_in_stock",
  },
  salesModes: ["online_purchase", "inquiry", "waitlist", "showcase_only"],
  inquiryChannels: ["email", "whatsapp"],
  auth: {
    methods: ["email_otp", "emailpass", "google", "apple"],
    allowHostSsoBridge: true,
    requireVerifiedEmailForOrderClaim: true,
  },
  notification: { provider: "resend" },
  compliance: { cookieConsent: true, dataExport: true },
})

export function createStaticBrandSiteServer(options = {}) {
  const cookieSecret =
    options.cookieSecret ??
    process.env.COMMERCE_COOKIE_SECRET ??
    "static-brand-site-local-demo-cookie-secret-32chars"
  const basePath = options.basePath ?? "/api/commerce"

  const sdk = createStorefrontSdk({
    tenant: options.tenant ?? staticSiteTenant,
    cookieSecret,
    basePath,
    secureCookies: false,
  })
  const handleCommerce = createNodeHttpHandler(sdk)

  const server = http.createServer(async (req, res) => {
    // 1. Same-origin ExportShop BFF routes
    if (await handleCommerce(req, res)) return

    const url = new URL(req.url ?? "/", "http://127.0.0.1")

    try {
      if (url.pathname === "/" || url.pathname === "/index.html") {
        const html = await readFile(path.join(__dirname, "index.html"), "utf8")
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        res.end(html)
        return
      }
      if (url.pathname === "/styles.css") {
        const css = await readFile(path.join(__dirname, "styles.css"), "utf8")
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" })
        res.end(css)
        return
      }
      if (url.pathname === "/vendor/exportshop/embed.iife.js") {
        const js = await readFile(path.join(kitDistDir, "embed.iife.js"), "utf8")
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" })
        res.end(js)
        return
      }
      if (url.pathname === "/vendor/exportshop/embed.css") {
        const css = await readFile(path.join(kitDistDir, "embed.css"), "utf8")
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" })
        res.end(css)
        return
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
      res.end("Not Found")
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" })
      res.end(err instanceof Error ? err.message : "Static server error")
    }
  })

  return { server, sdk }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  const port = Number(process.env.PORT || 4321)
  const { server } = createStaticBrandSiteServer()
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `[static-brand-site] Nordic Studio + ExportShop running at http://127.0.0.1:${port}`
    )
  })
}
