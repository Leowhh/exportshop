import {
  AdapterRegistry,
  assertValidTenantConfig,
  buildMedusaConfigPlan,
  createDefaultAdapterRegistry,
  type GeneratedMedusaConfigPlan,
  type TenantConfig,
  type TenantValidationIssue,
} from "@exportshop/tenant-config"

export interface ProvisionRegionSpec {
  externalKey: string
  name: string
  currencyCode: string
  countries: string[]
  taxInclusive: boolean
  paymentProviders: string[]
}

export interface ProvisionTaxRegionSpec {
  countryCode: string
  providerId: string
  defaultTaxInclusive: boolean
}

export interface ProvisionStockLocationSpec {
  externalKey: string
  name: string
  countryCode: string
  metadata: {
    location_id: string
    mode: string
    provider: string
    serves: string[]
    priority: number
  }
}

export interface ProvisionPlan {
  tenantId: string
  salesChannelKey: string
  publishableKeyTitle: string
  defaultCurrency: string
  supportedCurrencies: string[]
  locales: string[]
  regions: ProvisionRegionSpec[]
  taxRegions: ProvisionTaxRegionSpec[]
  stockLocations: ProvisionStockLocationSpec[]
  medusaConfigPlan: GeneratedMedusaConfigPlan
  warnings: TenantValidationIssue[]
}

export interface ScriptLockAcquireResult {
  acquired: boolean
  release: () => Promise<void>
}

export interface ScriptLockProvider {
  acquire(lockKey: string, ownerId: string, ttlMs?: number): Promise<ScriptLockAcquireResult>
}

export interface ProvisionTargetDriver {
  upsertStoreSettings(input: {
    tenantId: string
    name: string
    defaultCurrency: string
    supportedCurrencies: string[]
    locales: string[]
    salesChannelKey: string
  }): Promise<void>
  upsertRegion(spec: ProvisionRegionSpec): Promise<{ id: string; created: boolean }>
  upsertTaxRegion(spec: ProvisionTaxRegionSpec): Promise<{ id: string; created: boolean }>
  upsertStockLocation(spec: ProvisionStockLocationSpec): Promise<{ id: string; created: boolean }>
  ensurePublishableApiKey(input: {
    title: string
    salesChannelKey: string
  }): Promise<{ token: string; created: boolean }>
}

export interface ProvisionExecutionReport {
  tenantId: string
  warnings: TenantValidationIssue[]
  createdRegions: number
  reusedRegions: number
  createdTaxRegions: number
  reusedTaxRegions: number
  createdStockLocations: number
  reusedStockLocations: number
  publishableKeyCreated: boolean
  publishableKeyToken: string
}

export function createProvisionPlan(
  config: TenantConfig,
  registry: AdapterRegistry = createDefaultAdapterRegistry()
): ProvisionPlan {
  const validation = assertValidTenantConfig(config, registry)
  const medusaConfigPlan = buildMedusaConfigPlan(config, {}, registry)

  const currenciesSet = new Set<string>()
  for (const m of config.markets) {
    currenciesSet.add(m.currency.trim().toLowerCase())
  }
  const supportedCurrencies = [...currenciesSet]
  const defaultCurrency = supportedCurrencies[0]!

  const paymentProviderIds = config.payments.map((p) => {
    const id = p.trim().toLowerCase()
    return id === "stripe" ? "pp_stripe_stripe" : `pp_${id}_${id}`
  })

  const regions: ProvisionRegionSpec[] = config.markets.map((m) => ({
    externalKey: `market:${config.id}:${m.id.trim().toLowerCase()}`,
    name: m.name ?? m.id.toUpperCase(),
    currencyCode: m.currency.trim().toLowerCase(),
    countries: m.countries.map((c) => c.trim().toLowerCase()),
    taxInclusive: m.tax.inclusive,
    paymentProviders: paymentProviderIds,
  }))

  const taxRegions: ProvisionTaxRegionSpec[] = []
  for (const m of config.markets) {
    const providerId =
      m.tax.provider.trim().toLowerCase() === "system"
        ? "tp_system"
        : `tp_${m.tax.provider.trim().toLowerCase()}`
    for (const c of m.countries) {
      taxRegions.push({
        countryCode: c.trim().toLowerCase(),
        providerId,
        defaultTaxInclusive: m.tax.inclusive,
      })
    }
  }

  const stockLocations: ProvisionStockLocationSpec[] = config.fulfillment.locations.map(
    (loc, idx) => ({
      externalKey: `location:${config.id}:${loc.id.trim().toLowerCase()}`,
      name: loc.name ?? loc.id,
      countryCode: (loc.countryCode ?? config.entity.country).trim().toUpperCase(),
      metadata: {
        location_id: loc.id.trim().toLowerCase(),
        mode: loc.mode,
        provider: loc.provider.trim().toLowerCase(),
        serves: loc.serves.map((s) => s.trim().toLowerCase()),
        priority: loc.priority ?? idx,
      },
    })
  )

  return {
    tenantId: config.id,
    salesChannelKey: `sc:${config.id}:default`,
    publishableKeyTitle: `${config.name ?? config.id} Storefront Key`,
    defaultCurrency,
    supportedCurrencies,
    locales: config.locales.map((l) => l.trim().toLowerCase()),
    regions,
    taxRegions,
    stockLocations,
    medusaConfigPlan,
    warnings: validation.warnings,
  }
}

export class InMemoryScriptLockProvider implements ScriptLockProvider {
  private readonly held = new Map<string, { ownerId: string; expiresAt: number }>()

