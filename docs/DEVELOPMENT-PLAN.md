# 海外独立站商城接入解决方案 · 开发计划与任务拆解规范

| 文档属性 | 内容 |
| --- | --- |
| **文档定位** | 工程实施主计划（WBS 任务拆解、包依赖拓扑、多 AI 并行分工规范、阶段验收门禁） |
| **适用对象** | 项目负责人（进度把控与派单）、参与本项目的各类 AI 编程助手（Claude / Gemini / GPT / Cursor / Trae / Antigravity 等）及研发工程师 |
| **上游基线文档** | [PRD.md](../PRD.md)（v2.1）、[commerce-platform-architecture.md](../commerce-platform-architecture.md)（v2.0）、[idempotency-design.md](../idempotency-design.md)（v2.0） |
| **实时进度看板** | [docs/PROGRESS.md](PROGRESS.md)（**每次开始或结束任务时必须同步更新看板**） |

> **文档职责边界**：本文件只维护任务范围、目录归属、前置依赖与验收标准，不单独维护实时完成状态；任务状态、完成数量和执行人以 [PROGRESS.md](PROGRESS.md) 为唯一事实来源，避免双看板数据漂移。

---

## 1. 工程目标与模块依赖拓扑

### 1.1 仓库目录契约
所有参与开发的工程师与 AI 必须严格按以下 Monorepo 目录落位代码，不得私自新建顶层散落目录。

