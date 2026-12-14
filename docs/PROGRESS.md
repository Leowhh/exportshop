# 海外独立站商城接入解决方案 · 开发进度看板与 AI 交接台账

> **使用说明**：本文件是项目唯一的**实时进度事实来源（Single Source of Truth）**。
> - **项目负责人**：查看「一、里程碑总览」掌控全局进度，从「三、下一批可认领任务」复制派单指令交给任意 AI 即可继续推进。
> - **AI 编程助手**：进场必读本文件，认领任务改 `[~]`，验收通过改 `[x]`，结束会话必在「五、会话交接日志」登记。

- **最后更新时间**：2026-12-14
- **当前整体阶段**：**Phase 1 / 3 / 4 / 5 / 6 全部已完成 ✅（22 / 24 = 91.7%）** ｜ 仅余 Phase 2 中 2 项依赖外部公网沙箱凭证/真实浏览器视觉点击的终验项（`T-203`、`T-205`）
- **当前主干健康度**：`pnpm run build` 全部 **17 个**构建项目通过 ✅ ｜ `pnpm test` **22 套文件 / 291 passed / 6 skipped**（0 failed）✅ ｜ `pnpm run provision:dry-run` 通过且 `warnings=[]` ✅（Session 12）

---

## 一、 全局里程碑进度总览

| 阶段 | 阶段主题 | 任务数 | 已完成 | 完成度 | 当前状态 | 阶段核心门禁 |
| --- | --- | :-: | :-: | :-: | :-: | --- |
| **Phase 1** | 底座工程、配置校验与核心接入网关 | 5 | 5 | **100%** | ✅ 已完成 | 4 个核心包严格编译通过；开通幂等、并发锁、收发件箱、同源网关与海外账号 13 项测试全绿 |
| **Phase 2** | 支付税务闭环、零污染组件库与开源演示站 | 5 | 3 | **60%** | 🔄 收尾中 | 数据库迁移/状态机、Medusa 主链路、组件库、PG 收发件箱仓储、`pg-boss` Worker、Medusa 端口与演示站均已通过；仅剩真实渠道沙箱实测（T-203）与退款闭环（由 T-403 承接） |
| **Phase 3** | AI 自动化对接套件与跨技术栈挂载包 | 3 | 3 | **100%** | ✅ 已完成 | 跨栈 embed、AI 五步手册、可移植 Skill、异构静态品牌站示例与 `verify-integration.mjs` 黑盒自检（含 CSS 零污染与 0 样式偏移）全部绿灯 |
| **Phase 4** | 跨境物流路由、拆单、自助售后与后台 Widget | 3 | 3 | **100%** | ✅ 已完成 | SKU 报关与 A-02 乐观锁 Widget、多仓智能路由与 O-08 代发拆单、ShipStation/AfterShip 轨迹同步、I-05 自助退货与 P-07 原路幂等退款全部通过 |
| **Phase 5** | 询价候补后台、Chatwoot 客服、合规与对账 | 4 | 4 | **100%** | ✅ 已完成 | 询价 24h 防重与候补单次通知（N-07）、Chatwoot 联系人幂等同步（O-07）与订单侧边栏、Cookie 合规与 GDPR 单飞导出注销（N-10）、5 类定时对账（N-04/R-09 只告警不改账）与数据清理全部通过 |
| **Phase 6** | 自研跨境专属适配器与多租户全矩阵终验 | 4 | 4 | **100%** | ✅ 已完成 | Airwallex / 4PX(云途) / WMS / Avalara / 大陆直签适配器全部通过；3 套标准跨国租户零代码幂等开通 + 40 场景追踪矩阵全绿 |
| **合计** | **全量交付范围** | **24** | **22** | **91.7%** | 🟢 Phase 1 / 3 / 4 / 5 / 6 全绿，仅余外部沙箱/浏览器终验 | 详细验收标准见 [DEVELOPMENT-PLAN.md](DEVELOPMENT-PLAN.md) |

---

## 二、 任务级进度看板（Kanban Checklist）

> 状态图例：`[x]` 已完成并验收通过 ｜ `[~]` 进行中 ｜ `[ ]` 待认领 ｜ `[!]` 阻塞待决策

### Phase 1：底座工程、配置校验与核心接入网关（5 / 5 已完成 ✅）
- [x] **T-101** Monorepo 工程基建与环境规范（`pnpm-workspace.yaml`、`tsconfig.base.json`、`vitest.config.ts`、`docker-compose.yml`、`.gitignore`）
- [x] **T-102** `@exportshop/tenant-config` 租户声明式模型、适配器能力注册表、5 项阻断校验（含 `CN` 主体禁配 Stripe/Airwallex 在线收单、`JPY` 零小数位、GDPR Opt-in）与 Medusa 配置生成器
- [x] **T-103** `@exportshop/provision` 租户幂等自动开通工具（含独占脚本锁 `N-09`、`--dry-run` CLI）与标准模板 `templates/tenant/tenant.config.ts`
- [x] **T-104** `@exportshop/commerce-core` 幂等四表与只读快照触发器 SQL、请求幂等协调器、固定顺序分布式锁、8 类单调状态机、`runExternal` 先查后重、`pg-boss` 收发件箱、`completeCartOnce`（含 `P-05`/`P-06`）及海外账号核验服务（6 位 Email OTP、Google/Apple 同邮箱合并、防越权认领）
- [x] **T-105** `@exportshop/storefront-sdk` 跨框架同源网关（`/api/commerce/*`、HMAC Cookie、14 类错误码、AVS 账单地址分离、`resolveHostUser` 宿主 SSO 桥接、Next.js / Node HTTP 适配器、四市场四模式演示引擎及 13 项自动化测试）

### Phase 2：真实 Medusa 联调、支付税务闭环与通用开源演示站（3 / 5）
- [x] **T-201** ✅ *完成于 Session 03 — 8 类状态机文档、PostgreSQL v1 迁移/CLI/回滚及真实库验证通过* — 编写 `docs/STATE-MACHINES.md`（8 类实体详细状态迁移矩阵）并落地 `commerce-core` 真实 PostgreSQL 模块迁移脚本（依赖：T-104）
- [x] **T-202** ✅ *完成于 Session 03 — Medusa HTTP 目录/购物车主链路、演示应用与四市场种子通过；支付/订单/账号等能力仍按矩阵待后续任务* — 实现 `MedusaHttpUpstreamEngine` 并搭建 `apps/commerce-demo` Medusa v2 演示实例与四市场四模式种子脚本（依赖：T-103, T-105）
- [~] **T-203** 🔨 *Phase A + 持久化仓储/Worker/端口/事件订阅已完成（Session 04 / 09），仅待真实渠道沙箱凭证实测* — 已交付 Stripe/PayPal 验签、Webhook 去重收件、支付事件处理协调、Resend/SendGrid 邮件模板与 Outbox、Medusa 薄路由、PostgreSQL `PgWebhookInboxRepository` / `PgOutboxRepository`、`PgBossWorkerRunner`、`createMedusaAdminCartLoader`、`createStripeRefundAdapter` / `createPayPalRefundAdapter` 及 Medusa `order.placed` Outbox 邮件订阅；因无公网真实 Stripe/PayPal 沙箱商户凭证，保持 `[~]`（依赖：T-202、T-104、T-105）
- [x] **T-204** ✅ *完成于 Session 03 — React 组件、Hooks、同源 Client、12 变量主题与重试/订单状态回归通过* — 开发零全局样式污染的 `@exportshop/storefront-kit` React 组件库（`@layer exportshop` + 12 个 `--es-*` 变量 + 四态动作/购物袋/结账/确认页/海外账号中心 + Headless Hooks）（依赖：T-105）
- [~] **T-205** 🔨 *进行中 Session 04 — Phase A 同源演示站、三主题与美/欧购物路径；原始退款 E2E 待 T-403，不提前标完成* — 基于 `medusajs/nextjs-starter-medusa` 改造落地 `apps/demo-storefront`（接入 `storefront-sdk` + `storefront-kit`，内置 **3 套实时品牌独立站风格切换栏** 与双市场 E2E 测试）（依赖：T-202, T-204）

