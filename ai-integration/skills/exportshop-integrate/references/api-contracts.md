# ExportShop Same-Origin BFF API Contracts (`/api/commerce/*`)

All browser commerce calls go through the host's same-origin BFF powered by `@exportshop/storefront-sdk`. Default prefix is `/api/commerce` (configurable via `basePath`).

## Endpoints

| Method | Path | Idempotency-Key | Cache Policy | Purpose |
| --- | --- | :-: | --- | --- |
| `GET` | `/market` | No | `private, no-store` | Detects market/locale from cookie or Geo-IP (`x-vercel-ip-country` / `cf-ipcountry`) and returns `requiresExplicitMarketingOptIn` |
| `POST` | `/market` | **Required** | `private, no-store` | Switches active market/locale and sets signed `es_market` cookie |
| `GET` | `/catalog/categories` | No | Public cacheable | Lists localized categories (`?locale=`) |
| `GET` | `/catalog/categories/:handle` | No | Public cacheable | Single localized category |
| `GET` | `/catalog/products` | No | Public cacheable | Lists localized products (`?market=&locale=&category=`) with computed `salesMode`, `allowedActions`, `inventoryStatus`, `minPrice` |
| `GET` | `/catalog/products/:handle` | No | Public cacheable | Single product detail with variants |
| `GET` | `/cart` | No | `private, no-store` | Reads current signed-cookie cart (`es_cart`) |
| `POST` | `/cart` | **Required** | `private, no-store` | Creates or resets active cart for current market |
| `POST` | `/cart/items` | **Required** | `private, no-store` | Adds purchasable `online_purchase` variant; rejects non-purchasable modes with `409 PRODUCT_UNAVAILABLE` and cross-market non-empty cart conflicts with `409 PRICE_CHANGED` |
| `PATCH` | `/cart/items/:lineId` | **Required** | `private, no-store` | Sets line quantity to `N` (idempotent "set to N", `0` removes line) |
| `DELETE` | `/cart/items/:lineId` | **Required** | `private, no-store` | Removes line item |
| `POST` | `/checkout/address` | **Required** | `private, no-store` | Saves email, `shippingAddress`, `billingSameAsShipping`, optional independent `billingAddress` (AVS), and GDPR `marketingOptIn` |
| `POST` | `/checkout/shipping` | **Required** | `private, no-store` | Selects `shippingOptionId` and recalculates shipping/tax/total |
| `POST` | `/checkout/payment-session` | **Required** | `private, no-store` | Creates or reuses single active payment session per provider (`I-03`) |
| `POST` | `/checkout/complete` | **Required** | `private, no-store` | Completes checkout, signs `es_orders` `HttpOnly` cookie, clears `es_cart` |
| `GET` | `/orders/:id` | No | `private, no-store` | Reads order only if authorized by `es_orders` cookie or verified customer session (`401 AUTH_REQUIRED` otherwise) |
| `POST` | `/orders/guest-lookup/request-otp` | **Required** | `private, no-store` | Sends 6-digit Email OTP for cross-device guest order access |
| `POST` | `/orders/guest-lookup/verify` | **Required** | `private, no-store` | Verifies OTP and issues `es_orders` cookie on the new device |
| `GET` | `/account/me` | No | `private, no-store` | Returns authenticated customer (from `es_session` cookie or `resolveHostUser` SSO bridge) |
| `POST` | `/account/otp/request` | **Required** | `private, no-store` | Requests 6-digit passwordless Email OTP login |
| `POST` | `/account/otp/verify` | **Required** | `private, no-store` | Verifies OTP, links/creates verified customer, auto-claims historical guest orders |
| `POST` | `/account/oauth/callback` | **Required** | `private, no-store` | Verifies Google/Apple OAuth via server-side `verifyOAuthIdentity` port |
| `POST` | `/account/register` | **Required** | `private, no-store` | Registers unverified customer (cannot claim guest orders until email is verified) |
| `POST` | `/account/claim-orders` | **Required** | `private, no-store` | Claims guest orders for verified customer (`403 AUTH_REQUIRED` if unverified) |
| `POST` | `/account/logout` | **Required** | `private, no-store` | Clears `es_session` cookie |
| `POST` | `/returns` | **Required** | `private, no-store` | Submits self-service return (`I-05` single active return per line item) |
| `POST` | `/waitlist` | **Required** | `private, no-store` | Registers out-of-stock variant email alert (`I-07` unique per variant + email) |
| `POST` | `/inquiry` | **Required** | `private, no-store` | Records inquiry lead (`I-06` 24h window dedupe) and returns channel redirect URL |

## 14 Standard Error Codes (`PLATFORM_ERROR_CODES`)

Frontend UI must map error copy strictly by `code` (never parse raw error strings):

- `INSUFFICIENT_INVENTORY` (409)
- `PRODUCT_UNAVAILABLE` (409 / 404)
- `VARIANT_NOT_FOUND` (404)
- `PRICE_CHANGED` (409)
- `SHIPPING_UNAVAILABLE` (422)
- `PAYMENT_FAILED` (402)
- `PAYMENT_PROVIDER_UNAVAILABLE` (503)
- `PAYMENT_RECEIVED_ORDER_PENDING` (202)
- `IDEMPOTENCY_KEY_REQUIRED` (400)
- `IDEMPOTENCY_CONFLICT` (422)
- `REQUEST_IN_PROGRESS` (409)
- `AUTH_REQUIRED` (401 / 403)
- `RATE_LIMITED` (429)
- `BACKEND_UNAVAILABLE` (503)

## Cookie Security Contract

- `es_cart`: HMAC-SHA256 signed `HttpOnly`, `SameSite=Lax`, `Secure` in production.
- `es_orders`: HMAC-SHA256 signed `HttpOnly` list of authorized guest order IDs.
- `es_session`: HMAC-SHA256 signed `HttpOnly` verified customer session.
- `es_market`: HMAC-SHA256 signed market + locale preference.
