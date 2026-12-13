#!/usr/bin/env node
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { TenantConfig } from "@exportshop/tenant-config"
import { createProvisionPlan, runProvision } from "./index.js"

async function main() {
  const args = process.argv.slice(2)
  const configFlagIdx = args.indexOf("--config")
  const dryRun = args.includes("--dry-run")

  const relConfigPath =
    configFlagIdx >= 0 && args[configFlagIdx + 1]
      ? args[configFlagIdx + 1]!
      : "templates/tenant/tenant.config.ts"

  const absConfigPath = path.resolve(process.cwd(), relConfigPath)
  const imported = (await import(pathToFileURL(absConfigPath).href)) as {
    default?: TenantConfig
  }
  const config = imported.default
  if (!config) {
    throw new Error(`Config file at ${absConfigPath} does not have a default TenantConfig export.`)
  }

  const plan = createProvisionPlan(config)
  console.log(`[provision] Validated tenant "${plan.tenantId}" (${plan.regions.length} markets, ${plan.stockLocations.length} locations).`)
  if (plan.warnings.length > 0) {
    for (const warn of plan.warnings) {
      console.warn(`[provision][WARN][${warn.code}] ${warn.path}: ${warn.message}`)
    }
  }

  if (dryRun) {
    console.log(JSON.stringify(plan, null, 2))
    return
  }

  const report = await runProvision(config)
  console.log("[provision] Execution report:", JSON.stringify(report, null, 2))
}

main().catch((err) => {
  console.error("[provision] FAILED:", err instanceof Error ? err.message : err)
  process.exit(1)
})