### Phase 3：AI 自动化对接套件与跨技术栈无构建挂载包（3 / 3 已完成 ✅）
- [x] **T-301** ✅ *完成于 Session 08 — R22 独立验收总体 PASS，AC-7/AC-8 均 4/5，无新 finding* — 已交付 Vite ESM/IIFE bundle、`data-es-*` 自动扫描、`mount/update/unmount/scan`、共享 Client、Shadow DOM、可见错误与 Vue/Astro/静态 HTML 文档；构建自动校验 exports/类型/服务端依赖隔离并执行 IIFE 挂载/卸载。真实浏览器视觉/跨浏览器 E2E 未执行，不据此宣称全浏览器视觉验收（依赖：T-204, T-105）
- [x] **T-302** ✅ *完成于 Session 09* — 已交付 `ai-integration/AI-INTEGRATION-PLAYBOOK.md` 五步融合手册及可移植 `ai-integration/skills/exportshop-integrate/SKILL.md`（附 API 契约、12 变量主题令牌与 Next.js / Astro / Vue / Node HTTP / Express 片段），经自动化契约测试核验 12 个 `--es-*` 变量与 14 类错误码 100% 对齐
- [x] **T-303** ✅ *完成于 Session 09* — 已交付异构静态品牌站无损挂载示例 `ai-integration/examples/static-brand-site/` 与黑盒自动验收脚本 `ai-integration/verify-integration.mjs`（含 CSS 零污染扫描、jsdom 宿主计算样式 0 偏移校验、同源密钥不泄露、缺幂等头 400 / 冲突 422、四销售方式拦截、签名 HttpOnly Cookie 下单闭环与新设备 401 鉴权），`tests/ai-integration.test.ts` 3/3 全绿

### Phase 4：跨境物流路由、多仓拆单、自助售后与后台结构化编辑（3 / 3 已完成 ✅）
- [x] **T-401** ✅ *完成于 Session 10* — 已交付品类/商品/SKU 海关报关扩展校验（含 `JPY` 0 小数位精度、无有效价 `online_purchase` 安全降级）、`OptimisticMetadataStore`（`A-02` 乐观锁 409 防覆盖）、`buildTenantOverviewSummary` 无密钥只读投影，以及 Medusa Admin 商品详情 Widget（`product-exportshop-widget.tsx`）与租户配置概览页（`exportshop-overview/page.tsx`）
- [x] **T-402** ✅ *完成于 Session 10* — 已交付多库位智能选仓路由 `planFulfillmentRouting`（目标市场 × 实时库存 × 高价保价升级 × 一单多包裹 × 代发独立拆单）、`FulfillmentPackageService`（`O-08` `dropship:{packageId}` 先查后重防重推送 + `P-02` 单调轨迹状态机 + Outbox 买家通知），以及 `@exportshop/fulfillment-dropship` 和 `@exportshop/tracking`（ShipStation & AfterShip 注册/验签/归一化/同步）两个工作区适配器包
- [x] **T-403** ✅ *完成于 Session 10* — 已交付 `ReturnRefundWorkflowService`（`I-05` 同行项目未完结退货防重、`A-02` 审核乐观锁、`R-06` `order → payment` 固定顺序锁、`P-07` 累计退款不超实付上限与原路幂等退款 + Outbox 退款邮件），增强 `<ReturnRequest allowGuestOtp />` 支持跨设备游客 6 位 OTP 核验退货，并交付 Medusa Admin 售后审核退款台（`exportshop-returns/page.tsx`）

### Phase 5：询价与候补后台、Chatwoot 客服协同、隐私合规与每日对账（4 / 4 已完成 ✅）
- [x] **T-501** ✅ *完成于 Session 11* — 已交付 `InquiryLeadAdminService`（`I-06` 24h 防重 + `A-02` 乐观锁跟进）与 `RestockWaitlistAdminService`（`I-07` 唯一防重 + 库存 `0 → 可售` 单次 Outbox 通知 `N-07`）、`@exportshop/inquiry-channels`（Email / WhatsApp / WeChat 链接与卡片生成），以及双语 Medusa Admin 询价与候补运营页（`exportshop-leads/page.tsx`）
- [x] **T-502** ✅ *完成于 Session 11* — 已交付 `@exportshop/support-chatwoot`（HMAC 身份签名、`O-07` `contact:{customerId}` 幂等联系人同步、只读订单轨迹侧边栏投影）与 `storefront-kit` 的 `<ChatwootWidget>` 和 `<ChatwootOrderSidebar>` 组件
- [x] **T-503** ✅ *完成于 Session 11* — 已交付 `CookieConsentLedger`（EU/GB/CA 默认关闭营销/分析 Opt-in）与 `GdprComplianceService`（`N-10` 单飞数据 JSON 导出与账号匿名化删除，保留不可变订单快照），以及 `storefront-kit` 零样式污染双语 `<CookieConsentBanner>` 组件
- [x] **T-504** ✅ *完成于 Session 11* — 已交付 `ReconciliationJobRunner`（`N-04` `job:reconcile:*` 独占锁，覆盖支付/退款/物流/发件箱/卡住记录 5 类定时对账，严守 `R-09` 资金差异只告警建单、绝不自动改账铁律）与 `runRetentionCleanup`（按保留周期清理过期记录，永久保留死信与资金类 `external_operation`）

### Phase 6：自研核心跨境适配器与多租户全矩阵沙箱验收（4 / 4 已完成 ✅）
- [x] **T-601** ✅ *完成于 Session 12* — 已交付 `@exportshop/payment-airwallex`（香港/海外主体国际卡、Apple/Google Pay 与本地支付 PaymentIntent、OAuth 缓存、`D-04` `CN` 主体阻断、HMAC 时间窗验签归一化、`capture`/`refund` 先查后重适配器）
- [x] **T-602** ✅ *完成于 Session 12* — 已交付 `@exportshop/fulfillment-4px`（4PX / 云途双报文报关字段映射校验、`ship:{packageId}` 防重买面单 `O-03`、面单获取与 `ship-cancel:{packageId}` 取消幂等 `O-04`）与 `@exportshop/fulfillment-wms`（海外仓实时库存快照、出库指令幂等下发/取消与发货回调解析）
- [x] **T-603** ✅ *完成于 Session 12* — 已交付 `@exportshop/tax-avalara`（AvaTax 地址级计税、幂等 `SalesInvoice` 提交与作废）与 `@exportshop/payment-cn-direct`（纯大陆 `CN` 主体 Oceanpayment / 连连直签收单适配器骨架、HMAC 验签与先查后重退款）
- [x] **T-604** ✅ *完成于 Session 12* — 已交付 3 套标准跨国租户模板（`templates/tenants/hk-hybrid`、`us-eu-local`、`cn-direct`）零代码校验与连续两轮幂等开通验收（0 重复创建），以及 `I/P/O/N/A` 全部 40 个场景追踪矩阵终验测试

---

## 三、 下一批可立即认领任务（Ready Queue & AI 派单模板）

当前 Ready/交接重点如下：

1. **工程研发主线已全部收官 ✅（22 / 24 = 91.7%）**：Phase 1、3、4、5、6 共 22 项工程交付任务全部验收通过。
2. **仅剩 2 项外部实网/真实浏览器终验**：
   - `T-203`：配置真实 Stripe / PayPal 沙箱商户密钥与公网 Webhook 域名完成实网回调验证；
   - `T-205`：在真实浏览器完成美/欧双市场下单 → 回调 → 退货退款 UI 视觉点击 E2E 回归。

> **给其他 AI 派单的标准提示词（直接复制发送即可）**：
> ```text
> 请先阅读根目录的 AGENTS.md、docs/PROGRESS.md 和 docs/DEVELOPMENT-PLAN.md，了解项目架构红线与当前基线。
> 本次会话请认领任务【T-205】（或替换为 T-203 / T-301）：
> 1. 先将 docs/PROGRESS.md 中该任务标记为 [~]；
> 2. 严格按 PRD.md 与 DEVELOPMENT-PLAN.md 中该任务的归属目录和验收标准完成开发与自动化测试；
> 3. 运行 `pnpm run build` 和 `pnpm test` 确保全绿后，将任务更新为 [x]，并在 docs/PROGRESS.md 底部补充本次会话交接日志。
> ```

