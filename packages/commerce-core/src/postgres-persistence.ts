import crypto from "node:crypto"
import { OUTBOX_ZOMBIE_SENDING_MS } from "./inbox-outbox.js"
import type {
  OutboxMessageRecord,
  OutboxStatus,
  WebhookInboxRecord,
  WebhookInboxStatus,
} from "./inbox-outbox.js"

export interface PgQueryResult<T extends Record<string, unknown> = Record<string, unknown>> {
  rows: T[]
  rowCount: number | null
}

export interface PgQueryable {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[]
  ): Promise<PgQueryResult<T>>
}

interface WebhookInboxRow extends Record<string, unknown> {
  id: string
  provider: string
  event_id: string
  event_type: string
  resource_ref: string | null
  payload: Record<string, unknown>
  status: WebhookInboxStatus
  attempts: number
  next_retry_at: Date | string | null
  last_error: string | null
  received_at: Date | string
  processed_at: Date | string | null
}

interface OutboxMessageRow extends Record<string, unknown> {
  id: string
  topic: string
  dedupe_key: string
  payload: Record<string, unknown>
  status: OutboxStatus
  attempts: number
  next_retry_at: Date | string
  last_error: string | null
  created_at: Date | string
  sent_at: Date | string | null
}

function toTimestamp(val: Date | string | null | undefined): number | null {
  if (val === null || val === undefined) return null
  if (val instanceof Date) return val.getTime()
  const parsed = Date.parse(val)
  return Number.isFinite(parsed) ? parsed : null
}

function mapWebhookRow(row: WebhookInboxRow): WebhookInboxRecord {
  return {
    id: row.id,
    provider: row.provider,
    eventId: row.event_id,
    eventType: row.event_type,
    resourceRef: row.resource_ref,
    payload: row.payload,
    status: row.status,
    attempts: Number(row.attempts),
    nextRetryAt: toTimestamp(row.next_retry_at),
    lastError: row.last_error,
    receivedAt: toTimestamp(row.received_at) ?? Date.now(),
    processedAt: toTimestamp(row.processed_at),
  }
}

function mapOutboxRow(row: OutboxMessageRow): OutboxMessageRecord {
  return {
    id: row.id,
    topic: row.topic,
    dedupeKey: row.dedupe_key,
    payload: row.payload,
    status: row.status,
    attempts: Number(row.attempts),
    sendingStartedAt: null,
    nextRetryAt: toTimestamp(row.next_retry_at) ?? Date.now(),
    lastError: row.last_error,
    createdAt: toTimestamp(row.created_at) ?? Date.now(),
    sentAt: toTimestamp(row.sent_at),
  }
}

/**
 * PostgreSQL repository for `webhook_inbox` using `ON CONFLICT (provider, event_id) DO NOTHING`
 * and `FOR UPDATE SKIP LOCKED` for multi-instance worker claims.
 */
export class PgWebhookInboxRepository {
  constructor(private readonly db: PgQueryable) {}

  async insertOrGetDuplicate(input: {
    provider: string
    eventId: string
    eventType: string
    resourceRef?: string | null
    payload: Record<string, unknown>
    now?: number
  }): Promise<{ record: WebhookInboxRecord; duplicate: boolean }> {
    const provider = input.provider.trim().toLowerCase()
    const eventId = input.eventId.trim()
    const id = `wh_${crypto.randomUUID()}`
    const nowDate = new Date(input.now ?? Date.now())

    const inserted = await this.db.query<WebhookInboxRow>(
      `INSERT INTO webhook_inbox (
         id, provider, event_id, event_type, resource_ref, payload, status, attempts, next_retry_at, received_at
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'received', 0, $7, $7)
       ON CONFLICT (provider, event_id) DO NOTHING
       RETURNING *`,
      [
        id,
        provider,
        eventId,
        input.eventType,
        input.resourceRef ?? null,
        JSON.stringify(input.payload),
        nowDate.toISOString(),
      ]
    )

    if (inserted.rows[0]) {
      return { record: mapWebhookRow(inserted.rows[0]), duplicate: false }
    }

    const existing = await this.db.query<WebhookInboxRow>(
      `SELECT * FROM webhook_inbox WHERE provider = $1 AND event_id = $2 LIMIT 1`,
      [provider, eventId]
    )
    if (!existing.rows[0]) {
      throw new Error(
        `Webhook inbox unique conflict occurred for ${provider}:${eventId} but record could not be read.`
      )
    }
    return { record: mapWebhookRow(existing.rows[0]), duplicate: true }
  }

