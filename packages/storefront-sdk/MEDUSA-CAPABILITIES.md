# Medusa HTTP upstream capabilities（T-202 / storefront-sdk）

`MedusaHttpUpstreamEngine` 是 **服务端专用** 的 Medusa v2 HTTP 适配器，使用原生 `fetch`，不依赖 `@medusajs/js-sdk` 或服务端 Medusa 包。它不替代 `DemoAtelierUpstreamEngine`；未向 `createStorefrontSdk` 传入 `upstream` 时，默认行为仍为内存演示引擎。

## 配置

```ts
import { MedusaHttpUpstreamEngine } from "@exportshop/storefront-sdk"

const upstream = new MedusaHttpUpstreamEngine({
  tenant,
  baseUrl: process.env.MEDUSA_BACKEND_URL!, // 例如 https://medusa.example.com，不含 /store
  publishableKey: process.env.MEDUSA_PUBLISHABLE_KEY!,
  // 可选：仅 regionLookup: "admin" 时使用；普通 Store 请求不会发送它。
  adminApiKey: process.env.MEDUSA_ADMIN_API_KEY,
  // apiKey 是 adminApiKey 的别名。
  timeoutMs: 10_000,
  // fetch: injectedFetch,

  // 三选一：显式单 region、按市场/币种/国家映射，或动态解析。
  // 键会去除首尾空白并转小写；市场 id、币种、国家代码均可。
  regionId: "reg_single",
  regionIds: {
    us: "reg_us",
    eur: "reg_eu",
    gbp: "reg_uk",
    jp: "reg_jp",
  },
  // regionIdResolver: async ({ marketId, currencyCode, countryCode, locale }) =>
  //   lookupRegionId({ marketId, currencyCode, countryCode, locale }),

  regionLookup: "store", // 或 "admin"（此时必须提供 adminApiKey/apiKey）
  categorySource: "product_categories", // 或 "collections"
  amountUnit: "major", // Medusa v2 默认；仅兼容代理/旧响应使用 "minor"
  pageSize: 100,
  maxPages: 100,
  lowStockThreshold: 3,
})
```

密钥只能从宿主服务端环境变量读取，不能进入 `storefront-kit`、浏览器 `NEXT_PUBLIC_*` 变量或客户端组件。所有目录请求发送 `x-publishable-api-key`；语言同时通过 `locale` 查询参数与 `x-medusa-locale` 头发送。Admin region 查询使用 `Authorization: Bearer <admin key>`，不会同时发送 publishable key。

## 已支持

| StorefrontUpstreamEngine 方法 | Medusa v2 端点假设 | 说明 |
| --- | --- | --- |
| `listCategories` | `GET /store/product-categories`（默认）或 `GET /store/collections` | 分页读取；映射 `name/description/handle/rank/metadata` |
| `getCategoryByHandle` | 上述列表端点 + `handle` 查询 | 空结果或 404 返回 `null` |
| `listProducts` | `GET /store/products` | `region_id`、市场首个国家 `country_code`、`locale`、分类过滤、价格和库存字段 |
| `getProductByHandle` | `GET /store/products?handle=...` | v2 的 `/store/products/:id` 是资源 ID，不把 handle 当 ID；空结果返回 `null` |
| `getCart` | `GET /store/carts/:id` | 404、已完成购物车返回 `null` |
| `createCart` | `POST /store/carts` | 提交 `region_id`、租户市场币种、locale 和内部市场标记 |
| `addCartItem` | `POST /store/carts/:id/line-items` | `{ variant_id, quantity }` |
| `setCartItemQuantity` | `POST /store/carts/:id/line-items/:line_id` | v2 更新数量使用 POST；数量为 0 时按 Medusa 语义移除 |
| `removeCartItem` | `DELETE /store/carts/:id/line-items/:line_id` | 从响应 `parent` 读取更新后的购物车 |
| `setCheckoutAddresses` | `POST /store/carts/:id` | email、AVS 账单/收货地址；先读取并合并 metadata，避免覆盖市场标记 |
| `setShippingMethod` | `POST /store/carts/:id/shipping-methods` | `{ option_id }`，对应 DTO 的 `shippingOptionId` |

可通过 `MEDUSA_HTTP_CAPABILITIES` 或 `upstream.getCapabilities()` 查看能力矩阵。

### 目录元数据约定

Medusa 原生没有本平台四种销售模式。适配器从以下 product/category `metadata` 键读取：

- `sales_mode`
- `default_sales_mode`
- `exportshop_sales_mode`

合法值：`online_purchase`、`inquiry`、`waitlist`、`showcase_only`。商品级优先，其次分类级；都未配置时默认 `online_purchase`。没有有效价格的 `online_purchase` 商品按既有 `resolveEffectiveSalesMode` 规则降级为 `inquiry`。分类封面读取 `cover_image`、`coverImage` 或 `thumbnail`。

种子脚本应写入这些元数据与稳定 handle/external reference。**适配器只负责展示和动作推导，不是服务端购买权限的最终强制点。** 若需禁止 `inquiry` / `waitlist` / `showcase_only` 商品绕过同源 BFF 直接调用 Medusa 加购，演示后端还必须在 Medusa 加购 workflow/subscriber 或自定义路由中按同一元数据拒绝；该强校验属于演示后端集成范围，当前 HTTP 客户端本身无法保证。

