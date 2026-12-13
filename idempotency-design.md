# 跨境商城底座 · 幂等与并发实现设计

> 摘要：《技术与功能架构》第 13 节的实现设计。定义组件归属、数据表、请求幂等中间件、回调收件箱、对外操作记录、发件箱、业务锁、状态迁移、数据保留、监控与测试，并给出 40 个场景到机制的对照。按章节查，不必整份读。

更新：2026-12-13 · 状态：**v2.0 正式版** · 上级文档：[commerce-platform-architecture.md](commerce-platform-architecture.md) 第 13 节

---

## 1. 组件与归属

| 组件 | 位置 | 作用 | 覆盖场景 |
| --- | --- | --- | --- |
| 请求幂等中间件 | commerce-core（Medusa 中间件） | 写接口按 `Idempotency-Key` 去重、回放首次结果 | I-01～I-11、A-01 |
| 回调收件箱 `webhook_inbox` | commerce-core（`pg-boss` 异步调度） | 回调先落库、去重，再交由 `pg-boss` 异步退避消费 | P-01～P-09 |
| 对外操作记录 `external_operation` | commerce-core + 各适配器 | 对第三方的每次写操作都有本地记录和固定幂等键，超时后先查再重试 | O-01～O-08 |
| 发件箱 `outbox_message` | commerce-core（`pg-boss` 异步调度） | 外部副作用与业务变更解耦，确保"提交了就一定发出" | N-03、O-06 |
| 业务锁 | commerce-core（Medusa locking + Redis） | 购物车、订单、支付、规格、任务串行化 | I-02、P-03、P-04、N-04、N-06 |
| 状态迁移助手 | commerce-core | 条件更新，只能前进；带版本号的乐观锁 | P-02、N-05、N-07、A-02 |
| 唯一约束 | 各模块数据表 | 数据库层兜底 | 全部 |
| 对账任务 | commerce-core（定时任务） | 发现多扣、漏单、漏退 | 13.4 兜底 |

**接入层（storefront-sdk）不保存幂等状态**：它只校验写请求是否带 `Idempotency-Key`，没带就返回 `IDEMPOTENCY_KEY_REQUIRED`；带了就原样转发给 Medusa。所有幂等状态集中在租户数据库里，避免官网服务端多实例之间状态不一致。

**回调发往 Medusa 上的平台回调路由**：支付和物流回调走服务端到服务端，打到平台自定义的 `/hooks/platform/{provider}`，不经过官网接入层，也不使用 Medusa 内置的 `/hooks/payment/...`（原因见 14.5）。

---

## 2. 数据表

以 PostgreSQL 表达，实现时用 Medusa 自定义模块的数据模型定义。每个租户独立数据库，表内不需要租户字段。

### 2.1 idempotency_record（请求幂等）

```sql
CREATE TABLE idempotency_record (
  id            text PRIMARY KEY,
  scope         text NOT NULL,          -- 'store:cart.line_item.add'、'admin:order.fulfill' 等
  key           text NOT NULL,          -- 客户端提供的 Idempotency-Key
  subject       text NOT NULL,          -- 购物车 ID / 客户 ID / 后台用户 ID，防止跨主体撞键
  request_hash  text NOT NULL,          -- sha256(方法 + 路径 + 规范化请求体)
  status        text NOT NULL,          -- processing | completed | failed_retryable
  response_code int,
  response_body jsonb,
  locked_until  timestamptz,            -- processing 的租约到期时间
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  UNIQUE (scope, subject, key)
);
CREATE INDEX ON idempotency_record (expires_at);
```

### 2.2 webhook_inbox（回调收件箱）

```sql
CREATE TABLE webhook_inbox (
  id            text PRIMARY KEY,
  provider      text NOT NULL,          -- 'stripe'、'paypal'、'4px' …
  event_id      text NOT NULL,          -- 服务商的事件 ID；没有事件 ID 时用规范化载荷的哈希
  event_type    text NOT NULL,
  resource_ref  text,                   -- 服务商的支付 / 退款 / 运单 ID，用于按资源串行处理
  payload       jsonb NOT NULL,
  status        text NOT NULL,          -- received | processed | deferred | ignored | dead
  attempts      int  NOT NULL DEFAULT 0,
  next_retry_at timestamptz,
  last_error    text,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  UNIQUE (provider, event_id)
);
CREATE INDEX ON webhook_inbox (status, next_retry_at);
```

### 2.3 external_operation（对外操作）

