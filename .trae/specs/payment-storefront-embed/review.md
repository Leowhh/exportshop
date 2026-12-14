# T-203 / T-205 Phase A / T-301 - 独立复审

> 本文件只在 Review 阶段由主会话依据独立审查结果更新。WBS 状态仍以 `docs/PROGRESS.md` 为准。

## Review History

### R1 · 2026-12-13

- **Reviewer**: 全新只读 general-purpose subagent（R1）
- **Result**: `fail`（2026-12-13；6 项 actionable findings，已复现/核对）
- **Scope**: spec.md AC-1～AC-8、tasks.md Task 1～7、相关实现/测试/文档与最终验证声明。
- **Evidence supplied to reviewer**:
  - `pnpm run build` 通过（8 个执行构建的 workspace 项目）。
  - 真实 PostgreSQL 16.16：`TEST_DATABASE_URL` 指向本地一次性容器时 `pnpm test` 为 17 文件 / 178 项通过 / 0 skipped。
  - `pnpm run provision:dry-run` 通过且 warnings=[]。
  - 真实 Medusa HTTP 验签/去重冒烟、Next 生产页面与 US/EU HTTP 下单旅程已执行。
  - 浏览器桥接不可用；无真实浏览器视觉/E2E，不得以 jsdom 冒充。
  - 真实支付/邮件/退款/常驻 worker 不在本轮完成范围；T-203/T-205 WBS 必须保持 `[~]`。

## Independent Checkpoints

### AC-1 支付 Webhook 验签与收件

- [ ] 独立核对 Stripe/PayPal 验签、原始 body、时间窗、配置失败关闭、HTTP 状态与 Inbox 去重。

### AC-2 支付处理与可靠性

- [ ] 独立核对重复事件/重复处理、金额币种、defer/ignore、P-06、异常退避和派生幂等键；确认未伪造真实成单能力。

### AC-3 邮件

- [ ] 独立核对 en/zh 模板、XSS、Provider 服务端鉴权、Outbox 去重/重试和未真实发信声明。

### AC-4 演示站与双市场

- [ ] 独立核对同源 BFF、服务端密钥、三主题、US/EU 金额税费、订单读取、支付/退款边界及 LICENSE/NOTICE。

### AC-5 演示结账与订单/查单

- [ ] 独立核对地址/配送/本地确认/订单/OTP 查单实现和测试证据；区分 HTTP 旅程与浏览器 E2E。

### AC-6 支付与退款诚实边界

- [ ] 独立核对无真实支付成功伪造、Medusa 503、退款禁用与 T-403 关联。

### AC-7 T-301 跨栈 embed

- [ ] 独立核对 IIFE/ESM/exports/类型、data API、共享 Client、生命周期、Shadow DOM、错误可见、依赖隔离和跨市场加购安全。
- [ ] Rubric：非 React 宿主接入体验达到 threshold >=4。

### AC-8 工程门禁、文档与交接

- [ ] 独立核对构建/测试/开通干跑证据、状态数量、README/PROGRESS 与真实边界；确认无 skipped 被写成 passed。
- [ ] Rubric：交接质量达到 threshold >=4。

## Findings

### R1-F1 · high · OAuth/注册身份伪造与订单越权（AC-4/AC-5）

`/account/oauth/callback` 直接信任请求体 `email/externalUserId`，未验证 Google/Apple 凭据；`/account/register` 对已验证老邮箱也下发客户会话。任意请求者可冒用已验证邮箱并认领/读取游客订单。修复：增加显式 OAuth identity verifier，未配置失败关闭；仅接受验证器返回的已验证身份；注册只代表未验证登记，不建立会话。补冒名 OAuth、未配置 verifier、已有邮箱注册不登录及订单不可读回归。

### R1-F2 · medium · PayPal Checkout 金额归一化缺失（AC-2）

`CHECKOUT.ORDER.COMPLETED` 的金额在 `purchase_units[].amount`，当前只读取 `resource.amount`，导致 amount/currency 为 null、事件只能 defer。修复：汇总并校验 purchase units 金额与币种，覆盖真实结构样例；金额不一致不得确认。

### R1-F3 · high · PayPal 同一订单不同 paymentRef 被当成第二笔付款（AC-2）

Order ID 与 capture ID 未建立关联，同一付款的 order completed 与 capture completed 可能以不同引用进入 `completeCartOnce`，从而误触发 duplicate auto-refund。修复：归一化稳定的订单级 `paymentGroupRef`/胜出引用；capture ID 仅作为 provider 操作/退款引用；同一订单的状态事件按同一次付款重放，只有经核实的独立第二笔付款才允许进入重复付款异常流程。

### R1-F4 · medium · 可解除的 409 被幂等缓存（AC-4）

协调器缓存所有 <500 的 `PlatformError`，包括跨市场非空袋 `PRICE_CHANGED`。清空购物袋后同 key/body 仍回放旧 409。修复：只为确定性最终结果缓存 4xx；`PRICE_CHANGED` 等依赖当前资源状态的冲突标记 failed_retryable，使同 key 在状态解除后可重试；成功重放仍保持原响应。补“409→清空→同 key 成功”和“成功响应仍重放”测试。

### R1-F5 · medium · 多市场 ProductAction 动作键漏入 market/locale（AC-7）

动作 hash 只包含 variant/quantity，market/locale 在 operation 内附加；同一 Client 下不同市场同规格组件复用 action，可能 422。修复：将 market/locale 纳入执行输入/hash，并补两个市场同 variant 不同 action、各自请求体正确的回归；重试同一市场仍复用 action。

### R1-F6 · low · Next PUT 虚假暴露（AC-8）

`createNextRouteHandlers` 导出 PUT，但 router 无 PUT 分支，CSRF/幂等预检也未包含 PUT。修复：当前没有 PUT 业务契约，移除 PUT 导出与测试中的 PUT 存在断言；未来若支持必须完整加入 CSRF、幂等和路由，不能只导出方法。

### R1 Rubrics

- AC-7：**3/5**（生命周期/Shadow 完整，但多市场动作冲突）。
- AC-8：**3/5**（交接边界诚实，但高危授权与交易缺陷未覆盖）。

### R2 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R2，与 R1 不同实例）
- **Result**: `fail`（1 high + 1 medium + 1 low；F1/F4/F5/F6 关闭，F2/F3 未完整关闭）
- **Scope**: 复核 R1 六项、AC-1～AC-8、实现与交接声明；专项运行 4 文件/30 tests、3 文件/30 tests、demo provider 1/1，并用内联 Node 脚本复现资金边界。
- **Rubrics**: AC-7 **4/5**（达到阈值）；AC-8 **3/5**（未达到阈值，因提前宣称 R1 全部完成）。
- **Verified closed**: R1-F1 OAuth/注册身份与订单越权；R1-F4 `PRICE_CHANGED` 可重试；R1-F5 市场动作键；R1-F6 虚假 PUT。
- **注意**: R2 未重复全量 build、真实 PostgreSQL 181 项测试或 provision dry-run；这些沿用主会话门禁证据并由 R3 前重新运行确认。

### R2-F1 · high · 未建立订单关联的 capture 仍被当成独立付款并自动退款（R1-F3 残留，AC-2）

`PAYMENT.CAPTURE.COMPLETED` 缺少 `supplementary_data.related_ids.order_id` 时，旧实现退回 capture ID 作为 `paymentGroupRef/paymentRef`，与已完成订单的 order ID 不同，从而进入 duplicate-payment 自动退款。R2 只读复现：order 先 processed，缺关联 capture 后 processed，`refundCount=1`，target/reason 为 `capture_without_order_link` / `duplicate_payment_for_completed_cart`。修复要求：无法核实订单组时 defer/人工核查，查询补齐前不得进入重复退款；只有独立且已核实的订单组才可进入该分支，并补 order→capture、capture→order、重复 capture、查询补齐和始终无法关联测试。

### R2-F2 · medium · PayPal 金额超精度被舍入、非法顶层总额被忽略（R1-F2 残留，AC-2）

旧解析经 `normalizeMajorCurrencyAmount` 四舍五入：`10.004 USD → 1000`，两个 `5.004 USD` 汇总依赖浮点/舍入顺序；顶层 `amount.value="not-a-number"` 时 `resourceMinor=null` 被误认为“未提供”，合法 unit `10.00 USD` 仍确认。修复要求：按币种小数位精确解析，超精度/负数/非有限值失败关闭；顶层金额只要提供就必须可解析且与 units 一致；多 unit 用整数 minor 精确求和，并覆盖非法顶层金额和超精度。

### R2-F3 · low · 交接记录提前宣称 R1 全部完成（AC-8）

tasks.md 将 R1-F2/F3 标为 completed，PROGRESS/Session 04 写“六项均已修复”，与 R2 复现不符。修复：重新打开 F2/F3，记录 R2 fail 与剩余边界；在 R3 通过前不得宣称关闭，T-301 保持 `[~]`，T-203/T-205 继续 `[~]`。

