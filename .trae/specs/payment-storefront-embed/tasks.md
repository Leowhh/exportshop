# T-203 / T-205 Phase A / T-301 - 实施队列

> WBS 状态以 `docs/PROGRESS.md` 为唯一事实来源。T-205 本轮只完成 Phase A；原始退款 E2E 未完成前不得将 WBS T-205 标为 `[x]`。早期 issue 中的“待 Rxx”是该轮修复时的历史状态；R22 已总体 PASS 且无新 finding，因此本文件 issue 统一标为 `completed`，最终结论以 `review.md` 末尾和「Issue Follow-Up If Needed」为准。

## Task 1: T-203 支付验签、事件归一化与 Webhook 入口
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 锁定看板 T-203 为 `[~]`。
  - 在 `packages/commerce-core` 增加支付 Provider 契约、Stripe/PayPal 验签与事件归一化；原始 body、时间戳、配置缺失和 body 大小失败关闭。
  - 提供可复用 Web Standard 平台 Webhook handler，复用 `WebhookInboxService`，不套用浏览器写接口的 `Idempotency-Key` 要求。
  - 在 `apps/commerce-demo` 增加薄路由和可选环境变量示例，不改动 seed/商品逻辑。
- **Acceptance Criteria Addressed**: AC-1
- **Test Requirements**:
  - `rule` TR-1.1: Stripe 合法/错误签名、过期时间戳、原始 body 变更；PayPal 必要 Headers/配置缺失与 mock 验签分支均有自动化测试，失败返回 401 且不入库。
  - `rule` TR-1.2: 有效事件返回 200 并入队；同 provider/eventId 重复投递只产生一个 Inbox 记录；非目标事件可 ignored，body 超限/非法 JSON 返回明确 4xx。
  - `rule` TR-1.3: Medusa 路由/构建或 Web Standard 适配器至少一种可执行挂载证据；密钥只从环境变量读取且不出现在客户端包。
- **Notes**: 不要求真实渠道 SDK 或沙箱；PayPal 验签若采用官方 Webhook API，需通过可注入 HTTP client 测试，禁止将“解码事件”当成验签。
- **Completion Evidence**: `payment-webhooks.test.ts` 最终 15/15 通过，覆盖 Stripe 合法/错误/过期/篡改原始 body、配置失败关闭、PayPal OAuth+官方验证 API 成功/拒绝及缺 header、HTTP 401/405/413/503 和重复事件。`apps/commerce-demo` 已增加 preserveRawBody 中间件、`/hooks/platform/[provider]` 薄路由和环境模板，`pnpm --filter @exportshop/commerce-demo typecheck` 与 `medusa build` 通过。真实 Medusa HTTP 启动冒烟中错误签名 401、合法首次/重复事件 200 且 duplicate false/true、PayPal 未配置 503；真实渠道沙箱与公网 Webhook 尚未执行。

