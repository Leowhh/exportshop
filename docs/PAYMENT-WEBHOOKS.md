# 平台支付 Webhook 与事务邮件接入

> Session 04 / T-203 实现说明。本文描述**已经可测试的平台契约和本地组合方式**，不代表真实支付、Medusa 订单完成或生产队列已全部接通。

## 1. 当前已验证范围

- Stripe：原始请求体 HMAC-SHA256、`t` 时间窗口、多个 `v1` 签名、错误/篡改/过期签名拒绝。
- PayPal：必要传输头与时间校验、OAuth client credentials、调用官方 `verify-webhook-signature`；`FAILURE` 拒绝，不能只凭解码 JSON 通过。Checkout `purchase_units` 按币种精度精确汇总，超精度/非法总额/币种冲突会失败关闭；order ID 是幂等胜出引用，capture ID 仅用于退款。
- Webhook HTTP：请求体上限、`POST` 限制、未知/未配置 Provider 响应、`(provider,eventId)` Inbox 去重。
- 支付处理：成功事件复用 `CartCompletionOrchestrator.completeCartOnce`；重复支付不重复扣库存；缺 cart 快照或 PayPal 订单组关联未核实均 deferred；非目标事件 ignored；P-06 金额异常沿用人工复核或显式自动退款策略；退款外部键由内部引用派生。只有两个由签名 Webhook 直接证明的独立订单组才沿用 P-05 自动退款；经查询补齐的异组付款先进入人工复核。
- 邮件：`@exportshop/notification-email` 提供 en/zh 的 `order_placed`、`email_otp`、`refund_notification` 模板和 Resend/SendGrid HTTP Provider，可作为 `OutboxService.deliverMessage` 的 dispatcher。

尚未完成：

1. Medusa cart/payment 查询到 `CompleteCartState` 的真实 loader、库存 adapter 和退款 adapter。
2. 常驻 pg-boss worker、真实 PostgreSQL Inbox/Outbox/业务仓储与跨实例锁。
3. Stripe/PayPal 真实沙箱、公网 Webhook、真实退款和真实邮件投递。
4. Medusa 业务事件到邮件 Outbox 的自动触发。

因此，演示 Medusa 路由目前是**验签 + 收件**。事件进入内存 Inbox 后不会自动变成订单；未配置渠道返回 503。

## 2. HTTP 挂载

Medusa 演示应用已提供：

```text
POST /hooks/platform/stripe
POST /hooks/platform/paypal
```

`src/api/middlewares.ts` 为该路由启用 `preserveRawBody`。不要把 `req.body` 重新 `JSON.stringify` 后验签，也不要在前置中间件中消费原始请求流。

本地环境变量（只放在服务端 `.env`）：

```dotenv
STRIPE_WEBHOOK_SECRET=whsec_...
PAYPAL_WEBHOOK_ID=wh_...
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
# 沙箱：https://api-m.sandbox.paypal.com
PAYPAL_API_BASE_URL=https://api-m.sandbox.paypal.com
```

生产环境还需配置真实 PostgreSQL/Redis 与持久化队列。当前路由中的 `WebhookInboxService` 是内存单例，重启会丢失记录，不能用于生产。

## 3. 组合支付处理器

宿主提供真实查询和副作用 adapter 后，可组合：

```ts
import {
  BusinessLockManager,
  CartCompletionOrchestrator,
  ExternalOperationLedger,
  ImmutableOrderSnapshotStore,
  InMemoryQueueScheduler,
  OutboxService,
  PaymentWebhookProcessor,
  WebhookInboxService,
} from "@exportshop/commerce-core"

const queue = new InMemoryQueueScheduler()
const locks = new BusinessLockManager()
const outbox = new OutboxService(queue)
const external = new ExternalOperationLedger()
const completion = new CartCompletionOrchestrator(
  locks,
  new ImmutableOrderSnapshotStore(),
  outbox,
  external
)

const processor = new PaymentWebhookProcessor(completion, {
  // 必须从服务端 cart/payment 读取当前快照；不能信任 Webhook 金额。
  loadCart: async (cartId) => loadCompleteCartState(cartId),
  deductInventory: async (items) => inventoryAdapter.deduct(items),
  // 必须按渠道提供原路退款适配器；缺失时该渠道事件 deferred，不会借用另一渠道。
  refundAdapters: { stripe: stripeRefundAdapter, paypal: paypalRefundAdapter },
  // 兼容单渠道宿主也可只传 refundAdapter，但其 provider 必须与事件一致。
  p06Policy: "manual_review", // 或经业务确认的 "auto_refund"
  // 可选但生产 PayPal 必需：服务端查询并核验 capture→order→cart 关系。
  // 旧 Inbox 载荷即使带有非空 capture 分组值，也会重新查询；回显 capture ID、
  // cart 不匹配、verified !== true、查询失败或 null 均保持 deferred。
  // 查询补齐的异组付款若撞上已完成订单，只进入人工复核，不自动退款。
  resolvePayPalOrderId: async ({ captureId }) =>
    paypalLookup.verifyCaptureOrder(captureId),
  // 生产 Stripe 建议配置：charge.refund* 可能只有 ch_* 而没有 PaymentIntent。
  // 必须由服务端查询并返回经核验的 chargeId → paymentIntentId；不能信任元数据。
  resolveStripeCharge: async ({ chargeId }) =>
    stripeLookup.verifyChargePaymentIntent(chargeId),
})

const decision = await processor.processRecord(inboxRecord)
```

