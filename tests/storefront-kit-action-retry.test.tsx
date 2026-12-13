// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as ts from "typescript"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { CommerceClient } from "../packages/storefront-kit/src/client.js"
import {
  CommerceProvider,
  type CommerceProviderProps,
} from "../packages/storefront-kit/src/commerce.js"
import { Checkout } from "../packages/storefront-kit/src/components/Checkout.js"
import { OrderConfirmation } from "../packages/storefront-kit/src/components/OrderConfirmation.js"
import { useOrder } from "../packages/storefront-kit/src/hooks/index.js"
import type { CartDTO, OrderDTO } from "../packages/storefront-kit/src/types.js"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const packageSource = path.join(root, "packages", "storefront-kit", "src")

function json(value: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(value),
  } as Response
}

function cart(overrides: Partial<CartDTO> = {}): CartDTO {
  return {
    id: "cart-1",
    marketId: "us",
    locale: "en",
    currencyCode: "USD",
    taxInclusive: false,
    email: "buyer@example.com",
    shippingAddress: null,
    billingAddress: null,
    billingSameAsShipping: true,
    marketingOptIn: false,
    shippingOptionId: "standard",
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
    activePaymentSession: {
      sessionId: "ps-1",
      providerId: "stripe",
      amountSnapshot: 107,
      currencyCode: "USD",
      clientSecret: "test-secret",
      status: "active",
    },
    completedOrderId: null,
    ...overrides,
  }
}

function order(id: string): OrderDTO {
  return {
    id,
    cartId: `cart-${id}`,
    email: "buyer@example.com",
    customerId: null,
    locale: "en",
    currencyCode: "USD",
    totalAmount: 107,
    paymentStatus: "captured",
    fulfillmentStatus: "not_fulfilled",
    platformStatus: "confirmed",
    items: [],
    shippingAddress: {},
    billingAddress: {},
    createdAt: "2026-01-01T00:00:00.000Z",
  }
}

interface FetchHarness {
  fetchMock: ReturnType<typeof vi.fn>
  requests: Array<{ url: string; init: RequestInit }>
}

function createFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>
): FetchHarness {
  const requests: FetchHarness["requests"] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const normalizedInit = init ?? {}
    requests.push({ url, init: normalizedInit })
    return handler(url, normalizedInit)
  })
  return { fetchMock, requests }
}

function idempotencyKey(request: { init: RequestInit }): string | null {
  return new Headers(request.init.headers).get("Idempotency-Key")
}

