import { normalizeMajorCurrencyAmount } from "@exportshop/tenant-config"
import type { ExternalOperationRecord } from "./external-operation.js"
import type { OutboxMessageRecord, WebhookInboxRecord } from "./inbox-outbox.js"
import { BusinessLockManager } from "./locks.js"

/**
 * T-504: 5 Automated Scheduled Reconciliation Jobs + Retention Cleanup:
 * - Acquires exclusive `job:{name}` lock via BusinessLockManager (N-04)
 * - IRON RULE R-09 / D-09: Financial discrepancies ONLY emit alerts and create
 *   manual-review tickets — NEVER auto-mutate ledger amounts, auto-charge, or auto-refund.
 * - Retention cleanup purges expired idempotency / processed webhooks (>90d) / sent outbox (>30d),
 *   and NEVER deletes financial `external_operation` records or unresolved `dead` dead letters.
 */

export type ReconciliationJobName =
  | "payments_daily"
  | "refunds_daily"
  | "shipments_daily"
  | "outbox_hourly"
  | "stuck_records_hourly"

export interface ReconciliationDiscrepancyTicket {
  id: string
  job: ReconciliationJobName
  severity: "warning" | "critical"
  category:
    | "MISSING_LOCAL_ORDER"
    | "PAYMENT_AMOUNT_MISMATCH"
    | "ORPHAN_PROVIDER_CHARGE"
    | "MISSING_PROVIDER_REFUND"
    | "REFUND_AMOUNT_MISMATCH"
    | "SHIPMENT_STUCK_WITHOUT_TRACKING"
    | "OUTBOX_DEAD_OR_STUCK"
    | "WEBHOOK_DEAD_OR_STUCK"
    | "EXTERNAL_OP_STUCK_UNKNOWN"
  entityRef: string
  summary: string
  details: Record<string, unknown>
  autoMutatedLedger: false
  createdAt: string
}

export interface LocalPaymentLedgerEntry {
  paymentRecordId: string
  orderId: string | null
  provider: string
  providerPaymentId: string
  currency: string
  capturedAmount: number
}

export interface ProviderSettlementEntry {
  provider: string
  providerPaymentId: string
  currency: string
  capturedAmount: number
}

export interface LocalRefundLedgerEntry {
  refundRecordId: string
  provider: string
  providerRefundId?: string
  currency: string
  amount: number
}

export interface ProviderRefundEntry {
  provider: string
  providerRefundId: string
  currency: string
  amount: number
}

export interface ShipmentReconciliationEntry {
  packageId: string
  orderId: string
  status: string
  trackingNumber?: string
  createdAtMs: number
}

export interface ReconciliationRunSummary {
  job: ReconciliationJobName
  ranAt: string
  scannedCount: number
  discrepancies: ReconciliationDiscrepancyTicket[]
}

export class ReconciliationJobRunner {
  readonly tickets: ReconciliationDiscrepancyTicket[] = []

  constructor(
    private readonly locks: BusinessLockManager,
    private readonly onAlert?: (ticket: ReconciliationDiscrepancyTicket) => void
  ) {}

  private emitTicket(
    input: Omit<
      ReconciliationDiscrepancyTicket,
      "id" | "autoMutatedLedger" | "createdAt"
    >,
    now: Date
  ): ReconciliationDiscrepancyTicket {
    const ticket: ReconciliationDiscrepancyTicket = {
      ...input,
      id: `recon_${this.tickets.length + 1}`,
      autoMutatedLedger: false,
      createdAt: now.toISOString(),
    }
    this.tickets.push(ticket)
    this.onAlert?.(ticket)
    return ticket
  }

