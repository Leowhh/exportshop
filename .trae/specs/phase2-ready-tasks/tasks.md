# Phase 2 首批任务 - 实施队列

> 本队列用于本轮执行与证据追踪；WBS 状态仍以 `docs/PROGRESS.md` 为唯一事实来源。

## Task 1: T-201 状态机文档、PostgreSQL 迁移与真实验证
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None（T-104 已完成）
- **Description**:
  - 锁定看板 T-201 为 `[~]`。
  - 新增 `docs/STATE-MACHINES.md`，覆盖 8 类实体并与代码对照。
  - 在 `packages/commerce-core` 增加迁移版本表、up/down SQL、迁移执行器与 CLI，保留既有导出兼容。
  - 增加 SQL 契约测试；使用本地隔离 PostgreSQL 做真实 up/重复 up/触发器/down 验证。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-7
- **Test Requirements**:
  - `rule` TR-1.1: 文档状态/迁移与 `MONOTONIC_TRANSITIONS` 完全一致，测试通过。
  - `rule` TR-1.2: 迁移重复执行安全，快照 UPDATE/DELETE 在真实 PostgreSQL 被拒绝；down 需显式授权且成功。
  - `rule` TR-1.3: `pnpm run build`、`pnpm test` 通过，既有测试无回归。
  - `rubric` TR-1.4: 迁移运维说明可执行；scale 1-5；1=只有 SQL 无法操作，3=可运行但回滚/环境说明不足，5=命令、环境变量、备份/危险提示、验证和恢复步骤完整；threshold >=4；evidence=文档与 CLI 实测。
- **Notes**: 不替换内存服务，不实现 Redis 锁或仓储。
- **Completion Evidence**: 8 类状态机 35 项文档契约测试通过；真实 PostgreSQL 16.15 下 7 项迁移测试通过（并发首次 up、重复 up、约束、UPDATE/DELETE/TRUNCATE 快照拒绝、未授权 down、受控 down、非本任务表保留）；CLI up/status/down 实测通过；运维说明含备份、SSL、回滚和恢复。TR-1.4 自评 5/5。

## Task 2: T-202 Medusa HTTP 上游适配器
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None（T-103/T-105 已完成），可与 Task 1/3 并行
- **Description**:
  - 锁定看板 T-202 为 `[~]`。
  - 在 `packages/storefront-sdk` 实现 `MedusaHttpUpstreamEngine`、HTTP 配置、错误映射和能力矩阵。
  - 使用 mock fetch 覆盖已实现方法及未支持能力，保持 `DemoAtelierUpstreamEngine` 默认行为不变。
- **Acceptance Criteria Addressed**: AC-3, AC-7
- **Test Requirements**:
  - `rule` TR-2.1: 鉴权、语言、市场、金额主币单位和错误映射有自动化测试。
  - `rule` TR-2.2: 未支持的自定义账号/询价/候补/退货方法显式失败，不返回伪造数据。
  - `rule` TR-2.3: 构建与全量测试通过，不引入浏览器直连或服务端密钥泄露。
- **Notes**: 优先实现真实 Medusa 可支持的目录与购物车；其他方法按能力边界处理。
- **Completion Evidence**: 17 项 HTTP mock 测试通过；真实 Medusa 2.23.2 上完成 4 品类/4 商品读取、建购物车、加购、改量、地址、配送、读取和删除行项目；12 类未支持方法显式 503，能力矩阵见 `MEDUSA-CAPABILITIES.md`。外部幂等 unknown 结果限制已登记，未直接转发客户端 key。

## Task 3: T-202 Medusa 演示应用与幂等种子
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2 的最小配置约定（可先并行搭建应用）
- **Description**:
  - 创建 `apps/commerce-demo`，固定 Medusa 2.23.2 和所需依赖，提供环境变量模板、配置与脚本。
  - 实现可重复执行的四市场、四销售模式商品/品类种子；固定 handle/external_ref，避免重复数据。
  - 执行依赖安装、应用构建/配置检查及种子幂等测试；尽可能启动真实 PostgreSQL/Redis 并迁移。
