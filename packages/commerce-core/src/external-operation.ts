import crypto from "node:crypto"

export type ExternalOpStatus =
  | "pending"
  | "submitted"
  | "succeeded"
  | "failed"
  | "unknown"

/** Canonicalize known payment/channel aliases without changing opaque provider names. */
export function providerIdentity(value: string | null | undefined): string {
  const normalized = value?.trim().toLowerCase() ?? ""
  if (normalized.includes("paypal")) return "paypal"
  if (normalized.includes("stripe")) return "stripe"
  return normalized || "unknown"
}

export interface ExternalOperationRecord {
  id: string
  provider: string
  opType: string
  entityType: string
  entityId: string
  idempotencyKey: string
  request: unknown
  status: ExternalOpStatus
  providerRef: string | null
  attempts: number
  lastError: string | null
  createdAt: number
  updatedAt: number
}

export interface ExternalOperationAdapter<Req, Res extends { providerRef: string }> {
  provider: string
  capabilities: {
    idempotencyKey: boolean
    lookup: boolean
  }
  execute(req: Req, ctx: { idempotencyKey: string }): Promise<Res>
  lookup?(ctx: { idempotencyKey: string; providerRef?: string }): Promise<Res | null>
  isAlreadyDone?(err: unknown): boolean
  isPermanentFailure?(err: unknown): boolean
}

export interface RunExternalResult<Res extends { providerRef: string }> {
  status: ExternalOpStatus
  providerRef: string | null
  reused: boolean
  requiresManualReview: boolean
  record: ExternalOperationRecord
  rawResponse?: Res
}

export interface RunExternalParams<Req> {
  opType: string
  entityType: string
  entityId: string
  idempotencyKey: string
  request: Req
  /** Recovery may inspect an existing operation without issuing a new mutation. */
  allowExecute?: boolean
  onAlert?: (msg: string, record: ExternalOperationRecord) => void
  /** Optional business-lock fence checked before starting a provider call. */
  assertCurrent?: () => Promise<void>
}

export class ExternalOperationLedger {
  private readonly store = new Map<string, ExternalOperationRecord>()
  private readonly inFlight = new Map<
    string,
    Promise<RunExternalResult<{ providerRef: string }>>
  >()

  private compositeKey(provider: string, idempotencyKey: string): string {
    return `${providerIdentity(provider)}::${idempotencyKey}`
  }

  private canonicalRecords(provider: string, idempotencyKey: string): ExternalOperationRecord[] {
    const canonical = providerIdentity(provider)
    return [...this.store.values()].filter(
      (record) =>
        record.idempotencyKey === idempotencyKey &&
        providerIdentity(record.provider) === canonical
    )
  }

  private preferredRecord(records: ExternalOperationRecord[]): ExternalOperationRecord | undefined {
    const rank: Record<ExternalOpStatus, number> = {
      succeeded: 5,
      unknown: 4,
      submitted: 3,
      pending: 2,
      failed: 1,
    }
    return records.sort((a, b) => {
      const statusDiff = rank[b.status] - rank[a.status]
      return statusDiff !== 0 ? statusDiff : b.updatedAt - a.updatedAt
    })[0]
  }

  get(provider: string, idempotencyKey: string): ExternalOperationRecord | undefined {
    const found = this.preferredRecord(this.canonicalRecords(provider, idempotencyKey))
    return found ? { ...found } : undefined
  }

  listByStatus(status: ExternalOpStatus): ExternalOperationRecord[] {
    return [...this.store.values()]
      .filter((r) => r.status === status)
      .map((r) => ({ ...r }))
  }

  /** Restores a persisted operation row before replay; does not execute it. */
  restoreRecord(record: ExternalOperationRecord): void {
    if (!record.id || this.store.has(record.id)) return
    this.store.set(record.id, { ...record })
  }

  /**
   * Executes an outbound third-party mutation following idempotency-design.md Section 5.2:
   * - Replays immediately if already `succeeded`
   * - If `unknown` and `capabilities.lookup`, queries provider BEFORE re-executing (O-01..O-03)
   * - If `unknown` and neither `idempotencyKey` nor `lookup` is supported, blocks auto-retry and flags manual review
   */
  async runExternal<Req, Res extends { providerRef: string }>(
    params: RunExternalParams<Req>,
    adapter: ExternalOperationAdapter<Req, Res>
  ): Promise<RunExternalResult<Res>> {
    const flightKey = this.compositeKey(adapter.provider, params.idempotencyKey)
    const existingFlight = this.inFlight.get(flightKey)
    if (existingFlight) {
      return existingFlight as Promise<RunExternalResult<Res>>
    }
    const flight = this.runExternalOnce(params, adapter)
    this.inFlight.set(
      flightKey,
      flight as Promise<RunExternalResult<{ providerRef: string }>>
    )
    try {
      return await flight
    } finally {
      if (this.inFlight.get(flightKey) === flight) this.inFlight.delete(flightKey)
    }
  }

