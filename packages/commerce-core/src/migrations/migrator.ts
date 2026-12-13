import { createRequire } from "node:module"
import {
  COMMERCE_CORE_MIGRATIONS,
  getMigrationByVersion,
} from "./versions.js"
import {
  DOWN_CONFIRMATION_TEXT,
  MIGRATION_TABLE_NAME,
  MigrationSafetyError,
  type AppliedMigrationRecord,
  type DownMigrationOptions,
  type MigrationOptions,
  type MigrationSslOption,
  type MigrationStatus,
  type MigrateDownResult,
  type MigrateUpResult,
} from "./types.js"

interface QueryResult {
  rows: Array<Record<string, unknown>>
  rowCount: number | null
}

interface PgClient {
  connect(): Promise<void>
  query(text: string, values?: readonly unknown[]): Promise<QueryResult>
  end(): Promise<void>
}

interface PgClientConstructor {
  new (config: {
    connectionString: string
    applicationName: string
    connectionTimeoutMillis?: number
    ssl?:
      | false
      | {
          rejectUnauthorized: boolean
          ca?: string
          cert?: string
          key?: string
        }
  }): PgClient
}

const require = createRequire(import.meta.url)
const MIGRATION_LOCK_KEY_1 = 731_201
const MIGRATION_LOCK_KEY_2 = 201

function loadPgClient(): PgClientConstructor {
  // pg is CommonJS. Lazy loading keeps the existing in-memory entry point free
  // of a driver side effect and avoids requiring it for status/help paths that
  // do not open a connection.
  const pg = require("pg") as { Client: PgClientConstructor }
  return pg.Client
}

function quoteIdentifier(identifier: string, label: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new MigrationSafetyError(
      `${label} must start with a letter or underscore and contain only letters, digits, and underscores`
    )
  }
  return `"${identifier}"`
}

function resolveSchema(schema?: string): string {
  const value = schema ?? process.env.COMMERCE_CORE_DB_SCHEMA ?? "public"
  return quoteIdentifier(value, "schema").slice(1, -1)
}

function resolveConnectionString(connectionString?: string): string {
  const value = connectionString ?? process.env.DATABASE_URL
  if (!value) {
    throw new MigrationSafetyError(
      "DATABASE_URL is required (or pass connectionString programmatically)"
    )
  }
  return value
}

function parseBoolean(value: string): boolean | undefined {
  if (["1", "true", "yes", "require"].includes(value.toLowerCase())) return true
  if (["0", "false", "no"].includes(value.toLowerCase())) return false
  return undefined
}

function resolveSsl(
  ssl: MigrationOptions["ssl"]
):
  | false
  | {
      rejectUnauthorized: boolean
      ca?: string
      cert?: string
      key?: string
    }
  | undefined {
  if (ssl === false) return false
  if (ssl === true) return { rejectUnauthorized: true }
  if (ssl === "no-verify") return { rejectUnauthorized: false }
  if (typeof ssl === "object" && ssl !== null) {
    return {
      rejectUnauthorized: ssl.rejectUnauthorized ?? true,
      ...(ssl.ca === undefined ? {} : { ca: ssl.ca }),
      ...(ssl.cert === undefined ? {} : { cert: ssl.cert }),
      ...(ssl.key === undefined ? {} : { key: ssl.key }),
    }
  }

  const raw = process.env.DATABASE_SSL?.trim()
  if (!raw) return undefined

  if (raw.toLowerCase() === "no-verify") {
    return { rejectUnauthorized: false }
  }

  const enabled = parseBoolean(raw)
  if (enabled === undefined) {
    throw new MigrationSafetyError(
      "DATABASE_SSL must be true/require/1, false/0, or no-verify"
    )
  }
  if (!enabled) return false

  const rejectUnauthorizedRaw = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED
  const rejectUnauthorized =
    rejectUnauthorizedRaw === undefined
      ? true
      : parseBoolean(rejectUnauthorizedRaw)
  if (rejectUnauthorized === undefined) {
    throw new MigrationSafetyError(
      "DATABASE_SSL_REJECT_UNAUTHORIZED must be true or false"
    )
  }
  return { rejectUnauthorized }
}

async function connect(options: MigrationOptions): Promise<PgClient> {
  const Client = loadPgClient()
  const ssl = resolveSsl(options.ssl)
  const client = new Client({
    connectionString: resolveConnectionString(options.connectionString),
    applicationName: "exportshop-commerce-core-migrator",
    connectionTimeoutMillis: 10_000,
    ...(ssl === undefined ? {} : { ssl }),
  })
  try {
    await client.connect()
    return client
  } catch (error) {
    await client.end().catch(() => undefined)
    throw error
  }
}