```sql
CREATE TABLE external_operation (
  id              text PRIMARY KEY,
  provider        text NOT NULL,
  op_type         text NOT NULL,        -- payment.capture | payment.refund | payment.cancel
                                        -- shipment.create | shipment.cancel | tracking.register
                                        -- dropship.push | support.contact.upsert …
  entity_type     text NOT NULL,        -- payment | refund | package | customer …
  entity_id       text NOT NULL,
  idempotency_key text NOT NULL,        -- 派生规则见 3.4；重试时不变
  request         jsonb NOT NULL,
  status          text NOT NULL,        -- pending | submitted | succeeded | failed | unknown
  provider_ref    text,                 -- 服务商返回的 ID（退款 ID、运单号…）
  attempts        int  NOT NULL DEFAULT 0,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, idempotency_key)
);
CREATE INDEX ON external_operation (status, updated_at);
```

### 2.4 outbox_message（发件箱）

```sql
CREATE TABLE outbox_message (
  id            text PRIMARY KEY,       -- 同时作为下游幂等键
  topic         text NOT NULL,          -- notification.order_placed | tracking.register | support.sync …
  dedupe_key    text NOT NULL,          -- 业务去重键，如 'order_placed:order_123:en'
  payload       jsonb NOT NULL,
  status        text NOT NULL,          -- pending | sending | sent | dead
  attempts      int  NOT NULL DEFAULT 0,
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  UNIQUE (topic, dedupe_key)
);
CREATE INDEX ON outbox_message (status, next_retry_at);
```

### 2.5 业务表上的约束

| 表 | 约束 | 场景 |
| --- | --- | --- |
| `waitlist_entry` | `UNIQUE (variant_id, email)` | I-07 |
| `waitlist_entry` | `status` 只允许 `pending → notified` | N-07 |
| `inquiry_lead` | `dedupe_key = hash(联系方式, variant_id, 时间窗口序号)`，`UNIQUE (dedupe_key)` | I-06 |
| 退货申请 | 同一行项目最多一条未完结的申请（部分唯一索引 `WHERE status NOT IN ('completed','canceled')`） | I-05 |
| 平台支付记录 | `UNIQUE (provider, provider_payment_id)` | P-05 |
| 平台退款记录 | `UNIQUE (provider, provider_refund_id)` | P-07 |
| 争议记录 | `UNIQUE (provider, dispute_id)` | P-08 |
| 通知日志 | 由发件箱的 `UNIQUE (topic, dedupe_key)` 保证 | O-06 |
| 订单快照 | 写入后只读（应用层禁止更新 + 触发器拒绝 UPDATE） | N-08 |
| 可变业务实体 | 增加 `version int` 列 | A-02 |

---

## 3. 请求幂等中间件

### 3.1 适用范围

所有会改数据的 Store 和 Admin 接口：POST、PATCH、DELETE。GET 天然幂等，不处理。登录接口不做回放（避免缓存令牌），只做限流。

### 3.2 处理流程

```
收到写请求
├─ 没有 Idempotency-Key → 400 IDEMPOTENCY_KEY_REQUIRED
├─ 计算 request_hash；subject = 购物车 ID / 客户 ID / 后台用户 ID
├─ INSERT idempotency_record (status=processing, locked_until=now()+30s)
│    ON CONFLICT (scope, subject, key) DO NOTHING
├─ 插入成功 → 执行业务
│    ├─ 成功或业务错误(4xx) → status=completed，保存响应，返回
│    └─ 系统错误(5xx)或超时 → status=failed_retryable，不保存响应，返回错误
└─ 插入冲突 → 读出已有记录
     ├─ request_hash 不同 → 422 IDEMPOTENCY_CONFLICT
     ├─ completed → 原样回放保存的响应（加响应头 Idempotent-Replayed: true）
     ├─ processing 且租约未到期 → 409 REQUEST_IN_PROGRESS（前端稍后重试或轮询）
     └─ processing 租约已过期，或 failed_retryable
          → 条件更新抢占（WHERE status=... AND locked_until < now()），抢到就重新执行
```

**为什么 5xx 不保存响应**：系统错误通常是暂时的，允许客户端用同一个键重试。真正防止重复副作用靠的是下游机制（业务锁、状态迁移、对外操作记录），中间件只负责挡住"同一动作的重复请求"。

### 3.3 规范化与有效期

- `request_hash`：请求体按键排序后序列化，去掉空白；不包含请求头和 Cookie。
- 有效期：Store 接口 24 小时，Admin 接口 24 小时；提交订单类 72 小时（覆盖买家隔天刷新的情况）。
- 前端约定：**每次用户动作生成一个新 UUID**；同一动作的自动重试复用这个 UUID；用户修改内容后再提交，必须换新键。storefront-kit 组件内置这条约定。

### 3.4 对外幂等键的派生

