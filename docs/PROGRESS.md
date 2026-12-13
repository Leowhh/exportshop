# 海外独立站商城接入解决方案 · 开发进度看板与 AI 交接台账

> **使用说明**：本文件是项目唯一的**实时进度事实来源（Single Source of Truth）**。
> - **项目负责人**：查看「一、里程碑总览」掌控全局进度，从「三、下一批可认领任务」复制派单指令交给任意 AI 即可继续推进。
> - **AI 编程助手**：进场必读本文件，认领任务改 `[~]`，验收通过改 `[x]`，结束会话必在「五、会话交接日志」登记。

- **最后更新时间**：2026-12-13
- **当前整体阶段**：Phase 1 已完成 ✅ → Phase 2 进行中（T-201 / T-202 / T-204 已交付，T-203 / T-205 待启动）
- **当前主干健康度**：`pnpm run build` 通过 ✅ ｜ `pnpm test` 12 套文件 / 129 项测试全绿（含真实 PostgreSQL 16 迁移用例）✅ ｜ `pnpm run provision:dry-run` 通过 ✅（Session 03 已复核）

---

## 一、 全局里程碑进度总览

| 阶段 | 阶段主题 | 任务数 | 已完成 | 完成度 | 当前状态 | 阶段核心门禁 |
| --- | --- | :-: | :-: | :-: | :-: | --- |
| **Phase 1** | 底座工程、配置校验与核心接入网关 | 5 | 5 | **100%** | ✅ 已完成 | 4 个核心包严格编译通过；开通幂等、并发锁、收发件箱、同源网关与海外账号 13 项测试全绿 |
| **Phase 2** | 支付税务闭环、零污染组件库与开源演示站 | 5 | 3 | **60%** | 🔄 进行中 | 数据库迁移/状态机、Medusa 主链路与组件库已通过；待支付回调和双市场演示站端到端验收 |
| **Phase 3** | AI 自动化对接套件与跨技术栈挂载包 | 3 | 0 | **0%** | ⏳ 待启动 | 异构静态品牌站按 AI 手册融合后原站 0 像素污染，`verify-integration.mjs` 全项自检绿灯 |
| **Phase 4** | 跨境物流路由、拆单、自助售后与后台 Widget | 3 | 0 | **0%** | ⏳ 待启动 | 多仓选仓拆单、轨迹通知、自助退货至原路退款端到端验收通过 |
| **Phase 5** | 询价候补后台、Chatwoot 客服、合规与对账 | 4 | 0 | **0%** | ⏳ 待启动 | 客服会话侧边栏查单、补货单次通知、GDPR 导出注销、每日资金对账告警全部通过 |
| **Phase 6** | 自研跨境专属适配器与多租户全矩阵终验 | 4 | 0 | **0%** | ⏳ 待启动 | Airwallex / 4PX / WMS 沙箱通过；3 套跨国租户零代码开通 + 40 场景全编号测试全绿 |
| **合计** | **全量交付范围** | **24** | **8** | **33.3%** | 🟢 Phase 2 推进中 | 详细验收标准见 [DEVELOPMENT-PLAN.md](DEVELOPMENT-PLAN.md) |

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
- [ ] **T-203** 🟢 *Ready（依赖已满足）* — 落地 `/hooks/platform/{provider}` 回调路由、Stripe（`automaticPaymentMethods`）+ PayPal v2 收单闭环与 Resend/SendGrid 多语言邮件（依赖：T-202、T-104、T-105）
- [x] **T-204** ✅ *完成于 Session 03 — React 组件、Hooks、同源 Client、12 变量主题与重试/订单状态回归通过* — 开发零全局样式污染的 `@exportshop/storefront-kit` React 组件库（`@layer exportshop` + 12 个 `--es-*` 变量 + 四态动作/购物袋/结账/确认页/海外账号中心 + Headless Hooks）（依赖：T-105）
- [ ] **T-205** 🟢 *Ready（依赖已满足）* — 基于 `medusajs/nextjs-starter-medusa` 改造落地 `apps/demo-storefront`（接入 `storefront-sdk` + `storefront-kit`，内置 **3 套实时品牌独立站风格切换栏** 与双市场 E2E 测试）（依赖：T-202, T-204）

