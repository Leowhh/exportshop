# Phase 2 首批任务 - Independent Review

- [x] CP-R1: 8 类状态机文档与代码一致，真实 PostgreSQL 迁移/回滚和快照保护有效
  - **Type**: `rule`
  - **Covers**: AC-1, AC-2, TR-1.1 ～ TR-1.3
  - **Evidence**: 首轮独立审查未发现迁移阻断；主会话真实 PostgreSQL 16.15 下 7 项迁移测试通过，最终全量 129/129（含真实数据库用例）。

- [x] CP-R2: Medusa HTTP 适配边界、真实演示初始化与验证证据一致
  - **Type**: `rule`
  - **Covers**: AC-3, AC-4, TR-2.1 ～ TR-2.3, TR-3.1 ～ TR-3.3
  - **Evidence**: mock 17 项通过；真实 Medusa 2.23.2 迁移、两次 seed、构建及目录/购物车/地址/配送冒烟通过。外部键不直接转发客户端 key；unknown 结果与未支持能力边界已登记。seed 生产误跑保护经 R2/R3 确认有效。

- [x] CP-R3: 组件核心交易、重试幂等和订单状态切换正确
  - **Type**: `rule`
  - **Covers**: AC-5, TR-4.1, TR-4.2
  - **Evidence**: I-1 的 action 透传和 I-3 的订单切换/迟到响应修复均在 R2、R3 通过；6 项重试/订单回归及核心组件测试通过。

- [x] CP-R4: 零样式污染、依赖边界和构建有效
  - **Type**: `rule`
  - **Covers**: AC-6, TR-4.3, TR-4.4
  - **Evidence**: CSS/依赖 4 项守卫、客户端 21 项和组件 7 项通过；最终根 `pnpm run build` 的 6 个工作区构建项目全部成功。

- [x] CP-R5: 所有 BFF 写接口强制并协调幂等，交接文档真实完整
  - **Type**: `rule`
  - **Covers**: AC-7, FR-10, TR-5.2
  - **Evidence**: I-2 在 R2 发现的 OTP 跨键重放已修复。R3 确认账号/游客新键复用均 401、同键缓存不重复执行上游、协调记录丢失后同内部 attempt 可恢复；参数冲突和 scope/subject 绕过未发现。最终看板为 24 项中完成 8 项，Session 03 交接及能力边界已更新。

- [x] CP-U1: 宿主可集成性
  - **Type**: `rubric`
  - **Covers**: TR-1.4, TR-4.5, TR-5.3, AC-7
  - **Scale**: 1-5
  - **Anchors**: 1 = 接口不可用或文档虚假；3 = 主流程可用但重试/状态/运维说明有明显缺口；5 = 类型清晰、状态完整、验证与限制可直接交接
  - **Pass Threshold**: >= 4
  - **Evidence**: R3 独立评分 **4/5**，达到阈值；真实支付 Element、跨进程持久化和若干 Medusa 原生能力仍按后续任务推进。

## Review History

### Review R1
- **Result**: `fail`
- **Evidence**: 全新独立审查者静态核对客户端、Hooks、组件、BFF 路由、迁移和种子；主会话提供真实数据库与 Medusa 验证结果。
- **Findings**:
  - I-1（actionable/high）：组件 operation 忽略 Hook 注入的 action，失败重试会生成新 Idempotency-Key。
  - I-2（actionable/high，既有 T-105 缺口）：OTP verify、OAuth、logout 等写路由未经过幂等协调，部分接口无键也可执行。
  - I-3（actionable/medium）：订单 ID 改变或请求失败时保留旧订单，可能展示上一单。
  - I-4（actionable/medium）：演示 seed 可能更新非演示库的首条 Store/渠道/库位/配送配置，需要生产误跑保护和醒目警告。
  - 文档：WBS 的“透传 Idempotency-Key”需改为符合 R-05 的内部派生口径；看板/交接待完成。

### Review R2
- **Result**: `fail`
- **Evidence**: 第二轮独立复审核对 I-1 ～ I-4 修复及真实代码路径；主会话随后补充账号/游客真实 OTP 回归。
- **Findings**:
  - I-1：`pass`。组件 mutation 已透传 Hook action，失败重试复用原 key，参数变化轮换。
  - I-2：`fail`。同键协调器回放安全，但同一 OTP 使用新幂等键仍会再次执行客户 upsert、历史订单认领并建立会话；需将一次性消费绑定到稳定的平台内部 attempt，同时允许原 attempt 恢复首次结果。
  - I-3：`pass`。订单切换、失败和迟到响应均会清空或丢弃旧订单，受控 ID 一致性已校验。
  - I-4：`pass`。seed 已具备非本地双确认、已有订单/客户阻断和覆盖开关，文档警告及脱敏证据一致。
  - 文档：`provision:dry-run` 已最终复跑通过；README 目录结构和 STATE-MACHINES 待办标记的陈旧表述已修正。

### Review R3
- **Result**: `pass`
- **Evidence**: 全新只读独立复审者对抗性核查 OTP 消费绑定、路由派生、组件重试、订单状态和 seed 保护，并运行重点 3 个测试文件（25/25）及默认全量测试（12 文件、124 通过、6 skipped）。主会话另行实际运行根构建、真实 PostgreSQL 16.15 全量测试 129/129 和开通干跑。
- **Findings**:
  - I-1：`pass`；I-2：`pass`；I-3：`pass`；I-4：`pass`。
  - 未发现 critical/high/medium 新增问题；R-01 ～ R-06、R-08、R-11 未见本轮新增违规。
  - AC-7 / 宿主可集成性：**4/5，通过**。
  - Low：复审时 README 目录说明、PROGRESS 的 128 项和 tasks 的 5/5 为陈旧表述；这些位置在 R3 返回前已由主会话修正为当前实际内容。
  - 复审未复跑真实 PostgreSQL、Medusa 或构建（遵守只读要求）；真实环境结论采用主会话本轮命令证据。内存协调/仓储、跨实例持久化和未实现的 Medusa 能力边界继续保留，不得视为已完成。