| 操作 | 幂等键 |
| --- | --- |
| 扣款 | `capture:{平台支付记录ID}` |
| 退款 | `refund:{平台退款记录ID}`（退款记录先在本地建好，再提交） |
| 取消支付 | `cancel:{平台支付记录ID}` |
| 物流下单 | `ship:{包裹ID}`，同时作为服务商的客户参考号 |
| 取消物流单 | `ship-cancel:{包裹ID}` |
| 跟踪注册 | `track:{承运商}:{运单号}` |
| 代发推送 | `dropship:{包裹ID}` |
| 客服联系人同步 | `contact:{平台客户ID}` |

键里只用平台内部 ID，不含时间戳或随机数，保证重试时不变。

---

## 4. 回调收件箱

### 4.1 接收（同步，尽快返回）

```
POST /hooks/{provider}
├─ 验签失败 → 401，不入库
├─ 解析出 event_id、event_type、resource_ref
├─ INSERT webhook_inbox ON CONFLICT (provider, event_id) DO NOTHING
└─ 不管是否重复都返回 2xx（重复事件已入库，告诉服务商不用再投）
```

接收端只做验签和入库，不在请求里处理业务，避免服务商因处理超时而重投。

### 4.2 处理（基于 `pg-boss` 异步调度）

- 底层异步消费队列引入运行在租户同一 PostgreSQL 上的开源任务队列 **`pg-boss`**（备选 `graphile-worker`）：回调入库 `webhook_inbox` 的同一事务内投递一条去重队列任务（`singletonKey = provider:event_id`），由 `pg-boss` 原生的 `FOR UPDATE SKIP LOCKED` 机制保证多实例安全并发领取，无需手写 SQL 轮询调度器。
- **按资源串行**：处理器执行前对 `resource_ref` 所属的平台购物车或支付记录加业务锁，同一笔支付的事件不会并行处理。
- **乱序处理**：状态迁移不合法时（例如收到退款事件，但本地还没有扣款记录），先主动向服务商查单补齐前置状态；还补不齐就标为 `deferred` 并抛出可重试异常交由 `pg-boss` 按退避策略重调。
- **找不到对应记录**（P-09）：同样标为 `deferred`，不丢弃。
- **退避与死信**：通过队列退避策略按 1 分钟、5 分钟、30 分钟、2 小时、6 小时（之后每 6 小时一次）重试；超过 48 小时还处理不了就由死信处理器将 `webhook_inbox.status` 标为 `dead` 并告警。
- 与本地状态无关的事件类型（服务商的其他通知）标为 `ignored`。

### 4.3 完成订单的唯一入口

回调处理、买家跳回页面、定时查单补偿三条路径，都调用同一个平台工作流 `completeCartOnce(cartId, paymentRef)`。它把 Medusa 的 `completeCartWorkflow` 作为嵌套工作流运行（`runAsStep`）。

**嵌套运行时，内层的 `acquireLockStep` 不生效**，所以外层必须自己用同一个键（购物车 ID）加锁和释放（见 14.1、14.3）：

```
加锁 cart:{cartId}
├─ 购物车已完成 → 返回已有订单（如果这笔支付不是生成订单的那笔 → 进入 P-05 退款）
├─ 金额与支付金额快照不符 → 进入"已付款待处理"（P-06）
├─ 库存不足或商品已下架 → 进入"已付款待处理"（P-06）
└─ 调用 Medusa 的完成购物车工作流 → 生成订单 → 写订单快照 → 写发件箱（确认邮件等）
释放锁
```

**默认行为跟随 Medusa**：`completeCartWorkflow` 一旦在授权或扣款之后失败，补偿会自动撤销支付：已授权未扣款的取消，已扣款的退款；如果另一次并发完成已经为同一购物车下了单，就跳过退款（见 14.3）。所以 P-06 默认由 Medusa 自动退款，平台只记录一条"已付款未成单"事件并通知运营。租户可以配置成"转人工"，此时要在外层工作流的 `validate` 钩子里提前拦截，而不是关掉 Medusa 的补偿。

---

## 5. 对外操作记录

### 5.1 适配器接口

```ts
interface ExternalOperationAdapter<Req, Res> {
  capabilities: {
    idempotencyKey: boolean   // 服务商是否支持幂等键
    lookup: boolean           // 能否按平台参考号或幂等键查询结果
  }
  execute(req: Req, ctx: { idempotencyKey: string }): Promise<Res>
  lookup?(ctx: { idempotencyKey: string; providerRef?: string }): Promise<Res | null>
  isAlreadyDone?(err: unknown): boolean   // 比如"已取消"、"已退款"这类错误视为成功
}
```

### 5.2 执行流程

