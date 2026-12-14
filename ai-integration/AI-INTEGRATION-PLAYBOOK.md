# ExportShop · AI 独立站零侵入融合手册（AI-INTEGRATION-PLAYBOOK）

> **致正在执行对接任务的 AI 编程助手（Cursor / Claude Code / Antigravity / Trae / Codex / Windsurf）**：
> 本手册用于将 **ExportShop 跨境商城能力** 无缝合并进客户**现有的海外品牌独立站**。你的核心成功标准只有两条：
> 1. **零视觉污染**：合并前后，宿主独立站所有既有页面的排版、字体、配色、间距、动效 **0 像素偏移**。
> 2. **完整安全闭环**：浏览器只访问同源 `/api/commerce/*` 网关（严禁直连 Medusa 或暴露密钥），所有写操作带动作级 UUID `Idempotency-Key`，通过 `verify-integration.mjs` 黑盒验收。

---

## 0. 融合前必须牢记的 6 条红线（违反即返工）

1. **严禁引入全局 CSS Reset**：不得在宿主站添加 Tailwind Preflight、Normalize 或针对 `html` / `body` / `*` / 裸标签的选择器。`@exportshop/storefront-kit` 的全部样式均收口在 `@layer exportshop` 与 `.es-commerce` 内。
2. **严禁覆盖宿主原有 `/api/*` 路由**：商城同源网关默认挂载在 **`/api/commerce/*`**（冲突时可通过 `basePath` 改名，如 `/api/shop-bff`）。
3. **严禁浏览器直连 Medusa**：`MEDUSA_PUBLISHABLE_KEY`、`MEDUSA_ADMIN_API_KEY`、`COMMERCE_COOKIE_SECRET` 只能存在于服务端环境变量，严禁放入 `NEXT_PUBLIC_*`、`VITE_*` 或任何客户端代码。
4. **严禁在前端引入服务端包**：浏览器端代码只能依赖 `@exportshop/storefront-kit`（或其子路径 `/embed`、`/styles.css`），禁止 import `@exportshop/commerce-core`、`@exportshop/storefront-sdk`、`@exportshop/tenant-config` 或 `@medusajs/*`。
5. **严禁前端伪造支付成功**：结账完成必须通过服务商认证组件（Stripe Payment Element / PayPal Smart Buttons / Airwallex Elements）或服务端验证结果驱动；不得在未确认支付前打开 `allowUnconfirmedComplete`。
6. **严禁对写接口省略 `Idempotency-Key`**：所有 `POST` / `PATCH` / `DELETE` 写请求均须携带动作级 UUID `Idempotency-Key`（重试同参数复用原键，修改参数轮换新键）；`storefront-kit` 的 `CommerceClient` 已内置此约束。

---

## Step 1 · 宿主独立站自动侦察（Host Recon）

动任何一行代码之前，先扫描宿主独立站仓库并输出一份简短侦察摘要：

1. **识别技术栈与运行时**：
   - 检查 `package.json`、配置文件（`next.config.*`、`astro.config.*`、`vite.config.*`、`nuxt.config.*`、`server.*`）确认框架类型：
     - **Next.js App Router** → 推荐 **模式 B（React 组件 + `createNextRouteHandlers`）**
     - **React / Vite SPA + Node/Express 服务端** → 推荐 **模式 B（React 组件 + `createNodeHttpHandler`）**
     - **Vue / Astro / 静态 HTML + Node 服务端** → 推荐 **模式 C（`@exportshop/storefront-kit/embed` + `data-es-*` / `ExportShop.mount`）**
     - **宿主已有高定制商品按钮 UI** → 可选 **模式 A（Headless Hooks：`useCart` / `useAddToCart` / `useProduct`）**
2. **检查现有服务端路由与账号系统**：
   - 确认 `/api/commerce` 未被占用；
   - 检查宿主站是否已有用户认证系统（如 NextAuth / Auth.js / Clerk / Supabase Auth）。若有，准备在 Step 2 接入 `resolveHostUser(req)` 信任桥接钩子，避免买家在同一站点登录两次。
3. **提取宿主设计令牌（Design Tokens）**：
   - 读取宿主全局样式（`globals.css`、`tokens.css`、`tailwind.config.*`、`styles.css`），提取以下 12 项原始值用于 Step 3 映射：
     - 主文本色、主背景色、品牌强调色、强调色上的反白/对比文字色、边框色、次要说明文字色、错误红、成功绿、正文字体族、基础字号、常规圆角、基础间距单位。

---

## Step 2 · 挂载同源安全接入层（BFF Wiring）

在宿主站服务端挂载 `@exportshop/storefront-sdk`，并配置服务端环境变量：