### 市场、region 与语言

- `marketId` 从传入的 `tenant.markets` 解析（未知 ID 回退首个市场，与 Demo 一致），不包含任何固定租户名。
- region 解析顺序：`regionIdResolver` → `regionIds[market.id]` → `regionIds[market.currency]` → `regionIds[country]` → `regionId` → 按币种和市场国家自动匹配。
- 自动匹配不到唯一 region 时抛 `BACKEND_UNAVAILABLE`，要求显式配置；不会静默使用其他币种。
- 创建购物车时写入 `metadata.exportshop_market_id`，用于同币种多市场时恢复 `marketId`。历史购物车没有该标记时，按币种回退到第一个匹配市场。
- 商品价格必须与请求市场币种一致；不一致会报配置/上游错误。
- 翻译依赖 Medusa `@medusajs/translation` 已启用且目标 locale 已配置。适配器只传语言参数，不自行伪造翻译。
- 商品字段请求包含 `*variants.calculated_price`、`+variants.inventory_quantity`、`+variants.manage_inventory`、`+variants.allow_backorder`、`+categories`、`+collection`、`+metadata`、`+external_id`。实际 Medusa 版本若收紧字段白名单，需要按版本调整 `PRODUCT_FIELDS`。

### 金额

平台 DTO 一律使用主币单位，并经 `normalizeMajorCurrencyAmount` 按币种小数位归一化（JPY 为 0 位）。

- **Medusa v2 默认 `amountUnit: "major"`**：例如 `280.5` USD、`42000` JPY 直接归一化。官方 v1 → v2 迁移说明明确 v2 价格以主币存储；不要因 v1 习惯再除以 100。
- 如果部署的是返回 minor units 的兼容代理或定制版本，显式设置 `amountUnit: "minor"`。此时按币种小数位除以 `10 ** decimals`，再归一化。
- 不支持根据数值大小猜测单位，避免把真实高价商品或 JPY 错误换算。

## 未支持（明确抛错，不伪造成功）

以下方法当前统一抛 `PlatformError("BACKEND_UNAVAILABLE", ..., 503)`，`details.supported === false`，并注明后续任务：

| 方法 | 后续依赖 |
| --- | --- |
| `createOrReusePaymentSession`、`completeCheckout` | T-203 支付/回调/完成闭环；不能把 Medusa payment session 伪造成现有 `clientSecret` DTO |
| `getOrder` | T-203/T-403 的订单与授权读取映射 |
| `submitReturnRequest` | T-403 退货流程与行项目累计可退数量约束 |
| `submitWaitlist` | T-501 候补模块及去重/通知 |
| `submitInquiry` | T-501 询价模块、渠道目标与去重 |
| `requestEmailOtp`、`verifyEmailOtp` | 真实账号/OTP 模块；不能伪造 challenge、客户或邮箱验证状态 |
| `authenticateVerifiedOAuthOrHostSso`、`registerUnverifiedCustomer`、`claimGuestOrders`、`getCustomerProfile` | 真实账号、验证与订单归属模块 |

未支持方法不会发出网络请求。路由器现有订单/退货/账号端点在接入本引擎后会收到明确 503，而不是假订单、假客户或假成功。

## 错误归一化

- 适用方法的上游 404 → `null`（`getCart`、`getCategoryByHandle`、`getProductByHandle`）。
- 401/403 → `AUTH_REQUIRED`；429 → `RATE_LIMITED`；409 按正文分为库存、价格变化、幂等冲突、处理中或商品状态冲突；400/422 按正文映射为地址/配送、库存、变体或支付错误。
- 其他状态、网络错误、超时、无效 JSON、分页超限 → `BACKEND_UNAVAILABLE`（503）。
- `details` 仅保留 provider、操作名、上游状态、可选 request ID/provider code 和配置上下文；不回传响应正文、请求头、publishable key 或 admin key。

## 幂等边界

BFF 仍先通过现有 `RequestIdempotencyCoordinator` 按 scope + subject + key 保存/回放结果；`StorefrontUpstreamEngine` 接口和路由器没有改动。适配器**不会把客户端原始 `Idempotency-Key` 转发给 Medusa**：项目 R-05 要求外部调用幂等键只能由平台内部 ID 派生，而且 Medusa v2 并非所有上述 Store 写路由都承诺通用 `Idempotency-Key` 去重。

因此，当前 BFF 幂等记录不能单独解决“Medusa 已成功但响应丢失”的 unknown 结果恢复。超时后的重试仍需 T-203/后端按购物车、行项目或后续内部操作记录先查后改；尤其不要盲目重复 `addCartItem`。未来若为 Medusa 写操作增加外部操作账本，应使用内部 cart/line/operation ID 派生独立上游 key，并先验证对应路由的实际支持范围。

## 尚未验证

- 本仓库定向契约测试使用注入的 mock `fetch`，**未连接真实 Medusa 2.23.2 实例**。
- 尚未验证具体支付、税费、促销、多仓库存、翻译插件和自定义销售模式 workflow 的实际响应。
- 演示应用、region/API key 种子和真实端到端购物车联调由 T-202 的 `apps/commerce-demo` 部分及主会话集成完成。
