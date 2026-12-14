import crypto from "node:crypto"
import { requiresExplicitMarketingOptIn } from "@exportshop/tenant-config"
import { PlatformError } from "./errors.js"
import { BusinessLockManager } from "./locks.js"
import {
  applyMonotonicTransition,
  type VersionedStatefulRecord,
} from "./state-machine.js"

/**
 * T-503: Cookie Consent Ledger & GDPR Single-Flight Data Export / Account
 * Anonymization Workflow (N-10), preserving immutable order snapshots (N-08).
 */

export interface CookieConsentPreferences {
  necessary: true
  analytics: boolean
  marketing: boolean
}

export interface CookieConsentRecord {
  id: string
  subjectId: string
  countryCode: string
  preferences: CookieConsentPreferences
  policyVersion: string
  recordedAt: string
}

export class CookieConsentLedger {
  private readonly recordsBySubject = new Map<string, CookieConsentRecord[]>()

  defaultPreferencesForCountry(countryCode: string): CookieConsentPreferences {
    const strictOptIn = requiresExplicitMarketingOptIn(countryCode)
    return {
      necessary: true,
      analytics: !strictOptIn,
      marketing: false, // always unchecked by default for GDPR safety
    }
  }

  recordConsent(input: {
    subjectId: string
    countryCode: string
    analytics: boolean
    marketing: boolean
    policyVersion?: string
    now?: Date
  }): CookieConsentRecord {
    const rec: CookieConsentRecord = {
      id: `consent_${crypto.randomBytes(6).toString("hex")}`,
      subjectId: input.subjectId,
      countryCode: input.countryCode.toUpperCase(),
      preferences: {
        necessary: true,
        analytics: Boolean(input.analytics),
        marketing: Boolean(input.marketing),
      },
      policyVersion: input.policyVersion ?? "1.0",
      recordedAt: (input.now ?? new Date()).toISOString(),
    }
    const list = this.recordsBySubject.get(input.subjectId) ?? []
    list.push(rec)
    this.recordsBySubject.set(input.subjectId, list)
    return { ...rec, preferences: { ...rec.preferences } }
  }

  getLatest(subjectId: string): CookieConsentRecord | null {
    const list = this.recordsBySubject.get(subjectId)
    if (!list || list.length === 0) return null
    const latest = list[list.length - 1]!
    return { ...latest, preferences: { ...latest.preferences } }
  }

  listHistory(subjectId: string): CookieConsentRecord[] {
    return (this.recordsBySubject.get(subjectId) ?? []).map((r) => ({
      ...r,
      preferences: { ...r.preferences },
    }))
  }
}

export type ComplianceRequestType = "data_export" | "account_deletion"
export type ComplianceRequestStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed"

export interface ComplianceRequestRecord extends VersionedStatefulRecord {
  status: ComplianceRequestStatus
  customerId: string
  requestType: ComplianceRequestType
  createdAt: string
  completedAt?: string
  exportBundle?: GdprDataExportBundle
  anonymizedEmail?: string
  lastError?: string
}

export interface GdprCustomerDataSource {
  loadCustomerProfile(customerId: string): Promise<{
    customerId: string
    email: string
    name?: string
    addresses: unknown[]
    orders: Array<{ orderId: string; total: number; currency: string; createdAt: string }>
    inquiries: unknown[]
    waitlist: unknown[]
  } | null>
  anonymizeCustomer(customerId: string, anonymizedEmail: string): Promise<void>
}

export interface GdprDataExportBundle {
  exportedAt: string
  customerId: string
  profile: {
    email: string
    name?: string
    addresses: unknown[]
  }
  orders: Array<{ orderId: string; total: number; currency: string; createdAt: string }>
  consentHistory: CookieConsentRecord[]
  inquiries: unknown[]
  waitlist: unknown[]
}

/**
 * N-10: Single-flight GDPR Data Export & Account Anonymization service.
 * Ensures at most one active `pending | processing` request per (customerId, requestType).
 */
export class GdprComplianceService {
  readonly requests = new Map<string, ComplianceRequestRecord>()

  constructor(
    private readonly locks: BusinessLockManager,
    private readonly consentLedger: CookieConsentLedger,
    private readonly dataSource: GdprCustomerDataSource
  ) {}

