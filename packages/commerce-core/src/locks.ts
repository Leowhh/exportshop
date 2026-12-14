import crypto from "node:crypto"
import { PlatformError } from "./errors.js"

export type LockNamespace =
  | "cart"
  | "order"
  | "payment"
  | "variant"
  | "job"
  | "script"

/**
 * Fixed global lock order (idempotency-design.md Section 7):
 * cart -> order -> payment -> variant -> job -> script
 */
const NAMESPACE_PRIORITY: Record<LockNamespace, number> = {
  cart: 1,
  order: 2,
  payment: 3,
  variant: 4,
  job: 5,
  script: 6,
}

export interface LockBackend {
  tryAcquire(key: string, ownerId: string, ttlMs: number): Promise<boolean>
  /**
   * Optional ownership probe. Legacy two-method backends remain source and
   * runtime compatible; BusinessLockManager then checks its local TTL record.
   * That fallback cannot detect ownership changes made by another process.
   */
  isOwner?(key: string, ownerId: string): Promise<boolean>
  release(key: string, ownerId: string): Promise<boolean>
}

export interface WithLocksOptions {
  ttlMs?: number
  waitMs?: number
  ownerId?: string
  retryBaseMs?: number
}

/**
 * Sorts and deduplicates lock keys deterministically to prevent deadlocks:
 * cart -> order -> payment -> variant -> job -> script, then lexicographical by id.
 */
export function sortLockKeys(keys: readonly string[]): string[] {
  const unique = [...new Set(keys.map((k) => k.trim()).filter(Boolean))]
  return unique.sort((a, b) => {
    const [nsA = "", idA = ""] = a.split(":", 2)
    const [nsB = "", idB = ""] = b.split(":", 2)
    const prioA = NAMESPACE_PRIORITY[nsA as LockNamespace] ?? 99
    const prioB = NAMESPACE_PRIORITY[nsB as LockNamespace] ?? 99
    if (prioA !== prioB) return prioA - prioB
    return idA.localeCompare(idB)
  })
}

export class InMemoryLockBackend implements LockBackend {
  private readonly locks = new Map<string, { ownerId: string; expiresAt: number }>()

  async tryAcquire(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
    if (!ownerId) {
      throw new Error("Lock acquisition requires an explicit ownerId (Section 7).")
    }
    const now = Date.now()
    const current = this.locks.get(key)
    // Match Redis `SET key ownerId NX PX ttlMs`: fail whenever an unexpired lock exists
    if (current && current.expiresAt > now) {
      return false
    }
    this.locks.set(key, { ownerId, expiresAt: now + ttlMs })
    return true
  }

  async isOwner(key: string, ownerId: string): Promise<boolean> {
    const current = this.locks.get(key)
    return Boolean(current && current.ownerId === ownerId && current.expiresAt > Date.now())
  }

  async release(key: string, ownerId: string): Promise<boolean> {
    if (!ownerId) {
      throw new Error("Lock release requires an explicit ownerId (Section 7).")
    }
    const current = this.locks.get(key)
    if (!current || current.ownerId !== ownerId) {
      return false
    }
    this.locks.delete(key)
    return true
  }

  /** Test helper for fault-injection: forcibly expire a lock mid-operation (Section 13) */
  forceExpireForTest(key: string): void {
    this.locks.delete(key)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class BusinessLockManager {
  constructor(private readonly backend: LockBackend = new InMemoryLockBackend()) {}

  async withLocks<T>(
    keys: readonly string[],
    fn: (ctx: {
    ownerId: string
    orderedKeys: string[]
    assertCurrent: () => Promise<void>
  }) => Promise<T>,
    options: WithLocksOptions = {}
  ): Promise<T> {
    const ttlMs = options.ttlMs ?? 15_000
    const waitMs = options.waitMs ?? 3_000
    const ownerId = `${options.ownerId ?? "tx"}:${crypto.randomUUID()}`
    const retryBaseMs = options.retryBaseMs ?? 25

    const orderedKeys = sortLockKeys(keys)
    const acquiredKeys: string[] = []
    const localLeases = new Map<string, number>()
    const assertCurrent = async (): Promise<void> => {
      for (const key of acquiredKeys) {
        const isCurrent = this.backend.isOwner
          ? await this.backend.isOwner(key, ownerId)
          : (localLeases.get(key) ?? 0) > Date.now()
        if (!isCurrent) {
          throw new PlatformError(
            "REQUEST_IN_PROGRESS",
            `Lease for resource lock "${key}" was lost before commit; refusing stale execution.`,
            409,
            { lockKey: key, ownerId }
          )
        }
      }
    }

    try {
      for (const key of orderedKeys) {
        const deadline = Date.now() + waitMs
        let attempt = 0
        let acquired = false

        while (true) {
          acquired = await this.backend.tryAcquire(key, ownerId, ttlMs)
          if (acquired) {
            acquiredKeys.push(key)
            localLeases.set(key, Date.now() + ttlMs)
            break
          }
          const remaining = deadline - Date.now()
          if (remaining <= 0) {
            throw new PlatformError(
              "REQUEST_IN_PROGRESS",
              `Resource lock "${key}" is currently busy. Please retry shortly.`,
              409,
              { lockKey: key }
            )
          }
          const delay = Math.min(remaining, retryBaseMs * 2 ** Math.min(attempt, 5))
          attempt += 1
          await sleep(delay)
        }
      }

      const result = await fn({ ownerId, orderedKeys, assertCurrent })
      await assertCurrent()
      return result
    } finally {
      for (const key of [...acquiredKeys].reverse()) {
        await this.backend.release(key, ownerId)
      }
    }
  }
}
