# Node `node:http` & Express Integration Snippet

## 1. Plain Node `node:http` Server

```js
import http from "node:http"
import { createNodeHttpHandler, createStorefrontSdk } from "@exportshop/storefront-sdk"
import tenantConfig from "./tenant.config.js"

const sdk = createStorefrontSdk({
  tenant: tenantConfig,
  cookieSecret: process.env.COMMERCE_COOKIE_SECRET,
  basePath: "/api/commerce",
})

const handleCommerce = createNodeHttpHandler(sdk)

const server = http.createServer(async (req, res) => {
  // 1. Let ExportShop handle `/api/commerce/*`
  if (await handleCommerce(req, res)) return

  // 2. Host static HTML / existing routes continue completely untouched
  serveHostSite(req, res)
})

server.listen(4321, "127.0.0.1")
```

## 2. Express Middleware Mounting

```js
import express from "express"
import { createNodeHttpHandler, createStorefrontSdk } from "@exportshop/storefront-sdk"

const app = express()
const sdk = createStorefrontSdk({
  tenant: tenantConfig,
  cookieSecret: process.env.COMMERCE_COOKIE_SECRET,
  basePath: "/api/commerce",
})
const handleCommerce = createNodeHttpHandler(sdk)

// Mount BEFORE `express.json()` so the raw request stream is preserved for the SDK
app.use("/api/commerce", async (req, res, next) => {
  const handled = await handleCommerce(req, res)
  if (!handled) next()
})
```

## 3. Serving the Prebuilt IIFE Embed on a Static Brand Site

Serve `packages/storefront-kit/dist/embed.iife.js` and `dist/embed.css` from `/vendor/exportshop/` on the same origin, then include in HTML:

```html
<link rel="stylesheet" href="/vendor/exportshop/embed.css" />
<button data-es-cart-toggle data-es-cart-label="Bag"></button>
<div data-es-product="travertine-desk-lamp" data-es-market="us" data-es-locale="en"></div>
<script src="/vendor/exportshop/embed.iife.js"></script>
```