function renderKit(
  ui: ReactNode,
  options: { fetchHarness: FetchHarness; provider?: Partial<CommerceProviderProps> }
) {
  const { fetchHarness } = options
  const client = new CommerceClient({ fetch: fetchHarness.fetchMock as unknown as typeof fetch })
  const wrap = (children: ReactNode) => (
    <CommerceProvider client={client} initialCart={cart()} {...options.provider}>
      {children}
    </CommerceProvider>
  )
  const utils = render(wrap(ui))
  return {
    ...utils,
    client,
    rerenderKit(next: ReactNode) {
      utils.rerender(wrap(next))
    },
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("I-1 mutation action propagation", () => {
  it("keeps the Checkout complete key through Retry and rotates it when paymentRef changes", async () => {
    const harness = createFetch(() =>
      json({ code: "BACKEND_UNAVAILABLE", error: "complete temporarily unavailable" }, 503)
    )
    renderKit(
      <Checkout
        step="payment"
        defaultPaymentProviderId="stripe"
        renderPayment={({ complete }) => (
          <button
            type="button"
            onClick={() => void complete().catch(() => undefined)}
          >
            Host confirm
          </button>
        )}
      />,
      { fetchHarness: harness }
    )

    const paymentRef = document.querySelector('input[name="paymentRef"]') as HTMLInputElement
    fireEvent.change(paymentRef, { target: { value: "pay-1" } })
    fireEvent.click(screen.getByRole("button", { name: "Host confirm" }))

    await screen.findByText("complete temporarily unavailable")
    await waitFor(() => expect(harness.requests).toHaveLength(1))
    const firstKey = idempotencyKey(harness.requests[0]!)
    expect(firstKey).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: /try again with the same request/i }))
    await waitFor(() => expect(harness.requests).toHaveLength(2))
    expect(idempotencyKey(harness.requests[1]!)).toBe(firstKey)
    await screen.findByRole("button", { name: /try again with the same request/i })

    const changedRef = document.querySelector('input[name="paymentRef"]') as HTMLInputElement
    fireEvent.change(changedRef, { target: { value: "pay-2" } })
    fireEvent.click(screen.getByRole("button", { name: "Host confirm" }))

    await waitFor(() => expect(harness.requests).toHaveLength(3))
    const changedRequest = harness.requests[2]!
    expect(idempotencyKey(changedRequest)).not.toBe(firstKey)
    expect(JSON.parse(String(changedRequest.init.body))).toEqual({ paymentRef: "pay-2" })
  })

  it("passes an injected action at every internal CommerceClient mutation call site", async () => {
    const files = await sourceFiles(packageSource)
    const clientFile = path.join(packageSource, "client.ts")
    const clientSource = await readFile(clientFile, "utf8")
    const clientAst = ts.createSourceFile(
      clientFile,
      clientSource,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    )
    const mutationOptionsIndex = new Map<string, number>()
    const failures: string[] = []

    for (const statement of clientAst.statements) {
      if (!ts.isClassDeclaration(statement) || statement.name?.text !== "CommerceClient") continue
      for (const member of statement.members) {
        if (!ts.isMethodDeclaration(member) || !member.name || !ts.isIdentifier(member.name)) continue
        const name = member.name.text
        let performsWrite = name === "rawRequest" // rawRequest accepts a dynamic HTTP method.
        const inspectClientRequest = (node: ts.Node) => {
          if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
            node.expression.name.text === "request"
          ) {
            const method = node.arguments[0]?.getText(clientAst).replace(/["']/g, "")
            if (method === "POST" || method === "PATCH" || method === "DELETE") {
              performsWrite = true
            }
          }
          ts.forEachChild(node, inspectClientRequest)
        }
        if (member.body) inspectClientRequest(member.body)
        if (!performsWrite) continue

        const optionsIndex = member.parameters.findIndex(
          (parameter) => parameter.name.getText(clientAst) === "options"
        )
        if (optionsIndex < 0) {
          failures.push(`client.${name} performs a write without an options parameter`)
        } else {
          mutationOptionsIndex.set(name, optionsIndex)
        }
      }
    }

    // Guards against an AST/traversal regression that finds no methods at all.
    expect(mutationOptionsIndex.size).toBeGreaterThanOrEqual(18)
    expect(mutationOptionsIndex.has("completeCheckout")).toBe(true)
    expect(mutationOptionsIndex.has("verifyAccountOtp")).toBe(true)

    let checkedCalls = 0

    for (const file of files) {
      const source = await readFile(file, "utf8")
      const sourceFile = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      )

      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          mutationOptionsIndex.has(node.expression.name.text)
        ) {
          checkedCalls += 1
          const method = node.expression.name.text
          const optionsIndex = mutationOptionsIndex.get(method)!
          const optionsArgument = node.arguments[optionsIndex]
          const actionProperty =
            optionsArgument && ts.isObjectLiteralExpression(optionsArgument)
              ? optionsArgument.properties.find(
                  (property) =>
                    (ts.isShorthandPropertyAssignment(property) &&
                      property.name.text === "action") ||
                    (ts.isPropertyAssignment(property) && property.name.getText(sourceFile) === "action")
                )
              : undefined

          const location = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
          const label = `${path.relative(root, file)}:${location.line + 1} ${method}`

          if (!actionProperty) {
            failures.push(`${label} does not pass an explicit action in options`)
          } else {
            const actionExpression = ts.isShorthandPropertyAssignment(actionProperty)
              ? actionProperty.name.text
              : ts.isPropertyAssignment(actionProperty)
                ? actionProperty.initializer.getText(sourceFile)
                : ""
            let functionLike: ts.Node | undefined = node
            while (
              functionLike &&
              !ts.isArrowFunction(functionLike) &&
              !ts.isFunctionExpression(functionLike) &&
              !ts.isMethodDeclaration(functionLike)
            ) {
              functionLike = functionLike.parent
            }
            const parameterNames =
              functionLike &&
              (ts.isArrowFunction(functionLike) ||
                ts.isFunctionExpression(functionLike) ||
                ts.isMethodDeclaration(functionLike))
                ? functionLike.parameters.map((parameter) => parameter.name.getText(sourceFile))
                : []
            const injected =
              parameterNames.includes(actionExpression) ||
              (actionExpression.endsWith(".action") &&
                parameterNames.includes(actionExpression.slice(0, -".action".length)))
            if (!injected) {
              failures.push(`${label} action "${actionExpression}" is not a function parameter`)
            }
          }
        }
        ts.forEachChild(node, visit)
      }

      visit(sourceFile)
    }

    expect(failures).toEqual([])
    expect(checkedCalls).toBeGreaterThanOrEqual(18)
  })
})

