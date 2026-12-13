# AGENTS.md · 多 AI 协作统一入口规范

> 本文件写给所有参与本项目的 AI 编程助手（Claude Code、Gemini、Codex、Cursor、Trae、Antigravity 等）和工程师。**每次新会话开始，先读完本文件再动代码。**

---

## 1. 项目一句话

**ExportShop**：一套通用的海外独立站商城接入方案。底座是 Medusa v2，按 `tenant.config.ts` 配置驱动，可以并入任意技术栈的品牌独立站，且不改变原站视觉风格。方案附带给客户方 AI 用的对接套件，以及一个基于开源前端改造的演示站。

本项目**不使用**任何三见间（`sanjian-web`）代码。根目录的 `sanjian-web-source.zip` 已被 `.gitignore` 忽略，请勿解压、引用或移植其中代码（决策 D-01）。

---

## 2. 进场阅读顺序（必读）

| 顺序 | 文件 | 读它是为了 |
| :-: | --- | --- |
| 1 | [AGENTS.md](AGENTS.md)（本文件） | 协作纪律、架构红线、常用命令 |
| 2 | [docs/PROGRESS.md](docs/PROGRESS.md) | 当前进度、谁在做什么、已拍板决策（D-xx）、上一轮交接日志 |
| 3 | [docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md) | 你要认领的任务（T-xxx）的归属目录、前置依赖和验收标准 |
| 4 | [PRD.md](PRD.md) | 需求细节（按任务查对应章节即可，不必通读） |
| 5 | [commerce-platform-architecture.md](commerce-platform-architecture.md)、[idempotency-design.md](idempotency-design.md) | 技术架构与 40 个幂等场景（I/P/O/N/A 编号）的实现规范 |

---

## 3. 任务协作五条纪律

1. **先看板，后动手**：确认任务状态是 `[ ]` 且前置依赖都已 `[x]`，才能认领。
2. **先锁任务**：认领后立刻把 [docs/PROGRESS.md](docs/PROGRESS.md) 里该任务改成 `[~]`，写明你的负责范围。
3. **只改归属目录**：只修改该任务在 [DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md) 中写明的目录。必须改公共包（`tenant-config`、`commerce-core`、`storefront-sdk`）的导出接口时，保持向后兼容并补测试，并在交接日志里注明。
4. **门禁全绿才结项**：
   ```powershell
   pnpm run build
   pnpm test
   ```
   编译 0 错误、已有测试 0 回归、新增测试通过，才能把任务改成 `[x]`。
5. **离场写交接**：在 [docs/PROGRESS.md](docs/PROGRESS.md) 第五节追加一条会话交接日志：做了哪些任务、改了哪些核心文件、跑了哪些验证命令、遗留问题和下一棒建议。同时更新第一节的里程碑完成数。

遇到需求不清、需要推翻已拍板决策（D-xx）、或需要新增顶层目录时：**停下来问项目负责人**，并把该任务标为 `[!]`，不要自行决定。

---

## 4. 架构红线（违反即返工）

| 编号 | 红线 | 依据 |
| --- | --- | --- |
| R-01 | 包依赖只能单向：`tenant-config` ← `commerce-core` ← `storefront-sdk` / `adapters`。禁止循环依赖。`tenant-config` 不依赖任何内部包。 | DEVELOPMENT-PLAN §1.2 |
| R-02 | `storefront-kit` 只能通过 HTTP 调用 `/api/commerce/*`，**禁止** import `commerce-core`、`@medusajs/*` 服务端包。 | D-06 |
| R-03 | 浏览器禁止直连 Medusa。密钥、Publishable Key 只在服务端。 | D-06 |
| R-04 | `storefront-kit` **禁止任何全局 CSS Reset**（含 Tailwind Preflight），禁止 `html` / `body` / `*` / 裸标签选择器。样式必须在 `@layer exportshop` 内、类名带 `.es-` 前缀，主题只通过 `--es-*` 变量暴露，字体默认 `inherit`。 | D-05 |
| R-05 | 所有写接口（POST / PATCH / DELETE）必须要求 `Idempotency-Key`。对外调用的幂等键只能由平台内部 ID 派生（见 `deriveExternalIdempotencyKey`），禁止用时间戳或随机数。 | idempotency-design §3 |
| R-06 | 状态变更必须走 `applyMonotonicTransition`（只进不退）；多资源加锁必须走 `BusinessLockManager.withLocks`（固定顺序 cart → order → payment → variant），并传 `ownerId`。 | idempotency-design §7、§8 |
| R-07 | 外部副作用（邮件、物流注册、客服同步、代发推送）必须写发件箱 `OutboxService`，禁止在业务流程中直接调用第三方。 | idempotency-design §6 |
| R-08 | 金额一律按主币单位存储，经 `normalizeMajorCurrencyAmount` 按币种小数位处理（`JPY` 0 位）。 | D-09 |
| R-09 | 对账发现的资金差异只能告警、生成待处理清单，**禁止自动改账、自动补扣或补退**。 | D-09 |
| R-10 | 未验证邮箱所有权的账号不得认领历史游客订单；`CN` 主体不得配置 `stripe` / `airwallex` 在线收单。 | D-04、D-08 |
| R-11 | 代码中不得出现任何具体客户/租户名称，租户差异只能来自 `tenant.config.ts` 和环境变量。 | 架构 §8.1 |

