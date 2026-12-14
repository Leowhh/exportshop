// @vitest-environment jsdom

import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ExportShop,
  type EmbedMountHandle,
  type EmbedOptions,
} from "../packages/storefront-kit/src/embed.js"
import type { CartDTO, ProductDTO } from "../packages/storefront-kit/src/types.js"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function json(value: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(value),
  } as Response
}

function variant(overrides: Partial<ProductDTO["variants"][number]> = {}) {
  return {
    variantId: "var-1",
    sku: "SKU-1",
    title: "Default",
    options: { Color: "Black" },
    price: 49,
    currencyCode: "USD",
    taxInclusive: false,
    availableQuantity: 8,
    inventoryStatus: "in_stock" as const,
    purchasable: true,
    ...overrides,
  }
}

function product(overrides: Partial<ProductDTO> = {}): ProductDTO {
  return {
    id: "prod-1",
    handle: "test-product",
    title: "Test product",
    description: "A test product",
    salesMode: "online_purchase",
    allowedActions: ["add_to_cart", "inquire", "join_waitlist"],
    currencyCode: "USD",
    taxInclusive: false,
    minPrice: 49,
    variants: [variant()],
    ...overrides,
  }
}

function line(quantity: number): CartDTO["items"][number] {
  return {
    id: "line-1",
    productId: "prod-1",
    productHandle: "test-product",
    variantId: "var-1",
    sku: "SKU-1",
    title: "Test product",
    variantTitle: "Black",
    quantity,
    unitPrice: 49,
    subtotal: 49 * quantity,
  }
}

function cartWithQuantity(quantity: number): CartDTO {
  const items = quantity > 0 ? [line(quantity)] : []
  const itemSubtotal = 49 * quantity
  return {
    id: "cart-1",
    marketId: "us",
    locale: "en",
    currencyCode: "USD",
    taxInclusive: false,
    email: null,
    shippingAddress: null,
    billingAddress: null,
    billingSameAsShipping: true,
    marketingOptIn: false,
    shippingOptionId: null,
    shippingTotal: 0,
    taxTotal: 0,
    discountTotal: 0,
    itemSubtotal,
    total: itemSubtotal,
    items,
    activePaymentSession: null,
    completedOrderId: null,
  }
}

interface FetchHarness {
  fetchMock: ReturnType<typeof vi.fn>
  requests: Array<{ url: string; init: RequestInit }>
  setCatalogFailure: (failed: boolean) => void
}

function createFetchHarness(): FetchHarness {
  const requests: FetchHarness["requests"] = []
  let catalogFailure = false
  let currentCart = cartWithQuantity(0)

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const requestInit = init ?? {}
    requests.push({ url, init: requestInit })
    const method = requestInit.method ?? "GET"

    if (url.includes("/catalog/products/")) {
      if (catalogFailure) {
        return json(
          { code: "BACKEND_UNAVAILABLE", error: "catalog temporarily offline" },
          503
        )
      }
      const handle = url.split("/catalog/products/")[1]?.split("?")[0] ?? "test-product"
      return json({ product: product({ handle: decodeURIComponent(handle) }) })
    }

    if (method === "POST" && url.endsWith("/cart/items")) {
      const body = JSON.parse(String(requestInit.body)) as { quantity: number }
      currentCart = cartWithQuantity(body.quantity)
      return json({ cart: currentCart })
    }

    if (method === "PATCH" && url.includes("/cart/items/")) {
      const body = JSON.parse(String(requestInit.body)) as { quantity: number }
      currentCart = cartWithQuantity(body.quantity)
      return json({ cart: currentCart })
    }

    if (method === "DELETE" && url.includes("/cart/items/")) {
      currentCart = cartWithQuantity(0)
      return json({ cart: currentCart })
    }

    if (method === "GET" && url.endsWith("/cart")) {
      return json({ cart: currentCart })
    }

    return json({})
  })

  return {
    fetchMock,
    requests,
    setCatalogFailure(failed: boolean) {
      catalogFailure = failed
    },
  }
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
  })
}

async function waitFor<T>(callback: () => T): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const result = callback()
      if (result) return result
    } catch (error) {
      lastError = error
    }
    await settle()
  }
  if (lastError) throw lastError
  throw new Error("Timed out waiting for embed DOM state")
}

function targetElement(handle: EmbedMountHandle): HTMLElement {
  return handle.element as HTMLElement
}