### R3 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R3，与 R1/R2 不同实例）
- **Result**: `fail`（1 high + 1 medium + 1 low；R2-F2 金额反例关闭，R2-F1 仍未真正关闭）
- **Rubrics**: AC-7 **4/5**；AC-8 **4/5**；两项达到阈值，但 AC-2 fail 导致总体不通过。
- **独立验证**: 两文件支付/幂等 **25/25**；kit/demo 三文件 **16/16**；真实 PostgreSQL 全量 **17 文件 / 184 tests / 0 skipped**，迁移 7/7；provision warnings=[]；类型检查、provider 1/1、embed verify 通过。R3 未重跑完整 build 以避免只读约束下刷新产物，沿用主会话 build 证据。
- **缺口**: 无真实浏览器 E2E、真实渠道/邮件/退款/常驻 worker/Medusa 成单验收；这些不是本轮新增漏做项。

### R3-F1 · high · 旧 Inbox 的非空 capture 分组值绕过查询并可错误退款（AC-2）

旧 normalized payload 把 capture ID 同时写入 `paymentRef/paymentGroupRef`，没有 `orderRelationshipVerified`。处理器只用 `!paymentGroupRef` 判断是否查询，导致旧记录在“首次缺 cart deferred → order 成单 → 同记录到期重试”时跳过 lookup，并对 capture ID 自动退款。R3 实测 attempts=2、lookupCalls=0、refundCount=1。修复要求：旧 capture 载荷即使分组非空也必须重新查询；在 `loadCart/completeCartOnce` 前失败关闭，并补同 Inbox 退避重试。

### R3-F2 · medium · 查询只检查非空，capture 回显/错误 order ID 未失败关闭（AC-2）

`resolvePayPalOrderId` 返回 capture ID 本身也会被信任；若与已有订单胜出组不同，仍进入自动退款。修复要求：返回值必须携带并校验 capture/order/cart 关系及 verified 状态；拒绝 capture/resource 回显、cart 不匹配、verified!==true。查询补齐的异组付款不得仅凭字符串触发自动退款，应先人工核实。

### R3-F3 · low · 交接计数与门禁状态陈旧（AC-8）

“支付+幂等 24/24”计数错误（20+5=25），且“待最新全量门禁”已被 184/184 复跑超越；修复范围表述未覆盖 R3-F1/F2。修复：以实际命令更新计数，保留 R3 fail 状态和未关闭说明，R4 前不得宣称 F3 关闭。

### R4 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R4）
- **Result**: `fail`（1 high + 3 medium；R3-F1/F2 原反例关闭，R2-F2 保持关闭）
- **Rubrics**: AC-7 **4/5**；AC-8 **4/5**；AC-2 fail，总体不通过。
- **独立验证**: 支付+幂等 26/26、真实 PostgreSQL 全量 185/185、provider 1/1、demo typecheck、embed verify、provision warnings=[]；另用内联 Node 复现下述四项。
- **注意**: R4 未重跑根 build，沿用主会话通过证据；主会话在 R4 修复后已重新构建成功。

### R4-F1 · high · Inbox 恢复载荷无运行时校验，truthy `"false"` 绕过查询（AC-2）

`normalizedEventFromInboxPayload` 仅检查少数字段并强制断言；`orderRelationshipVerified:"false"` 为 truthy，使旧/手工 capture 跳过 lookup，进而自动退款。`amountMinor:9800.4` 也会经金额归一化后成单。修复：恢复边界校验所有可空 ID/ref 为非空字符串或 null，`amountMinor` 为安全非负整数或 null，关系标记只能为 boolean；处理器使用 `!== true`。新增 `"false"/"true"/1/0/""`、字符串/小数/负数金额、cart/ref/currency/status/provider 畸形矩阵。

### R4-F2 · medium · 退款失败被写成 auto_refunded 且 Inbox processed（AC-2）

`runExternal` 返回 failed/unknown 不抛错，P-05/P-06 忽略结果。修复：只有 succeeded 才记录/返回 auto_refunded；可重试 unknown 返回 refund_pending 并让处理器 defer、Inbox 退避；failed 或 requiresManualReview 进入 manual_review_queued，不宣称已退款。异常记录按 cart/payment/reason 更新，重试复用稳定退款实体与幂等键。新增首次抛错→unknown/deferred/退避，恢复后同 Inbox 重试 succeeded、异常转 auto_refunded 的回归。

### R4-F3 · medium · 同组幂等只比较 paymentRef，跨渠道碰撞被当成重放（AC-2）

修复：订单新增 `winningPaymentProvider`（旧记录缺省按 Stripe 兼容），重放必须 provider 与 group ref 同时匹配；新订单保存 provider。P-05/P-06 退款实体 ID 加入 provider。新增 Stripe 与 PayPal 同字符串 `same_id`：第二笔必须走 PayPal 退款而非静默重放，且 PayPal adapter 收到 capture target。

### R4-F4 · medium · 退款请求无 provider，单 adapter 可能跨渠道退款（AC-2）

修复：`RefundPaymentRequest` 携带 `paymentProvider`；处理器支持 `refundAdapters:{stripe,paypal}`，优先按事件渠道选择。旧单 adapter 仅当其 provider 与事件一致时使用，否则 defer，绝不把 PayPal capture 交给 Stripe。文档示例改为显式双渠道映射；新增路由与请求字段断言。

### R5 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R5）
- **Result**: `fail`（2 high + 3 medium + 1 low；R4-F4 在当时处理器和调用方范围内关闭，R4-F1/F2/F3 未完全关闭，并发现 R5-F4～F6）
- **Rubrics**: AC-7 **4/5**；AC-8 **4/5**；AC-2 fail，总体不通过。
- **独立验证**: 未设置 `TEST_DATABASE_URL` 时报告 17 文件 / 186 passed / 6 skipped（共 192 项）；该数字不能与主会话真实 PostgreSQL 全量结果混用。
- **主会话 R5 修复后门禁**: `pnpm run build` 通过；真实 PostgreSQL 16.16 + `TEST_DATABASE_URL` 下 `pnpm test -- --reporter=dot` 为 **17 文件 / 199 passed / 0 skipped**；支付测试 35/35、支付+幂等 40/40；provision dry-run 4 市场/2 库位、warnings=[]。以上仍需 R6 独立复核。

### R5-F1 · high · 退款意图跨分支/重放不固定（AC-2）

P-06 首次退款 `unknown` 后，另一笔付款完成订单，原事件重试进入 P-05 并改用 `dup_...` 新键；同组另一事件先完成订单时，原 Inbox 又可能在同组 replay 处提前 processed，遗留未决退款。修复：新增 cart/provider/payment group 付款处置状态，首次固定退款记录 ID、金额、币种、原因和 target；P-05/P-06 共用，已有订单的同组 replay 不得越过未决处置。新增异组订单胜出、同组纠正事件、稳定键与恢复重试测试。

### R5-F2 · high · 已退/退款未决付款之后仍可扣库存成单（AC-2）

库存不足退款 `unknown` 后库存恢复可重新成单；已退款的同 `paymentRef` 不同 event ID 也可能再次成单；`pendingPaidAnomalies` 仅是展示记录。修复：所有付款处置先于订单 replay、金额/库存校验与扣库存；`auto_refunded`、`refund_pending`、人工复核/失败均阻断该付款后续成单，未决退款继续使用固定键查询/重试。覆盖 unknown→库存恢复、succeeded→另一事件、manual_review 后续事件。

### R5-F3 · medium · 旧 PayPal 订单无条件回退 Stripe（AC-2）

旧订单缺少 `winningPaymentProvider` 时被当成 Stripe，即使 `snapshot.channelRef` 是 PayPal，导致同组 replay 不识别并可能误退款。修复：从 `winningPaymentProvider ?? snapshot.channelRef` 恢复并规范化渠道；兼容 `pp_paypal_paypal` 等配置值。新增旧 PayPal 同组 replay 不退款、异组人工复核和旧 Stripe replay 兼容测试。

### R5-F4 · medium · lookup 保护受当前 provider 限制且旧来源缺省失去保护（AC-2）

原逻辑只在当前事件为 PayPal 时保护 lookup 胜出的订单，Stripe 异组付款可绕过；旧 PayPal 缺来源字段又被当作直接 Webhook。修复：去掉当前 provider 限制，当前或胜出关系为 lookup/unverified 均只进入人工处置；旧 PayPal/未知来源缺可信关系时，异组付款按未核实处理。新增 lookup 胜出后 Stripe 异组、旧 PayPal 异组测试。

### R5-F5 · low · 异常工单键不含 provider（AC-2）

