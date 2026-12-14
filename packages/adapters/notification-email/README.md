# @exportshop/notification-email

ExportShop T-203 的**服务端事务邮件模板与 HTTP Provider 适配包**。仅应在服务端 worker、BFF 或其他可信运行时中使用；不要把 API key、本包或邮件渲染逻辑暴露到浏览器。

## 当前验证边界

- 自动化测试只使用注入的 mock `fetch` 和内存 `RecordingEmailProvider`，**没有进行真实 Resend/SendGrid 网络请求，也没有发送任何真实邮件**。
- `RecordingEmailProvider` 只把邮件记录在内存中。此时 Outbox 的 `sent` 表示“测试传输已记录”，**不表示邮件已送达或被真实邮件服务商接受**。
- `refund_notification` 只渲染调用方显式提供的退款记录字段。当前 `commerce-core` 尚未产生该主题的通知记录；**本包没有实现退款创建、退款审核、原路退回、退款状态同步或 T-403 退款流程**；模板存在不代表这些能力已经完成。
- 这里提供的是可交给 `OutboxService.deliverMessage` 的 dispatcher，不包含真实 pg-boss worker、调度器或 PostgreSQL 仓储。

## 安装与依赖

本包运行时只使用 Web Standard `fetch`、`Response` 和 `Intl`，**不需要 Resend/SendGrid SDK，也没有第三方运行时依赖**。

消费方应用在自己的 `package.json` 中声明 workspace 依赖即可：

```json
{
  "dependencies": {
    "@exportshop/notification-email": "workspace:*"
  }
}
```

如果同一应用需要直接创建 `OutboxService`，还应已有 `@exportshop/commerce-core`。本包只定义 Outbox 消息的结构子集，运行时不 import `commerce-core`，因此不会形成反向依赖。新增 workspace 包后由主会话统一执行 `pnpm install` 更新链接和锁文件；本任务不修改根 `package.json` 或 `pnpm-lock.yaml`。

## 模板

支持三个主题：

| 内部 theme | Outbox topic |
| --- | --- |
| `order_placed` | `notification.order_placed` |
| `email_otp` | `notification.email_otp` |
| `refund_notification` | `notification.refund_notification` |

`en`、`zh` 均提供主题、HTML 和纯文本 alternative。缺失、空字符串或不支持的 locale 回退到 `en`；`zh`、`zh-CN` 等以 `zh` 开头的值使用中文。也可通过 `defaultLocale` 为缺少 `payload.locale` 的消息指定默认语言。

HTML 中所有动态字段均经过转义。订单号、退款号、状态、用途等单行字段还会拒绝 CR/LF，避免邮件头注入。纯文本正文独立生成，不是把 HTML 直接当作 text 使用。

金额按**主币单位**传入，例如 `129.99`，不是最小货币单位 `12999`；`currencyCode` 应为三位 ISO 代码。

```ts
import { renderEmail } from "@exportshop/notification-email"

const order = renderEmail(
  "order_placed",
  {
    email: "buyer@example.com",
    locale: "zh-CN",
    orderId: "ord_123",
    totalAmount: 129.99,
    currencyCode: "USD",
    // 可选：customerName
  },
  { brandName: "Example Store" }
)

const otp = renderEmail("email_otp", {
  email: "buyer@example.com",
  locale: "en",
  purpose: "login", // 也支持 guest_order_lookup；其他字符串按原值显示
  code: "483920",
  expiresInMinutes: 10,
  // guest_order_lookup 可附 orderId
})

const refund = renderEmail("refund_notification", {
  email: "buyer@example.com",
  locale: "en",
  refundId: "ref_123",
  orderId: "ord_123",
  amount: 20,
  currencyCode: "USD",
  status: "processing",
  // 可选：statusLabel（例如已本地化的“处理中”）、reason
})
```

`renderEmail` 会校验必填字段。未知 theme、无效邮箱、非法金额/币种或含换行的单行标识会抛错，不会把无效内容交给 Provider。

## Outbox 投递

```ts
import { OutboxService } from "@exportshop/commerce-core"
import {
  createEmailOutboxDispatcher,
  ResendEmailProvider,
} from "@exportshop/notification-email"

const outbox = new OutboxService()
const provider = new ResendEmailProvider({
  apiKey: process.env.RESEND_API_KEY!,
  from: "orders@example.com",
})

const dispatcher = createEmailOutboxDispatcher({
  provider,
  // 可选：defaultLocale: "en", brandName: "Example Store",
  // 可选：render: async (theme, payload, options) => { ... }
})

const { message } = await outbox.enqueue({
  topic: "notification.order_placed",
  dedupeKey: "order_placed:ord_123:zh",
  payload: {
    email: "buyer@example.com",
    locale: "zh",
    orderId: "ord_123",
    totalAmount: 129.99,
    currencyCode: "USD",
  },
})

const result = await outbox.deliverMessage(message.id, dispatcher)
// provider 接受成功后为 sent；抛错后由 OutboxService 记录失败并安排重试。
```

`createEmailOutboxDispatcher` 支持：