describe("I-3 order identity changes", () => {
  it("hides the previous order immediately and surfaces the new order request failure", async () => {
    const first = order("order-1")
    const harness = createFetch((url) => {
      if (url.endsWith("/orders/order-1")) return json({ order: first })
      return json({ code: "BACKEND_UNAVAILABLE", error: "second order unavailable" }, 503)
    })
    const view = (orderId: string) => <OrderConfirmation orderId={orderId} />
    const rendered = renderKit(view("order-1"), { fetchHarness: harness })

    expect(await screen.findByText("Order order-1")).toBeTruthy()
    rendered.rerenderKit(view("order-2"))

    expect(screen.queryByText("Order order-1")).toBeNull()
    expect(screen.getByText(/loading order confirmation/i)).toBeTruthy()
    expect(await screen.findByText("second order unavailable")).toBeTruthy()
    expect(screen.queryByText("Order order-1")).toBeNull()
    expect(screen.queryByText("Order order-2")).toBeNull()
  })

  it("discards a late response from the previous order request", async () => {
    const firstResponse = deferred<Response>()
    const secondResponse = deferred<Response>()
    const harness = createFetch((url) => {
      if (url.endsWith("/orders/order-1")) return firstResponse.promise
      if (url.endsWith("/orders/order-2")) return secondResponse.promise
      return json({ code: "PRODUCT_UNAVAILABLE", error: "unexpected order" }, 404)
    })
    const view = (orderId: string) => <OrderConfirmation orderId={orderId} />
    const rendered = renderKit(view("order-1"), { fetchHarness: harness })
    await waitFor(() => expect(harness.requests).toHaveLength(1))

    rendered.rerenderKit(view("order-2"))
    await waitFor(() => expect(harness.requests).toHaveLength(2))

    await act(async () => {
      secondResponse.resolve(json({ order: order("order-2") }))
      await new Promise((resolve) => globalThis.setTimeout(resolve, 0))
    })
    expect(await screen.findByText("Order order-2")).toBeTruthy()

    await act(async () => {
      firstResponse.resolve(json({ order: order("order-1") }))
      await new Promise((resolve) => globalThis.setTimeout(resolve, 0))
    })
    expect(screen.getByText("Order order-2")).toBeTruthy()
    expect(screen.queryByText("Order order-1")).toBeNull()
  })

  it("clears the displayed order when a reload fails and clears errors on identity change", async () => {
    let fail = false
    const harness = createFetch((url) => {
      if (fail && url.endsWith("/orders/order-1")) {
        return json({ code: "BACKEND_UNAVAILABLE", error: "refresh failed" }, 503)
      }
      if (url.endsWith("/orders/order-1")) return json({ order: order("order-1") })
      if (url.endsWith("/orders/order-2")) return json({ order: order("order-2") })
      return json({ code: "PRODUCT_UNAVAILABLE", error: "unexpected order" }, 404)
    })
    function OrderProbe({ orderId }: { orderId: string }) {
      const query = useOrder(orderId)
      return (
        <div>
          <span data-testid="probe-order">{query.order?.id ?? "none"}</span>
          <span data-testid="probe-error">{query.error?.message ?? "none"}</span>
          <span data-testid="probe-loading">{String(query.loading)}</span>
          <button type="button" onClick={query.reload}>reload-order</button>
        </div>
      )
    }
    const view = (orderId: string) => <OrderProbe orderId={orderId} />
    const rendered = renderKit(view("order-1"), { fetchHarness: harness })

    await waitFor(() => expect(screen.getByTestId("probe-order").textContent).toBe("order-1"))
    fail = true
    fireEvent.click(screen.getByRole("button", { name: "reload-order" }))

    await waitFor(() => expect(screen.getByTestId("probe-error").textContent).toBe("refresh failed"))
    expect(screen.getByTestId("probe-order").textContent).toBe("none")
    expect(screen.getByTestId("probe-loading").textContent).toBe("false")

    rendered.rerenderKit(view("order-2"))
    expect(screen.getByTestId("probe-error").textContent).toBe("none")
    expect(screen.getByTestId("probe-order").textContent).toBe("none")
    expect(await screen.findByText("order-2", { selector: '[data-testid="probe-order"]' })).toBeTruthy()
  })

  it("does not treat a controlled order for another ID as the current order", async () => {
    const harness = createFetch((url) => {
      if (url.endsWith("/orders/order-2")) return json({ order: order("order-2") })
      return json({ code: "PRODUCT_UNAVAILABLE", error: "unexpected order" }, 404)
    })
    const view = (orderId: string, supplied: OrderDTO) => (
      <OrderConfirmation orderId={orderId} order={supplied} />
    )
    const rendered = renderKit(view("order-1", order("order-1")), { fetchHarness: harness })
    expect(screen.getByText("Order order-1")).toBeTruthy()
    expect(harness.requests).toHaveLength(0)

    rendered.rerenderKit(view("order-2", order("order-1")))
    expect(screen.queryByText("Order order-1")).toBeNull()
    expect(await screen.findByText("Order order-2")).toBeTruthy()
  })
})

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(fullPath)))
    else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(fullPath)
  }
  return files
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve
  })
  return { promise, resolve }
}