`pendingPaidAnomalies` 及查找/更新只按 cart/paymentRef/reason，Stripe 与 PayPal 同字符串会覆盖 resolution。修复：异常记录包含规范化 `paymentProvider`，所有查找与 upsert 按 provider + paymentRef + reason 隔离；新增跨渠道同 ID、一 pending 一 refunded 不互相覆盖测试。

### R5-F6 · medium · eventType 空白绕过 capture 查询（AC-2）

恢复校验接受 `"PAYMENT.CAPTURE.COMPLETED "` 但未 trim，处理器精确比较失败，可能跳过 lookup。修复：规范化返回对象的 `eventId/eventType`，保留原始 Inbox 载荷作为验签证据；新增处理器级首尾空白 capture 必须 trim、调用 lookup 且不退款/不成单测试。

### R5 修复后的状态

- R4-F4：R5 已确认关闭。
- R4-F1/F2/F3：原反例已修，但分别保留了 trim/退款意图/旧渠道等边界，须由 R6 结合新增回归确认，不提前标 completed。
- R5-F1～F6：已有实现与测试证据，状态均为 `in_progress`（待 R6）。
- T-301 继续保持 WBS `[~]`；只有 R6 pass、全部 issue 关闭且 AC-7/AC-8 ≥4 才能标 `[x]`。

### R6 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R6）
- **Result**: `fail`（1 high + 1 medium；R5-F1/F3/F4/F5/F6 closed，R5-F2 因退款乱序仍可绕过而保持 open）
- **Rubrics**: AC-7 **4/5**；AC-8 **4/5**；AC-2 fail，总体不通过。
- **独立验证**: 真实 PostgreSQL 全量 17 文件 / 199 passed / 0 skipped；支付+幂等 40/40；embed+双市场四文件 21/21；demo provider 1/1；embed verify 通过。根 build 未由 R6 重跑，沿用主会话证据。
- **主会话 R6 修复后门禁**: `pnpm run build` 通过；真实 PostgreSQL 16.16 全量 **17 文件 / 203 passed / 0 skipped**；支付测试 39/39、支付+幂等 44/44。最终小额关联收尾后再次跑支付+幂等 44/44，根 build/全量需在 R7 前再刷新一次。

### R6-F1（R5-F2 残留）· high · refunded 乱序事件被忽略，deferred 成功后仍可成单（AC-2）

真实处理器反例：成功事件因 `loadCart=null` deferred；同组 `charge.refunded` 被直接 ignored；cart 可读后原成功事件重试并创建订单、扣库存。修复：`refunded` 不再直接忽略，PayPal 退款先核验 capture→order 组；`registerExternalRefund` 可在 cart/order 尚不可见时登记，缺 cart 元数据时建立全局 `(provider,paymentGroup)` 信号。成单在 cart+payment 锁内先吸收信号，该组进入人工复核并永久停止扣库存/建单；不影响同 cart 的另一合法付款，普通 `failed` 仍不阻断后续成功。覆盖足额/部分/缺失金额、cart 未就绪、无 cart 退款、PayPal 同组与异组合法付款。

### R6-N1 · medium · 外部账本 provider alias 不复用（AC-2）

`pp_paypal_paypal` unknown 后换成 `paypal` 会产生第二条记录并再次 execute。修复：账本复合键与记录 provider 使用统一 `providerIdentity`，迁移并清理旧 alias 条目，`get` 兼容旧记录；新增 unknown→alias 改变后复用同一 operation ID、attempts=2、仅一条成功记录测试。

### R6 修复后的保守边界

- 外部退款通知只作为 stop-ship/人工核对信号，不宣称平台已核实“全额退款成功”；部分退款也不会被误当成全额自动退款。真实核销、退款审核和补退仍由 T-403/对账流程承接。
- Stripe `charge.refund*` 缺少 PaymentIntent 关联时不使用 Charge ID 冒充付款组，处理器 defer，等待服务端查询/补齐；PayPal 退款优先使用 `related_ids.capture_id` 查询订单关系。
- 以上均为内存参考实现语义，持久化 PG 业务仓储与跨实例锁尚未替换；R7 须继续寻找反例，通过前 T-301 不得标 `[x]`。

### R7 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R7）
- **Result**: `fail`（2 high + 1 medium + 1 medium + 1 low）
- **Rubrics**: AC-2 fail；AC-7 **4/5**；AC-8 **3/5**（tasks 状态陈旧，且“缺 cart 也可阻断同组”的证据被反例推翻）。
- **独立验证**: 真实 PostgreSQL 全量 17 文件 / 203 passed / 0 skipped；支付+幂等 44/44；embed/client/components/markets 38/38；verify-embed 通过。
- **主会话 R7 修复后门禁**: 最终 `pnpm run build` 通过；真实 PostgreSQL 16.16 全量 **17 文件 / 210 passed / 0 skipped**；支付测试 46/46、支付+幂等 51/51；provision dry-run warnings=[]。

### R7-F1 · high · Stripe Charge 退款绕过 PI 成功（AC-2）

无 `payment_intent` 的 `charge.refund*` 被置为 `paymentRef=null`，在登记信号前 defer；旧 Inbox 的 `ch_*` 与成功 `pi_*` 也未关联。修复：保留 `resourceRef=ch_*`，新增可选 `resolveStripeCharge` 服务端核验 Charge→PI；无 PI 的 Charge 事件及旧 `ch_*` paymentRef 都走查询；绑定别名后登记全局退款信号。未配置/查询失败时持续 deferred，写关系审核并冻结已知 cart；后续 PI 成功自带 Charge 关联时也会吸收此前 `refundObserved` 信号。覆盖直接事件、旧载荷和真实签名 HTTP 归一化。

### R7-F2 · high · 无 cart PayPal 退款无法通过 lookup（AC-2）

lookup 返回合法 cart，却被 `relationship.cartId !== event.cartId`（null）拒绝。修复：仅在事件已有 cart 时要求一致，null 可由可信 lookup 补全；随后绑定 capture→order 并登记退款。覆盖 cartless PayPal refund→同 order 成功被阻断。

### R7-F3 · medium · 同一付款组可跨 cart 重复成单（AC-2）

原 orders/disposition 均含 cart，同一 PI 可在 cart_a/cart_b 创建两单并扣两次库存。修复：新增 `ordersByPaymentGroup` 全局唯一认领和全局 payment disposition；跨 cart 命中已认领组只返回原订单 replay/人工处置，不扣库存。覆盖同 PI 两个 cart。

### R6-N1 残留 · medium · 多 alias 冲突记录（AC-2）

同键存在两个旧 alias 时可能选中 unknown、再次 execute 并保留两条。修复：汇总同 provider+idempotencyKey 的全部记录，按 succeeded > unknown > submitted > pending > failed 选择，合并 attempts、清理重复条目并迁移到规范键；新增 unknown+succeeded 冲突后复用成功记录、不再 execute。

### R7-F4 · low · 外部信号中断原 unknown 退款重试（AC-2）

外部信号把既有 `refund_pending` 改为人工后，helper 提前返回。修复：仅 `auto_refunded` 或无退款记录的人工状态提前返回；有 `refundRecordId` 的人工/未决状态仍通过账本查询和稳定键重试。

### R7 修复后的待核边界

- 新增 `getRelationshipReviews()` 保存可跨 cartless 的 open/resolved 关系审核；这是内存参考实现，不是持久化工单系统。
- 同一 capture 查询若返回与已绑定 order 冲突的新 order，继续 deferred，不把冲突当另一笔合法付款。
- 所有别名、全局认领、锁和信号均为单进程内存语义；R8 须验证是否还有事件顺序/身份绕过。通过前 T-301 保持 `[~]`。

### R8 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R8）
- **Result**: `fail`（2 high + 1 medium；R7-F3 原跨 cart 反例、R6-N1 多 alias 冲突及 R7-F4 unknown 重试路径确认关闭，旧单恢复索引未证实）
- **Rubrics**: AC-2 fail；AC-7 **4/5**；AC-8 **4/5**。
- **独立验证**: 支付+幂等 51/51、embed 6/6、邮件/市场/主题/CSS 33/33；根 build 与真实 PG 全量未由 R8 重跑。
- **主会话 R8 修复后门禁**: 根 `pnpm run build` 通过（8 个构建项目，embed 校验通过）；真实 PostgreSQL 16.16 全量 **17 文件 / 215 passed / 0 skipped**；支付测试 **51/51**，支付+幂等 **55/55**；provision warnings=[]，`git diff --check` 无空白错误。新增真实验签 `latest_charge`、lookup 在途竞态、PayPal nested capture、同 cart 不同 charge 审核隔离、永久失败不重执行及恢复索引回归。

### R8-F1 · high · 同 cart 无关关系可误解冻（AC-2）

