# @exportshop/storefront-kit

Zero-global-pollution React 18+ commerce components and headless hooks for ExportShop. The browser only calls the same-origin `storefront-sdk` BFF (`/api/commerce` by default); this package never imports `commerce-core`, `storefront-sdk`, `tenant-config`, or `@medusajs/*`, and never calls Medusa directly.

> This is the React/npm package. The cross-stack `embed` entry, Stripe/PayPal/Airwallex SDK loaders, and demo storefront are intentionally not included here.

## Installation and styles

The host workspace supplies `react` and `react-dom` (`>=18` as peer dependencies).

```tsx
import "@exportshop/storefront-kit/styles.css"
import { CommerceProvider } from "@exportshop/storefront-kit"

export function ShopProviders({ children }: { children: React.ReactNode }) {
  return (
    <CommerceProvider
      basePath="/api/commerce"
      initialLocale="en"
      autoLoadCart
      onError={(error, context) => {
        console.error(context, error.code, error.message)
      }}
      onSuccess={(result, context) => {
        console.info("commerce success", context)
      }}
    >
      {children}
    </CommerceProvider>
  )
}
```

`CommerceProvider` renders a scoped `.es-commerce` container and owns market, cart, customer, loading, and error state. `cart`, `market`, and `customer` can be controlled with the corresponding props plus `onCartChange` / `onMarketChange` / `onCustomerChange`. `initialCart` is useful for server-rendered bags. Automatic loading is opt-in through `autoLoadCart`, `autoLoadMarket`, and `autoLoadAccount`.

Next.js App Router hosts should import the components from a Client Component boundary. All requests use `credentials: "same-origin"`.

## Components

```tsx
import {
  CartDrawer,
  Checkout,
  OrderConfirmation,
  ProductAction,
} from "@exportshop/storefront-kit"

export function ProductPanel({ product }) {
  return (
    <ProductAction
      product={product}
      showVariantSelector
      onAdded={(cart) => console.log(cart.items.length)}
      onOpenCart={() => setCartOpen(true)}
    />
  )
}

export function Bag() {
  return (
    <CartDrawer
      open={cartOpen}
      onOpenChange={setCartOpen}
      onCheckout={() => router.push("/checkout")}
      // Or: checkoutHref="/checkout"
    />
  )
}

export function CheckoutPage() {
  return (
    <Checkout
      shippingOptions={[
        { id: "standard", label: "Standard delivery", amount: 8 },
        { id: "express", label: "Express delivery", amount: 18 },
      ]}
      paymentProviders={["stripe"]}
      onPaymentSession={(session) => mountHostPaymentUi(session)}
      onConfirmPayment={async ({ paymentRef }) => {
        // Ask the host/server to verify the provider result here.
        return { paymentRef }
      }}
      onComplete={(order) => router.push(`/orders/${order.id}`)}
    />
  )
}
```

Included components:

- `ProductAction`: honors `salesMode` and `allowedActions`, variant option selection, price, loading/error, and `in_stock` / `low_stock` / `out_of_stock` / unavailable states. It renders add-to-cart, inquiry, waitlist, or showcase-only UI as appropriate.
- `CartDrawer`: quantity **set to N** (`PATCH /cart/items/:lineId`), remove, item subtotals, shipping/tax/discount/total, and a host checkout entry. Setting quantity to zero removes the line.
- `Checkout`: contact and shipping address, `billingSameAsShipping` with an independent billing address, explicit `marketingOptIn`, shipping choice, provider choice, payment-session creation, and order completion.
- `OrderConfirmation`: captured/confirmed and asynchronous-payment-pending states, order totals and items, optional status refresh/polling, and host order/account callbacks.
- `AccountCenter`: email OTP request/verify, logout, customer profile and order list. `onOAuth` lets the host start Google/Apple flows.
- `WaitlistForm`, `InquiryButton`, `ReturnRequest`: lightweight calls to `/waitlist`, `/inquiry`, and `/returns`.

Headless exports include `useCommerce`, `useCart`, `useMarket`, `useCustomer`, `useCommerceError`, `useCommerceAction`, `useAddToCart`, `useProducts`, `useProduct`, `useOrder`, and `useOtp`.

```tsx
const { items, itemCount, setQuantity, removeItem } = useCart()
const addToCart = useAddToCart()

await addToCart.execute({ variantId: "variant_123", quantity: 1 })
// After a failure, retry() reuses the same action and Idempotency-Key.
```

