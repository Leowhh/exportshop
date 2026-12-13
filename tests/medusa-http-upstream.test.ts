import { PlatformError } from "@exportshop/commerce-core"
import { normalizeMajorCurrencyAmount } from "@exportshop/tenant-config"
import { describe, expect, it, vi } from "vitest"
import {
  MEDUSA_HTTP_CAPABILITIES,
  MedusaHttpUpstreamEngine,
  type MedusaHttpUpstreamOptions,
} from "@exportshop/storefront-sdk"
import templateTenant from "../templates/tenant/tenant.config.js"

const PUBLISHABLE_KEY = "pk_test_server_only"
const ADMIN_KEY = "sk_test_must_not_leak"

const address = {
  firstName: "Ada",
  lastName: "Lovelace",
  address1: "1 Analytical Way",
  address2: "Floor 2",
  city: "London",
  province: "Greater London",
  postalCode: "SW1A 1AA",
  countryCode: "GB",
  phone: "+44000000000",
  company: "Analytical Ltd",
}

function product(overrides: Record<string, unknown> = {}) {
  return {
    id: "prod_1",
    handle: "architect-lamp",
    external_id: "external-lamp-1",
    title: "Architect Lamp",
    description: "A articulated lamp",
    thumbnail: "https://cdn.example.com/lamp-thumb.jpg",
    images: [{ id: "img_1", url: "https://cdn.example.com/lamp.jpg" }],
    collection: { id: "col_1", handle: "lighting" },
    categories: [{ id: "cat_1", handle: "essential" }],
    metadata: { sales_mode: "online_purchase", external_ref: "meta-ref" },
    options: [{ id: "opt_color", title: "Finish" }],
    variants: [
      {
        id: "var_1",
        sku: "LAMP-BRASS",
        title: "Brass",
        options: [{ option_id: "opt_color", value: "Brass" }],
        manage_inventory: true,
        allow_backorder: false,
        inventory_quantity: 2,
        calculated_price: {
          currency_code: "usd",
          calculated_amount: 280.5,
          is_calculated_price_tax_inclusive: false,
        },
      },
      {
        id: "var_2",
        sku: "LAMP-STONE",
        title: "Stone",
        options: [{ option_id: "opt_color", value: "Stone" }],
        manage_inventory: true,
        allow_backorder: false,
        inventory_quantity: 0,
        calculated_price: {
          currency_code: "usd",
          calculated_amount: 240,
          is_calculated_price_tax_inclusive: false,
        },
      },
    ],
    ...overrides,
  }
}

function cart(overrides: Record<string, unknown> = {}) {
  return {
    id: "cart_1",
    currency_code: "gbp",
    locale: "en",
    email: "buyer@example.com",
    metadata: { exportshop_market_id: "uk" },
    shipping_address: {
      first_name: "Ada",
      last_name: "Lovelace",
      address_1: "1 Analytical Way",
      address_2: "Floor 2",
      city: "London",
      province: "Greater London",
      postal_code: "SW1A 1AA",
      country_code: "gb",
      phone: "+44000000000",
      company: "Analytical Ltd",
    },
    billing_address: {
      first_name: "Ada",
      last_name: "Lovelace",
      address_1: "1 Analytical Way",
      address_2: "Floor 2",
      city: "London",
      province: "Greater London",
      postal_code: "SW1A 1AA",
      country_code: "gb",
      phone: "+44000000000",
      company: "Analytical Ltd",
    },
    shipping_methods: [{ id: "sm_1", shipping_option_id: "ship_standard" }],
    shipping_total: 15,
    tax_total: 22.44,
    discount_total: 10,
    item_subtotal: 280.5,
    total: 307.94,
    items: [
      {
        id: "line_1",
        product_id: "prod_1",
        product_handle: "architect-lamp",
        variant_id: "var_1",
        variant_sku: "LAMP-BRASS",
        product_title: "Architect Lamp",
        variant_title: "Brass",
        quantity: 1,
        unit_price: 280.5,
        subtotal: 280.5,
        is_tax_inclusive: false,
      },
    ],
    ...overrides,
  }
}

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  })
}