### Phase 3：AI 自动化对接套件与跨技术栈无构建挂载包（0 / 3）
- [ ] **T-301** 🟢 *Ready（依赖已满足）* — 打包跨技术栈预构建挂件 `@exportshop/storefront-kit/embed`（支持 `data-es-*` 属性与 `ExportShop.mount()` / 可选 Shadow DOM）（依赖：T-204, T-105）
- [ ] **T-302** ⚪ *Blocked by T-204, T-301* — 编写 `ai-integration/AI-INTEGRATION-PLAYBOOK.md` 五步融合手册与可移植 `skills/exportshop-integrate/SKILL.md`
- [ ] **T-303** ⚪ *Blocked by T-301, T-302* — 实现 `ai-integration/verify-integration.mjs` 黑盒自动验收脚本（含 CSS 零污染扫描）及异构静态品牌站挂载示例

### Phase 4：跨境物流路由、多仓拆单、自助售后与后台结构化编辑（0 / 3）
- [ ] **T-401** ⚪ *Blocked by T-202* — SKU 海关报关属性扩展校验与 Medusa Admin 结构化编辑 Widget + 配置只读概览页
- [ ] **T-402** ⚪ *Blocked by T-203, T-401* — 多库位智能路由选仓、一件代发独立拆单防重推送（`O-08`）、ShipStation + AfterShip 轨迹同步与发件箱通知
- [ ] **T-403** ⚪ *Blocked by T-203, T-204* — 买家自助退货 `<ReturnRequest>`（含游客跨设备 OTP 核验退货、`I-05` 防重）与 Admin 审核原路幂等退款

### Phase 5：询价与候补后台、Chatwoot 客服协同、隐私合规与每日对账（0 / 4）
- [ ] **T-501** ⚪ *Blocked by T-202* — 基于开源样板在 Medusa 落地 `inquiry` 与 `waitlist` 独立模块、Admin 运营管理页及补货自动单次通知（`N-07`）
- [ ] **T-502** ⚪ *Blocked by T-202, T-204* — Chatwoot 网页客服挂件、联系人同步与 Chatwoot Dashboard App 会话侧边栏实时订单查询面板
- [ ] **T-503** ⚪ *Blocked by T-202, T-204* — `orestbida/cookieconsent` 合规组件封装与 GDPR 个人数据导出 / 账号注销单飞工作流（`N-10`）
- [ ] **T-504** ⚪ *Blocked by T-203, T-402* — 5 类定时对账任务（支付/退款/物流/发件箱/卡住记录，严守资金差异不自动改账铁律）与过期数据自动清理任务

### Phase 6：自研核心跨境适配器与多租户全矩阵沙箱验收（0 / 4）
- [ ] **T-601** ⚪ *Blocked by T-203* — 自研 `@exportshop/payment-airwallex` 收款适配器（香港/海外主体国际卡、Apple/Google Pay 与本地支付）及沙箱测试
- [ ] **T-602** ⚪ *Blocked by T-402* — 自研 `@exportshop/fulfillment-4px`（含云途兼容）与 `@exportshop/fulfillment-wms` 海外仓适配器及沙箱测试
- [ ] **T-603** ⚪ *Blocked by T-203* — Avalara 地址级税务适配器封装与纯大陆主体直签收单适配器扩展骨架
- [ ] **T-604** ⚪ *Blocked by T-504, T-601, T-602* — 香港混合仓 / 欧美本地仓 / 大陆直发 3 套标准租户模板零代码开通验证 + 40 场景全编号故障注入终验

---

## 三、 下一批可立即认领任务（Ready Queue & AI 派单模板）

当前有 **3 项任务** 已完全满足前置依赖，且归属不同目录，支持单 AI 顺序推进或 **2 个 AI 并行开发**：

1. **支付方向**：`T-203`（Stripe/PayPal 服务端适配、Webhook 验签与幂等入账、事务邮件）。
2. **演示站方向**：`T-205`（Next.js 演示商城、3 套品牌预设、双市场 E2E），可与 T-203 并行。
3. **跨栈方向**：`T-301`（`embed` 预构建挂件与 `ExportShop.mount()`），可在 T-205 推进期间并行。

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
