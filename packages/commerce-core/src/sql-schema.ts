/**
 * PostgreSQL DDL definitions for tenant-isolated commerce-core reliability
 * and domain extension tables (idempotency-design.md Section 2 & PRD Section 5.3).
 */
export const COMMERCE_CORE_SQL_MIGRATION = `
-- 2.1 Request Idempotency Table
CREATE TABLE IF NOT EXISTS idempotency_record (
  id            text PRIMARY KEY,
  scope         text NOT NULL,
  key           text NOT NULL,
  subject       text NOT NULL,
  request_hash  text NOT NULL,
  status        text NOT NULL CHECK (status IN ('processing', 'completed', 'failed_retryable')),
  response_code int,
  response_body jsonb,
  locked_until  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  UNIQUE (scope, subject, key)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_record_expires_at ON idempotency_record (expires_at);

-- 2.2 Webhook Inbox Table
CREATE TABLE IF NOT EXISTS webhook_inbox (
  id            text PRIMARY KEY,
  provider      text NOT NULL,
  event_id      text NOT NULL,
  event_type    text NOT NULL,
  resource_ref  text,
  payload       jsonb NOT NULL,
  status        text NOT NULL CHECK (status IN ('received', 'processed', 'deferred', 'ignored', 'dead')),
  attempts      int  NOT NULL DEFAULT 0,
  next_retry_at timestamptz,
  last_error    text,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  UNIQUE (provider, event_id)
);
CREATE INDEX IF NOT EXISTS idx_webhook_inbox_status_retry ON webhook_inbox (status, next_retry_at);

-- 2.3 External Operation Ledger
CREATE TABLE IF NOT EXISTS external_operation (
  id              text PRIMARY KEY,
  provider        text NOT NULL,
  op_type         text NOT NULL,
  entity_type     text NOT NULL,
  entity_id       text NOT NULL,
  idempotency_key text NOT NULL,
  request         jsonb NOT NULL,
  status          text NOT NULL CHECK (status IN ('pending', 'submitted', 'succeeded', 'failed', 'unknown')),
  provider_ref    text,
  attempts        int  NOT NULL DEFAULT 0,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_external_operation_status_updated ON external_operation (status, updated_at);

-- 2.4 Transactional Outbox Table
CREATE TABLE IF NOT EXISTS outbox_message (
  id            text PRIMARY KEY,
  topic         text NOT NULL,
  dedupe_key    text NOT NULL,
  payload       jsonb NOT NULL,
  status        text NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'voided', 'dead')),
  attempts      int  NOT NULL DEFAULT 0,
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  UNIQUE (topic, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_outbox_message_status_retry ON outbox_message (status, next_retry_at);

-- 2.5 Waitlist Module Table (I-07 & N-07)
CREATE TABLE IF NOT EXISTS waitlist_entry (
  id            text PRIMARY KEY,
  product_id    text NOT NULL,
  variant_id    text NOT NULL,
  email         text NOT NULL,
  locale        text NOT NULL,
  source        text,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'notified')),
  version       int  NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  notified_at   timestamptz,
  UNIQUE (variant_id, email)
);

-- 2.6 Inquiry Lead Module Table (I-06 24h window dedupe)
CREATE TABLE IF NOT EXISTS inquiry_lead (
  id            text PRIMARY KEY,
  product_id    text NOT NULL,
  variant_id    text NOT NULL,
  channel       text NOT NULL,
  contact       text NOT NULL,
  locale        text NOT NULL,
  dedupe_key    text NOT NULL,
  summary_text  text NOT NULL,
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'following_up', 'converted', 'closed')),
  notes         text,
  version       int  NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dedupe_key)
);

-- 2.7 Immutable Order Snapshot Table + Trigger Guard (N-08)
CREATE TABLE IF NOT EXISTS order_snapshot (
  order_id            text PRIMARY KEY,
  cart_id             text NOT NULL UNIQUE,
  locale              text NOT NULL,
  sales_mode_snapshot text NOT NULL,
  channel_ref         text,
  currency_code       text NOT NULL,
  total_amount        numeric NOT NULL,
  payload             jsonb NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION reject_order_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'order_snapshot is immutable once written (N-08)';
END;
$$;

DROP TRIGGER IF EXISTS trg_order_snapshot_immutable ON order_snapshot;
CREATE TRIGGER trg_order_snapshot_immutable
BEFORE UPDATE OR DELETE ON order_snapshot
FOR EACH ROW EXECUTE FUNCTION reject_order_snapshot_mutation();

-- TRUNCATE cannot share a FOR EACH ROW trigger with UPDATE/DELETE.
DROP TRIGGER IF EXISTS trg_order_snapshot_no_truncate ON order_snapshot;
CREATE TRIGGER trg_order_snapshot_no_truncate
BEFORE TRUNCATE ON order_snapshot
FOR EACH STATEMENT EXECUTE FUNCTION reject_order_snapshot_mutation();
`

/** Down SQL for version 1. No CASCADE: unexpected dependents must block rollback. */
export const COMMERCE_CORE_SQL_MIGRATION_DOWN = `
DROP TRIGGER IF EXISTS trg_order_snapshot_no_truncate ON order_snapshot;
DROP TRIGGER IF EXISTS trg_order_snapshot_immutable ON order_snapshot;
DROP FUNCTION IF EXISTS reject_order_snapshot_mutation();

DROP TABLE IF EXISTS order_snapshot;
DROP TABLE IF EXISTS inquiry_lead;
DROP TABLE IF EXISTS waitlist_entry;
DROP TABLE IF EXISTS outbox_message;
DROP TABLE IF EXISTS external_operation;
DROP TABLE IF EXISTS webhook_inbox;
DROP TABLE IF EXISTS idempotency_record;
`
