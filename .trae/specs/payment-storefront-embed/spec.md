# T-203 / T-205 Phase A / T-301 - 需求与验收规范

## Overview
- **Summary**: 建立支付 Webhook 与事务邮件的可测试本地闭环，交付基于官方 Next.js Starter 视觉与页面基础改造的双市场演示站，并提供非 React 宿主可用的 `storefront-kit/embed` 预构建挂载包。
- **Purpose**: 让支付/邮件适配器具备可替换实现与真实验签契约，让演示站和跨栈挂件能够通过同源 `/api/commerce/*` 展示完整核心购物路径，同时不虚构沙箱支付、退款或 Medusa 原生能力。
- **Target Users**: 后续支付/物流任务开发者、接入独立站的客户 AI 与工程师、需要演示和验收的项目负责人。

## Goals
- T-203：Stripe/PayPal 验签、事件归一化、Webhook 收件、去重/乱序处理、支付结果到成单协调的最小生产契约；Resend/SendGrid 邮件适配与多语言模板；Outbox 异步投递可运行在现有接口上。
- T-205 Phase A：创建 `apps/demo-storefront`，基于 MIT 官方 `medusajs/nextjs-starter-medusa` 的页面/视觉基础进行裁剪，所有交易请求走同源 BFF；提供 3 套实时主题、美国 USD 与欧盟 EUR 购物/结账路径、订单确认与查单入口。
- T-301：通过 Vite Library Mode 输出独立 embed 脚本，支持 `data-es-product`、`data-es-cart-toggle` 与 `ExportShop.mount(selector, options)`，可选 Shadow DOM，保持宿主零全局污染。

## Non-Goals
- 不声称已完成 Stripe/PayPal 真实沙箱或生产验证；本轮没有渠道凭据，不保存或要求真实密钥。
- 不实现真实支付 Element、银行/PayPal 跳转的完整生产前端，也不把本地模拟支付引用当成真实扣款。
- 不提前实现 T-403 的退货审核与原路退款；T-205 原始“退款全闭环 E2E”保留为未满足验收，不得勾选完整 T-205。
- 不替换内存请求幂等、业务仓储、Webhook Inbox、Outbox、锁或外部账本；不声称已接入真实 PostgreSQL 仓储或真实 pg-boss worker。
- 不实现 T-302 的 AI 手册/Skill、T-303 的自动融合验收脚本，也不实现完整跨市场税务/退款后台。
- 不把官方 Starter 的 Medusa JS SDK、Publishable Key 或服务端 Medusa 直连带入浏览器交易路径；不改变既有公共 DTO 的必填语义。

## Background & Context
- 当前提交 `fe2f39d` 已完成 Phase 1 及 T-201/T-202/T-204，R3 通过；全量真实 PostgreSQL 测试 129/129。
- `WebhookInboxService` 已有验签入口、`(provider,eventId)` 去重、资源锁、退避与死信接口；`OutboxService` 已有主题去重、重试与投递接口；`CartCompletionOrchestrator.completeCartOnce` 已是三路共用成单入口，但都仍是内存参考实现。
- `DemoAtelierUpstreamEngine` 支持演示购物车、地址、配送、支付会话与成单；真实 `MedusaHttpUpstreamEngine` 的支付、订单完成/查询、账号等能力仍显式 503。
- `storefront-kit` 已有 React Provider/Hooks/核心组件、12 个 `--es-*` 变量和 `@layer exportshop` 防护；尚无 embed 构建。
- 官方 `medusajs/nextjs-starter-medusa` 当前 main 使用 Next 15.3.9、React 19.0.5，MIT License；可以移植必要页面和样式，但必须保留许可证并移除直连 Medusa 的交易数据访问。
- 用户已明确：本轮无真实支付凭据，接受契约与本地闭环；T-205 退款分阶段，不伪造。

## Functional Requirements

