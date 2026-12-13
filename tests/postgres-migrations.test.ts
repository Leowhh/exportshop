import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  COMMERCE_CORE_MIGRATIONS,
  COMMERCE_CORE_SQL_MIGRATION,
  DOWN_CONFIRMATION_TEXT,
  MIGRATION_TABLE_NAME,
  MigrationSafetyError,
  migrateDown,
  migrateUp,
  migrationStatus,
} from "@exportshop/commerce-core"

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim()
// pg is a commerce-core dependency, not a root devDependency. Resolve it from
// that package so this test works with pnpm's strict node_modules layout.
const requireCommerceCore = createRequire(
  new URL("../packages/commerce-core/package.json", import.meta.url)
)

interface QueryResult {
  rows: Array<Record<string, unknown>>
  rowCount: number | null
}

interface TestPgClient {
  connect(): Promise<void>
  query(text: string, values?: readonly unknown[]): Promise<QueryResult>
  end(): Promise<void>
}

interface PgModule {
  Client: new (config: {
    connectionString: string
    connectionTimeoutMillis?: number
  }) => TestPgClient
}

const expectedTables = [
  "idempotency_record",
  "webhook_inbox",
  "external_operation",
  "outbox_message",
  "waitlist_entry",
  "inquiry_lead",
  "order_snapshot",
]

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

if (!TEST_DATABASE_URL) {
  console.warn(
    "[postgres-migrations] skipped: TEST_DATABASE_URL is not set; " +
      "no real PostgreSQL connection or database assertions were run."
  )
}

describe("migration down safety (no database required)", () => {
  it("rejects down unless both allowDown and the exact confirmation are supplied", async () => {
    await expect(migrateDown({ schema: "unused_schema" })).rejects.toBeInstanceOf(
      MigrationSafetyError
    )
    await expect(
      migrateDown({ schema: "unused_schema", allowDown: true })
    ).rejects.toThrow(DOWN_CONFIRMATION_TEXT)
    await expect(
      migrateDown({
        schema: "unused_schema",
        allowDown: true,
        confirm: "yes",
      })
    ).rejects.toThrow(DOWN_CONFIRMATION_TEXT)
    await expect(
      migrateDown({
        schema: "not-valid;schema",
        allowDown: true,
        confirm: DOWN_CONFIRMATION_TEXT,
      })
    ).rejects.toThrow("must start with a letter")
  })

  it("keeps the legacy SQL export identical to version 1 and provides ordered down SQL", () => {
    const version1 = COMMERCE_CORE_MIGRATIONS.find((item) => item.version === 1)
    expect(version1?.up).toBe(COMMERCE_CORE_SQL_MIGRATION)
    expect(COMMERCE_CORE_SQL_MIGRATION).toContain("CREATE TABLE IF NOT EXISTS order_snapshot")
    expect(COMMERCE_CORE_SQL_MIGRATION).toContain("trg_order_snapshot_no_truncate")
    expect(version1?.down.indexOf("DROP TRIGGER")).toBeLessThan(
      version1?.down.indexOf("DROP FUNCTION") ?? -1
    )
    expect(version1?.down).toContain("DROP TABLE IF EXISTS order_snapshot")
    expect(version1?.down).not.toMatch(/DROP[\s\S]*\bCASCADE\b/i)
  })
})

