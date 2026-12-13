# 核心实体状态机与 PostgreSQL 迁移运维

> 适用任务：T-201。状态定义的运行时事实来源是 `MONOTONIC_TRANSITIONS`；本文的 `json state-machine:<entity>` 代码块是可供契约测试解析的文档副本，`tests/state-machines-doc.test.ts` 会逐实体、逐状态、逐迁移边核对二者。
>
> 本文描述平台核心状态变更契约。当前 `applyMonotonicTransition` 仍是内存参考实现；T-201 只交付数据库 DDL、版本化迁移和数据库级约束，**没有**把现有幂等、锁、收件箱、发件箱或领域服务替换为 PostgreSQL 仓储。

## 1. 通用迁移语义

### 1.1 状态与迁移

- 每个 JSON 块的 `states` 列出该实体的**全部已声明状态**及从该状态出发允许到达的目标，迁移边与代码数组逐项一致。除 `payment_record.partially_refunded` 显式列出自身外，其他数组不重复列自身；无论是否显式列出，自身目标都只表示幂等 no-op。
- `terminalStates` 是 `states` 中允许迁移数组为空的状态。终态只接受“当前状态与目标状态相同”的重复请求，不接受任何其他前进、后退或取消边。
- 所有状态都允许以自身为目标的幂等请求，而不只是终态。实际发生迁移时，`version` 加 1；幂等 no-op 不加版本。
- 目标状态必须属于该实体的状态集合。后退、跳级以及未列出的横向迁移均为非法迁移。

### 1.2 相同目标幂等

对已声明状态，若当前 `status === options.to`：

1. 先执行 `expectVersion` 检查；版本不一致时仍然抛出冲突，不会按幂等成功处理。
2. 版本匹配或未传 `expectVersion` 时，返回 `{ ok: true, alreadyInTarget: true, record: current }`。
3. 不增加 `version`，不写入 `patch`，也不再检查调用方的 `from` 集合。

### 1.3 版本冲突（A-02）

- 调用方传了 `expectVersion` 且与当前 `version` 不一致时，抛出 `PlatformError`：`code = IDEMPOTENCY_CONFLICT`、`statusCode = 409`。
- 必须先刷新记录并让操作员确认，再用新版本重试；禁止自动覆盖他人的后台修改。
- 未传 `expectVersion` 时不做乐观锁校验。调用方的 `from` 不匹配但版本相同时返回 `INVALID_TRANSITION`，不要把它误报为版本冲突。
- 后续 PostgreSQL 仓储应使用带 `id`、期望当前状态集合和可选 `version` 的原子 `UPDATE ... WHERE`，并在影响 0 行时重新读取记录，以区分“已在目标状态”“版本冲突”和“非法/乱序迁移”。该持久化状态更新尚未在 T-201 实现。

### 1.4 记录不存在与乱序（P-02 / P-09）

- `NOT_FOUND`：本地还没有对应记录。Webhook 处理器应按 P-09 将事件标记为 `deferred`，先查单或补齐前置数据，并按既有退避策略重试；不得直接丢弃。
- `INVALID_TRANSITION`：记录存在，但当前状态不允许到达目标状态。典型原因是事件乱序、重复的过期事件或跳级。此时记录和版本保持不变。
- 对“目标是更晚状态、前置事件尚未到达”的乱序事件，先向支付商、物流商等来源查单；能够确认并按合法顺序补齐后再迁移。仍无法补齐时保持 `deferred` 并退避重试，超过设计时限后进入死信和告警。
- 对“当前已是更晚或终态、又收到早期事件”的乱序事件，不允许状态回退。若目标恰为当前状态，按重复事件幂等成功；否则返回非法迁移并告警或忽略已确认无关的事件。
- 对账和查单只能产生有证据的状态迁移；资金差异只告警、生成待处理清单，不得借乱序处理自动改账、补扣或补退。

### 1.5 未知持久化状态

`applyMonotonicTransition` 的现有实现会在矩阵查询前对 `fromStatus === toStatus` 返回成功，因此未声明的字符串若恰好等于目标，也会走 no-op。业务层和数据库写入方必须只使用下列已声明状态；发现未知状态应视为数据异常并告警，不能借此绕过状态机。