`loadCart` 返回 `null` 表示本地快照尚未就绪，处理器返回 `defer`。金额和币种会由 `completeCartOnce` 按币种小数位再次校验；Webhook 中的金额只用于事件归一化，不能直接作为退款或改账依据。Inbox 恢复时会校验所有 ID/ref、金额整数和布尔关系标记，畸形载荷不会进入成单。

胜出支付身份是 `(paymentProvider, paymentGroupRef)`，跨渠道相同字符串不会被当成同一笔。退款请求携带 `paymentProvider`，P-05/P-06 的稳定退款实体键也包含 provider。首次异常确定的退款记录 ID、金额、原因和退款目标由同一 cart/provider/payment group 的处置状态固定；即使该付款之后遇到另一笔订单先完成，原事件重试也不会从 P-06 键切换成 P-05 键。只有外部账本确认 `succeeded`、提交时没有新增外部退款/未决关系/冻结 hold 且当前调用仍允许自动退款，才记录 `auto_refunded`；可重试的 `unknown` 返回 `refund_pending` 并让 Inbox 退避，永久失败、无法安全重试或提交时出现审核 hold 则进入 `manual_review_queued`。即使此前已经 `auto_refunded`，同组后来出现的外部退款通知（包括缺少 cart 元数据、但已带可信 canonical group 的事件）仍会重新置为人工审核并保留退款目标列表，不会被提前返回吞掉。全局退款目标集合会参与后续 cart 合并与自动退款快速返回，charge/capture alias 迁移时也会合并到 canonical group。当前归一化尚未持久化独立渠道退款单 ID 及其与内部退款操作的归因，因此不能保证区分“自身退款的渠道回环”和“同组第二笔/部分退款”；保守做法是对未完成归因的后续通知进行人工核对，而不是自动宣称幂等忽略。`refund_pending` 的同一目标仍按既有稳定键查询/退避；新目标或 `auto_refunded` 后的信号转人工。

`auto_refunded`、`refund_pending` 和人工复核/失败处置都会阻止该付款后续通过其他事件扣库存或创建订单，库存恢复也不能绕过。支付组按 provider + 规范 group 全局唯一认领，同一 PaymentIntent/PayPal order 跨 cart 也不能创建第二单；Charge↔PaymentIntent、capture↔order 别名用于关联不同事件 ID。未核实的退款关系会写入 `getRelationshipReviews()`（允许 `cartId=null`）并持续 deferred；已知 cart 会先冻结成单，后续成功事件揭示关联时，此前观察到的退款会转为全局 stop-ship。外部退款通知本身只进入人工核对，不直接改账或宣称全额退款。

重试始终复用首次确定的退款幂等键，并在适配器支持时先查渠道；但 `unknown` 并不等于已确认未退款。没有可靠的渠道查询或幂等保证时必须保持人工核对，不能把“稳定键重试”描述为绝不重复退款的绝对保证。旧订单缺少胜出渠道字段时从 `snapshot.channelRef` 恢复；只有明确的 Stripe 旧记录按直接 Webhook 关系处理，旧 PayPal/未知来源的异组付款先人工复核。异常工单同样按 provider + payment ref + reason 隔离。

库存扣减在当前内存协调器中按 cart 记录 `in_flight`、`deducted` 或 `unknown`。适配器抛错后，Webhook 重试不会自动再扣，也不会先执行 P-06 自动退款；运维必须先核对真实库存，再 `await reconcileInventoryOperation({ cartId, provider, paymentRef, outcome: "deducted" | "not_deducted" })`。该异步接口只允许处理已进入 `unknown` 的操作；`in_flight` 或已 `deducted` 的记录会被拒绝，不能在扣减请求仍在途时删除。首次扣减 await 前后也会比较调用方原始购物车的完整内容 hash（商品、金额、币种、locale、邮箱、客户和地址）；若可变对象在等待期间被替换，会写 `CART_CHANGED_AFTER_INVENTORY_DEDUCTION` 并以 409 拒绝成单。该冲突同时形成 **provider + canonical payment group** 级对账阻断：之后换成另一 `cartId`、恢复原购物车内容或经同一支付组 Inbox 重放，都会在库存扣减和新订单快照之前失败关闭，并记录本次尝试的 cart；若该组已有订单则置 `manual_hold`，alias 合并阻断或订单迁入阻断组后也会立即复核并 hold。阻断按支付组隔离，不应误伤同车另一支付组。当前没有自动解除该冲突的公开接口，`reconcileInventoryOperation` 只处理 `unknown` 库存结果，不能用来清除购物车变更；解除必须等待后续人工对账/Admin 与持久仓储流程。订单快照从进入流程时的结构化克隆生成，避免旧支付金额配新商品/地址。该 hash 只覆盖已声明字段，不是数据库行版本或 Medusa 实时 cart 版本；宿主仍应在锁内重新读取持久化 cart。扣减成功但快照/Outbox 失败且内容未变化时，重试复用同一 cart 的订单身份和不可变快照，不再次扣库存。上述操作记录尚未写入 PostgreSQL，也没有传给 Medusa 库存适配器的稳定幂等键；生产实现必须补齐持久化唯一约束/查询与跨实例保护。