### T-203
- **FR-1**: 提供支付 Provider 适配器边界与 Stripe/PayPal 验签实现：原始请求体参与验签，时间戳/重放窗口按各渠道规则校验；无效签名返回 401 且不入库，缺少必要配置时失败关闭。
- **FR-2**: 将渠道事件归一化为 `provider/eventId/eventType/resourceRef/paymentRef/amount/currency/status`，已处理或重复事件安全确认；乱序、缺单与非目标事件按现有 deferred/ignored 语义处理。
- **FR-3**: 提供平台 Webhook HTTP 入口（可挂载于 Medusa 扩展或独立 Web Standard 路由），复用 `WebhookInboxService`，不要求浏览器 `Idempotency-Key`，但必须验签、限制请求体大小并防止重放；重复事件不重复执行成单或邮件副作用。
- **FR-4**: 支付成功处理必须通过既有 `completeCartOnce`/等价单一协调入口和内部派生操作键；金额、币种、商户/租户或 cart 校验失败不得自动成单。P-06 的自动退款或人工处理必须沿用既有显式策略和内部退款键，不得绕过账本或对对账差异自动改账。
- **FR-5**: 提供邮件渲染与 Provider 适配：至少覆盖 `order_placed`、`email_otp`、`refund_notification` 三类主题及 en/zh 文案；Refund 主题可以先接收已有退款事件，不代表本轮实现退款。Resend/SendGrid 通过 HTTP 接口发送，密钥仅在服务端读取，支持无网络的 mock 测试。
- **FR-6**: 提供可运行的本地 worker/dispatch 组合或明确的处理函数，将 Inbox/Outbox 队列任务交给现有服务；记录“内存队列调度不等于真实 pg-boss worker”的边界。

### T-205 Phase A
- **FR-7**: 在 `apps/demo-storefront` 创建可构建、可启动的 Next.js App Router 应用，固定与 React 19 兼容的 Next 版本；保留官方 Starter 的 MIT LICENSE/NOTICE 和来源说明。
- **FR-8**: 挂载 `/api/commerce/[...path]` 到现有 SDK，浏览器只请求同源路径；服务端环境变量保存 `COMMERCE_COOKIE_SECRET` 与可选 Medusa 配置，不把 Medusa 密钥暴露给客户端。
- **FR-9**: 至少实现首页/商品列表、商品详情、购物袋、分步结账、订单确认、订单查询/游客 OTP 入口的可用页面；交易控件使用 `storefront-kit` 或其同源 Client/Hooks，不保留官方 Starter 的直连购买逻辑。
- **FR-10**: 提供极简画廊白、暗黑先锋科技、暖调衬线杂志三套实时主题；切换只改变宿主与 12 个 `--es-*` 变量，不重挂载购物状态，刷新后保留选择；不得产生全局 reset 泄漏到交易组件之外。
- **FR-11**: 支持美国 USD 价外税示例与欧盟 EUR 含税示例的市场/币种切换，明确当前市场、税费和配送金额；演示模式不得把模拟支付显示为真实渠道扣款。
- **FR-12**: 提供可重复的本地 E2E 或路由/组件集成测试，覆盖美/欧两条“浏览→加购→地址→配送→本地确认→查单”路径；支付回调部分使用明确标记的本地签名测试事件，退款步骤标记 blocked/skipped 并关联 T-403。

### T-301
- **FR-13**: 新增 Vite Library Mode 的 embed 入口、独立 JS/CSS 产物及 package exports；宿主无需 React 构建配置，脚本可通过 `<script>` 或模块导入使用。
- **FR-14**: 自动扫描 `[data-es-product]`、`[data-es-cart-toggle]`，并提供 `ExportShop.mount(selector, options)`/`unmount`；支持商品 handle、初始 variant、市场、语言、主题、同源 basePath 和购物袋入口配置。
- **FR-15**: 多个挂载点共享一个 Commerce Client/购物袋状态；重复 scan/mount 不重复创建 React root 或重复请求，`unmount` 清理监听与 root；参数变化有明确更新/重建语义。
- **FR-16**: `shadowDom: true` 时将样式和事件约束在对应 Shadow Root；关闭时仍只使用 `.es-*` 与 `@layer exportshop`。弹层不得因 Shadow DOM 或 `document.body` 传送而丢失样式。
- **FR-17**: 对缺少目标、无效配置、网络/API 错误提供可见错误态或回调，不静默伪造商品、订单或支付成功；类型声明与 README 给出 Vue/Astro/静态 HTML 示例。