## 2. payment_record（支付记录）

```json state-machine:payment_record
{
  "states": {
    "pending": ["authorized", "captured", "canceled", "failed"],
    "authorized": ["captured", "canceled"],
    "captured": ["partially_refunded", "refunded"],
    "partially_refunded": ["partially_refunded", "refunded"],
    "refunded": [],
    "canceled": [],
    "failed": []
  },
  "terminalStates": ["refunded", "canceled", "failed"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "captured 可直接从 pending 或 authorized 到达；退款目标只能从 captured/partially_refunded 进入。先收到退款或晚期失败事件时查支付与退款单，不能从 pending 直接退款，也不能让 refunded/canceled/failed 回退。"
}
```

## 3. order_platform_status（平台订单附加状态）

```json state-machine:order_platform_status
{
  "states": {
    "pending": ["confirmed", "payment_received_pending_review", "canceled"],
    "payment_received_pending_review": ["confirmed", "refunded", "canceled"],
    "confirmed": ["partially_fulfilled", "fulfilled", "canceled"],
    "partially_fulfilled": ["fulfilled"],
    "fulfilled": ["completed"],
    "completed": [],
    "refunded": [],
    "canceled": []
  },
  "terminalStates": ["completed", "refunded", "canceled"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "履约、完成或退款事件早于 confirmed/payment_received_pending_review 到达时，先核对订单、支付和履约记录；不得跳过确认直接完成。completed/refunded/canceled 后的早期事件不得造成回退。"
}
```

`fulfilled` 不是终态，因为还允许迁移到 `completed`。

## 4. shipment_package（包裹）

```json state-machine:shipment_package
{
  "states": {
    "pending": ["label_created", "shipped", "canceled"],
    "label_created": ["shipped", "canceled"],
    "shipped": ["in_transit", "delivered"],
    "in_transit": ["delivered"],
    "delivered": [],
    "canceled": []
  },
  "terminalStates": ["delivered", "canceled"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "delivered 可从 shipped 或 in_transit 到达，但不能从 pending/label_created 跳级。轨迹乱序时向承运商查全量轨迹；已 delivered/canceled 后收到 label_created 等旧事件必须忽略为非法回退或告警。"
}
```

## 5. return_request（退货申请）

```json state-machine:return_request
{
  "states": {
    "requested": ["approved", "rejected", "canceled"],
    "approved": ["return_in_transit", "received", "canceled"],
    "return_in_transit": ["received"],
    "received": ["completed"],
    "completed": [],
    "rejected": [],
    "canceled": []
  },
  "terminalStates": ["completed", "rejected", "canceled"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "received 可从 approved/return_in_transit 到达，completed 必须以 received 为前置。先收到收货或完成事件时核对退货物流与仓库收货记录；rejected/canceled/completed 后不得因旧事件重新打开申请。"
}
```

## 6. refund_record（退款记录）

```json state-machine:refund_record
{
  "states": {
    "pending": ["submitted", "failed"],
    "submitted": ["succeeded", "failed"],
    "succeeded": [],
    "failed": []
  },
  "terminalStates": ["succeeded", "failed"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "服务商 succeeded 事件早于本地 submitted 时，先按幂等键和退款参考号查单；未取得可验证结果前不能从 pending 直接改成 succeeded。succeeded/failed 为终态，重复成功事件按同目标幂等处理，相反结果只能告警并进入对账，不能覆盖终态。"
}
```

## 7. waitlist_entry（候补登记）

```json state-machine:waitlist_entry
{
  "states": {
    "pending": ["notified"],
    "notified": []
  },
  "terminalStates": ["notified"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "notified 后的重复通知事件按同目标幂等成功；迟到的 pending 或重复创建事件不得把 notified 回退。通知是否真正发送由发件箱和服务商记录证明，不能仅凭状态迁移推断外部邮件已送达。"
}
```

## 8. inquiry_lead（询价线索）

```json state-machine:inquiry_lead
{
  "states": {
    "new": ["following_up", "converted", "closed"],
    "following_up": ["converted", "closed"],
    "converted": [],
    "closed": []
  },
  "terminalStates": ["converted", "closed"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "converted/closed 后的迟到跟进事件不能重新打开线索；重复 converted 或 closed 事件按同目标幂等成功。后台并发编辑携带过期 version 时走 A-02 的 409，而不是覆盖较新的跟进结果。"
}
```

