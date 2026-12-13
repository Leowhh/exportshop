import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  DOWN_CONFIRMATION_TEXT,
  migrateDown,
  migrateUp,
  migrationStatus,
  type MigrationSslOption,
} from "./index.js"

const USAGE = `Usage:
  commerce-core-migrate <up|down|status> [options]

Options:
  --schema <name>          Target PostgreSQL schema (default: COMMERCE_CORE_DB_SCHEMA or public)
  --ssl <mode>             true|require|1, false|0, or no-verify
  --allow-down             Required for down; disabled by default
  --confirm <text>         Required for down; exact text: ${DOWN_CONFIRMATION_TEXT}
  --steps <count>          Number of latest versions to roll back (default: 1)
  --help, -h               Show this help

Connection:
  DATABASE_URL is required. See docs/STATE-MACHINES.md for SSL and backup guidance.
`

interface ParsedCli {
  command: "up" | "down" | "status"
  schema?: string
  ssl?: MigrationSslOption
  allowDown?: boolean
  confirm?: string
  steps?: number
}

function readOptionValue(argv: string[], index: number, arg: string): { value: string; nextIndex: number } {
  const equalsAt = arg.indexOf("=")
  if (equalsAt >= 0) {
    const value = arg.slice(equalsAt + 1)
    if (!value) throw new Error(`${arg.slice(0, equalsAt)} requires a value`)
    return { value, nextIndex: index }
  }
  const value = argv[index + 1]
  if (!value || value.startsWith("--")) {
    throw new Error(`${arg} requires a value`)
  }
  return { value, nextIndex: index + 1 }
}

function parseSsl(value: string): MigrationSslOption {
  const normalized = value.toLowerCase()
  if (["true", "require", "1"].includes(normalized)) return true
  if (["false", "0"].includes(normalized)) return false
  if (normalized === "no-verify") return "no-verify"
  throw new Error("--ssl must be true/require/1, false/0, or no-verify")
}

export function parseCli(argv: readonly string[]): ParsedCli {
  const [commandArg, ...rest] = argv
  if (commandArg !== "up" && commandArg !== "down" && commandArg !== "status") {
    throw new Error(`Unknown or missing command.\n\n${USAGE}`)
  }

  const parsed: ParsedCli = { command: commandArg }

  for (let index = 0; index < rest.length; index += 1) {
    const original = rest[index]
    if (!original || original === "--") continue

    if (original === "--allow-down") {
      if (commandArg !== "down") throw new Error("--allow-down is only valid for down")
      parsed.allowDown = true
      continue
    }

    const optionName = original.split("=", 1)[0]
    if (!["--schema", "--ssl", "--confirm", "--steps"].includes(optionName ?? "")) {
      throw new Error(`Unknown option: ${original}`)
    }

    const { value, nextIndex } = readOptionValue(rest as string[], index, original)
    index = nextIndex

    if (optionName === "--schema") parsed.schema = value
    if (optionName === "--confirm") {
      if (commandArg !== "down") throw new Error("--confirm is only valid for down")
      parsed.confirm = value
    }
    if (optionName === "--ssl") parsed.ssl = parseSsl(value)
    if (optionName === "--steps") {
      if (commandArg !== "down") throw new Error("--steps is only valid for down")
      const steps = Number(value)
      if (!Number.isInteger(steps) || steps < 1) {
        throw new Error("--steps must be a positive integer")
      }
      parsed.steps = steps
    }
  }

  return parsed
}

async function run(argv: readonly string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE)
    return
  }

  const options = parseCli(argv)
  const common = {
    ...(options.schema === undefined ? {} : { schema: options.schema }),
    ...(options.ssl === undefined ? {} : { ssl: options.ssl }),
  }

  if (options.command === "up") {
    const result = await migrateUp(common)
    process.stdout.write(
      `schema=${result.schema} applied=[${result.applied.join(",")}] ` +
        `skipped=[${result.skipped.join(",")}]\n`
    )
    return
  }

  if (options.command === "down") {
    const result = await migrateDown({
      ...common,
      ...(options.steps === undefined ? {} : { steps: options.steps }),
      allowDown: options.allowDown === true,
      ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
    })
    process.stdout.write(
      `schema=${result.schema} rolledBack=[${result.rolledBack.join(",")}] ` +
        `remaining=[${result.remainingAppliedVersions.join(",")}]\n`
    )
    return
  }

  const status = await migrationStatus(common)
  process.stdout.write(`schema=${status.schema} latestKnown=${status.latestKnownVersion}\n`)
  if (status.applied.length === 0) {
    process.stdout.write("applied=[]\n")
  } else {
    for (const record of status.applied) {
      process.stdout.write(
        `applied version=${record.version} name=${record.name} at=${record.appliedAt.toISOString()}\n`
      )
    }
  }
  process.stdout.write(`pending=[${status.pendingVersions.join(",")}]\n`)
  if (status.unknownAppliedVersions.length > 0) {
    process.stdout.write(
      `unknownAppliedVersions=[${status.unknownAppliedVersions.join(",")}]\n`
    )
    process.exitCode = 1
  }
}

const entryPath = process.argv[1]
if (entryPath && pathToFileURL(resolve(entryPath)).href === import.meta.url) {
  run(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`commerce-core migration failed: ${message}\n`)
    process.exitCode = 1
  })
}
