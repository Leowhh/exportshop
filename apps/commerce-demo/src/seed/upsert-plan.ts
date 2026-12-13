export interface ExternalRefDesired {
  externalRef: string
}

export interface ExternalRefExisting {
  id: string
  external_id?: string | null
  metadata?: Record<string, unknown> | null
  /** Used by fulfillment shipping options, whose mutation DTO exposes data but not metadata. */
  data?: Record<string, unknown> | null
}

export type ExternalRefUpsertDecision<T extends ExternalRefDesired> =
  | {
      action: "create"
      key: string
      payload: T
    }
  | {
      action: "update"
      key: string
      id: string
      payload: T
    }

function readExternalRef(record: ExternalRefExisting): string | null {
  const metadataRef = record.metadata?.external_ref
  if (typeof metadataRef === "string" && metadataRef.length > 0) {
    return metadataRef
  }

  if (typeof record.external_id === "string" && record.external_id.length > 0) {
    return record.external_id
  }

  const dataRef = record.data?.external_ref
  return typeof dataRef === "string" && dataRef.length > 0 ? dataRef : null
}

/**
 * Pure create/update planner shared by the real seed and its database-free
 * test. Existing records are matched by metadata.external_ref first and then
 * by native external_id. Duplicate references fail loudly instead of choosing
 * an arbitrary record or creating another duplicate.
 */
export function planExternalRefUpserts<T extends ExternalRefDesired>(
  desired: readonly T[],
  existing: readonly ExternalRefExisting[]
): Array<ExternalRefUpsertDecision<T>> {
  const existingByRef = new Map<string, ExternalRefExisting>()

  for (const record of existing) {
    const ref = readExternalRef(record)
    if (!ref) {
      continue
    }

    if (existingByRef.has(ref)) {
      throw new Error(
        `Duplicate external_ref "${ref}" found; resolve the existing records before rerunning seed.`
      )
    }

    existingByRef.set(ref, record)
  }

  const desiredKeys = new Set<string>()

  return desired.map((payload) => {
    const key = payload.externalRef
    if (desiredKeys.has(key)) {
      throw new Error(`Duplicate desired external_ref "${key}" in seed data.`)
    }
    desiredKeys.add(key)

    const match = existingByRef.get(key)
    return match
      ? { action: "update", key, id: match.id, payload }
      : { action: "create", key, payload }
  })
}

export function countUpsertActions(
  decisions: ReadonlyArray<{ action: "create" | "update" }>
): { create: number; update: number } {
  return decisions.reduce(
    (counts, decision) => {
      counts[decision.action] += 1
      return counts
    },
    { create: 0, update: 0 }
  )
}