  private findActiveRequest(
    customerId: string,
    requestType: ComplianceRequestType
  ): ComplianceRequestRecord | undefined {
    return [...this.requests.values()].find(
      (r) =>
        r.customerId === customerId &&
        r.requestType === requestType &&
        (r.status === "pending" || r.status === "processing")
    )
  }

  async runDataExport(
    customerId: string,
    now = new Date()
  ): Promise<{ request: ComplianceRequestRecord; reusedInFlight: boolean }> {
    const lockKey = `job:gdpr:${customerId}:data_export`
    return this.locks.withLocks(
      [lockKey],
      async () => {
        const active = this.findActiveRequest(customerId, "data_export")
        if (active) {
          return { request: { ...active }, reusedInFlight: true }
        }

        const reqId = `gdpr_exp_${this.requests.size + 1}`
        const pending: ComplianceRequestRecord = {
          id: reqId,
          customerId,
          requestType: "data_export",
          status: "pending",
          version: 1,
          createdAt: now.toISOString(),
        }
        this.requests.set(reqId, pending)

        applyMonotonicTransition(this.requests, "compliance_request", reqId, {
          from: ["pending"],
          to: "processing",
        })

        try {
          const data = await this.dataSource.loadCustomerProfile(customerId)
          if (!data) {
            throw new PlatformError(
              "AUTH_REQUIRED",
              `Customer ${customerId} not found for GDPR export.`,
              404
            )
          }

          const bundle: GdprDataExportBundle = {
            exportedAt: now.toISOString(),
            customerId,
            profile: {
              email: data.email,
              ...(data.name ? { name: data.name } : {}),
              addresses: data.addresses,
            },
            orders: data.orders,
            consentHistory: this.consentLedger.listHistory(customerId),
            inquiries: data.inquiries,
            waitlist: data.waitlist,
          }

          const done = applyMonotonicTransition(
            this.requests,
            "compliance_request",
            reqId,
            {
              from: ["processing"],
              to: "completed",
              patch: {
                completedAt: now.toISOString(),
                exportBundle: bundle,
              },
            }
          )
          return {
            request: { ...(done.record ?? pending) },
            reusedInFlight: false,
          }
        } catch (err) {
          applyMonotonicTransition(this.requests, "compliance_request", reqId, {
            from: ["processing"],
            to: "failed",
            patch: {
              lastError: err instanceof Error ? err.message : String(err),
            },
          })
          throw err
        }
      },
      { ownerId: `gdpr:export:${customerId}` }
    )
  }

  async runAccountDeletion(
    customerId: string,
    now = new Date()
  ): Promise<{ request: ComplianceRequestRecord; reusedInFlight: boolean }> {
    const lockKey = `job:gdpr:${customerId}:account_deletion`
    return this.locks.withLocks(
      [lockKey],
      async () => {
        const active = this.findActiveRequest(customerId, "account_deletion")
        if (active) {
          return { request: { ...active }, reusedInFlight: true }
        }

        const reqId = `gdpr_del_${this.requests.size + 1}`
        const pending: ComplianceRequestRecord = {
          id: reqId,
          customerId,
          requestType: "account_deletion",
          status: "pending",
          version: 1,
          createdAt: now.toISOString(),
        }
        this.requests.set(reqId, pending)

        applyMonotonicTransition(this.requests, "compliance_request", reqId, {
          from: ["pending"],
          to: "processing",
        })

        try {
          const hash = crypto
            .createHash("sha256")
            .update(`anonymize:${customerId}`)
            .digest("hex")
            .slice(0, 16)
          const anonymizedEmail = `deleted+${hash}@anonymized.local`

          await this.dataSource.anonymizeCustomer(customerId, anonymizedEmail)

          const done = applyMonotonicTransition(
            this.requests,
            "compliance_request",
            reqId,
            {
              from: ["processing"],
              to: "completed",
              patch: {
                completedAt: now.toISOString(),
                anonymizedEmail,
              },
            }
          )
          return {
            request: { ...(done.record ?? pending) },
            reusedInFlight: false,
          }
        } catch (err) {
          applyMonotonicTransition(this.requests, "compliance_request", reqId, {
            from: ["processing"],
            to: "failed",
            patch: {
              lastError: err instanceof Error ? err.message : String(err),
            },
          })
          throw err
        }
      },
      { ownerId: `gdpr:delete:${customerId}` }
    )
  }
}
