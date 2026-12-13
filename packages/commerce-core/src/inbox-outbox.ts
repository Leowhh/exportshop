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

    await this.queue.enqueue(
      "platform.webhook.process",
      { inboxId: id, provider, eventId },
      { singletonKey: `webhook:${provider}:${eventId}`, expireInSeconds: 300 }
    )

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
    if (
      record.status === "processed" ||
      record.status === "ignored" ||
      record.status === "dead"
    ) {
      return { ...record }
    }

    const lockKeys = record.resourceRef ? [`payment:${record.resourceRef}`] : []
    const run = async () => {
      record.attempts += 1
      const decision = await handler({ ...record })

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
      record.lastError = decision.reason
      if (now - record.receivedAt >= WEBHOOK_DEAD_THRESHOLD_MS) {
        record.status = "dead"
        record.nextRetryAt = null
        this.onDeadLetterAlert?.({ ...record })
        return { ...record }
      }

      const backoffSec = this.computeWebhookBackoffSeconds(record.attempts)
      record.status = "deferred"
      record.nextRetryAt = now + backoffSec * 1000

      await this.queue.enqueue(
        "platform.webhook.process",
        { inboxId: record.id, provider: record.provider, eventId: record.eventId },
        {
          singletonKey: `webhook:${record.provider}:${record.eventId}:attempt:${record.attempts}`,
          startAfterSeconds: backoffSec,
          expireInSeconds: 300,
        }
      )

      return { ...record }
    }

    if (lockKeys.length > 0) {
      return this.locks.withLocks(lockKeys, run, {
        ownerId: `webhook:${record.provider}:${record.eventId}`,
      })
    }
    return run()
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

    await this.queue.enqueue(
      "platform.outbox.deliver",
      { messageId: id, topic: record.topic },
      {
        singletonKey: `outbox:${record.topic}:${record.dedupeKey}`,
        expireInSeconds: 300,
      }
    )

    return { message: { ...record }, deduplicated: false }
  }

  /**
   * Workflow rollback compensation step (idempotency-design.md Section 6.1):
   * voids an unsent outbox message if a later workflow step fails and rolls back.
   */
  async voidMessage(messageId: string): Promise<boolean> {
    const record = this.messagesById.get(messageId)
    if (!record || record.status === "sent") return false
    record.status = "voided"
    return true
  }

  getMessage(messageId: string): OutboxMessageRecord | undefined {
    const found = this.messagesById.get(messageId)
    return found ? { ...found } : undefined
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

    record.status = "sending"
    record.sendingStartedAt = now
    record.attempts += 1

    try {
      await dispatcher({ ...record }, { downstreamIdempotencyKey: record.id })
      record.status = "sent"
      record.sentAt = Date.now()
      record.sendingStartedAt = null
      record.lastError = null
      return { ...record }
    } catch (err) {
      record.sendingStartedAt = null
      record.lastError = err instanceof Error ? err.message : String(err)

      if (record.attempts >= this.maxAttempts) {
        record.status = "dead"
        this.onDeadLetterAlert?.({ ...record })
        return { ...record }
      }

      const backoffSec = Math.min(3600, 15 * 2 ** (record.attempts - 1))
      record.status = "pending"
      record.nextRetryAt = now + backoffSec * 1000

      await this.queue.enqueue(
        "platform.outbox.deliver",
        { messageId: record.id, topic: record.topic },
        {
          singletonKey: `outbox:${record.id}:attempt:${record.attempts}`,
          startAfterSeconds: backoffSec,
          expireInSeconds: 300,
        }
      )

      return { ...record }
    }
  }
}