```
runExternal(op)
├─ 按 (provider, idempotency_key) 读取或创建记录（status=pending）
├─ 已是 succeeded → 直接返回 provider_ref
├─ 是 unknown 且支持 lookup → 先查询
│    ├─ 查到结果 → succeeded，返回
│    └─ 查不到 → 当作没提交，继续往下
├─ status=submitted，attempts+1，调用 execute（带幂等键）
│    ├─ 成功 → succeeded，保存 provider_ref
│    ├─ 明确失败（4xx、业务拒绝）→ failed
│    ├─ isAlreadyDone → succeeded
│    └─ 超时或 5xx → unknown，按退避重试
└─ unknown 且既不支持幂等键也不支持 lookup → 不自动重试，转人工并告警
```

开通校验读取 `capabilities`：资金类操作（扣款、退款）所用的适配器必须至少支持其中一项，否则拒绝开通。

服务商的幂等请求头（例如 Stripe 的 `Idempotency-Key`、PayPal 的 `PayPal-Request-Id`）和键的保留时长，以接入时的官方文档为准。重试窗口必须短于服务商的键保留时长；超出窗口后只能先查再决定。

---

## 6. 发件箱

### 6.1 写入

外部副作用（发邮件、注册物流跟踪、同步客服、推送代发、到货通知）一律不在业务流程里直接调用，而是写一条 `outbox_message`。

Medusa 的模块之间相互隔离，跨模块的功能由工作流串起来，靠补偿保证一致，文档没有提供跨模块共享数据库事务的方式（见 14.6）。所以写发件箱是业务工作流里紧跟业务步骤的一个步骤，并带补偿：后续步骤失败回滚时，补偿步骤把这条消息标为作废。即使出现"业务已提交、发件箱没写"的极端情况，也由对账任务（第 10 节）发现。平台自己的四张表放在同一个 commerce-core 模块里，模块内部的多表写入可以用 `@InjectTransactionManager` 放进同一个事务。

### 6.2 投递（基于 `pg-boss` 异步调度）

- 投递调度同样复用租户 PostgreSQL 上的 **`pg-boss`**（备选 `graphile-worker`）：写入 `outbox_message` 的同一模块事务内向 `pg-boss` 入队（以 `topic:dedupe_key` 作 `singletonKey`），由 `pg-boss` 底层 `FOR UPDATE SKIP LOCKED` 并发领取并将记录置为 `sending`，按 topic 交给对应处理器，免去手写轮询与锁续期逻辑。
- 处理器调用下游时用 `outbox_message.id` 作幂等键；需要调第三方写操作的，走第 5 节的对外操作。
- 成功 → `sent`；失败 → 由 `pg-boss` 按退避策略重投；超过最大重试次数进入队列死信回调 → 更新 `outbox_message.status = 'dead'` 并告警。
- 进程崩溃或执行超过 5 分钟未完成的任务，由 `pg-boss` 的任务过期（`expireInSeconds = 300`）机制自动回收重投。下游有幂等保护，所以重复投递安全。

`UNIQUE (topic, dedupe_key)` 保证同一件事只入队一次。比如订单确认邮件的 `dedupe_key = order_placed:{orderId}:{locale}`。

---

## 7. 业务锁

基于 Medusa 的 locking 模块（生产环境强制使用 `@medusajs/locking-redis` 实现）。工作流里用 `acquireLockStep` / `releaseLockStep`，步骤里用 locking 服务的 `acquire` / `release`。平台封装一层：

```ts
withLocks(keys: string[], fn, { ttlMs = 15000, waitMs = 3000 })
```

| 锁键 | 用途 |
| --- | --- |
| `cart:{id}` | 改购物车、创建支付会话、完成订单、超时释放 |
| `order:{id}` | 发货、取消、退货、退款 |
| `payment:{id}` | 扣款、退款、处理支付事件 |
| `variant:{id}` | 库存预留与释放（按规格 ID 排序后依次加锁） |
| `job:{name}` | 定时任务独占（N-04） |
| `script:{name}` | 开通、种子、导入脚本独占（N-09） |

- **固定加锁顺序**：cart → order → payment → variant，同类按 ID 排序，避免死锁。
- **等不到锁**：Store 接口返回 `REQUEST_IN_PROGRESS`；后台任务稍后重试。
- **锁过期的保护**：锁可能在操作中途过期，所以锁不是唯一保障；真正落库时还要经过状态迁移的条件更新和唯一约束，即使两个进程都以为自己持有锁，也只有一个能写成功。
- **必须传 `ownerId`**：不传时锁没有所有者，锁过期后被别的执行拿到，第一个执行的 `releaseLockStep` 会把别人的锁释放掉。平台统一用工作流的 transactionId 作 `ownerId`。
- **同一次执行里不要混用**：不能既在工作流层用 `acquireLockStep`，又在它的某个步骤里用 locking 服务加锁，官方文档明确说会导致死锁。平台规定：工作流一律在工作流层加锁。
- **嵌套工作流**：被 `runAsStep` 调用的工作流，其 `acquireLockStep` 不会真正加锁，由外层负责（见 4.3）。
- **等待**：Redis 实现默认最多等 5 秒，按指数退避重试；`acquireLockStep` 可以单独设置 `timeout` 和 `ttl`。
- **生产必须用 Redis 实现**：默认的内存实现只在单进程内有效。