## Idempotency and retries

Every `POST`, `PATCH`, and `DELETE` sent by `CommerceClient` requires an action containing a UUID `Idempotency-Key`; `GET` requests never receive that header. Keys are created with `globalThis.crypto.randomUUID()`. If secure UUID generation is unavailable, the client fails before sending a write rather than using a timestamp or `Math.random()` fallback.

The provider and `useCommerceAction` retain the action after a failed attempt. An unchanged retry (`retry()` or `client.actionFor(scope, sameParameters)`) reuses the same key. Changing any action parameter produces a stable canonical signature and rotates the key. After success, the current action is cleared so a later intentional interaction can start fresh.

For custom client flows, `client.retry` provides bounded retries for `BACKEND_UNAVAILABLE`, rate limiting, `REQUEST_IN_PROGRESS`, and 5xx errors. Every attempt receives the same action:

```ts
const action = client.beginAction("cart.add_item", input)

await client.retry(
  action,
  (currentAction) => client.addCartItem(input, { action: currentAction }),
  { maxAttempts: 2, delayMs: 250 }
)

// Or catch and explicitly retry with the exact same action:
try {
  await client.addCartItem(input, { action })
} catch {
  await client.addCartItem(input, { action })
}

// Or let actionFor manage the current action for this scope:
const same = client.actionFor("checkout.addresses", values)
const changed = client.actionFor("checkout.addresses", { ...values, email: "new@example.com" })
```

Do not generate a new key for a retry whose outcome is unknown. Follow the platform's payment/order query and reconciliation rules before retrying financial operations.

## Theming and style isolation

All styles are inside `@layer exportshop`; selectors use `.es-*` classes and are scoped to `.es-commerce`. There is no global reset, no `:root` theme declaration, and no `html`, `body`, `*`, or bare-element selector. `--es-font-family` defaults to `inherit`.

Exactly 12 core variables are supported:

| Variable | Default |
| --- | --- |
| `--es-color-text` | `#17201b` |
| `--es-color-background` | `#ffffff` |
| `--es-color-primary` | `#173f35` |
| `--es-color-primary-contrast` | `#ffffff` |
| `--es-color-border` | `#d8ded9` |
| `--es-color-muted` | `#647068` |
| `--es-color-danger` | `#a12828` |
| `--es-color-success` | `#176b43` |
| `--es-font-family` | `inherit` |
| `--es-font-size` | `16px` |
| `--es-radius` | `10px` |
| `--es-space-unit` | `8px` |

Pass semantic theme values through the provider:

```tsx
<CommerceProvider
  theme={{
    colorPrimary: "#1d4ed8",
    colorBackground: "#fff",
    fontFamily: "var(--host-font-sans)",
    radius: "12px",
  }}
>
  <Checkout />
</CommerceProvider>
```

Use `mapHostTheme` / `readHostTheme` to map host CSS variables such as `--color-text` and `--font-family` to this scoped API. `DEFAULT_HOST_THEME_MAPPING` can be overridden per token.

## Real payment boundary

This package does **not** include Stripe, PayPal, Airwallex, or other payment SDKs, and it does not fabricate payment success. `createPaymentSession` only calls `/checkout/payment-session` and exposes the returned session. Card data must be collected inside the certified provider's own hosted/element UI.

`renderPayment` receives `{ cart, paymentSession, complete, completing }`; the host may call `complete(paymentRef)` only after provider-side confirmation or verified payment status. Alternatively, `onConfirmPayment` is the host/server verification gate for the built-in confirm button. Without `onConfirmPayment`, a `renderPayment` integration, or the explicit `allowUnconfirmedComplete` escape hatch, the generic completion button stays disabled. `allowUnconfirmedComplete` is only for a host flow that has independently verified payment before calling `/checkout/complete`.

`/checkout/complete` can still return an order with `awaiting_async_confirmation`; that is not a guaranteed capture. Use `OrderConfirmation` to display pending payment review and rely on the platform's verified webhook/order status rather than browser-only success pages.

## Development

```bash
pnpm --filter @exportshop/storefront-kit typecheck
pnpm --filter @exportshop/storefront-kit build
```

The build emits ESM JavaScript and declarations to `dist`, then copies `src/styles.css` to `dist/styles.css`.