function createEngine(
  fetchMock: typeof fetch,
  options: Partial<MedusaHttpUpstreamOptions> = {}
) {
  return new MedusaHttpUpstreamEngine({
    tenant: templateTenant,
    baseUrl: "https://medusa.example.com/",
    publishableKey: PUBLISHABLE_KEY,
    adminApiKey: ADMIN_KEY,
    regionId: "reg_us",
    fetch: fetchMock,
    ...options,
  })
}

function requestsOf(fetchMock: ReturnType<typeof vi.fn>): Request[] {
  return fetchMock.mock.calls.map(([input, init]) =>
    input instanceof Request ? input : new Request(String(input), init)
  )
}

describe("MedusaHttpUpstreamEngine catalog", () => {
  it("uses publishable auth, locale headers, region/country query and maps product money/inventory/options", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/product-categories")) {
        return json({
          product_categories: [
            {
              id: "cat_1",
              handle: "essential",
              name: "Essential",
              description: "Ready to ship",
              rank: 2,
              metadata: { sales_mode: "online_purchase" },
            },
          ],
          count: 1,
        })
      }
      if (url.pathname.endsWith("/products")) {
        return json({ products: [product()], count: 1 })
      }
      throw new Error(`Unexpected URL ${url.toString()}`)
    }) as unknown as typeof fetch

    const engine = createEngine(fetchMock)
    const products = await engine.listProducts({
      marketId: "us",
      locale: "en",
      categoryHandle: "essential",
    })

    expect(products).toHaveLength(1)
    expect(products[0]).toMatchObject({
      id: "prod_1",
      handle: "architect-lamp",
      externalRef: "external-lamp-1",
      categoryHandles: ["essential"],
      salesMode: "online_purchase",
      allowedActions: ["add_to_cart"],
      currencyCode: "usd",
      taxInclusive: false,
      minPrice: 240,
    })
    expect(products[0]!.images).toEqual([
      "https://cdn.example.com/lamp-thumb.jpg",
      "https://cdn.example.com/lamp.jpg",
    ])
    expect(products[0]!.variants[0]).toMatchObject({
      variantId: "var_1",
      sku: "LAMP-BRASS",
      options: { Finish: "Brass" },
      price: 280.5,
      availableQuantity: 2,
      inventoryStatus: "low_stock",
      purchasable: true,
    })
    expect(products[0]!.variants[1]).toMatchObject({
      price: 240,
      availableQuantity: 0,
      inventoryStatus: "out_of_stock",
      purchasable: false,
    })

    const requests = requestsOf(fetchMock as unknown as ReturnType<typeof vi.fn>)
    const productRequest = requests.find((request) => request.url.includes("/store/products?"))!
    const url = new URL(productRequest.url)
    expect(productRequest.headers.get("x-publishable-api-key")).toBe(PUBLISHABLE_KEY)
    expect(productRequest.headers.get("x-medusa-locale")).toBe("en")
    expect(productRequest.headers.get("authorization")).toBeNull()
    expect(url.origin + url.pathname).toBe("https://medusa.example.com/store/products")
    expect(url.searchParams.get("region_id")).toBe("reg_us")
    expect(url.searchParams.get("country_code")).toBe("us")
    expect(url.searchParams.get("locale")).toBe("en")
    expect(url.searchParams.get("category_id")).toBe("cat_1")
    expect(url.searchParams.get("fields")).toContain("*variants.calculated_price")
    expect(url.searchParams.get("fields")).toContain("+variants.inventory_quantity")
  })

  it("resolves a category by handle and returns null for an empty result", async () => {
    const fetchMock = vi.fn(async () =>
      json({ product_categories: [], count: 0 })
    ) as unknown as typeof fetch
    const engine = createEngine(fetchMock)

    await expect(
      engine.getCategoryByHandle({ handle: "missing", locale: "zh" })
    ).resolves.toBeNull()

    const request = requestsOf(fetchMock as unknown as ReturnType<typeof vi.fn>)[0]!
    const url = new URL(request.url)
    expect(url.pathname).toBe("/store/product-categories")
    expect(url.searchParams.get("handle")).toBe("missing")
    expect(url.searchParams.get("locale")).toBe("zh")
    expect(request.headers.get("x-medusa-locale")).toBe("zh")
  })

  it("maps category sales mode and safely degrades unpriced online products to inquiry", async () => {
    const unpriced = product({
      metadata: {},
      categories: [{ id: "cat_bespoke", handle: "bespoke" }],
      variants: [
        {
          id: "var_custom",
          sku: "CUSTOM-1",
          title: "Custom",
          manage_inventory: false,
          calculated_price: {},
        },
      ],
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/product-categories")) {
        return json({
          product_categories: [
            {
              id: "cat_bespoke",
              handle: "bespoke",
              name: "Bespoke",
              rank: 1,
              metadata: { default_sales_mode: "inquiry", cover_image: "cover.jpg" },
            },
          ],
          count: 1,
        })
      }
      if (url.pathname.endsWith("/products")) return json({ products: [unpriced], count: 1 })
      throw new Error(`Unexpected ${url}`)
    }) as unknown as typeof fetch
    const engine = createEngine(fetchMock)

    const categories = await engine.listCategories({ locale: "en" })
    expect(categories[0]).toMatchObject({
      handle: "bespoke",
      coverImage: "cover.jpg",
      defaultSalesMode: "inquiry",
    })
    const [result] = await engine.listProducts({ marketId: "us", locale: "en" })
    expect(result).toMatchObject({
      salesMode: "inquiry",
      allowedActions: ["inquire"],
      minPrice: null,
    })
    expect(result!.variants[0]).toMatchObject({
      availableQuantity: null,
      inventoryStatus: "in_stock",
      purchasable: false,
    })
  })

  it("normalizes JPY and supports explicitly configured minor-unit compatibility responses", async () => {
    const jpyProduct = product({
      variants: [
        {
          id: "var_jpy",
          sku: "JPY-1",
          title: "Japan",
          manage_inventory: false,
          calculated_price: { currency_code: "jpy", calculated_amount: 42_000 },
        },
      ],
    })
    const fetchMock = vi.fn(async () => json({ products: [jpyProduct], count: 1 })) as unknown as typeof fetch
    const engine = createEngine(fetchMock, {
      regionId: "reg_jp",
      regionIds: { jp: "reg_jp" },
    })

    const [result] = await engine.listProducts({ marketId: "jp", locale: "ja" })
    expect(result!.currencyCode).toBe("jpy")
    expect(result!.minPrice).toBe(42_000)

    const minorProduct = product({
      variants: [
        {
          id: "var_cents",
          sku: "CENTS-1",
          title: "Cents",
          manage_inventory: false,
          calculated_price: { currency_code: "usd", calculated_amount: 28_050 },
        },
      ],
    })
    const minorFetch = vi.fn(async () => json({ products: [minorProduct], count: 1 })) as unknown as typeof fetch
    const minorEngine = createEngine(minorFetch, { amountUnit: "minor" })
    const [minor] = await minorEngine.listProducts({ marketId: "us", locale: "en" })
    expect(minor!.minPrice).toBe(normalizeMajorCurrencyAmount(280.5, "usd"))
  })
})

