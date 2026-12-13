import { PlatformError } from "@exportshop/commerce-core"

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor(
    private readonly maxRequests = 20,
    private readonly windowMs = 60_000
  ) {}

  assertAllowed(bucketKey: string, now = Date.now()): void {
    const cutoff = now - this.windowMs
    const existing = this.hits.get(bucketKey) ?? []
    const recent = existing.filter((ts) => ts > cutoff)

    if (recent.length >= this.maxRequests) {
      this.hits.set(bucketKey, recent)
      throw new PlatformError(
        "RATE_LIMITED",
        "Too many requests. Please wait a moment and try again.",
        429
      )
    }

    recent.push(now)
    this.hits.set(bucketKey, recent)
  }
}