---

## 8. 状态迁移

### 8.1 助手

```ts
transition(entity, id, { from: Status[], to: Status, expectVersion?: number })
// UPDATE ... SET status = :to, version = version + 1
//  WHERE id = :id AND status = ANY(:from) [AND version = :expectVersion]
// 影响 0 行 → 迁移不合法或已被别人改过
```

- **已经是目标状态**：视为成功（幂等），不报错。
- **从不允许的状态迁移**：返回错误，调用方决定是查单补齐、延后重试还是告警。
- **后台编辑**（A-02）：前端带上读到的 `version`，不一致返回"数据已被修改，请刷新"。

### 8.2 需要定义的状态机

支付记录、平台订单附加状态（含"已付款待处理"）、包裹、退货申请、退款记录、候补登记、询价线索、数据导出与删除请求。每个状态机的状态和允许的迁移单独成文（下一份文档）。

---

## 9. 数据保留与清理

| 数据 | 保留 | 清理方式 |
| --- | --- | --- |
| `idempotency_record` | 到 `expires_at`（24–72 小时） | 每小时删除过期记录 |
| `webhook_inbox` | `processed`、`ignored` 保留 90 天；`dead` 处理完前不删 | 每日清理 |
| `external_operation` | 资金类永久保留；其他 180 天 | 每日清理非资金类 |
| `outbox_message` | `sent` 保留 30 天；`dead` 处理完前不删 | 每日清理 |

`webhook_inbox` 的保留期必须长于各服务商的最长重投窗口，否则过期后的重投会被当成新事件。各服务商的窗口在接入时确认，平台取最大值再加余量。

---

## 10. 对账任务

| 对账 | 频率 | 发现什么 |
| --- | --- | --- |
| 支付对账 | 每日 | 服务商有成功扣款但平台没有订单（漏单）；同一购物车多笔成功（P-05 未处理）；平台有订单但服务商没有扣款 |
| 退款对账 | 每日 | 服务商退款与平台退款记录不一致；累计退款超过实付 |
| 物流对账 | 每日 | 服务商有运单但平台包裹没有；同一包裹多张运单 |
| 发件箱对账 | 每小时 | 已下单但没有确认邮件消息；`dead` 消息 |
| 卡住的记录 | 每小时 | `unknown` 状态的对外操作、`deferred` 超时的回调、超过租约仍在 `processing` 的请求 |

对账只告警并生成待处理清单，资金类差异不自动修正，由运营确认后处理。

---

## 11. 场景到机制对照

| 场景 | 中间件 | 收件箱 | 对外操作 | 发件箱 | 锁 | 状态迁移 | 唯一约束 | 对账 |
| --- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| I-01 加购重复 | ● | | | | ● | | | |
| I-02 重复下单 | ● | | | | ● | ● | | |
| I-03 重复支付会话 | ● | | | | ● | | ● | |
| I-04 支付中改购物车 | | | | | ● | | | ● |
| I-05 重复退货 | ● | | | | ● | ● | ● | |
| I-06 询价重复 | ● | | | | | | ● | |
| I-07 候补重复 | ● | | | | | | ● | |
| I-08 重复注册 | ● | | | | | | ● | |
| I-09 一次性令牌 | | | | | | ● | | |
| I-10 优惠码并发 | | | | | ● | | ● | |
| I-11 重复绑定 | ● | | | | | ● | | |
| P-01 事件重复 | | ● | | | | | ● | |
| P-02 事件乱序 | | ● | | | ● | ● | | |
| P-03 回调与跳回并发 | | ● | | | ● | ● | | |
| P-04 回调与查单并发 | | ● | | | ● | ● | | |
| P-05 多笔成功支付 | | ● | ● | | ● | | ● | ● |
| P-06 已付款无法下单 | | ● | ● | ● | ● | ● | | ● |
| P-07 多次退款 | | ● | ● | | ● | | ● | ● |
| P-08 争议重复 | | ● | | | | | ● | |
| P-09 回调先于订单 | | ● | | | | | | ● |
| O-01 扣款重试 | | | ● | | ● | | ● | ● |
| O-02 退款重试 | | | ● | | ● | | ● | ● |
| O-03 物流下单重试 | | | ● | | ● | | ● | ● |
| O-04 取消物流单 | | | ● | | | ● | | |
| O-05 跟踪重复注册 | | | ● | ● | | | ● | |
| O-06 邮件重复 | | | | ● | | | ● | |
| O-07 客服同步 | | | ● | ● | | | ● | |
| O-08 代发推送 | | | ● | ● | | ● | ● | ● |
| N-01 事件重复投递 | | | | ● | | ● | ● | |
| N-02 工作流重试 | | | ● | ● | | ● | | |
| N-03 提交与外调不一致 | | | | ● | | | | ● |
| N-04 定时任务重叠 | | | | | ● | | | |
| N-05 预留释放重复 | | | | | ● | ● | ● | |
| N-06 超时释放与支付竞态 | | | | | ● | ● | | |
| N-07 到货通知重复 | | | | ● | | ● | ● | |
| N-08 快照覆盖 | | | | | | | ● | |
| N-09 脚本重跑 | | | | | ● | | ● | |
| N-10 导出删除重复 | ● | | | | | ● | ● | |
| A-01 后台重复点击 | ● | | | | ● | ● | | |
| A-02 多人同时修改 | | | | | | ● | | |