## Non-Functional Requirements
- **NFR-1**: TypeScript strict、`noUncheckedIndexedAccess`、ESM、相对导入 `.js`；公共 DTO/导出只做向后兼容扩展。
- **NFR-2**: 根 `pnpm run build`、`pnpm test` 通过；新增测试默认无需真实渠道凭据或网络，真实 PostgreSQL 测试仍由 `TEST_DATABASE_URL` 显式启用。
- **NFR-3**: 所有服务端密钥仅从环境变量读取；日志不得输出完整签名、OTP、密钥、支付 secret 或敏感地址。
- **NFR-4**: `storefront-kit` 不依赖 `commerce-core`、`@medusajs/*` 或 Node 内置模块；embed 产物不得把服务端包或 Medusa 包带入浏览器。
- **NFR-5**: 无全局 CSS Reset、裸标签/`*`/`html`/`body` 选择器；12 个核心变量和默认字体 inherit 约束不回归。演示站自身样式可以作用于宿主页面，但不能借演示站名义放宽 kit 守卫。
- **NFR-6**: 官方 Starter 代码仅保留本任务所需部分，许可证与修改说明完整；不整目录复制 `node_modules`、`.next`、图片大资源或锁定文件。
- **NFR-7**: 文档必须区分：自动化 mock/本地 HTTP、真实浏览器/E2E、真实渠道沙箱、真实退款；未执行项不得写成已通过。

## Constraints
- **Technical**: 遵循 R-01～R-11。T-203 主要修改 `packages/commerce-core`、新增 `packages/adapters/notification-*` 与支付适配目录；T-205 主要修改 `apps/demo-storefront`；T-301 主要修改 `packages/storefront-kit`。跨包公共接口变更需向后兼容并补测试。
- **Business**: 未验证邮箱不得认领订单；资金差异只告警/待处理，不自动改账；重复/超额/金额不符支付不得重复发货或自动退款，除非复用既有且经测试的 `completeCartOnce` 策略。
- **Dependencies**: T-203/T-205/T-301 的前置 WBS 已满足；T-205 可消费 T-203 的本地支付状态，但不得等待真实沙箱；T-301 不依赖 T-205。
- **Scope Control**: 不新增顶层业务架构或推翻 D-01～D-11。若必须引入新的支付/退款决策、真实数据库仓储或完整 Admin，应暂停询问负责人。
- **Git**: 当前本地提交为 `fe2f39d`；用户选择暂不推送，因为没有配置 remote。本轮不擅自添加 remote 或 push，不创建未经请求的 commit（完成后由用户决定）。

## Assumptions
- 可通过 npm/pnpm 获取 Next.js、Vite、支付签名所需的轻量库或使用 Node/Web Crypto 自行实现；不依赖真实支付 SDK 也能验证签名向量。
- 本地演示默认继续使用 `DemoAtelierUpstreamEngine`，这样美/欧购物和查单可在无 Medusa/支付凭据时重复执行；连接真实 Medusa 时未支持能力仍显示明确 503。
- 官方 Starter 用作页面与视觉参考，不要求保留其全部账户、搜索、评论、多语言和支付功能。
- 真实 PostgreSQL/Redis 容器可按需重新创建并在验证后清理；不得删除其他项目容器。
- 本轮可以将 WBS 中 T-205 标为 `[~]` 并记录 Phase A 完成、退款子项阻塞/待 T-403，而不是标为 `[x]`。

## Acceptance Criteria

### AC-1: 支付验签、去重和异步处理契约
- **Type**: `rule`
- **Given**: Stripe/PayPal 的模拟签名事件、无效签名、重复事件和乱序事件
- **When**: 调用 provider verifier、Webhook 入口和处理器
- **Then**: 无效签名/过期时间戳被拒绝且不入库；有效事件按 provider/eventId 去重；重复事件不重复成单；缺失 cart/订单可 deferred，非目标事件 ignored
- **Pass Condition**: 本地自动化测试覆盖上述分支并通过，原始 body 验签与密钥失败关闭有证据
- **Evidence**: 测试文件、HTTP 状态与 Inbox/调用次数断言、实现路径

### AC-2: 支付成单与内部幂等边界
- **Type**: `rule`
- **Given**: 已归一化的支付成功事件和演示 cart/订单协调器
- **When**: 同一事件重复处理、金额/币种不符、支付结果乱序或处理抛错
- **Then**: 成单只执行一次；异常金额不自动确认；处理器按现有语义 deferred/失败；外部操作键来自内部稳定引用而非客户端 key
- **Pass Condition**: 自动化测试验证调用次数、金额门禁和键派生；未把内存协调器宣称为跨实例持久化
- **Evidence**: 测试、操作记录/键断言和限制说明