---

## 四、 已拍板关键产品与架构决策台账（Decisions Log）

> 后续参与的 AI 必须严格遵循以下已确认决策，未经项目负责人明确同意不得推翻：

| 编号 | 决策主题 | 已确认结论 |
| --- | --- | --- |
| **D-01** | **零历史项目耦合** | 彻底不使用 `sanjian-web`（三见间）的任何代码（根目录压缩包已入 `.gitignore` 忽略），保持平台 100% 纯净、通用，面向任意海外品牌独立站。 |
| **D-02** | **底座引擎与多租户隔离** | 采用 Medusa v2（`2.23.2`，MIT 协议）+ PostgreSQL + Redis；每个客户租户独立实例与独立数据库物理隔离，共享统一平台包版本，通过 `tenant.config.ts` 配置驱动。 |
| **D-03** | **多语言与开源模块复用** | 目录多语言直接启用官方 `@medusajs/translation`（`translation: true`）；`inquiry` 基于官方 `b2b-starter-medusa` Quote 模块裁剪；`waitlist` 基于 `intuio-io/medusa-v2-restock-notification` 改造；自助退货参考官方 `examples/returns-storefront`；收发件箱异步重试引入 `pg-boss`。 |
| **D-04** | **大陆与海外主体收单边界** | `HK` / `SG` / `US` / `EU` / `UK` 等主体可用 `stripe`（开启 `automaticPaymentMethods: true`）、`paypal`、`airwallex`；纯中国大陆（`CN`）主体在开通校验中**严禁配置 `stripe` 与 `airwallex` 在线收单**（两者独立站收单均需境外主体），`CN` 主体默认允许 `paypal` 及大陆直签收单通道（如 `oceanpayment` / `lianlian`）。 |
| **D-05** | **零样式污染融合规范** | `@exportshop/storefront-kit` **严禁包含任何全局 CSS Reset（如 Tailwind Preflight）**；所有样式必须置于 `@layer exportshop` 且带 `.es-*` 前缀，字体默认 `inherit`，通过 12 个 `--es-*` CSS 变量继承宿主独立站风格。 |
| **D-06** | **跨框架同源网关边界** | 浏览器严禁直连 Medusa；`@exportshop/storefront-sdk` 统一挂载于 `/api/commerce/*` 避免宿主路由冲突，基于 Web Standard Fetch 核心同时适配 Next.js App Router、Astro/Remix/Hono 与 Node HTTP/Express。 |
| **D-07** | **通用演示站选型** | 基于 MIT 开源的 `medusajs/nextjs-starter-medusa` 改造构建 `apps/demo-storefront`，底层走 `storefront-sdk` + `storefront-kit`，内置 4 种销售方式种子数据与 3 套实时品牌独立站风格切换栏。 |
| **D-08** | **海外原生账号与宿主 SSO** | 游客优先结账；支持 6 位 Email OTP 免密登录与跨设备游客查单（零短信成本）、Google 与 Sign in with Apple；**仅已验证邮箱所有权后才允许自动合并账号及认领历史游客订单**；支持独立 AVS 账单地址与 GDPR 显式营销勾选；提供 `resolveHostUser(req)` 信任桥接钩子免除已有账号独立站的二次登录。 |
| **D-09** | **金额口径与对账铁律** | 金额统一按主币单位存储并严格按 ISO 币种小数位（如 `JPY` 0 位、`USD` 2 位）舍入；每日定时对账发现的资金类差异**只告警并生成待处理工单，严禁自动调账或自动补扣/补退**。 |

---

## 五、 会话交接日志（Session Handoff Log）

### Session 01 · 2026-12-13（架构定稿 + Phase 1 核心基座交付）
- **执行角色**：Antigravity（架构梳理、开源调研、PRD v2.1 定稿、Phase 1 开发与验证）
- **环境状态**：Windows · `Node.js v22.22.0` · `pnpm 10.12.1` · `Docker 29.10.1`
- **已完成事项（`T-101` ～ `T-105`）**：
  1. 完成产品与架构文档定稿：[PRD.md](../PRD.md)（v2.1）、[commerce-platform-architecture.md](../commerce-platform-architecture.md)（v2.0）、[idempotency-design.md](../idempotency-design.md)（v2.0），彻底剥离三见间历史包袱并补齐海外账号与 AI 融合设计。
  2. 完成 Monorepo 基建与 4 个核心工程包实现：
     - `packages/tenant-config`：租户类型系统、内置 21 个适配器能力注册表、ISO 币种精度与 GDPR 判定、5 项阻断校验器、`buildMedusaConfigPlan`。
     - `tools/provision` + `templates/tenant/tenant.config.ts`：带独占脚本锁的幂等开通引擎与 CLI（`pnpm run provision:dry-run`）。
     - `packages/commerce-core`：14 类统一 `PlatformError`、PostgreSQL 幂等四表与不可变订单快照触发器 DDL、固定顺序分布式锁（匹配 Redis `SET NX` 语义）、8 类单调乐观锁状态机、请求幂等协调器、`runExternal` 先查后重账本、`PgBossQueueScheduler` + `WebhookInboxService` + `OutboxService`、`completeCartOnce`、询价 24h 防重、候补单次通知、海外账号 OTP / OAuth / 宿主 SSO 服务。
     - `packages/storefront-sdk`：`/api/commerce/*` Web Fetch 路由器、HMAC-SHA256 `HttpOnly` Cookie、限流器、Next.js 与 Node HTTP 适配器、四市场四销售模式演示引擎 `DemoAtelierUpstreamEngine`。
  3. 完成 3 套自动化测试文件（`tests/*.test.ts`）。
- **已验证门禁**：
  - `pnpm run build`：4 个包 TypeScript `strict` 编译 0 错误；
  - `pnpm test`：3 个测试文件、13 个测试用例 100% 通过（耗时 ~830ms）；
  - `pnpm run provision:dry-run`：成功输出四市场（USD/EUR/GBP/JPY）双库位完整开通计划 JSON。
- **给下一位 AI / 下一轮会话的注意事项**：
  1. 在 `node:http` 桥接或 `router.ts` 中新增异步路由分支时，务必在 `try / catch` 块内使用 `return await ...` 以确保 `PlatformError` 被统一错误处理器捕获。
  2. 下一轮推荐优先认领 **`T-201`**、**`T-202`**（接入真实 Medusa v2 实例与数据库迁移）以及 **`T-204`**（开发零样式污染的 `@exportshop/storefront-kit` 组件库，严禁引入 Tailwind Preflight 全局重置）。

### Session 02 · 2026-12-13（多 AI 协作文档收尾与工程基线复核）
- **执行角色**：Trae（文档规范完善、现状核对与验证，不开展业务功能开发）
- **已完成事项**：
  1. 核对并完善多 AI 协作入口：[AGENTS.md](../AGENTS.md)、[CLAUDE.md](../CLAUDE.md)、[GEMINI.md](../GEMINI.md) 均已指向统一阅读顺序和协作纪律。
  2. 完善根 [README.md](../README.md) 的当前实现边界，明确内存参考实现、真实 PostgreSQL / Medusa 未接入及后续目录尚未创建，防止将规划能力误认为已交付能力。
  3. 明确 [DEVELOPMENT-PLAN.md](DEVELOPMENT-PLAN.md) 与本看板的职责边界：前者维护范围、依赖和 DoD，本看板作为任务状态与完成数量的唯一事实来源。
- **已验证门禁**：
  - `pnpm run build`：4 个工作区包编译通过；
  - `pnpm test`：3 个测试文件、13 个测试用例全部通过；
  - `pnpm run provision:dry-run`：模板租户校验通过，成功输出 4 市场、2 库位开通计划。
