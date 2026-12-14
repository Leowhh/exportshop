# ExportShop · 海外独立站商城接入方案

一套通用的海外独立站商城接入方案：给已有品牌独立站（任意技术栈）接入完整的跨境交易能力，并且不改变原站的视觉风格。

- **商城底座**：Medusa v2 + PostgreSQL + Redis，每个品牌一个独立实例，靠一份 `tenant.config.ts` 配置收款、税务、物流、通知、客服。
- **接入层**：`/api/commerce/*` 同源网关，支持 Next.js、Astro、Express、Node HTTP 等。
- **前端组件**：零全局样式污染的 React 组件和跨技术栈挂件，通过 `--es-*` CSS 变量继承宿主站风格。
- **AI 对接套件**：给客户方 AI 助手用的融合手册、Skill 和自动验收脚本。
- **演示站**：基于开源 `medusajs/nextjs-starter-medusa` 改造，用于测试和对外演示。

## 当前进度

6 个阶段共 24 个任务，看板已完成 **22 个（91.7%）**：**Phase 1（5/5）、Phase 3（3/3）、Phase 4（3/3）、Phase 5（4/4）与 Phase 6（4/4：Airwallex、4PX/云途、海外仓 WMS、Avalara、大陆直签骨架、3 套跨国租户模板与 40 场景追踪矩阵）已全部完成**；仅余 Phase 2 中依赖真实第三方沙箱凭证/浏览器的 2 项外部终验（`T-203`、`T-205`）。详见 [docs/PROGRESS.md](docs/PROGRESS.md)。

**当前实现边界**（避免把规划能力误认为已交付能力）：

- `commerce-core` 已新增 `PgWebhookInboxRepository`、`PgOutboxRepository` 与 `PgBossWorkerRunner` 以及真实 PostgreSQL v1 迁移；演示路由与默认单测仍使用内存参考实现，尚未接通线上公网 Stripe/PayPal 沙箱凭证与跨实例 Redis 锁。
- `storefront-sdk` 默认使用内存演示引擎；`MedusaHttpUpstreamEngine` 已打通真实 Medusa 2.23.2 的目录、购物车、地址和配送。支付、订单完成/查询、账号、OAuth、退货、候补和询价仍显式返回 503，由后续任务实现。
- `storefront-kit` React 组件库、跨栈 `embed`、`apps/demo-storefront`、`packages/adapters/notification-email` 以及完整 `ai-integration/` AI 对接套件与黑盒验收脚本均已交付。
- 支付 Webhook 已具备 Stripe/PayPal 验签、归一化、收件、处理协调、Medusa 薄路由、Medusa 购物车/退款端口与 `order.placed` 邮件订阅；真实公网渠道沙箱与真实发信需配置生产/沙箱密钥验证。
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
| [docs/PAYMENT-WEBHOOKS.md](docs/PAYMENT-WEBHOOKS.md) | 支付验签、成单组合、邮件 Outbox 与当前未接通边界 |
| [ai-integration/AI-INTEGRATION-PLAYBOOK.md](ai-integration/AI-INTEGRATION-PLAYBOOK.md) | 给客户方 AI 用的五步零侵入独立站融合手册 |
| [ai-integration/skills/exportshop-integrate/SKILL.md](ai-integration/skills/exportshop-integrate/SKILL.md) | 可移植 Agent Skill（附 API 契约、12 变量令牌与各框架片段） |

## 目录结构

```text
packages/tenant-config    租户配置模型、能力注册表、开通校验
packages/commerce-core    幂等、锁、状态机、PG 收发件箱仓储、pg-boss Worker、支付端口与海外账号
packages/storefront-sdk   /api/commerce/* 同源网关、真实 Medusa HTTP 适配与框架适配器
packages/storefront-kit   React 组件、Hooks、同源 Client 与跨栈 embed
packages/adapters/        10 个可插拔适配器（邮件、代发、轨迹、询价、Chatwoot、Airwallex、4PX/云途、WMS、Avalara、大陆直签）
ai-integration/           AI 对接五步手册、可移植 Skill、黑盒验收脚本与静态品牌站示例
tools/provision           租户开通 CLI
apps/commerce-demo        Medusa v2 演示后端、Webhook 薄路由、order.placed 订阅与可重复种子
apps/demo-storefront      Next.js 双市场演示站与三套主题
templates/tenant          新租户配置模板
tests/                    自动化测试
```

跨栈接入见 [storefront-kit README](packages/storefront-kit/README.md#cross-stack-embed-static-html-vue-astro)，演示站启动与限制见 [demo-storefront README](apps/demo-storefront/README.md)，独立站 AI 融合验收可运行 `pnpm run verify:integration`。
