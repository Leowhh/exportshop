# ExportShop Commerce Demo

> **危险操作警告：`pnpm seed` 只能用于全新、专用的演示数据库。**
>
> 它会更新首条 Store 的默认销售渠道和支持币种，按名称复用销售渠道/库存位置，并复用默认 Shipping Profile，还会写入 Region、税务、运输、商品和 API Key 关联。**禁止对真实客户数据、已有业务库、共享环境或生产数据库执行。** 幂等重复执行不等于无害：它仍可能修改全局店铺和履约配置。
>
> 从 I-4 修复起，seed 会在任何 upsert 前打印不含密码的目标主机、端口和库名，并检查订单/客户总数；已有订单或客户时默认拒绝。`NODE_ENV=production`（以及 staging 等未知环境）必须同时显式设置 `ALLOW_DEMO_SEED=true` 和 `ALLOW_DEMO_SEED_CONFIRM=I_UNDERSTAND_DEMO_DATA_WILL_BE_UPSERTED`，二者缺一不可。即使双确认，只要库中已有订单或客户，仍会再次拒绝；只有额外设置 `ALLOW_DEMO_SEED_WITH_EXISTING_BUSINESS_DATA=true` 才能越过这层业务数据保护，其后果由执行者承担。生产双确认和业务数据覆盖开关都不是“安全模式”，只是对高风险操作的显式知情确认。

通用演示租户的 Medusa v2 后端，固定 Medusa `2.23.2`。本目录包含 T-202 的目录/市场种子、最小销售模式 metadata，以及 T-203 的**平台支付 Webhook 验签与收件薄路由**；真实 Medusa cart loader、库存扣减、退款适配器和常驻 pg-boss worker 尚未接入，不能把“事件已入内存 Inbox”视为订单已完成。询价模块、候补模块、后台 Widget、真实邮件发送和物流履约集成仍未实现。

## 1. 本地依赖与环境

要求 Node.js `>=22.22.0`、pnpm `10.12.1`、PostgreSQL 16 和 Redis 7。

在仓库根目录启动基础服务：

```powershell
docker compose up -d postgres redis
```

安装依赖由仓库维护者统一执行（例如根目录 `pnpm install`），本任务不单独修改锁文件。然后复制环境模板：

```powershell
Set-Location apps/commerce-demo
Copy-Item .env.example .env
```

`.env.example` 中的数据库密码和 JWT/Cookie 值**仅供本地开发**，不是可用于共享或生产环境的密钥。生产环境必须显式设置全部变量；缺少 `DATABASE_URL`、`REDIS_URL`、CORS、`JWT_SECRET` 或 `COOKIE_SECRET` 时配置会直接报错。

| 变量 | 用途 |
| --- | --- |
| `DATABASE_URL` | Medusa PostgreSQL 连接串 |
| `REDIS_URL` | Redis 连接串；本地模板默认启用 Redis |
| `STORE_CORS` | 允许访问 Store API 的服务端/前端来源，逗号分隔 |
| `ADMIN_CORS` | Admin 控制台来源 |
| `AUTH_CORS` | Auth API 来源 |
| `JWT_SECRET` | Medusa JWT 签名密钥 |
| `COOKIE_SECRET` | 会话 Cookie 签名密钥 |
| `PORT` | 可选 HTTP 端口，默认由 Medusa 使用 `9000` |
| `ALLOW_DEMO_SEED` | 仅非本地环境必需为 `true`；本地开发可不设置。显式设为 `false` 总是拒绝 |
| `ALLOW_DEMO_SEED_CONFIRM` | 非本地环境必须精确设为 `I_UNDERSTAND_DEMO_DATA_WILL_BE_UPSERTED` |
| `ALLOW_DEMO_SEED_WITH_EXISTING_BUSINESS_DATA` | 库中已有订单/客户时还必须显式设为 `true` 才能继续；不建议使用 |
| `STRIPE_WEBHOOK_SECRET` | 可选；Stripe Webhook 签名密钥，未配置时 `/hooks/platform/stripe` 返回 503 |
| `PAYPAL_WEBHOOK_ID` / `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | 可选；PayPal 官方 Webhook 验签所需配置，缺一项即不启用 |
| `PAYPAL_API_BASE_URL` | 正式环境默认 `https://api-m.paypal.com`；沙箱设为 `https://api-m.sandbox.paypal.com` |
| `EMAIL_PROVIDER` / `EMAIL_FROM` / `RESEND_API_KEY` / `SENDGRID_API_KEY` | 可选邮件配置；当前演示默认 `noop`，不会真实发信 |

