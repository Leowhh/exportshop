import { normalizeMajorCurrencyAmount } from "@exportshop/tenant-config"
import { PlatformError } from "./errors.js"
import {
  type ExternalOperationAdapter,
  type ExternalOperationLedger,
} from "./external-operation.js"
import { deriveExternalIdempotencyKey } from "./idempotency.js"
import type { OutboxService } from "./inbox-outbox.js"
import { BusinessLockManager } from "./locks.js"
import {
  applyMonotonicTransition,
  type VersionedStatefulRecord,
} from "./state-machine.js"

/**
 * T-403: Self-Service Return (RMA) & Admin Review + Idempotent Original-Payment
 * Refund workflow enforcing:
 * - I-05: At most one active (non-completed/rejected/canceled) RMA per (orderId, lineId)
 * - A-02: Optimistic version locking on Admin review/receiving actions
 * - R-06: Fixed-order locking (order -> payment) and monotonic state transitions
 * - P-07: Cumulative refund cap <= captured payment amount, idempotent external refund
 * - R-07: Refund notification email dispatched via OutboxService
 */

export type ReturnStatus =
  | "requested"
  | "approved"
  | "return_in_transit"
  | "received"
  | "completed"
  | "rejected"
  | "canceled"

export interface ReturnRequestRecord extends VersionedStatefulRecord {
  status: ReturnStatus
  orderId: string
  lineId: string
  quantity: number
  reason: string
  currency: string
  estimatedRefundAmount: number
  refundedAmount: number
  refundRecordId?: string
  providerRefundRef?: string
  returnTrackingNumber?: string
  reviewerNote?: string
  buyerEmail?: string
  locale: string
  createdAt: string
  updatedAt: string
}

export type PaymentLedgerStatus =
  | "pending"
  | "authorized"
  | "captured"
  | "partially_refunded"
  | "refunded"
  | "canceled"
  | "failed"

export interface PaymentCaptureRecord extends VersionedStatefulRecord {
  status: PaymentLedgerStatus
  orderId: string
  provider: string
  providerPaymentId: string
  currency: string
  capturedAmount: number
  refundedAmount: number
}

export type RefundLedgerStatus = "pending" | "submitted" | "succeeded" | "failed"

export interface RefundLedgerRecord extends VersionedStatefulRecord {
  status: RefundLedgerStatus
  orderId: string
  returnId: string
  paymentRecordId: string
  provider: string
  currency: string
  amount: number
  providerRefundId?: string
}

export interface OriginalPaymentRefundRequest {
  paymentRecordId: string
  providerPaymentId: string
  refundRecordId: string
  orderId: string
  returnId: string
  amount: number
  currency: string
  reason: string
}

export interface OriginalPaymentRefundResult {
  providerRef: string
  status?: string
}

const TERMINAL_RETURN_STATUSES = new Set<ReturnStatus>([
  "completed",
  "rejected",
  "canceled",
])

export class ReturnRefundWorkflowService {
  readonly returns = new Map<string, ReturnRequestRecord>()
  readonly payments = new Map<string, PaymentCaptureRecord>()
  readonly refunds = new Map<string, RefundLedgerRecord>()

  constructor(
    private readonly locks: BusinessLockManager,
    private readonly externalLedger: ExternalOperationLedger,
    private readonly outbox: OutboxService
  ) {}

  registerCapturedPayment(input: {
    paymentRecordId: string
    orderId: string
    provider: string
    providerPaymentId: string
    currency: string
    capturedAmount: number
    refundedAmount?: number
  }): PaymentCaptureRecord {
    const existing = this.payments.get(input.paymentRecordId)
    if (existing) return existing

    const currency = input.currency.toUpperCase()
    const capturedAmount = normalizeMajorCurrencyAmount(
      input.capturedAmount,
      currency
    )
    const refundedAmount = normalizeMajorCurrencyAmount(
      input.refundedAmount ?? 0,
      currency
    )
    const status: PaymentLedgerStatus =
      refundedAmount <= 0
        ? "captured"
        : refundedAmount >= capturedAmount
          ? "refunded"
          : "partially_refunded"

    const record: PaymentCaptureRecord = {
      id: input.paymentRecordId,
      orderId: input.orderId,
      provider: input.provider,
      providerPaymentId: input.providerPaymentId,
      currency,
      capturedAmount,
      refundedAmount,
      status,
      version: 1,
    }
    this.payments.set(record.id, record)
    return record
  }