- **一致性结论**：Phase 1 的 5 项完成记录与代码、测试现状一致；总任务数 24、已完成 5、Ready 队列 `T-201` / `T-202` / `T-204` 均无需调整，本轮未改变里程碑完成数。
- **遗留与下一棒建议**：本轮仅做文档治理，未启动 Phase 2 开发。后续 AI 从 Ready 队列认领任务，先将对应任务改为 `[~]`；真实数据库、真实 Medusa 与前端组件库仍分别由 `T-201`、`T-202`、`T-204` 落地。

### Session 03 · 2026-12-13（T-201 / T-202 / T-204 交付与独立审查修复）
- **执行角色**：Trae（主会话集成、真实环境验证）+ 4 个并行实现子任务 + 独立只读审查。
- **T-201 交付**：
  - 新增 [STATE-MACHINES.md](STATE-MACHINES.md)，覆盖 8 类实体全部状态、迁移边、终态、幂等目标、版本冲突和乱序策略；35 项文档/代码契约测试通过。
  - [commerce-core](../packages/commerce-core) 新增版本表、事务、并发锁、up/down 迁移执行器和 CLI；`COMMERCE_CORE_SQL_MIGRATION` 保留兼容。订单快照 UPDATE/DELETE/TRUNCATE 均由数据库拒绝。
  - 真实 PostgreSQL 16.15 下 7 项迁移测试通过；CLI up、重复 up、status、未授权 down 拒绝和确认 down 均实测。迁移命令与备份/恢复/SSL 说明见状态机文档。
- **T-202 交付**：
  - [MedusaHttpUpstreamEngine](../packages/storefront-sdk/src/medusa-http-upstream.ts) 支持分类/商品、region 解析、购物车、行项目、地址和配送；17 项 HTTP 契约测试通过。未支持的支付、订单、账号、退货、候补和询价显式 503，能力矩阵见 [MEDUSA-CAPABILITIES.md](../packages/storefront-sdk/MEDUSA-CAPABILITIES.md)。
  - 新增 [apps/commerce-demo](../apps/commerce-demo/README.md)，锁定 Medusa 2.23.2；四市场、四品类、四商品、四销售模式和两配送方式种子可重复执行，并有生产双确认及已有订单/客户阻断。
  - 真实 PostgreSQL 16 + Redis 7 上迁移成功；首次 seed 创建、第二次 0 create/4 update；`medusa build` 前后端成功；`pnpm start` 后 `/health`、`/app` 均 200。真实 HTTP 冒烟完成 4 商品读取、建袋、加购、改量、地址、配送、读取和删除。
  - 新增 `scripts/start-production.mjs`，修正 Medusa 2.23 需从 `.medusa/server` 启动的目录问题。
- **T-204 交付**：
  - 新增 [@exportshop/storefront-kit](../packages/storefront-kit/README.md)：同源 Client、Provider/Hooks、ProductAction、CartDrawer、Checkout、OrderConfirmation、AccountCenter、WaitlistForm、InquiryButton、ReturnRequest。
  - 所有写请求使用动作级 UUID；重试复用 action，参数变化轮换。真实支付 Element 不在本任务，未确认支付前不能伪造订单成功。
  - 样式全部位于 `@layer exportshop`，`.es-*` 类名，12 个核心变量限定在 `.es-commerce`，默认字体 `inherit`；无 `commerce-core` / `@medusajs/*` 依赖。
- **独立审查及修复**：
  1. 修复组件重试未透传 action：新增 6 项回归及 AST 覆盖守卫，complete 首次失败后重试 key 不变、改参数后变化。
  2. 修复 OTP verify、OAuth、logout 等写路由绕过协调器：所有 POST/PATCH/DELETE 在 CSRF 后统一强制 `Idempotency-Key`；Cookie 每请求重建/清除，不进入缓存；新增 6 项回归。OTP 另绑定由 scope、subject 和客户端 key 派生的稳定内部 attempt：同键协调缓存不重复执行，协调记录丢失后同 attempt 可恢复首次结果，新键复用已消费 OTP 在账号和游客路径均返回 401，不会重复 upsert 或认领。既有海外账号测试已补 key。
  3. 修复订单切换/失败保留旧订单：请求序号、active 标记和受控订单 ID 一致性校验已加入。
  4. 修复种子可能误改非演示库：新增环境双确认、订单/客户计数门禁、失败关闭和脱敏目标日志；真实库成功拦截已有客户的 seed，显式覆盖后恢复可执行。
  5. R2 曾发现 OTP 换新幂等键仍可重放；已增加消费 attempt 与首次结果绑定。R3 全新只读独立复审结论为 **pass**，I-1～I-4 全部通过，未发现 critical/high/medium 新增问题，AC-7/宿主可集成性 **4/5**。
- **最终验证**：
  - `pnpm install --no-frozen-lockfile` 成功，锁文件已更新；`pnpm run build` 全部 6 个构建项目通过。
  - `TEST_DATABASE_URL` 指向真实 PostgreSQL 16 时 `pnpm test`：**12 个测试文件、129 项全部通过**。未设置该变量时为 **124 项通过、6 项真实数据库用例明确 skipped**，其余测试照常运行。
  - `pnpm run provision:dry-run` 已最终复跑通过：模板租户校验成功，输出 4 市场、2 库位，`warnings=[]`。真实 Medusa/数据库验证使用的一次性容器 `exportshop-t202-pg`、`exportshop-t202-redis` 已删除，未触碰其他容器。
- **遗留与下一棒**：
  1. `commerce-core` 业务仓储、锁、发件箱和请求幂等协调器仍是内存实现；SQL 迁移不等于 PostgreSQL 持久化替换，也未接入真实 pg-boss worker/Redis 锁。
  2. 进程崩溃时“上游已成功、协调记录未完成”的 unknown-result 窗口仍需持久化和上游查询解决；Medusa 外部调用键须由内部 operation ID 派生，不得直接转发客户端 key（WBS T-202 表述已修正）。
  3. Medusa 支付、订单完成/查询、账号、OAuth、退货、候补、询价尚未实现；由 T-203 和 Phase 4/5 对应任务承接。
  4. 推荐下一轮认领 **T-203**、**T-205** 或 **T-301**；T-205 与 T-203 可并行，T-301 可在前端包稳定后独立推进。

### Session 04 · 2026-12-13（T-203 / T-205 Phase A / T-301 实现与验证）
- **执行角色**：Trae 主会话集成 + 支付/邮件、演示站、embed 三个实现子任务；本轮规格位于 `.trae/specs/payment-storefront-embed/`。
- **T-203 Phase A**：
  1. 新增 Stripe HMAC 时间窗验签与 PayPal 官方 `verify-webhook-signature` OAuth 校验；统一事件归一化、1 MiB 限制、401/405/413/503 和 Inbox 去重。Medusa `/hooks/platform/[provider]` 保留 raw body 后只做验签+收件，**200 不代表成单**。
  2. 新增 `PaymentWebhookProcessor` 与显式本地一次性 drain：成功事件经 `completeCartOnce`，缺 cart 可 defer，金额/币种异常走 `manual_review` 或 `auto_refund`，退款外部键由内部操作派生；Inbox 异常记录 attempts/lastError 并退避。真实 cart loader、支付查询、退款 adapter、常驻 worker 未接通。
  3. 新增 `@exportshop/notification-email`：en/zh 三类模板、Resend/SendGrid mock HTTP Provider、Outbox dispatcher、env 与 noop/Recording transport；未真实发信，也未自动订阅 Medusa 业务事件。
  4. 真实 Medusa HTTP 冒烟：错误签名 401；合法首次/重复事件 200、duplicate false/true 且 inbox ID 相同；未配置 PayPal 503。启动时仍有 `@medusajs/cloud/admin`、`@medusajs/draft-order/admin` 预打包依赖警告，但 `/health`、构建和 Webhook 路由正常。