describe("MedusaHttpUpstreamEngine cart and checkout", () => {
  it("creates carts with resolved region/currency without forwarding client idempotency keys", async () => {
    const fetchMock = vi.fn(async () =>
      json({
        cart: cart({
          id: "cart_new",
          currency_code: "usd",
          metadata: { exportshop_market_id: "us" },
        }),
      })
    ) as unknown as typeof fetch
    const engine = createEngine(fetchMock)

    const result = await engine.createCart({ marketId: "us", locale: "en" })
    expect(result.id).toBe("cart_new")
    expect(result.marketId).toBe("us")

    const request = requestsOf(fetchMock as unknown as ReturnType<typeof vi.fn>)[0]!
    expect(request.method).toBe("POST")
    expect(new URL(request.url).pathname).toBe("/store/carts")
    expect(request.headers.get("idempotency-key")).toBeNull()
    expect(JSON.parse(await request.text())).toMatchObject({
      region_id: "reg_us",
      currency_code: "usd",
      locale: "en",
      metadata: { exportshop_market_id: "us" },
    })
  })

  it("maps cart totals/addresses/lines and treats completed carts and 404 as null", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/store/carts/missing")) {
        return json({ message: "Not found" }, { status: 404 })
      }
      if (url.pathname.endsWith("/store/carts/completed")) {
        return json({ cart: cart({ id: "completed", completed_at: "2026-12-13T00:00:00Z" }) })
      }
      return json({ cart: cart() })
    }) as unknown as typeof fetch
    const engine = createEngine(fetchMock)

    const mapped = await engine.getCart("cart_1")
    expect(mapped).toMatchObject({
      id: "cart_1",
      marketId: "uk",
      currencyCode: "gbp",
      email: "buyer@example.com",
      billingSameAsShipping: true,
      shippingOptionId: "ship_standard",
      shippingTotal: 15,
      taxTotal: 22.44,
      discountTotal: 10,
      itemSubtotal: 280.5,
      total: 307.94,
      activePaymentSession: null,
    })
    expect(mapped!.shippingAddress).toMatchObject({
      firstName: "Ada",
      countryCode: "gb",
      address1: "1 Analytical Way",
    })
    expect(mapped!.items[0]).toMatchObject({
      id: "line_1",
      variantId: "var_1",
      sku: "LAMP-BRASS",
      unitPrice: 280.5,
      subtotal: 280.5,
    })
    await expect(engine.getCart("missing")).resolves.toBeNull()
    await expect(engine.getCart("completed")).resolves.toBeNull()
  })

  it("covers add/update/remove, addresses and shipping endpoints and request bodies", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(String(input), init)
      const url = new URL(request.url)
      if (request.method === "GET") return json({ cart: cart() })
      if (request.method === "DELETE") return json({ parent: cart({ items: [] }) })
      if (url.pathname.endsWith("/store/carts/cart_1")) {
        return json({ cart: cart({ email: "ada@example.com" }) })
      }
      return json({ cart: cart() })
    }) as unknown as typeof fetch
    const engine = createEngine(fetchMock)

    await engine.addCartItem({ cartId: "cart_1", variantId: "var_1", quantity: 2 })
    await engine.setCartItemQuantity({ cartId: "cart_1", lineId: "line_1", quantity: 3 })
    await engine.removeCartItem({ cartId: "cart_1", lineId: "line_1" })
    await engine.setCheckoutAddresses({
      cartId: "cart_1",
      email: "ADA@EXAMPLE.COM",
      shippingAddress: address,
      marketingOptIn: true,
    })
    await engine.setShippingMethod({
      cartId: "cart_1",
      shippingOptionId: "ship_standard",
    })

    const requests = requestsOf(fetchMock as unknown as ReturnType<typeof vi.fn>)
    const writeRequests = requests.filter((request) => request.method !== "GET")
    expect(writeRequests.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      "POST /store/carts/cart_1/line-items",
      "POST /store/carts/cart_1/line-items/line_1",
      "DELETE /store/carts/cart_1/line-items/line_1",
      "POST /store/carts/cart_1",
      "POST /store/carts/cart_1/shipping-methods",
    ])
    for (const request of writeRequests) {
      expect(request.headers.get("idempotency-key")).toBeNull()
    }
    expect(JSON.parse(await writeRequests[0]!.text())).toEqual({ variant_id: "var_1", quantity: 2 })
    expect(JSON.parse(await writeRequests[1]!.text())).toEqual({ quantity: 3 })
    const addressBody = JSON.parse(await writeRequests[3]!.text())
    expect(addressBody).toMatchObject({
      email: "ada@example.com",
      shipping_address: { first_name: "Ada", address_1: "1 Analytical Way", country_code: "gb" },
      billing_address: { first_name: "Ada" },
      metadata: { exportshop_market_id: "uk", marketing_opt_in: true },
    })
    expect(JSON.parse(await writeRequests[4]!.text())).toEqual({ option_id: "ship_standard" })
  })

  it("enforces market country and explicit strict-region marketing consent before address update", async () => {
    const fetchMock = vi.fn(async () => json({ cart: cart() })) as unknown as typeof fetch
    const engine = createEngine(fetchMock)

    const unsupportedCountry = await engine
      .setCheckoutAddresses({
        cartId: "cart_1",
        email: "buyer@example.com",
        shippingAddress: { ...address, countryCode: "FR" },
      })
      .catch((caught: unknown) => caught)
    expect(unsupportedCountry).toMatchObject({ code: "SHIPPING_UNAVAILABLE", statusCode: 422 })
    expect(fetchMock).toHaveBeenCalledTimes(1) // only the pre-update GET

    await engine.setCheckoutAddresses({
      cartId: "cart_1",
      email: "buyer@example.com",
      shippingAddress: address,
    })
    const updateRequest = requestsOf(fetchMock as unknown as ReturnType<typeof vi.fn>)
      .find((request) => request.method === "POST")!
    const body = JSON.parse(await updateRequest.text())
    expect(body.metadata).toMatchObject({
      exportshop_market_id: "uk",
      marketing_opt_in: false,
    })
  })
})