### AC-3: 邮件模板、Provider 与 Outbox 投递
- **Type**: `rule`
- **Given**: order_placed、email_otp、refund_notification 的 en/zh payload 及 mock Resend/SendGrid
- **When**: 渲染并经 Outbox 投递，重复同一 dedupeKey 或 Provider 返回失败后重试
- **Then**: 主题/正文/语言正确且无密钥泄露；同一消息不重复发送；失败进入重试，成功标记 sent；退款模板存在不等于退款流程已实现
- **Pass Condition**: 渲染和 HTTP mock 测试通过，Outbox 去重/重试至少各一项；真实邮件未发送需明确记录
- **Evidence**: 测试输出、模板/适配器路径、README 环境变量说明

### AC-4: 演示站同源交易与双市场路径
- **Type**: `rule`
- **Given**: 构建后的 demo-storefront 与本地 Demo BFF
- **When**: 分别选择 US/USD 和 EU/EUR，浏览商品、加购、填写地址、选择配送并执行本地确认、读取订单
- **Then**: 浏览器请求均为同源 `/api/commerce/*`，无直连 Medusa；US 价外税与 EU 含税展示正确；订单确认/查单可用；未支持能力不伪造成功
- **Pass Condition**: Next build 通过；至少两条市场集成/E2E 路径通过；若未运行真实浏览器，明确标为路由/DOM 集成而非浏览器 E2E
- **Evidence**: 构建日志、测试报告、页面/路由清单和实际运行记录

### AC-5: 三套实时主题与官方来源合规
- **Type**: `rule`
- **Given**: 演示站任一商品/购物页面和主题切换器
- **When**: 连续切换三套主题并刷新
- **Then**: 极简白/暗黑/暖调杂志视觉变量明显变化，购物状态不丢失，选择持久化；官方 MIT LICENSE 与来源保留；kit CSS 守卫仍通过
- **Pass Condition**: 主题配置/持久化测试与构建通过，许可证文件存在；最好有浏览器截图，没有则如实标注未做视觉人工验收
- **Evidence**: 主题测试、截图（若实际执行）、LICENSE/NOTICE、CSS 测试

### AC-6: 原始 T-205 退款验收的未完成状态透明
- **Type**: `rule`
- **Given**: WBS T-205 的“下单→回调→查单→退款全闭环 E2E”原文和当前能力
- **When**: 更新 PROGRESS/tasks/review
- **Then**: 退款 E2E 明确未执行并关联 T-403/真实支付沙箱；T-205 保持进行中或部分完成，不得标 `[x]`；Phase A 可独立验收
- **Pass Condition**: 看板、规格和交接记录一致，无“退款已完成/真实支付已验证”表述
- **Evidence**: 文档状态与 Review 结论

### AC-7: embed 零构建挂载与生命周期
- **Type**: `rule`
- **Given**: 不含 React 构建配置的静态 HTML/Vue/Astro 示例或 DOM 测试宿主
- **When**: 通过 data 属性和 `ExportShop.mount` 挂载商品与购物袋，重复扫描、更新参数、卸载并启用 shadowDom
- **Then**: 正确渲染并复用同源 Client；重复扫描不产生重复 root；unmount 清理；shadow 内外样式和交互正常；错误可见且不伪造成功
- **Pass Condition**: Vite 产物存在，包 exports 可解析；DOM 测试覆盖 data/API、重复挂载、卸载、shadow 和错误态
- **Evidence**: 构建产物、测试、静态示例或测试 HTML、README 示例

### AC-8: 宿主集成与交接质量
- **Type**: `rubric`
- **Dimension**: 后续 AI/工程师可接续性、示例完整性与验证真实性
- **Scale**: 1-5
- **Anchors**: 1 = 无法运行或文档虚报；3 = 主路径可运行但配置/边界/示例明显不全；5 = 安装、环境、启动、嵌入、主题、测试和未完成边界均可直接照做
- **Pass Threshold**: >= 4
- **Evidence**: README/示例、PROGRESS 交接、独立 Review 评分

## Open Questions
- 无阻塞实现的产品决策。真实渠道沙箱、公网 Webhook 与真实退款 E2E 的验收证据留待凭据和 T-403；不通过模拟测试替代。