`resolveRelationshipReviews` 使用 `review.paymentRef === paymentRef || review.cartId === cartId`，一次 lookup 成功会解析同 cart 所有审核并删除整个冻结。修复：冻结按 reviewKey 分持，解除必须匹配 provider+精确 paymentRef，并要求原审核 cart 为空或与当前 cart 一致；只有该审核自己的 hold 被释放。新增 `ch_unresolved_a` 未决、`ch_other_b` 解决后，无关 PI 仍不能扣库存的反例。

### R8-F2 · high · 延迟关联及查询竞态可先成单（AC-2）

Stripe normalization 丢弃 `latest_charge`，PayPal order nested capture 未用于补绑；只在 charge/capture 分支查询也无法覆盖 cartless 退款 lookup 失败后的真实 PI/Order 成功，查询 await 期间成功事件还可能超车。修复：新增可恢复校验的 `relatedResourceRef`，读取 Stripe string/expanded `latest_charge` 与 PayPal `related_ids/nested captures`；lookup 前同步登记 refundObserved open review；成功事件绑定关联后，在处理器和 orchestrator 锁内复查同 cart、同组或精确关联的未决审核，未决则停止成单。新增真实签名、Inbox 可恢复字段、在途 lookup、PayPal 延迟 order 成功测试。

### R8-F3 · medium · 永久失败退款被再次 execute（AC-2）

`failed` 不在 succeeded/unknown 终止分支，继续落到 submitted+execute；外部信号允许重试后会重复副作用。修复：`failed` 直接返回 `reused:true, requiresManualReview:true`，不再次执行；既有 disposition 保留原 refundRecordId，转人工复核。新增同一 P-06 事件两次处理、adapter 仅调用一次且账本仅一条 failed 的回归。

### R8 其他结论与边界

- R7-F3 新订单全局唯一认领有效；新增 `restoreCompletedOrder` 供未来 PG 仓储启动时重建 `ordersByCartId/ordersById/ordersByPaymentGroup`，并对 cart/payment 冲突 fail closed。**尚未接入真实历史行加载**，不能宣称旧单自动恢复或跨实例安全。
- R6-N1 succeeded 优先与重复记录清理有效；failed 终止语义由 R8-F3 补齐。
- 内存 alias、审核、冻结、信号、全局订单索引和锁仍不是 PG 持久化/跨实例实现。等待全新 R9；所有 finding 经独立确认关闭且门禁全绿前，T-301 不得标 `[x]`。

### R9 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R9）
- **Result**: `fail`（3 high + 1 medium；R8-F1 CLOSED，R8-F3 单条 failed 关闭但 alias 冲突未关，R7-F4 unknown 路径基本关闭）
- **Rubrics**: AC-2 fail；AC-7 **4/5**；AC-8 **4/5**。
- **独立验证**: 支付+幂等实测 56；embed/client/components/markets/styles 六文件 48 passed；无 TEST_DATABASE_URL 全量 17 文件/210 passed、6 skipped；commerce-core typecheck 与 provision 通过。
- **主会话修复后**: 根 build 通过（8 个构建项目，embed 校验通过）；真实 PostgreSQL 16.16 全量 **17 文件 / 220 passed / 0 skipped**；支付 **56/56**、支付+幂等 **61/61**。新增 5 个 R9 反例及恢复/迁移断言。

### R9-F1 · high · Checkout Session 展开 PI 的 latest_charge 丢失

只读 Session 顶层 `latest_charge`，未读 `payment_intent.latest_charge`，导致 cart_b 可在 cart_a 的未决 Charge 退款后成单。修复：同时支持 string/expanded `payment_intent`，并从顶层或展开 PI 读取 latest_charge；新增真实验签 Session 反例。

### R9-F2 · high · 历史订单/处置未随 alias 迁移

旧单以 ch/capture 胜出引用，restore 后 bind 到 PI，全局索引、同 cart replay 与 P-06 disposition 仍留旧组，导致跨 cart 重复成单、同 cart 误退或恢复库存后绕过处置。修复：`migratePaymentGroup` 同步迁移订单胜出引用与全局索引、退款 disposition、外部信号和异常记录；restore 时规范化当前 alias；绑定和恢复均检测不同订单/不同退款意图冲突。已有 refundRecordId、首次原因/金额/目标保留；外部退款与未决关系禁止自动退款，冲突意图转人工。

### R9-F3 · high · 锁内使用旧付款组

完成流程等锁前解析 group，锁内不重算。修复：锁内重新解析，变化则抛 `REQUEST_IN_PROGRESS` 由 Webhook 重试；新增等锁期间 bind 的反例。另增加单进程 provider canonical-state 锁，将 alias 迁移、未决审核登记、外部退款信号与完成/退款临界区串行化，并在信号登记锁内重算 group。**该锁只覆盖当前内存参考实现，不是跨实例方案。**

### R9-F4 · medium · failed + unknown/submitted 旧 alias 冲突

多记录中 failed 被优先级较低的 unknown/submitted 遮蔽后再次 execute。修复：succeeded 仍优先；存在 failed 与 unknown/submitted/pending 冲突时，在合并/清理前返回人工复核且不执行；`restoreRecord` 支持未来恢复持久化账本，永久 failed 首次结果也标记人工复核。

### R9 结论边界

- `restoreCompletedOrder` / `restoreRecord` 只是显式恢复入口，尚未接入 PG 历史行加载；全局订单索引、alias、审核、冻结、信号和新增 canonical-state 锁均为单进程内存语义。
- 等待全新 R10；R9-F1～F4、R5-F2/R6-F1/R6-N1/R7-F3 必须由独立反例确认关闭，且根 build/真实 PG 全量通过后，才可考虑关闭 T-301。

### R10 · 2026-12-14

- **Reviewer**: 全新只读 general-purpose subagent（R10）
- **Result**: `fail`（2 high + 2 medium + 1 medium；R9-F1/F4、R8-F3、R6-N1、R7-F4 确认关闭）
- **Rubrics**: AC-2 fail；AC-7 **4/5**；AC-8 **4/5**。
- **独立验证**: 支付+幂等 61/61；无 TEST_DATABASE_URL 全量 17 文件/215 passed、6 skipped；embed 校验通过。
- **主会话修复后**: 根 build 通过（8 个构建项目，embed 校验通过）；真实 PostgreSQL 16.16 全量 **17 文件 / 225 passed / 0 skipped**；支付 **61/61**、支付+幂等 **66/66**。新增 R10-F1～F5 五个回归。

### R10-F1 · high · bind 锁内使用旧 target

等锁期间 `pi_mid→pi_final` 后，bind 仍迁移到 midpoint。修复：锁内重新解析最终组，所有迁移、订单对象与索引使用最终 canonical；新增 ch→mid→final 链及跨 cart replay 测试。

### R10-F2 · high · 锁过期后双扣/建两单

默认 15s TTL 无续期，长 `deductInventory` 后第二个执行者可进入。修复：增加进程内 cart/payment-chain inventory claim，覆盖库存 I/O、快照和订单索引提交；第二个执行者收到 409 重试。alias/review/external-refund 写入在同一链 claim 期间 fail-closed，避免扣库存后才出现 stop-ship。**该 claim 只覆盖单进程，不是 PG 唯一约束或 Redis fencing token。**

### R10-F3 · high · 二次迁移丢失冲突/外部退款标记

修复：`refundIntentConflict` 与 `externalRefundObserved` 为单调累积标记，合并、复制首次退款记录和状态更新均不可清除；执行入口优先转人工，外部-only 不生成新的自动退款记录。新增两个重复付款意图 + 外部信号二次合并反例。

### R10-F4 · medium · 冲突绑定半提交与 alias 环

修复：写入前进行环检测（自身映射为终点）和订单归属预检；只有全部通过才写 alias/迁移。冲突抛 `IDEMPOTENCY_CONFLICT` 后不留下新 alias，订单引用不变。

### R10-F5 · medium · 审核匹配过宽

任意 cartless 审核阻断所有支付，同 cart 也会误伤无关付款。修复：不再按“无 cart”或“同 cart”直接阻断；仅当事件携带精确 relatedResourceRef，或审核引用与当前 canonical 组一致时阻断。显式整单冻结 API 保留，但不再由普通关系审核自动调用。

### R10 结论边界

- R9-F2/F3、R7-F3、R5-F2 仍须 R11 用独立反例确认；不能因本轮测试通过自行关闭。
- 内存 alias、审核、claim、全局订单索引、canonical-state 锁均非 PG/Redis 跨实例实现；`restoreCompletedOrder/restoreRecord` 未接历史行加载。