## 9. compliance_request（数据导出与删除请求）

对应代码中的实体键 `compliance_request`，覆盖数据导出、账号删除等合规请求。

```json state-machine:compliance_request
{
  "states": {
    "pending": ["processing"],
    "processing": ["completed", "failed"],
    "completed": [],
    "failed": []
  },
  "terminalStates": ["completed", "failed"],
  "sameTarget": "idempotent-noop",
  "versionConflict": "IDEMPOTENCY_CONFLICT/409",
  "outOfOrder": "completed/failed 事件早于 processing 到达时，先查询任务执行记录并补齐 processing；不能从 pending 直接完成。completed 后收到失败事件不得覆盖终态，应告警核对；failed 后的重试若需要重新执行，应创建新的请求/尝试记录或另行设计显式重试状态，而不是非法回退到 pending。"
}
```

## 10. PostgreSQL 迁移运行说明

### 10.1 范围与版本

- 迁移执行器源码：`packages/commerce-core/src/migrations/`。
- 版本 1 以原 `COMMERCE_CORE_SQL_MIGRATION` 为基线纳入版本管理，包含 7 张任务表：`idempotency_record`、`webhook_inbox`、`external_operation`、`outbox_message`、`waitlist_entry`、`inquiry_lead`、`order_snapshot`，以及订单快照不可变触发器；另外补充了 `TRUNCATE` 语句级保护触发器。
- 执行器另外创建 `schema_migrations(version PRIMARY KEY, name, applied_at)`。一次 up/down 运行（包括其中所有待处理版本）在同一个事务中执行，每个版本成功后写入或删除版本记录，任一 SQL 失败则整次运行回滚；PostgreSQL advisory transaction lock 防止同一 schema 的并发迁移重复执行。当前只有版本 1。
- `COMMERCE_CORE_SQL_MIGRATION` 导出继续保留，供既有调用方读取版本 1 的 up SQL；它本身不会连接数据库。
- 默认目标 schema 为 `public`。建议为每个部署环境使用独立数据库或由 `COMMERCE_CORE_DB_SCHEMA` 指定的专用 schema；schema 名只允许字母、数字和下划线，且必须以字母或下划线开头。执行器会创建尚不存在的目标 schema。
- 版本 1 沿用原 DDL 的 `CREATE TABLE/INDEX IF NOT EXISTS`。如果目标库已经有手工执行过的同名表，up 会保留这些表并补建缺失索引/触发器，然后记录版本 1；**它不会比对或修正既有表结构漂移**。纳入版本管理前，应先用 `pg_dump --schema-only` 对照本版本 DDL，确认既有对象兼容。
- 所有迁移对象都创建在目标 schema 中。down 只删除版本 1 的触发器、函数和上述 7 张表，不删除目标 schema、其他业务表或 `schema_migrations` 版本表。

### 10.2 环境变量

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 是 | PostgreSQL 连接串；不要把真实密码写入仓库或命令历史。 |
| `COMMERCE_CORE_DB_SCHEMA` | 否 | 目标 schema，默认 `public`。 |
| `DATABASE_SSL` | 否 | `true`/`require`/`1` 启用证书校验的 SSL；`false`/`0` 关闭；`no-verify` 启用 SSL 但不校验证书，仅用于明确受控的排查环境。 |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | 否 | 默认 `true`；仅在 `DATABASE_SSL=true` 时可显式设为 `false`，不推荐在生产使用。 |

### 10.3 up、重复 up 与状态检查

生产 up 前同样应备份目标 schema，并尽可能在停止相关写入的维护窗口执行；触发器替换和首次建表可能需要短暂的锁。

在仓库根目录执行：

```powershell
$env:DATABASE_URL = "postgresql://user:password@host:5432/database"
pnpm --filter @exportshop/commerce-core migrate:up
pnpm --filter @exportshop/commerce-core migrate:status
```

重复执行 `migrate:up` 会读取 `schema_migrations`，已执行版本只进入 `skipped`，不会再次执行该版本 SQL，也不会插入重复版本。若数据库存在当前代码不认识的更高版本，执行器会拒绝继续，避免旧代码误改新结构。

