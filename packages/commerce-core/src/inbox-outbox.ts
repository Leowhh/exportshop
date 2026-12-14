import crypto from "node:crypto"
import { PlatformError } from "./errors.js"
import { canonicalizeJson } from "./idempotency.js"
import { BusinessLockManager } from "./locks.js"

/**
 * Webhook backoff schedule (idempotency-design.md Section 4.2):
 * 1m -> 5m -> 30m -> 2h -> 6h (then every 6h); mark dead after 48h.
 */
export const WEBHOOK_BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600] as const
export const WEBHOOK_DEAD_THRESHOLD_MS = 48 * 3_600_000
export const OUTBOX_ZOMBIE_SENDING_MS = 5 * 60_000

export interface QueueScheduleOptions {
  singletonKey: string
  startAfterSeconds?: number
  expireInSeconds?: number
}

export interface QueueScheduler {
  enqueue(
    queueName: string,
    payload: Record<string, unknown>,
    options: QueueScheduleOptions
  ): Promise<string | null>
}

export interface PgBossLike {
  send(
    name: string,
    data: object,
    options?: {
      singletonKey?: string
      startAfter?: number
      expireInSeconds?: number
    }
  ): Promise<string | null>
}

/**
 * Production adapter delegating SKIP LOCKED worker concurrency, delayed retries,
 * and 5-minute zombie task expiration to PostgreSQL-backed `pg-boss` (Decision T-06).
 */
export class PgBossQueueScheduler implements QueueScheduler {
  constructor(private readonly boss: PgBossLike) {}

  async enqueue(
    queueName: string,
    payload: Record<string, unknown>,
    options: QueueScheduleOptions
  ): Promise<string | null> {
    return this.boss.send(queueName, payload, {
      singletonKey: options.singletonKey,
      startAfter: options.startAfterSeconds ?? 0,
      expireInSeconds: options.expireInSeconds ?? 300,
    })
  }
}

export class InMemoryQueueScheduler implements QueueScheduler {
  public readonly scheduledJobs: Array<{
    id: string
    queueName: string
    payload: Record<string, unknown>
    options: QueueScheduleOptions
  }> = []
  private readonly activeSingletonKeys = new Set<string>()

  async enqueue(
    queueName: string,
    payload: Record<string, unknown>,
    options: QueueScheduleOptions
  ): Promise<string | null> {
    const sk = `${queueName}::${options.singletonKey}`
    if (this.activeSingletonKeys.has(sk) && !options.startAfterSeconds) {
      return null
    }
    this.activeSingletonKeys.add(sk)
    const id = `job_${crypto.randomUUID()}`
    this.scheduledJobs.push({ id, queueName, payload, options })
    return id
  }
}

export type WebhookInboxStatus =
  | "received"
  | "processed"
  | "deferred"
  | "ignored"
  | "dead"

export interface WebhookInboxRecord {
  id: string
  provider: string
  eventId: string
  eventType: string
  resourceRef: string | null
  payload: Record<string, unknown>
  status: WebhookInboxStatus
  attempts: number
  nextRetryAt: number | null
  lastError: string | null
  receivedAt: number
  processedAt: number | null
}

export type WebhookProcessDecision =
  | { outcome: "processed" }
  | { outcome: "ignored" }
  | { outcome: "defer"; reason: string }

export class WebhookInboxService {
  private readonly recordsById = new Map<string, WebhookInboxRecord>()
  private readonly uniqueProviderEvent = new Map<string, string>()
  private readonly publishFailed = new Set<string>()
  private readonly scheduledAttempts = new Map<string, number>()
  private readonly initialPublishes = new Map<string, Promise<void>>()

  constructor(
    private readonly queue: QueueScheduler = new InMemoryQueueScheduler(),
    private readonly locks: BusinessLockManager = new BusinessLockManager(),
    private readonly onDeadLetterAlert?: (record: WebhookInboxRecord) => void
  ) {}

  private uniqueKey(provider: string, eventId: string): string {
    return `${provider.trim().toLowerCase()}::${eventId}`
  }

  public computeWebhookBackoffSeconds(attempts: number): number {
    const idx = Math.max(0, Math.min(attempts - 1, WEBHOOK_BACKOFF_SECONDS.length - 1))
    return WEBHOOK_BACKOFF_SECONDS[idx]!
  }