### R11 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R11）
- **Result**: `fail`（AC-2 fail；AC-7 **4/5**；AC-8 **4/5**）
- **确认关闭/基本关闭**: R10-F1 锁内最终组重算、R10-F4 冲突零写入与 alias 环防护、R10-F5 精确审核匹配；R10-F3 的冲突/外部 OR 保留本身关闭，但首次未核实意图覆盖由 R11-F3 继续追踪；R10-F2 仅部分关闭并由 R11-F1 继续追踪。
- **新发现**:
  - **R11-F1 / high**：库存 adapter 已扣减后抛错，同参数 Webhook 重试再次扣减；首次快照写入失败也会双扣。需要稳定操作身份、unknown 结果和显式对账，禁止自动盲重试。
  - **R11-F2 / high**：cartless 退款 lookup 晚于成功成单确认 Charge→PI 后，只补 alias/信号并 resolve review，已建订单仍 `confirmed`，没有 hold 或 stop-ship anomaly。
  - **R11-F3 / medium**：首次 `UNVERIFIED_DISTINCT_PAYMENT_GROUP` 无退款记录，后续合并 P-06 时覆盖 reason/target/amount 并取得退款身份；重试可能绕过未核实关系自动退款。

### R11 主会话修复证据（待 R12 独立确认）

- 库存按 cart 建立稳定内存操作身份，记录 `in_flight/deducted/unknown` 和订单内容哈希；unknown/in_flight 在金额/P-06 自动退款前阻断，只允许显式 `reconcileInventoryOperation` 标记 `deducted` 或 `not_deducted`。扣减成功后快照失败可跳过再次扣减；订单 ID 固定由内部 cart ID 派生，已有快照仅在订单内容一致时复用，内容变化报幂等冲突。per-cart 键不受 alias 迁移影响。
- 晚绑定发现该组已有订单时设置 `platformStatus=manual_hold`，写 `LATE_REFUND_RELATIONSHIP` anomaly 和外部退款信号；SDK/kit 类型与订单状态展示同步。**这只是可查询的冻结状态，尚未接入真实物流拦截。**
- `PaymentDisposition.blockingReasons` 单调累积，alias 合并取并集；UNVERIFIED/PROVIDER_REFUND_RECEIVED/冲突/外部标记禁止自动 execute，且不得从后续 P-06 复制退款身份覆盖首次意图。正常已有 P-05/P-06 记录的稳定键重试语义仍由原测试覆盖。
- 新增 5 个回归：库存异常→unknown 阻断→显式对账；快照失败+alias 迁移只扣一次；扣减后购物车变化需对账；真实 Inbox→Processor 晚关联 hold；P-06 unknown→未核实合并→重试不二次 execute。
- **主会话门禁**：根 `pnpm run build` 通过（8 个构建项目，embed 校验通过）；支付 **66/66**、支付+幂等 **71/71**；真实 PostgreSQL 16.16 全量 **17 文件 / 230 passed / 0 skipped**；无 `TEST_DATABASE_URL` 为 **225 passed / 6 skipped**；provision dry-run `warnings=[]`，`git diff --check` 无空白错误。
- **边界**：库存 Map、订单/alias/disposition/review/claim 和锁仍为单进程内存参考；真实 PG 唯一约束、Medusa 库存幂等、历史行恢复、跨实例 fencing 和常驻 worker 未完成。等待全新 R12，不得自行关闭 finding 或提前将 T-301 标 `[x]`。

### R12 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R12）
- **Result**: `fail`（AC-2 fail；AC-7 **4/5**；AC-8 **4/5**）
- **独立验证**: 支付+幂等 71/71；无 `TEST_DATABASE_URL` 全量 17 文件 / 225 passed、6 skipped；embed/client/components/styles/markets 48/48。四个新反例均由 reviewer 用只读内联探针实际复现。R10-F1/F4/F5、R8-F3、R6-N1、R7-F3 及 R11-F1/F2/F3 原反例通过，但 R11-F1/F2 整体未关闭，R7-F4 在 external-signal 场景重开。
- **R12-F1 / high**: 实时库存检查早于 `deducted` 状态。扣减成功后快照首次失败，重试读到 stock=0，误判 `INSUFFICIENT_INVENTORY` 并自动退款；实测退款一次、订单未建、扣减一次。
- **R12-F2 / high**: `registerExternalRefund(cartId=null)` 只写信号；直接 bind 与 alias 迁移的 hold 路径不一致。已知 PI 的 cartless 退款及 ch→mid→final 多步绑定后，已建订单仍 `confirmed`、无 anomaly。
- **R12-F3 / medium**: external-only 目标 disposition 阻止复制原 P-06 的 record/amount/target，随后提前人工返回；首次意图丢失，原 unknown 无法 lookup 收敛，且 R7-F4 重开。
- **R12-F4 / medium**: 订单索引提交后首次 Outbox queue publish 失败，同组 replay 提前返回且不再 enqueue；消息虽已在内存去重表中，但没有补偿调度，通知可能永久滞留。

### R12 主会话修复证据（待 R13 独立确认）

- **F1**: 先读取并校验 per-cart 库存操作及内容哈希，再计算异常；`deducted` 且订单内容/支付金额一致时跳过实时可售库存和上架状态检查，继续快照/订单提交。金额、币种、商品、地址、语言或订单总额变化仍 fail-closed 人工对账。
- **F2**: 新增统一 `holdOrderForExternalRefund`，按 canonical 组幂等设置 `manual_hold`、`LATE_REFUND_RELATIONSHIP` 和外部信号；`registerExternalRefund`、bind 的审核/已迁移信号及 alias 合并均经过该入口。保留锁内最终组重算。
- **F3**: `firstRefundIntent` 独立保存首次可执行退款的 record/target/amount/currency/reason，合并不再用 external-only 或后续 P-06 覆盖。区分 `hardBlocked`（UNVERIFIED/冲突，保持人工且不执行）与 external recovery：已有记录可用原稳定键 lookup，但 `allowExecute:false` 禁止新的第三方 execute；仍未知保持 `refund_pending`，失败/冲突转人工。
- **F4**: Outbox 记录首次 queue publish 失败，新增 `ensureScheduled` 与只读 `listMessages`；订单 replay、跨 cart 已认领和 disposition 分支在已有订单上调用 `ensureOrderPlacedOutbox`，仅补发/重排原 `notification.order_placed` 消息，不重复创建消息。本进程新单才允许缺失时补建；显式 restore 的历史单无完整通知上下文时不发明新订单邮件，真实历史 Outbox 加载仍属 PG 阶段。
- **新增测试**: R12-F1 stock 1→0 + 快照失败 + 不退款；F2 直接 cartless 与多步 alias；F3 P-06 unknown→external-only 合并→使用首次 key lookup 且 execute 仅一次；F4 首次 queue 失败→replay 重排且仅一条消息。
- **主会话门禁**: 根 `pnpm run build` 通过（8 个构建项目，embed 校验通过）；支付 **70/70**、支付+幂等 **75/75**；真实 PostgreSQL 16.16 全量 **17 文件 / 234 passed / 0 skipped**；无 `TEST_DATABASE_URL` 为 **229 passed / 6 skipped**；provision warnings=[]，`git diff --check` 通过。
- **边界**: 以上仍是单进程内存语义；Outbox publish-failure 标记不是 PG 事务/持久 worker，订单与消息也尚未同库事务提交。等待全新 R13，不得自行宣布 R10/R11/R12 全部关闭或提前关闭 T-301。

### R13 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R13）
- **Result**: `fail`（AC-2 **2/5**；AC-7 **4/5**；AC-8 **4/5**）
- **独立验证**: 支付+幂等 75/75；无 `TEST_DATABASE_URL` 全量 17 文件 / 229 passed、6 skipped；embed 校验通过。四个反例均由 reviewer 用只读内联 Node/tsx 探针复现。R12-F1 全部原反例、F2 直接 cartless/单向链、F3 external→P-06、F4 普通 replay、R5-F2/R6-F1/R7-F3 和普通 P-06 稳定键通过；未发现借 `allowExecute:false` 绕过 UNVERIFIED/conflict 再执行。
- **R13-F1 / high**: `reconcileInventoryOperation` 不校验状态。`in_flight` 时 `not_deducted` 可删除记录；旧扣减随后成功且快照失败，重试再次扣减，实测两次。
- **R13-F2 / high**: ch→mid→final 后，真实 Processor 的重复可信 lookup 返回 final；`existing=mid` 与 requestedTarget=final 不同，绑定返回 false，退款 Inbox deferred，已建订单不 hold。
- **R13-F3 / medium**: P-06 unknown 后与另一 UNVERIFIED 组双向合并，原 record/key/target/amount 丢失，lookup=0；虽未二次 execute，但原 unknown 无法核销。
- **R13-F4 / medium**: 首次订单通知 queue 失败后登记精确匹配的 refund review，replay 在 frozen/unresolved 分支提前返回，跳过 Outbox 补偿；已有订单 outcome 又可能让 Processor 将 Inbox 标 processed。

### R13 主会话修复证据（待 R14 独立确认）