  /**
   * Job 1: Daily Payment Reconciliation (R-09: alert & ticket ONLY, never auto-adjust).
   */
  async reconcilePayments(input: {
    localPayments: readonly LocalPaymentLedgerEntry[]
    providerSettlements: readonly ProviderSettlementEntry[]
    now?: Date
  }): Promise<ReconciliationRunSummary> {
    const now = input.now ?? new Date()
    return this.locks.withLocks(
      ["job:reconcile:payments_daily"],
      async () => {
        const discrepancies: ReconciliationDiscrepancyTicket[] = []
        const localByKey = new Map<string, LocalPaymentLedgerEntry>()
        for (const p of input.localPayments) {
          localByKey.set(`${p.provider}::${p.providerPaymentId}`, p)
        }

        for (const settled of input.providerSettlements) {
          const key = `${settled.provider}::${settled.providerPaymentId}`
          const local = localByKey.get(key)
          if (!local) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "payments_daily",
                  severity: "critical",
                  category: "ORPHAN_PROVIDER_CHARGE",
                  entityRef: settled.providerPaymentId,
                  summary: `Provider charge ${settled.providerPaymentId} has no matching local payment record.`,
                  details: { settled },
                },
                now
              )
            )
            continue
          }

          if (!local.orderId) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "payments_daily",
                  severity: "critical",
                  category: "MISSING_LOCAL_ORDER",
                  entityRef: local.paymentRecordId,
                  summary: `Captured payment ${local.paymentRecordId} is missing an associated order.`,
                  details: { local, settled },
                },
                now
              )
            )
          }

          const localAmt = normalizeMajorCurrencyAmount(
            local.capturedAmount,
            local.currency
          )
          const settledAmt = normalizeMajorCurrencyAmount(
            settled.capturedAmount,
            settled.currency
          )
          if (
            local.currency.toUpperCase() !== settled.currency.toUpperCase() ||
            localAmt !== settledAmt
          ) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "payments_daily",
                  severity: "critical",
                  category: "PAYMENT_AMOUNT_MISMATCH",
                  entityRef: local.paymentRecordId,
                  summary: `Payment amount/currency mismatch: local=${localAmt} ${local.currency}, provider=${settledAmt} ${settled.currency}.`,
                  details: { local, settled },
                },
                now
              )
            )
          }
        }

        return {
          job: "payments_daily",
          ranAt: now.toISOString(),
          scannedCount:
            input.localPayments.length + input.providerSettlements.length,
          discrepancies,
        }
      },
      { ownerId: `recon:payments:${now.getTime()}` }
    )
  }

  /**
   * Job 2: Daily Refund Reconciliation (R-09: alert & ticket ONLY, never auto-refund).
   */
  async reconcileRefunds(input: {
    localRefunds: readonly LocalRefundLedgerEntry[]
    providerRefunds: readonly ProviderRefundEntry[]
    now?: Date
  }): Promise<ReconciliationRunSummary> {
    const now = input.now ?? new Date()
    return this.locks.withLocks(
      ["job:reconcile:refunds_daily"],
      async () => {
        const discrepancies: ReconciliationDiscrepancyTicket[] = []
        const providerByKey = new Map<string, ProviderRefundEntry>()
        for (const r of input.providerRefunds) {
          providerByKey.set(`${r.provider}::${r.providerRefundId}`, r)
        }

        for (const local of input.localRefunds) {
          if (!local.providerRefundId) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "refunds_daily",
                  severity: "critical",
                  category: "MISSING_PROVIDER_REFUND",
                  entityRef: local.refundRecordId,
                  summary: `Local refund ${local.refundRecordId} has no providerRefundId.`,
                  details: { local },
                },
                now
              )
            )
            continue
          }

          const match = providerByKey.get(
            `${local.provider}::${local.providerRefundId}`
          )
          if (!match) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "refunds_daily",
                  severity: "critical",
                  category: "MISSING_PROVIDER_REFUND",
                  entityRef: local.refundRecordId,
                  summary: `Local refund ${local.refundRecordId} (${local.providerRefundId}) not found in provider settlement.`,
                  details: { local },
                },
                now
              )
            )
            continue
          }

          const localAmt = normalizeMajorCurrencyAmount(
            local.amount,
            local.currency
          )
          const providerAmt = normalizeMajorCurrencyAmount(
            match.amount,
            match.currency
          )
          if (localAmt !== providerAmt) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "refunds_daily",
                  severity: "critical",
                  category: "REFUND_AMOUNT_MISMATCH",
                  entityRef: local.refundRecordId,
                  summary: `Refund amount mismatch: local=${localAmt} ${local.currency}, provider=${providerAmt} ${match.currency}.`,
                  details: { local, provider: match },
                },
                now
              )
            )
          }
        }

        return {
          job: "refunds_daily",
          ranAt: now.toISOString(),
          scannedCount:
            input.localRefunds.length + input.providerRefunds.length,
          discrepancies,
        }
      },
      { ownerId: `recon:refunds:${now.getTime()}` }
    )
  }

  /**
   * Job 3: Daily Shipment Reconciliation (flags packages stuck without tracking past SLA).
   */
  async reconcileShipments(input: {
    packages: readonly ShipmentReconciliationEntry[]
    maxPendingHours?: number
    now?: Date
  }): Promise<ReconciliationRunSummary> {
    const now = input.now ?? new Date()
    const slaMs = (input.maxPendingHours ?? 48) * 3_600_000
    return this.locks.withLocks(
      ["job:reconcile:shipments_daily"],
      async () => {
        const discrepancies: ReconciliationDiscrepancyTicket[] = []
        for (const pkg of input.packages) {
          const ageMs = now.getTime() - pkg.createdAtMs
          if (
            (pkg.status === "pending" || pkg.status === "label_created") &&
            !pkg.trackingNumber &&
            ageMs >= slaMs
          ) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "shipments_daily",
                  severity: "warning",
                  category: "SHIPMENT_STUCK_WITHOUT_TRACKING",
                  entityRef: pkg.packageId,
                  summary: `Package ${pkg.packageId} has no tracking number after ${Math.round(ageMs / 3_600_000)}h.`,
                  details: { pkg },
                },
                now
              )
            )
          }
        }
        return {
          job: "shipments_daily",
          ranAt: now.toISOString(),
          scannedCount: input.packages.length,
          discrepancies,
        }
      },
      { ownerId: `recon:shipments:${now.getTime()}` }
    )
  }

  /**
   * Job 4: Hourly Outbox Inspection (flags dead or stuck-sending messages).
   */
  async reconcileOutbox(input: {
    messages: readonly OutboxMessageRecord[]
    stuckSendingMs?: number
    now?: Date
  }): Promise<ReconciliationRunSummary> {
    const now = input.now ?? new Date()
    const stuckMs = input.stuckSendingMs ?? 15 * 60_000
    return this.locks.withLocks(
      ["job:reconcile:outbox_hourly"],
      async () => {
        const discrepancies: ReconciliationDiscrepancyTicket[] = []
        for (const msg of input.messages) {
          if (
            msg.status === "dead" ||
            (msg.status === "sending" && now.getTime() - msg.createdAt >= stuckMs)
          ) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "outbox_hourly",
                  severity: msg.status === "dead" ? "critical" : "warning",
                  category: "OUTBOX_DEAD_OR_STUCK",
                  entityRef: msg.id,
                  summary: `Outbox message ${msg.id} (${msg.topic}) is ${msg.status}.`,
                  details: {
                    topic: msg.topic,
                    dedupeKey: msg.dedupeKey,
                    status: msg.status,
                    attempts: msg.attempts,
                    lastError: msg.lastError,
                  },
                },
                now
              )
            )
          }
        }
        return {
          job: "outbox_hourly",
          ranAt: now.toISOString(),
          scannedCount: input.messages.length,
          discrepancies,
        }
      },
      { ownerId: `recon:outbox:${now.getTime()}` }
    )
  }

  /**
   * Job 5: Hourly Stuck Records Inspection (dead/long-deferred webhooks & unknown external ops).
   */
  async reconcileStuckRecords(input: {
    webhooks: readonly WebhookInboxRecord[]
    externalOps: readonly ExternalOperationRecord[]
    unknownThresholdMs?: number
    now?: Date
  }): Promise<ReconciliationRunSummary> {
    const now = input.now ?? new Date()
    const unknownMs = input.unknownThresholdMs ?? 30 * 60_000
    return this.locks.withLocks(
      ["job:reconcile:stuck_records_hourly"],
      async () => {
        const discrepancies: ReconciliationDiscrepancyTicket[] = []

        for (const wh of input.webhooks) {
          if (
            wh.status === "dead" ||
            (wh.status === "deferred" &&
              now.getTime() - wh.receivedAt >= 48 * 3_600_000)
          ) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "stuck_records_hourly",
                  severity: "critical",
                  category: "WEBHOOK_DEAD_OR_STUCK",
                  entityRef: wh.id,
                  summary: `Webhook ${wh.provider}:${wh.eventId} is ${wh.status}.`,
                  details: {
                    provider: wh.provider,
                    eventId: wh.eventId,
                    status: wh.status,
                    attempts: wh.attempts,
                    lastError: wh.lastError,
                  },
                },
                now
              )
            )
          }
        }

        for (const op of input.externalOps) {
          if (
            op.status === "unknown" &&
            now.getTime() - op.updatedAt >= unknownMs
          ) {
            discrepancies.push(
              this.emitTicket(
                {
                  job: "stuck_records_hourly",
                  severity: "critical",
                  category: "EXTERNAL_OP_STUCK_UNKNOWN",
                  entityRef: op.id,
                  summary: `External op ${op.opType} (${op.idempotencyKey}) stuck in unknown.`,
                  details: {
                    provider: op.provider,
                    opType: op.opType,
                    idempotencyKey: op.idempotencyKey,
                    attempts: op.attempts,
                    lastError: op.lastError,
                  },
                },
                now
              )
            )
          }
        }

        return {
          job: "stuck_records_hourly",
          ranAt: now.toISOString(),
          scannedCount: input.webhooks.length + input.externalOps.length,
          discrepancies,
        }
      },
      { ownerId: `recon:stuck:${now.getTime()}` }
    )
  }
}