  private async scheduleProcessing(
    record: WebhookInboxRecord,
    options: {
      startAfterSeconds?: number
      force?: boolean
      attempt?: number
      phase?: "initial" | "attempt"
      assertCurrent?: () => Promise<void>
      shouldCommit?: () => boolean
    } = {}
  ): Promise<void> {
    const phase = options.phase ?? (record.status === "received" ? "initial" : "attempt")
    const attempt = options.attempt ?? (phase === "initial" ? 0 : record.attempts)
    if (
      !options.force &&
      !this.publishFailed.has(record.id) &&
      this.scheduledAttempts.get(record.id) === attempt
    ) {
      return
    }
    await options.assertCurrent?.()
    await this.queue.enqueue(
      "platform.webhook.process",
      { inboxId: record.id, provider: record.provider, eventId: record.eventId },
      {
        singletonKey: `webhook:${record.provider}:${record.eventId}:${
          phase === "initial" ? "initial" : `attempt:${attempt}`
        }`,
        startAfterSeconds: options.startAfterSeconds ?? 0,
        expireInSeconds: 300,
      }
    )
    await options.assertCurrent?.()
    if (options.shouldCommit && !options.shouldCommit()) return
    this.publishFailed.delete(record.id)
    this.scheduledAttempts.set(record.id, attempt)
  }

  /** Re-schedule a deferred/retry record after a failed publish. */
  async ensureScheduled(inboxId: string): Promise<boolean> {
    const record = this.recordsById.get(inboxId)
    if (!record || ["processed", "ignored", "dead"].includes(record.status)) {
      return false
    }
    if (!this.publishFailed.has(inboxId)) return false
    return this.locks.withLocks(
      [`job:webhook-inbox:${inboxId}`],
      async ({ assertCurrent }) => {
        if (
          ["processed", "ignored", "dead"].includes(record.status) ||
          !this.publishFailed.has(inboxId)
        ) {
          return false
        }
        const delay = record.nextRetryAt
          ? Math.max(0, Math.ceil((record.nextRetryAt - Date.now()) / 1000))
          : 0
        await this.scheduleProcessing(record, {
          startAfterSeconds: delay,
          force: true,
          assertCurrent,
        })
        await assertCurrent()
        return true
      },
      { ownerId: `webhook-schedule:${inboxId}` }
    )
  }

  /**
   * Synchronous webhook gateway entry (`POST /hooks/platform/{provider}`):
   * 1. Verifies signature (401 on failure, never stored)
   * 2. Deduplicates on `(provider, event_id)` (always returns 200 even on duplicate P-01)
   * 3. Schedules async processing via `pg-boss`
   */
  async receiveWebhook(input: {
    provider: string
    rawBody: string
    signatureValid: boolean
    eventId?: string | null
    eventType: string
    resourceRef?: string | null
    payload: Record<string, unknown>
    now?: number
  }): Promise<{ statusCode: 200; duplicate: boolean; inboxId: string }> {
    if (!input.signatureValid) {
      throw new PlatformError(
        "AUTH_REQUIRED",
        `Invalid webhook signature for provider "${input.provider}".`,
        401
      )
    }

    const provider = input.provider.trim().toLowerCase()
    const eventId =
      input.eventId && input.eventId.trim()
        ? input.eventId.trim()
        : crypto
            .createHash("sha256")
            .update(canonicalizeJson(input.payload))
            .digest("hex")

    const uk = this.uniqueKey(provider, eventId)
    const existingId = this.uniqueProviderEvent.get(uk)
    if (existingId) {
      const pendingPublish = this.initialPublishes.get(existingId)
      if (pendingPublish) {
        try {
          await pendingPublish
        } catch {
          // The first caller receives the enqueue error. A concurrent duplicate
          // was waiting on that same promise and must still attempt compensation.
        }
      }
      await this.ensureScheduled(existingId)
      return { statusCode: 200, duplicate: true, inboxId: existingId }
    }

    const now = input.now ?? Date.now()
    const id = `wh_${crypto.randomUUID()}`
    const record: WebhookInboxRecord = {
      id,
      provider,
      eventId,
      eventType: input.eventType,
      resourceRef: input.resourceRef ?? null,
      payload: input.payload,
      status: "received",
      attempts: 0,
      nextRetryAt: now,
      lastError: null,
      receivedAt: now,
      processedAt: null,
    }

    this.recordsById.set(id, record)
    this.uniqueProviderEvent.set(uk, id)

    const initialPublish = this.scheduleProcessing(record, {
      force: true,
      shouldCommit: () => record.status === "received" && record.attempts === 0,
    })
    this.initialPublishes.set(id, initialPublish)
    try {
      await initialPublish
    } catch (error) {
      if (record.status === "received" && record.attempts === 0) {
        this.publishFailed.add(id)
        record.lastError = error instanceof Error ? error.message : String(error)
      }
      throw error
    } finally {
      this.initialPublishes.delete(id)
    }

    return { statusCode: 200, duplicate: false, inboxId: id }
  }

