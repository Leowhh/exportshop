export type SalesMode =
  | "online_purchase"
  | "inquiry"
  | "waitlist"
  | "showcase_only"

export type InquiryChannel = "email" | "whatsapp" | "wechat"

export type AuthMethod = "email_otp" | "emailpass" | "google" | "apple"

export type FulfillmentMode =
  | "domestic_direct"
  | "overseas_warehouse"
  | "dropship"
  | "express_insured"
  | "manual"

export type RoutingStrategy =
  | "nearest_in_stock"
  | "lowest_cost"
  | "priority_order"

export type AdapterCategory =
  | "payment"
  | "tax"
  | "fulfillment"
  | "tracking"
  | "notification"
  | "support"
  | "auth"

export interface AdapterCapabilities {
  id: string
  category: AdapterCategory
  displayName: string
  /** True for payment adapters performing capture/refund financial mutations */
  isFinancial: boolean
  /** Whether the third-party API supports request-level idempotency keys */
  idempotencyKey: boolean
  /** Whether the third-party API supports querying status by reference or idempotency key */
  lookup: boolean
  /** Allowed merchant entity ISO-2 country codes (uppercase), or "*" for all */
  supportedEntityCountries?: "*" | readonly string[]
  /** Explicitly disallowed merchant entity ISO-2 country codes (uppercase) with compliance reasons */
  disallowedEntityReasons?: Readonly<Record<string, string>>
  /** Allowed buyer market ISO-2 country codes (lowercase), or "*" for all */
  supportedMarketCountries?: "*" | readonly string[]
  supportsPartialRefund?: boolean
  supportsMultiPackage?: boolean
  supportsAsyncDelayedPayment?: boolean
  medusaProviderResolve?: string
  defaultOptions?: Readonly<Record<string, unknown>>
}

export interface TenantTaxConfig {
  inclusive: boolean
  provider: string
}

export interface TenantMarketConfig {
  id: string
  name?: string
  currency: string
  countries: string[]
  tax: TenantTaxConfig
}

export interface TenantLocationConfig {
  id: string
  name?: string
  countryCode?: string
  mode: FulfillmentMode
  provider: string
  serves: string[]
  priority?: number
}

export interface TenantHighValueRoutingConfig {
  threshold: number
  currency: string
  provider: string
}

export interface TenantFulfillmentConfig {
  locations: TenantLocationConfig[]
  routing: RoutingStrategy
  highValue?: TenantHighValueRoutingConfig
}

export interface TenantAuthConfig {
  methods: AuthMethod[]
  /** Allow host standalone site to bridge verified user session via resolveHostUser */
  allowHostSsoBridge?: boolean
  /** Require verified email (OTP/OAuth/verify-link) before claiming historical guest orders (default true) */
  requireVerifiedEmailForOrderClaim?: boolean
}

export interface TenantNotificationConfig {
  provider: string
  templates?: string
  fromEmail?: string
}

export interface TenantSupportConfig {
  provider: string
}

export interface TenantComplianceConfig {
  cookieConsent: boolean
  dataExport: boolean
  /** Override ISO-2 countries where marketing opt-in must default to unchecked (defaults to EU + GB + CA) */
  explicitMarketingOptInCountries?: string[]
}

export interface TenantConfig {
  id: string
  name?: string
  entity: {
    country: string
  }
  locales: string[]
  markets: TenantMarketConfig[]
  payments: string[]
  fulfillment: TenantFulfillmentConfig
  tracking?: string
  salesModes: SalesMode[]
  inquiryChannels?: InquiryChannel[]
  auth: TenantAuthConfig
  notification: TenantNotificationConfig
  support?: TenantSupportConfig
  compliance?: TenantComplianceConfig
}

export type ValidationSeverity = "error" | "warning"

export interface TenantValidationIssue {
  code: string
  severity: ValidationSeverity
  path: string
  message: string
}

export interface TenantValidationResult {
  valid: boolean
  errors: TenantValidationIssue[]
  warnings: TenantValidationIssue[]
}
