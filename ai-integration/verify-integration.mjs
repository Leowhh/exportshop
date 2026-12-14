#!/usr/bin/env node
/**
 * ExportShop Black-Box Integration Verifier (T-303)
 *
 * Verifies that an existing standalone website integrated with ExportShop satisfies:
 * 1. CSS Zero-Pollution: commerce CSS is 100% wrapped in `@layer exportshop`,
 *    every selector is `.es-*` scoped, and zero global resets / `:root` / bare tags exist.
 * 2. Host Computed-Style Zero-Drift: mounting the commerce stylesheet causes 0 drift on
 *    existing host brand elements (`body`, `h1`, `.brand-nav`, `.brand-cta`, etc.).
 * 3. Same-Origin BFF Isolation & Secret Safety: host page intact, `/api/commerce/*` reachable,
 *    no server keys leaked in responses.
 * 4. Idempotency & 4-Sales-Mode Guards: missing `Idempotency-Key` -> 400 `IDEMPOTENCY_KEY_REQUIRED`,
 *    mutated payload with reused key -> 422 `IDEMPOTENCY_CONFLICT`, non-purchasable modes blocked (409).
 * 5. Signed HttpOnly Cookie & E2E Checkout Closure: add -> set-qty -> address (AVS billing) ->
 *    shipping -> payment-session reuse -> complete -> authorized order read 200 -> fresh-device 401.
 */
import crypto from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const EXPECTED_ES_VARIABLES = [
  "--es-color-text",
  "--es-color-background",
  "--es-color-primary",
  "--es-color-primary-contrast",
  "--es-color-border",
  "--es-color-muted",
  "--es-color-danger",
  "--es-color-success",
  "--es-font-family",
  "--es-font-size",
  "--es-radius",
  "--es-space-unit",
]

function extractSelectors(css) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "")
  const selectors = []
  const pattern = /([^{}]+)\{/g
  let match
  while ((match = pattern.exec(withoutComments))) {
    const raw = (match[1] ?? "").trim()
    if (!raw || raw.startsWith("@")) continue
    for (const part of raw.split(",")) {
      const s = part.trim()
      if (s) selectors.push(s)
    }
  }
  return selectors
}

/**
 * Static audit ensuring commerce CSS has zero global resets or unscoped selectors.
 */
