# Phase 2 首批任务 T-201 / T-202 / T-204 - 需求与验收规范

## Overview
- **Summary**: 在不改变 Phase 1 公共 DTO 和既有行为的前提下，补齐真实 PostgreSQL 迁移与状态机文档、真实 Medusa v2 上游适配及可重放演示后端、零全局污染的 React 交易组件库。
- **Purpose**: 让项目从内存参考实现进入可连接真实数据库和 Medusa 的阶段，并为 T-205 演示站及后续 AI 对接提供稳定组件基础。
- **Target Users**: 项目负责人、后续参与开发的 AI 与工程师、接入商城的前端宿主。

## Goals
- T-201：8 类状态机有唯一、可执行的迁移矩阵；可靠性 DDL 可在真实 PostgreSQL 重复执行、回滚和验证，订单快照不可变。
- T-202：`StorefrontUpstreamEngine` 增加真实 Medusa HTTP 实现；`apps/commerce-demo` 可启动、迁移、执行幂等种子脚本并支持四市场四销售模式。
- T-204：建立 `@exportshop/storefront-kit`，通过同源 `/api/commerce/*` 完成目录、购物袋、分步结账、订单确认、账号及后续售后/候补/询价组件所需的核心交互；具备动作级幂等键和主题变量。

## Non-Goals
- 不实现 T-203 的 Stripe/PayPal Webhook、真实支付资金回调和 Resend/SendGrid 邮件投递。
- 不实现 T-205 的 Next.js 演示商城和三套实时换肤。
- 不实现 T-301 的跨栈 `embed` 预构建包。
- 不实现 T-401 以后的 Admin 运营、物流、退货审核、Chatwoot、GDPR 和对账任务。
- 不将现有内存参考实现整体重写为 PostgreSQL 仓储；T-201 只要求 DDL 迁移、回滚与数据库级验证，现有服务接口保持不变。
- 不宣称 Medusa 原生账号、询价、候补、退货等所有上游方法已在 T-202 全部落地；这些属于后续模块任务，适配器必须明确报告未支持能力，不能静默返回假成功。

## Background & Context
- Phase 1 共 24 个 WBS 任务中的 5 个已完成，构建和 13 项测试通过。
- `COMMERCE_CORE_SQL_MIGRATION` 已包含可靠性表、候补、询价和快照触发器，但没有 schema 版本表、独立迁移文件、down 迁移和真实数据库测试。
- `DemoAtelierUpstreamEngine` 实现了完整接口，但默认不连接 Medusa。
- `packages/storefront-kit` 尚不存在；架构要求所有样式在 `@layer exportshop` 内，类名 `.es-*`，禁止全局 reset 和裸标签选择器，12 个核心 `--es-*` 变量，字体继承。
- 当前环境有 Node.js 22、pnpm 10.12.1、Docker 29.10.1，PostgreSQL 镜像可通过 Docker Compose 启动。