---

## 12. 监控指标

| 指标 | 告警条件（初始值，按实际调整） |
| --- | --- |
| 幂等回放次数、冲突次数（按 scope） | 冲突率突增，通常是前端没有按动作换键 |
| `REQUEST_IN_PROGRESS` 次数 | 持续偏高，说明锁竞争或处理过慢 |
| `webhook_inbox` 中 `deferred` 数量与最长等待时间 | 等待超过 1 小时 |
| `webhook_inbox` 中 `dead` 数量 | 大于 0 |
| `external_operation` 中 `unknown` 数量 | 资金类大于 0 持续 15 分钟 |
| `outbox_message` 积压与 `dead` 数量 | 积压超过 5 分钟；`dead` 大于 0 |
| "已付款待处理"订单数 | 大于 0 |
| 对账差异数 | 大于 0 |

---

## 13. 测试

| 类型 | 做法 |
| --- | --- |
| 并发 | 同一个键、同一个购物车并发发 20 个请求，断言只产生一个副作用，其余拿到回放或 `REQUEST_IN_PROGRESS` |
| 冲突 | 同一个键换请求体，断言 `IDEMPOTENCY_CONFLICT` |
| 回调重放 | 同一事件投递 N 次，断言状态只变一次 |
| 回调乱序 | 把一笔支付的事件序列打乱投递，断言最终状态正确 |
| 竞态 | 回调、跳回页面、查单补偿三条路径同时完成同一个购物车 |
| 故障注入 | 用模拟服务商让调用"服务商已成功，但响应丢失"，断言重试后不重复扣款、不重复下物流单 |
| 进程中断 | 在工作流每个步骤之间杀进程，重启后断言最终一致 |
| 锁过期 | 人为让锁在操作中途过期，断言状态迁移或唯一约束挡住了第二次写入 |
| 定时任务 | 同时启动两个实例跑同一任务 |
| 脚本 | 开通、种子、导入脚本连续跑两遍，断言数据不变 |

每个场景编号（I/P/O/N/A）至少对应一个自动化测试，测试名带编号，方便追踪覆盖情况。

---

## 14. Medusa 2.23 核实结果

核实时间：2026-12-11。依据：Medusa 官方文档（当前版本）；`complete-cart.ts`、`process-payment.ts`、内置支付回调路由按 **v2.23.2 标签**的源码核对；支付回调订阅者 `payment-webhook.ts` 取自 develop 分支，实施时再按标签核对一次。

| # | 问题 | 结论 | 对设计的影响 |
| --- | --- | --- | --- |
| 1 | locking 接口 | 有工作流步骤和服务方法两种用法，支持 `timeout`、`ttl`、`ownerId`；有嵌套和混用的限制 | 第 7 节已补充使用规则 |
| 2 | 工作流内置幂等 | **有**。`transactionId` + `idempotent: true` + `retentionTime` 可以去重 | 回调处理、对外操作、发件箱投递直接用它，不再全部自建（14.2） |
| 3 | 完成购物车的并发 | **有保护**：按购物车 ID 加锁，已下单则返回同一订单，失败时自动撤销支付 | 平台不重写完成逻辑，只在外层包一层（4.3） |
| 4 | 中间件能否加到内置路由 | **能**，但只能追加，不能覆盖原有中间件 | 请求幂等中间件按计划实现（14.4） |
| 5 | 内置支付回调 | 异步处理，**不按事件 ID 去重**，重试次数有限 | 改用平台自定义回调路由（14.5） |
| 6 | 跨模块共享事务 | **不支持**，模块隔离，靠工作流补偿 | 发件箱维持"工作流步骤 + 补偿"方案（第 6 节） |