`medusa-config.ts` 保留租户配置生成器约定的 `featureFlags.translation: true`，并显式注册 `@medusajs/medusa/translation`。已核对 `2.23.2`：Translation Module 在 `defineConfig` 默认模块列表中，但该版本没有独立的 `translation` feature flag，因此实际启用由模块注册保证；不额外引入翻译插件。

## 2. 迁移、管理员与启动

以下命令均在 `apps/commerce-demo` 执行：

```powershell
# 创建/更新 Medusa 数据表（首次启动前必须执行）
pnpm db:migrate

# 创建管理员；按提示输入邮箱和密码
pnpm user:create

# 仅限全新/专用演示库；本地 NODE_ENV 未设置、development 或 test 可直接重复执行
pnpm seed

# 生产/staging 等非本地环境的双确认示例（仍然要求零订单、零客户）
$env:ALLOW_DEMO_SEED="true"
$env:ALLOW_DEMO_SEED_CONFIRM="I_UNDERSTAND_DEMO_DATA_WILL_BE_UPSERTED"
pnpm seed

# 开发模式（默认 http://localhost:9000/app）
pnpm dev
```

生产式构建和启动：

```powershell
pnpm build
pnpm start
```

也可在仓库根目录使用 filter：

```powershell
pnpm --filter @exportshop/commerce-demo db:migrate
pnpm --filter @exportshop/commerce-demo seed
pnpm --filter @exportshop/commerce-demo dev
```

`pnpm build` 是 `medusa build`，`pnpm typecheck` 是 `tsc --noEmit`。`pnpm start` 通过 `scripts/start-production.mjs` 自动切换到 Medusa 2.23 的生产产物目录 `.medusa/server`，并从应用根目录补载 `.env`；请先执行 `pnpm build`，不要在应用根目录直接运行 `medusa start`（否则可能找不到 `public/admin/index.html`）。Medusa 首次开发/构建后可能生成 `.medusa/types`，该目录已被根 `.gitignore` 忽略。

## 3. 种子内容与幂等规则

`pnpm seed` 执行 `src/scripts/seed.ts`，不读取客户资料明细、不创建客户账号，也不依赖客户名称；写入前只统计订单和客户总数用于安全门禁。它会：

- 创建或复用默认销售渠道、默认 Shipping Profile、Demo 库存位置和履约服务区域；
- 更新 Store 的 USD/EUR/GBP/JPY 支持币种，并设置默认销售渠道；
- 创建/更新 4 个 Region，国家与 `templates/tenant/tenant.config.ts` 一致：
  - USD：`us`，价外税；
  - EUR：`de/fr/it/es/nl`，含税价；
  - GBP：`gb`，含税价；
  - JPY：`jp`，含税价，金额按 JPY 零小数位传入；
- 为以上区域创建系统税务区域（已存在的国家不重复创建）和两个手工履约运输选项；
- 创建/更新 4 个商品品类和 4 个单规格商品，分别覆盖：
  - `online_purchase` → `demo-lighting` / `demo-modular-lamp`
  - `inquiry` → `demo-displays` / `demo-display-stand`
  - `waitlist` → `demo-organizers` / `demo-travel-organizer`
  - `showcase_only` → `demo-editions` / `demo-collector-case`
- 每个商品首次创建时写入 USD/EUR/GBP/JPY 价格和固定 SKU；不引用任何外部图片，`thumbnail/images` 为空；
- 创建或复用标题为 `ExportShop Demo Storefront` 的 Publishable API Key，并关联默认销售渠道。

固定键：

- Region/Category/Product：原生 `external_id` 与 `metadata.external_ref`，例如 `exportshop-demo-product-lamp`；
- Product handle：如 `demo-modular-lamp`；
- SKU：如 `ES-DEMO-LAMP-001`；
- Shipping Option：`data.external_ref`，例如 `exportshop-demo-shipping-exportshop_demo_standard`（其核心创建 DTO 没有 `external_id/metadata` 字段）；
- 品类和商品 metadata 仅包含最小展示/模式字段：`default_sales_mode`、`sales_mode`、`external_ref`、`cover_image`、`rank`。

重复执行时先查询已有记录，再按固定引用决定 create/update；若同一引用对应多条记录会报错，而不是悄悄选择一条或继续制造重复。已有商品更新**不会重建 variants、SKU 或价格**；已有运输选项更新不会重写运费和可用规则。种子不删除其他商品、客户、订单或非本任务数据。