async function beginLockedMigrationTransaction(
  client: PgClient,
  schema: string,
  options: { createSchema: boolean }
): Promise<string> {
  const quotedSchema = quoteIdentifier(schema, "schema")
  await client.query("BEGIN")
  try {
    // Lock before CREATE SCHEMA so two concurrent first-time migrations of the
    // same schema serialize instead of racing on the schema catalog.
    await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [
      MIGRATION_LOCK_KEY_1,
      `${MIGRATION_LOCK_KEY_2}:${schema}`,
    ])
    // CREATE SCHEMA and search_path are transactional in PostgreSQL. Every
    // migration object below is therefore confined to the selected schema.
    if (options.createSchema) {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${quotedSchema}`)
    }
    await client.query(`SET LOCAL search_path TO ${quotedSchema}, pg_catalog`)
    return quotedSchema
  } catch (error) {
    await rollbackQuietly(client)
    throw error
  }
}

async function rollbackQuietly(client: PgClient): Promise<void> {
  try {
    await client.query("ROLLBACK")
  } catch {
    // The original migration error is more useful than a failed rollback.
  }
}

async function ensureVersionTable(client: PgClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE_NAME} (
      version    integer PRIMARY KEY,
      name       text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `)
}

function parseAppliedRows(rows: Array<Record<string, unknown>>): AppliedMigrationRecord[] {
  return rows.map((row) => {
    if (typeof row.version !== "number" || typeof row.name !== "string") {
      throw new Error("schema_migrations returned an unexpected row shape")
    }
    if (!(row.applied_at instanceof Date)) {
      throw new Error("schema_migrations.applied_at was not returned as a Date")
    }
    return {
      version: row.version,
      name: row.name,
      appliedAt: row.applied_at,
    }
  })
}

async function readAppliedMigrations(client: PgClient): Promise<AppliedMigrationRecord[]> {
  const result = await client.query(
    `SELECT version, name, applied_at
       FROM ${MIGRATION_TABLE_NAME}
      ORDER BY version ASC`
  )
  return parseAppliedRows(result.rows)
}

function validateKnownAppliedVersions(applied: AppliedMigrationRecord[]): void {
  const knownVersions = new Set(COMMERCE_CORE_MIGRATIONS.map((item) => item.version))
  const unknown = applied
    .map((row) => row.version)
    .filter((version) => !knownVersions.has(version))

  if (unknown.length > 0) {
    throw new MigrationSafetyError(
      `Database has migration versions unknown to this code: ${unknown.join(", ")}. ` +
        "Refusing to continue; use a matching or newer commerce-core version."
    )
  }
}

function validateNoNonContiguousAppliedVersions(appliedVersions: Set<number>): void {
  let foundMissingBeforeApplied = false
  for (const migration of COMMERCE_CORE_MIGRATIONS) {
    if (!appliedVersions.has(migration.version)) {
      foundMissingBeforeApplied = true
    } else if (foundMissingBeforeApplied) {
      throw new MigrationSafetyError(
        "schema_migrations has non-contiguous applied versions; refusing automatic up/down"
      )
    }
  }
}

export async function migrateUp(options: MigrationOptions = {}): Promise<MigrateUpResult> {
  const schema = resolveSchema(options.schema)
  const client = await connect({ ...options, schema })

  try {
    await beginLockedMigrationTransaction(client, schema, { createSchema: true })
    try {
      await ensureVersionTable(client)
      const applied = await readAppliedMigrations(client)
      validateKnownAppliedVersions(applied)
      const appliedVersions = new Set(applied.map((row) => row.version))
      validateNoNonContiguousAppliedVersions(appliedVersions)

      const pending = COMMERCE_CORE_MIGRATIONS.filter(
        (migration) => !appliedVersions.has(migration.version)
      )
      const newlyApplied: number[] = []

      for (const migration of pending) {
        await client.query(migration.up)
        const inserted = await client.query(
          `INSERT INTO ${MIGRATION_TABLE_NAME} (version, name)
           VALUES ($1, $2)`,
          [migration.version, migration.name]
        )
        if (inserted.rowCount !== 1) {
          throw new Error(
            `Failed to record migration version ${migration.version} in schema_migrations`
          )
        }
        newlyApplied.push(migration.version)
      }

      await client.query("COMMIT")
      return {
        schema,
        applied: newlyApplied,
        skipped: COMMERCE_CORE_MIGRATIONS.filter((item) =>
          appliedVersions.has(item.version)
        ).map((item) => item.version),
      }
    } catch (error) {
      await rollbackQuietly(client)
      throw error
    }
  } finally {
    await client.end()
  }
}