  getRecord(inboxId: string): WebhookInboxRecord | undefined {
    const found = this.recordsById.get(inboxId)
    return found ? { ...found } : undefined
  }

  /**
   * Asynchronous processor invoked by `pg-boss` worker:
   * - Serializes per resource_ref (`payment:{resourceRef}`)
   * - Supports out-of-order reconciliation / missing order deferral (`P-02`, `P-09`)
   * - Escalates to `dead` after 48h window
   */
  async processInboxRecord(
    inboxId: string,
    handler: (record: WebhookInboxRecord) => Promise<WebhookProcessDecision>,
    now = Date.now()
  ): Promise<WebhookInboxRecord> {
    const record = this.recordsById.get(inboxId)
    if (!record) {
      throw new Error(`Webhook inbox record "${inboxId}" not found.`)
    }
    const lockKeys = [
      `job:webhook-inbox:${record.id}`,
      ...(record.resourceRef ? [`payment:${record.resourceRef}`] : []),
    ]
    const run = async ({ assertCurrent }: { assertCurrent: () => Promise<void> }) => {
      await assertCurrent()
      // Re-check after waiting: a concurrent delivery may already have reached
      // a terminal state, and must not be rolled back by this invocation.
      if (
        record.status === "processed" ||
        record.status === "ignored" ||
        record.status === "dead"
      ) {
        return { ...record }
      }
      if (
        record.status === "deferred" &&
        record.nextRetryAt !== null &&
        record.nextRetryAt > now
      ) {
        return { ...record }
      }
      record.attempts += 1
      const attempt = record.attempts
      let decision: WebhookProcessDecision
      let handlerError: unknown = null
      try {
        decision = await handler({ ...record })
      } catch (error) {
        handlerError = error
        // A transient processor failure must also become an inspectable retry
        // state; otherwise the record remains "received" forever in memory.
        decision = {
          outcome: "defer",
          reason: error instanceof Error ? error.message : String(error),
        }
      }

      // A stale lease must never commit over a newer execution. Check both
      // before mutating and before acknowledging a terminal/deferred result.
      await assertCurrent()

      if (decision.outcome === "processed") {
        record.status = "processed"
        record.processedAt = now
        record.nextRetryAt = null
        record.lastError = null
        return { ...record }
      }

      if (decision.outcome === "ignored") {
        record.status = "ignored"
        record.processedAt = now
        record.nextRetryAt = null
        record.lastError = null
        return { ...record }
      }

      // Deferred (out-of-order P-02 or record not yet committed P-09)
      const processingReason = decision.reason
      record.lastError = processingReason
      if (now - record.receivedAt >= WEBHOOK_DEAD_THRESHOLD_MS) {
        record.status = "dead"
        record.nextRetryAt = null
        this.onDeadLetterAlert?.({ ...record })
        return { ...record }
      }

      const backoffSec = this.computeWebhookBackoffSeconds(attempt)
      record.status = "deferred"
      record.nextRetryAt = now + backoffSec * 1000

      try {
        await this.scheduleProcessing(record, {
          startAfterSeconds: backoffSec,
          attempt,
          phase: "attempt",
          assertCurrent,
        })
        // The queue may resolve after this lease expired even when its own
        // enqueue succeeded. Never let that stale publish clear newer state.
        await assertCurrent()
      } catch (scheduleError) {
        await assertCurrent()
        this.publishFailed.add(record.id)
        const scheduleMessage = scheduleError instanceof Error
          ? scheduleError.message
          : String(scheduleError)
        record.lastError = `${processingReason}; retry scheduling failed: ${scheduleMessage}`
        throw new AggregateError(
          [handlerError ?? new Error(processingReason), scheduleError],
          `Webhook processing deferred: ${processingReason}; retry scheduling failed: ${scheduleMessage}`
        )
      }

      return { ...record }
    }

    return this.locks.withLocks(lockKeys, run, {
      ownerId: `webhook:${record.provider}:${record.eventId}`,
    })
  }
}

export type OutboxStatus = "pending" | "sending" | "sent" | "voided" | "dead"

