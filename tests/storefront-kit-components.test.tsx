// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  CommerceProvider,
  type CommerceProviderProps,
} from "../packages/storefront-kit/src/commerce.js"
import { CommerceClient } from "../packages/storefront-kit/src/client.js"
import { ProductAction } from "../packages/storefront-kit/src/components/ProductAction.js"
import { CartDrawer } from "../packages/storefront-kit/src/components/CartDrawer.js"
import { Checkout } from "../packages/storefront-kit/src/components/Checkout.js"
import type { CartDTO, ProductDTO } from "../packages/storefront-kit/src/types.js"

function json(value: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(value) } as Response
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

function cart(overrides: Partial<CartDTO> = {}): CartDTO {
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
    shippingTotal: 5,
    taxTotal: 4,
    discountTotal: 0,
    itemSubtotal: 98,
    total: 107,
    items: [
      {
        id: "line-1",
        productId: "prod-1",
        productHandle: "test-product",
        variantId: "var-1",
        sku: "SKU-1",
        title: "Test product",
        variantTitle: "Black",
        quantity: 2,
        unitPrice: 49,
        subtotal: 98,
      },
    ],
    activePaymentSession: null,
    completedOrderId: null,
    ...overrides,
  }
}

interface FetchHarness {
  fetchMock: ReturnType<typeof vi.fn>
  requests: Array<{ url: string; init: RequestInit }>
}

function createFetch(
  handler?: (url: string, init: RequestInit) => Response | Promise<Response>
): FetchHarness {
  const requests: FetchHarness["requests"] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const normalizedInit = init ?? {}
    requests.push({ url, init: normalizedInit })
    if (handler) return handler(url, normalizedInit)
    return json({ cart: null })
  })
  return { fetchMock, requests }
}

function renderKit(ui: ReactNode, options: {
  fetchHarness?: FetchHarness
  cart?: CartDTO | null
  provider?: Partial<CommerceProviderProps>
} = {}) {
  const fetchHarness = options.fetchHarness ?? createFetch()
  const client = new CommerceClient({ fetch: fetchHarness.fetchMock as unknown as typeof fetch })
  const utils = render(
    <CommerceProvider client={client} initialCart={options.cart ?? null} {...options.provider}>
      {ui}
    </CommerceProvider>
  )
  return { ...utils, ...fetchHarness, client }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("ProductAction sales modes and inventory states", () => {
  it("renders add-to-cart for in-stock online purchase and posts the selected variant", async () => {
    const currentCart = cart({ items: [] })
    const harness = createFetch((url) => {
      if (url.endsWith("/cart/items")) return json({ cart: currentCart })
      return json({})
    })
    const onAdded = vi.fn()
    const onSuccess = vi.fn()
    renderKit(
      <ProductAction product={product()} onAdded={onAdded} onSuccess={onSuccess} />,
      { fetchHarness: harness }
    )

    expect((screen.getByRole("button", { name: /add to shopping bag/i }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByText("In stock")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /add to shopping bag/i }))

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1))
    const request = harness.requests.find((entry) => entry.url.endsWith("/cart/items"))
    expect(request?.init.method).toBe("POST")
    expect(JSON.parse(String(request?.init.body))).toEqual({ variantId: "var-1", quantity: 1 })
    expect(new Headers(request?.init.headers).get("Idempotency-Key")).toBeTruthy()
    expect(onSuccess).toHaveBeenCalled()
  })

  it("shows low stock and disables purchase for out-of-stock, offering waitlist", () => {
    const low = product({ variants: [variant({ inventoryStatus: "low_stock", availableQuantity: 2 })] })
    const { unmount } = renderKit(<ProductAction product={low} />)
    expect(screen.getByText(/low stock/i)).toBeTruthy()
    unmount()

    const out = product({
      variants: [variant({ inventoryStatus: "out_of_stock", availableQuantity: 0, purchasable: false })],
    })
    renderKit(<ProductAction product={out} />)
    expect(screen.getByText("Out of stock")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /add to shopping bag/i })).toBeNull()
    expect(screen.getByRole("button", { name: /notify me when available/i })).toBeTruthy()
  })

  it("renders inquiry and showcase-only without an add-to-cart action", () => {
    const inquiry = product({ salesMode: "inquiry", allowedActions: ["inquire"] })
    const { unmount } = renderKit(<ProductAction product={inquiry} />)
    expect(screen.getByRole("button", { name: /request a quote/i })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /add to shopping bag/i })).toBeNull()
    unmount()

    const showcase = product({ salesMode: "showcase_only", allowedActions: [] })
    renderKit(<ProductAction product={showcase} />)
    expect(screen.getByText("View only")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /request a quote/i })).toBeNull()
    expect(screen.queryByRole("button", { name: /notify me when available/i })).toBeNull()
  })

  it("renders catalog loading and reloadable error states", async () => {
    const harness = createFetch(async () => json({ code: "BACKEND_UNAVAILABLE", error: "offline" }, 503))
    renderKit(<ProductAction productHandle="remote-product" />, { fetchHarness: harness })
    expect(screen.getByText(/loading product availability/i)).toBeTruthy()
    expect(await screen.findByText("offline")).toBeTruthy()
    expect(screen.getByRole("button", { name: /reload product/i })).toBeTruthy()
  })
})