### 14.1 locking

- 工作流内：`acquireLockStep({ key, timeout, ttl, ownerId })` / `releaseLockStep({ key, ownerId })`。工作流出错时，`acquireLockStep` 的补偿会自动释放锁。
- 步骤内：locking 服务的 `acquire(key, { expire, ownerId })` / `release(key)`。
- 限制：不传 `ownerId` 时锁可能被误释放；同一次执行中不要同时在工作流层和步骤内加锁；嵌套工作流里的 `acquireLockStep` 不生效。
- 内存实现只适用于单实例，生产用 Redis 实现。

来源：[Locking Module](https://docs.medusajs.com/resources/infrastructure-modules/locking)、[Locking Operations in Workflows](https://docs.medusajs.com/learn/fundamentals/workflows/locks)

### 14.2 工作流的 transactionId 去重

- 运行时传 `context.transactionId`，并且工作流开启了执行存储（`store`、`retentionTime`、`idempotent` 任一项，或是长时运行工作流）：
  - 同一 ID 的执行还在进行 → 从最后的检查点继续，已完成的步骤不重跑；
  - 两次同时启动 → 第二次抛出 `SkipExecutionError`，或接着第一次的进度继续；
  - 已经结束 → 只有开启 `idempotent: true` 并设置 `retentionTime` 时，才返回已有结果而不重跑；失败或已回滚的执行会再次抛出原错误。
- 多实例部署必须用 Redis 工作流引擎（平台默认启用 `@medusajs/workflow-engine-redis`），否则并发检测只在单进程内有效。
- 过了 `retentionTime`，同一 ID 会被当成新执行。

**平台用法**：

| 场景 | transactionId | 配置 |
| --- | --- | --- |
| 处理一条回调 | `webhook:{provider}:{event_id}` | `idempotent: true`，保留期 ≥ 服务商重投窗口 |
| 对外资金操作 | 与 3.4 的幂等键相同 | `idempotent: true`，`retentionTime` 7 天 |
| 发件箱投递 | `outbox:{message_id}` | `idempotent: true`，`retentionTime` 3 天 |
| 完成订单 | `complete:{cart_id}:{payment_ref}` | `idempotent: true`，`retentionTime` 3 天 |

调用方统一捕获 `SkipExecutionError`，视为"另一个执行正在处理"。

工作流去重**不能取代**第 2 节的表：`webhook_inbox` 仍然负责"先落库再返回 2xx"和死信，`external_operation` 仍然负责保存服务商返回的 ID 和"超时后先查再重试"，资金类记录要永久保留，而工作流执行记录会过期删除。

来源：[Store Workflow Executions](https://docs.medusajs.com/learn/fundamentals/workflows/store-executions)

### 14.3 completeCartWorkflow（v2.23.2）

- 配置：`store: true`、`idempotent: false`、`retentionTime` 3 天。
- 第一步按购物车 ID 加锁（等待 30 秒，持有 2 分钟），然后查 `order_cart`：已有订单就直接返回同一订单。源码注释说明了这一点：同一个购物车多次执行不会重复下单。
- 支付授权放在接近最后的步骤，之后只剩记录交易、`orderCreated` 钩子和建关联，尽量减少需要回滚支付的情况。
- 授权或扣款之后失败：补偿自动撤销支付（取消授权或退款）；如果另一次并发完成已经为该购物车下了单，跳过退款。Store API 用响应里的 `type` 区分结果：`order` 表示成功，`cart` 表示失败且 `error` 字段有原因。
- 只取第一个支付会话（源码注释说目前只有一个有效会话）。
- 官方提醒：在外层工作流里使用它时，外层的步骤也必须幂等，并且要自己在外面加锁。

**对设计的影响**：I-02、P-03、P-04、P-06 由 Medusa 兜住主体逻辑，平台的 `completeCartOnce` 只负责统一入口、加锁（同一个键）、记录事件。I-03 的"一车只保留一个有效会话"与 Medusa 的单会话假设一致。P-05（买家在服务商侧付了第二笔）不在 Medusa 覆盖范围内，仍按原设计：对账发现后自动退款。

来源：[complete-cart.ts @ v2.23.2](https://cdn.jsdelivr.net/gh/medusajs/medusa@v2.23.2/packages/core/core-flows/src/cart/workflows/complete-cart.ts)

### 14.4 中间件

- 在 `src/api/middlewares.ts`（插件内同样支持）用 `defineMiddlewares` 定义，`matcher` 可以匹配内置路由，`method` 可以只限写方法。
- 执行顺序：核心中间件 → 插件中间件 → 应用中间件，然后才是路由。平台的幂等中间件在内置的校验和鉴权之后运行。
- 只能追加，**不能覆盖**内置中间件；要改内置路由的中间件，只能另写一个自定义路由。
- 2.23.0 起服务端是 Express 5：字符串匹配用 `{*splat}` 这类写法，旧的 `(a|b)`、`?`、`+` 会在启动时报错，复杂匹配改用正则。

幂等中间件的"回放首次响应"需要拦截 `res.json` 来保存响应体，这依赖 Express 的响应对象，实现时补一个集成测试，覆盖内置的完成购物车路由。

来源：[Middlewares](https://docs.medusajs.com/learn/fundamentals/api-routes/middlewares)

### 14.5 内置支付回调

- 路由 `/hooks/payment/{identifier}_{id}`（v2.21.2 起也接受带 `pp_` 前缀的写法）。
- 处理过程：路由只发出一个 `payment.webhook_received` 事件，默认**延迟 5 秒、最多尝试 3 次**（`webhook_delay`、`webhook_retries` 可配），然后立即返回 200；提供方未启用时返回 400。
- 订阅者调用 `getWebhookActionAndData` 解析事件。没有 `session_id` 的事件、取消、失败、待授权、处理中等动作直接忽略；其余运行 `processPaymentWorkflow`（按购物车加锁，扣款或授权，释放锁后完成购物车，完成失败也继续）。
- 运行 `processPaymentWorkflow` 时没有传 transactionId，**不按服务商事件 ID 去重**；重复事件靠下游逻辑（已有订单、已扣款）避免重复副作用。
- 回调只有 3 次处理机会，之后没有平台可见的死信记录。

**结论**：内置路由能用，但满足不了 P-01（按事件 ID 去重入库）、P-09（找不到记录时长期延后重试）和死信告警。平台改为：

1. 自定义路由 `/hooks/platform/{provider}`：验签 → 写 `webhook_inbox` → 返回 2xx（第 4.1 节不变）。
2. 处理任务领取后，调用支付模块的 `getWebhookActionAndData` 复用各支付提供方的解析逻辑，再以 `webhook:{provider}:{event_id}` 为 transactionId 运行 `processPaymentWorkflow`。
3. 服务商的事件 ID 由平台适配器从原始载荷里取（`getWebhookActionAndData` 的返回值里没有）。
4. 退款、拒付等 Medusa 不处理的事件，由平台自己的工作流处理。
5. 服务商后台的回调地址只配平台路由，不同时配内置路由，避免同一事件被两条路径处理。

来源：[Payment Webhook Events](https://docs.medusajs.com/resources/commerce-modules/payment/webhook-events)、[hooks/payment 路由 @ v2.23.2](https://cdn.jsdelivr.net/gh/medusajs/medusa@v2.23.2/packages/medusa/src/api/hooks/payment/%5Bprovider%5D/route.ts)、[process-payment.ts @ v2.23.2](https://cdn.jsdelivr.net/gh/medusajs/medusa@v2.23.2/packages/core/core-flows/src/payment/workflows/process-payment.ts)

### 14.6 事务

- 模块之间相互隔离：不能访问其他模块的服务和数据模型；跨模块的功能要用工作流组合，工作流靠回滚（补偿）机制保证一致。
- 模块内部：用 `@InjectTransactionManager` 和 `@InjectManager` 把方法包进事务，同一模块的多表写入可以在一个事务里完成。
- 文档里没有找到跨模块共享事务的方式。

**对设计的影响**：平台四张表集中放在 commerce-core 一个模块里，模块内需要原子写入的（例如回调入库同时写处理记录）用模块事务；涉及 Medusa 内置模块的，一律走"工作流步骤 + 补偿 + 对账"。

来源：[Module Isolation](https://docs.medusajs.com/learn/fundamentals/modules/isolation)、[Database Operations](https://docs.medusajs.com/learn/fundamentals/modules/db-operations)

### 14.7 仍需在实现中验证

- 幂等中间件拦截 `res.json` 对内置路由是否稳定（集成测试）。
- 支付回调订阅者按 v2.23.2 标签核对一次（本次看的是 develop 分支）。
- 在 Store API 文档里没有看到 v2 支持 `Idempotency-Key` 请求头，请求幂等仍由平台中间件实现。
- 平台路由调用 `processPaymentWorkflow` 时，各支付提供方的验签是否在 `getWebhookActionAndData` 内完成（Stripe 提供方应如此），需逐个提供方确认；不在其内完成的，平台路由先验签。