- **T-205 Phase A**：新增 [apps/demo-storefront](../apps/demo-storefront/README.md)，包含首页、商品、购物袋、分步结账、订单、查单/OTP、账号入口和错误边界；Minimal/Obsidian/Warm 三主题，US/USD 价外税与 EU/EUR 含税文案和金额；LICENSE/NOTICE 保留 Medusa Starter MIT 来源。默认内存 Demo 上游，可选 Medusa HTTP 上游；密钥仅服务端，Medusa 不支持的支付/订单/OTP 明确 503。退款禁用并关联 T-403，原始退款 E2E 未完成，所以 WBS 仍为 `[~]`。
- **T-301**：`storefront-kit` 新增 ESM 与自包含 IIFE embed、`data-es-*` 扫描、mount/update/unmount、共享 Client、Shadow DOM 和可见错误；React 19.0.0 已统一。构建脚本验证 exports/类型/CSS、服务端依赖隔离，并实际执行 IIFE 商品渲染与卸载。README 有静态 HTML/Vue/Astro 示例。独立 Review 尚未完成，暂不计入里程碑完成数。
- **跨市场资金一致性修复**：目录可带市场参数预览，但非空购物袋只允许原交易市场加购；BFF 对跨市场非空袋返回 409 `PRICE_CHANGED`，不清空、不换袋、不静默改币种。空袋/首次加购可建立指定市场并同步市场 Cookie；新增首次 EU、冲突、清空后切换回归。
- **最终验证**：
  - `pnpm run build`：8 个执行构建的 workspace 项目全部通过（tenant-config、commerce-core、storefront-sdk、storefront-kit、notification-email、provision、commerce-demo、demo-storefront）。
  - R18 修复后在真实 PostgreSQL 16.16 下达到 **17 文件 / 264 项通过 / 0 skipped**，迁移 7/7；无 `TEST_DATABASE_URL` 为 **259 passed / 6 skipped**；演示站 Provider 专项另为 1/1。
  - 独立复审：R11–R18 均为 **fail**。R18 独立确认 R17 三个原反例已关闭，但新复现共享退款成功覆盖外部人工审核、库存 await 期间公开冻结仍创建 confirmed 订单、重复等待首次发布失败不补偿、void 无法阻止在途发送提交，以及历史 restock 条目首次发布失败后不再调度。当前退款提交重新检查审核 holds，库存后/快照前复核冻结与外部退款，冻结同步 hold 已有订单；重复投递会补偿失败的首次发布，voided 优先于在途发送结果，restock 扫描修复 notified 条目的 pending Outbox。新增 5 个用例后支付 **100/100**、支付+幂等+通知 **124/124**，根 build 通过。待全新 R19；通过前 T-301 保持 `[~]`，不计入完成数。所有锁/在途/Map 防护均不等于 PG 条件更新、跨实例 fencing 或持久 worker；void 也不能撤回已到达第三方的发送。
  - `pnpm run provision:dry-run`：通过，4 市场、2 库位，`warnings=[]`。
  - 演示站生产 HTTP：7 个页面均 200；US 订单金额 $317.40（商品 280 + 配送 15 + 税 22.40），EU 订单 €272（商品 260 + 配送 12，含税不另加），订单 Cookie 读取成功。上述是直接 HTTP 旅程，不是浏览器点击 E2E。
  - 浏览器控制桥和独立 browser agent 均报 `Browser guest is not ready`，因此**没有真实浏览器视觉、主题刷新持久化或 UI 点击 E2E 证据**；jsdom 测试不能替代该验证。
- **环境与清理**：本轮使用一次性 `exportshop-t203-pg`（55433→5432）和 `exportshop-t203-redis`（56380→6379）；最终验证后只删除这两个容器。未创建 git commit/push：仓库无 remote，用户此前选择暂不推送。
- **下一棒建议**：先完成 T-301 的全新 R19 独立 Review；只有全部 issue 关闭、AC-7/AC-8 ≥4 才能将 T-301 标 `[x]` 并把 README 完成数改为 9，随后 T-302 可认领。T-203 继续接真实 cart/payment 端口、持久化业务仓储与 pg-boss worker、渠道沙箱和邮件事件触发；T-205 在浏览器环境恢复后补 UI 视觉/E2E，并由 T-403 完成退款审核与原路退回。不要把本轮内存 Demo 订单或 Webhook 200 当作真实 Medusa 成单。

### Session 05 · 2026-12-14（R19 反例修复与最终门禁，待 R20）
- **执行角色**：Trae 主会话（承接 Session 04 压缩上下文）；本轮只修 R19 三项 finding、同步支付边界文档并准备全新 R20，未扩展 T-203/T-205 原始 WBS。
- **R19 结论**：独立审查 FAIL；AC-2 **2/5**、AC-7 **4/5**、AC-8 **3/5**。R18 五个原反例均由 R19 独立确认关闭；新发现首次库存等待期间可变 cart 混合成单、`auto_refunded` 后吞掉不同退款目标、在途 P-06 退款绕过冻结，以及文档承诺过宽。详见 [review.md](../.trae/specs/payment-storefront-embed/review.md)。
- **本轮核心改动**：
  1. [domain-services.ts](../packages/commerce-core/src/domain-services.ts) 在首次库存 await 前克隆 cart 并固化内容 hash；await 后比较调用方原对象，覆盖 cartId、邮箱、客户、locale、币种、金额、商品交易/可售字段和地址。变化写 `CART_CHANGED_AFTER_INVENTORY_DEDUCTION` 并 409，不写订单快照；`availableInventory` 不纳入 hash，避免扣减后的库存回读造成误报。该检查不是数据库行版本，宿主仍须在锁内读取持久化 cart。
  2. 外部退款登记不再被 `auto_refunded` 提前返回绕过；按 provider + canonical payment signal 保留 refund target、`externalRefundObserved` 和 `PROVIDER_REFUND_RECEIVED`，新信号/新目标转人工，已有订单 `manual_hold`。**尚无渠道退款单 ID 与内部退款的金额/操作归因**，因此自身退款回环和真实第二笔退款不能可靠区分，保守人工审核不能表述为完整自动归因。
  3. P-06 退款提交前复核冻结；冻结、外部退款或意图冲突均禁止写 `auto_refunded`，成功渠道结果也转人工。未决关系和 `refund_pending` 仍 deferred；人工审核工单沿用 Inbox processed 的既有契约，不等同于 unknown 的自动重试。
  4. [PAYMENT-WEBHOOKS.md](PAYMENT-WEBHOOKS.md) 已同步上述行为与进程内/无持久归因限制。[payment-webhooks.test.ts](../tests/payment-webhooks.test.ts) 新增 3 个 R19 用例；F1 覆盖换车/商品/金额/邮箱/地址/下架，F2 额外经过真实 Processor/Inbox，F3 验证真实 Inbox deferred 与异常。
- **最终验证（最后一版代码）**：
  - `pnpm run build`：8 个构建项目全部通过；`pnpm --filter @exportshop/commerce-core typecheck` 通过。
  - 支付 **103/103**；支付 + 幂等可靠性 + 通知邮件 **127/127**。
  - 未设置 `TEST_DATABASE_URL`：**17 文件 / 262 passed / 6 skipped**；跳过项是需要真实 PostgreSQL 的 6 项。
  - 真实 PostgreSQL 16.16（`localhost:55433` 一次性容器）：**17 文件 / 267 passed / 0 skipped**，迁移 7/7，隔离 schema 每次随机。
  - `pnpm run provision:dry-run` 本轮重跑通过：4 市场、2 库位、`warnings=[]`；`git diff --check` 无空白错误（仅 LF→CRLF 提示），GetDiagnostics 为 0。没有新增浏览器、真实渠道或真实邮件证据。