- `provider`：单个 Provider；
- `providers`：Provider 数组、名称到 Provider 的记录，或单个 Provider；
- `providerName`：存在多个 Provider 时显式选择；
- `render` / `renderer`：覆盖默认渲染器；
- `defaultLocale`、`brandName`、`onAccepted`。

配置多个 Provider 时不会自动故障切换。原因是请求超时后无法确定首个 Provider 是否已经接受邮件，自动换渠道可能造成重复发送。未知 Outbox topic、配置缺失、渲染失败或 Provider 非 2xx/网络错误都会向 `OutboxService` 抛出；只有 Provider 返回 2xx 才正常完成并由 Outbox 标记 `sent`。

### 幂等边界

`OutboxService` 的 `(topic, dedupeKey)` 唯一约束负责防止同一业务事件重复入队；`deliverMessage` 在重试时传入稳定的 Outbox 消息 ID 作为 `downstreamIdempotencyKey`。

- **Resend**：该值作为 `Idempotency-Key` HTTP 头发送（官方文档：<https://resend.com/docs/dashboard/emails/idempotency-keys>）。
- **SendGrid**：当前适配不发送虚构的幂等头，也不声称 `mail/send` 支持该机制。Outbox 消息 ID 会进入 Provider 调用上下文，`onAccepted` 可将该值用于内部安全遥测，但它不会作为 SendGrid 幂等保证发送。
- Outbox 去重和 Resend 幂等头都不能被解释为所有故障下绝对“只收到一封”。尤其是 SendGrid 超时或连接中断，结果可能未知；重试仍可能重复，需要运营侧结合 Provider 事件与客服流程处理。

## Provider 与环境变量

两个 Provider 均可注入 `fetch`、`apiBaseUrl` 和密钥：

```ts
const resend = new ResendEmailProvider({
  apiKey: "server-only-key",
  from: "Example Store <orders@example.com>",
  apiBaseUrl: "https://api.resend.com", // 默认值；测试可指向 mock
  fetch: fetchImpl, // 可选
})

const sendgrid = new SendGridEmailProvider({
  apiKey: "server-only-key",
  from: "orders@example.com",
  apiBaseUrl: "https://api.sendgrid.com", // 也可传以 /v3 结尾的 mock base
  fetch: fetchImpl,
})
```

也可从环境变量创建：

```ts
import { createEmailOutboxDispatcherFromEnv } from "@exportshop/notification-email"

const dispatcher = createEmailOutboxDispatcherFromEnv()
```

| 变量 | 说明 |
| --- | --- |
| `EMAIL_PROVIDER` | `resend` 或 `sendgrid`。省略时，仅在恰好配置一个 API key 时自动选择；两个都配置或都未配置会明确抛错。 |
| `RESEND_API_KEY` | Resend 服务端密钥。 |
| `SENDGRID_API_KEY` | SendGrid 服务端密钥。 |
| `EMAIL_FROM` | 共享发件人，可为 `orders@example.com` 或 `Name <orders@example.com>`。 |
| `RESEND_FROM` / `SENDGRID_FROM` | 对应渠道的发件人覆盖；未设置时使用 `EMAIL_FROM`。 |
| `EMAIL_FROM_NAME` | 共享发件人显示名；`RESEND_FROM_NAME` / `SENDGRID_FROM_NAME` 可分别覆盖。 |
| `EMAIL_REPLY_TO` | 可选回复地址，必须是单个邮箱地址。 |
| `EMAIL_BRAND_NAME` | HTML 顶部显示的商店/品牌名；默认按 locale 使用 `Store` / `商店`。 |
| `EMAIL_DEFAULT_LOCALE` | payload 缺少 `locale` 时的默认值；不支持的值回退 `en`。 |
| `RESEND_API_BASE_URL` | 可选 Resend API origin，默认 `https://api.resend.com`。 |
| `SENDGRID_API_BASE_URL` | 可选 SendGrid API origin 或 `/v3` 根地址，默认 `https://api.sendgrid.com`。 |

不要使用 `NEXT_PUBLIC_` 前缀保存这些变量，也不要把密钥写入客户端 bundle。Provider 错误只包含渠道名、HTTP 状态和可重试标记，不回显响应正文、原始网络异常或 API key；调用方仍应避免自行记录请求 headers、完整邮件正文或 OTP。

## 本地/测试 transport

```ts
import {
  createEmailOutboxDispatcher,
  RecordingEmailProvider,
} from "@exportshop/notification-email"

const transport = new RecordingEmailProvider()
const dispatcher = createEmailOutboxDispatcher({ providers: transport })
await outbox.deliverMessage(messageId, dispatcher)

console.log(transport.messages) // 仅测试断言/本地查看，不代表真实投递
```

## 验证

在仓库根目录运行：

```powershell
pnpm exec vitest run tests/notification-email.test.ts
pnpm --filter @exportshop/notification-email build
```

测试覆盖六个 locale × theme 组合、HTML 转义、locale 回退、配置失败、Resend/SendGrid mock endpoint/auth/body/错误，以及真实 `OutboxService` 的 dedupe、成功 sent、失败 pending/退避和再次投递。测试不需要真实凭据或网络。
