import crypto from "node:crypto"

export type ExternalOpStatus =
  | "pending"
  | "submitted"
  | "succeeded"
  | "failed"
  | "unknown"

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

export class ExternalOperationLedger {
  private readonly store = new Map<string, ExternalOperationRecord>()

  private compositeKey(provider: string, idempotencyKey: string): string {
    return `${provider.trim().toLowerCase()}::${idempotencyKey}`
  }

  get(provider: string, idempotencyKey: string): ExternalOperationRecord | undefined {
    const found = this.store.get(this.compositeKey(provider, idempotencyKey))
    return found ? { ...found } : undefined
  }

  listByStatus(status: ExternalOpStatus): ExternalOperationRecord[] {
    return [...this.store.values()]
      .filter((r) => r.status === status)
      .map((r) => ({ ...r }))
  }

  /**
   * Executes an outbound third-party mutation following idempotency-design.md Section 5.2:
   * - Replays immediately if already `succeeded`
   * - If `unknown` and `capabilities.lookup`, queries provider BEFORE re-executing (O-01..O-03)
   * - If `unknown` and neither `idempotencyKey` nor `lookup` is supported, blocks auto-retry and flags manual review
   */
  async runExternal<Req, Res extends { providerRef: string }>(
    params: {
      opType: string
      entityType: string
      entityId: string
      idempotencyKey: string
      request: Req
      onAlert?: (msg: string, record: ExternalOperationRecord) => void
    },
    adapter: ExternalOperationAdapter<Req, Res>
  ): Promise<RunExternalResult<Res>> {
    const now = Date.now()
    const ck = this.compositeKey(adapter.provider, params.idempotencyKey)
    let record = this.store.get(ck)

    if (!record) {
      record = {
        id: `extop_${crypto.randomUUID()}`,
        provider: adapter.provider.trim().toLowerCase(),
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

    if (record.status === "unknown") {
      if (adapter.capabilities.lookup && adapter.lookup) {
        const lookedUp = await adapter.lookup({
          idempotencyKey: params.idempotencyKey,
          providerRef: record.providerRef ?? undefined,
        })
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

    record.status = "submitted"
    record.attempts += 1
    record.updatedAt = Date.now()

    try {
      const res = await adapter.execute(params.request, {
        idempotencyKey: params.idempotencyKey,
      })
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
          requiresManualReview: false,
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