export interface OutboxMessageRecord {
  id: string
  topic: string
  dedupeKey: string
  payload: Record<string, unknown>
  status: OutboxStatus
  attempts: number
  sendingStartedAt: number | null
  nextRetryAt: number
  lastError: string | null
  createdAt: number
  sentAt: number | null
}

export class OutboxService {
  private readonly messagesById = new Map<string, OutboxMessageRecord>()
  private readonly uniqueTopicDedupe = new Map<string, string>()
  private readonly publishFailed = new Set<string>()
  private readonly locks = new BusinessLockManager()

  constructor(
    private readonly queue: QueueScheduler = new InMemoryQueueScheduler(),
    private readonly maxAttempts = 8,
    private readonly onDeadLetterAlert?: (msg: OutboxMessageRecord) => void
  ) {}

  private uniqueKey(topic: string, dedupeKey: string): string {
    return `${topic.trim()}::${dedupeKey.trim()}`
  }

  /**
   * Enqueues an external side-effect (email, tracking registration, Chatwoot sync,
   * dropship push, restock alert) deduplicated by `UNIQUE(topic, dedupe_key)` (O-06, N-03).
   */
  async enqueue(input: {
    topic: string
    dedupeKey: string
    payload: Record<string, unknown>
    now?: number
  }): Promise<{ message: OutboxMessageRecord; deduplicated: boolean }> {
    const uk = this.uniqueKey(input.topic, input.dedupeKey)
    const existingId = this.uniqueTopicDedupe.get(uk)
    if (existingId) {
      const existing = this.messagesById.get(existingId)!
      return { message: { ...existing }, deduplicated: true }
    }

    const now = input.now ?? Date.now()
    const id = `outbox_${crypto.randomUUID()}`
    const record: OutboxMessageRecord = {
      id,
      topic: input.topic.trim(),
      dedupeKey: input.dedupeKey.trim(),
      payload: input.payload,
      status: "pending",
      attempts: 0,
      sendingStartedAt: null,
      nextRetryAt: now,
      lastError: null,
      createdAt: now,
      sentAt: null,
    }

    this.messagesById.set(id, record)
    this.uniqueTopicDedupe.set(uk, id)

    try {
      await this.queue.enqueue(
        "platform.outbox.deliver",
        { messageId: id, topic: record.topic },
        {
          singletonKey: `outbox:${record.topic}:${record.dedupeKey}`,
          expireInSeconds: 300,
        }
      )
      // A worker may already have retried and recorded a later publish
      // failure. This older initial publish must not clear that marker.
      if (record.status === "pending" && record.attempts === 0) {
        this.publishFailed.delete(id)
      }
    } catch (error) {
      if (record.status === "pending" && record.attempts === 0) {
        this.publishFailed.add(id)
        record.lastError = error instanceof Error ? error.message : String(error)
      }
      throw error
    }

    return { message: { ...record }, deduplicated: false }
  }

  /**
   * Re-schedules a pending message after the initial queue publish failed.
   * Returns false when no publish compensation is needed.
   */
  async ensureScheduled(messageId: string, now = Date.now()): Promise<boolean> {
    const record = this.messagesById.get(messageId)
    if (!record || record.status !== "pending" || !this.publishFailed.has(messageId)) {
      return false
    }
    return this.locks.withLocks(
      [`job:outbox-message:${messageId}`],
      async ({ assertCurrent }) => {
        if (record.status !== "pending" || !this.publishFailed.has(messageId)) {
          return false
        }
        const delaySeconds = Math.max(0, Math.ceil((record.nextRetryAt - now) / 1000))
        await assertCurrent()
        await this.queue.enqueue(
          "platform.outbox.deliver",
          { messageId: record.id, topic: record.topic },
          {
            singletonKey: record.attempts > 0
              ? `outbox:${record.id}:attempt:${record.attempts}`
              : `outbox:${record.topic}:${record.dedupeKey}`,
            startAfterSeconds: delaySeconds,
            expireInSeconds: 300,
          }
        )
        await assertCurrent()
        this.publishFailed.delete(messageId)
        return true
      },
      { ownerId: `outbox-schedule:${messageId}` }
    )
  }

  findByDedupeKey(topic: string, dedupeKey: string): OutboxMessageRecord | undefined {
    const id = this.uniqueTopicDedupe.get(this.uniqueKey(topic, dedupeKey))
    const record = id ? this.messagesById.get(id) : undefined
    return record ? { ...record } : undefined
  }