> 下方目录树同时描述**当前目录**与**目标目录**。标注为后续任务产物的目录只能在对应任务认领后创建，不得为了“补齐目录”提前生成空壳；当前实际交付边界以 [README.md](../README.md#当前进度) 和 [PROGRESS.md](PROGRESS.md) 为准。

```text
exportshop/
├── AGENTS.md                         # 多 AI 统一入口规范与红线约束（所有 AI 必读第一站）
├── README.md                         # 项目总览、快速启动与文档索引
├── PRD.md                            # 产品需求文档（v2.1）
├── commerce-platform-architecture.md # 技术与功能架构（v2.0）
├── idempotency-design.md             # 40 场景幂等与并发实现设计（v2.0）
├── docs/
│   ├── DEVELOPMENT-PLAN.md           # 本文档：六阶段开发计划与任务级验收标准
│   ├── PROGRESS.md                   # 实时进度看板、可认领队列、决策台账与 AI 交接日志
│   └── STATE-MACHINES.md             # 8 类核心对象单调状态机详细迁移矩阵（T-201 已交付）
├── packages/
│   ├── tenant-config/                # @exportshop/tenant-config：租户配置类型、能力注册表、阻断校验、Medusa 配置生成
│   ├── commerce-core/                # @exportshop/commerce-core：幂等四表、分布式锁、状态机、pg-boss 收发件箱、核心工作流、海外账号与 Admin 扩展
│   ├── storefront-sdk/               # @exportshop/storefront-sdk：Web Fetch 同源网关 (/api/commerce/*) + Next.js / Node HTTP / Fetch 适配器
│   ├── storefront-kit/               # @exportshop/storefront-kit：零样式污染 React 组件库 (@layer exportshop + --es-*) + Headless Hooks + 跨栈 embed 包
│   └── adapters/                     # @exportshop/* 第三方可插拔适配器（收款、税务、物流、轨迹、通知、客服、询价）
├── apps/
│   ├── commerce-demo/                # 通用演示租户 Medusa v2 实例（配置、全场景种子数据、邮件模板）
│   └── demo-storefront/              # 基于 MIT 开源 medusajs/nextjs-starter-medusa 改造的通用演示与测试站（含 3 套实时宿主风格切换器）
├── ai-integration/                   # 交付给客户方 AI 助手的自动化融合套件
│   ├── AI-INTEGRATION-PLAYBOOK.md    # 五步零侵入独立站融合 SOP 手册
│   ├── skills/exportshop-integrate/  # 可移植 Agent Skill（SKILL.md + 契约/主题/代码模板参考）
│   ├── verify-integration.mjs        # 黑盒自动融合自检脚本（CSS 零污染扫描 + Cookie + 幂等 + 下单验证）
│   └── examples/static-brand-site/   # 极简异构静态品牌站无损挂载验证示例
├── templates/tenant/                 # 新客户租户标准开通模板（tenant.config.ts 等）
├── tools/provision/                  # @exportshop/provision：租户配置校验与幂等自动化开通 CLI
└── tests/                            # 跨包契约测试、40 场景幂等与故障注入测试、端到端集成测试
```

### 1.2 包级单向依赖铁律（严禁循环依赖）

```mermaid
flowchart TD
    TC["@exportshop/tenant-config\n(零内部依赖 · 纯配置/校验/币种规则)"]
    CC["@exportshop/commerce-core\n(依赖 tenant-config + pg-boss)"]
    ADP["packages/adapters/*\n(依赖 commerce-core + tenant-config)"]
    PROV["@exportshop/provision\n(依赖 tenant-config)"]
    SDK["@exportshop/storefront-sdk\n(依赖 commerce-core + tenant-config)"]
    KIT["@exportshop/storefront-kit\n(仅通过 HTTP 调用 storefront-sdk /api/commerce/*\n严禁引入 commerce-core 或 Medusa 服务端包)"]
    DEMO_BE["apps/commerce-demo\n(组装 tenant-config + commerce-core + adapters)"]
    DEMO_FE["apps/demo-storefront\n(挂载 storefront-sdk + 使用 storefront-kit)"]

    CC --> TC
    ADP --> CC
    ADP --> TC
    PROV --> TC
    SDK --> CC
    SDK --> TC
    KIT -. "同源 HTTP /api/commerce/* 契约" .-> SDK
    DEMO_BE --> CC
    DEMO_BE --> ADP
    DEMO_FE --> SDK
    DEMO_FE --> KIT
```

---

## 2. 六阶段任务拆解（WBS）与验收标准

每个任务拥有唯一编号 `T-xxx`。任何 AI 或开发者认领任务时，**只允许在满足“前置依赖”的前提下启动**，且必须达成对应的“验收标准（DoD）”后方可在 [PROGRESS.md](PROGRESS.md) 中勾选完成。

### Phase 1：底座工程、配置校验与核心接入网关（已完成 ✅）

| 任务编号 | 任务名称 | 归属目录 | 前置依赖 | 核心交付内容与验收标准（DoD） |
| --- | --- | --- | --- | --- |
| **T-101** | Monorepo 工程基建与环境规范 | 根目录 | 无 | 建立 `pnpm-workspace.yaml`、`tsconfig.base.json`（严格模式）、`vitest.config.ts`、`docker-compose.yml`（Postgres 16 + Redis 7）及 `.gitignore`；`pnpm install` 与 `pnpm run build` 零报错。 |
| **T-102** | 租户配置模型、能力注册表与阻断校验 | `packages/tenant-config` | T-101 | 实现 `defineTenant`、内置适配器能力注册表、ISO 币种小数位（兼容 `JPY` 0 小数位）与欧盟/英/加 GDPR 营销 Opt-in 判定、5 项阻断式校验（含 `CN` 主体禁配 Stripe/Airwallex 在线收单）及 `buildMedusaConfigPlan`。 |
| **T-103** | 租户幂等自动开通工具与模板 | `tools/provision`、`templates/tenant` | T-102 | 实现 `createProvisionPlan`、`runProvision`（带 `script:provision:{id}` 独占锁，连续重跑 0 重复创建）及 `--dry-run` CLI；输出标准租户模板 `tenant.config.ts`。 |
| **T-104** | 商城可靠性原语与海外业务域核心 | `packages/commerce-core` | T-102 | 实现幂等四表与只读快照触发器 SQL、请求幂等协调器（20 并发抢占/422 冲突/5xx 可重试）、固定顺序分布式锁、8 类单调乐观锁状态机、`runExternal` 先查后重试账本、`pg-boss` 收发件箱、`completeCartOnce`（含 P-05 多付自动退/P-06 缺货自动退）、询价 24h 防重、候补单次通知及海外账号服务（6 位 Email OTP、Google/Apple 同邮箱合并、未验证禁认领护栏）。 |
| **T-105** | 跨框架同源接入网关与多框架适配器 | `packages/storefront-sdk`、`tests/` | T-104 | 实现 `/api/commerce/*` Web Standard Fetch 核心网关、HMAC-SHA256 `HttpOnly` Cookie、CSRF 校验、限流器、14 类统一错误码、AVS 独立账单地址、`resolveHostUser` 宿主 SSO 桥接、Next.js / Node HTTP 适配器及四市场四模式参考引擎；13 项单元与集成测试全绿。 |

---

### Phase 2：真实 Medusa 联调、支付税务闭环与通用开源演示站

| 任务编号 | 任务名称 | 归属目录 | 前置依赖 | 核心交付内容与验收标准（DoD） |
| --- | --- | --- | --- | --- |
| **T-201** | 8 类核心实体状态机详细规范与数据库迁移落地 | `docs/STATE-MACHINES.md`、`packages/commerce-core` | T-104 | 输出 8 类对象完整状态枚举与迁移矩阵文档；将 `COMMERCE_CORE_SQL_MIGRATION` 封装为可在真实 PostgreSQL 执行与回滚的 Medusa 模块迁移脚本，集成测试验证快照触发器拒绝 `UPDATE/DELETE`。 |
| **T-202** | Medusa v2 HTTP 上游适配器与演示后端实例 | `packages/storefront-sdk`、`apps/commerce-demo` | T-103, T-105 | 在 `storefront-sdk` 中实现直连真实 Medusa v2 Store API 的 `MedusaHttpUpstreamEngine`；对外请求不直接转发客户端原始幂等键，后续写操作须按 R-05 以平台内部操作 ID 经 `deriveExternalIdempotencyKey` 派生并配合 `runExternal`/结果查询处理 unknown 重试；支持 `x-medusa-locale` 语言参数。搭建 `apps/commerce-demo` 实例与幂等演示种子脚本（4 种销售方式 + USD/EUR/GBP/JPY 四市场）。 |
| **T-203** | Stripe / PayPal 支付闭环、平台回调路由与交易邮件 | `packages/commerce-core`、`packages/adapters/notification-resend` | T-201, T-202 | 在 Medusa 上挂载 `POST /hooks/platform/{provider}` 验签落库路由并接入 `pg-boss` 异步消费；集成官方 Stripe（开启 `automaticPaymentMethods: true`）、社区 PayPal v2 插件及 Resend/SendGrid 多语言邮件模板（下单确认、OTP 验证码、退款通知）。 |
| **T-204** | 零样式污染前端交易组件库（React + Hooks） | `packages/storefront-kit` | T-105 | 实现无任何全局 CSS Reset、包裹于 `@layer exportshop` + `.es-*` 前缀并暴露 12 个 `--es-*` 语义变量的 React 组件库：`<CommerceProvider>`、`<ProductAction>`（四态自动渲染）、`<CartDrawer>`、`<Checkout>`（含独立账单地址与动态支付挂载）、`<OrderConfirmation>`（含延迟支付中间态与一键激活账号）、`<AccountCenter>`（OTP + Google/Apple）及 Headless Hooks，内置客户端动作级 UUID 幂等键自动轮换。 |
| **T-205** | 基于 `nextjs-starter-medusa` 改造通用演示站与实时换肤栏 | `apps/demo-storefront` | T-202, T-204 | 基于 MIT 开源 `medusajs/nextjs-starter-medusa` 改造落地 `apps/demo-storefront`：移除原直连后端逻辑，挂载 `/api/commerce/[...path]` 同源路由并使用 `storefront-kit` 组件；顶部内置 **3 套实时品牌独立站风格切换器**（极简画廊白 / 暗黑先锋科技 / 暖调衬线杂志）；跑通美（USD 价外税）与欧（EUR 含税）双市场下单→回调→查单→退款全闭环 E2E 测试。 |

---

### Phase 3：AI 自动化对接套件与跨技术栈无构建挂载包

| 任务编号 | 任务名称 | 归属目录 | 前置依赖 | 核心交付内容与验收标准（DoD） |
| --- | --- | --- | --- | --- |
| **T-301** | 跨技术栈预构建挂件包（`storefront-kit/embed`） | `packages/storefront-kit` | T-204 | 使用 Vite Library Mode 构建独立挂载脚本 `@exportshop/storefront-kit/embed`，支持非 React 独立站（Vue / Astro / 纯静态 HTML）通过 `data-es-product`、`data-es-cart-toggle` 属性或 `ExportShop.mount(selector, options)`（可选 `shadowDom: true`）零构建接入交易闭环。 |
| **T-302** | AI 对接五步执行手册与可移植 Agent Skill | `ai-integration/` | T-204, T-301 | 编写结构化 `AI-INTEGRATION-PLAYBOOK.md`（宿主侦察 → 同源网关挂载 → 宿主 CSS 令牌自动提取映射 → 触点织入 → 自动自检）及标准技能包 `ai-integration/skills/exportshop-integrate/SKILL.md`（附 Next.js / Astro / Express 代码片段、12 令牌对照表与防污染红线）。 |
| **T-303** | 黑盒融合自动验收脚本与异构静态品牌站示例 | `ai-integration/verify-integration.mjs`、`ai-integration/examples/static-brand-site` | T-301, T-302 | 搭建一个拥有独立视觉样式的极简异构静态品牌站示例并按 Playbook 接入商城；实现 `verify-integration.mjs` 自动检测：CSS 产物零全局选择器污染、宿主已有元素计算样式 0 偏移、签名 Cookie 正常、缺幂等头 400 拦截及测试下单闭环全绿。 |

---

### Phase 4：跨境物流路由、多仓拆单、自助售后与后台结构化编辑

| 任务编号 | 任务名称 | 归属目录 | 前置依赖 | 核心交付内容与验收标准（DoD） |
| --- | --- | --- | --- | --- |
| **T-401** | SKU 海关报关扩展与 Medusa Admin 结构化编辑 Widget | `packages/commerce-core` | T-202 | 落地品类/商品/SKU 扩展字段校验（`sales_mode`、`external_ref`、`hs_code`、`origin_country`、`material`、`customs_value`、重量尺寸），开发 Medusa Admin 可视化编辑小组件与租户配置只读概览页（配合乐观锁 `version` 校验 `A-02`）。 |
| **T-402** | 多库位智能路由、一件代发拆单与轨迹同步 | `packages/commerce-core`、`packages/adapters/tracking`、`packages/adapters/fulfillment-dropship` | T-203, T-401 | 实现“目标市场 × 实时库存 × 高价阈值”自动选仓路由工作流（支持一单多包裹、代发库位独立拆单并带包裹号防重推送 `O-08`）；封装 ShipStation 与 AfterShip 轨迹注册/回调同步适配器，轨迹变更写发件箱通知买家。 |
| **T-403** | 买家自助退货（RMA）组件与后台审核原路退款 | `packages/storefront-kit`、`packages/commerce-core` | T-203, T-204 | 基于官方 `returns-storefront` 流程落地 `<ReturnRequest>` 组件（支持登录态及跨设备游客 OTP 核验后申请）、行项目未完结退货唯一约束防重（`I-05`）、Admin 售后审核入库台及原支付渠道幂等退款（累计退款不超实付 `P-07`）。 |

---

### Phase 5：询价与候补后台、Chatwoot 客服协同、隐私合规与每日对账

| 任务编号 | 任务名称 | 归属目录 | 前置依赖 | 核心交付内容与验收标准（DoD） |
| --- | --- | --- | --- | --- |
| **T-501** | `inquiry` 询价模块、`waitlist` 候补模块及 Admin 运营页 | `packages/commerce-core`、`packages/adapters/inquiry-channels` | T-202 | 基于 `b2b-starter-medusa`（Quote）与 `medusa-v2-restock-notification` 在真实 Medusa 数据库落地两个独立模块及 Admin 筛选/跟进/通知管理页；打通库存 `0 → 可售` 事件自动触发单次候补到货邮件（`N-07`）。 |
| **T-502** | Chatwoot 开源客服挂件与会话侧边栏实时订单面板 | `packages/adapters/support-chatwoot`、`packages/storefront-kit` | T-202, T-204 | 实现官网 Chatwoot 挂件加载与买家身份幂等同步（`O-07`）；交付嵌入 Chatwoot Dashboard App 的轻量只读买家历史订单与物流查询侧边栏页面。 |
| **T-503** | Cookie 合规组件与 GDPR 数据导出/账号注销工作流 | `packages/storefront-kit`、`packages/commerce-core` | T-202, T-204 | 封装 `orestbida/cookieconsent` 同意记录组件；在账号中心与后端落地单用户单飞（`N-10`）的个人数据 JSON 导出与账号匿名化删除工作流。 |
| **T-504** | 5 类自动化定时对账任务、监控指标与过期数据清理 | `packages/commerce-core` | T-203, T-402 | 实现带 Redis `job:{name}` 独占锁（`N-04`）的每日支付对账、每日退款对账、每日物流对账、每小时发件箱/卡住记录巡检（严格遵守“资金差异只告警建单、绝不自动改账”铁律），以及按保留周期自动清理过期记录任务。 |

---

### Phase 6：自研核心跨境适配器与多租户全矩阵沙箱验收

| 任务编号 | 任务名称 | 归属目录 | 前置依赖 | 核心交付内容与验收标准（DoD） |
| --- | --- | --- | --- | --- |
| **T-601** | Airwallex（空中云汇）收款适配器（香港/海外主体） | `packages/adapters/payment-airwallex` | T-203 | 实现 Airwallex Payment Provider（支持国际卡、Apple/Google Pay 与 160+ 本地支付 Elements）、Webhook 验签解析、幂等扣款/退款与先查后重试，附沙箱自动化验收脚本。 |
| **T-602** | 4PX（递四方）/ 云途跨境直发与海外仓 WMS 适配器 | `packages/adapters/fulfillment-4px`、`packages/adapters/fulfillment-wms` | T-402 | 实现海关报关字段映射、`ship:{包裹ID}` 参考号查重防重买面单（`O-03`）、面单获取、取消幂等（`O-04`）及库存/运单号同步，附模拟沙箱验收测试。 |
| **T-603** | Avalara 税务封装与大陆直签收单扩展样板 | `packages/adapters/` | T-203 | 封装 `@u11d/medusa-avalara` 地址级计税适配；提供纯大陆主体直签收单网关（如 Oceanpayment / 连连）标准适配器骨架与契约测试。 |
| **T-604** | 三套标准跨国租户模板与 40 场景全量故障注入终验 | `templates/`、`tests/` | T-504, T-601, T-602 | 构建 ① 香港主体混合仓、② 欧美主体本地仓、③ 大陆主体直发 3 套标准租户配置模板，验证零业务代码改动一键开通与 E2E 结账；补齐 `I/P/O/N/A` 全部 40 个编号的自动化测试追踪矩阵并 100% 绿灯通过。 |

---

## 3. 多 AI 协同开发与交接协议（Multi-AI Workflow）

为支持用户随时切换或并行调度不同 AI 助手（例如一个 AI 写前端 `storefront-kit`、另一个 AI 写后端 Medusa 适配器）而不互相踩踏，所有参与本项目的 AI 必须遵守以下 5 条纪律：

1. **进场先读看板**：每次新会话开始，AI 必须先读根目录 [AGENTS.md](../AGENTS.md) 与 [docs/PROGRESS.md](PROGRESS.md)，确认当前已完成基线、已拍板决策（`D-xx`）以及哪些任务正在进行中（`[~]`）。
2. **先锁任务再改代码**：认领某个 `T-xxx` 任务后，第一步先把 [docs/PROGRESS.md](PROGRESS.md) 中该任务状态从 `[ ]` 改为 `[~]`（注明当前负责范围），且**只修改该任务“归属目录”下的文件**；若需修改上游公共包接口（如 `tenant-config` 或 `commerce-core` 的导出类型），必须保持向后兼容并补齐单元测试。
3. **并行安全切分原则**：
   - 满足前置依赖的不同目录任务天然支持多 AI 并行（例如 Phase 2/3 中：**AI-1** 负责 `T-202/T-203` 后端 Medusa 实例与支付回调，**AI-2** 负责 `T-204/T-301` 前端 `storefront-kit` 组件库，两者仅通过 `@exportshop/storefront-sdk` 既定的 `/api/commerce/*` DTO 契约解耦对接）。
4. **验证门禁未过不得结项**：任何代码改动完成后，必须在工作区根目录执行：
   ```bash
   pnpm run build
   pnpm test
   ```
   确保编译零错误、既有测试零回归、且当前任务新增的自动化测试通过后，才能将任务状态改为 `[x]`。
5. **离场必写交接记录**：每个任务或每轮开发会话结束前，必须在 [docs/PROGRESS.md](PROGRESS.md) 底部的**「五、会话交接日志」**追加一条记录（写明：完成/推进的任务编号、新增或修改的核心文件、已跑通的验证命令、遗留注意事项与下一棒建议），确保人类负责人与下一个接手的 AI 零上下文损耗衔接。
