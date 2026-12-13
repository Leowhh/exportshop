# ExportShop · 海外独立站商城接入方案

一套通用的海外独立站商城接入方案：给已有品牌独立站（任意技术栈）接入完整的跨境交易能力，并且不改变原站的视觉风格。

- **商城底座**：Medusa v2 + PostgreSQL + Redis，每个品牌一个独立实例，靠一份 `tenant.config.ts` 配置收款、税务、物流、通知、客服。
- **接入层**：`/api/commerce/*` 同源网关，支持 Next.js、Astro、Express、Node HTTP 等。
- **前端组件**：零全局样式污染的 React 组件和跨技术栈挂件，通过 `--es-*` CSS 变量继承宿主站风格。
- **AI 对接套件**：给客户方 AI 助手用的融合手册、Skill 和自动验收脚本。
- **演示站**：基于开源 `medusajs/nextjs-starter-medusa` 改造，用于测试和对外演示。

## 当前进度

6 个阶段共 24 个任务，已完成 8 个；Phase 2 已完成 3/5（T-201、T-202、T-204）。详见 [docs/PROGRESS.md](docs/PROGRESS.md)。

**当前实现边界**（避免把规划能力误认为已交付能力）：

- `commerce-core` 的幂等记录、锁、收发件箱和外部操作账本目前仍是内存参考实现；PostgreSQL v1 迁移、CLI、回滚和快照保护已在真实 PostgreSQL 16 验证，但尚未替换业务仓储，也未接入真实 Redis 锁和 `pg-boss` worker。
- `storefront-sdk` 默认仍使用内存演示引擎；`MedusaHttpUpstreamEngine` 已打通真实 Medusa 2.23.2 的目录、购物车、地址和配送。支付、订单完成/查询、账号、OAuth、退货、候补和询价仍显式返回 503，由后续任务实现。
- `storefront-kit` React 组件库和 `apps/commerce-demo` 已创建；`apps/demo-storefront`、跨栈 `embed` 和 AI 对接套件尚未创建，分别属于 T-205、T-301 ～ T-303。
- 所有 BFF 写路由已强制 `Idempotency-Key`，但默认协调器仍是内存实现；进程崩溃的 unknown-result 恢复和跨实例共享待持久化阶段解决。

## 快速开始

需要 Node.js ≥ 22、pnpm 10、Docker。

```powershell
pnpm install
pnpm run build
pnpm test
pnpm run provision:dry-run
```

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 多 AI 协作入口：阅读顺序、协作纪律、架构红线、常用命令 |
| [docs/PROGRESS.md](docs/PROGRESS.md) | 进度看板、可认领任务、决策台账、会话交接日志 |
| [docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md) | 六阶段 24 个任务的拆解、依赖和验收标准 |
| [PRD.md](PRD.md) | 产品需求文档 v2.1 |
| [commerce-platform-architecture.md](commerce-platform-architecture.md) | 技术与功能架构 v2.0 |
| [idempotency-design.md](idempotency-design.md) | 40 个幂等与并发场景的实现设计 v2.0 |

## 目录结构

```text
packages/tenant-config    租户配置模型、能力注册表、开通校验
packages/commerce-core    幂等、锁、状态机、收发件箱、核心业务与海外账号
packages/storefront-sdk   /api/commerce/* 同源网关、真实 Medusa HTTP 适配与框架适配器
packages/storefront-kit   零全局污染的 React 组件、Hooks 与同源 Client
tools/provision           租户开通 CLI
apps/commerce-demo        Medusa v2 演示后端与可重复种子
templates/tenant          新租户配置模板
tests/                    自动化测试
```

`apps/demo-storefront`、跨栈 `embed`、`packages/adapters/*` 和 `ai-integration/` 的后续交付规划见 [docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md)。
