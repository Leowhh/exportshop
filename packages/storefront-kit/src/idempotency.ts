import { CommerceApiError } from "./errors.js"

export type ActionParameters = unknown

export interface IdempotentAction<T = unknown> {
  /** Logical operation, for example "cart.add_item". */
  readonly scope: string
  /** Stable serialization of the parameters at the time the action began. */
  readonly signature: string
  /** UUID sent as Idempotency-Key. */
  readonly key: string
  readonly parameters: T
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((result, key) => {
        const item = record[key]
        if (item !== undefined) result[key] = canonicalize(item)
        return result
      }, {})
  }
  return value
}

export function serializeActionParameters(parameters: unknown): string {
  return JSON.stringify(canonicalize(parameters)) ?? "undefined"
}

/**
 * Browser and Node 22 both expose Web Crypto. We deliberately do not invent a
 * fallback from time/Math.random: an insecure key could break retry semantics.
 */
export function createIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto
  if (!cryptoApi || typeof cryptoApi.randomUUID !== "function") {
    throw new CommerceApiError(
      "IDEMPOTENCY_KEY_REQUIRED",
      "Web Crypto randomUUID is required to create a commerce idempotency key."
    )
  }
  return cryptoApi.randomUUID()
}

export function createAction<T>(scope: string, parameters: T): IdempotentAction<T> {
  return Object.freeze({
    scope,
    signature: serializeActionParameters(parameters),
    key: createIdempotencyKey(),
    parameters,
  })
}

export function actionMatches(
  action: IdempotentAction,
  scope: string,
  signature: string
): boolean {
  return action.scope === scope && action.signature === signature
}
