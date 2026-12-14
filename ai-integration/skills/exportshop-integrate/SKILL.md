---
name: exportshop-integrate
description: Seamlessly integrate ExportShop overseas commerce capabilities (@exportshop/storefront-sdk + @exportshop/storefront-kit) into an existing standalone brand website (Next.js, React, Astro, Vue, Express, or static HTML) with zero visual style pollution, same-origin BFF security, idempotency enforcement, and automated black-box verification.
---

# ExportShop Standalone Site Integration Skill

Use this skill whenever asked to merge, embed, or wire ExportShop commerce (catalog, 4 sales modes, shopping bag, multi-currency checkout, guest/OTP orders, returns, inquiry, waitlist) into an existing brand website without altering the host site's visual design.

## Non-Negotiable Red Lines

1. **Zero Global CSS Pollution**: NEVER add Tailwind Preflight, CSS resets, `:root` overrides, or `html` / `body` / `*` / bare-element rules for commerce styling. Scope all overrides strictly under `.es-commerce` (or use `shadowDom: true` for legacy hosts) and map only the 12 official `--es-*` variables.
2. **Same-Origin BFF Only**: Browser code MUST ONLY call the host's same-origin `/api/commerce/*` endpoints. NEVER connect browsers directly to Medusa, NEVER expose `MEDUSA_PUBLISHABLE_KEY`, `MEDUSA_ADMIN_API_KEY`, or `COMMERCE_COOKIE_SECRET` to client bundles or `NEXT_PUBLIC_*` / `VITE_*` variables.
3. **Strict Package Boundaries**: Client/browser files may ONLY import `@exportshop/storefront-kit` (and its subpaths `/styles.css`, `/embed`, `/embed/script`, `/embed.css`). NEVER import `@exportshop/commerce-core`, `@exportshop/storefront-sdk`, `@exportshop/tenant-config`, or `@medusajs/*` in client code.
4. **Mandatory Idempotency Keys**: Every `POST` / `PATCH` / `DELETE` write to `/api/commerce/*` requires an action-scoped UUID `Idempotency-Key` header (reused on unchanged retries, rotated when parameters change). Use `CommerceClient` / `storefront-kit` components rather than raw unkeyed `fetch`.
5. **No Fabricated Payment Success**: Production checkout must confirm payment via a certified provider UI (`renderPayment` / `onConfirmPayment`) or verified webhook status—never hardcode fake order success.
6. **Respect All 4 Sales Modes**: Only `online_purchase` enters the shopping bag; `inquiry`, `waitlist`, and `showcase_only` must never be added to cart.

## Execution Workflow (5 Steps)

Follow these steps in order. Read the referenced files in `references/` as needed before writing code.

### Step 1: Host Site Recon
Inspect the target host repository before editing:
- Identify framework & server runtime (`next.config.*`, `astro.config.*`, `vite.config.*`, Express/Node server, or static HTML).
- Check whether `/api/commerce` is free; if occupied, choose a clean `basePath` (e.g., `/api/shop-bff`).
- Detect whether the host already has user authentication (NextAuth, Clerk, Supabase, custom session). If yes, plan to pass `resolveHostUser(req)` to `createStorefrontSdk` so shoppers never log in twice.
- Extract the host's existing visual tokens (text color, background, primary brand color, contrast text, border, muted text, danger, success, font family, font size, border radius, spacing unit).

### Step 2: Mount Same-Origin BFF (`@exportshop/storefront-sdk`)
Read `references/api-contracts.md` and the matching framework snippet:
- Next.js App Router: `references/snippets/nextjs-app-router.md`
- Astro / Vue: `references/snippets/astro-and-vue.md`
- Node HTTP / Express: `references/snippets/node-http-express.md`

Ensure `COMMERCE_COOKIE_SECRET` (≥ 32 chars in production) is read server-side only. Start in `COMMERCE_UPSTREAM=demo` if Medusa credentials are not yet provisioned so integration and styling can be verified immediately.

### Step 3: Align Visual Tokens Without Touching Host Styles
Read `references/theme-tokens.md`.
- Map the host's extracted colors/fonts/radius onto the 12 `--es-*` variables under `.es-commerce` (or pass `theme` to `<CommerceProvider>` / `ExportShop.scan`).
- Keep `--es-font-family: inherit` unless the host specifically wants a dedicated commerce font variable.
- If the host uses aggressive global CSS rules (e.g., `!important` on `button` or `input`), set `shadowDom: true` / `data-es-shadow="true"` on embed mounts.

### Step 4: Weave Commerce Touchpoints
- **React / Next.js hosts**: Wrap app shell in `<CommerceProvider basePath="/api/commerce" autoLoadCart autoLoadMarket>`, add `<CartDrawer />` trigger in the host header, mount `<ProductAction />` on product/catalog views, and create `/checkout`, `/orders/[orderId]`, and `/account` routes inside the host's own Header/Footer layout.
- **Non-React / Static / Vue / Astro hosts**: Serve `embed.iife.js` + `embed.css` (or import `@exportshop/storefront-kit/embed`), place `data-es-product="<handle>"` and `data-es-cart-toggle` attributes in host templates, and call `ExportShop.scan({ basePath: "/api/commerce", checkoutHref: "/checkout" })`.

### Step 5: Run Black-Box Verification
Start the host server and run the bundled verifier:
```bash
node ai-integration/verify-integration.mjs \
  --url http://127.0.0.1:<PORT> \
  --base-path /api/commerce \
  --host-path / \
  --css <path-to-kit-css>
```
Do not report integration complete until all checks (CSS zero-pollution, host computed-style zero-drift, same-origin route isolation, `400 IDEMPOTENCY_KEY_REQUIRED`, `422 IDEMPOTENCY_CONFLICT`, 4 sales modes, signed `HttpOnly` cookie checkout, and 401 unauthorized order read) pass with exit code `0`.