## Functional Requirements
- **FR-1 (T-201)**: 提供状态机文档，逐状态列出允许迁移、终态、幂等目标、版本冲突与乱序处理，并与 `MONOTONIC_TRANSITIONS` 自动对照。
- **FR-2 (T-201)**: 提供带版本记录的 PostgreSQL up/down 迁移和执行 CLI；重复 up 不重复应用，down 仅回滚本任务迁移且顺序安全。
- **FR-3 (T-201)**: 在真实 PostgreSQL 验证约束、唯一索引和快照 `UPDATE`/`DELETE` 拒绝；无数据库环境时可执行静态 SQL 契约测试，但不得把静态测试冒充真实数据库验证。
- **FR-4 (T-202)**: 实现 Medusa HTTP 客户端配置（base URL、publishable key、服务端 API key 可选、超时）、错误归一化、语言/市场查询和资源映射；浏览器仍不得直连 Medusa。
- **FR-5 (T-202)**: 对尚未由当前 Medusa 模块支持的自定义能力显式抛出 `BACKEND_UNAVAILABLE` 或对应业务错误，并在文档中列出能力矩阵；不得伪造成功订单、OTP 或退款。
- **FR-6 (T-202)**: 演示应用固定 Medusa 2.23.2，提供 `medusa-config.ts`、 PostgreSQL/Redis 配置、四市场和四销售模式的幂等种子脚本及启动说明；自定义扩展仅包含本任务需要的最小目录/商品销售模式元数据。
- **FR-7 (T-204)**: 提供 `CommerceProvider`、Headless Hooks、`ProductAction` 四态动作、`CartDrawer`、`Checkout`、`OrderConfirmation`、`AccountCenter`，以及 `WaitlistForm`、`InquiryButton`、`ReturnRequest` 的可用实现或明确标记的后续能力边界。
- **FR-8 (T-204)**: API 客户端仅请求同源 `/api/commerce/*`；每个新用户动作生成 UUID 幂等键，同动作重试复用，参数变化后轮换；GET 不发送幂等键。
- **FR-9 (T-204)**: 所有组件可通过受控 props/回调与宿主集成，不依赖 Next.js、Medusa 服务端包或具体支付厂商 SDK；支付会话先以 provider 无关的确认接口呈现，真实支付 Element 留给 T-203/T-205 接入。
- **FR-10**: 更新看板、交接日志和必要的现状文档；只有实际通过的验证才能记录为完成。

## Non-Functional Requirements
- **NFR-1**: TypeScript strict、`noUncheckedIndexedAccess`、ESM、相对导入 `.js`；既有 13 项测试不回归。
- **NFR-2 (T-204)**: 包不得依赖 `commerce-core`、`@medusajs/*`；不得包含全局选择器、CSS reset、`html/body/*` 样式；默认字体 `inherit`。
- **NFR-3**: 密钥只从服务端环境变量读取，不写入客户端包或种子源码；示例只使用占位值。
- **NFR-4**: 数据库迁移必须可重复执行，不删除非本任务数据；down 会删除表，因此必须要求显式确认参数且默认禁止。
- **NFR-5**: 新增测试应可在默认 `pnpm test` 中运行；真实数据库集成测试通过显式环境变量启用并独立报告。

## Constraints
- **Technical**: 遵循 R-01 ～ R-11；不得修改租户名称/客户名；公共 DTO 只做向后兼容扩展。
- **Business**: 未验证邮箱不得认领游客订单；金额遵循币种小数位；本任务不触发真实资金操作。
- **Dependencies**: T-201 依赖 T-104（已满足）；T-202 依赖 T-103/T-105（已满足）；T-204 依赖 T-105（已满足）。T-202 与 T-204 可并行，二者不得修改对方目录。
- **Scope Control**: 不提前实现后续 WBS 任务；如发现必须改变已拍板决策或新增顶层目录，暂停并询问负责人。`apps/commerce-demo` 和 `packages/storefront-kit` 均为计划内目录。

## Assumptions
- 本地 Docker 可用于启动一次性 PostgreSQL；若宿主机 5432 已占用，则使用隔离端口或容器，不破坏现有数据库。
- Medusa 完整依赖安装和首次启动可能受网络影响；至少完成配置/构建或 TypeScript 检查，并明确区分“静态验证”和“真实实例联调”。
- 真实 Medusa 原生 API 与平台完整 DTO 之间存在能力差距，本任务交付可验证的目录/购物车主链路及明确的未支持项，而不是伪造所有账号和售后能力。

## Acceptance Criteria

### AC-1: 状态机与可执行定义一致
- **Type**: `rule`
- **Given**: `MONOTONIC_TRANSITIONS` 与 `docs/STATE-MACHINES.md`
- **When**: 运行状态机文档一致性测试
- **Then**: 8 类机器的全部状态和允许迁移均被覆盖，无文档/代码漂移
- **Pass Condition**: 自动解析或等价契约测试通过，且文档含终态、幂等和版本冲突说明
- **Evidence**: 新增测试输出、文档路径、构建结果