function queryWithin<T extends Element>(root: ParentNode, selector: string): T | null {
  return root.querySelector<T>(selector)
}

beforeEach(() => {
  act(() => ExportShop.unmount())
  document.body.replaceChildren()
})

afterEach(async () => {
  await act(async () => ExportShop.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe("ExportShop data attributes, shared state and scan lifecycle", () => {
  it("scans data-es-product/data-es-cart-toggle, reuses one client, and shares cart updates", async () => {
    const harness = createFetchHarness()
    document.body.innerHTML = `
      <div id="product" data-es-product="test-product" data-es-market="eu" data-es-locale="de"></div>
      <div id="second" data-es-product="test-product" data-es-market="eu" data-es-locale="de"></div>
      <button id="bag" data-es-cart-toggle data-es-cart-label="Bag" data-es-market="eu" data-es-locale="de"></button>
    `

    const handles = ExportShop.scan({
      fetch: harness.fetchMock as unknown as typeof fetch,
      basePath: "/api/commerce",
    })
    expect(handles).toHaveLength(3)
    const product = handles[0]!
    const second = handles[1]!
    const bag = handles[2]!

    await waitFor(() =>
      queryWithin<HTMLButtonElement>(targetElement(product), ".es-add-button")
    )
    await waitFor(() =>
      queryWithin<HTMLButtonElement>(targetElement(second), ".es-add-button")
    )

    const catalogUrl = harness.requests.find((request) =>
      request.url.includes("/catalog/products/test-product")
    )?.url
    expect(catalogUrl).toContain("market=eu")
    expect(catalogUrl).toContain("locale=de")
    expect(product.client).toBe(second.client)
    expect(product.client).toBe(bag.client)

    const getsBeforeRescan = harness.requests.filter((request) =>
      request.url.includes("/catalog/products/")
    ).length
    const rescanned = ExportShop.scan({
      fetch: harness.fetchMock as unknown as typeof fetch,
    })
    expect(rescanned.map((handle) => handle.element)).toEqual(
      handles.map((handle) => handle.element)
    )
    expect(
      harness.requests.filter((request) => request.url.includes("/catalog/products/"))
    ).toHaveLength(getsBeforeRescan)
    expect(document.querySelectorAll(".es-embed-root")).toHaveLength(3)

    const add = queryWithin<HTMLButtonElement>(targetElement(product), ".es-add-button")!
    act(() => add.click())
    await waitFor(() => {
      const post = harness.requests.find(
        (request) => request.init.method === "POST" && request.url.endsWith("/cart/items")
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post!.init.body))).toEqual({
        variantId: "var-1",
        quantity: 1,
        marketId: "eu",
        locale: "de",
      })
      expect(new Headers(post!.init.headers).get("Idempotency-Key")).toBeTruthy()
      return true
    })

    await waitFor(() => {
      expect(queryWithin(targetElement(bag), "[data-es-cart-count]")?.textContent).toBe("1")
      return true
    })

    const drawer = await waitFor(() =>
      queryWithin<HTMLElement>(targetElement(product), '[role="dialog"]')
    )
    expect(drawer).toBeTruthy()
    expect(drawer!.textContent).toContain("Test product")

    act(() => {
      queryWithin<HTMLButtonElement>(drawer!, '[aria-label="Close shopping bag"]')!.click()
    })
    await waitFor(() => !queryWithin(targetElement(product), '[role="dialog"]'))
  })

  it("updates labels/parameters, surfaces invalid updates, and restores the host node on unmount", async () => {
    const harness = createFetchHarness()
    const host = document.createElement("div")
    host.id = "updatable"
    host.append(document.createTextNode("Host fallback content"))
    document.body.append(host)

    const handle = ExportShop.mount(host, {
      productHandle: "handle-a",
      fetch: harness.fetchMock as unknown as typeof fetch,
    })
    await waitFor(() => queryWithin(targetElement(handle), ".es-add-button"))

    act(() => handle.update({ addLabel: "Buy now" }))
    await waitFor(() => targetElement(handle).textContent?.includes("Buy now"))

    const firstClient = handle.client
    act(() => handle.update({ locale: "fr" }))
    await waitFor(() => {
      const request = harness.requests.find((entry) =>
        entry.url.includes("/catalog/products/handle-a") && entry.url.includes("locale=fr")
      )
      expect(request).toBeTruthy()
      return true
    })
    // Catalog locale changes must not fragment the signed-cookie bag session.
    expect(handle.client).toBe(firstClient)

    act(() => handle.update({ productHandle: "" }))
    await waitFor(() =>
      queryWithin(targetElement(handle), '[role="alert"]')?.textContent?.includes(
        "product handle is required"
      )
    )

    act(() => handle.update({ productHandle: "handle-b" }))
    await waitFor(() => {
      expect(
        harness.requests.some((request) =>
          request.url.includes("/catalog/products/handle-b")
        )
      ).toBe(true)
      return queryWithin(targetElement(handle), ".es-add-button")
    })
    expect(queryWithin(targetElement(handle), '[role="alert"]')).toBeNull()

    act(() => ExportShop.unmount(handle))
    expect(host.textContent).toBe("Host fallback content")
    expect(queryWithin(host, ".es-embed-root")).toBeNull()
    expect(document.head.querySelectorAll('[data-es-embed-styles="document"]')).toHaveLength(0)

    const remounted = ExportShop.mount(host, {
      product: product(),
      fetch: harness.fetchMock as unknown as typeof fetch,
    })
    await waitFor(() => queryWithin(targetElement(remounted), ".es-add-button"))
    act(() => remounted.unmount())
    expect(host.textContent).toBe("Host fallback content")
  })
})

describe("ExportShop market-scoped actions", () => {
  it("uses distinct idempotency actions and request bodies for equal variants in different markets", async () => {
    const harness = createFetchHarness()
    const usHost = document.createElement("div")
    const euHost = document.createElement("div")
    document.body.append(usHost, euHost)
    const common = {
      product: product(),
      fetch: harness.fetchMock as unknown as typeof fetch,
    }
    const us = ExportShop.mount(usHost, { ...common, marketId: "us", locale: "en" })
    const eu = ExportShop.mount(euHost, { ...common, marketId: "eu", locale: "zh" })
    await waitFor(() => queryWithin(targetElement(us), ".es-add-button"))
    await waitFor(() => queryWithin(targetElement(eu), ".es-add-button"))

    const usButton = queryWithin<HTMLButtonElement>(targetElement(us), ".es-add-button")!
    const euButton = queryWithin<HTMLButtonElement>(targetElement(eu), ".es-add-button")!
    await act(async () => {
      usButton.click()
      euButton.click()
    })
    await waitFor(() => harness.requests.filter((r) => r.url.endsWith("/cart/items")).length === 2)

    const writes = harness.requests
      .filter((r) => r.url.endsWith("/cart/items"))
      .map((r) => ({
        key: r.init.headers instanceof Headers
          ? r.init.headers.get("idempotency-key")
          : new Headers(r.init.headers).get("idempotency-key"),
        body: JSON.parse(String(r.init.body)) as Record<string, unknown>,
      }))
    expect(writes).toHaveLength(2)
    expect(writes[0]?.body).toMatchObject({ variantId: "var-1", quantity: 1, marketId: "us", locale: "en" })
    expect(writes[1]?.body).toMatchObject({ variantId: "var-1", quantity: 1, marketId: "eu", locale: "zh" })
    expect(writes[0]?.key).toBeTruthy()
    expect(writes[1]?.key).toBeTruthy()
    expect(writes[0]?.key).not.toBe(writes[1]?.key)
  })
})

describe("ExportShop Shadow DOM", () => {
  it("puts styles in each shadow root and supports add-to-cart plus drawer quantity updates", async () => {
    const harness = createFetchHarness()
    const productHost = document.createElement("div")
    const bagHost = document.createElement("div")
    document.body.append(productHost, bagHost)

    const productMount = ExportShop.mount(productHost, {
      product: product(),
      shadowDom: true,
      theme: { colorPrimary: "#123456" },
      fetch: harness.fetchMock as unknown as typeof fetch,
    })
    const bagMount = ExportShop.mount(bagHost, {
      kind: "cart-toggle",
      shadowDom: true,
      fetch: harness.fetchMock as unknown as typeof fetch,
    })

    const productRoot = productHost.shadowRoot
    const bagRoot = bagHost.shadowRoot
    expect(productRoot).toBeTruthy()
    expect(bagRoot).toBeTruthy()
    await waitFor(() => queryWithin(productRoot!, ".es-add-button"))

    const shadowStyle = productRoot!.querySelector(
      'style[data-es-embed-styles="shadow"]'
    )
    expect(shadowStyle?.textContent).toContain("@layer exportshop")
    expect(shadowStyle?.textContent).toContain(".es-commerce")
    expect(productRoot!.querySelector(".es-commerce")?.getAttribute("style")).toContain(
      "--es-color-primary: #123456"
    )
    expect(document.head.querySelectorAll('[data-es-embed-styles="document"]')).toHaveLength(0)

    act(() => {
      queryWithin<HTMLButtonElement>(
        productRoot!,
        '[aria-label="Increase quantity for Test product"]'
      )!.click()
    })
    act(() => {
      queryWithin<HTMLButtonElement>(productRoot!, ".es-add-button")!.click()
    })

    await waitFor(() => {
      const post = harness.requests.find((request) => request.init.method === "POST")
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post!.init.body))).toMatchObject({ quantity: 2 })
      return true
    })

    const productDrawer = await waitFor(() =>
      queryWithin<HTMLElement>(productRoot!, '[role="dialog"]')
    )
    expect(productDrawer).toBeTruthy()
    expect(queryWithin(document, '[role="dialog"]')).toBeNull()

    act(() => {
      queryWithin<HTMLButtonElement>(
        productDrawer!,
        '[aria-label="Increase quantity for Test product Black"]'
      )!.click()
    })
    await waitFor(() => {
      const patch = harness.requests.find((request) => request.init.method === "PATCH")
      expect(patch).toBeTruthy()
      expect(JSON.parse(String(patch!.init.body))).toEqual({ quantity: 3 })
      return true
    })
    await waitFor(() => {
      expect(queryWithin(bagRoot!, "[data-es-cart-count]")?.textContent).toBe("3")
      return true
    })

    act(() => {
      queryWithin<HTMLButtonElement>(
        productRoot!,
        '[aria-label="Close shopping bag"]'
      )!.click()
    })
    await waitFor(() => !queryWithin(productRoot!, '[role="dialog"]'))

    act(() => {
      queryWithin<HTMLButtonElement>(bagRoot!, ".es-cart-toggle")!.click()
    })
    const bagDrawer = await waitFor(() =>
      queryWithin<HTMLElement>(bagRoot!, '[role="dialog"]')
    )
    expect(bagDrawer!.textContent).toContain("Test product")
    expect(queryWithin(productRoot!, '[role="dialog"]')).toBeNull()
    expect(productMount.client).toBe(bagMount.client)
  })
})