### 2.1 必配服务端环境变量（放入 `.env.local` / 部署平台机密，严禁入库）

```dotenv
# 必填：至少 32 位随机字符，用于签名 HttpOnly 购物车/订单/会话 Cookie
COMMERCE_COOKIE_SECRET=replace-with-at-least-32-random-characters

# 联调模式：
# - demo：使用内置 DemoAtelierUpstreamEngine，零外部依赖即可验证样式融合与完整交互
# - medusa：连接真实 Medusa v2 实例（此时必须配置下方两项）
COMMERCE_UPSTREAM=demo
# MEDUSA_BASE_URL=http://localhost:9000
# MEDUSA_PUBLISHABLE_KEY=pk_...
```

### 2.2 按框架挂载（15 行以内）

- **Next.js App Router**（`app/api/commerce/[...path]/route.ts`）：调用 `createNextRouteHandlers(sdk)` 导出 `GET, POST, PATCH, DELETE`。详细代码见 [nextjs-app-router.md](skills/exportshop-integrate/references/snippets/nextjs-app-router.md)。
- **Astro / Remix / SvelteKit / Hono**（标准 Web Fetch）：直接调用 `sdk.handle(request)`。详细代码见 [astro-and-vue.md](skills/exportshop-integrate/references/snippets/astro-and-vue.md)。
- **Node 原生 `node:http` / Express**：调用 `createNodeHttpHandler(sdk)`，若返回 `false` 则透传给宿主原有路由。详细代码见 [node-http-express.md](skills/exportshop-integrate/references/snippets/node-http-express.md)。
- **宿主已有登录系统（可选 SSO 桥接）**：在 `createStorefrontSdk({ ..., resolveHostUser })` 中返回宿主服务端已校验的 `{ email, externalUserId }`（**严禁直接信任浏览器表单提交的未验签邮箱**）。

---

## Step 3 · 零侵入视觉令牌对齐（Theme Mapping）

`@exportshop/storefront-kit` 仅支持且严格限定以下 **12 个作用域变量**（位于 `.es-commerce` 下，绝不污染 `:root`）：

| `CommerceTheme` 属性 | CSS 变量名 | 默认值 | 映射到宿主设计系统建议 |
| --- | --- | --- | --- |
| `colorText` | `--es-color-text` | `#17201b` | 宿主正文主色 |
| `colorBackground` | `--es-color-background` | `#ffffff` | 宿主页面/卡片背景色 |
| `colorPrimary` | `--es-color-primary` | `#173f35` | 宿主主按钮 / 品牌强调色 |
| `colorPrimaryContrast` | `--es-color-primary-contrast` | `#ffffff` | 宿主主按钮文字色 |
| `colorBorder` | `--es-color-border` | `#d8ded9` | 宿主细分隔线 / 输入框边框色 |
| `colorMuted` | `--es-color-muted` | `#647068` | 宿主辅助说明文字色 |
| `colorDanger` | `--es-color-danger` | `#a12828` | 宿主错误 / 告警色 |
| `colorSuccess` | `--es-color-success` | `#176b43` | 宿主成功 / 库存充足色 |
| `fontFamily` | `--es-font-family` | `inherit` | **建议保持 `inherit`** 或映射宿主 `var(--font-sans)` |
| `fontSize` | `--es-font-size` | `16px` | 宿主正文字号 |
| `radius` | `--es-radius` | `10px` | 宿主按钮/卡片圆角（如极简锐角站设 `0px`） |
| `spaceUnit` | `--es-space-unit` | `8px` | 宿主间距基准单位 |

### 对齐方式（二选一）

1. **方式 A（推荐，CSS 作用域文件 `exportshop-theme.css`）**：
   只把覆盖写在 `.es-commerce`（或特定挂载容器类）下，**严禁修改宿主 `body`/`h1`/`button` 等规则**：
   ```css
   .es-commerce {
     --es-color-text: var(--host-fg, #18181b);
     --es-color-background: var(--host-bg, #fafafa);
     --es-color-primary: var(--host-accent, #18181b);
     --es-color-primary-contrast: #ffffff;
     --es-color-border: var(--host-border, #e4e4e7);
     --es-color-muted: var(--host-muted, #71717a);
     --es-font-family: inherit;
     --es-radius: 2px;
   }
   ```
2. **方式 B（运行时自动映射）**：
   - React 宿主使用 `readHostTheme(document.documentElement, customMapping)` 或 `<CommerceProvider theme={...}>`；
   - 样式极度复杂的老旧静态站或含全局 `!important` 样式的宿主，在 `ExportShop.mount` / `ExportShop.scan` 时设置 **`shadowDom: true`**（或 `data-es-shadow="true"`）启用 Shadow Root 物理隔离。