- **F1**: 对账改为 `async`，调用时及 cart + payment-state + payment 锁内均拒绝非 `unknown`，并检查当前 cart/payment claim；只有 unknown 可由运维裁定 deducted/not_deducted。in_flight/deducted 不能被删除，旧请求无法借对账窗口制造第二次扣减。
- **F2**: 已存在 alias 只有在 `resolvePaymentGroup(existing) !== 最终 target` 时才判冲突；同一 canonical 组的重复/延迟可信 lookup 幂等接受，并继续执行 review 清理和统一 hold。真正指向其他组的映射仍拒绝。
- **F3**: 新增 `RefundIntent` 与 `refundIntents` 集合；两个合并方向都按 record ID 收集历史意图，保留首个意图并回填当前 record/target/amount/currency。多个不同 record 标记 `refundIntentConflict`。有首次意图的 hardBlocked 记录可用原稳定键 lookup，但 `allowExecute=false`，即使查询 succeeded 也保持人工，不自动改 `auto_refunded`。
- **F4**: 完成流程锁内提前读取当前 cart 订单及同付款组订单，在 frozen/unresolved 和其他提前返回前补偿两者的 Outbox；若补偿再次失败则抛出，Inbox 不会因返回 order 而误标 processed。
- **新增测试**: R13-F1 阻塞扣减中对账拒绝且释放后 unknown；F2 真实 Processor 重复 lookup 同 canonical 组仍 hold；F3 P-06 unknown→UNVERIFIED/双向合并→原 key lookup 且账本 target/amount 不变、execute 仅一次；F4 queue 失败→review 阻断 replay→仍重排且仅一条消息。
- **主会话门禁**: 根 `pnpm run build` 通过（8 个构建项目，embed 校验通过）；支付 **74/74**、支付+幂等 **79/79**；真实 PostgreSQL 16.16 全量 **17 文件 / 238 passed / 0 skipped**；无 `TEST_DATABASE_URL` 为 **233 passed / 6 skipped**；provision warnings=[]，`git diff --check` 通过。
- **边界**: 对账仍只是单进程内存状态机，不能替代 PG 唯一约束、库存查询和 fencing；Outbox 补偿仍依赖进程内 publishFailed，不是持久扫描或同事务。等待 R14，不得关闭 T-301。

### R14 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R14）
- **Result**: `fail`（AC-2 **2/5**；AC-7 **4/5**；AC-8 **4/5**）
- **独立验证**: 支付+幂等 79/79；默认全量 17 文件 / 233 passed、6 skipped；embed/client/components/markets/styles 48/48；commerce-core typecheck 通过。未跑真实 PG。
- **R14-F1 / high**: ch 已映射 pi_A，可信 lookup 改指 pi_B 时仅 defer；未登记外部退款信号或冻结 pi_A 订单。R14 回归只覆盖源 alias 未占单情形。
- **R14-F2 / medium**: Processor 在部分提前 defer 前未补偿 Outbox；锁等待期间新增 review 时，已有订单被作为普通 order 返回并由 Inbox 标 processed。
- **R14-F3 / medium**: Inbox 首次或 deferred retry enqueue 失败后，重复 provider 投递直接返回旧 ID，不再调度。
- **R14-F4 / low**: 多退款意图首选由合并方向决定，且只 lookup 首选 record。
- **主会话修复**: 真冲突保留原映射并 hold 原/新 canonical 组；Processor 统一 defer/异常通知补偿，未决关系已有订单返回 `unresolvedRelationship` 并 defer；Inbox 增加 publishFailed/ensureScheduled；退款意图记录观测序号、双向排序，hardBlocked 时全部只读 lookup。支付 81/81、支付+幂等 86/86、真实 PG 245/245、根 build 通过。

### R15 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R15）
- **Result**: `fail`（AC-2 **2/5**；AC-7 **4/5**；AC-8 **4/5**）
- **独立验证**: 支付 81/81；支付+embed+市场 91/91；默认全量 240 passed、6 skipped。R14 部分路径关闭，但发现新入口反例。
- **R15-F1 / high**: 源 alias 已占单时迁移预检抛 IDEMPOTENCY_CONFLICT，未执行冲突 hold；两单仍 confirmed。
- **R15-F2 / medium**: processed/ignored 出口仍漏 Outbox；补偿异常覆盖原处理错误。
- **R15-F3 / medium**: Outbox 首次发送失败后的 retry enqueue 再失败时未标记 publishFailed，无持久 due scanner 时无法补偿。
- **R15-F4 / medium**: 同 Inbox/Outbox ID 并发可重复执行，等待者把 processed 改回 deferred；首次 receive in-flight 时重复事件提前返回且不 join 发布。
- **主会话修复**: 预检冲突也冻结源/目标组并写 anomaly，alias 不迁移；所有规范化处理出口统一补偿并聚合错误；Outbox retry 发布失败可按 nextRetryAt ensureScheduled；Inbox/Outbox 按 ID 加锁、锁内终态复核，首次 receive 合并 initialPublishes。支付 87/87、相关 111/111、真实 PG 251/251、根 build 通过。

### R16 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R16）
- **Result**: `fail`（AC-2 **2/5**；AC-7 **4/5**；AC-8 **3/5**）
- **独立验证**: R15 六个回归通过；支付 87/87、支付+幂等 92/92；真实 PG 251/251、0 skipped；默认 246 passed、6 skipped；8 项目 typecheck、embed 6/6。R15-F1 原反例、普通非过期并发、Outbox dead/maxAttempts 等通过。
- **R16-F1 / high**: 租约过期后旧执行者可翻转新执行者终态；固定 owner 且无 fencing，入口终态复核不足。
- **R16-F2 / medium**: 等锁后未复核 nextRetryAt，并发等待者穿透退避并增加 attempts。
- **R16-F3 / medium**: defer 原因或 AggregateError 在后续补偿/重试调度失败时丢失。
- **R16-F4 / low**: review.md/tasks.md 停在 R13/R14，交接不一致。
- **R16 主会话修复证据（待 R17 独立确认）**:
  - 每次 `withLocks` 使用唯一 owner；回调 `assertCurrent` 检查全部已获锁，Inbox/Outbox 在 handler 后和终态/退避提交前校验，旧租约不能覆盖新终态。
  - 锁内复核 deferred/pending 的 `nextRetryAt`，未到期直接返回；Inbox 调度使用捕获的 attempt，避免等待后 attempts/singleton 错位。
  - Processor 将 defer 原因纳入补偿失败 AggregateError；Inbox 调度失败拼接 processingReason 与 scheduleMessage，保留原 handler/compensation 证据。
  - 新增 4 个 R16 用例：Inbox/Outbox 强制过期租约、锁内退避、defer+compensation+retry 错误链。
  - **主会话门禁**: 根 build 通过；支付 **91/91**、支付+幂等+通知 **115/115**；真实 PostgreSQL 16.16 全量 **17 文件 / 255 passed / 0 skipped**。无 `TEST_DATABASE_URL` 为 **250 passed / 6 skipped**。
  - **边界**: `assertCurrent` 仅是本进程锁归属/租约检查，不是 PG 条件更新、版本号或跨实例 fencing；内存 Map、持久业务仓储、历史行恢复、常驻 worker、订单+Outbox 事务和真实渠道/邮件验证仍未完成。等待全新 R17，不得提前关闭 T-301。

### R17 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R17）
- **Result**: `fail`（AC-2 **2/5**；AC-7 **4/5**；AC-8 **4/5**）
- **独立验证**: 支付 91/91；支付+幂等+通知 115/115；embed/client/components/markets 38/38；默认全量 250 passed、6 skipped；8 个 workspace typecheck 通过。未跑真实 PG、根 build 或真实浏览器。
- **R17-F1 / high**: 过期支付锁下退款 `await` 后无 `assertCurrent`，`submitted` 仍再次 execute；旧响应可覆盖新退款/账本终态。实测 execute=2、attempts=2，`auto_refunded/new_refund` 被旧失败覆盖为 `refund_pending/unknown`。
- **R17-F2 / medium**: Inbox/Outbox enqueue 返回后无复核；旧 attempt 发布成功可清掉新 attempt 的 `publishFailed`，旧失败也可改写已 processed 记录的 lastError。
- **R17-F3 / medium**: `LockBackend.isOwner` 从可选实现被改成必填，旧两方法后端运行时 `TypeError`，破坏向后兼容。
- **R17 主会话修复证据（待 R18 独立确认）**:
  - 退款恢复接收并传入业务锁 `assertCurrent`；外部账本按 provider+稳定幂等键合并进程内在途调用，响应提交前校验同一 record attempt/status。支付入口、库存扣减后、快照前及 withLocks 返回前均复核租约。
  - Inbox/Outbox 在 enqueue 前、返回后及 catch 后复核锁；重试调度使用捕获 attempt。`ensureScheduled` 进入记录锁并在锁内复核 publishFailed；首次发布只清理仍未被 worker 推进的调度状态。
  - `isOwner` 恢复为可选；缺失时使用管理器本地 TTL 记录，仅提供进程内到期检查，明确不能替代后端所有权查询或跨实例 fencing。
  - 新增 4 个 R17 用例：过期三锁下共享退款在途调用且旧调用拒绝、新锁调用共享成功；Inbox/Outbox 旧发布不能清除第二次发布失败，补偿仍可调度；旧两方法后端可运行且过期检查生效。
  - **主会话门禁**: 根 build 通过；支付 **95/95**、支付+幂等+通知 **119/119**；默认无 PG **254 passed / 6 skipped**；真实 PostgreSQL 16.16 全量 **17 文件 / 259 passed / 0 skipped**，迁移 7/7。
  - **边界**: 在途 Map、attempt/status 检查和本地 TTL 仍不是数据库唯一约束、持久版本或跨实例 fencing；进程崩溃后的 submitted/unknown 恢复仍依赖真实 PG 仓储和渠道查询。等待全新 R18，不得提前关闭 T-301。