  async findById(id: string): Promise<WebhookInboxRecord | null> {
    const res = await this.db.query<WebhookInboxRow>(
      `SELECT * FROM webhook_inbox WHERE id = $1 LIMIT 1`,
      [id]
    )
    return res.rows[0] ? mapWebhookRow(res.rows[0]) : null
  }

  async claimDueBatch(limit = 20, now = Date.now()): Promise<WebhookInboxRecord[]> {
    const res = await this.db.query<WebhookInboxRow>(
      `SELECT * FROM webhook_inbox
       WHERE status IN ('received', 'deferred')
         AND (next_retry_at IS NULL OR next_retry_at <= $1)
       ORDER BY received_at ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED`,
      [new Date(now).toISOString(), limit]
    )
    return res.rows.map(mapWebhookRow)
  }

  async markTerminal(
    id: string,
    status: "processed" | "ignored" | "dead",
    options: { attempts: number; lastError?: string | null; now?: number }
  ): Promise<boolean> {
    const nowIso = new Date(options.now ?? Date.now()).toISOString()
    const processedAt = status === "dead" ? null : nowIso
    const res = await this.db.query(
      `UPDATE webhook_inbox
       SET status = $2,
           attempts = $3,
           next_retry_at = NULL,
           last_error = $4,
           processed_at = $5
       WHERE id = $1 AND status IN ('received', 'deferred')`,
      [id, status, options.attempts, options.lastError ?? null, processedAt]
    )
    return (res.rowCount ?? 0) > 0
  }

  async markDeferred(
    id: string,
    options: { attempts: number; nextRetryAt: number; lastError: string }
  ): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE webhook_inbox
       SET status = 'deferred',
           attempts = $2,
           next_retry_at = $3,
           last_error = $4
       WHERE id = $1 AND status IN ('received', 'deferred')`,
      [
        id,
        options.attempts,
        new Date(options.nextRetryAt).toISOString(),
        options.lastError,
      ]
    )
    return (res.rowCount ?? 0) > 0
  }
}

/**
 * PostgreSQL repository for `outbox_message` using `ON CONFLICT (topic, dedupe_key) DO NOTHING`
 * and `FOR UPDATE SKIP LOCKED` atomic claiming.
 */
export class PgOutboxRepository {
  constructor(private readonly db: PgQueryable) {}

  async enqueueOrGetExisting(input: {
    topic: string
    dedupeKey: string
    payload: Record<string, unknown>
    now?: number
  }): Promise<{ message: OutboxMessageRecord; deduplicated: boolean }> {
    const topic = input.topic.trim()
    const dedupeKey = input.dedupeKey.trim()
    const id = `outbox_${crypto.randomUUID()}`
    const nowIso = new Date(input.now ?? Date.now()).toISOString()

    const inserted = await this.db.query<OutboxMessageRow>(
      `INSERT INTO outbox_message (
         id, topic, dedupe_key, payload, status, attempts, next_retry_at, created_at
       ) VALUES ($1, $2, $3, $4::jsonb, 'pending', 0, $5, $5)
       ON CONFLICT (topic, dedupe_key) DO NOTHING
       RETURNING *`,
      [id, topic, dedupeKey, JSON.stringify(input.payload), nowIso]
    )

    if (inserted.rows[0]) {
      return { message: mapOutboxRow(inserted.rows[0]), deduplicated: false }
    }

    const existing = await this.db.query<OutboxMessageRow>(
      `SELECT * FROM outbox_message WHERE topic = $1 AND dedupe_key = $2 LIMIT 1`,
      [topic, dedupeKey]
    )
    if (!existing.rows[0]) {
      throw new Error(
        `Outbox unique conflict occurred for ${topic}:${dedupeKey} but message could not be read.`
      )
    }
    return { message: mapOutboxRow(existing.rows[0]), deduplicated: true }
  }

  async claimPendingForSending(
    limit = 20,
    now = Date.now()
  ): Promise<OutboxMessageRecord[]> {
    const nowIso = new Date(now).toISOString()
    const res = await this.db.query<OutboxMessageRow>(
      `WITH claimed AS (
         SELECT id FROM outbox_message
         WHERE status = 'pending' AND next_retry_at <= $1
         ORDER BY created_at ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox_message m
       SET status = 'sending',
           attempts = m.attempts + 1,
           next_retry_at = $3
       FROM claimed
       WHERE m.id = claimed.id
       RETURNING m.*`,
      [
        nowIso,
        limit,
        new Date(now + OUTBOX_ZOMBIE_SENDING_MS).toISOString(),
      ]
    )
    return res.rows.map(mapOutboxRow)
  }

  async markSent(id: string, now = Date.now()): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE outbox_message
       SET status = 'sent', sent_at = $2, last_error = NULL
       WHERE id = $1 AND status = 'sending'`,
      [id, new Date(now).toISOString()]
    )
    return (res.rowCount ?? 0) > 0
  }

  async voidMessage(id: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE outbox_message
       SET status = 'voided'
       WHERE id = $1 AND status IN ('pending', 'sending')`,
      [id]
    )
    return (res.rowCount ?? 0) > 0
  }

  async markRetryOrDead(
    id: string,
    options: { dead: boolean; nextRetryAt: number; lastError: string }
  ): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE outbox_message
       SET status = $2,
           next_retry_at = $3,
           last_error = $4
       WHERE id = $1 AND status = 'sending'`,
      [
        id,
        options.dead ? "dead" : "pending",
        new Date(options.nextRetryAt).toISOString(),
        options.lastError,
      ]
    )
    return (res.rowCount ?? 0) > 0
  }

  async recoverStuckSending(now = Date.now()): Promise<number> {
    const res = await this.db.query(
      `UPDATE outbox_message
       SET status = 'pending'
       WHERE status = 'sending' AND next_retry_at <= $1`,
      [new Date(now).toISOString()]
    )
    return res.rowCount ?? 0
  }
}