describe("ExportShop visible errors", () => {
  it("reports a missing target and keeps invalid configuration visible/retryable by update", async () => {
    const onError = vi.fn()
    expect(() => ExportShop.mount("#does-not-exist", { onError })).toThrow(
      /No embed target matched/
    )
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "EMBED_CONFIGURATION_ERROR" }),
      "embed.mount"
    )

    const host = document.createElement("div")
    host.id = "invalid"
    document.body.append(host)
    const handle = ExportShop.mount(host, {
      onError,
      fetch: createFetchHarness().fetchMock as unknown as typeof fetch,
    })
    await waitFor(() => {
      const alert = queryWithin(host, '[role="alert"]')
      expect(alert?.textContent).toContain("product handle is required")
      return true
    })

    act(() => handle.update({ productHandle: "test-product" }))
    await waitFor(() => queryWithin(host, ".es-add-button"))
    expect(queryWithin(host, '[role="alert"]')).toBeNull()
  })

  it("shows catalog API failure without inventing a product and retries through the existing action UI", async () => {
    const harness = createFetchHarness()
    harness.setCatalogFailure(true)
    const host = document.createElement("div")
    document.body.append(host)
    ExportShop.mount(host, {
      productHandle: "test-product",
      fetch: harness.fetchMock as unknown as typeof fetch,
    })

    await waitFor(() => {
      const alert = queryWithin(host, '[role="alert"]')
      expect(alert?.textContent).toContain("catalog temporarily offline")
      return true
    })
    expect(queryWithin(host, ".es-add-button")).toBeNull()

    harness.setCatalogFailure(false)
    act(() => {
      queryWithin<HTMLButtonElement>(host, "button")!
      const retry = Array.from(host.querySelectorAll("button")).find((button) =>
        button.textContent?.includes("Reload product")
      )
      retry!.click()
    })
    await waitFor(() => queryWithin(host, ".es-add-button"))
    expect(queryWithin(host, '[role="alert"]')).toBeNull()
  })
})

// Keep the exported option surface referenced in type-level test compilation.
export type EmbedOptionsContract = EmbedOptions