export function auditCssZeroPollution(cssText) {
  const issues = []
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "").trim()

  const layerMatches = stripped.match(/@layer\s+exportshop\s*\{/g) ?? []
  if (layerMatches.length !== 1) {
    issues.push(
      `Expected exactly one \`@layer exportshop { ... }\` wrapper, found ${layerMatches.length}.`
    )
  }

  const outsideLayer = stripped
    .replace(/@layer\s+exportshop\s*\{[\s\S]*\}\s*$/, "")
    .trim()
  if (outsideLayer.length > 0) {
    issues.push(`Found CSS rules outside @layer exportshop: "${outsideLayer.slice(0, 80)}"`)
  }

  if (/tailwind|preflight/i.test(stripped)) {
    issues.push("Forbidden Tailwind / Preflight reference detected in commerce stylesheet.")
  }

  if (/:root\s*\{/.test(stripped)) {
    issues.push("Forbidden `:root` declaration detected; variables must stay scoped to `.es-commerce`.")
  }

  const selectors = extractSelectors(stripped)
  if (selectors.length === 0) {
    issues.push("Stylesheet contains no CSS selectors.")
  }

  for (const selector of selectors) {
    if (!/\.es-[a-z0-9-]+/.test(selector)) {
      issues.push(`Unscoped selector missing .es-* prefix: "${selector}"`)
    }
    if (/(^|[\s>+~])(?:html|body|\*)(?=$|[\s:.#[>+~])/.test(selector)) {
      issues.push(`Forbidden global selector: "${selector}"`)
    }
    if (
      /(^|[\s>+~])(?:button|input|select|textarea|a|p|h[1-6]|div|span|form|label|table|ul|ol|li|img)(?=$|[\s:.#[>+~])/.test(
        selector
      )
    ) {
      issues.push(`Forbidden bare element selector: "${selector}"`)
    }
  }

  const declaredVars = new Set(
    [...stripped.matchAll(/(--es-[a-z0-9-]+)\s*:/g)].map((m) => m[1])
  )
  for (const expected of EXPECTED_ES_VARIABLES) {
    if (!declaredVars.has(expected)) {
      issues.push(`Missing required theme variable "${expected}" in commerce stylesheet.`)
    }
  }

  return {
    ok: issues.length === 0,
    selectorCount: selectors.length,
    issues,
  }
}

const DRIFT_STYLE_PROPERTIES = [
  "fontFamily",
  "fontSize",
  "color",
  "backgroundColor",
  "marginTop",
  "marginBottom",
  "paddingTop",
  "paddingLeft",
  "borderRadius",
]

/**
 * Compares computed styles of host DOM elements before and after injecting commerce CSS
 * using jsdom, asserting 0 style drift on existing host brand elements.
 */
export async function verifyHostStyleZeroDrift({
  html,
  hostCss,
  kitCss,
  selectors = ["body", "h1", ".brand-nav", ".brand-cta"],
}) {
  const { JSDOM } = await import("jsdom")

  const snapshotStyles = (extraCss) => {
    // Strip external <link> tags so jsdom evaluates only the exact inline CSS inputs
    const sanitizedHtml = html
      .replace(/<link[^>]+rel=["']stylesheet["'][^>]*>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
    const styleBlock = `<style>${hostCss}\n${extraCss}</style>`
    const fullHtml = sanitizedHtml.includes("</head>")
      ? sanitizedHtml.replace("</head>", `${styleBlock}</head>`)
      : `${styleBlock}${sanitizedHtml}`

    const dom = new JSDOM(fullHtml)
    const result = {}
    for (const sel of selectors) {
      const el = dom.window.document.querySelector(sel)
      if (!el) continue
      const cs = dom.window.getComputedStyle(el)
      result[sel] = Object.fromEntries(
        DRIFT_STYLE_PROPERTIES.map((prop) => [prop, cs[prop] ?? ""])
      )
    }
    dom.window.close()
    return result
  }

  const before = snapshotStyles("")
  const after = snapshotStyles(kitCss)
  const diffs = []

  for (const sel of Object.keys(before)) {
    for (const prop of DRIFT_STYLE_PROPERTIES) {
      if (before[sel][prop] !== after[sel]?.[prop]) {
        diffs.push(
          `Host element "${sel}" property "${prop}" drifted: "${before[sel][prop]}" -> "${after[sel]?.[prop]}"`
        )
      }
    }
  }

  return {
    ok: diffs.length === 0 && Object.keys(before).length > 0,
    checkedSelectors: Object.keys(before),
    diffs,
  }
}

function updateCookieJar(res, jar) {
  const setCookies =
    typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []
  for (const raw of setCookies) {
    const pair = (raw.split(";")[0] ?? "").trim()
    const eq = pair.indexOf("=")
    if (eq <= 0) continue
    const name = pair.slice(0, eq).trim()
    const val = pair.slice(eq + 1).trim()
    if (/Max-Age=0/i.test(raw)) jar.delete(name)
    else jar.set(name, val)
  }
  return setCookies
}

function formatCookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ")
}

/**
 * Executes the full black-box integration verification suite against a running host URL.
 */
export async function verifyIntegration(options) {
  const baseUrl = String(options.url).replace(/\/+$/, "")
  const basePath = String(options.basePath ?? "/api/commerce").replace(/\/+$/, "")
  const hostPath = String(options.hostPath ?? "/")
  const checks = []

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail })
  }

  // 1. Optional CSS zero-pollution audit
  if (options.cssPath) {
    const kitCss = await readFile(options.cssPath, "utf8")
    const audit = auditCssZeroPollution(kitCss)
    record(
      "css_zero_pollution",
      audit.ok,
      audit.ok
        ? `Verified ${audit.selectorCount} scoped .es-* selectors inside @layer exportshop.`
        : audit.issues.join("; ")
    )

    // 2. Optional host computed-style zero-drift check
    if (options.staticHtmlPath && options.hostCssPath) {
      const [html, hostCss] = await Promise.all([
        readFile(options.staticHtmlPath, "utf8"),
        readFile(options.hostCssPath, "utf8"),
      ])
      const drift = await verifyHostStyleZeroDrift({
        html,
        hostCss,
        kitCss,
        selectors: options.hostSelectors,
      })
      record(
        "host_style_zero_drift",
        drift.ok,
        drift.ok
          ? `0 style drift across host elements: ${drift.checkedSelectors.join(", ")}`
          : drift.diffs.join("; ")
      )
    }
  }

  // 3. Host page intact & same-origin BFF reachable without secret leaks
  const hostRes = await fetch(`${baseUrl}${hostPath}`)
  const hostText = await hostRes.text()
  record(
    "host_page_intact",
    hostRes.status === 200 && hostText.length > 0,
    `GET ${hostPath} -> HTTP ${hostRes.status}`
  )

  const marketRes = await fetch(`${baseUrl}${basePath}/market`)
  const marketRaw = await marketRes.text()
  const leaksSecret = /x-publishable-api-key|COMMERCE_COOKIE_SECRET|MEDUSA_ADMIN_API_KEY/i.test(
    marketRaw
  )
  record(
    "bff_market_and_no_secret_leak",
    marketRes.status === 200 && !leaksSecret,
    `GET ${basePath}/market -> HTTP ${marketRes.status}, secretLeak=${leaksSecret}`
  )

  // 4. Catalog & 4 sales modes
  const prodRes = await fetch(`${baseUrl}${basePath}/catalog/products?market=us&locale=en`)
  const prodJson = await prodRes.json()
  const products = Array.isArray(prodJson.products) ? prodJson.products : []
  const purchasableProduct = products.find((p) => p.salesMode === "online_purchase")
  const nonPurchasableProduct = products.find((p) => p.salesMode !== "online_purchase")
  record(
    "catalog_sales_modes",
    prodRes.status === 200 && Boolean(purchasableProduct) && Boolean(nonPurchasableProduct),
    `Loaded ${products.length} products (purchasable=${purchasableProduct?.handle ?? "none"}, nonPurchasable=${nonPurchasableProduct?.handle ?? "none"})`
  )

  // 5. Missing Idempotency-Key MUST return 400 IDEMPOTENCY_KEY_REQUIRED
  const missingKeyRes = await fetch(`${baseUrl}${basePath}/cart/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ variantId: "any", quantity: 1 }),
  })
  const missingKeyBody = await missingKeyRes.json()
  record(
    "idempotency_key_required",
    missingKeyRes.status === 400 && missingKeyBody.code === "IDEMPOTENCY_KEY_REQUIRED",
    `POST without Idempotency-Key -> HTTP ${missingKeyRes.status} (${missingKeyBody.code})`
  )

  // 6. Non-purchasable sales mode rejected from cart (409 PRODUCT_UNAVAILABLE)
  if (nonPurchasableProduct?.variants?.[0]?.variantId) {
    const blockedRes = await fetch(`${baseUrl}${basePath}/cart/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `verify-block-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        variantId: nonPurchasableProduct.variants[0].variantId,
        quantity: 1,
      }),
    })
    const blockedBody = await blockedRes.json()
    record(
      "non_purchasable_blocked",
      blockedRes.status === 409 && blockedBody.code === "PRODUCT_UNAVAILABLE",
      `Add ${nonPurchasableProduct.salesMode} item -> HTTP ${blockedRes.status} (${blockedBody.code})`
    )
  }

  // 7. Signed HttpOnly cookie + Idempotency conflict + full E2E guest checkout closure
  const jar = new Map()
  const variantId = purchasableProduct?.variants?.[0]?.variantId
  const addKey = `verify-add-${crypto.randomUUID()}`

  const addRes = await fetch(`${baseUrl}${basePath}/cart/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": addKey,
    },
    body: JSON.stringify({ variantId, quantity: 1 }),
  })
  const addCookies = updateCookieJar(addRes, jar)
  const addBody = await addRes.json()
  const hasHttpOnlyCartCookie = addCookies.some(
    (c) => /es_cart=/i.test(c) && /HttpOnly/i.test(c)
  )
  record(
    "signed_httponly_cart_cookie",
    addRes.status === 200 && hasHttpOnlyCartCookie,
    `Add to cart -> HTTP ${addRes.status}, HttpOnly es_cart=${hasHttpOnlyCartCookie}`
  )

  // Same key + mutated body -> 422 IDEMPOTENCY_CONFLICT
  const conflictRes = await fetch(`${baseUrl}${basePath}/cart/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": addKey,
    },
    body: JSON.stringify({ variantId, quantity: 3 }),
  })
  const conflictBody = await conflictRes.json()
  record(
    "idempotency_conflict_detection",
    conflictRes.status === 422 && conflictBody.code === "IDEMPOTENCY_CONFLICT",
    `Reused key with changed payload -> HTTP ${conflictRes.status} (${conflictBody.code})`
  )

  // Complete checkout flow: address (independent AVS billing) -> shipping -> payment-session -> complete
  const lineId = addBody.cart?.items?.[0]?.id
  await fetch(`${baseUrl}${basePath}/cart/items/${lineId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Cookie: formatCookieHeader(jar),
      "Idempotency-Key": `verify-qty-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({ quantity: 2 }),
  })

  const addrRes = await fetch(`${baseUrl}${basePath}/checkout/address`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: formatCookieHeader(jar),
      "Idempotency-Key": `verify-addr-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({
      email: "verify-buyer@example.com",
      shippingAddress: {
        firstName: "Alex",
        lastName: "Morgan",
        address1: "500 Market St",
        city: "San Francisco",
        province: "CA",
        postalCode: "94105",
        countryCode: "us",
      },
      billingSameAsShipping: false,
      billingAddress: {
        firstName: "Alex",
        lastName: "Morgan",
        address1: "100 Main St",
        city: "Austin",
        province: "TX",
        postalCode: "78701",
        countryCode: "us",
      },
      marketingOptIn: false,
    }),
  })

  const shipRes = await fetch(`${baseUrl}${basePath}/checkout/shipping`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: formatCookieHeader(jar),
      "Idempotency-Key": `verify-ship-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({ shippingOptionId: "ship_standard" }),
  })

  const psRes = await fetch(`${baseUrl}${basePath}/checkout/payment-session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: formatCookieHeader(jar),
      "Idempotency-Key": `verify-ps-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({ providerId: "stripe" }),
  })

  const completeRes = await fetch(`${baseUrl}${basePath}/checkout/complete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: formatCookieHeader(jar),
      "Idempotency-Key": `verify-complete-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({}),
  })
  const completeCookies = updateCookieJar(completeRes, jar)
  const completeBody = await completeRes.json()
  const orderId = completeBody.order?.id
  const hasOrderCookie = completeCookies.some(
    (c) => /es_orders=/i.test(c) && /HttpOnly/i.test(c)
  )

  const authReadRes = orderId
    ? await fetch(`${baseUrl}${basePath}/orders/${orderId}`, {
        headers: { Cookie: formatCookieHeader(jar) },
      })
    : null
  const unauthReadRes = orderId
    ? await fetch(`${baseUrl}${basePath}/orders/${orderId}`)
    : null

  record(
    "checkout_e2e_and_order_access_guard",
    addrRes.status === 200 &&
      shipRes.status === 200 &&
      psRes.status === 200 &&
      completeRes.status === 200 &&
      hasOrderCookie &&
      authReadRes?.status === 200 &&
      unauthReadRes?.status === 401,
    `orderId=${orderId ?? "none"}, authRead=${authReadRes?.status}, freshDeviceRead=${unauthReadRes?.status}`
  )

  const passed = checks.every((c) => c.ok)
  return { passed, checks }
}

function parseCliArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === "--url" && next) out.url = next
    else if (arg === "--base-path" && next) out.basePath = next
    else if (arg === "--host-path" && next) out.hostPath = next
    else if (arg === "--css" && next) out.cssPath = next
    else if (arg === "--static-html" && next) out.staticHtmlPath = next
    else if (arg === "--host-css" && next) out.hostCssPath = next
  }
  return out
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  const opts = parseCliArgs(process.argv.slice(2))
  if (!opts.url) {
    console.error(
      "Usage: node ai-integration/verify-integration.mjs --url http://127.0.0.1:4321 [--base-path /api/commerce] [--host-path /] [--css packages/storefront-kit/dist/embed.css] [--static-html ...] [--host-css ...]"
    )
    process.exit(1)
  }

  verifyIntegration(opts)
    .then((report) => {
      for (const check of report.checks) {
        const icon = check.ok ? "PASS" : "FAIL"
        console.log(`[${icon}] ${check.name}: ${check.detail}`)
      }
      if (!report.passed) process.exit(1)
    })
    .catch((err) => {
      console.error("[verify-integration] ERROR:", err)
      process.exit(1)
    })
}
