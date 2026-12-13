export const MIGRATION_TABLE_NAME = "schema_migrations"
export const DOWN_CONFIRMATION_TEXT = "ROLLBACK_COMMERCE_CORE"

/** Backwards-compatible alias for callers that prefer an explicit constant name. */
export const MIGRATION_DOWN_CONFIRMATION = DOWN_CONFIRMATION_TEXT

export interface MigrationDefinition {
  readonly version: number
  readonly name: string
  readonly up: string
  readonly down: string
}

export type MigrationSslOption =
  | boolean
  | "no-verify"
  | {
      rejectUnauthorized?: boolean
      ca?: string
      cert?: string
      key?: string
    }

export interface MigrationOptions {
  /** Defaults to DATABASE_URL. */
  connectionString?: string
  /** Target schema, defaulting to COMMERCE_CORE_DB_SCHEMA or public. */
  schema?: string
  /**
   * TLS override. When omitted, DATABASE_SSL is consulted and otherwise the
   * connection string / pg defaults remain untouched.
   */
  ssl?: MigrationSslOption
}

export interface DownMigrationOptions extends MigrationOptions {
  /** Must be true in addition to the exact confirmation text. */
  allowDown?: boolean
  /** Must equal DOWN_CONFIRMATION_TEXT. */
  confirm?: string
  /** Number of most-recently-applied versions to roll back; defaults to 1. */
  steps?: number
}

export interface MigrateUpResult {
  schema: string
  applied: number[]
  skipped: number[]
}

export interface MigrateDownResult {
  schema: string
  rolledBack: number[]
  remainingAppliedVersions: number[]
}

export interface AppliedMigrationRecord {
  version: number
  name: string
  appliedAt: Date
}

export interface MigrationStatus {
  schema: string
  latestKnownVersion: number
  applied: AppliedMigrationRecord[]
  pendingVersions: number[]
  unknownAppliedVersions: number[]
}

export class MigrationSafetyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MigrationSafetyError"
  }
}