  /**
   * I-05: Creates a buyer RMA request with partial unique guard on active
   * (orderId, lineId) requests so duplicate submissions reuse the active RMA.
   */
  async requestReturn(input: {
    orderId: string
    lineId: string
    quantity: number
    maxReturnableQuantity: number
    unitPrice: number
    currency: string
    reason: string
    buyerEmail?: string
    locale?: string
    now?: Date
  }): Promise<{ returnRequest: ReturnRequestRecord; reusedExisting: boolean }> {
    const ownerId = `rma:create:${input.orderId}:${input.lineId}`
    return this.locks.withLocks(
      [`order:${input.orderId}`],
      async () => {
        const existingActive = [...this.returns.values()].find(
          (rec) =>
            rec.orderId === input.orderId &&
            rec.lineId === input.lineId &&
            !TERMINAL_RETURN_STATUSES.has(rec.status)
        )
        if (existingActive) {
          return {
            returnRequest: { ...existingActive },
            reusedExisting: true,
          }
        }

        if (
          !Number.isInteger(input.quantity) ||
          input.quantity < 1 ||
          input.quantity > input.maxReturnableQuantity
        ) {
          throw new PlatformError(
            "INSUFFICIENT_INVENTORY",
            `Return quantity (${input.quantity}) must be between 1 and ${input.maxReturnableQuantity}.`,
            400
          )
        }

        const trimmedReason = input.reason.trim()
        if (!trimmedReason) {
          throw new PlatformError(
            "PRODUCT_UNAVAILABLE",
            "Return reason is required.",
            400
          )
        }

        const currency = input.currency.toUpperCase()
        const estimatedRefundAmount = normalizeMajorCurrencyAmount(
          input.unitPrice * input.quantity,
          currency
        )
        const nowIso = (input.now ?? new Date()).toISOString()
        const seq = this.returns.size + 1
        const record: ReturnRequestRecord = {
          id: `rma_${input.orderId}_${seq}`,
          orderId: input.orderId,
          lineId: input.lineId,
          quantity: input.quantity,
          reason: trimmedReason,
          currency,
          estimatedRefundAmount,
          refundedAmount: 0,
          status: "requested",
          version: 1,
          ...(input.buyerEmail ? { buyerEmail: input.buyerEmail } : {}),
          locale: input.locale ?? "en",
          createdAt: nowIso,
          updatedAt: nowIso,
        }
        this.returns.set(record.id, record)

        return {
          returnRequest: { ...record },
          reusedExisting: false,
        }
      },
      { ownerId }
    )
  }