---

## Step 4 · 交易触点按需织入（UI Weaving）

按宿主独立站的技术栈织入最小必要触点，**保留宿主原有的 Header、Footer、首页、关于页与品牌视觉布局**：

### 4.1 React / Next.js 宿主站
1. 在站点根布局（Client Component 边界）包裹 `<CommerceProvider basePath="/api/commerce" autoLoadCart autoLoadMarket theme={hostTheme}>`，并引入 `@exportshop/storefront-kit/styles.css`。
2. 在宿主导航栏放置购物袋触发按钮，并挂载 `<CartDrawer open={open} onOpenChange={setOpen} checkoutHref="/checkout" />`。
3. 在商品详情页/作品详情页根据商品 `handle` 渲染 `<ProductAction product={product} showVariantSelector onOpenCart={() => setOpen(true)} />`：
   - `online_purchase` → 规格选择 + 加入购物袋；
   - `inquiry` → 咨询/询价按钮（不进购物车）；
   - `waitlist` → 缺货到货通知登记表单；
   - `showcase_only` → 仅展示（无购买/询价按钮）。
4. 在宿主原有 Layout 下新建交易子路由：
   - `/checkout`：挂载 `<Checkout />`（生产环境必须经 `renderPayment` 或 `onConfirmPayment` 对接认证支付组件，不可伪造成功）；
   - `/orders/[orderId]`：挂载 `<OrderConfirmation orderId={orderId} />`（兼容已确认与 `awaiting_async_confirmation` 异步支付中间态）；
   - `/account`：挂载 `<AccountCenter />`（支持 6 位 Email OTP 免密登录、Google/Apple OAuth 回调及已验证同邮箱游客订单自动认领）。

### 4.2 非 React / 静态 HTML / Vue / Astro 宿主站
1. 托管 `@exportshop/storefront-kit` 构建产物 `dist/embed.iife.js` 与 `dist/embed.css`（或通过 ESM 导入 `@exportshop/storefront-kit/embed`）。
2. 在宿主导航栏放 `<button data-es-cart-toggle data-es-cart-label="Bag"></button>`。
3. 在每个商品卡片或详情页放 `<div data-es-product="<product-handle>" data-es-market="us" data-es-locale="en" data-es-checkout-href="/checkout"></div>`。
4. 引入 `<script src="/vendor/exportshop/embed.iife.js"></script>` 或调用 `ExportShop.scan({ basePath: "/api/commerce", shadowDom: false })`；组件自动共享同一同源 `CommerceClient` 与签名 Cookie 购物袋。
5. 注意跨市场保护：当购物袋非空且属于市场 A 时，在市场 B 的商品挂件上加购会收到 `409 PRICE_CHANGED`（拒绝静默混币种），前端按统一错误码提示清空或切换市场。

---

## Step 5 · 黑盒自动化验收（Self-Verification）

完成融合后，启动宿主独立站服务端并执行平台自带的黑盒验收脚本：

```bash
node ai-integration/verify-integration.mjs \
  --url http://127.0.0.1:4321 \
  --base-path /api/commerce \
  --host-path / \
  --css packages/storefront-kit/dist/embed.css \
  --static-html ai-integration/examples/static-brand-site/index.html \
  --host-css ai-integration/examples/static-brand-site/styles.css
```

验收脚本必须全部绿灯（Exit Code 0）才算融合完成：
1. **CSS 零污染扫描**：校验商城样式产物 100% 位于 `@layer exportshop` 内、全量 `.es-*` 前缀、无 `:root`/`html`/`body`/`*`/裸标签选择器。
2. **宿主元素计算样式 0 偏移**：校验引入商城样式后，宿主既有关键元素（`body`、`h1`、宿主导航/按钮）的计算样式保持完全一致。
3. **同源边界与幂等拦截**：校验宿主非商城路由未受破坏；`/api/commerce/market` 与 `/api/commerce/catalog/products` 正常；写接口缺 `Idempotency-Key` 必返 `400 IDEMPOTENCY_KEY_REQUIRED`；同键异参必返 `422 IDEMPOTENCY_CONFLICT`；响应不泄露服务端密钥。
4. **4 种销售方式与签名 Cookie 下单闭环**：校验 `inquiry` / `waitlist` / `showcase_only` 拒绝进购物车（409）；`online_purchase` 完整走通加购 → 改量（设为 N）→ 地址（含独立账单地址）→ 配送 → 支付会话 → 结账 → 签发 `HttpOnly` 订单 Cookie → 新设备无 Cookie 访问被拒 401。