describe.skipIf(!TEST_DATABASE_URL)("real PostgreSQL migrations", () => {
  const schema = `commerce_core_test_${randomUUID().replaceAll("-", "")}`
  let client: TestPgClient | undefined
  let postgresVersion = "unknown"

  beforeAll(async () => {
    if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL disappeared")
    const pg = requireCommerceCore("pg") as PgModule
    const testClient = new pg.Client({
      connectionString: TEST_DATABASE_URL,
      connectionTimeoutMillis: 5_000,
    })
    try {
      await testClient.connect()
      client = testClient
    } catch (error) {
      await testClient.end().catch(() => undefined)
      throw error
    }
    await client.query("SELECT 1")
    const versionResult = await client.query("SHOW server_version")
    postgresVersion = String(versionResult.rows[0]?.server_version ?? "unknown")
    console.warn(
      `[postgres-migrations] running against PostgreSQL ${postgresVersion}; ` +
        `isolated schema=${schema}`
    )
  })

  afterAll(async () => {
    if (client && schema.startsWith("commerce_core_test_")) {
      try {
        await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`)
      } finally {
        await client.end()
        client = undefined
      }
    }
  })

  async function query(text: string, values?: readonly unknown[]): Promise<QueryResult> {
    if (!client) throw new Error("PostgreSQL test client is not initialized")
    return client.query(text, values)
  }

  it("starts with an absent isolated schema", async () => {
    const result = await query(
      `SELECT 1 AS present
         FROM information_schema.schemata
        WHERE schema_name = $1`,
      [schema]
    )
    expect(result.rows).toHaveLength(0)
  })

  it("up: concurrent first runs apply version 1 once and record exactly one version", async () => {
    const results = await Promise.all([
      migrateUp({ connectionString: TEST_DATABASE_URL, schema }),
      migrateUp({ connectionString: TEST_DATABASE_URL, schema }),
    ])
    expect(results).toHaveLength(2)
    expect(results.filter((result) => result.applied.length === 1)).toEqual([
      { schema, applied: [1], skipped: [] },
    ])
    expect(results.filter((result) => result.skipped.length === 1)).toEqual([
      { schema, applied: [], skipped: [1] },
    ])

    await query(`SET search_path TO ${quoteIdentifier(schema)}, pg_catalog`)
    const versions = await query(
      `SELECT version, name FROM ${MIGRATION_TABLE_NAME} ORDER BY version`
    )
    expect(versions.rows).toEqual([
      {
        version: 1,
        name: "commerce_core_reliability_and_domain_tables",
      },
    ])

    const tables = await query(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = $1
          AND table_type = 'BASE TABLE'
        ORDER BY table_name`,
      [schema]
    )
    expect(tables.rows.map((row) => row.table_name)).toEqual(
      [...expectedTables, MIGRATION_TABLE_NAME].sort()
    )

    const status = await migrationStatus({
      connectionString: TEST_DATABASE_URL,
      schema,
    })
    expect(status.applied.map((record) => record.version)).toEqual([1])
    expect(status.pendingVersions).toEqual([])
    expect(status.unknownAppliedVersions).toEqual([])
  })

  it("up again: skips the applied version without duplicating records", async () => {
    const result = await migrateUp({
      connectionString: TEST_DATABASE_URL,
      schema,
    })
    expect(result).toEqual({ schema, applied: [], skipped: [1] })

    const versions = await query(`SELECT version FROM ${MIGRATION_TABLE_NAME}`)
    expect(versions.rowCount).toBe(1)
  })

  it("enforces unique and status constraints in addition to the immutable snapshot trigger", async () => {
    await query(
      `INSERT INTO waitlist_entry
        (id, product_id, variant_id, email, locale)
       VALUES ('wait_1', 'prod_1', 'var_1', 'buyer@example.test', 'en')`
    )
    await expect(
      query(
        `INSERT INTO waitlist_entry
          (id, product_id, variant_id, email, locale)
         VALUES ('wait_2', 'prod_1', 'var_1', 'buyer@example.test', 'en')`
      )
    ).rejects.toMatchObject({ code: "23505" })

    await expect(
      query(
        `INSERT INTO waitlist_entry
          (id, product_id, variant_id, email, locale, status)
         VALUES ('wait_bad_status', 'prod_1', 'var_bad_status',
                 'bad-status@example.test', 'en', 'unknown')`
      )
    ).rejects.toMatchObject({ code: "23514" })

    await query(
      `INSERT INTO order_snapshot
        (order_id, cart_id, locale, sales_mode_snapshot, currency_code, total_amount, payload)
       VALUES ('ord_t201', 'cart_t201', 'en', 'regular', 'USD', 100.00,
               '{"orderId":"ord_t201"}'::jsonb)`
    )

    await expect(
      query(`UPDATE order_snapshot SET total_amount = 101 WHERE order_id = 'ord_t201'`)
    ).rejects.toThrow(/immutable once written/)
    await expect(
      query(`DELETE FROM order_snapshot WHERE order_id = 'ord_t201'`)
    ).rejects.toThrow(/immutable once written/)
    await expect(query(`TRUNCATE order_snapshot`)).rejects.toThrow(
      /immutable once written/
    )

    const snapshots = await query(
      `SELECT total_amount FROM order_snapshot WHERE order_id = 'ord_t201'`
    )
    expect(snapshots.rowCount).toBe(1)
    expect(Number(snapshots.rows[0]?.total_amount)).toBe(100)
  })

  it("down: refuses without authorization, then removes only version-1 objects when confirmed", async () => {
    await expect(
      migrateDown({ connectionString: TEST_DATABASE_URL, schema })
    ).rejects.toBeInstanceOf(MigrationSafetyError)
    await expect(
      migrateDown({
        connectionString: TEST_DATABASE_URL,
        schema,
        allowDown: true,
        confirm: "not-confirmed",
      })
    ).rejects.toThrow(DOWN_CONFIRMATION_TEXT)

    const beforeDown = await query(
      `SELECT count(*)::int AS count FROM order_snapshot`
    )
    expect(beforeDown.rows[0]?.count).toBe(1)

    // This table is outside T-201's list and must survive down.
    await query(`CREATE TABLE t201_unrelated_table (id int PRIMARY KEY)`)

    const result = await migrateDown({
      connectionString: TEST_DATABASE_URL,
      schema,
      allowDown: true,
      confirm: DOWN_CONFIRMATION_TEXT,
      steps: 1,
    })
    expect(result).toEqual({
      schema,
      rolledBack: [1],
      remainingAppliedVersions: [],
    })

    const tables = await query(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = $1
          AND table_type = 'BASE TABLE'`,
      [schema]
    )
    expect(tables.rows.map((row) => row.table_name).sort()).toEqual(
      [MIGRATION_TABLE_NAME, "t201_unrelated_table"].sort()
    )

    const functions = await query(
      `SELECT routine_name
         FROM information_schema.routines
        WHERE routine_schema = $1
          AND routine_name = 'reject_order_snapshot_mutation'`,
      [schema]
    )
    expect(functions.rows).toHaveLength(0)

    const versions = await query(`SELECT version FROM ${MIGRATION_TABLE_NAME}`)
    expect(versions.rowCount).toBe(0)
  })
})

if (!TEST_DATABASE_URL) {
  it.skip("real PostgreSQL up/version/trigger/down: skipped because TEST_DATABASE_URL is unset", () => {
    // This explicit skipped test and the top-level warning prevent a green run
    // from being misreported as real-database verification.
  })
}