describe("CartDrawer quantity and totals", () => {
  it("changes quantity to N, removes a line, and exposes checkout", async () => {
    let currentCart = cart()
    const harness = createFetch((url, init) => {
      if (init.method === "PATCH") {
        currentCart = {
          ...currentCart,
          items: currentCart.items.map((line) => ({ ...line, quantity: 3, subtotal: 147 })),
          itemSubtotal: 147,
          total: 156,
        }
        return json({ cart: currentCart })
      }
      if (init.method === "DELETE") {
        currentCart = { ...currentCart, items: [], itemSubtotal: 0, total: 0 }
        return json({ cart: currentCart })
      }
      return json({ cart: currentCart })
    })
    const onCheckout = vi.fn()
    renderKit(<CartDrawer open onCheckout={onCheckout} />, {
      fetchHarness: harness,
      cart: currentCart,
    })

    expect(screen.getByText(/shopping bag/i)).toBeTruthy()
    expect(screen.getAllByText("US$98.00").length).toBeGreaterThan(0)
    const quantityInput = screen.getByRole("spinbutton", {
      name: /quantity for test product/i,
    }) as HTMLInputElement
    fireEvent.change(quantityInput, { target: { value: "3" } })

    await waitFor(() => {
      const patch = harness.requests.find((entry) => entry.init.method === "PATCH")
      expect(patch?.url).toContain("/cart/items/line-1")
      expect(JSON.parse(String(patch?.init.body))).toEqual({ quantity: 3 })
      expect(new Headers(patch?.init.headers).get("Idempotency-Key")).toBeTruthy()
      expect((quantityInput as HTMLInputElement).value).toBe("3")
    })

    fireEvent.click(screen.getByRole("button", { name: /go to checkout/i }))
    expect(onCheckout).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: /remove/i }))
    await waitFor(() => {
      const deletion = harness.requests.find((entry) => entry.init.method === "DELETE")
      expect(deletion?.url).toContain("/cart/items/line-1")
      expect(new Headers(deletion?.init.headers).get("Idempotency-Key")).toBeTruthy()
    })
  })
})

describe("Checkout address and payment boundary", () => {
  it("supports independent billing and explicit marketing opt-in", async () => {
    const harness = createFetch(() => json({ cart: cart() }))
    renderKit(<Checkout />, {
      fetchHarness: harness,
      cart: cart(),
    })

    const email = document.querySelector('input[name="email"]') as HTMLInputElement
    fireEvent.change(email, { target: { value: "buyer@example.com" } })
    const sameAsShipping = screen.getByLabelText(/billing address is the same as shipping/i)
    fireEvent.click(sameAsShipping)
    expect(await screen.findByText("Billing address")).toBeTruthy()
    const marketing = screen.getByLabelText(/send me marketing emails/i) as HTMLInputElement
    expect(marketing.checked).toBe(false)
    fireEvent.click(marketing)
    expect(marketing.checked).toBe(true)
  })

  it("creates a payment session but does not enable unconfirmed completion", async () => {
    const withSession = cart({
      shippingOptionId: "standard",
      activePaymentSession: {
        sessionId: "ps-1",
        providerId: "stripe",
        amountSnapshot: 107,
        currencyCode: "USD",
        clientSecret: "test-secret",
        status: "active",
      },
    })
    const harness = createFetch(() => json({ cart: withSession }))
    renderKit(<Checkout step="payment" defaultPaymentProviderId="stripe" />, {
      fetchHarness: harness,
      cart: withSession,
    })

    expect(await screen.findByText(/host payment ui mount point/i)).toBeTruthy()
    const complete = screen.getByRole("button", { name: /host payment confirmation required/i })
    expect((complete as HTMLButtonElement).disabled).toBe(true)
    const before = harness.requests.filter((entry) => entry.url.endsWith("/checkout/complete")).length
    fireEvent.click(complete)
    expect(harness.requests.filter((entry) => entry.url.endsWith("/checkout/complete")).length).toBe(before)
  })
})