  async acquire(
    lockKey: string,
    ownerId: string,
    ttlMs = 60_000
  ): Promise<ScriptLockAcquireResult> {
    const now = Date.now()
    const current = this.held.get(lockKey)
    if (current && current.expiresAt > now && current.ownerId !== ownerId) {
      return {
        acquired: false,
        release: async () => {},
      }
    }
    this.held.set(lockKey, { ownerId, expiresAt: now + ttlMs })
    return {
      acquired: true,
      release: async () => {
        const entry = this.held.get(lockKey)
        if (entry && entry.ownerId === ownerId) {
          this.held.delete(lockKey)
        }
      },
    }
  }
}

/**
 * Idempotent in-memory driver for dry-runs, unit tests, and contract simulation (Scenario N-09).
 */
export class InMemoryProvisionTargetDriver implements ProvisionTargetDriver {
  public storeSettings: Record<string, unknown> | null = null
  public readonly regions = new Map<string, ProvisionRegionSpec & { id: string }>()
  public readonly taxRegions = new Map<string, ProvisionTaxRegionSpec & { id: string }>()
  public readonly stockLocations = new Map<string, ProvisionStockLocationSpec & { id: string }>()
  public readonly apiKeys = new Map<string, string>()

  async upsertStoreSettings(input: {
    tenantId: string
    name: string
    defaultCurrency: string
    supportedCurrencies: string[]
    locales: string[]
    salesChannelKey: string
  }): Promise<void> {
    this.storeSettings = { ...input }
  }

  async upsertRegion(spec: ProvisionRegionSpec): Promise<{ id: string; created: boolean }> {
    const existing = this.regions.get(spec.externalKey)
    if (existing) {
      this.regions.set(spec.externalKey, { ...spec, id: existing.id })
      return { id: existing.id, created: false }
    }
    const id = `reg_${this.regions.size + 1}`
    this.regions.set(spec.externalKey, { ...spec, id })
    return { id, created: true }
  }

  async upsertTaxRegion(spec: ProvisionTaxRegionSpec): Promise<{ id: string; created: boolean }> {
    const existing = this.taxRegions.get(spec.countryCode)
    if (existing) {
      this.taxRegions.set(spec.countryCode, { ...spec, id: existing.id })
      return { id: existing.id, created: false }
    }
    const id = `txreg_${this.taxRegions.size + 1}`
    this.taxRegions.set(spec.countryCode, { ...spec, id })
    return { id, created: true }
  }

  async upsertStockLocation(
    spec: ProvisionStockLocationSpec
  ): Promise<{ id: string; created: boolean }> {
    const existing = this.stockLocations.get(spec.externalKey)
    if (existing) {
      this.stockLocations.set(spec.externalKey, { ...spec, id: existing.id })
      return { id: existing.id, created: false }
    }
    const id = `sloc_${this.stockLocations.size + 1}`
    this.stockLocations.set(spec.externalKey, { ...spec, id })
    return { id, created: true }
  }

  async ensurePublishableApiKey(input: {
    title: string
    salesChannelKey: string
  }): Promise<{ token: string; created: boolean }> {
    const key = `${input.salesChannelKey}:${input.title}`
    const existing = this.apiKeys.get(key)
    if (existing) {
      return { token: existing, created: false }
    }
    const token = `pk_${Buffer.from(key).toString("hex").slice(0, 24)}`
    this.apiKeys.set(key, token)
    return { token, created: true }
  }
}

export async function runProvision(
  config: TenantConfig,
  options: {
    driver?: ProvisionTargetDriver
    lockProvider?: ScriptLockProvider
    registry?: AdapterRegistry
    ownerId?: string
  } = {}
): Promise<ProvisionExecutionReport> {
  const plan = createProvisionPlan(config, options.registry)
  const driver = options.driver ?? new InMemoryProvisionTargetDriver()
  const lockProvider = options.lockProvider ?? new InMemoryScriptLockProvider()
  const ownerId = options.ownerId ?? `provision:${Date.now()}`
  const lockKey = `script:provision:${plan.tenantId}`

  const lock = await lockProvider.acquire(lockKey, ownerId, 120_000)
  if (!lock.acquired) {
    throw new Error(
      `[PROVISION_LOCKED] Another provisioning job is currently holding "${lockKey}".`
    )
  }

  try {
    await driver.upsertStoreSettings({
      tenantId: plan.tenantId,
      name: config.name ?? config.id,
      defaultCurrency: plan.defaultCurrency,
      supportedCurrencies: plan.supportedCurrencies,
      locales: plan.locales,
      salesChannelKey: plan.salesChannelKey,
    })

    let createdRegions = 0
    let reusedRegions = 0
    for (const reg of plan.regions) {
      const res = await driver.upsertRegion(reg)
      if (res.created) createdRegions += 1
      else reusedRegions += 1
    }

    let createdTaxRegions = 0
    let reusedTaxRegions = 0
    for (const tr of plan.taxRegions) {
      const res = await driver.upsertTaxRegion(tr)
      if (res.created) createdTaxRegions += 1
      else reusedTaxRegions += 1
    }

    let createdStockLocations = 0
    let reusedStockLocations = 0
    for (const loc of plan.stockLocations) {
      const res = await driver.upsertStockLocation(loc)
      if (res.created) createdStockLocations += 1
      else reusedStockLocations += 1
    }

    const pk = await driver.ensurePublishableApiKey({
      title: plan.publishableKeyTitle,
      salesChannelKey: plan.salesChannelKey,
    })

    return {
      tenantId: plan.tenantId,
      warnings: plan.warnings,
      createdRegions,
      reusedRegions,
      createdTaxRegions,
      reusedTaxRegions,
      createdStockLocations,
      reusedStockLocations,
      publishableKeyCreated: pk.created,
      publishableKeyToken: pk.token,
    }
  } finally {
    await lock.release()
  }
}
