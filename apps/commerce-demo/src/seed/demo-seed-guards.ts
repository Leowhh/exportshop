export const DEMO_SEED_ALLOW_ENV = "ALLOW_DEMO_SEED"
export const DEMO_SEED_CONFIRM_ENV = "ALLOW_DEMO_SEED_CONFIRM"
export const DEMO_SEED_CONFIRM_VALUE =
  "I_UNDERSTAND_DEMO_DATA_WILL_BE_UPSERTED"
export const DEMO_SEED_BUSINESS_DATA_OVERRIDE_ENV =
  "ALLOW_DEMO_SEED_WITH_EXISTING_BUSINESS_DATA"

const DEFAULT_LOCAL_ENVIRONMENT = "development"
const ENVIRONMENTS_WITH_DEFAULT_ACCESS = new Set(["development", "test"])

type DemoSeedEnvironment = Record<string, string | undefined>

type GuardContext = {
  environment: string
  requiresExplicitProductionConfirmation: boolean
}

export type DemoSeedEnvironmentGuardResult =
  | ({ allowed: true } & GuardContext)
  | ({ allowed: false; reason: string } & GuardContext)

export type DemoSeedBusinessCounts = {
  orders: number
  customers: number
}

export type DemoSeedBusinessGuardResult =
  | { allowed: true; orders: number; customers: number; overridden: boolean }
  | {
      allowed: false
      reason: string
      orders: number
      customers: number
    }

function guardContext(nodeEnv: string | undefined): GuardContext {
  const environment = nodeEnv?.trim() || DEFAULT_LOCAL_ENVIRONMENT
  return {
    environment,
    // Unknown/staging environments must fail closed with the same two explicit
    // confirmations as production rather than silently receiving local access.
    requiresExplicitProductionConfirmation:
      !ENVIRONMENTS_WITH_DEFAULT_ACCESS.has(environment),
  }
}

/**
 * Pure environment guard for the destructive demo upsert path.
 *
 * Unset/development/test NODE_ENV keeps the existing repeatable local command.
 * Production and every other non-local environment require both opt-ins.
 */
export function validateDemoSeedGuards(
  env: DemoSeedEnvironment
): DemoSeedEnvironmentGuardResult {
  const context = guardContext(env.NODE_ENV)
  const allow = env[DEMO_SEED_ALLOW_ENV]
  const confirmation = env[DEMO_SEED_CONFIRM_ENV]

  if (allow !== undefined && allow !== "true") {
    return {
      ...context,
      allowed: false,
      reason: `${DEMO_SEED_ALLOW_ENV} must be exactly "true" when set; unset it for the default development/test behavior.`,
    }
  }

  if (context.requiresExplicitProductionConfirmation) {
    if (allow !== "true") {
      return {
        ...context,
        allowed: false,
        reason: `Refusing demo seed in NODE_ENV=${context.environment}. Set ${DEMO_SEED_ALLOW_ENV}=true and ${DEMO_SEED_CONFIRM_ENV}=${DEMO_SEED_CONFIRM_VALUE} to acknowledge that global store, channel, location and shipping configuration may be upserted.`,
      }
    }

    if (confirmation !== DEMO_SEED_CONFIRM_VALUE) {
      return {
        ...context,
        allowed: false,
        reason: `${DEMO_SEED_ALLOW_ENV}=true is not sufficient in NODE_ENV=${context.environment}. Also set ${DEMO_SEED_CONFIRM_ENV}=${DEMO_SEED_CONFIRM_VALUE} exactly.`,
      }
    }
  }

  return { ...context, allowed: true }
}

/**
 * Existing orders or customers are a strong signal that this is not a fresh,
 * dedicated demo database. Production opt-ins do not bypass this extra check.
 */
export function validateDemoSeedBusinessGuards(
  counts: DemoSeedBusinessCounts,
  env: DemoSeedEnvironment
): DemoSeedBusinessGuardResult {
  const { orders, customers } = counts
  const validCount = (value: number): boolean =>
    Number.isSafeInteger(value) && value >= 0

  if (!validCount(orders) || !validCount(customers)) {
    return {
      allowed: false,
      orders,
      customers,
      reason: "Could not validate existing order/customer counts; refusing seed.",
    }
  }

  if (orders === 0 && customers === 0) {
    return {
      allowed: true,
      orders,
      customers,
      overridden: false,
    }
  }

  if (env[DEMO_SEED_BUSINESS_DATA_OVERRIDE_ENV] === "true") {
    return {
      allowed: true,
      orders,
      customers,
      overridden: true,
    }
  }

  return {
    allowed: false,
    orders,
    customers,
    reason: `Refusing demo seed because the target database already contains ${orders} order(s) and ${customers} customer(s). Use a fresh dedicated demo database. If you explicitly accept modifying this database, set ${DEMO_SEED_BUSINESS_DATA_OVERRIDE_ENV}=true in addition to the environment confirmations.`,
  }
}

/**
 * Returns a non-secret target description. Credentials, query parameters and
 * the raw connection string are deliberately omitted.
 */
export function describeDemoSeedDatabaseTarget(
  databaseUrl: string | undefined,
  databaseName?: string
): string {
  if (!databaseUrl) {
    const configuredName = databaseName?.trim()
    if (configuredName) {
      return `database=${configuredName} (host/port unavailable; DATABASE_URL is absent)`
    }
    throw new Error(
      "Refusing demo seed because no DATABASE_URL or projectConfig.databaseName is available to identify the target database."
    )
  }

  let parsed: URL
  try {
    parsed = new URL(databaseUrl)
  } catch {
    throw new Error(
      "Refusing demo seed because DATABASE_URL is not a valid absolute PostgreSQL URL; its value will not be printed."
    )
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `Refusing demo seed because DATABASE_URL uses unsupported protocol ${parsed.protocol}; expected postgres:// or postgresql://.`
    )
  }

  const urlDatabaseName = parsed.pathname.replace(/^\/+/, "")
  const targetDatabase = urlDatabaseName || databaseName?.trim()
  if (!targetDatabase) {
    throw new Error(
      "Refusing demo seed because DATABASE_URL does not include a database name."
    )
  }

  const host = parsed.hostname || "(default/local socket)"
  const port = parsed.port || "5432"
  return `host=${host} port=${port} database=${targetDatabase}`
}
