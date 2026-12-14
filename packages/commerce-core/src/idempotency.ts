import crypto from "node:crypto"
import { PlatformError } from "./errors.js"

export type IdempotencyStatus = "processing" | "completed" | "failed_retryable"

export interface IdempotencyRecord {
  id: string
  scope: string
  key: string
  subject: string
  requestHash: string
  status: IdempotencyStatus
  responseCode: number | null
  responseBody: unknown
  lockedUntil: number | null
  createdAt: number
  expiresAt: number
}

export interface IdempotencyExecutionOutcome {
  statusCode: number
  body: unknown
  replayed: boolean
  headers: Record<string, string>
}

export interface IdempotencyStore {
  tryInsertProcessing(record: IdempotencyRecord): Promise<
    | { inserted: true; record: IdempotencyRecord }
    | { inserted: false; existing: IdempotencyRecord }
  >
  tryClaimRetryable(params: {
    scope: string
    subject: string
    key: string
    now: number
    newLockedUntil: number
  }): Promise<boolean>
  markCompleted(params: {
    scope: string
    subject: string
    key: string
    responseCode: number
    responseBody: unknown
  }): Promise<void>
  markFailedRetryable(params: {
    scope: string
    subject: string
    key: string
  }): Promise<void>
  purgeExpired(now?: number): Promise<number>
}

/**
 * Recursively sorts object keys and strips insignificant whitespace
 * so semantically identical JSON bodies produce identical SHA-256 hashes (Section 3.3).
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) return "null"
  if (typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`)
    .join(",")}}`
}

export function computeRequestHash(
  method: string,
  pathname: string,
  body: unknown
): string {
  const payload = `${method.trim().toUpperCase()} ${pathname.trim()} ${canonicalizeJson(body)}`
  return crypto.createHash("sha256").update(payload).digest("hex")
}

export type ExternalOperationKind =
  | { type: "payment.capture"; paymentRecordId: string }
  | { type: "payment.refund"; refundRecordId: string }
  | { type: "payment.cancel"; paymentRecordId: string }
  | { type: "shipment.create"; packageId: string }
  | { type: "shipment.cancel"; packageId: string }
  | { type: "tracking.register"; carrier: string; trackingNumber: string }
  | { type: "dropship.push"; packageId: string }
  | { type: "support.contact.upsert"; customerId: string }

/**
 * Deterministic outbound idempotency key derivation (Section 3.4):
 * strictly uses internal entity IDs without timestamps or random tokens.
 */
export function deriveExternalIdempotencyKey(op: ExternalOperationKind): string {
  switch (op.type) {
    case "payment.capture":
      return `capture:${op.paymentRecordId}`
    case "payment.refund":
      return `refund:${op.refundRecordId}`
    case "payment.cancel":
      return `cancel:${op.paymentRecordId}`
    case "shipment.create":
      return `ship:${op.packageId}`
    case "shipment.cancel":
      return `ship-cancel:${op.packageId}`
    case "tracking.register":
      return `track:${op.carrier.trim().toLowerCase()}:${op.trackingNumber.trim()}`
    case "dropship.push":
      return `dropship:${op.packageId}`
    case "support.contact.upsert":
      return `contact:${op.customerId}`
  }
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>()

  private compositeKey(scope: string, subject: string, key: string): string {
    return `${scope}::${subject}::${key}`
  }

  async tryInsertProcessing(record: IdempotencyRecord): Promise<
    | { inserted: true; record: IdempotencyRecord }
    | { inserted: false; existing: IdempotencyRecord }
  > {
    const ck = this.compositeKey(record.scope, record.subject, record.key)
    const existing = this.records.get(ck)
    if (existing && existing.expiresAt > record.createdAt) {
      return { inserted: false, existing: { ...existing } }
    }
    const stored = { ...record }
    this.records.set(ck, stored)
    return { inserted: true, record: { ...stored } }
  }

  async tryClaimRetryable(params: {
    scope: string
    subject: string
    key: string
    now: number
    newLockedUntil: number
  }): Promise<boolean> {
    const ck = this.compositeKey(params.scope, params.subject, params.key)
    const existing = this.records.get(ck)
    if (!existing) return false

    const leaseExpired =
      existing.status === "processing" &&
      existing.lockedUntil !== null &&
      existing.lockedUntil < params.now

    if (existing.status !== "failed_retryable" && !leaseExpired) {
      return false
    }

    existing.status = "processing"
    existing.lockedUntil = params.newLockedUntil
    return true
  }

  async markCompleted(params: {
    scope: string
    subject: string
    key: string
    responseCode: number
    responseBody: unknown
  }): Promise<void> {
    const ck = this.compositeKey(params.scope, params.subject, params.key)
    const existing = this.records.get(ck)
    if (!existing) return
    existing.status = "completed"
    existing.responseCode = params.responseCode
    existing.responseBody = params.responseBody
    existing.lockedUntil = null
  }

  async markFailedRetryable(params: {
    scope: string
    subject: string
    key: string
  }): Promise<void> {
    const ck = this.compositeKey(params.scope, params.subject, params.key)
    const existing = this.records.get(ck)
    if (!existing) return
    existing.status = "failed_retryable"
    existing.lockedUntil = null
  }

  async purgeExpired(now = Date.now()): Promise<number> {
    let removed = 0
    for (const [k, rec] of this.records.entries()) {
      if (rec.expiresAt <= now) {
        this.records.delete(k)
        removed += 1
      }
    }
    return removed
  }
}

