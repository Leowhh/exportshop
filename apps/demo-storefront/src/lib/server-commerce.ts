import {
  createStorefrontSdk,
  MedusaHttpUpstreamEngine,
  type StorefrontUpstreamEngine,
  type StorefrontSdkInstance,
} from "@exportshop/storefront-sdk"
import { demoTenant } from "./demo-tenant"
import { parseUpstreamMode } from "./upstream-mode"

const LOCAL_DEVELOPMENT_SECRET = "exportshop-local-development-only-change-me"

interface CommerceGlobal {
  sdk?: StorefrontSdkInstance
}

function requiredServerEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required when COMMERCE_UPSTREAM=medusa.`)
  return value
}

function resolveCookieSecret(): string {
  const configured = process.env.COMMERCE_COOKIE_SECRET?.trim()
  if (configured) {
    if (configured.length < 16) {
      throw new Error("COMMERCE_COOKIE_SECRET must be at least 16 characters.")
    }
    return configured
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("COMMERCE_COOKIE_SECRET is required in production (at least 16 characters).")
  }
  return LOCAL_DEVELOPMENT_SECRET
}

function parseRegionIds(): Record<string, string> | undefined {
  const raw = process.env.MEDUSA_REGION_IDS?.trim()
  if (!raw) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error("MEDUSA_REGION_IDS must be valid JSON, for example {\"us\":\"reg_...\"}.")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("MEDUSA_REGION_IDS must be a JSON object keyed by market, currency or country.")
  }
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0
    )
  )
}

function createUpstream(): StorefrontUpstreamEngine | undefined {
  const mode = parseUpstreamMode(process.env.COMMERCE_UPSTREAM)
  if (mode === "demo") return undefined

  const regionIds = parseRegionIds()
  const adminApiKey = process.env.MEDUSA_ADMIN_API_KEY?.trim()
  const regionId = process.env.MEDUSA_REGION_ID?.trim()
  const timeoutRaw = Number(process.env.MEDUSA_TIMEOUT_MS ?? 10_000)

  return new MedusaHttpUpstreamEngine({
    tenant: demoTenant,
    baseUrl: requiredServerEnv("MEDUSA_BASE_URL").replace(/\/+$/, ""),
    publishableKey: requiredServerEnv("MEDUSA_PUBLISHABLE_KEY"),
    ...(adminApiKey ? { adminApiKey } : {}),
    ...(regionId ? { regionId } : {}),
    ...(regionIds ? { regionIds } : {}),
    regionLookup: process.env.MEDUSA_REGION_LOOKUP === "admin" ? "admin" : "store",
    categorySource:
      process.env.MEDUSA_CATEGORY_SOURCE === "collections" ? "collections" : "product_categories",
    amountUnit: process.env.MEDUSA_AMOUNT_UNIT === "minor" ? "minor" : "major",
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 10_000,
  })
}

function createSdk(): StorefrontSdkInstance {
  const secureCookies = process.env.COMMERCE_SECURE_COOKIES?.trim()
  const upstream = createUpstream()
  return createStorefrontSdk({
    tenant: demoTenant,
    cookieSecret: resolveCookieSecret(),
    ...(secureCookies === "true" ? { secureCookies: true } : {}),
    ...(secureCookies === "false" ? { secureCookies: false } : {}),
    ...(upstream ? { upstream } : {}),
  })
}

/** Preserve in-memory carts/orders across Next development hot reloads. */
export function getCommerceSdk(): StorefrontSdkInstance {
  const globalStore = globalThis as typeof globalThis & { __exportshopDemoCommerce?: CommerceGlobal }
  if (!globalStore.__exportshopDemoCommerce) globalStore.__exportshopDemoCommerce = {}
  const state = globalStore.__exportshopDemoCommerce
  if (!state.sdk) state.sdk = createSdk()
  return state.sdk
}