export interface PgBossWorkerClient {
  start(): Promise<unknown>
  stop(options?: { graceful?: boolean; timeout?: number }): Promise<void>
  work<T = Record<string, unknown>>(
    name: string,
    options: { batchSize?: number; pollingIntervalSeconds?: number },
    handler: (jobs: Array<{ id: string; data: T }>) => Promise<void>
  ): Promise<string>
}

export interface PgBossWorkerRunnerOptions {
  boss: PgBossWorkerClient
  onWebhookJob: (data: { inboxId: string; provider: string; eventId: string }) => Promise<void>
  onOutboxJob: (data: { messageId: string; topic: string }) => Promise<void>
  batchSize?: number
  pollingIntervalSeconds?: number
}

/**
 * Long-running `pg-boss` worker coordinator for `platform.webhook.process`
 * and `platform.outbox.deliver` queues (Decision T-06).
 */
export class PgBossWorkerRunner {
  private started = false

  constructor(private readonly options: PgBossWorkerRunnerOptions) {}

  async start(): Promise<void> {
    if (this.started) return
    await this.options.boss.start()

    const workerOpts = {
      batchSize: this.options.batchSize ?? 1,
      pollingIntervalSeconds: this.options.pollingIntervalSeconds ?? 2,
    }

    await this.options.boss.work<{
      inboxId: string
      provider: string
      eventId: string
    }>("platform.webhook.process", workerOpts, async (jobs) => {
      for (const job of jobs) {
        await this.options.onWebhookJob(job.data)
      }
    })

    await this.options.boss.work<{
      messageId: string
      topic: string
    }>("platform.outbox.deliver", workerOpts, async (jobs) => {
      for (const job of jobs) {
        await this.options.onOutboxJob(job.data)
      }
    })

    this.started = true
  }

  async stop(): Promise<void> {
    if (!this.started) return
    await this.options.boss.stop({ graceful: true, timeout: 10_000 })
    this.started = false
  }
}