  /**
   * Admin approves or rejects a requested RMA with optimistic version lock (A-02).
   */
  reviewReturn(input: {
    returnId: string
    decision: "approve" | "reject"
    expectVersion: number
    reviewerNote?: string
    now?: Date
  }): ReturnRequestRecord {
    const targetStatus: ReturnStatus =
      input.decision === "approve" ? "approved" : "rejected"
    const res = applyMonotonicTransition(
      this.returns,
      "return_request",
      input.returnId,
      {
        from: ["requested"],
        to: targetStatus,
        expectVersion: input.expectVersion,
        patch: {
          ...(input.reviewerNote ? { reviewerNote: input.reviewerNote } : {}),
          updatedAt: (input.now ?? new Date()).toISOString(),
        },
      }
    )
    if (!res.ok || !res.record) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Cannot ${input.decision} return ${input.returnId}: ${res.reason ?? "INVALID_STATE"}`,
        res.reason === "NOT_FOUND" ? 404 : 409
      )
    }
    return { ...res.record }
  }

  markReturnInTransit(input: {
    returnId: string
    expectVersion: number
    returnTrackingNumber?: string
    now?: Date
  }): ReturnRequestRecord {
    const res = applyMonotonicTransition(
      this.returns,
      "return_request",
      input.returnId,
      {
        from: ["approved"],
        to: "return_in_transit",
        expectVersion: input.expectVersion,
        patch: {
          ...(input.returnTrackingNumber
            ? { returnTrackingNumber: input.returnTrackingNumber }
            : {}),
          updatedAt: (input.now ?? new Date()).toISOString(),
        },
      }
    )
    if (!res.ok || !res.record) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Cannot mark return ${input.returnId} in transit: ${res.reason ?? "INVALID_STATE"}`,
        res.reason === "NOT_FOUND" ? 404 : 409
      )
    }
    return { ...res.record }
  }

  cancelReturn(input: {
    returnId: string
    expectVersion: number
    now?: Date
  }): ReturnRequestRecord {
    const res = applyMonotonicTransition(
      this.returns,
      "return_request",
      input.returnId,
      {
        from: ["requested", "approved"],
        to: "canceled",
        expectVersion: input.expectVersion,
        patch: {
          updatedAt: (input.now ?? new Date()).toISOString(),
        },
      }
    )
    if (!res.ok || !res.record) {
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        `Cannot cancel return ${input.returnId}: ${res.reason ?? "INVALID_STATE"}`,
        res.reason === "NOT_FOUND" ? 404 : 409
      )
    }
    return { ...res.record }
  }

  /**
   * Admin receives returned goods and executes idempotent original-payment refund:
   * - Acquires locks in fixed order: order -> payment (R-06)
   * - Enforces P-07 cumulative refund cap <= capturedAmount
   * - Derives external idempotency key `refund:{refundRecordId}`
   * - On refund success, transitions return -> completed, payment -> partially_refunded|refunded,
   *   and enqueues buyer refund email in OutboxService (R-07).
   */
  async receiveAndRefund(input: {
    returnId: string
    paymentRecordId: string
    expectVersion: number
    refundAmount?: number
    refundAdapter: ExternalOperationAdapter<
      OriginalPaymentRefundRequest,
      OriginalPaymentRefundResult
    >
    now?: Date
  }): Promise<{
    returnRequest: ReturnRequestRecord
    refundRecord: RefundLedgerRecord
    paymentRecord: PaymentCaptureRecord
    reusedExternalRefund: boolean
    outboxEnqueued: boolean
  }> {
    const existingReturn = this.returns.get(input.returnId)
    if (!existingReturn) {
      throw new PlatformError(
        "PRODUCT_UNAVAILABLE",
        `Return request ${input.returnId} not found.`,
        404
      )
    }

    const ownerId = `rma:refund:${input.returnId}`
    return this.locks.withLocks(
      [`order:${existingReturn.orderId}`, `payment:${input.paymentRecordId}`],
      async () => {
        const currentReturn = this.returns.get(input.returnId)
        if (!currentReturn) {
          throw new PlatformError(
            "PRODUCT_UNAVAILABLE",
            `Return request ${input.returnId} not found.`,
            404
          )
        }

        const currentPayment = this.payments.get(input.paymentRecordId)
        if (!currentPayment || currentPayment.orderId !== currentReturn.orderId) {
          throw new PlatformError(
            "PAYMENT_FAILED",
            `Captured payment ${input.paymentRecordId} not found for order ${currentReturn.orderId}.`,
            404
          )
        }

        // Idempotent replay if already completed with refund
        if (
          currentReturn.status === "completed" &&
          currentReturn.refundRecordId
        ) {
          const existingRefund = this.refunds.get(currentReturn.refundRecordId)
          if (existingRefund && existingRefund.status === "succeeded") {
            return {
              returnRequest: { ...currentReturn },
              refundRecord: { ...existingRefund },
              paymentRecord: { ...currentPayment },
              reusedExternalRefund: true,
              outboxEnqueued: false,
            }
          }
        }

        const nowIso = (input.now ?? new Date()).toISOString()

        // Step 1: Move return to `received` (with A-02 optimistic lock check)
        let receivedReturn = currentReturn
        if (currentReturn.status !== "received") {
          const toReceived = applyMonotonicTransition(
            this.returns,
            "return_request",
            input.returnId,
            {
              from: ["approved", "return_in_transit"],
              to: "received",
              expectVersion: input.expectVersion,
              patch: { updatedAt: nowIso },
            }
          )
          if (!toReceived.ok || !toReceived.record) {
            throw new PlatformError(
              "IDEMPOTENCY_CONFLICT",
              `Cannot receive return ${input.returnId}: ${toReceived.reason ?? "INVALID_STATE"}`,
              409
            )
          }
          receivedReturn = toReceived.record
        } else if (currentReturn.version !== input.expectVersion) {
          throw new PlatformError(
            "IDEMPOTENCY_CONFLICT",
            "Return record has been modified by another operator. Please refresh.",
            409,
            {
              entityId: input.returnId,
              expectedVersion: input.expectVersion,
              actualVersion: currentReturn.version,
            }
          )
        }

        // Step 2: Normalize refund amount & enforce P-07 cumulative cap
        const currency = currentPayment.currency
        const requestedAmount = normalizeMajorCurrencyAmount(
          input.refundAmount ?? receivedReturn.estimatedRefundAmount,
          currency
        )
        if (requestedAmount <= 0) {
          throw new PlatformError(
            "PAYMENT_FAILED",
            "Refund amount must be positive.",
            400
          )
        }

        const refundRecordId =
          receivedReturn.refundRecordId ?? `ref_${receivedReturn.id}`
        let refundRecord = this.refunds.get(refundRecordId)

        if (!refundRecord) {
          const projectedTotal = normalizeMajorCurrencyAmount(
            currentPayment.refundedAmount + requestedAmount,
            currency
          )
          if (projectedTotal > currentPayment.capturedAmount) {
            throw new PlatformError(
              "PAYMENT_FAILED",
              `Cumulative refund (${projectedTotal} ${currency}) exceeds captured payment (${currentPayment.capturedAmount} ${currency}).`,
              409,
              {
                reason: "REFUND_EXCEEDS_CAPTURED",
                capturedAmount: currentPayment.capturedAmount,
                alreadyRefunded: currentPayment.refundedAmount,
                requestedAmount,
              }
            )
          }

          refundRecord = {
            id: refundRecordId,
            orderId: receivedReturn.orderId,
            returnId: receivedReturn.id,
            paymentRecordId: currentPayment.id,
            provider: currentPayment.provider,
            currency,
            amount: requestedAmount,
            status: "pending",
            version: 1,
          }
          this.refunds.set(refundRecord.id, refundRecord)
          receivedReturn.refundRecordId = refundRecord.id
          this.returns.set(receivedReturn.id, receivedReturn)
        }

        // Move refund record to submitted if pending
        if (refundRecord.status === "pending") {
          const submitted = applyMonotonicTransition(
            this.refunds,
            "refund_record",
            refundRecord.id,
            { from: ["pending"], to: "submitted" }
          )
          if (submitted.record) refundRecord = submitted.record
        }

        // Step 3: Execute original-payment refund via ExternalOperationLedger
        const idempotencyKey = deriveExternalIdempotencyKey({
          type: "payment.refund",
          refundRecordId: refundRecord.id,
        })
        const ext = await this.externalLedger.runExternal(
          {
            opType: "payment.refund",
            entityType: "refund",
            entityId: refundRecord.id,
            idempotencyKey,
            request: {
              paymentRecordId: currentPayment.id,
              providerPaymentId: currentPayment.providerPaymentId,
              refundRecordId: refundRecord.id,
              orderId: receivedReturn.orderId,
              returnId: receivedReturn.id,
              amount: refundRecord.amount,
              currency,
              reason: receivedReturn.reason,
            },
          },
          input.refundAdapter
        )

        if (ext.status !== "succeeded" || !ext.providerRef) {
          if (ext.status === "failed") {
            applyMonotonicTransition(
              this.refunds,
              "refund_record",
              refundRecord.id,
              { to: "failed" }
            )
          }
          throw new PlatformError(
            "PAYMENT_FAILED",
            `Original-payment refund did not complete (status=${ext.status}). Retry with the same return to verify via provider lookup.`,
            502,
            {
              refundRecordId: refundRecord.id,
              externalStatus: ext.status,
              requiresManualReview: ext.requiresManualReview,
            }
          )
        }

        // Step 4: Finalize refund_record, payment_record, return_request, and enqueue Outbox email
        const succeededRefund = applyMonotonicTransition(
          this.refunds,
          "refund_record",
          refundRecord.id,
          {
            to: "succeeded",
            patch: { providerRefundId: ext.providerRef },
          }
        )
        const finalRefund = succeededRefund.record ?? refundRecord

        const newRefundedTotal = normalizeMajorCurrencyAmount(
          currentPayment.refundedAmount + finalRefund.amount,
          currency
        )
        const nextPaymentStatus: PaymentLedgerStatus =
          newRefundedTotal >= currentPayment.capturedAmount
            ? "refunded"
            : "partially_refunded"
        const updatedPaymentRes = applyMonotonicTransition(
          this.payments,
          "payment_record",
          currentPayment.id,
          {
            to: nextPaymentStatus,
            patch: { refundedAmount: newRefundedTotal },
          }
        )
        const finalPayment = updatedPaymentRes.record ?? currentPayment

        const completedReturnRes = applyMonotonicTransition(
          this.returns,
          "return_request",
          receivedReturn.id,
          {
            from: ["received"],
            to: "completed",
            patch: {
              refundedAmount: finalRefund.amount,
              providerRefundRef: ext.providerRef,
              updatedAt: nowIso,
            },
          }
        )
        const finalReturn = completedReturnRes.record ?? receivedReturn

        let outboxEnqueued = false
        if (finalReturn.buyerEmail) {
          await this.outbox.enqueue({
            topic: "notification.refund_completed",
            dedupeKey: `refund_completed:${finalReturn.id}:${finalReturn.locale}`,
            payload: {
              orderId: finalReturn.orderId,
              returnId: finalReturn.id,
              refundRecordId: finalRefund.id,
              providerRefundRef: ext.providerRef,
              amount: finalRefund.amount,
              currency,
              email: finalReturn.buyerEmail,
              locale: finalReturn.locale,
            },
          })
          outboxEnqueued = true
        }

        return {
          returnRequest: { ...finalReturn },
          refundRecord: { ...finalRefund },
          paymentRecord: { ...finalPayment },
          reusedExternalRefund: ext.reused,
          outboxEnqueued,
        }
      },
      { ownerId }
    )
  }
}
