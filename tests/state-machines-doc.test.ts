import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  MONOTONIC_TRANSITIONS,
  applyMonotonicTransition,
  isAllowedTransition,
  type EntityMachineType,
  type VersionedStatefulRecord,
} from "@exportshop/commerce-core"

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const documentPath = path.join(rootDir, "docs", "STATE-MACHINES.md")
const document = readFileSync(documentPath, "utf8")

interface DocumentedMachine {
  states: Record<string, string[]>
  terminalStates: string[]
  sameTarget: string
  versionConflict: string
  outOfOrder: string
}

function parseDocumentedMachines(): Record<string, DocumentedMachine> {
  const pattern = /```json state-machine:([a-z_]+)\r?\n([\s\S]*?)```/g
  const parsed: Record<string, DocumentedMachine> = {}
  let match: RegExpExecArray | null

  while ((match = pattern.exec(document)) !== null) {
    const [, entity, json] = match
    if (!entity || !json) throw new Error("Invalid state-machine documentation block")
    if (parsed[entity]) throw new Error(`Duplicate documentation machine: ${entity}`)
    parsed[entity] = JSON.parse(json) as DocumentedMachine
  }

  return parsed
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort()
}

interface TestStatefulRecord extends VersionedStatefulRecord {
  id: string
  note?: string
}

function makeRecord(status: string, version = 3): TestStatefulRecord {
  return { id: "record_1", status, version, note: "before" }
}

const documented = parseDocumentedMachines()
const entities = Object.keys(MONOTONIC_TRANSITIONS) as EntityMachineType[]

describe("STATE-MACHINES.md executable contract", () => {
  it("contains exactly the 8 MONOTONIC_TRANSITIONS entities", () => {
    expect(entities).toHaveLength(8)
    expect(Object.keys(documented).sort()).toEqual([...entities].sort())
  })

  for (const machine of entities) {
    it(`${machine}: all states, edges, and terminal states match code`, () => {
      const definition = MONOTONIC_TRANSITIONS[machine]
      const documentation = documented[machine]
      if (!documentation) throw new Error(`missing doc block for ${machine}`)

      expect(Object.keys(documentation.states).sort()).toEqual(
        Object.keys(definition).sort()
      )

      for (const [fromStatus, targets] of Object.entries(definition)) {
        expect(sorted(documentation.states[fromStatus] ?? [])).toEqual(
          sorted(targets),
        )
      }

      const expectedTerminalStates = Object.entries(definition)
        .filter(([, targets]) => targets.length === 0)
        .map(([status]) => status)
      expect(sorted(documentation.terminalStates)).toEqual(
        sorted(expectedTerminalStates)
      )
      expect(documentation.sameTarget).toBe("idempotent-noop")
      expect(documentation.versionConflict).toContain("409")
      expect(documentation.outOfOrder.length).toBeGreaterThan(20)
    })

    it(`${machine}: same-target is an idempotent no-op after version validation`, () => {
      for (const status of Object.keys(MONOTONIC_TRANSITIONS[machine])) {
        const store = new Map([["record_1", makeRecord(status)]])
        const result = applyMonotonicTransition(store, machine, "record_1", {
          to: status,
          expectVersion: 3,
          patch: { note: "must-not-write" },
        })

        expect(result).toMatchObject({
          ok: true,
          alreadyInTarget: true,
          record: { id: "record_1", status, version: 3, note: "before" },
        })
        expect(store.get("record_1")).toEqual({
          id: "record_1",
          status,
          version: 3,
          note: "before",
        })

        expect(() =>
          applyMonotonicTransition(store, machine, "record_1", {
            to: status,
            expectVersion: 2,
          })
        ).toThrow(/modified by another user/)
      }
    })

    it(`${machine}: every documented non-self edge increments version once`, () => {
      for (const [fromStatus, targets] of Object.entries(
        MONOTONIC_TRANSITIONS[machine]
      )) {
        for (const target of targets) {
          const store = new Map([["record_1", makeRecord(fromStatus)]])
          const result = applyMonotonicTransition(store, machine, "record_1", {
            to: target,
            expectVersion: 3,
          })

          if (target === fromStatus) {
            expect(result.alreadyInTarget).toBe(true)
            expect(result.record?.version).toBe(3)
          } else {
            expect(result).toMatchObject({
              ok: true,
              alreadyInTarget: false,
              record: { status: target, version: 4 },
            })
          }
        }
      }
    })

    it(`${machine}: backward, skipped, and unknown targets leave state unchanged (P-02)`, () => {
      const allStates = Object.keys(MONOTONIC_TRANSITIONS[machine])
      const candidates = new Set([...allStates, "__unknown_status__"])

      for (const fromStatus of allStates) {
        const allowed = new Set(MONOTONIC_TRANSITIONS[machine][fromStatus] ?? [])
        for (const target of candidates) {
          if (target === fromStatus || allowed.has(target)) continue

          const current = makeRecord(fromStatus)
          const store = new Map([["record_1", current]])
          const result = applyMonotonicTransition(store, machine, "record_1", {
            to: target,
            expectVersion: 3,
          })

          expect(result).toMatchObject({
            ok: false,
            alreadyInTarget: false,
            reason: "INVALID_TRANSITION",
            record: current,
          })
          expect(store.get("record_1")).toEqual(current)
          expect(isAllowedTransition(machine, fromStatus, target)).toBe(false)
        }
      }
    })
  }

  it("returns NOT_FOUND for an early event whose local record does not exist (P-09)", () => {
    const result = applyMonotonicTransition(
      new Map(),
      "payment_record",
      "missing",
      { to: "captured" }
    )
    expect(result).toEqual({
      ok: false,
      alreadyInTarget: false,
      reason: "NOT_FOUND",
    })
  })

  it("rejects an allowed machine edge when the caller's expected source state differs", () => {
    const store = new Map([
      ["order_1", makeRecord("confirmed")],
    ])
    const result = applyMonotonicTransition(
      store,
      "order_platform_status",
      "order_1",
      { to: "fulfilled", from: ["partially_fulfilled"], expectVersion: 3 }
    )

    expect(result).toMatchObject({ ok: false, reason: "INVALID_TRANSITION" })
    expect(store.get("order_1")?.version).toBe(3)
  })
})