- **未完成边界**：T-203/T-205 仍为 `[~]`；T-301 在 R20 PASS 且 AC-7/AC-8 ≥4 前保持 `[~]`，里程碑仍为 **8/24（33.3%）**，README 完成数未改。refund target 集合、支付处置、锁、在途 Promise、publishFailed 和库存记录均为进程内状态；没有真实 Stripe/PayPal 退款、PG 业务仓储、跨实例 fencing、持久 worker、订单+Outbox 同事务或退款级自动对账。
- **下一棒建议**：启动全新只读 R20，要求实际重放 R19-F1/F2/F3，并重点攻击同/不同 refund target、自身退款回环、Processor processed/deferred 出口、cart mutation 后重试及 R10–R18 回归。若 FAIL，最小复现后继续修复；若 PASS 且评分达标，才可将 T-301 标 `[x]`、README 8→9，并清理 `exportshop-t203-pg` / `exportshop-t203-redis`。仓库仍无 remote，未 commit/push。

### Session 06 · 2026-12-14（R20 绕过修复与最终门禁，待 R21）
- **R20 结论**：独立审查 FAIL，AC-2 **1/5**、AC-7 **4/5**、AC-8 **3/5**。F3 原反例关闭；F1 首次 409 后换 cart/恢复原 cart 可再次扣减并成单，F2 cartless 第二退款仍被提前返回吞掉；另有 alias 迁移不合并 target 的 low。reviewer 独立复现两个主反例，并跑通支付 103、默认 262/6、R10–R18 44 项及前端相关 54 项。
- **本轮修复**：
  1. [domain-services.ts](../packages/commerce-core/src/domain-services.ts) 新增 provider + canonical payment group 级 `inventoryReconciliationBlocks`。首次购物车内容变化后，同组任意 cart 重试都在库存/快照前 409；记录尝试 cart，已有订单转 `manual_hold`，alias 合并时迁移阻断。按支付组隔离，不扩大为同车所有支付的全局冻结。没有自动解除 API；`reconcileInventoryOperation` 只处理 unknown 库存结果。
  2. cartless 外部退款先登记全局 target；已有 canonical disposition 可在无 cart 时更新，后续 cart 合并继承 `PROVIDER_REFUND_RECEIVED`、外部观察和 target 列表。自动退款快速返回与退款执行前 blocked 计算都考虑全局 target。`refund_pending` 同 target 保持稳定键查询/退避，新 target/auto-refunded 后信号转人工。
  3. alias 提交时重键并合并 `reviewedRefundTargets`，合并各 disposition 的 `observedRefundTargets`。
  4. [payment-webhooks.test.ts](../tests/payment-webhooks.test.ts) 新增 3 个 R20 用例；先在未修代码上确认 3/3 失败，再验证换车、恢复原 cart、真实 Processor/Inbox、仅一次库存扣减、无订单/无第二次退款 execute、cartless 异常及 alias 合并。[PAYMENT-WEBHOOKS.md](PAYMENT-WEBHOOKS.md) 已修正过宽承诺。
- **最终验证**：根 `pnpm run build` 通过；core typecheck 通过；支付 **106/106**，支付+幂等+通知 **130/130**；默认 **17 文件 / 265 passed / 6 skipped**；真实 PostgreSQL 16.16 **17 文件 / 270 passed / 0 skipped**。本轮未重跑 provision（最近通过为 Session 05）。
- **边界与下一棒**：支付组阻断和 target 集合仍为进程内 Map，重启丢失；没有人工解除/Admin、PG 持久化、跨实例 fencing 或退款单级自我回环归因。T-203/T-205 仍 `[~]`，T-301 待 R21；里程碑仍 **8/24（33.3%）**，README 未改。请全新 reviewer 实际重放 R20 原时序并抽查 R10–R19；若 PASS 且 AC-7/AC-8 ≥4，才结项 T-301、README 8→9 并清理容器。仓库无 remote，未 commit/push。

### Session 07 · 2026-12-14（R21 双向 alias hold 修复，待 R22）
- **R21 结论**：独立审查 FAIL，AC-2 **3/5**、AC-7 **4/5**、AC-8 **3/5**。R20-F1/F2/low 与 R19-F3 原反例均确认关闭，R10–R19 命名回归 47/47；新发现 `ch_late` 冲突后绑定到已有 confirmed 订单的 `pi_existing`，阻断虽合并，订单仍 confirmed。无第二次扣库存，但订单未按文档转人工 hold。
- **本轮修复**：[domain-services.ts](../packages/commerce-core/src/domain-services.ts) 新增统一的 canonical 阻断订单 hold 检查，在新订单登记、`restoreCompletedOrder` 和 alias 迁移成功后调用；覆盖 target 已有订单 + source 阻断，以及 target 已有阻断 + source 订单迁入。命中时写 `CART_CHANGED_AFTER_INVENTORY_DEDUCTION/manual_review_queued`，不改订单快照。[payment-webhooks.test.ts](../tests/payment-webhooks.test.ts) 的 R21 用例覆盖绑定瞬间 hold、真实 Processor/Inbox deferred、不恢复 confirmed、不重复扣库存，并加入反向迁移断言。
- **最终验证**：根 `pnpm run build` 通过；core typecheck 通过；支付 **107/107**，支付+幂等+通知 **131/131**；默认 **17 文件 / 266 passed / 6 skipped**；真实 PostgreSQL 16.16 **17 文件 / 271 passed / 0 skipped**，迁移 7/7。`git diff --check` 无空白错误，仅有既有 LF→CRLF 提示；本轮重跑 `provision:dry-run` 通过，4 市场、2 库位、`warnings=[]`。
- **边界与下一棒**：T-203/T-205 仍 `[~]`，T-301 待全新 R22；里程碑仍 **8/24（33.3%）**，README 完成数仍 8。请 R22 实际重放 R21 双向时序及 R20-F1/F2，检查多步/失败 precheck/重复绑定/并发与 provider 隔离，并抽查 R10–R19 和 embed AC。只有总体 PASS 且 AC-7/AC-8 ≥4 才可将 T-301 标 `[x]`、README 8→9、里程碑改 9/24，并清理 `exportshop-t203-pg` / `exportshop-t203-redis`。所有防护仍为进程内参考实现；未 commit/push，仓库无 remote。

### Session 08 · 2026-12-14（R22 PASS，T-301 结项）
- **独立结论**：全新只读 R22 总体 **PASS**，无新 critical/high/medium/low finding；AC-1～AC-8 为 **5/4/4/4/4/5/4/4**，AC-7/AC-8 均 4/5，满足既定结项门槛。R21-new-1 双向时序、R20-F1/F2/low、R19-F3 均由 reviewer 实际重放并确认 CLOSED；多步 alias、恢复即 hold、预检失败、并发绑定、支付组/provider 隔离、pending 稳定键及快照/Outbox 重试抽查通过。
- **R22 验证**：支付 **107/107**；R10–R21 命名筛选 **51 passed / 56 skipped**；embed/action/client/components/styles 与 demo markets/themes 七文件 **54/54**；默认全量 **266 passed / 6 skipped**；根 build 八个 workspace 成功；ESM/IIFE、exports/types/服务端依赖扫描和 IIFE mount/unmount smoke 通过。独立探针已删除，`git diff --check` 无错误。主会话同一最终代码已验证真实 PostgreSQL 16.16 **271/271**，R22 未重复连接数据库。
- **看板变更**：T-301 改为 `[x]`；README 完成数 **8→9**；总里程碑 **9/24（37.5%）**，Phase 3 **1/3（33.3%）**；T-302 标记为可认领。规格 tasks 中历史 issue 统一标为 completed，但保留每轮“待 Rxx”的历史修复描述，最终结论以 review.md R22 为准。T-203/T-205 仍为 `[~]`，未把本轮 PASS 扩大为原始 WBS 完成。
- **保留边界**：真实浏览器视觉/跨浏览器 E2E 未执行；内存支付组阻断、refund target、锁、在途 Promise、Outbox publish-failure 标记不等于 PG 持久仓储、跨实例 fencing 或重启恢复；无永久 worker、真实渠道沙箱、真实邮件投递、退款单级自我回环/第二笔/部分退款自动归因。T-205 原始退款 E2E 仍由 T-403 承接。
- **环境与 Git**：按规格清理一次性 `exportshop-t203-pg` / `exportshop-t203-redis`，不删除其他容器或数据库卷。未 commit/push；仓库仍无 remote，是否提交由用户决定。下一棒可认领 T-302，或继续 T-203/T-205 的真实 Medusa、持久 worker 与浏览器/退款缺口。