  /**
   * Workflow rollback compensation step (idempotency-design.md Section 6.1):
   * voids an unsent outbox message if a later workflow step fails and rolls back.
   */
  async voidMessage(messageId: string): Promise<boolean> {
    const record = this.messagesById.get(messageId)
    if (!record || record.status === "sent") return false
    // Cancellation is a deliberate state marker, not a competing lease owner.
    // An in-flight sender rechecks this before writing sent/retry/dead.
    record.status = "voided"
    record.sendingStartedAt = null
    this.publishFailed.delete(messageId)
    return true
  }

  getMessage(messageId: string): OutboxMessageRecord | undefined {
    const found = this.messagesById.get(messageId)
    return found ? { ...found } : undefined
  }

  listMessages(): OutboxMessageRecord[] {
    return [...this.messagesById.values()].map((record) => ({ ...record }))
  }

  /**
   * Recovers messages stuck in `sending` for > 5 minutes due to worker crash (Section 6.2).
   */
  recoverStuckSending(now = Date.now()): number {
    let recovered = 0
    for (const rec of this.messagesById.values()) {
      if (
        rec.status === "sending" &&
        rec.sendingStartedAt !== null &&
        now - rec.sendingStartedAt > OUTBOX_ZOMBIE_SENDING_MS
      ) {
        rec.status = "pending"
        rec.sendingStartedAt = null
        recovered += 1
      }
    }
    return recovered
  }

  async deliverMessage(
    messageId: string,
    dispatcher: (
      msg: OutboxMessageRecord,
      ctx: { downstreamIdempotencyKey: string }
    ) => Promise<void>,
    now = Date.now()
  ): Promise<OutboxMessageRecord> {
    const record = this.messagesById.get(messageId)
    if (!record) {
      throw new Error(`Outbox message "${messageId}" not found.`)
    }
    if (
      record.status === "sent" ||
      record.status === "voided" ||
      record.status === "dead"
    ) {
      return { ...record }
    }

    return this.locks.withLocks([`job:outbox-message:${messageId}`], async ({ assertCurrent }) => {
      await assertCurrent()
      if (
        record.status === "sent" ||
        record.status === "voided" ||
        record.status === "dead"
      ) {
        return { ...record }
      }
      if (record.status === "pending" && record.nextRetryAt > now) {
        return { ...record }
      }

      record.status = "sending"
      record.sendingStartedAt = now
      record.attempts += 1
      const attempt = record.attempts

      try {
        await dispatcher({ ...record }, { downstreamIdempotencyKey: record.id })
        await assertCurrent()
        const statusAfterDispatch = this.messagesById.get(messageId)?.status
        if (statusAfterDispatch === "voided") {
          return { ...this.messagesById.get(messageId)! }
        }
        record.status = "sent"
        record.sentAt = Date.now()
        record.sendingStartedAt = null
        record.lastError = null
        this.publishFailed.delete(messageId)
        return { ...record }
      } catch (err) {
        // A stale sender cannot overwrite the successor's sent/pending state.
        await assertCurrent()
        if (this.messagesById.get(messageId)?.status === "voided") {
          return { ...this.messagesById.get(messageId)! }
        }
        record.sendingStartedAt = null
        record.lastError = err instanceof Error ? err.message : String(err)

        if (attempt >= this.maxAttempts) {
          record.status = "dead"
          this.onDeadLetterAlert?.({ ...record })
          return { ...record }
        }

        const backoffSec = Math.min(3600, 15 * 2 ** (attempt - 1))
        record.status = "pending"
        record.nextRetryAt = now + backoffSec * 1000

        try {
          await assertCurrent()
          await this.queue.enqueue(
            "platform.outbox.deliver",
            { messageId: record.id, topic: record.topic },
            {
              singletonKey: `outbox:${record.id}:attempt:${attempt}`,
              startAfterSeconds: backoffSec,
              expireInSeconds: 300,
            }
          )
          await assertCurrent()
          this.publishFailed.delete(messageId)
        } catch (publishError) {
          await assertCurrent()
          this.publishFailed.add(messageId)
          if (publishError !== err) {
            throw new AggregateError(
              [err, publishError],
              `Outbox delivery failed: ${err instanceof Error ? err.message : String(err)}; retry scheduling failed: ${publishError instanceof Error ? publishError.message : String(publishError)}`
            )
          }
          throw publishError
        }

        return { ...record }
      }
    }, { ownerId: `outbox:${messageId}` })
  }
}
