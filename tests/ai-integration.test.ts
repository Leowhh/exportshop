import { readFile } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { PLATFORM_ERROR_CODES } from "@exportshop/commerce-core"
import {
  auditCssZeroPollution,
  verifyHostStyleZeroDrift,
  verifyIntegration,
} from "../ai-integration/verify-integration.mjs"
import { createStaticBrandSiteServer } from "../ai-integration/examples/static-brand-site/server.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")

const REQUIRED_ES_TOKENS = [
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

describe("Phase 3 AI Integration Kit (T-302 & T-303)", () => {
  const { server } = createStaticBrandSiteServer()
  let baseUrl = ""

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it("keeps AI-INTEGRATION-PLAYBOOK, portable SKILL.md, and reference contracts aligned with all 12 tokens and 14 error codes (T-302)", async () => {
    const [playbook, skill, apiContracts, themeTokens] = await Promise.all([
      readFile(path.join(repoRoot, "ai-integration", "AI-INTEGRATION-PLAYBOOK.md"), "utf8"),
      readFile(
        path.join(repoRoot, "ai-integration", "skills", "exportshop-integrate", "SKILL.md"),
        "utf8"
      ),
      readFile(
        path.join(
          repoRoot,
          "ai-integration",
          "skills",
          "exportshop-integrate",
          "references",
          "api-contracts.md"
        ),
        "utf8"
      ),
      readFile(
        path.join(
          repoRoot,
          "ai-integration",
          "skills",
          "exportshop-integrate",
          "references",
          "theme-tokens.md"
        ),
        "utf8"
      ),
    ])

    // Frontmatter & 5-step structure
    expect(skill).toMatch(/^---\r?\nname:\s*exportshop-integrate\r?\n/)
    for (let step = 1; step <= 5; step += 1) {
      expect(playbook).toContain(`Step ${step}`)
      expect(skill).toContain(`Step ${step}`)
    }

    // All 12 official --es-* tokens documented
    for (const token of REQUIRED_ES_TOKENS) {
      expect(playbook).toContain(token)
      expect(themeTokens).toContain(token)
    }

    // All 14 standard platform error codes documented
    for (const code of PLATFORM_ERROR_CODES) {
      expect(apiContracts).toContain(code)
    }
  })

  it("rejects global CSS pollution and detects host computed-style drift (negative tests)", async () => {
    const pollutedCss = `
      body { margin: 0; }
      @layer exportshop { .es-btn { color: red; } }
    `
    const audit = auditCssZeroPollution(pollutedCss)
    expect(audit.ok).toBe(false)
    expect(audit.issues.length).toBeGreaterThan(0)

    const drift = await verifyHostStyleZeroDrift({
      html: `<!doctype html><html><head></head><body><h1>Brand</h1><a class="brand-cta">Go</a></body></html>`,
      hostCss: `h1 { font-size: 40px; color: rgb(30, 27, 24); }`,
      kitCss: `h1 { font-size: 12px !important; }`,
      selectors: ["h1"],
    })
    expect(drift.ok).toBe(false)
    expect(drift.diffs[0]).toContain("fontSize")
  })

  it("passes full black-box verification against the heterogeneous static brand site example (T-303)", async () => {
    const report = await verifyIntegration({
      url: baseUrl,
      basePath: "/api/commerce",
      hostPath: "/",
      cssPath: path.join(repoRoot, "packages", "storefront-kit", "dist", "embed.css"),
      staticHtmlPath: path.join(
        repoRoot,
        "ai-integration",
        "examples",
        "static-brand-site",
        "index.html"
      ),
      hostCssPath: path.join(
        repoRoot,
        "ai-integration",
        "examples",
        "static-brand-site",
        "styles.css"
      ),
    })

    for (const check of report.checks) {
      expect(check.ok, `${check.name}: ${check.detail}`).toBe(true)
    }
    expect(report.passed).toBe(true)
    expect(report.checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        "css_zero_pollution",
        "host_style_zero_drift",
        "host_page_intact",
        "bff_market_and_no_secret_leak",
        "catalog_sales_modes",
        "idempotency_key_required",
        "non_purchasable_blocked",
        "signed_httponly_cart_cookie",
        "idempotency_conflict_detection",
        "checkout_e2e_and_order_access_guard",
      ])
    )

    // Verify embed assets are served cleanly from the same origin
    const embedJsRes = await fetch(`${baseUrl}/vendor/exportshop/embed.iife.js`)
    expect(embedJsRes.status).toBe(200)
    const embedCssRes = await fetch(`${baseUrl}/vendor/exportshop/embed.css`)
    expect(embedCssRes.status).toBe(200)
  })
})