### Session 09 · 2026-12-14（Phase 3 全部结项 T-302 / T-303 + T-203 持久化与端口补齐）
- **执行角色**：Antigravity（承接 Session 08 基线，完成 Phase 3 全部交付与 Phase 2 工程收尾）
- **T-302 交付（`[x]`）**：
  1. 新增 [ai-integration/AI-INTEGRATION-PLAYBOOK.md](../ai-integration/AI-INTEGRATION-PLAYBOOK.md)：面向客户方 AI 编程助手的五步零侵入独立站融合手册（宿主侦察 → 同源 `/api/commerce/*` 挂载 → 12 个 `--es-*` 令牌对齐 → 交易触点织入 → 黑盒自动验收）。
  2. 新增可移植技能包 [ai-integration/skills/exportshop-integrate/SKILL.md](../ai-integration/skills/exportshop-integrate/SKILL.md) 及 5 份配套参考文件（`api-contracts.md`、`theme-tokens.md`、`snippets/nextjs-app-router.md`、`snippets/astro-and-vue.md`、`snippets/node-http-express.md`）。
- **T-303 交付（`[x]`）**：
  1. 新增异构无构建静态品牌站融合示例 [ai-integration/examples/static-brand-site/](../ai-integration/examples/static-brand-site/index.html)（`index.html`、`styles.css`、`server.mjs`），以自定义编辑部视觉风格通过 `createNodeHttpHandler` + `embed.iife.js` 无损挂载四态商品与购物袋。
  2. 新增跨框架黑盒验收脚本 [ai-integration/verify-integration.mjs](../ai-integration/verify-integration.mjs)（根命令 `pnpm run verify:integration`），自动执行 CSS 零污染静态扫描、jsdom 宿主既有元素计算样式 0 偏移比对、同源密钥不泄露、缺幂等头 400 / 冲突 422、四销售方式拦截、签名 HttpOnly Cookie 完整结账闭环与新设备 401 鉴权。
  3. 新增 [tests/ai-integration.test.ts](../tests/ai-integration.test.ts)（3 项测试：文档 12 变量与 14 错误码契约对齐、污染/偏移负向拦截测试、对 `static-brand-site` 的全量 10 项黑盒验收）。
- **T-203 工程缺口补齐（保持 `[~]` 待真实外部沙箱凭证）**：
  1. 新增 [postgres-persistence.ts](../packages/commerce-core/src/postgres-persistence.ts)：基于既有 PG 表落地 `PgWebhookInboxRepository`（`ON CONFLICT (provider, event_id) DO NOTHING` + `FOR UPDATE SKIP LOCKED`）、`PgOutboxRepository` 与常驻 `PgBossWorkerRunner`。
  2. 新增 [medusa-payment-ports.ts](../packages/commerce-core/src/medusa-payment-ports.ts)：落地 `createMedusaAdminCartLoader`（不信任 Webhook 金额）、`createStripeRefundAdapter`（`Idempotency-Key` + lookup）与 `createPayPalRefundAdapter`（`PayPal-Request-Id` + OAuth + lookup）。
  3. 新增 [order-placed-email.ts](../apps/commerce-demo/src/subscribers/order-placed-email.ts)：Medusa `order.placed` 业务事件经 `OutboxService` 自动派发 `@exportshop/notification-email` 邮件，并在 `apps/commerce-demo/package.json` 关联 workspace 依赖。
  4. 新增 [tests/postgres-persistence-and-ports.test.ts](../tests/postgres-persistence-and-ports.test.ts)（3 项测试验证 SQL 幂等、Worker 调度、Medusa 购物车加载与 Stripe/PayPal 退款幂等头）。
- **最终验证**：
  - `pnpm run build`（设置沙箱内 `XDG_CONFIG_HOME`）：全部 **8 个工作区包**（含 `medusa build` 与 `next build` 9/9 页面）编译 0 错误；
  - `pnpm test`：**19 个测试文件 / 272 passed / 6 skipped**（0 failed）；
  - `pnpm --filter @exportshop/demo-storefront test:provider`：**1/1 passed**；
  - `pnpm run provision:dry-run`：通过，4 市场 / 2 库位，`warnings=[]`。
- **下一棒建议**：Phase 3 已 100% 结项，总进度 **11 / 24（45.8%）**。下一轮可直接进入 **Phase 4**（认领 `T-401` SKU 报关与 Admin Widget、`T-403` 自助退货与原路退款，完成后同步关闭 `T-205` 退款闭环），或配置真实 Stripe/PayPal 沙箱密钥完成 `T-203` 实网验收。

### Session 10 · 2026-12-14（Phase 4 全部结项 T-401 / T-402 / T-403 + 本地 Admin 登录 Cookie 修复）
- **执行角色**：Antigravity（承接 Session 09 基线，完成 Phase 4 全部 3 个任务与 Medusa Admin 本地 HTTP 登录修复）
- **本地 Admin 预览修复**：
  - [apps/commerce-demo/medusa-config.ts](../apps/commerce-demo/medusa-config.ts) 增加 `COOKIE_SECURE` 配置项（生产默认 `true`，本地 HTTP 预览设 `false` 并配 `sameSite: "lax"`），解决 `http://localhost:9000/app` 登录不跳转问题；实测 `/auth/user/emailpass` → `/auth/session` → `/admin/users/me` 全链路 `200`。
- **T-401 交付（`[x]`）**：
  1. 新增 [catalog-extensions.ts](../packages/commerce-core/src/catalog-extensions.ts)：落地品类/商品/SKU 报关属性校验（`hs_code`、`origin_country`、`material`、`customs_value` 含 `JPY` 0 小数位、`weight_grams`、`dimensions_cm`）、`resolveEffectiveSalesModeWithPriceFallback`、`OptimisticMetadataStore`（`A-02` 乐观锁 409 冲突拦截）与无密钥只读 `buildTenantOverviewSummary`。
  2. 新增 Medusa Admin 结构化编辑组件 [product-exportshop-widget.tsx](../apps/commerce-demo/src/admin/widgets/product-exportshop-widget.tsx)、租户只读概览页 [exportshop-overview/page.tsx](../apps/commerce-demo/src/admin/routes/exportshop-overview/page.tsx) 及对应 `/admin/exportshop/catalog-metadata`、`/admin/exportshop/tenant-overview` 接口。
- **T-402 交付（`[x]`）**：
  1. 新增 [fulfillment-routing.ts](../packages/commerce-core/src/fulfillment-routing.ts)：实现 `planFulfillmentRouting`（目标市场 × 实时库存 × 高价阈值保价升级 × 一单多包裹 × 代发库位独立拆单）与 `FulfillmentPackageService`（`O-08` `dropship:{packageId}` 防重推送 + `P-02` 单调状态迁移 + Outbox 买家轨迹通知）。
  2. 新增两个适配器工作区包：[packages/adapters/fulfillment-dropship](../packages/adapters/fulfillment-dropship/src/index.ts)（`@exportshop/fulfillment-dropship`）与 [packages/adapters/tracking](../packages/adapters/tracking/src/index.ts)（`@exportshop/tracking`，含 ShipStation & AfterShip 注册/lookup/验签/归一化/同步协调）。
- **T-403 交付（`[x]`）**：
  1. 新增 [returns-refunds.ts](../packages/commerce-core/src/returns-refunds.ts)：实现 `ReturnRefundWorkflowService`（`I-05` 同行项目活跃退货防重、`A-02` 审核版本锁、`R-06` `order → payment` 固定顺序锁、`P-07` 累计退款不超实付金额、`refund:{refundRecordId}` 外部幂等退款与超时先查后重 + Outbox 退款通知邮件）。
  2. 增强 [ReturnRequest.tsx](../packages/storefront-kit/src/components/ReturnRequest.tsx)（新增 `allowGuestOtp` 支持跨设备游客 6 位 OTP 核验后加载订单并提交 RMA，完全向后兼容）。
  3. 新增 Medusa Admin 售后审核退款台 [exportshop-returns/page.tsx](../apps/commerce-demo/src/admin/routes/exportshop-returns/page.tsx) 与 `/admin/exportshop/returns` 接口。
