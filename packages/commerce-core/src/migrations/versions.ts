import {
  COMMERCE_CORE_SQL_MIGRATION,
  COMMERCE_CORE_SQL_MIGRATION_DOWN,
} from "../sql-schema.js"
import type { MigrationDefinition } from "./types.js"

export const COMMERCE_CORE_MIGRATIONS: readonly MigrationDefinition[] = [
  {
    version: 1,
    name: "commerce_core_reliability_and_domain_tables",
    up: COMMERCE_CORE_SQL_MIGRATION,
    down: COMMERCE_CORE_SQL_MIGRATION_DOWN,
  },
]

export function getMigrationByVersion(version: number): MigrationDefinition {
  const migration = COMMERCE_CORE_MIGRATIONS.find((item) => item.version === version)
  if (!migration) {
    throw new Error(`Unknown commerce-core migration version: ${version}`)
  }
  return migration
}