  private async runExternalOnce<Req, Res extends { providerRef: string }>(
    params: RunExternalParams<Req>,
    adapter: ExternalOperationAdapter<Req, Res>
  ): Promise<RunExternalResult<Res>> {
    await params.assertCurrent?.()
    const now = Date.now()
    const ck = this.compositeKey(adapter.provider, params.idempotencyKey)
    const aliases = this.canonicalRecords(adapter.provider, params.idempotencyKey)
    let record = this.preferredRecord(aliases)
    const hasConflictingFailure =
      record?.status !== "succeeded" &&
      aliases.some((item) => item.status === "failed") &&
      aliases.some((item) =>
        ["unknown", "submitted", "pending"].includes(item.status)
      )
    if (hasConflictingFailure && record) {
      return {
        status: "unknown",
        providerRef: record.providerRef,
        reused: true,
        requiresManualReview: true,
        record: {
          ...record,
          lastError:
            "Conflicting failed and unresolved alias records require manual reconciliation before retry.",
        },
      }
    }
    if (record && aliases.length > 1) {
      record.attempts = Math.max(...aliases.map((item) => item.attempts))
      for (const [existingKey, existingRecord] of this.store) {
        if (
          existingRecord.idempotencyKey === params.idempotencyKey &&
          providerIdentity(existingRecord.provider) === providerIdentity(adapter.provider)
        ) {
          this.store.delete(existingKey)
        }
      }
      this.store.set(ck, record)
    } else if (record) {
      for (const [existingKey, existingRecord] of this.store) {
        if (existingRecord === record && existingKey !== ck) {
          this.store.delete(existingKey)
        }
      }
      this.store.set(ck, record)
    }

    if (!record) {
      record = {
        id: `extop_${crypto.randomUUID()}`,
        provider: providerIdentity(adapter.provider),
        opType: params.opType,
        entityType: params.entityType,
        entityId: params.entityId,
        idempotencyKey: params.idempotencyKey,
        request: params.request,
        status: "pending",
        providerRef: null,
        attempts: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      }
      this.store.set(ck, record)
    }

    if (record.status === "succeeded") {
      return {
        status: "succeeded",
        providerRef: record.providerRef,
        reused: true,
        requiresManualReview: false,
        record: { ...record },
      }
    }

    if (record.status === "failed") {
      return {
        status: "failed",
        providerRef: record.providerRef,
        reused: true,
        requiresManualReview: true,
        record: { ...record },
      }
    }

    if (record.status === "unknown" || record.status === "submitted") {
      if (adapter.capabilities.lookup && adapter.lookup) {
        await params.assertCurrent?.()
        const lookupAttempt = record.attempts
        const lookedUp = await adapter.lookup({
          idempotencyKey: params.idempotencyKey,
          providerRef: record.providerRef ?? undefined,
        })
        if (record.attempts !== lookupAttempt) {
          throw new Error(
            `External operation ${record.id} changed while lookup was in flight; refusing stale lookup commit.`
          )
        }
        if (lookedUp) {
          record.status = "succeeded"
          record.providerRef = lookedUp.providerRef
          record.updatedAt = Date.now()
          record.lastError = null
          return {
            status: "succeeded",
            providerRef: record.providerRef,
            reused: true,
            requiresManualReview: false,
            record: { ...record },
            rawResponse: lookedUp,
          }
        }
      } else if (!adapter.capabilities.idempotencyKey) {
        params.onAlert?.(
          `External operation ${record.id} (${record.provider}/${record.opType}) is in unknown state without lookup or idempotencyKey; escalated to manual review.`,
          { ...record }
        )
        return {
          status: "unknown",
          providerRef: record.providerRef,
          reused: false,
          requiresManualReview: true,
          record: { ...record },
        }
      }
    }

    if (params.allowExecute === false) {
      return {
        status: record.status,
        providerRef: record.providerRef,
        reused: true,
        requiresManualReview: true,
        record: { ...record },
      }
    }

    await params.assertCurrent?.()
    record.status = "submitted"
    record.attempts += 1
    const attempt = record.attempts
    record.updatedAt = Date.now()

    try {
      const res = await adapter.execute(params.request, {
        idempotencyKey: params.idempotencyKey,
      })
      if (record.attempts !== attempt || record.status !== "submitted") {
        throw new Error(
          `External operation ${record.id} changed while execute was in flight; refusing stale success commit.`
        )
      }
      record.status = "succeeded"
      record.providerRef = res.providerRef
      record.lastError = null
      record.updatedAt = Date.now()

      return {
        status: "succeeded",
        providerRef: res.providerRef,
        reused: false,
        requiresManualReview: false,
        record: { ...record },
        rawResponse: res,
      }
    } catch (err) {
      if (record.attempts !== attempt || record.status !== "submitted") {
        throw err
      }
      if (adapter.isAlreadyDone?.(err)) {
        record.status = "succeeded"
        record.lastError = null
        record.updatedAt = Date.now()
        return {
          status: "succeeded",
          providerRef: record.providerRef,
          reused: true,
          requiresManualReview: false,
          record: { ...record },
        }
      }

      const errMsg = err instanceof Error ? err.message : String(err)
      record.lastError = errMsg
      record.updatedAt = Date.now()

      if (adapter.isPermanentFailure?.(err)) {
        record.status = "failed"
        return {
          status: "failed",
          providerRef: null,
          reused: false,
          requiresManualReview: true,
          record: { ...record },
        }
      }

      record.status = "unknown"
      return {
        status: "unknown",
        providerRef: record.providerRef,
        reused: false,
        requiresManualReview:
          !adapter.capabilities.idempotencyKey && !adapter.capabilities.lookup,
        record: { ...record },
      }
    }
  }
}
