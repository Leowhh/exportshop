import type { DemoUpstreamMode } from "./payments"

export function parseUpstreamMode(value: string | undefined): DemoUpstreamMode {
  const normalized = value?.trim().toLowerCase() || "demo"
  if (normalized === "demo" || normalized === "medusa") return normalized
  throw new Error(`COMMERCE_UPSTREAM must be "demo" or "medusa"; received "${normalized}".`)
}

export function getConfiguredUpstreamMode(): DemoUpstreamMode {
  return parseUpstreamMode(process.env.COMMERCE_UPSTREAM)
}