### R18 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R18）
- **Result**: `fail`（AC-2 **3/5**；AC-7 **4/5**；AC-8 **3/5**）
- **独立验证**: 支付+幂等+通知 119/119；默认全量 254 passed、6 skipped；R10–R16 命名回归 35/35、R17 4/4；前端五项 44/44；commerce-core/storefront-kit typecheck 与现有 embed 产物冒烟通过。未独立跑真实 PG、根 build 或浏览器。
- **R18-F1 / medium**: P-06 共享在途退款执行期间登记外部退款，新锁调用仍把 `succeeded` 写成 `auto_refunded`，覆盖 `manual_review_queued`；后续提前返回使人工审核无法恢复。
- **R18-F2 / medium**: 公开 `freezeCartForRefundReview` 只在入口读取；库存 `deductInventory` await 期间冻结后，仍创建 `confirmed` 订单，下一次 replay 才转 hold。当前无生产调用方，但宿主使用停止履约 API 时可绕过。
- **R18-F3 / low**: 重复事件等待首次 `initialPublishes` 失败时，两个请求都失败，等待者未执行 `ensureScheduled`；第三次重复投递才修复。
- **R18-F4 / low**: `voidMessage` 不能撤销正在 dispatcher 中发送的消息，成功返回后仍写 `sent`。当前无生产调用方。
- **R18-H1 / medium（历史遗留）**: Waitlist 先将条目置 `notified` 再 enqueue；首次发布失败后，后续 restock 扫描只处理 `pending`，Outbox 消息滞留。显式 `ensureScheduled` 可修复，但 restock 路径自身未调用。
- **文档偏差**: PROGRESS 顶部仍停在 R16/待 R17、255/250，与 R17/254 的实际状态不一致，导致 AC-8 降至 3。
- **历史项独立确认**: R17-F1 原时序未复现（共享 execute 1 次、旧调用失锁拒绝）；R17-F2 两个旧 attempt 发布污染反例未复现；R17-F3 旧两方法后端兼容通过。仅关闭这些原反例，不代表 R10–R16 全部历史时序已逐一终核。
- **R18 主会话修复证据（待 R19 独立确认）**:
  - 退款在渠道结果返回和锁复核后，重新读取 disposition 的 externalRefundObserved/conflict/blockingReasons；只有当前仍允许自动退款才写 `auto_refunded`，否则成功结果也落 `manual_review_queued`，且后续 replay 不重复 execute。
  - `freezeCartForRefundReview` 同步 hold 已有订单；库存 await 后、快照写入前重新检查 frozenCarts、externalRefundSignals 和未决关系，命中时返回人工审核且不创建订单。
  - 重复投递等待首次发布失败后吞掉等待异常并继续 `ensureScheduled`，首个调用仍收到原发布错误；Outbox 发送成功/失败提交前读取当前 Map，尊重并发 `voided`。
  - Waitlist 对已 `notified` 条目检查既有 restock Outbox，pending 时调用 `ensureScheduled`；不会重复创建消息或重复增加通知计数。
  - 新增 5 个 R18 回归，覆盖上述全部时序。**主会话门禁**: 根 build 通过；支付 **100/100**、支付+幂等+通知 **124/124**；默认无 PG **259 passed / 6 skipped**；真实 PostgreSQL 16.16 **17 文件 / 264 passed / 0 skipped**，迁移 7/7。
  - **边界**: 这些仍是单进程 Map/锁/在途 Promise 语义，不是 PG 条件更新、跨实例 fencing 或持久恢复；void 不撤回已经到达第三方的实际发送。等待全新 R19，不得提前关闭 T-301。

### R19 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R19）
- **Result**: `fail`（AC-2 **2/5**；AC-7 **4/5**；AC-8 **3/5**；无新增 critical/high，2 medium + 1 low）
- **独立确认关闭**: R18 五个原反例——共享退款结果覆盖人工审核、库存等待期间冻结、首次发布等待失败、void 在途消息、restock 首次发布失败后滞留——均未复现/已关闭；这不是对 R10–R17 全部历史项的逐一终核。
- **R19-F1 / medium**: 首次库存 `await` 期间可变 cart 被修改，订单仍可能使用旧 `totalAmount=98`，却携带新 variant/quantity/address/email。该反例通过公开 core API 复现，不是现有 Demo HTTP 利用链。
- **R19-F2 / medium**: `auto_refunded` 的提前返回会吞掉后续 provider 退款信号，包括不同的 `refundTarget=ch_second_refund`，可能继续保持自动退款终态而没有新审核。
- **R19-F3 / low**: P-06 退款在途期间冻结 cart，不影响随后的成功提交；真实 Processor/Inbox 最终 `processed/auto_refunded`，冻结只在订单已存在时同步 hold，不能覆盖退款提交。
- **AC-8 文档偏差**: `PAYMENT-WEBHOOKS.md` 对部分防护和退款语义表述过宽，需要明确内存状态、可变对象、退款级归因和真实渠道边界。
- **R19 主会话修复证据（待 R20 独立确认）**:
  - `completeCartOnce` 在任何外部 await 前结构化克隆 cart，并对调用方原始对象与克隆内容做二次 hash 比较。hash 覆盖 `cartId/email/customerId/locale/currency/ totals/items（variant/SKU/title/quantity/unitPrice/salesMode/isPublished）/shipping/billing`；不包含会随库存扣减回读变化的 `availableInventory`。首次扣减期间发生替换时写 `CART_CHANGED_AFTER_INVENTORY_DEDUCTION` 并抛 409，不写订单快照；已有扣减记录的后续重试仍复核内容与金额。
  - 外部退款登记不再因 `auto_refunded` 提前返回而跳过。按 provider + canonical payment signal 记录已见 refund target，保留 `observedRefundTargets`、`externalRefundObserved` 和 `PROVIDER_REFUND_RECEIVED`；已有订单转 `manual_hold`，自动退款后的新信号/新目标将处置改为 `manual_review_queued`。`resolveRefundDisposition` 只有在无外部观察、无意图冲突、无 provider 退款阻断时才允许 `auto_refunded` 快速返回。
  - 退款成功提交前重新检查冻结；`frozenAtCommit` 与外部退款/冲突一样禁止自动解决，写 `UNVERIFIED_REFUND_RELATIONSHIP`，成功渠道结果也只落人工审核。P-06 outcome 将人工审核原因带给 Processor；未决关系和 `refund_pending` 仍 deferred。人工审核工单沿用既有 Inbox processed 语义，不把它伪称为需要无限退避的 unknown；新增真实 Processor/Inbox 重放断言：processed 但无订单、无库存扣减、无第二次退款 execute。
  - 新增 3 个 R19 回归，F1 同时覆盖商品/数量/金额/email/address/cartId/发布状态变化，F2 包含 core 与真实 Processor/Inbox，F3 使用真实 Inbox 并断言 deferred 和异常。`PAYMENT-WEBHOOKS.md` 已同步。
  - **最终代码门禁**: 根 `pnpm run build` 通过（8 个构建项目）；`commerce-core typecheck` 通过；支付 **103/103**、支付+幂等+通知 **127/127**；默认无 `TEST_DATABASE_URL` **17 文件 / 262 passed / 6 skipped**；真实 PostgreSQL 16.16 **17 文件 / 267 passed / 0 skipped**，迁移 7/7。
  - **边界**: 没有新增 provider 退款单 ID 持久化或退款金额/内部操作归因；同组重复/自身退款回环与真实第二笔退款尚不能可靠区分，当前对未完成归因的后续信号保守转人工。观察集合仍为进程内 Map；没有真实 Stripe/PayPal 退款、PG 业务仓储、跨实例 fencing 或持久 worker。等待全新 R20，不得提前关闭 T-301。

