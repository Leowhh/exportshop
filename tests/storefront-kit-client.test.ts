import { afterEach, describe, expect, it, vi } from "vitest"
import { CommerceClient } from "../packages/storefront-kit/src/client.js"
import {
  COMMERCE_ERROR_CODES,
  CommerceApiError,
} from "../packages/storefront-kit/src/errors.js"
import { createIdempotencyKey } from "../packages/storefront-kit/src/idempotency.js"

interface FetchCall {
  url: string
  init: RequestInit
}

function json(value: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(value),
  } as Response
}

function harness(
  handler: (url: string, init: RequestInit) => Response | Promise<Response> = () => json({ ok: true })
) {
  const calls: FetchCall[] = []
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const normalizedInit = init ?? {}
    calls.push({ url, init: normalizedInit })
    return handler(url, normalizedInit)
  })
  const client = new CommerceClient({ fetch: fetchImpl as unknown as typeof fetch })
  return { client, calls, fetchImpl }
}

function header(call: FetchCall, name: string): string | null {
  return new Headers(call.init.headers).get(name)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("storefront-kit same-origin commerce client", () => {
  it("uses the default same-origin /api/commerce base and omits idempotency on GET", async () => {
    const { client, calls } = harness(() => json({ cart: null }))
    await client.getCart()

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("/api/commerce/cart")
    expect(calls[0]?.init.method).toBe("GET")
    expect(calls[0]?.init.credentials).toBe("same-origin")
    expect(header(calls[0]!, "Idempotency-Key")).toBeNull()
  })

  it("normalizes a configured base path and catalog query parameters", async () => {
    const { client, calls } = (() => {
      const base = harness(() => json({ products: [], marketId: "us", locale: "en" }))
      const configured = new CommerceClient({
        basePath: "/commerce/",
        fetch: base.fetchImpl as unknown as typeof fetch,
      })
      return { ...base, client: configured }
    })()

    await client.listProducts({ category: "wallets", marketId: "us", locale: "en" })
    expect(calls[0]?.url).toBe(
      "/commerce/catalog/products?market=us&locale=en&category=wallets"
    )
    expect(() => new CommerceClient({ basePath: "https://example.com/api" })).toThrow(/same-origin/)
    expect(() => new CommerceClient({ basePath: "//example.com/api" })).toThrow(/same-origin/)
  })

  it.each(COMMERCE_ERROR_CODES)("normalizes all 14 business errors: %s", async (code) => {
    const { client } = harness(() => json({ code, error: `message:${code}` }, 418))
    const action = client.beginAction("test.error", { code })

    try {
      await client.rawRequest("POST", "/test", { code }, { action })
      throw new Error("expected request to reject")
    } catch (error) {
      expect(error).toBeInstanceOf(CommerceApiError)
      const commerceError = error as CommerceApiError
      expect(commerceError.code).toBe(code)
      expect(commerceError.message).toBe(`message:${code}`)
      expect(commerceError.status).toBe(418)
    }
  })

  it("falls back to standardized errors for HTTP failures and network exceptions", async () => {
    const http = harness(() => json({ error: "denied" }, 401))
    await expect(http.client.getAccount()).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
      status: 401,
    })

    const network = harness(() => {
      throw new TypeError("Failed to fetch")
    })
    await expect(network.client.getMarket()).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      status: 0,
    })
  })

  it("reuses an action UUID on retries and rotates only when parameters change", async () => {
    const { client, calls } = harness(() => json({ cart: { id: "cart-1" } }))
    const firstParameters = { variantId: "variant-1", quantity: 2 }

    const first = client.actionFor("cart.add_item", firstParameters)
    const reordered = client.actionFor("cart.add_item", { quantity: 2, variantId: "variant-1" })
    expect(reordered.key).toBe(first.key)
    expect(first.key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )

    await client.addCartItem(firstParameters, { action: first })
    await client.addCartItem(firstParameters, { action: first })
    expect(header(calls[0]!, "Idempotency-Key")).toBe(first.key)
    expect(header(calls[1]!, "Idempotency-Key")).toBe(first.key)
    expect(calls[0]?.url).toBe("/api/commerce/cart/items")
    expect(calls[0]?.init.method).toBe("POST")

    const changed = client.actionFor("cart.add_item", { ...firstParameters, quantity: 3 })
    expect(changed.key).not.toBe(first.key)
    expect(client.actionFor("cart.add_item", firstParameters).key).toBe(first.key)
    expect(client.actionFor("cart.add_item", { ...firstParameters, quantity: 3 }).key).toBe(changed.key)
    await client.addCartItem({ ...firstParameters, quantity: 3 }, { action: changed })
    expect(header(calls[2]!, "Idempotency-Key")).toBe(changed.key)
    expect(JSON.parse(String(calls[2]?.init.body))).toEqual({
      variantId: "variant-1",
      quantity: 3,
    })

    client.completeAction(changed)
    const nextIntent = client.actionFor("cart.add_item", { ...firstParameters, quantity: 3 })
    expect(nextIntent.key).not.toBe(changed.key)
  })

  it("retries a retryable 503 with the exact same key through the retry wrapper", async () => {
    let responses = 0
    const { client, calls } = harness(() => {
      responses += 1
      return responses === 1
        ? json({ code: "BACKEND_UNAVAILABLE", error: "temporary" }, 503)
        : json({ cart: { id: "cart-1" } })
    })
    const input = { variantId: "var-1", quantity: 1 }
    const action = client.beginAction("cart.add_item", input)

    await client.retry(action, (currentAction) => client.addCartItem(input, { action: currentAction }))
    expect(calls).toHaveLength(2)
    expect(header(calls[0]!, "Idempotency-Key")).toBe(action.key)
    expect(header(calls[1]!, "Idempotency-Key")).toBe(action.key)
  })

  it("requires an explicit action/key for every write method", async () => {
    const { client, calls } = harness(() => json({}))
    await expect(client.rawRequest("POST", "/cart/items", {})).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_REQUIRED",
    })
    await expect(client.rawRequest("PATCH", "/cart/items/line-1", { quantity: 2 })).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_REQUIRED",
    })
    await expect(client.rawRequest("DELETE", "/cart/items/line-1")).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_REQUIRED",
    })
    expect(calls).toHaveLength(0)

    for (const method of ["POST", "PATCH", "DELETE"] as const) {
      const action = client.beginAction(`test.${method}`, { method })
      await client.rawRequest(method, "/write", {}, { action })
      expect(header(calls.at(-1)!, "Idempotency-Key")).toBe(action.key)
    }
  })

  it("fails closed when Web Crypto UUID generation is unavailable", () => {
    vi.stubGlobal("crypto", undefined)
    expect(() => createIdempotencyKey()).toThrow(/randomUUID/)
  })
})
