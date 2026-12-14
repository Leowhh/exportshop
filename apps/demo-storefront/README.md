# ExportShop Demo Storefront

Next.js 15.3.9 / React 19 App Router demonstration for ExportShop Phase A. The visual direction and page structure are lightweight original adaptations inspired by the MIT-licensed [`medusajs/nextjs-starter-medusa`](https://github.com/medusajs/nextjs-starter-medusa); see [LICENSE](./LICENSE) and [NOTICE](./NOTICE).

This is a **demo**, not a production storefront. Catalog, carts, addresses, shipping, local checkout completion, orders and OTP challenges are held in the upstream engine's memory. Restarting the process clears them. Do not use the default demo engine on serverless platforms where requests do not share process memory.

## Pages

- `/` and `/products` — catalog, category filters and sales modes
- `/products/[handle]` — purchase, inquiry, waitlist or showcase action through the kit
- `/bag` and the shared kit cart drawer — quantities, removal and tax summary
- `/checkout` — address → delivery → payment-session → local demo confirmation
- `/orders/[orderId]` — authorized order confirmation/status and blocked refund entry
- `/orders/lookup` — direct access-cookie entry and guest email OTP flow
- `/account` — email OTP account entry and order history

The header provides three live themes — **Minimal Gallery**, **Obsidian Tech**, **Warm Editorial** — persisted under `exportshop.demo-storefront.theme.v1`. Theme changes update the existing `CommerceProvider` theme; there is no React `key` remount. Language and US/EU market controls use the same provider/client, and changing currency market creates a fresh bag only when the previous bag belongs to another market.

## Quick start

From the repository root, install once with `pnpm install`, then run:

```bash
pnpm --filter @exportshop/demo-storefront dev
```

Open <http://localhost:3000>. The script explicitly uses port 3000. To use another port:

```bash
pnpm --filter @exportshop/demo-storefront exec next dev -p 3100
```

Production-style commands:

```bash
pnpm --filter @exportshop/demo-storefront build
pnpm --filter @exportshop/demo-storefront start
```

Copy `.env.example` to `.env.local` inside this app when testing configuration. Environment variables are read by the server route; `NEXT_PUBLIC_*` is not used for upstream credentials.

### Cookie secret

Set `COMMERCE_COOKIE_SECRET` to at least 16 characters, preferably 32+ random characters. Production (`NODE_ENV=production`) refuses to serve commerce requests without it. Development has a clearly named local-only fallback; do not reuse it outside a laptop demo.

Signed, HttpOnly cookies carry the cart ID, market/locale preference, customer session and authorized guest-order IDs. They are not a substitute for production session/CSRF and security review.

## Upstream modes

### `demo` (default)

Uses `DemoAtelierUpstreamEngine` from `@exportshop/storefront-sdk`. No Medusa server, database or payment credentials are needed.

- US/USD: tax-exclusive item prices; supported US addresses receive the demo's 8% estimated tax on item subtotal; standard/express shipping is 15/35 USD.
- EU/EUR: tax-inclusive item prices; no additional tax at checkout; standard/express shipping is 12/30 EUR. The demo does not calculate or file country-specific VAT.
- Checkout calls the real BFF sequence and creates an in-memory order.
- The confirmation reference is **`demo_complete_test`**, displayed as a local test reference. It is not a Stripe/PayPal payment intent, sandbox charge, capture, receipt or refund.
- The order's `captured` / `confirmed` status is demo ledger data only. No provider, fulfillment, email or refund is contacted.

### `medusa` (server-side only)

```dotenv
COMMERCE_UPSTREAM=medusa
MEDUSA_BASE_URL=http://localhost:9000
MEDUSA_PUBLISHABLE_KEY=pk_...
COMMERCE_COOKIE_SECRET=...
```

Optional settings are listed in `.env.example`: admin key, region ID(s), region lookup, category source, amount unit and timeout. `MEDUSA_ADMIN_API_KEY`, if used, remains server-only. Never add it to a client component or a `NEXT_PUBLIC_` variable. Do not add `@medusajs/js-sdk` to the browser bundle.

The current `MedusaHttpUpstreamEngine` supports the catalog/cart/address/shipping paths implemented by the SDK. Its unsupported methods deliberately return **503 `BACKEND_UNAVAILABLE`**, including payment sessions, checkout completion, order reading, email OTP and returns. This app hides the local completion form in Medusa mode and explains the limitation; it never falls back to a local fake order. Real payment `renderPayment` integration belongs to T-203.

All browser commerce calls are same-origin:

OAuth callback routes fail closed unless the host configures a server-side `verifyOAuthIdentity` port that validates the Google/Apple code or token and returns a verified email plus provider subject. Submitting an email directly is not authentication; the demo does not include a production Google/Apple verifier and returns 503 for unconfigured OAuth. Registration likewise does not create a customer session—use Email OTP or verified OAuth/Host SSO before claiming orders.

```text
/api/commerce/*  →  Next route handlers  →  StorefrontSdk  →  configured upstream
```

Write requests require the kit's idempotency-key handling. Do not make browsers call Medusa directly.

## Guest OTP testing

The demo does **not** send email and does **not** expose OTP codes through HTTP responses, browser UI or logs.

- Immediately after checkout, the signed order-access cookie normally allows `/orders/[orderId]` in the same browser.
- On a new device, enter the order ID and purchase email at `/orders/lookup`, then submit the six-digit challenge code.
- Automated tests can read `DemoAtelierUpstreamEngine.lastIssuedOtpCodeForTest` only when they hold the in-process engine instance. The BFF route's singleton is intentionally not exposed to the browser.
- Restarting the demo invalidates in-memory challenges and orders.

## Returns and refunds

The order page shows a disabled return/refund entry and **T-403** follow-up notice. It does not submit a return request or claim a refund. Original-route refunds, review workflow, provider reversal and verified account/order ownership hardening remain later work.

## Verification

Root-compatible React-free model and SDK journey tests (no Next server startup):

```bash
pnpm exec vitest run \
  tests/demo-storefront-theme-market.test.ts \
  tests/demo-storefront-bff-markets.test.ts
```

The BFF test performs US and EU catalog → cart → address → shipping → payment session → local completion → authorized order read, then verifies denied fresh-device access and guest OTP order access. It also checks Medusa's explicit 503 boundary.

Colocated provider test for live three-theme switching, persistent selection, stable client identity and preservation of cart state:

```bash
pnpm --filter @exportshop/demo-storefront test:provider
```

Application TypeScript:

```bash
pnpm --filter @exportshop/demo-storefront typecheck
```

The production build has passed with Next 15.3.9 / React 19.0.0, and the production server returned 200 for `/`, `/products`, `/products/[handle]`, `/bag`, `/checkout`, `/orders/lookup` and `/account`. Direct Node fetch journeys also completed US/USD and EU/EUR catalog → cart → address → shipping → payment session → local order → authorized order read. The browser bridge was unavailable in this environment, so **real browser visual/E2E, clicking through the UI, and refresh-persistence behavior were not manually verified**. The provider jsdom test covers theme switching and cart-state preservation but is not a substitute for that browser E2E.

## Implementation notes

- `src/app/globals.css` contains host-only styles. It does not modify `@exportshop/storefront-kit/styles.css` or any `.es-*` component source.
- Product illustrations are original CSS compositions; no external image service or copied starter assets are required.
- Kit and workspace packages are consumed directly through `workspace:*`. If running against built package artifacts, build `commerce-core`, `tenant-config`, `storefront-sdk` and `storefront-kit` first as appropriate for the repository setup.