- **Acceptance Criteria Addressed**: AC-4, AC-7
- **Test Requirements**:
  - `rule` TR-3.1: 两次种子计划/执行不产生重复键，并有自动化测试或真实数据库日志。
  - `rule` TR-3.2: 应用 TypeScript/构建或 Medusa 配置加载通过；若真实实例受环境阻塞，明确记录，不得声称端到端已联调。
  - `rule` TR-3.3: 构建与全量测试通过，密钥仅以环境变量占位。
- **Notes**: 不实现支付回调、邮件、询价/候补独立模块。
- **Completion Evidence**: 真实 PostgreSQL/Redis 隔离实例上 `medusa db:migrate` 成功；两次 seed 首次创建、第二次 0 create/4 update；`medusa build` 前后端成功，dev server `/health` 200；13 项种子规划与安全守卫测试通过。新增订单/客户保护在真实库成功拦截，显式覆盖后 seed 成功。未创建 Admin 用户，未做真实支付。

## Task 4: T-204 storefront-kit 客户端、Hooks 与核心组件
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None（T-105 已完成），可与 Task 1/2/3 并行
- **Description**:
  - 锁定看板 T-204 为 `[~]`。
  - 创建 `packages/storefront-kit`，配置 React/TypeScript 构建及测试别名。
  - 实现同源 API Client、动作级幂等键、CommerceProvider、Headless Hooks。
  - 实现 ProductAction、CartDrawer、Checkout、OrderConfirmation、AccountCenter，以及候补/询价/退货的轻量可用组件。
  - 建立 `@layer exportshop`、`.es-*` 和恰好 12 个核心 `--es-*` 变量的主题系统。
- **Acceptance Criteria Addressed**: AC-5, AC-6, AC-7
- **Test Requirements**:
  - `rule` TR-4.1: 幂等键生成、重试复用、参数变化轮换及同源路径测试通过。
  - `rule` TR-4.2: 四态 ProductAction 和核心 API 交互测试通过；无伪造支付成功。
  - `rule` TR-4.3: CSS/依赖守卫通过：无全局选择器，12 个变量，字体 inherit，无 commerce-core/Medusa 依赖。
  - `rule` TR-4.4: 包构建、类型声明与全量测试通过。
  - `rubric` TR-4.5: 宿主可集成性；scale 1-5；1=只能固定样式硬编码演示，3=可用但受控状态/错误/主题接口不完整，5=类型清晰、受控回调完整、错误/加载/空态齐全且有使用示例；threshold >=4；evidence=类型、测试与 README/示例。
- **Notes**: 不实现 embed、真实 Stripe/PayPal Elements、demo-storefront。
- **Completion Evidence**: 21 项 client、7 项组件、4 项 CSS/依赖守卫、6 项重试/订单回归通过；`tsc` 构建和 CSS 复制成功。12 个核心变量均在 `.es-commerce` 作用域，无全局选择器或服务端依赖；Provider/Hooks/受控回调/加载错误空态和包内示例齐备，TR-4.5 自评 4/5（真实支付 Element 和宿主视觉定制留待 T-203/T-205）。

## Task 5: 全量验证、看板同步与独立审查
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1-4
- **Description**:
  - 汇总实际验证证据，更新 PROGRESS 对应任务状态、里程碑数量、Ready 队列和 Session 03 交接。
  - 复核 README/AGENTS 中“当前实现边界”，记录真实 Medusa 未完成的能力。
  - 进行一次独立只读审查并修复可操作问题。
- **Acceptance Criteria Addressed**: AC-1 ～ AC-7
- **Test Requirements**:
  - `rule` TR-5.1: 根 `pnpm run build`、`pnpm test` 通过；实际执行的数据库/应用验证有日志。
  - `rule` TR-5.2: 看板任务数、完成数、依赖队列和交接记录一致，不把部分交付标为全量完成。
  - `rubric` TR-5.3: 同 AC-7，threshold >=4，独立审查评分。
- **Completion Evidence**: 最终 `pnpm run build` 的 6 个工作区构建项目全部成功；`TEST_DATABASE_URL` 指向真实 PostgreSQL 16.15 时 `pnpm test` 为 12 个文件、129/129 通过；未设置该变量时 124 通过、6 skipped；`pnpm run provision:dry-run` 通过（4 市场、2 库位、warnings=[]）；11 份交付文档的 51 个本地链接检查无失效。R3 全新独立复审结果 `pass`，I-1～I-4 全部通过，未发现 critical/high/medium 新增问题，AC-7/宿主可集成性评分 4/5。看板维持 24 项中完成 8 项，Session 03 已记录真实能力边界；一次性 PostgreSQL/Redis 容器已清理。

