import crypto from "node:crypto"
import { PlatformError } from "./errors.js"
import type { OutboxService } from "./inbox-outbox.js"
import { BusinessLockManager } from "./locks.js"
import {
  applyMonotonicTransition,
  type VersionedStatefulRecord,
} from "./state-machine.js"

/**
 * T-501: Independent Inquiry Lead & Waitlist Admin Management Services:
 * - InquiryLeadAdminService: I-06 24h deduplication, Admin filtering, and
 *   monotonic lead follow-up (`new -> following_up -> converted | closed`) with A-02 version lock.
 * - RestockWaitlistAdminService: I-07 `(variantId, email)` uniqueness + inventory `0 -> available`
 *   event handler dispatching single-fire Outbox notifications (N-07).
 */

export type InquiryLeadStatus = "new" | "following_up" | "converted" | "closed"

export interface ManagedInquiryLead extends VersionedStatefulRecord {
  status: InquiryLeadStatus
  dedupeKey: string
  contact: string
  channel: "email" | "whatsapp" | "wechat"
  productId: string
  productTitle: string
  variantId: string
  pageUrl: string
  locale: string
  message?: string
  operatorNote?: string
  createdAt: string
  updatedAt: string
}

const TWENTY_FOUR_HOURS_MS = 24 * 3_600_000

export function computeInquiryDedupeKey(
  contact: string,
  variantId: string,
  nowMs: number
): string {
  const bucket = Math.floor(nowMs / TWENTY_FOUR_HOURS_MS)
  return crypto
    .createHash("sha256")
    .update(
      `${contact.trim().toLowerCase()}::${variantId.trim()}::${bucket}`
    )
    .digest("hex")
}

export class InquiryLeadAdminService {
  readonly leads = new Map<string, ManagedInquiryLead>()
  private readonly byDedupeKey = new Map<string, string>()