### R20 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R20）
- **Result**: `fail`（AC-2 **1/5**；AC-7 **4/5**；AC-8 **3/5**；R19-F1 high、R19-F2 medium 未关闭，另有 alias target 合并 low）
- **R20 独立验证**: 支付 103/103、默认 262 passed/6 skipped、`-t "R1[0-8]-"` 44/44、embed/client/components/markets 七文件 54/54；core 与 kit typecheck 通过。两个主反例均由 reviewer 用独立 Node/tsx 时序实际复现，而非仅静态推断。未独立重跑根 build、真实 PG 267 项或 provision。
- **R19-F1 未关闭 / high**: 首次 409 后，把同一 PI 重试到 `cart_substituted` 会按新 cart 再扣一次库存，并创建新邮箱/地址的 `confirmed` 订单；恢复原 email 后重试也可直接成单。原因是阻断只记在原 cart/异常上，库存操作按 cart 查找，没有支付组级对账状态。
- **R19-F2 未关闭 / medium**: `cartId=null` 且已有 P-06 `auto_refunded` 时，cartless `ch_second_refund` 在 target/disposition 登记前提前返回；后续成功事件可 processed，且没有新的 `PROVIDER_REFUND_RECEIVED` 异常。cart-linked 原反例已关闭。
- **R19-F3 原反例关闭**: 退款提交前 freeze 检查有效，真实 Processor 将未决关系转 deferred。
- **R20-low**: `reviewedRefundTargets` 以初始 alias 为 key，ch→PI 后旧 target 不迁移；实测旧 `re_a` 留在孤立 key。未证明单独造成重复退款。
- **AC-8**: `PAYMENT-WEBHOOKS.md:98` “不会被提前返回吞掉”被 cartless 反例推翻；其余真实渠道/PG/worker/浏览器边界仍成立。
- **R20 主会话修复证据（待 R21 独立确认）**:
  - 新增 `inventoryReconciliationBlocks`，以 provider + canonical payment group 保存需人工对账的 cart 集合。首次内容变化写阻断并 409；同组后续任意 cart、恢复原 cart 或 Inbox 重放均在库存扣减/订单快照之前 409，并记录本次 cart。若该组已有订单则 `manual_hold`。alias 合并时迁移阻断集合；按组隔离，不冻结同车其他支付。当前没有自动清除接口，`reconcileInventoryOperation` 不能解除内容冲突。
  - cartless 外部退款先登记全局 target，再决定是否缺少 cart；若 canonical 组已有 disposition，则更新它，否则全局 target 在后续 cart 合并时写入 `externalRefundObserved/blockingReasons/observedRefundTargets`。`resolveRefundDisposition` 和退款执行前阻断均考虑全局 target。`refund_pending` 同 target 保持原查询/退避，新 target 或 `auto_refunded` 后信号转人工。
  - alias 迁移重键并合并 `reviewedRefundTargets`，同时合并各 disposition 的 `observedRefundTargets`。
  - 新增 3 个 R20 回归，且已在未修代码上确认 3 个均失败；修复后覆盖换车、恢复原 cart、真实 Processor/Inbox、只扣一次库存、无订单/无第二次退款 execute、cartless 异常与 alias 合并。
  - **最终代码门禁**: 根 build 通过；core typecheck 通过；支付 **106/106**、关联 **130/130**；默认 **17 文件 / 265 passed / 6 skipped**；真实 PostgreSQL 16.16 **17 文件 / 270 passed / 0 skipped**。文档已修正为支付组级持续阻断和 cartless 全局信号。
  - **边界**: 阻断/目标集合仍是进程内 Map，重启丢失；没有人工解除 API、PG 持久唯一约束、跨实例 fencing 或退款级自我回环归因。等待全新 R21，不得提前关闭 T-301。

### R21 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R21）
- **Result**: `fail`（AC-2 **3/5**；AC-7 **4/5**；AC-8 **3/5**；仅 1 个 medium 新变体）
- **独立确认关闭**: R20-F1 换 cart/恢复/真实 Inbox 原反例关闭；R20-F2 cartless 第二 target 原反例关闭，cartless 先于成功、pending、同/新 target、多步 alias 抽查未见丢失或重复 execute；R20-low target 合并关闭；R19-F3 仍关闭。R10–R19 命名回归 **47/47**，快照/Outbox 一次性失败后原样重试、unknown 显式对账、同车异支付组、跨 provider 隔离和并发首次 409 抽查未发现新的可复现绕过。
- **R21-new-1 / medium**: alias 合并库存阻断时只迁移 cart Set，没有 hold canonical 组已有订单。独立时序：`pi_existing` 先成 `confirmed` 单；`ch_late` 在另一 cart 首次库存 await 时改 cart 得 409；绑定 `ch_late -> pi_existing`；真实 Inbox 重放为 deferred，但 `pi_existing` 订单在绑定后及重放后仍 `confirmed`，仅新增异常。无第二次库存扣减，但后续履约/查询可能仍视为正常。
- **R21 主会话修复证据（待 R22 独立确认）**:
  - 新增 `holdOrderForInventoryReconciliation` 统一检查 provider + canonical payment group 是否有阻断；新订单登记、`restoreCompletedOrder` 和 alias 迁移完成后均调用。alias 调用位于预检成功及订单/阻断迁移之后，因此同时覆盖“已有 target 订单 + source 阻断”和“target 已有阻断 + source 订单迁入”，且不在预检失败路径误改订单。命中时立即 `manual_hold` 并写 canonical cart/payment ref 的 `CART_CHANGED_AFTER_INVENTORY_DEDUCTION/manual_review_queued` 异常，不改不可变订单快照。
  - R21-F1 回归覆盖两个方向：先成单、再制造 ch_late 冲突、绑定，断言绑定完成瞬间即 `manual_hold` 且异常存在，真实 Processor/Inbox 重放 deferred、状态不恢复、两条支付路径合计仅一次对应库存调用；另在独立 context 中让 target 先冲突、source 已有 confirmed 订单，绑定后断言订单迁入 canonical 时立即 hold。
  - **最终代码门禁**: 根 build 通过；core typecheck 通过；支付 **107/107**、关联 **131/131**；默认 **17 文件 / 266 passed / 6 skipped**；真实 PostgreSQL 16.16 **17 文件 / 271 passed / 0 skipped**。
  - **未独立复核**: R21 reviewer 未重跑真实 PG；本轮主会话已重跑。真实渠道、PG 业务仓储、常驻 worker、浏览器 E2E、跨实例与重启持久化仍是已知边界。等待全新 R22，不得提前关闭 T-301。

### R22 · 2026-12-14

- **Reviewer**: 全新只读 independent reviewer（R22）
- **Result**: `pass`（无新 critical/high/medium/low 可复现 finding；AC-1 **5/5**、AC-2 **4/5**、AC-3 **4/5**、AC-4 **4/5**、AC-5 **4/5**、AC-6 **5/5**、AC-7 **4/5**、AC-8 **4/5**）
- **历史项全部关闭**: R21-new-1 经独立原时序和反向时序复现验证为 CLOSED，绑定后立即 `manual_hold`、canonical 异常存在，真实 Processor/Inbox 重放 deferred，不恢复 confirmed、不二次扣库存或创建第二单；R20-F1 换车/恢复/Inbox、跨支付组与 provider 隔离通过；R20-F2 cartless 第二 target 与后续成功事件通过；R20-low 多步 alias/重复绑定 target 保留通过；R19-F3 在途退款冻结与真实 Inbox deferred 通过。
- **补充攻击面**: 多步库存阻断迁移、`restoreCompletedOrder` 恢复即 hold、双单预检失败不迁移 alias/订单、间接 alias 链、并发冲突绑定、同 pending target 稳定键、快照/Outbox 一次性失败后原样重试均通过。一条关于“新 target 转人工后首次 unknown 退款仍按原键 pending”的临时断言经核对 R12-F3 契约与文档，确认是预期只读收敛行为，未列为缺陷。
- **独立验证**: 支付 **107/107**；R10–R21 命名筛选 **51 passed / 56 skipped**；embed/action/client/components/styles 与 demo markets/themes 七文件 **54/54**；默认全量 **17 文件 / 266 passed / 6 skipped**；根 build 八个 workspace 成功；kit ESM/IIFE、exports/types/服务端依赖扫描和 IIFE mount/unmount smoke 通过。独立临时探针均已删除，`git diff --check` 通过，无遗留文件。
- **未覆盖与边界**: 未重跑真实 PostgreSQL（主会话同一最终代码已验证 **271/271**）；未执行真实浏览器视觉/跨浏览器 E2E，因此 AC-4/5/7 未给满分。内存状态、PG 业务仓储/跨实例 fencing、持久 worker、真实渠道沙箱、退款单级归因等限制不变；T-203/T-205 原始 WBS 不因此关闭。
- **结项结论**: 总体 PASS 且 AC-7/AC-8 均为 4/5，满足 T-301 结项条件。主会话据此将 T-301 标 `[x]`、README 完成数 8→9、总里程碑 8/24→9/24；Phase 3 为 1/3，T-302 解除前置等待。