## Issue I-1: 组件重试复用原幂等 action
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Discovered By**: Review R1
- **Description**: Checkout、AccountCenter、Return/Waitlist/Inquiry 和 OTP 操作未把 Hook 注入的 action 传给 client，导致失败重试生成新键。
- **Acceptance Criteria Addressed**: AC-5, FR-8
- **Test Requirements**:
  - `rule` TR-I-1.1: 每个 mutation operation 接收并透传 `(input, action)`；首次失败后重试请求头 key 相同，参数变化才轮换。
  - `rule` TR-I-1.2: 结账 complete 与重试共用同一尝试 action；显式新结账流程才轮换。
- **Completion Evidence**: `storefront-kit-action-retry.test.tsx` 6/6 通过；complete 首次 503 后 Retry 的 key 相同，修改 paymentRef 后 key 不同；AST 守卫覆盖所有内部 mutation 调用的 action 透传。

## Issue I-2: 所有 BFF 写接口强制幂等并安全回放
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Discovered By**: Review R1
- **Description**: 游客/账号 OTP verify、OAuth callback、logout 等 POST 路由绕过 `runIdempotentMutation`。统一在路由入口强制写请求键，并用协调器包装业务处理；会话 Cookie 不直接缓存到响应回放中。
- **Acceptance Criteria Addressed**: AC-7, R-05
- **Test Requirements**:
  - `rule` TR-I-2.1: 所有 POST/PATCH/DELETE 缺 `Idempotency-Key` 返回 400；GET 不要求。
  - `rule` TR-I-2.2: OTP verify/OAuth/logout 重复同键请求不会重复执行业务副作用，且每次当前请求仍能正确建立/清除自己的会话；覆盖至少 OTP verify 和 logout。
  - `rule` TR-I-2.3: 既有 14 类错误映射、CSRF 和 Cookie 行为不回归。
- **Completion Evidence**: `storefront-sdk-i2-write-idempotency.test.ts` 6/6 通过；统一写请求 key/CSRF、OTP/logout 重放、Cookie 当前请求重建、同 key 不同请求体冲突均有覆盖。R2 后进一步验证：账号/游客新键复用已消费 OTP 均 401；游客订单读取首次 503 后同键恢复；模拟协调器丢失后同内部 attempt 恢复首次登录结果；同键缓存回放不重复执行上游。既有海外账号 3 项测试同步补齐请求头后通过。进程崩溃 unknown-result 与跨实例持久化仍是 Phase 2 后续生产化边界。

## Issue I-3: 订单切换/失败不展示旧数据
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Discovered By**: Review R1
- **Description**: `useOrder` 在 orderId 改变或请求失败时保留旧 order/error。
- **Acceptance Criteria Addressed**: AC-5
- **Test Requirements**:
  - `rule` TR-I-3.1: orderId 改变立即清空旧订单和旧错误；新请求失败显示当前错误而非上一单。
  - `rule` TR-I-3.2: 组件测试覆盖切换和失败场景并通过。
- **Completion Evidence**: 6 项回归覆盖 ID 切换立即清空、旧响应晚到丢弃、刷新失败清空旧单、受控 order 与当前 ID 不一致时拒绝展示，测试通过。

## Issue I-4: 演示 seed 防止误用于非专用数据库
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: None
- **Discovered By**: Review R1
- **Description**: seed 会复用/更新首条 Store、渠道、库位和默认 shipping profile，需要环境开关、显式确认和文档警告；测试不得要求真实生产库。
- **Acceptance Criteria Addressed**: AC-4, NFR-3
- **Test Requirements**:
  - `rule` TR-I-4.1: `NODE_ENV=production` 或未显式允许时拒绝 seed；本地开发仍可重复执行。
  - `rule` TR-I-4.2: README 顶部明确“仅全新专用演示库，禁止对已有/生产数据执行”，并说明允许开关。
- **Completion Evidence**: 13 项测试覆盖环境双确认、业务数据阻断/覆盖、失败关闭和连接信息脱敏；真实数据库中 0 订单/1 客户时成功拦截，显式覆盖后成功；README 顶部警告和开关说明已补齐。