export interface RetentionCleanupSummary {
  purgedIdempotencyCount: number
  purgedWebhookCount: number
  purgedOutboxCount: number
  preservedDeadLettersCount: number
  preservedFinancialExternalOpsCount: number
}

const NINETY_DAYS_MS = 90 * 24 * 3_600_000
const THIRTY_DAYS_MS = 30 * 24 * 3_600_000

/**
 * PRD §7 Data Retention Cleanup (with N-04 job lock):
 * - Purges expired idempotency records
 * - Purges `processed` / `ignored` webhooks older than 90 days (NEVER `dead`)
 * - Purges `sent` outbox messages older than 30 days (NEVER `dead`)
 * - NEVER deletes financial `external_operation` records
 */
export async function runRetentionCleanup(input: {
  locks: BusinessLockManager
  idempotencyRecords: Map<string, { expiresAt: number }>
  webhooks: Map<string, WebhookInboxRecord>
  outboxMessages: Map<string, OutboxMessageRecord>
  externalOps: Map<string, ExternalOperationRecord>
  now?: Date
}): Promise<RetentionCleanupSummary> {
  const nowMs = (input.now ?? new Date()).getTime()
  return input.locks.withLocks(
    ["job:cleanup:retention"],
    async () => {
      let purgedIdempotencyCount = 0
      for (const [key, rec] of input.idempotencyRecords.entries()) {
        if (rec.expiresAt <= nowMs) {
          input.idempotencyRecords.delete(key)
          purgedIdempotencyCount += 1
        }
      }

      let purgedWebhookCount = 0
      let preservedDeadLettersCount = 0
      for (const [key, wh] of input.webhooks.entries()) {
        if (wh.status === "dead") {
          preservedDeadLettersCount += 1
          continue
        }
        if (
          (wh.status === "processed" || wh.status === "ignored") &&
          (wh.processedAt ?? wh.receivedAt) <= nowMs - NINETY_DAYS_MS
        ) {
          input.webhooks.delete(key)
          purgedWebhookCount += 1
        }
      }

      let purgedOutboxCount = 0
      for (const [key, msg] of input.outboxMessages.entries()) {
        if (msg.status === "dead") {
          preservedDeadLettersCount += 1
          continue
        }
        if (
          msg.status === "sent" &&
          (msg.sentAt ?? msg.createdAt) <= nowMs - THIRTY_DAYS_MS
        ) {
          input.outboxMessages.delete(key)
          purgedOutboxCount += 1
        }
      }

      let preservedFinancialExternalOpsCount = 0
      for (const op of input.externalOps.values()) {
        if (op.opType.startsWith("payment.")) {
          preservedFinancialExternalOpsCount += 1
        }
      }

      return {
        purgedIdempotencyCount,
        purgedWebhookCount,
        purgedOutboxCount,
        preservedDeadLettersCount,
        preservedFinancialExternalOpsCount,
      }
    },
    { ownerId: `cleanup:retention:${nowMs}` }
  )
}