export const ONE_HOUR_MS = 3_600_000
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * ONE_HOUR_MS
export const ORDER_SUBMIT_IDEMPOTENCY_TTL_MS = 72 * ONE_HOUR_MS

export class RequestIdempotencyCoordinator {
  constructor(
    private readonly store: IdempotencyStore = new InMemoryIdempotencyStore(),
    private readonly leaseMs = 30_000
  ) {}

  async execute(
    input: {
      method: string
      pathname: string
      scope: string
      subject: string
      idempotencyKey: string | null | undefined
      body: unknown
      ttlMs?: number
      now?: number
    },
    handler: () => Promise<{ statusCode: number; body: unknown }>
  ): Promise<IdempotencyExecutionOutcome> {
    const method = input.method.trim().toUpperCase()
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      const res = await handler()
      return { ...res, replayed: false, headers: {} }
    }

    const rawKey = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : ""
    if (!rawKey) {
      throw new PlatformError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "Mutating requests must provide a non-empty Idempotency-Key header.",
        400
      )
    }

    const now = input.now ?? Date.now()
    const isOrderCompletion = input.scope.includes("complete")
    const ttlMs =
      input.ttlMs ??
      (isOrderCompletion ? ORDER_SUBMIT_IDEMPOTENCY_TTL_MS : DEFAULT_IDEMPOTENCY_TTL_MS)

    const requestHash = computeRequestHash(method, input.pathname, input.body)
    const candidate: IdempotencyRecord = {
      id: `idem_${crypto.randomUUID()}`,
      scope: input.scope,
      key: rawKey,
      subject: input.subject || "anonymous",
      requestHash,
      status: "processing",
      responseCode: null,
      responseBody: null,
      lockedUntil: now + this.leaseMs,
      createdAt: now,
      expiresAt: now + ttlMs,
    }

    const insertRes = await this.store.tryInsertProcessing(candidate)
    if (!insertRes.inserted) {
      const existing = insertRes.existing
      if (existing.requestHash !== requestHash) {
        throw new PlatformError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key has already been used with a different request payload.",
          422
        )
      }

      if (existing.status === "completed") {
        return {
          statusCode: existing.responseCode ?? 200,
          body: existing.responseBody,
          replayed: true,
          headers: { "Idempotent-Replayed": "true" },
        }
      }

      if (
        existing.status === "processing" &&
        existing.lockedUntil !== null &&
        existing.lockedUntil >= now
      ) {
        throw new PlatformError(
          "REQUEST_IN_PROGRESS",
          "An identical request with this Idempotency-Key is currently being processed.",
          409
        )
      }

      const claimed = await this.store.tryClaimRetryable({
        scope: input.scope,
        subject: candidate.subject,
        key: rawKey,
        now,
        newLockedUntil: now + this.leaseMs,
      })
      if (!claimed) {
        throw new PlatformError(
          "REQUEST_IN_PROGRESS",
          "Another worker claimed the retryable request; please retry shortly.",
          409
        )
      }
    }

    try {
      const outcome = await handler()
      if (outcome.statusCode >= 500) {
        await this.store.markFailedRetryable({
          scope: input.scope,
          subject: candidate.subject,
          key: rawKey,
        })
      } else {
        await this.store.markCompleted({
          scope: input.scope,
          subject: candidate.subject,
          key: rawKey,
          responseCode: outcome.statusCode,
          responseBody: outcome.body,
        })
      }
      return { ...outcome, replayed: false, headers: {} }
    } catch (err) {
      // Some 4xx responses depend on mutable resource state. PRICE_CHANGED can
      // clear after the buyer empties/switches the bag; caching it as a final
      // result would make the same safe retry replay a stale rejection.
      const retryableConflict =
        err instanceof PlatformError && err.code === "PRICE_CHANGED"
      if (err instanceof PlatformError && err.statusCode < 500 && !retryableConflict) {
        const body = err.toJSON()
        await this.store.markCompleted({
          scope: input.scope,
          subject: candidate.subject,
          key: rawKey,
          responseCode: err.statusCode,
          responseBody: body,
        })
        throw err
      }

      await this.store.markFailedRetryable({
        scope: input.scope,
        subject: candidate.subject,
        key: rawKey,
      })
      throw err
    }
  }
}