function assertDownAuthorized(options: DownMigrationOptions): number {
  if (options.allowDown !== true) {
    throw new MigrationSafetyError(
      "Down migrations are disabled by default; pass allowDown: true (CLI: --allow-down)"
    )
  }
  if (options.confirm !== DOWN_CONFIRMATION_TEXT) {
    throw new MigrationSafetyError(
      `Down migration requires confirm="${DOWN_CONFIRMATION_TEXT}" ` +
        `(CLI: --confirm ${DOWN_CONFIRMATION_TEXT})`
    )
  }

  const steps = options.steps ?? 1
  if (!Number.isInteger(steps) || steps < 1) {
    throw new MigrationSafetyError("steps must be a positive integer")
  }
  return steps
}

export async function migrateDown(
  options: DownMigrationOptions = {}
): Promise<MigrateDownResult> {
  const steps = assertDownAuthorized(options)
  const schema = resolveSchema(options.schema)
  const client = await connect({ ...options, schema })

  try {
    await beginLockedMigrationTransaction(client, schema, { createSchema: false })
    try {
      const tableExists = await client.query(
        `SELECT 1 AS present
           FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = $1`,
        [MIGRATION_TABLE_NAME]
      )

      if (tableExists.rows.length === 0) {
        await client.query("COMMIT")
        return { schema, rolledBack: [], remainingAppliedVersions: [] }
      }

      const applied = await readAppliedMigrations(client)
      validateKnownAppliedVersions(applied)
      const appliedVersions = new Set(applied.map((row) => row.version))
      validateNoNonContiguousAppliedVersions(appliedVersions)

      if (steps > applied.length) {
        throw new MigrationSafetyError(
          `Requested ${steps} down step(s), but only ${applied.length} migration version(s) are applied`
        )
      }

      const toRollBack = [...applied].reverse().slice(0, steps)
      for (const record of toRollBack) {
        const migration = getMigrationByVersion(record.version)
        await client.query(migration.down)
        const deleted = await client.query(
          `DELETE FROM ${MIGRATION_TABLE_NAME} WHERE version = $1`,
          [migration.version]
        )
        if (deleted.rowCount !== 1) {
          throw new Error(
            `Failed to remove migration version ${migration.version} from schema_migrations`
          )
        }
      }

      const remaining = await readAppliedMigrations(client)
      await client.query("COMMIT")
      return {
        schema,
        rolledBack: toRollBack.map((record) => record.version).sort((a, b) => a - b),
        remainingAppliedVersions: remaining.map((record) => record.version),
      }
    } catch (error) {
      await rollbackQuietly(client)
      throw error
    }
  } finally {
    await client.end()
  }
}

export async function migrationStatus(
  options: MigrationOptions = {}
): Promise<MigrationStatus> {
  const schema = resolveSchema(options.schema)
  const client = await connect({ ...options, schema })

  try {
    const schemaResult = await client.query(
      `SELECT 1 AS present
         FROM information_schema.schemata
        WHERE schema_name = $1`,
      [schema]
    )
    if (schemaResult.rows.length === 0) {
      return {
        schema,
        latestKnownVersion: COMMERCE_CORE_MIGRATIONS.at(-1)?.version ?? 0,
        applied: [],
        pendingVersions: COMMERCE_CORE_MIGRATIONS.map((item) => item.version),
        unknownAppliedVersions: [],
      }
    }

    await client.query(`SET search_path TO ${quoteIdentifier(schema, "schema")}, pg_catalog`)
    const tableExists = await client.query(
      `SELECT 1 AS present
         FROM information_schema.tables
        WHERE table_schema = $1
          AND table_name = $2`,
      [schema, MIGRATION_TABLE_NAME]
    )

    const applied =
      tableExists.rows.length === 0 ? [] : await readAppliedMigrations(client)
    const knownVersions = new Set(COMMERCE_CORE_MIGRATIONS.map((item) => item.version))
    const appliedVersions = new Set(applied.map((record) => record.version))

    return {
      schema,
      latestKnownVersion: COMMERCE_CORE_MIGRATIONS.at(-1)?.version ?? 0,
      applied,
      pendingVersions: COMMERCE_CORE_MIGRATIONS.filter(
        (item) => !appliedVersions.has(item.version)
      ).map((item) => item.version),
      unknownAppliedVersions: applied
        .map((record) => record.version)
        .filter((version) => !knownVersions.has(version)),
    }
  } finally {
    await client.end()
  }
}