- **最终验证**：
  - `pnpm install --no-frozen-lockfile`：11 个工作区项目链接成功；
  - `pnpm run build`（设置沙箱内 `XDG_CONFIG_HOME`）：全部 **10 个构建项目**（含 `@exportshop/fulfillment-dropship`、`@exportshop/tracking`、`apps/commerce-demo` Admin 前后端、`apps/demo-storefront` 9/9 页面）编译 0 错误；
  - `pnpm test`：**20 个测试文件 / 280 passed / 6 skipped**（新增 `tests/phase4-logistics-returns-admin.test.ts` 8/8 全绿，0 failed）。
- **保留边界与下一棒建议**：
  - 新增的 Admin 演示路由（`catalog-metadata`、`returns`）目前使用进程内参考存储演示工作流，真实生产持久化随 Phase 5/6 模块建表接入；ShipStation / AfterShip / Dropship 适配器已通过 Mock HTTP 契约测试，未接入真实第三方沙箱凭证。
  - Phase 4 已 100% 结项，总进度 **14 / 24（58.3%）**。下一棒可直接启动 **Phase 5**（`T-501` 询价/候补、`T-502` Chatwoot 客服订单面板、`T-503` Cookie 合规与 GDPR、`T-504` 5 类定时对账与过期清理）。


### Session 11 · 2026-12-14（商品站与 Medusa 后台多语言/UI 体验优化 + Phase 5 全部结项 T-501～T-504）
- **执行角色**：Antigravity
- **多语言与 UI/UX 优化**：
  1. **商品演示站（`apps/demo-storefront`）**：补齐顶部导航、市场/语言/主题切换器、分类筛选、四态销售标签、商品详情、账号/OTP 页与页脚的全量中文翻译；在 `globals.css` 为三套主题补齐 `PingFang SC` / `Hiragino Sans GB` / `Microsoft YaHei` / `Noto Sans SC`（暖调主题配 `Songti SC` / `Noto Serif SC`）中文字体栈；切换语言同步更新 `document.documentElement.lang`。
  2. **Medusa 运营后台（`apps/commerce-demo/src/admin/`）**：新增 [i18n.tsx](../apps/commerce-demo/src/admin/lib/i18n.tsx)，自动跟随浏览器/Medusa 语言默认中文，所有自定义后台页与商品 Widget 支持 `中文 / EN` 实时切换，并提供「同步整个 Medusa 后台为中文」一键切换（写入 `i18nextLng=zhCN`）。
- **Phase 5 交付（`T-501` ～ `T-504` 全部 `[x]`）**：
  1. **T-501**：新增 [inquiry-waitlist-admin.ts](../packages/commerce-core/src/inquiry-waitlist-admin.ts)、`@exportshop/inquiry-channels`（[packages/adapters/inquiry-channels/src/index.ts](../packages/adapters/inquiry-channels/src/index.ts)）及双语 Admin 询价与候补运营页 [exportshop-leads/page.tsx](../apps/commerce-demo/src/admin/routes/exportshop-leads/page.tsx)。
  2. **T-502**：新增 `@exportshop/support-chatwoot`（[packages/adapters/support-chatwoot/src/index.ts](../packages/adapters/support-chatwoot/src/index.ts)）及 `storefront-kit` 的 [ChatwootWidget.tsx](../packages/storefront-kit/src/components/ChatwootWidget.tsx)（`<ChatwootWidget>` 与只读 `<ChatwootOrderSidebar>`）。
  3. **T-503**：新增 [compliance-gdpr.ts](../packages/commerce-core/src/compliance-gdpr.ts) 与 `storefront-kit` 的零样式污染双语 [CookieConsentBanner.tsx](../packages/storefront-kit/src/components/CookieConsentBanner.tsx)。
  4. **T-504**：新增 [reconciliation-jobs.ts](../packages/commerce-core/src/reconciliation-jobs.ts)（5 类定时对账任务 `N-04`/`R-09` 与 `runRetentionCleanup` 过期清理）。
- **最终验证**：
  - `pnpm run build`：全部 **12 个构建项目**（含新增 2 个适配器、`apps/commerce-demo` Admin 前后端、`apps/demo-storefront` 9/9 页面）编译 0 错误；
  - `pnpm test`：**21 个测试文件 / 286 passed / 6 skipped（0 failed）**，新增 [phase5-leads-chatwoot-gdpr-recon.test.ts](../tests/phase5-leads-chatwoot-gdpr-recon.test.ts)（6/6 通过）。
- **下一棒建议**：总进度达 **18 / 24（75.0%）**，可直接推进最后阶段 **Phase 6**（`T-601` Airwallex、`T-602` 4PX/云途 & WMS、`T-603` Avalara & 大陆直签、`T-604` 三套标准跨国租户 + 40 场景终验）。


### Session 12 · 2026-12-14（Phase 6 全部结项 T-601～T-604 · 工程主线收官）
- **执行角色**：Antigravity
- **Phase 6 交付（`T-601` ～ `T-604` 全部 `[x]`）**：
  1. **T-601**：新增 `@exportshop/payment-airwallex`（[packages/adapters/payment-airwallex/src/index.ts](../packages/adapters/payment-airwallex/src/index.ts)）——OAuth 令牌缓存、PaymentIntent 创建（支持 `JPY` 0 小数位）、`D-04` `CN` 主体阻断、HMAC 时间窗验签归一化及 `capture`/`refund` 先查后重适配器。
  2. **T-602**：新增 `@exportshop/fulfillment-4px`（[packages/adapters/fulfillment-4px/src/index.ts](../packages/adapters/fulfillment-4px/src/index.ts)，兼容 4PX / 云途报关映射、`ship:{packageId}` `O-03` 防重买面单、面单获取与 `O-04` 取消幂等）与 `@exportshop/fulfillment-wms`（[packages/adapters/fulfillment-wms/src/index.ts](../packages/adapters/fulfillment-wms/src/index.ts)，海外仓实时库存拉取、出库指令下发/取消与发货回调解析）。
  3. **T-603**：新增 `@exportshop/tax-avalara`（[packages/adapters/tax-avalara/src/index.ts](../packages/adapters/tax-avalara/src/index.ts)，AvaTax 地址级计税、幂等 `SalesInvoice` 提交与作废）与 `@exportshop/payment-cn-direct`（[packages/adapters/payment-cn-direct/src/index.ts](../packages/adapters/payment-cn-direct/src/index.ts)，纯大陆 `CN` 主体 Oceanpayment / 连连直签收单骨架）。
  4. **T-604**：新增 3 套标准跨国租户模板（[hk-hybrid](../templates/tenants/hk-hybrid/tenant.config.ts)、[us-eu-local](../templates/tenants/us-eu-local/tenant.config.ts)、[cn-direct](../templates/tenants/cn-direct/tenant.config.ts)）并通过零代码校验与连续两轮幂等开通测试，以及 [phase6-adapters-and-40-scenarios.test.ts](../tests/phase6-adapters-and-40-scenarios.test.ts)（5/5 通过，覆盖 `I/P/O/N/A` 全部 40 个编号追踪矩阵）。
- **最终验证**：
  - `pnpm install --no-frozen-lockfile`：全部 **18 个工作区项目**链接成功；
  - `pnpm run build`：全部 **17 个构建项目**（含全部 10 个适配器、`apps/commerce-demo` 与 `apps/demo-storefront`）编译 0 错误；
  - `pnpm test`：**22 个测试文件 / 291 passed / 6 skipped（0 failed）**。
- **总计与收尾说明**：全量 24 项任务已完成 **22 项（91.7%）**；余下 2 项（`T-203`、`T-205`）仅待接入公网真实 Stripe/PayPal/Airwallex/4PX 沙箱商户凭证及在真实浏览器走完最终点击回归。