  createOrMergeLead(input: {
    contact: string
    channel: "email" | "whatsapp" | "wechat"
    productId: string
    productTitle: string
    variantId: string
    pageUrl: string
    locale?: string
    message?: string
    now?: Date
  }): { lead: ManagedInquiryLead; mergedExisting: boolean } {
    const now = input.now ?? new Date()
    const dedupeKey = computeInquiryDedupeKey(
      input.contact,
      input.variantId,
      now.getTime()
    )
    const existingId = this.byDedupeKey.get(dedupeKey)
    if (existingId) {
      const existing = this.leads.get(existingId)
      if (existing) {
        return { lead: { ...existing }, mergedExisting: true }
      }
    }

    const id = `inq_${this.leads.size + 1}`
    const nowIso = now.toISOString()
    const record: ManagedInquiryLead = {
      id,
      dedupeKey,
      contact: input.contact.trim(),
      channel: input.channel,
      productId: input.productId,
      productTitle: input.productTitle,
      variantId: input.variantId,
      pageUrl: input.pageUrl,
      locale: input.locale ?? "en",
      ...(input.message ? { message: input.message.trim() } : {}),
      status: "new",
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    this.leads.set(id, record)
    this.byDedupeKey.set(dedupeKey, id)
    return { lead: { ...record }, mergedExisting: false }
  }

  listLeads(filter?: {
    status?: InquiryLeadStatus
    channel?: "email" | "whatsapp" | "wechat"
    variantId?: string
  }): ManagedInquiryLead[] {
    return [...this.leads.values()]
      .filter((lead) => {
        if (filter?.status && lead.status !== filter.status) return false
        if (filter?.channel && lead.channel !== filter.channel) return false
        if (filter?.variantId && lead.variantId !== filter.variantId) return false
        return true
      })
      .map((lead) => ({ ...lead }))
  }

  updateLeadStatus(input: {
    leadId: string
    to: InquiryLeadStatus
    expectVersion: number
    operatorNote?: string
    now?: Date
  }): ManagedInquiryLead {
    const res = applyMonotonicTransition(
      this.leads,
      "inquiry_lead",
      input.leadId,
      {
        to: input.to,
        expectVersion: input.expectVersion,
        patch: {
          ...(input.operatorNote ? { operatorNote: input.operatorNote } : {}),
          updatedAt: (input.now ?? new Date()).toISOString(),
        },
      }
    )
    if (!res.ok || !res.record) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Cannot transition inquiry lead ${input.leadId} to ${input.to}: ${res.reason ?? "INVALID_STATE"}`,
        res.reason === "NOT_FOUND" ? 404 : 409
      )
    }
    return { ...res.record }
  }
}

export type WaitlistEntryStatus = "pending" | "notified"

export interface ManagedWaitlistEntry extends VersionedStatefulRecord {
  status: WaitlistEntryStatus
  variantId: string
  productTitle: string
  email: string
  locale: string
  createdAt: string
  notifiedAt?: string
}

export class RestockWaitlistAdminService {
  readonly entries = new Map<string, ManagedWaitlistEntry>()
  private readonly uniqueKeyToId = new Map<string, string>()

  constructor(
    private readonly locks: BusinessLockManager,
    private readonly outbox: OutboxService
  ) {}

  private uniqueKey(variantId: string, email: string): string {
    return `${variantId.trim()}::${email.trim().toLowerCase()}`
  }

  subscribe(input: {
    variantId: string
    productTitle: string
    email: string
    locale?: string
    now?: Date
  }): { entry: ManagedWaitlistEntry; alreadySubscribed: boolean } {
    const key = this.uniqueKey(input.variantId, input.email)
    const existingId = this.uniqueKeyToId.get(key)
    if (existingId) {
      const existing = this.entries.get(existingId)
      if (existing) {
        return { entry: { ...existing }, alreadySubscribed: true }
      }
    }

    const id = `wl_${this.entries.size + 1}`
    const record: ManagedWaitlistEntry = {
      id,
      variantId: input.variantId.trim(),
      productTitle: input.productTitle,
      email: input.email.trim().toLowerCase(),
      locale: input.locale ?? "en",
      status: "pending",
      version: 1,
      createdAt: (input.now ?? new Date()).toISOString(),
    }
    this.entries.set(id, record)
    this.uniqueKeyToId.set(key, id)
    return { entry: { ...record }, alreadySubscribed: false }
  }

  listEntries(filter?: {
    variantId?: string
    status?: WaitlistEntryStatus
  }): ManagedWaitlistEntry[] {
    return [...this.entries.values()]
      .filter((entry) => {
        if (filter?.variantId && entry.variantId !== filter.variantId)
          return false
        if (filter?.status && entry.status !== filter.status) return false
        return true
      })
      .map((entry) => ({ ...entry }))
  }

  /**
   * N-07: Inventory `0 -> available` event handler.
   * Acquires `variant:{variantId}` lock, transitions each pending entry
   * `pending -> notified` exactly once, and enqueues deduplicated restock
   * notification emails to `OutboxService`.
   */
  async onInventoryRestocked(input: {
    variantId: string
    previousAvailable: number
    newAvailable: number
    productUrl?: string
    now?: Date
  }): Promise<{
    triggered: boolean
    notifiedCount: number
    notifiedEntryIds: string[]
  }> {
    if (input.previousAvailable > 0 || input.newAvailable <= 0) {
      return { triggered: false, notifiedCount: 0, notifiedEntryIds: [] }
    }

    const ownerId = `restock:${input.variantId}`
    return this.locks.withLocks(
      [`variant:${input.variantId}`],
      async () => {
        const nowIso = (input.now ?? new Date()).toISOString()
        const notifiedEntryIds: string[] = []

        for (const entry of this.entries.values()) {
          if (
            entry.variantId !== input.variantId ||
            entry.status !== "pending"
          ) {
            continue
          }

          const transition = applyMonotonicTransition(
            this.entries,
            "waitlist_entry",
            entry.id,
            {
              from: ["pending"],
              to: "notified",
              expectVersion: entry.version,
              patch: { notifiedAt: nowIso },
            }
          )
          if (!transition.ok || transition.alreadyInTarget) continue

          await this.outbox.enqueue({
            topic: "notification.restock_available",
            dedupeKey: `restock:${entry.variantId}:${entry.email}`,
            payload: {
              entryId: entry.id,
              variantId: entry.variantId,
              productTitle: entry.productTitle,
              email: entry.email,
              locale: entry.locale,
              ...(input.productUrl ? { productUrl: input.productUrl } : {}),
            },
          })
          notifiedEntryIds.push(entry.id)
        }

        return {
          triggered: true,
          notifiedCount: notifiedEntryIds.length,
          notifiedEntryIds,
        }
      },
      { ownerId }
    )
  }
}
