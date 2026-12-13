import { AdapterRegistry, createDefaultAdapterRegistry } from "./registry.js"
import type { TenantConfig } from "./types.js"
import { assertValidTenantConfig } from "./validate.js"

export interface GeneratedProviderDescriptor {
  id: string
  resolve: string
  options: Record<string, unknown>
}

export interface GeneratedMedusaConfigPlan {
  tenantId: string
  featureFlags: {
    translation: boolean
  }
  locales: {
    defaultLocale: string
    supportedLocales: string[]
  }
  infrastructure: {
    useRedis: boolean
    redisModules: string[]
  }
  providers: {
    payment: GeneratedProviderDescriptor[]
    fulfillment: GeneratedProviderDescriptor[]
    tax: GeneratedProviderDescriptor[]
    notification: GeneratedProviderDescriptor[]
    auth: GeneratedProviderDescriptor[]
  }
}

export interface MedusaPlanEnv {
  redisUrl?: string
  stripeApiKey?: string
  stripeWebhookSecret?: string
  paypalClientId?: string
  paypalClientSecret?: string
  airwallexClientId?: string
  airwallexApiKey?: string
  resendApiKey?: string
  sendgridApiKey?: string
}

/**
 * Generates a validated, deterministic Medusa v2 module & provider assembly plan
 * from `tenant.config.ts` so tenants never hand-write provider wiring.
 */
export function buildMedusaConfigPlan(
  config: TenantConfig,
  env: MedusaPlanEnv = {},
  registry: AdapterRegistry = createDefaultAdapterRegistry()
): GeneratedMedusaConfigPlan {
  assertValidTenantConfig(config, registry)

  const uniqueById = <T extends { id: string }>(items: T[]): T[] => {
    const map = new Map<string, T>()
    for (const it of items) {
      if (!map.has(it.id)) map.set(it.id, it)
    }
    return [...map.values()]
  }

  const payment = uniqueById(
    config.payments.map((id) => {
      const cap = registry.get("payment", id)!
      const options: Record<string, unknown> = { ...(cap.defaultOptions ?? {}) }
      if (cap.id === "stripe") {
        options.automaticPaymentMethods = true
        if (env.stripeApiKey) options.apiKey = env.stripeApiKey
        if (env.stripeWebhookSecret) options.webhookSecret = env.stripeWebhookSecret
      } else if (cap.id === "paypal") {
        if (env.paypalClientId) options.clientId = env.paypalClientId
        if (env.paypalClientSecret) options.clientSecret = env.paypalClientSecret
      } else if (cap.id === "airwallex") {
        if (env.airwallexClientId) options.clientId = env.airwallexClientId
        if (env.airwallexApiKey) options.apiKey = env.airwallexApiKey
      }
      return {
        id: cap.id,
        resolve: cap.medusaProviderResolve ?? cap.id,
        options,
      }
    })
  )

  const fulfillmentProviderIds = [
    ...config.fulfillment.locations.map((l) => l.provider),
    ...(config.fulfillment.highValue ? [config.fulfillment.highValue.provider] : []),
  ]
  const fulfillment = uniqueById(
    fulfillmentProviderIds.map((id) => {
      const cap = registry.get("fulfillment", id)!
      return {
        id: cap.id,
        resolve: cap.medusaProviderResolve ?? cap.id,
        options: { ...(cap.defaultOptions ?? {}) },
      }
    })
  )

  const tax = uniqueById(
    config.markets
      .map((m) => m.tax.provider)
      .filter((id) => id !== "system")
      .map((id) => {
        const cap = registry.get("tax", id)!
        return {
          id: cap.id,
          resolve: cap.medusaProviderResolve ?? cap.id,
          options: { ...(cap.defaultOptions ?? {}) },
        }
      })
  )

  const notifCap = registry.get("notification", config.notification.provider)!
  const notifOptions: Record<string, unknown> = {
    ...(notifCap.defaultOptions ?? {}),
    ...(config.notification.templates ? { templatesDir: config.notification.templates } : {}),
    ...(config.notification.fromEmail ? { from: config.notification.fromEmail } : {}),
  }
  if (notifCap.id === "resend" && env.resendApiKey) {
    notifOptions.apiKey = env.resendApiKey
  } else if (notifCap.id === "sendgrid" && env.sendgridApiKey) {
    notifOptions.apiKey = env.sendgridApiKey
  }

  const notification: GeneratedProviderDescriptor[] = [
    {
      id: notifCap.id,
      resolve: notifCap.medusaProviderResolve ?? notifCap.id,
      options: notifOptions,
    },
  ]

  const auth = uniqueById(
    config.auth.methods.map((id) => {
      const cap = registry.get("auth", id)!
      return {
        id: cap.id,
        resolve: cap.medusaProviderResolve ?? cap.id,
        options: { ...(cap.defaultOptions ?? {}) },
      }
    })
  )

  const useRedis = Boolean(env.redisUrl)
  const supportedLocales = config.locales.map((l) => l.trim().toLowerCase())

  return {
    tenantId: config.id,
    featureFlags: {
      translation: true,
    },
    locales: {
      defaultLocale: supportedLocales[0]!,
      supportedLocales,
    },
    infrastructure: {
      useRedis,
      redisModules: useRedis
        ? [
            "@medusajs/medusa/cache-redis",
            "@medusajs/medusa/event-bus-redis",
            "@medusajs/medusa/workflow-engine-redis",
            "@medusajs/medusa/locking-redis",
          ]
        : [],
    },
    providers: {
      payment,
      fulfillment,
      tax,
      notification,
      auth,
    },
  }
}