### AC-2: 真实 PostgreSQL 迁移与快照保护
- **Type**: `rule`
- **Given**: 空 PostgreSQL 16 数据库
- **When**: 执行 up、重复 up、尝试更新/删除快照、执行受控 down
- **Then**: 表和约束存在，重复 up 无重复版本，快照变更被触发器拒绝，down 后本任务对象按顺序移除
- **Pass Condition**: 真实数据库集成脚本全部通过并记录数据库版本；若环境不可用，任务只能保持进行中/阻塞，不能虚假勾选
- **Evidence**: 迁移 CLI 输出、真实数据库测试日志

### AC-3: Medusa 上游适配边界与契约
- **Type**: `rule`
- **Given**: mock Medusa HTTP 服务和现有 SDK DTO
- **When**: 调用目录、市场/购物车等已实现方法及未支持方法
- **Then**: 请求路径、鉴权头、language/currency 映射、错误归一化符合实现文档；未支持能力明确失败而非伪造成功
- **Pass Condition**: 新增适配契约测试通过，既有测试全绿，密钥不出现在浏览器包
- **Evidence**: 测试输出、能力矩阵、包依赖检查

### AC-4: 演示后端可重复初始化
- **Type**: `rule`
- **Given**: 已安装依赖和 PostgreSQL/Redis 的开发环境
- **When**: 执行构建、配置检查及两次种子命令
- **Then**: Medusa 2.23.2 配置有效，种子脚本以固定外部引用 upsert，重复执行不创建重复四市场/销售模式数据
- **Pass Condition**: 至少通过应用构建或 Medusa 配置加载检查；种子逻辑测试通过；真实启动/迁移结果单独如实记录
- **Evidence**: 命令输出、种子幂等测试、启动说明

### AC-5: 组件核心交易闭环与幂等行为
- **Type**: `rule`
- **Given**: 渲染后的 Provider/组件与 mock `/api/commerce/*`
- **When**: 选择规格、加入购物袋、修改数量、填写地址并完成结账；网络失败后重试同一动作；改变参数后再次提交
- **Then**: 调用正确同源端点；同动作复用 Idempotency-Key，参数变化生成新 key；订单确认/账号状态正确展示
- **Pass Condition**: 组件测试或无浏览器 DOM 依赖的客户端/Hook 测试覆盖关键行为并通过
- **Evidence**: 新增测试输出、构建结果

### AC-6: 零样式污染与宿主可集成性
- **Type**: `rule`
- **Given**: `storefront-kit` 构建产物和样式源码
- **When**: 扫描 CSS 选择器、依赖与产物
- **Then**: 无全局 reset/裸标签/`*`/`html`/`body` 选择器，全部样式位于 `@layer exportshop`，类名使用 `.es-` 前缀，12 个核心变量存在且字体继承；无服务端/Medusa 依赖
- **Pass Condition**: 自动污染守卫测试与构建通过，12 个变量逐项列出
- **Evidence**: CSS 守卫测试、package.json、构建产物

### AC-7: 交付与交接质量
- **Type**: `rubric`
- **Dimension**: 后续 AI 可接续性与文档真实性
- **Scale**: 1-5
- **Anchors**: 1 = 状态和实际能力不清，存在虚报；3 = 任务完成但限制或启动步骤不完整；5 = 看板准确、能力矩阵/验证证据/遗留问题/下一棒建议完整，其他 AI 可直接接续
- **Pass Threshold**: >= 4
- **Evidence**: PROGRESS 交接、README/任务说明、独立审查结果

## Open Questions
- 无需要立即阻塞实现的产品决策；真实 Medusa 原生能力未覆盖部分按 Non-Goals 明确显式失败，后续对应 WBS 任务再补齐。