> 幂等的纯规划逻辑位于 `src/seed/upsert-plan.ts`，根目录 `tests/commerce-demo-seed.test.ts` 覆盖固定键、二次/三次计划零新增和重复引用保护。纯计划测试通过不等于已在真实 PostgreSQL 上完成两次 seed；真实数据库验收仍需执行下文命令。

## 4. Publishable Key 与 storefront-sdk 的关系

Medusa 自身启动和 seed **不需要** Publishable Key。种子只负责创建/关联 key，token 不会写入源码或日志。

启动后在 Admin 的 **Settings → API keys** 找到 `ExportShop Demo Storefront`，复制 publishable token，配置到**运行 `@exportshop/storefront-sdk` 的 Node/Next.js 服务端**（不是浏览器，也不是 Medusa 的 `medusa-config.ts`）：

```dotenv
# 由宿主 Node/Next.js 服务读取后，传入 MedusaHttpUpstreamEngine 构造参数。
MEDUSA_BASE_URL=http://localhost:9000
MEDUSA_PUBLISHABLE_KEY=pk_...
# 仅 regionLookup="admin" 时需要；本演示 seed 不要求它。
# MEDUSA_ADMIN_API_KEY=...
MEDUSA_TIMEOUT_MS=10000
```

当前 `MedusaHttpUpstreamEngine` 接收 `baseUrl`、`publishableKey`、可选 `adminApiKey/apiKey`、`timeoutMs`、`regionIds` 等构造参数，并未在包内自动读取上述环境变量；宿主配置层需自行映射。`regionIds` 可按租户市场 ID（`us/eu/uk/jp`）、币种或国家代码映射到 seed 创建的 Region ID，也可用 `regionIdResolver` 查询。语言参数使用 `en` 或 `zh`。Medusa v2 默认按主单位返回价格，演示数据也按主单位写入。浏览器仍只访问同源 `/api/commerce/*`，不得直连 Medusa，也不得持有 secret key。

`DATABASE_URL`、`REDIS_URL`、`JWT_SECRET`、`COOKIE_SECRET` 属于 Medusa 服务端；`MEDUSA_BASE_URL`、`MEDUSA_PUBLISHABLE_KEY` 属于 storefront-sdk 所在服务。不要把 Publishable Key 与 Admin secret key 混用，也不要把任何密钥提交到 Git。

## 5. 真实数据库验收建议

```powershell
pnpm db:migrate
pnpm seed
pnpm seed   # 第二次执行：不应出现重复固定引用数据
pnpm dev
```

随后可通过 Admin 核对 4 个 Region、4 个品类、4 个商品和 2 个运输选项，或查询数据库确认固定 `external_id/metadata` 唯一。当前交付未自动创建 Admin 用户；`pnpm user:create` 是交互式命令，需人工执行。

本次实现已在一次性隔离环境（Node 22、Postgres 16、Redis 7、独立端口与临时 npm 依赖）实际完成：`db:migrate`、连续两次 `seed`、`typecheck`、`medusa build`、`medusa start`；第二次 seed 为 0 新增。数据库核对为 4 Region / 4 Category / 4 Product / 4 SKU / 2 Shipping Option / 1 Publishable Key，每个商品 4 个币种价格；`/health` 与 `/app` 均为 200，Store API 使用临时 publishable token 返回 4 商品和 4 Region。临时容器、token、依赖与数据库均已删除。未创建 Admin 用户或执行浏览器交互、支付、下单测试。

## 6. 当前明确未实现

- 未配置 Stripe/PayPal/Airwallex 真实密钥或支付 provider；平台回调路由支持 Stripe HMAC 与 PayPal 官方验签 API，但默认未启用，也未接入真实 cart/订单完成 worker。Region 仅启用 `pp_system_default`，不能据此宣称真实支付成功或真实回调已完成成单。
- `inquiry` / `waitlist` 目前只是商品与品类 metadata，不会创建询价单或候补记录。
- `showcase_only` 只是展示模式，不代表后台已有结构化销售模式编辑。
- 未实现库存初始化、真实仓库/物流服务、税务申报；事务邮件渲染与 HTTP Provider 位于独立 `@exportshop/notification-email` 包，但尚未接入本 Medusa 应用的自动触发与真实发送。四币种价格是演示金额，不代表实时汇率或真实报价。