describe("MedusaHttpUpstreamEngine errors and unsupported capabilities", () => {
  it.each([
    [401, "AUTH_REQUIRED", 401],
    [403, "AUTH_REQUIRED", 403],
    [409, "INSUFFICIENT_INVENTORY", 409],
    [429, "RATE_LIMITED", 429],
    [500, "BACKEND_UNAVAILABLE", 503],
  ])("maps HTTP %s to %s", async (status, code, expectedStatus) => {
    const fetchMock = vi.fn(async () =>
      json(
        {
          code: status === 409 ? "insufficient_inventory" : "upstream_error",
          message: status === 409 ? "Not enough stock" : "failure",
          request_id: "req_provider_123",
        },
        { status }
      )
    ) as unknown as typeof fetch
    const engine = createEngine(fetchMock)

    const error = await engine.getCart("cart_1").catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PlatformError)
    expect(error).toMatchObject({ code, statusCode: expectedStatus })
    expect((error as PlatformError).details).toMatchObject({
      provider: "medusa",
      requestId: "req_provider_123",
      upstreamStatus: status,
    })
    expect(JSON.stringify(error)).not.toContain(PUBLISHABLE_KEY)
    expect(JSON.stringify(error)).not.toContain(ADMIN_KEY)
  })

  it("maps validation/shipping and price conflicts to business errors without leaking response secrets", async () => {
    const shippingFetch = vi.fn(async () =>
      json({ message: "Shipping option unavailable for country" }, { status: 422 })
    ) as unknown as typeof fetch
    const shippingEngine = createEngine(shippingFetch)
    const shippingError = await shippingEngine
      .setShippingMethod({ cartId: "cart_1", shippingOptionId: "ship_bad" })
      .catch((caught: unknown) => caught)
    expect(shippingError).toMatchObject({ code: "SHIPPING_UNAVAILABLE", statusCode: 422 })

    const priceFetch = vi.fn(async () =>
      json({ message: "Cart price changed" }, { status: 409 })
    ) as unknown as typeof fetch
    const priceEngine = createEngine(priceFetch)
    const priceError = await priceEngine
      .addCartItem({ cartId: "cart_1", variantId: "var_1", quantity: 1 })
      .catch((caught: unknown) => caught)
    expect(priceError).toMatchObject({ code: "PRICE_CHANGED", statusCode: 409 })
  })

  it("maps generic 400/422 catalog validation and write 404s without returning null", async () => {
    const badRequestFetch = vi.fn(async () =>
      json({ message: "Invalid category filter" }, { status: 400 })
    ) as unknown as typeof fetch
    const badRequestEngine = createEngine(badRequestFetch)
    const badRequest = await badRequestEngine
      .listProducts({ marketId: "us", locale: "en" })
      .catch((caught: unknown) => caught)
    expect(badRequest).toMatchObject({ code: "PRODUCT_UNAVAILABLE", statusCode: 400 })

    const missingCartFetch = vi.fn(async () =>
      json({ message: "Cart not found" }, { status: 404 })
    ) as unknown as typeof fetch
    const missingCartEngine = createEngine(missingCartFetch)
    const missingCart = await missingCartEngine
      .setShippingMethod({ cartId: "cart_missing", shippingOptionId: "ship_1" })
      .catch((caught: unknown) => caught)
    expect(missingCart).toMatchObject({ code: "PRODUCT_UNAVAILABLE", statusCode: 404 })
  })

  it("fails explicitly for payment completion, orders, returns, waitlist, inquiry and account methods", async () => {
    const fetchMock = vi.fn() as unknown as typeof fetch
    const engine = createEngine(fetchMock)
    const unsupported: Array<[keyof typeof MEDUSA_HTTP_CAPABILITIES, () => Promise<unknown>]> = [
      ["createOrReusePaymentSession", () => engine.createOrReusePaymentSession({ cartId: "cart_1", providerId: "stripe" })],
      ["completeCheckout", () => engine.completeCheckout({ cartId: "cart_1" })],
      ["getOrder", () => engine.getOrder("order_1")],
      ["submitReturnRequest", () => engine.submitReturnRequest({ orderId: "order_1", lineId: "line_1", quantity: 1, reason: "damaged" })],
      ["submitWaitlist", () => engine.submitWaitlist({ productHandle: "p", variantId: "v", email: "a@example.com", locale: "en" })],
      ["submitInquiry", () => engine.submitInquiry({ productHandle: "p", variantId: "v", channel: "email", contact: "a@example.com", locale: "en", pageUrl: "https://example.com/p" })],
      ["requestEmailOtp", () => engine.requestEmailOtp({ email: "a@example.com", locale: "en", purpose: "login" })],
      ["verifyEmailOtp", () => engine.verifyEmailOtp({ challengeId: "c", code: "123456" })],
      ["authenticateVerifiedOAuthOrHostSso", () => engine.authenticateVerifiedOAuthOrHostSso({ email: "a@example.com", provider: "google" })],
      ["registerUnverifiedCustomer", () => engine.registerUnverifiedCustomer({ email: "a@example.com" })],
      ["claimGuestOrders", () => engine.claimGuestOrders("cus_1")],
      ["getCustomerProfile", () => engine.getCustomerProfile("cus_1")],
    ]

    for (const [capability, invoke] of unsupported) {
      const error = await invoke().catch((caught: unknown) => caught)
      expect(error, capability).toMatchObject({
        name: "PlatformError",
        code: "BACKEND_UNAVAILABLE",
        statusCode: 503,
        details: { capability, supported: false },
      })
    }
    expect(fetchMock).not.toHaveBeenCalled()
    expect(engine.capabilities.createOrReusePaymentSession).toBe("unsupported")
    expect(engine.capabilities.listProducts).toBe("supported")
  })

  it("does not place the admin key on Store requests and supports explicit Admin region lookup", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname === "/admin/regions") {
        return json({ regions: [{ id: "reg_admin_us", currency_code: "usd", countries: [{ iso_2: "us" }] }], count: 1 })
      }
      return json({ products: [], count: 0 })
    }) as unknown as typeof fetch
    const engine = createEngine(fetchMock, {
      regionId: undefined,
      regionLookup: "admin",
    })

    await engine.listProducts({ marketId: "us", locale: "en" })
    const requests = requestsOf(fetchMock as unknown as ReturnType<typeof vi.fn>)
    const admin = requests.find((request) => new URL(request.url).pathname === "/admin/regions")!
    expect(admin.headers.get("authorization")).toBe(`Bearer ${ADMIN_KEY}`)
    expect(admin.headers.get("x-publishable-api-key")).toBeNull()
    const store = requests.find((request) => new URL(request.url).pathname === "/store/products")!
    expect(store.headers.get("authorization")).toBeNull()
    expect(store.headers.get("x-publishable-api-key")).toBe(PUBLISHABLE_KEY)
    expect(new URL(store.url).searchParams.get("region_id")).toBe("reg_admin_us")
  })
})
