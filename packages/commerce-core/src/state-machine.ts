import { PlatformError } from "./errors.js"

/**
 * Monotonic State Machine definitions & Optimistic Locking transition helper
 * for the 8 core platform entities (idempotency-design.md Section 8).
 */

export type EntityMachineType =
  | "payment_record"
  | "order_platform_status"
  | "shipment_package"
  | "return_request"
  | "refund_record"
  | "waitlist_entry"
  | "inquiry_lead"
  | "compliance_request"

export const MONOTONIC_TRANSITIONS: Record<
  EntityMachineType,
  Readonly<Record<string, readonly string[]>>
> = {
  payment_record: {
    pending: ["authorized", "captured", "canceled", "failed"],
    authorized: ["captured", "canceled"],
    captured: ["partially_refunded", "refunded"],
    partially_refunded: ["partially_refunded", "refunded"],
    refunded: [],
    canceled: [],
    failed: [],
  },
  order_platform_status: {
    pending: ["confirmed", "payment_received_pending_review", "canceled"],
    payment_received_pending_review: ["confirmed", "refunded", "canceled"],
    confirmed: ["partially_fulfilled", "fulfilled", "canceled"],
    partially_fulfilled: ["fulfilled"],
    fulfilled: ["completed"],
    completed: [],
    refunded: [],
    canceled: [],
  },
  shipment_package: {
    pending: ["label_created", "shipped", "canceled"],
    label_created: ["shipped", "canceled"],
    shipped: ["in_transit", "delivered"],
    in_transit: ["delivered"],
    delivered: [],
    canceled: [],
  },
  return_request: {
    requested: ["approved", "rejected", "canceled"],
    approved: ["return_in_transit", "received", "canceled"],
    return_in_transit: ["received"],
    received: ["completed"],
    completed: [],
    rejected: [],
    canceled: [],
  },
  refund_record: {
    pending: ["submitted", "failed"],
    submitted: ["succeeded", "failed"],
    succeeded: [],
    failed: [],
  },
  waitlist_entry: {
    pending: ["notified"],
    notified: [],
  },
  inquiry_lead: {
    new: ["following_up", "converted", "closed"],
    following_up: ["converted", "closed"],
    converted: [],
    closed: [],
  },
  compliance_request: {
    pending: ["processing"],
    processing: ["completed", "failed"],
    completed: [],
    failed: [],
  },
}

export interface VersionedStatefulRecord {
  id: string
  status: string
  version: number
}

export interface StateTransitionResult<T extends VersionedStatefulRecord> {
  ok: boolean
  alreadyInTarget: boolean
  reason?: "NOT_FOUND" | "VERSION_CONFLICT" | "INVALID_TRANSITION"
  record?: T
}

export function isAllowedTransition(
  machine: EntityMachineType,
  fromStatus: string,
  toStatus: string
): boolean {
  if (fromStatus === toStatus) return true
  const allowedTargets = MONOTONIC_TRANSITIONS[machine]?.[fromStatus]
  if (!allowedTargets) return false
  return allowedTargets.includes(toStatus)
}

/**
 * Atomic conditional state transition with optimistic concurrency (`expectVersion`).
 * - Already in `to` status (and version matches if specified) -> idempotent success.
 * - Version mismatch (A-02) -> throws 409 conflict prompting operator refresh.
 * - Backward / disallowed transition (P-02) -> returns `{ ok: false, reason: "INVALID_TRANSITION" }`.
 */
export function applyMonotonicTransition<T extends VersionedStatefulRecord>(
  store: Map<string, T>,
  machine: EntityMachineType,
  id: string,
  options: {
    from?: readonly string[]
    to: string
    expectVersion?: number
    patch?: Partial<Omit<T, "id" | "status" | "version">>
  }
): StateTransitionResult<T> {
  const current = store.get(id)
  if (!current) {
    return { ok: false, alreadyInTarget: false, reason: "NOT_FOUND" }
  }

  if (
    options.expectVersion !== undefined &&
    current.version !== options.expectVersion
  ) {
    throw new PlatformError(
      "IDEMPOTENCY_CONFLICT",
      "Record has been modified by another user or process. Please refresh and try again.",
      409,
      {
        entityId: id,
        expectedVersion: options.expectVersion,
        actualVersion: current.version,
      }
    )
  }

  // Idempotent no-op when already in target state
  if (current.status === options.to) {
    return { ok: true, alreadyInTarget: true, record: current }
  }

  const fromAllowedByCaller =
    !options.from || options.from.includes(current.status)
  const fromAllowedByMachine = isAllowedTransition(
    machine,
    current.status,
    options.to
  )

  if (!fromAllowedByCaller || !fromAllowedByMachine) {
    return {
      ok: false,
      alreadyInTarget: false,
      reason: "INVALID_TRANSITION",
      record: current,
    }
  }

  const updated: T = {
    ...current,
    ...(options.patch ?? {}),
    status: options.to,
    version: current.version + 1,
  }
  store.set(id, updated)

  return {
    ok: true,
    alreadyInTarget: false,
    record: updated,
  }
}