---

## 5. 工程约定

- **环境**：Node.js ≥ 22（当前 `v22.22.0`）、pnpm `10.12.1`、Docker（Postgres 16 + Redis 7，见 [docker-compose.yml](docker-compose.yml)）。
- **语言**：TypeScript `strict` + `noUncheckedIndexedAccess`，ESM（`"type": "module"`），包内相对导入必须写 `.js` 后缀。
- **测试**：Vitest，测试放在根 `tests/`，文件名 `*.test.ts`。涉及幂等场景的测试，用例名要带场景编号（如 `I-05`、`P-06`），便于追踪 40 场景覆盖率。
- **错误**：业务错误统一抛 `PlatformError`，错误码只能用 `PLATFORM_ERROR_CODES` 里的 14 个；需要新增错误码时先问负责人。
- **异步路由**：在 `storefront-sdk` 路由器的 `try/catch` 里返回异步结果时必须写 `return await ...`，否则 `PlatformError` 会漏过统一错误处理变成 500（Session 01 踩过的坑）。

### 常用命令

```powershell
pnpm install                 # 安装依赖（Windows 沙箱环境下需在沙箱外执行）
pnpm run build               # 编译全部工作区包
pnpm test                    # 运行全部自动化测试
pnpm run provision:dry-run   # 校验模板租户配置并输出开通计划
docker compose up -d         # 启动本地 Postgres + Redis（Phase 2 起需要）
```

### Windows 环境提示

- 终端是 PowerShell 5.1：不要用 `&&` 串联命令，用 `;`。
- pnpm 输出 `Issue while reading "C:\Users\Administrator\.npmrc". EPERM` 警告属于沙箱权限提示，不影响构建和测试，可忽略。

---

## 6. 当前代码现状须知（Session 03 复核）

Phase 1 的五个任务和 Phase 2 的 T-201、T-202、T-204 已完成，但必须清楚以下边界：

- `commerce-core` 的业务幂等记录、收发件箱、锁、外部操作账本仍是**内存参考实现**（`InMemory*` 类和 `Map` 存储）。PostgreSQL v1 迁移、版本表、CLI/回滚和订单快照保护已在真实 PostgreSQL 16 验证，但**尚未替换业务仓储**；`pg-boss` 只做了调度接口适配，尚未接入真实 worker，Redis 锁也未替换内存锁。
- `storefront-sdk` 默认仍使用内存演示引擎 `DemoAtelierUpstreamEngine`；`MedusaHttpUpstreamEngine` 已实现真实 Medusa 2.23.2 的目录、购物车、地址和配送，其他自定义能力按 [MEDUSA-CAPABILITIES.md](packages/storefront-sdk/MEDUSA-CAPABILITIES.md) 显式返回 503。
- 所有 BFF 写路由已强制 `Idempotency-Key` 并接入请求协调器，但默认协调器仍是内存实现；崩溃后的 unknown-result 恢复、跨实例共享和外部调用内部派生键仍需持久化阶段补齐。
- `packages/storefront-kit` 已提供 React 核心组件/Hooks；真实支付 Element、`embed`、`apps/demo-storefront` 和 AI 对接套件尚未实现。

后续任务替换实现时保持现有接口和已通过测试不变，并按 WBS 归属目录修改。