## Task 2: T-203 支付处理、成单协调与本地 Worker
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 将归一化支付事件接入可注入的 `PaymentCompletionPort`，由调用方从 cart/payment 查询构造 `CompleteCartState`，避免在核心伪造 Medusa 订单。
  - 提供事件处理器：成功/失败/退款/未知事件分类、资源锁、deferred/ignored、重复事件和异常处理。
  - 提供本地 dispatch/worker 函数，消费 Inbox 与 Outbox 的显式任务；记录真实 pg-boss worker 尚未替换。
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule` TR-2.1: 同一支付事件/同一 paymentRef 重复处理只成单一次；不同事件重复投递不重复执行 `completeCartOnce` 或邮件入队。
  - `rule` TR-2.2: 金额/币种不符不确认订单；P-06 `manual_review` 或 mock `auto_refund` 行为与既有策略一致，退款操作键由内部 ID 派生；未知/缺 cart 事件 deferred，非目标事件 ignored。
  - `rule` TR-2.3: 处理器异常后可重试且记录 attempts/lastError；同资源串行锁被使用；不出现随机/时间戳外部幂等键。
- **Notes**: 真实支付查询和 Medusa 订单完成仍未实现，端口未配置时应明确返回 503/defer，不伪造支付成功。
- **Completion Evidence**: `PaymentWebhookProcessor` 复用 `completeCartOnce`，覆盖同 cart/payment 重放不重复扣库存、缺 cart deferred、金额异常 manual_review/auto_refund、内部退款键、JPY 零小数和处理器异常退避；`drainPaymentWebhookIds/processOneDueWebhook` 提供显式本地一次性调度。Inbox 异常现在记录 deferred/lastError/attempts。真实 Medusa cart loader、退款 adapter 与 pg-boss worker 未接入，文档明确保留该边界。

## Task 3: T-203 多语言事务邮件与 Resend/SendGrid 适配器
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2（可并行开发模板，但统一接入 Outbox 在其后）
- **Description**:
  - 新建 `packages/adapters/notification-resend`（如更适合可命名 `notification-email` 并导出 Resend/SendGrid），提供 en/zh 的 order_placed、email_otp、refund_notification 模板。
  - 实现可注入 fetch 的 Resend/SendGrid HTTP Provider、错误归一化和服务端环境配置；将 Outbox topic 映射到模板。
  - 在 `apps/commerce-demo`/文档中给出本地开发默认的 no-op/test transport；不真实发送邮件。
- **Acceptance Criteria Addressed**: AC-3, AC-8
- **Test Requirements**:
  - `rule` TR-3.1: 三类主题的 en/zh 渲染包含必要订单/OTP/退款信息，HTML 转义买家可控字段，不泄露密钥；缺失 locale 回退 en。
  - `rule` TR-3.2: mock fetch 验证 Provider endpoint、鉴权 header 只在服务端、请求体和错误处理；Outbox 同一 dedupeKey 不重复发送，失败重试与成功 sent 至少各一项。
  - `rule` TR-3.3: 包构建和根测试通过；README 明确未进行真实邮件投递，refund 模板不代表退款流程已实现。
- **Completion Evidence**: `@exportshop/notification-email` 已构建；19 项测试覆盖 en/zh 三主题、XSS 转义、locale 回退、Resend/SendGrid mock endpoint/鉴权/错误、Outbox 去重、失败退避后成功和未知主题。Provider 不在错误中泄露密钥。未进行真实邮件投递，未接入 Medusa 业务事件自动触发；refund_notification 仅是模板与 Outbox 映射，不代表退款流程完成。

## Task 4: T-301 Vite embed 构建、挂载 API 与 Shadow DOM
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None（与 Task 1-3 不同包，可并行；不得同时改 kit 公共 React 组件除非必要）
- **Description**:
  - 在 `packages/storefront-kit` 增加 Vite + plugin-react 构建、embed 入口和 package exports，保留现有 tsc ESM 主入口。
  - 实现 `ExportShop.mount/unmount/scan`、data-es-product/data-es-cart-toggle、共享 Client/购物袋状态、重复挂载防护和参数更新。
  - 实现可选 Shadow Root、样式注入、错误/空态与清理；补 README 的静态 HTML/Vue/Astro 示例。
- **Acceptance Criteria Addressed**: AC-7, AC-8
- **Test Requirements**:
  - `rule` TR-4.1: 构建生成可独立加载的 JS/CSS，package exports/类型路径有效；embed 产物不包含 `commerce-core`、`@medusajs/*` 或 Node 内置服务端模块。
  - `rule` TR-4.2: DOM 测试覆盖 data 属性自动挂载、mount 多实例共享状态、重复 scan 不新增 root、unmount 清理、配置错误/API 错误可见。
  - `rule` TR-4.3: shadowDom 模式下样式进入 Shadow Root 且商品/购物袋交互可运行；非 shadow 模式仍通过既有 CSS 零污染守卫。
  - `rubric` TR-4.4: 非 React 宿主接入体验；scale 1-5；anchors 1=无法独立加载，3=可挂载但配置/生命周期/示例不全，5=script/API/类型/主题/Shadow/卸载与错误处理完整；threshold >=4；evidence=README 示例与 DOM 测试。
- **Notes**: 若现有 CartDrawer 使用 portal，需保证 Shadow Root 内样式和事件；不得将样式全局注入宿主。
- **Completion Evidence**: `storefront-kit-embed.test.tsx` 5/5 通过，覆盖 data 属性、重复 scan、共享 Client/角标、update、无效配置/API 错误、unmount 恢复、Shadow 样式与加购/抽屉数量。`pnpm --filter @exportshop/storefront-kit build` 通过；Vite ESM 387.80 kB、IIFE 248.54 kB，React 打入 IIFE。`verify-embed.mjs` 校验 exports/`embed.d.ts`/CSS、禁止 server import 与 `process.env.NODE_ENV` 残留，并在无 Node 全局的 jsdom 中执行真实 IIFE，验证 `{mount,scan,unmount}`、商品按钮渲染及卸载清理。README 已补静态 HTML/Vue/Astro。跨市场加购由 BFF 409 守卫；TR-4.4 自评 **5/5**（script/ESM/类型/主题/Shadow/更新/卸载/错误/示例齐全）。真实第三方宿主浏览器未测，不据此声称所有框架视觉均已验收。

## Task 5: T-205 demo-storefront 基础工程、同源 BFF 与视觉移植
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None（可与 Task 1-4 并行）
- **Description**:
  - 创建 `apps/demo-storefront`，固定 Next 15 与 React 19 兼容版本，保留官方 Starter MIT LICENSE/NOTICE 和来源说明。
  - 只移植所需布局、商品和全局视觉基础，移除/避免官方 JS SDK 直连交易；挂载 `/api/commerce/[...path]`。
  - 配置 Demo 上游与可选 Medusa 上游的服务端选择、cookie secret、市场/locale；添加 `.env.example` 和启动 README。
  - 建立首页/商品列表/详情/购物袋/结账/订单页基本路由与错误边界。
- **Acceptance Criteria Addressed**: AC-4, AC-5, AC-8
- **Test Requirements**:
  - `rule` TR-5.1: `next build` 成功，`/api/commerce/[...path]` GET/POST 经 SDK 可访问；客户端产物和源码无 Medusa 服务端密钥/浏览器直连 Medusa 交易请求。
  - `rule` TR-5.2: 官方 LICENSE/NOTICE 和修改来源存在；根 workspace 构建与测试包含新应用且不要求真实 Medusa/支付凭据。
  - `rubric` TR-5.3: 演示站安装启动与目录可理解性；scale 1-5；anchors 1=无法构建/启动，3=可运行但环境和页面说明有缺口，5=安装、环境、市场、上游模式、路由和限制均可直接照做；threshold >=4；evidence=README 与构建/启动记录。
- **Notes**: 不整仓复制 starter；不保留无效的账户/支付/搜索死链。
- **Completion Evidence**: Next 15.3.9 / React 19.0.0 生产构建通过，9 个路由/页面生成；根构建包含该应用。生产服务 `/`、`/products`、商品详情、`/bag`、`/checkout`、`/orders/lookup`、`/account` 均 HTTP 200，目录与 `/market` 同源 API 正常。BFF 按请求惰性初始化，构建期不需要密钥，生产首请求仍强制 `COMMERCE_COOKIE_SECRET`。React 已统一 19.0.0，避免 kit/演示站多实例。LICENSE/NOTICE、来源和 `.env.example` 存在；TR-5.3 自评 **4/5**（安装、模式、市场、路由和限制完整；真实浏览器视觉未验证，因此不给 5）。

## Task 6: T-205 三主题、双市场与核心购物页面集成
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 5, Task 4（若复用 embed；也可直接使用 React 包，不强制等待）
- **Description**:
  - 接入 ProductAction、CartDrawer、Checkout、OrderConfirmation 与游客查单/OTP；提供市场和语言切换。
  - 实现 Minimal Gallery、Obsidian Tech、Warm Editorial 三套宿主主题与 12 个 ES 变量映射、持久化和实时切换。
  - 明确本地“演示确认”与真实支付的区别；真实支付 renderPayment 未配置时不得显示伪造的渠道成功。
- **Acceptance Criteria Addressed**: AC-4, AC-5, AC-6, AC-8
- **Test Requirements**:
  - `rule` TR-6.1: 三主题各有独立宿主/CSS 变量配置，切换不重置购物车且刷新保留；kit 全局选择器守卫不回归。
  - `rule` TR-6.2: US/USD 与 EU/EUR 两条路径的市场、税费、配送和金额断言通过；地址校验、配送选择、本地确认和订单读取使用同源 API。
  - `rule` TR-6.3: 订单 ID 切换/失败不展示旧订单；未支持支付/退款能力显示明确状态，不伪造成功。
- **Notes**: 若真实浏览器 E2E 不可用，至少执行 jsdom/Next route 集成并明确不是浏览器 E2E。
- **Completion Evidence**: 演示站模型/市场测试 6/6、BFF 旅程 4/4、Provider jsdom 1/1 通过。真实 HTTP 冒烟完成 US：$280 + $15 配送 + $22.40 税 = $317.40，EU：€260 + €12 配送、含税不另加 = €272，均本地成单且凭订单 Cookie 读取成功。OTP 新设备查单由集成测试覆盖。三主题通过模型与 Provider 测试，全局 CSS 守卫未回归；真实浏览器不可用，未人工验证切换/刷新视觉。退款入口禁用并指向 T-403，Medusa 模式不伪造支付/成单。新增跨市场守卫：非空 US 袋加 EU 商品返回 409 `PRICE_CHANGED` 且原袋不变，清空后可建 EU 袋；首次直接 EU 加购也会持久化 EU/zh 市场 Cookie。

## Task 7: 全量验证、T-205 退款缺口与交接
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1-6
- **Description**:
  - 运行根 build/test、默认与真实 PostgreSQL 测试、provision dry-run；尽可能启动 demo-storefront 做 HTTP/浏览器冒烟。
  - 更新 PROGRESS：T-203/T-301 仅在对应 TR 全过后完成；T-205 保持 `[~]`，记录 Phase A 和退款 blocked 项。
  - 更新 README、能力矩阵、Session 04 交接和下一批任务建议。
- **Acceptance Criteria Addressed**: AC-1～AC-8
- **Test Requirements**:
  - `rule` TR-7.1: 根 `pnpm run build`、`pnpm test` 通过，无既有测试回归；真实 PostgreSQL 用例单独报告，不将 skipped 写成通过。
  - `rule` TR-7.2: 看板任务数、完成数、Ready 队列与实际状态一致；T-205 原始退款 E2E 明确未完成并关联 T-403，不虚假标 `[x]`。
  - `rubric` TR-7.3: 交接质量；scale 1-5；anchors 1=状态/边界失实，3=主流程可接续但证据或限制不全，5=命令、环境、验证、截图/日志、沙箱与退款缺口、下一棒建议完整；threshold >=4；evidence=PROGRESS/README/Review。
- **Completion Evidence**: R10 修复后最终 `pnpm run build` 全绿（8 个执行构建的 workspace 项目，embed 校验通过）；真实 PostgreSQL 16.16 + `TEST_DATABASE_URL` 下 `pnpm test -- --reporter=dot` **17 文件 / 225 项通过 / 0 skipped**，迁移 7/7；支付 **61/61**、支付+幂等 **66/66**；`pnpm run provision:dry-run` 通过且 warnings=[]；`git diff --check` 此前无空白错误（仅 LF→CRLF 提示）。另跑演示站 Provider 1/1。浏览器桥接与独立 browser agent 均报 “Browser guest is not ready”，因此无真实浏览器视觉/E2E 或截图证据，已在 README/PROGRESS 明示。R5～R10 结论均为 fail；R10-F1～F5 已修并补回归，但必须等待全新 R11；T-203/T-205 保持 WBS `[~]`，T-301 同样保持 `[~]`，不得提前标完成。TR-7.3 自评 **4/5**（证据与缺口完整，浏览器视觉证据缺失使交接不能评 5）。

## Issue R1-F1: OAuth/注册身份伪造与订单越权
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Acceptance Criteria Addressed**: AC-4, AC-5
- **Test Requirements**:
  - `rule`: 未配置 OAuth verifier 时 callback 失败关闭；伪造 email/externalUserId 不得建立会话或认领订单；验证器返回的已验证身份才可登录。
  - `rule`: 注册接口对已验证老邮箱不建立会话；未验证新邮箱也不能 claim/read 订单；合法 OTP 登录路径不回归。
- **Completion Evidence**: `CreateStorefrontSdkOptions.verifyOAuthIdentity` 服务端端口已加入；未配置返回 503，凭据无效/身份未验证返回 401，幂等 subject 使用验证后的 provider/externalUserId，不再信任 body email。注册成功/重放不再附会话。`storefront-sdk-and-overseas-account.test.ts` 3/3 通过，新增伪造 Apple code+受害者邮箱 401、重复注册无 `es_session`、注册后订单读取 401、未配置 OAuth 503；合法 OTP、Apple verifier、Host SSO 与既有订单旅程通过。真实 Google/Apple token 校验仍由宿主实现，不在本 issue 虚构。

## Issue R1-F2: PayPal Checkout purchase_units 金额归一化
- **Status**: `completed`（R7 确认原金额反例关闭）
- **Priority**: high
- **Depends On**: None
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule`: CHECKOUT.ORDER.COMPLETED 的 purchase_units[].amount 正确汇总为最小单位与币种；多 unit/币种不一致/缺金额失败关闭或 defer，不得按 0 元确认。
- **Completion Evidence**: 首轮修复可汇总多 unit，但 R2 复现 `10.004 USD → 1000`、非法顶层金额被忽略，因此未关闭。R2-F2 修复已改为 PayPal 主币十进制精确解析：超精度/负数/非有限值返回 null，逐 unit 整数 minor 求和，顶层金额只要存在就必须有效且一致，Stripe 仍按最小单位整数解析。新增超精度 unit/多 unit、非法顶层金额、数字主币、JPY 与缺失顶层金额测试；`payment-webhooks.test.ts` 20/20 通过。待 R3 独立复核后才能标 completed。

## Issue R1-F3: PayPal 同订单 capture/order 引用误判重复付款
- **Status**: `completed`（R7 确认原关联反例关闭；新增 alias 冲突保护待 R8）
- **Priority**: high
- **Depends On**: R1-F2
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule`: 同一 PayPal order 的 order completed 与 capture completed 以稳定 payment group 幂等重放，不触发第二次库存/订单/自动退款；capture ID 保留为退款操作引用。
  - `rule`: 只有经核实的独立第二笔付款才进入 duplicate-payment 异常路径。
- **Completion Evidence**: 首轮仅覆盖带 order 关联的 capture；R2 复现缺 `related_ids.order_id` 时 capture ID 被当成独立订单组并错误退款。R2 修复后，R3 又复现旧载荷的非空 capture 分组绕过查询、lookup 回显 capture ID 仍被信任，因此仍未关闭。当前新增 `orderRelationshipVerified`：所有无该证据的 PayPal capture（含旧 Inbox 非空分组）都强制查询；`PayPalOrderRelationship` 必须提供匹配的 `captureId/cartId/verified:true`，且 orderId 不得回显 capture/resource ID，否则 defer。`completeCartOnce` 对 `orderRelationshipSource:"lookup"` 的异组付款在 cart 锁内只登记去重的 `UNVERIFIED_DISTINCT_PAYMENT_GROUP / manual_review_queued`，不退款；签名 Webhook 直接证明的独立订单组保留 P-05。新增旧记录“缺 cart defer→order 成单→同 Inbox 到期重试”、lookup 异组不退款、capture 回显 defer、cart 不匹配 defer，以及此前同组/capture-first/独立第二组测试。`payment-webhooks.test.ts` 21/21、与幂等合计 26/26 通过；待全量门禁和 R4 独立复核，不能提前宣称关闭。真实 PayPal 查询 adapter 仍属 T-203 未完成端口。

## Issue R1-F4: PRICE_CHANGED 被最终 4xx 幂等缓存
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Acceptance Criteria Addressed**: AC-4
- **Test Requirements**:
  - `rule`: 跨市场 409 后清空原袋，相同 Idempotency-Key/body 可重新执行并成功；不改变确定性 4xx 与成功响应的重放语义。
- **Completion Evidence**: `RequestIdempotencyCoordinator` 仅对 `PRICE_CHANGED` 将可解除冲突标记 `failed_retryable`，其他确定性 4xx 与成功缓存不变。`demo-storefront-bff-markets.test.ts` 4/4 通过：首次 US 袋加 EU 得 409，清空后使用**同一 key/body**成功建 EU 袋；首次 EU 加购与 Cookie 同步也通过。

## Issue R1-F5: 多市场 ProductAction 键未包含 market/locale
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Acceptance Criteria Addressed**: AC-7
- **Test Requirements**:
  - `rule`: 同 variant/quantity 但不同 market/locale 的动作使用不同 action key，请求体与各自 widget 一致；相同参数重试仍复用 action。
- **Completion Evidence**: `ProductAction` 在调用 `execute` 前把 market/locale 放入 input hash，operation 不再事后追加导致 hash/body 不一致。`storefront-kit-embed.test.tsx` 6/6 通过，新增同 variant/quantity 的 US/en 与 EU/zh 两个实例产生不同幂等键、各自请求体正确。

## Issue R1-F6: 移除无路由/无写保护的 PUT 暴露
- **Status**: `completed`
- **Priority**: low
- **Depends On**: None
- **Acceptance Criteria Addressed**: AC-8
- **Test Requirements**:
  - `rule`: Next 适配器不再导出未实现的 PUT；既有 GET/POST/PATCH/DELETE 存在性测试同步修正，演示站不声明 PUT。
- **Completion Evidence**: Next 适配器和 demo BFF 均移除 PUT，注释/类型同步；账号适配器测试断言 `"PUT" in handlers === false` 并通过。未来新增 PUT 必须同时实现路由、CSRF、幂等预检与测试。

## Issue R2-F3: 交接记录提前宣称 R1 全部完成
- **Status**: `completed`
- **Priority**: low
- **Depends On**: R2-F1, R2-F2
- **Acceptance Criteria Addressed**: AC-8
- **Test Requirements**:
  - `rule`: R2 fail 后重新打开 R1-F2/F3，PROGRESS/tasks 不再宣称六项均关闭；最终测试数与最新全量门禁一致，T-301 在 R3 pass 前保持 `[~]`。
- **Completion Evidence**: review.md 已登记 R2 fail 与三项 findings；R1-F2/F3 已改为 `in_progress` 并保留首轮不足与新修复证据；PROGRESS 已改为 R2 fail、两项重新打开。最终完成状态留待 R3 后更新。

## Issue R3-F3: 交接计数与门禁状态陈旧
- **Status**: `completed`
- **Priority**: low
- **Depends On**: R3-F1, R3-F2
- **Acceptance Criteria Addressed**: AC-8
- **Test Requirements**:
  - `rule`: 专项计数按实际文件与用例求和；全量 build/test 后更新最新数量，不再写“待门禁”；R3 fail 与未关闭项保持准确。
- **Completion Evidence**: review.md 已登记 R3 fail；PROGRESS 已记录 184/184 曾由 R3 独立复跑，并将支付专项改为最新 21/21、合计 26/26；R3-F1/F2 的修复证据明确标注待 R4，而非提前关闭。最终全量数量以本轮 R3 修复后的命令输出为准。

## Issue R4-F1: Inbox 恢复载荷运行时类型校验
- **Status**: `completed`（R7 确认关闭）
- **Priority**: high
- **Depends On**: R3-F1
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule`: 畸形关系标记/金额/ID/ref/status/provider 不得进入成单或退款；旧可选字段兼容。
- **Completion Evidence**: 已实现完整恢复校验与严格 `=== true`；R5 发现 eventType/eventId trim 未写回，已修复并通过处理器测试。R6 确认 R5-F6 closed；Stripe 无 PaymentIntent 的 charge.refund 现在保持 paymentRef=null 并 defer，PayPal 退款优先取 related_ids.capture_id。待 R7 复核。

## Issue R4-F2: 退款失败不得记为 auto_refunded/processed
- **Status**: `completed`（R6 乱序残留后待 R7 复核）
- **Priority**: high（review medium，但涉及资金状态真实性）
- **Depends On**: None
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule`: succeeded 才能 auto_refunded；unknown 必须 refund_pending + Inbox 退避且稳定键重试；failed/不可安全重试进入人工复核。
- **Completion Evidence**: P-05/P-06 均检查 runExternal 结果，只有 succeeded 才 auto_refunded，unknown 退避，failed/requiresManualReview 人工。R5 固定退款意图并阻断后续成单；R6 又发现 refunded 乱序被忽略，现已新增独立外部退款登记与全局付款组信号，在 cart 不可读/缺 cart 时也能阻断成功重试。覆盖 deferred success→refunded→success、部分/缺失金额、PayPal 同组、无 cart 退款、异组付款不受影响和 failed 不阻断。待 R7。

## Issue R4-F3: 支付胜出身份必须包含 provider
- **Status**: `completed`（R7 确认关闭；全局组唯一认领先列入 R7-F3 待 R8）
- **Priority**: medium
- **Depends On**: None
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule`: 只有 `(provider,paymentGroupRef)` 相同才重放；跨 provider 同字符串视为独立付款；退款实体键含 provider。
- **Completion Evidence**: 新订单保存并规范化 `winningPaymentProvider`；旧记录从 `snapshot.channelRef` 恢复，只有明确 Stripe 旧记录默认可信直接关系，旧 PayPal/未知来源的异组付款人工复核。比较与退款实体 ID 均含 provider，异常工单也按 provider 隔离。新增 Stripe/PayPal 同 ID、旧 PayPal/Stripe、lookup 胜出后跨渠道与跨渠道异常 resolution 测试。待 R6。

## Issue R4-F4: 按 provider 路由退款适配器
- **Status**: `completed`（R5 确认关闭）
- **Priority**: medium
- **Depends On**: R4-F3
- **Acceptance Criteria Addressed**: AC-2
- **Test Requirements**:
  - `rule`: 退款请求携带 provider；不得把一个渠道的 capture 交给另一渠道 adapter；缺 adapter 时 defer。
- **Completion Evidence**: 新增 `refundAdapters` 映射与请求 `paymentProvider`；旧单 adapter 仅 provider 匹配时兼容，否则 defer；文档改为双渠道示例。跨渠道测试确认只有 PayPal adapter 被调用。待 R5。

## Issue R5-F1: 固定首次退款意图并处理同组/异组重试
- **Status**: `completed`（R6 确认 closed；R7-F4 的重试中断已修复，回归待 R8）
- **Priority**: high
- **Completion Evidence**: 以 cart + 规范 provider + payment group 建立 disposition；已有处置先于订单 replay，P-06 后续遇单也不改用 P-05 键。新增“P-06 unknown→异组胜出→原事件重试”和“同组纠正事件”回归，断言同一 idempotency key、原金额异常原因且不遗弃 unknown。

## Issue R5-F2: 退款/人工处置必须阻断后续成单
- **Status**: `completed`（R6 发现外部退款乱序残留，待 R7）
- **Priority**: high
- **Completion Evidence**: 所有付款在金额/库存校验前检查 disposition；已退款、退款未决、人工复核/失败均不能扣库存建单，未决继续退避。覆盖库存恢复、同 ref 新 event ID 和 `p06Policy:"manual_review"`。

## Issue R5-F3: 旧订单渠道恢复
- **Status**: `completed`（R6 确认 closed）
- **Priority**: medium
- **Completion Evidence**: `winningPaymentProvider ?? snapshot.channelRef` 经统一 providerIdentity 规范化，兼容 `pp_paypal_paypal`；旧 PayPal 同组 replay 不退款，旧 Stripe 兼容 replay 已测试。

## Issue R5-F4: 跨 provider 与旧订单的关系保护
- **Status**: `completed`（R6 确认 closed）
- **Priority**: medium
- **Completion Evidence**: 当前或胜出方任一为 lookup/unverified 即对异组付款人工处置，不再限制当前 provider；旧 PayPal/未知来源缺 source 时默认 unverified。

## Issue R5-F5: 异常工单按 provider 隔离
- **Status**: `completed`（R6 确认 closed）
- **Priority**: low
- **Completion Evidence**: `PaymentAnomalyRecord` 与 upsert/find 均包含 provider；Stripe pending 与 PayPal refunded 同 ID 测试确认两条记录独立。

## Issue R5-F6: 规范化 eventId/eventType
- **Status**: `completed`（R6 确认 closed）
- **Priority**: medium
- **Completion Evidence**: 恢复校验后将 trim 值写回规范化对象；原始 Inbox payload 不变。处理器测试确认空白 capture 触发 lookup、defer、不退款且不成单。

## Issue R6-F1: 外部 refunded 乱序必须阻断 deferred 成功成单
- **Status**: `completed`（R7-F1/F2 又发现关联绕过，已修，待 R8）
- **Priority**: high
- **Completion Evidence**: 新增 `registerExternalRefund` 与全局付款组信号；refunded 在 loadCart 前处理，PayPal capture 先核验 order 组；completeCartOnce 在 cart+payment 锁内吸收信号并停止成单。测试覆盖 R6 原反例、部分/缺失金额、无 cart、PayPal 同组、异组成功和 failed 后成功。

## Issue R6-N1: 外部账本 provider alias 规范化
- **Status**: `completed`（R7 发现多 alias 冲突，已修，待 R8）
- **Priority**: medium
- **Completion Evidence**: 账本使用 `providerIdentity` 生成复合键，迁移旧 alias 记录并清理重复 Map 条目；unknown 后 `pp_paypal_paypal → paypal` 复用同一 operation ID，attempts 连续且只有一条成功记录。

## Issue R7-F1: Stripe Charge→PI 关联与退款阻断
- **Status**: `completed`（待 R8）
- **Priority**: high
- **Completion Evidence**: 保留 ch_* resourceRef；新增 resolveStripeCharge；无 PI/旧 ch_* 载荷均查询并绑定 PI；未核实写关系审核、defer、冻结已知 cart；PI 成功揭示关联时吸收此前退款观察。覆盖 null/旧 ch_* paymentRef、真实签名事件、无 cart 审核和延迟关联。

## Issue R7-F2: 无 cart PayPal lookup 补全
- **Status**: `completed`（待 R8）
- **Priority**: high
- **Completion Evidence**: 仅当事件自带 cart 时要求与 lookup 一致；null 接受经核验的 resolvedCartId 并登记退款。

## Issue R7-F3: 支付组全局唯一认领
- **Status**: `completed`（待 R8）
- **Priority**: medium
- **Completion Evidence**: ordersByPaymentGroup 与全局 disposition 以 provider+group 为键；跨 cart 同组返回原订单/人工处置，不扣库存。

## Issue R7-F4: 外部信号不得中断原退款稳定键重试
- **Status**: `completed`（待 R8）
- **Priority**: low
- **Completion Evidence**: 有 refundRecordId 的未决/人工状态仍查询外部账本；只有 succeeded 或无退款记录的人工状态直接返回。

## Issue R8-F1: 同 cart 无关关系误解冻
- **Status**: `completed`（已按精确审核键分持冻结，待 R9）
- **Priority**: high
- **Completion Evidence**: 不再按 cart 批量 resolved/delete；仅同 provider+精确 ref 且 cart 相容的审核可解除，其他 hold 保留。新增 ch_unresolved_a/ch_other_b 反例。

## Issue R8-F2: latest_charge/nested capture 与查询竞态
- **Status**: `completed`（待 R9）
- **Priority**: high
- **Completion Evidence**: normalized event 新增并校验 relatedResourceRef；Stripe 支持 string/expanded latest_charge，PayPal 支持 related_ids/nested capture；lookup 前登记 refundObserved open review，成功路径及 orchestrator 锁内复查。新增真实验签、在途查询和 PayPal 延迟关联测试。

## Issue R8-F3: failed 退款重复执行
- **Status**: `completed`（待 R9）
- **Priority**: medium
- **Completion Evidence**: 账本 failed 直接返回人工复核且不再 execute；稳定退款实体/键保留。新增同一 P-06 两次处理仅调用一次测试。

## Issue R9-F1: Checkout Session 展开 PI 的 latest_charge
- **Status**: `completed`（已支持嵌套字段并补真实验签测试，待 R10）
- **Priority**: high

## Issue R9-F2: 历史订单/处置未随 alias 迁移
- **Status**: `completed`（已迁移订单/索引/处置/信号并保留首次退款意图，待 R10）
- **Priority**: high

## Issue R9-F3: 锁内使用旧付款组及退款登记竞态
- **Status**: `completed`（锁内重算并增加单进程 canonical-state 串行化，待 R10）
- **Priority**: high

## Issue R9-F4: failed + unresolved 旧 alias 冲突
- **Status**: `completed`（冲突时人工且不执行，待 R10）
- **Priority**: medium

## Issue R10-F1: bind 锁内旧 target 导致漏迁移
- **Status**: `completed`（锁内重解析最终组并补多步链测试，待 R11）
- **Priority**: high

## Issue R10-F2: 锁过期后双扣/建两单
- **Status**: `completed`（进程内 inventory claim 覆盖到索引提交，待 R11；跨实例 fencing 未实现）
- **Priority**: high

## Issue R10-F3: 二次迁移丢失退款冲突/外部标记
- **Status**: `completed`（单调累积标记 + 禁止自动退款，待 R11）
- **Priority**: high

## Issue R10-F4: 冲突绑定半提交与 alias 环
- **Status**: `completed`（写入前预检、环检测、零写入失败，待 R11）
- **Priority**: medium

## Issue R10-F5: 审核匹配过宽误伤无关付款
- **Status**: `completed`（仅精确关联/canonical 组阻断，待 R11）
- **Priority**: medium

## Issue R11-F1: 库存异常后盲重试双扣
- **Status**: `completed`（per-cart in_flight/deducted/unknown 操作身份、显式对账、商品/地址等快照内容哈希、固定 cart 订单 ID 与快照复用；已补异常、快照失败、alias 合并和购物车变化反例，待 R12）
- **Priority**: high

## Issue R11-F2: 晚关联后已建订单未冻结
- **Status**: `completed`（真实 cartless 退款 Inbox→Processor→lookup 晚绑定后，将已有订单置为 `manual_hold` 并写 `LATE_REFUND_RELATIONSHIP`/外部退款信号；SDK/kit 显示暂停履约；真实物流拦截未接入，待 R12）
- **Priority**: high

## Issue R11-F3: 首次未核实退款原因被 P-06 覆盖
- **Status**: `completed`（新增单调 `blockingReasons`，合并保留 UNVERIFIED/PROVIDER_REFUND_RECEIVED/冲突/外部标记；阻断时不复制新退款身份、不执行；已补 P-06 unknown→未核实合并→重试反例，待 R12）
- **Priority**: medium

## Issue R12-F1: deducted 后被实时库存误判并自动退款
- **Status**: `completed`（deducted 且内容一致时跳过实时可售/上架检查；已补 stock 1→0 + 快照失败反例，待 R13）
- **Priority**: high

## Issue R12-F2: cartless/多步 alias 晚关联绕过 hold
- **Status**: `completed`（统一信号提交点按 canonical 组幂等 hold，覆盖 register/bind/migrate；已补直接 cartless 与 ch→mid→final 反例，待 R13）
- **Priority**: high

## Issue R12-F3: 首次退款意图丢失且 external 阻断 lookup
- **Status**: `completed`（firstRefundIntent 保留首次 record/key/target/amount；hardBlocked 与 external recovery 分离，allowExecute:false 只禁 execute；已补 external-only→P-06 unknown 合并反例，待 R13）
- **Priority**: medium

## Issue R12-F4: 首次 Outbox 发布失败后 replay 不补偿
- **Status**: `completed`（记录 publishFailed，replay 确保原通知消息存在并重排；已补 queue 失败→同组 replay 反例，待 R13。PG 事务/持久 worker 仍未完成）
- **Priority**: medium

## Issue R13-F1: in_flight 对账删除库存操作后双扣
- **Status**: `completed`（对账 async，调用时与锁内均只接受 unknown，并检查 inventory claim；已补阻塞扣减中 not_deducted 反例，待 R14）
- **Priority**: high

## Issue R13-F2: 同 canonical 组重复可信绑定被误判冲突
- **Status**: `completed`（比较旧 alias 的最终 canonical 与 target，同组幂等接受并继续 hold；已补真实 Processor ch→mid→final 后重复 lookup 反例，待 R14）
- **Priority**: high

## Issue R13-F3: UNVERIFIED 合并方向丢失 P-06 首次退款身份
- **Status**: `completed`（refundIntents 双向收集，firstRefundIntent/record/target/amount 始终回填；多 record 冲突；hardBlocked 仅允许原键 lookup 不允许 execute；已补双向合并反例，待 R14）
- **Priority**: medium

## Issue R13-F4: 未决关系提前返回跳过 Outbox 补偿
- **Status**: `completed`（frozen/unresolved 前补偿当前 cart 与同付款组订单；补偿失败继续抛出以免 Inbox 误 processed；已补 queue 失败→review replay 反例，待 R14）
- **Priority**: medium

## Issue R14-F1 / R15-F1: alias 冲突与预检拒绝未完整 hold
- **Status**: `completed`（真冲突保留原映射并 hold 原/新 canonical 组；源/目标已占单导致预检拒绝时也先写冲突 anomaly 并冻结两单，alias/归属不迁移。待 R17 与历史链独立终核）
- **Priority**: high

## Issue R14-F2 / R15-F2: Processor 出口漏补偿与错误覆盖
- **Status**: `completed`（defer、processed、ignored 和异常出口统一补偿相关订单通知；未决关系已有订单返回 defer；处理/defer 与补偿错误聚合保留。待 R17）
- **Priority**: medium

## Issue R14-F3 / R15-F3 / R15-F4: Inbox/Outbox 调度与同 ID 并发
- **Status**: `completed`（首次和 retry 发布失败可 ensureScheduled；首次接收合并 in-flight publish；同 ID 进程内锁、终态/到期复核。待 R17）
- **Priority**: medium/high

## Issue R14-F4: 多退款意图顺序与恢复范围
- **Status**: `completed`（按进程内 observedOrder 固定首次意图，双向合并保持顺序；hardBlocked 时全部意图只读 lookup、禁止 execute。待 R17）
- **Priority**: low

## Issue R16-F1: 过期租约旧执行者翻转终态
- **Status**: `completed`（withLocks 每次生成唯一 owner，回调 assertCurrent 校验全部锁；Inbox/Outbox 在提交前复核，已补 Inbox 双锁与 Outbox 过期反例。仅进程内租约归属，非 PG fencing。待 R17）
- **Priority**: high

## Issue R16-F2: 等锁后穿透 nextRetryAt
- **Status**: `completed`（锁内复核 deferred/pending 到期时间，未到期直接返回且不增加 attempts；Inbox 调度使用捕获 attempt。待 R17）
- **Priority**: medium

## Issue R16-F3: 处理/补偿/调度错误证据丢失
- **Status**: `completed`（defer 原因进入补偿失败聚合；重试调度失败拼接原处理原因和队列错误。已补真实 Processor defer+compensation 与 processing+compensation+retry 用例。待 R17）
- **Priority**: medium

## Issue R16-F4: 审查与交接文档滞后
- **Status**: `completed`（review.md 已追加 R14/R15/R16 原始 FAIL 与修复证据；PROGRESS 同步最新计数，后续每轮继续追加）
- **Priority**: low

## Issue R17-F1: 过期支付锁导致重复退款与旧响应覆盖
- **Status**: `completed`（退款全链路传入 assertCurrent；账本同键在途合并、record attempt/status 提交守卫；支付入口/库存/快照/锁返回前复核。已补三锁过期反例，待 R18）
- **Priority**: high

## Issue R17-F2: enqueue 返回后旧调度污染新状态
- **Status**: `completed`（Inbox/Outbox 发布前后及 catch 后复核；ensureScheduled 加记录锁并复核失败标记；首次发布不得清理后续 worker 状态。已补两类旧发布反例，待 R18）
- **Priority**: medium

## Issue R17-F3: 自定义两方法 LockBackend 不兼容
- **Status**: `completed`（isOwner 改回可选，旧后端使用管理器本地 TTL 到期检查；已补运行时回归。该兜底不是后端所有权查询或跨实例 fencing）
- **Priority**: medium

## Issue R18-F1: 共享退款结果覆盖外部人工审核
- **Status**: `completed`（退款提交重新检查 externalRefundObserved/conflict/blockingReasons；只有当前仍允许自动退款才写 auto_refunded。已补外部退款在共享在途期间登记的回归，待 R19）
- **Priority**: medium

## Issue R18-F2: 库存等待期间公开冻结未阻止成单
- **Status**: `completed`（freeze 同步 hold 已有订单；库存后、快照前复核 frozenCarts/外部退款/未决关系并返回人工审核。已补 inventory gate 时序，待 R19）
- **Priority**: medium

## Issue R18-F3: 重复事件等待首次发布失败后未补偿
- **Status**: `completed`（等待者捕获 pendingPublish 失败并继续 ensureScheduled；首个调用保留原错误。已补确定性回归，待 R19）
- **Priority**: low

## Issue R18-F4: void 不能撤销在途发送的提交
- **Status**: `completed`（发送成功/失败提交前读取当前消息状态，voided 优先；不撤回已发生的外部发送。已补回归，待 R19）
- **Priority**: low

## Issue R18-H1: restock 已通知条目首次发布失败后滞留
- **Status**: `completed`（后续扫描对 notified 条目复用原 dedupe Outbox 并 ensureScheduled，不重复创建。已补首次失败+两次扫描回归，待 R19）
- **Priority**: medium

## Issue R19-F1: 首次库存等待期间可变购物车被替换
- **Status**: `completed`（进入流程时结构化克隆并固化 hash，首次库存 await 后比较调用方原对象；覆盖 cartId/email/customer/locale/currency/totals/items 交易与可售字段/地址，不含 availableInventory。变化写异常并 409、不写快照；已补回归，待 R20）
- **Priority**: medium

## Issue R19-F2: auto_refunded 提前返回吞掉后续退款目标
- **Status**: `completed`（移除自动退款提前绕过；按 provider+canonical group 记录 refund target、外部观察和阻断原因，新信号/新目标转人工，已有订单 manual_hold；已补 core 与真实 Processor/Inbox 重放，待 R20。尚无退款单级自我回环/第二笔归因）
- **Priority**: medium

## Issue R19-F3: 在途 P-06 退款提交绕过冻结
- **Status**: `completed`（退款结果提交前检查 frozenCarts，冻结/外部退款/冲突均禁止 auto_refunded；成功渠道结果落人工审核并保留原因。已补真实 Inbox deferred 回归，待 R20）
- **Priority**: low

## Issue R20-F1: 购物车变更 409 未阻断同支付组换车/恢复重试
- **Status**: `completed`（新增 provider+canonical group 库存对账阻断；任意 cart 重试在库存/快照前 409，已有订单 manual_hold，alias 迁移合并；无自动清除接口。R21 独立确认原反例关闭，待 R22 总体验证）
- **Priority**: high

## Issue R20-F2: cartless 第二笔退款在登记前提前返回
- **Status**: `completed`（全局 target 先登记；已有 canonical disposition 可无 cart 更新，后续 cart 合并继承 PROVIDER_REFUND_RECEIVED，自动退款快速返回/执行前阻断均考虑全局信号。R21 独立确认原反例关闭，待 R22 总体验证）
- **Priority**: medium

## Issue R20-low: alias 迁移不合并 reviewed/observed refund targets
- **Status**: `completed`（canonical 提交点重键合并 reviewedRefundTargets，并合并 disposition observedRefundTargets；R21 独立确认关闭，待 R22 总体验证）
- **Priority**: low

## Issue R21-F1: alias 合并库存阻断后未 hold canonical 已有订单
- **Status**: `completed`（订单登记、历史恢复及 alias 迁移后统一检查 canonical 阻断并 manual_hold、写异常；已补“先成单→ch_late 冲突→绑定→真实 Inbox”及反向订单迁移回归，待 R22）
- **Priority**: medium

## Issue Follow-Up If Needed
- **R22 最终结论：PASS，T-301 已结项。** R22 无新 critical/high/medium/low finding，AC-1～AC-8 为 5/4/4/4/4/5/4/4；R21-new-1、R20-F1/F2/low、R19-F3 均独立确认 CLOSED，多步/反向 alias、恢复即 hold、预检失败、并发绑定、支付组隔离及正常重试抽查通过。R22 独立运行支付 107/107、命名回归 51、前端及演示七文件 54/54、默认 266/6 和根 build；主会话同一最终代码的真实 PostgreSQL 为 271/271。T-301 已在 PROGRESS 标 `[x]`，README 完成数 8→9，总里程碑 9/24；T-203/T-205 仍为 `[~]`。`restoreCompletedOrder`/`restoreRecord` 仅是显式内存恢复入口，真实 PG 历史行加载/跨实例安全仍未完成；库存操作、支付组对账阻断、进程内锁归属检查、refund target 集合和 Outbox publish-failure 标记不是 PG 唯一约束、条件版本更新、持久事务、跨实例 fencing 或真实 Medusa 库存幂等。真实浏览器视觉/跨浏览器 E2E、真实渠道沙箱与退款单级归因仍未验收；本 PASS 不覆盖这些后续任务边界。