可直接调用编译后的 CLI（先执行包构建）：

```powershell
pnpm --filter @exportshop/commerce-core build
node packages/commerce-core/dist/migrations/cli.js up --schema commerce_core
node packages/commerce-core/dist/migrations/cli.js status --schema commerce_core
```

### 10.4 备份与回滚（危险操作）

**down 会删除表及其中全部数据。执行前必须完成备份、停止或写入隔离相关业务，并在维护窗口内操作。** 默认拒绝 down；API 必须同时显式传 `allowDown: true` 和确认文本 `ROLLBACK_COMMERCE_CORE`，CLI 必须同时传 `--allow-down` 与 `--confirm ROLLBACK_COMMERCE_CORE`。

```powershell
# 1) 先备份目标 schema；以下为自定义格式示例，参数应通过受控环境变量或 .pgpass 提供。
pg_dump --format=custom --schema=commerce_core --file=commerce_core_before_down.dump $env:DATABASE_URL

# 2) 再执行受控 down；默认回滚最近 1 个已应用版本。
pnpm --filter @exportshop/commerce-core run migrate:down -- --schema commerce_core --allow-down --confirm ROLLBACK_COMMERCE_CORE

# 如需一次回滚最近 N 个版本（当前只有版本 1）：
pnpm --filter @exportshop/commerce-core run migrate:down -- --steps 1 --schema commerce_core --allow-down --confirm ROLLBACK_COMMERCE_CORE
```

等价的程序化调用：

```ts
import {
  DOWN_CONFIRMATION_TEXT,
  migrateDown,
  migrateUp,
} from "@exportshop/commerce-core"

await migrateUp({ schema: "commerce_core" })
await migrateDown({
  schema: "commerce_core",
  allowDown: true,
  confirm: DOWN_CONFIRMATION_TEXT,
  steps: 1,
})
```

回滚顺序为：先条件检查并删除快照 UPDATE/DELETE/TRUNCATE 触发器，再删除触发器函数，最后删除本任务表并删除对应版本记录。`schema_migrations` 保留为空表，以便审计和重新 up。若 down 中途失败，整个事务回滚，不会只留下部分版本记录。

恢复时先确认备份来源，再用 `pg_restore` 恢复到**全新隔离数据库中的同名 schema**做校验；若必须恢复到不同名 schema，需要先处理 dump 内的 schema 定义和 owner 语句。校验完成后再按运维流程切换或恢复数据，不要直接把旧备份覆盖到正在写入的生产 schema。表 owner、超级用户或具备 `session_replication_role` 权限的角色仍可能禁用或绕过触发器，因此数据库权限和备份恢复演练同样属于上线检查项。

### 10.5 上线前验证

- 在与生产 PostgreSQL 大版本一致的隔离环境执行空 schema up、重复 up、status 和受控 down。
- 查询 `schema_migrations`，确认每个版本至多一行且 `applied_at` 正常。
- 向 `order_snapshot` 插入一条测试数据，再分别执行 `UPDATE`、`DELETE`，两者都必须被 `reject_order_snapshot_mutation()` 拒绝；`TRUNCATE` 也应被拒绝。
- 检查 7 张表的唯一约束、状态 CHECK 和索引；T-201 的真实数据库测试位于 `tests/postgres-migrations.test.ts`，只有设置 `TEST_DATABASE_URL` 才会运行真实库部分，未设置时明确跳过，静态检查不能冒充真实数据库验证。测试会随机创建并在结束后删除 `commerce_core_test_*` schema，不要把 `TEST_DATABASE_URL` 指向不允许创建/删除独立 schema 的账号或生产库。

```powershell
$env:TEST_DATABASE_URL = "postgresql://test_user:password@127.0.0.1:5432/test_database"
pnpm exec vitest run tests/postgres-migrations.test.ts --reporter=verbose
# 未设置 TEST_DATABASE_URL 时：真实库套件显示 skipped，并输出明确警告。
```

- 应用账号只授予目标 schema 所需权限；迁移账号与运行时账号分离。生产变更前仍需执行备份和恢复演练。