若退款关系在订单创建后才被可信 lookup 证实，已有订单保留且不可变快照不变，但 `platformStatus` 会置为 `manual_hold`，并产生 `LATE_REFUND_RELATIONSHIP` 异常和外部退款信号。可信绑定发现源 alias 与目标指向不同 canonical 组时保留原映射；即使迁移预检因任一组已占单而拒绝，也会先冻结源/目标已知订单并写 `PAYMENT_RELATIONSHIP_CONFLICT` 异常，alias 与订单归属不迁移。订单查询组件显示“Manual review — fulfillment on hold”。当前仓库没有独立物流履约子系统，因此该状态是给后续履约/Admin 的冻结依据，不代表已经调用真实物流商拦截，也不会自动退款。

已有 P-05/P-06 退款操作进入 `unknown/submitted/pending` 后，首次退款记录、目标、金额和稳定幂等键独立保留。即使同组后来出现外部退款信号，系统仍可用原键执行只读渠道查询，但 `allowExecute:false` 会阻止新的退款执行；未核实关系或退款意图冲突保持人工审核；若此前已有退款记录，可继续用首次稳定键只读查询核销，但即使渠道返回成功也不会自动改记为平台已核实的 `auto_refunded`，更不会再次 execute。多个不同退款 record 会保留在意图集合中并标记冲突。首次订单通知若在队列发布阶段失败，同组订单 replay 会确保原 `notification.order_placed` 消息重新调度，不重复创建消息。该补偿依赖当前进程的 Outbox/发布失败标记；订单与 Outbox 的 PostgreSQL 同事务提交、持久 worker 和跨实例恢复仍未实现，显式恢复的历史订单也不会凭空补发新订单邮件。

本地一次性调度可调用 `processOneDueWebhook` 或 `drainPaymentWebhookIds`。同一进程内，`processInboxRecord` 和 `deliverMessage` 会按记录 ID 加锁，并在获得锁后复核终态与 `nextRetryAt`，未到期的退避不会被等待者立即穿透；每次锁调用使用唯一 owner，提交前通过 `assertCurrent` 复核租约归属，过期后的旧执行者不能把新执行者的 `processed/sent` 改回退避状态。首次 Inbox 发布进行中时，重复接收会等待同一个发布 Promise。这里的 owner/`assertCurrent` 仅是进程内租约检查，不是数据库版本条件或跨实例 fencing。Inbox/Outbox 重试调度再次失败会保留进程内 `publishFailed` 标记，重复 Webhook 或订单 replay 可调用 `ensureScheduled` 按 `nextRetryAt` 补偿。这些锁、Promise 和标记都不是 PostgreSQL claim、fencing token 或跨实例互斥；本地调度仍不是定时 worker，也不提供跨实例 claim。Processor 的 processed/ignored/defer/异常出口都会尝试补偿相关订单通知；若处理与补偿同时失败，抛出的 `AggregateError` 保留两段错误消息，且 Inbox 不会把异常调用记为成功终态。

## 4. 邮件 Outbox

```ts
import { createEmailOutboxDispatcherFromEnv } from "@exportshop/notification-email"

const deliver = createEmailOutboxDispatcherFromEnv()
await outbox.deliverMessage(message, (msg) => deliver(msg))
```

支持：

```dotenv
EMAIL_PROVIDER=noop          # 仅本地记录，不联网、不真实送达
EMAIL_FROM=orders@example.com
EMAIL_DEFAULT_LOCALE=en
EMAIL_BRAND_NAME=ExportShop

# EMAIL_PROVIDER=resend 时
RESEND_API_KEY=...
RESEND_FROM=orders@example.com

# EMAIL_PROVIDER=sendgrid 时
SENDGRID_API_KEY=...
SENDGRID_FROM=orders@example.com
```

`noop` 使用 `RecordingEmailProvider`，Outbox 的 `sent` 只表示被本地测试 transport 接受。Resend 支持把稳定 Outbox 下游键作为 `Idempotency-Key`；SendGrid 适配器不虚构幂等 Header，仍依赖 Outbox 状态与后续持久化 claim 防重。

`refund_notification` 只是通知模板，不代表退款申请、审核或原路退款已经实现；这些属于 T-403。

## 5. 验证命令

```powershell
pnpm exec vitest run tests/payment-webhooks.test.ts tests/notification-email.test.ts
pnpm --filter @exportshop/commerce-core build
pnpm --filter @exportshop/notification-email build
pnpm --filter @exportshop/commerce-demo build
```

真实 Medusa 本地 HTTP 冒烟可使用测试专用 `STRIPE_WEBHOOK_SECRET` 自行计算 HMAC。不得把测试事件描述为 Stripe 沙箱事件，也不得把 200 收件响应描述为订单已完成。
