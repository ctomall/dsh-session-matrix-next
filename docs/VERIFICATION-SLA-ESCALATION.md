# SLA 二次升级验证记录（后续目标 P1 任务 4）

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；M1-8 证据生成于 `2027-01-01T13:27:31Z`，原型对齐证据生成于 `2027-01-01T13:28:31Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：活动/等待审批会话在首次 SLA 催办后的持久二次检查与 owner 升级路径，包括策略配置、二次检查空闲失败、活动会话升级、owner 继续/取消、正常完成后的自动关闭、通知标签，以及 M1-8/原型对齐回归。

## 实现

### 策略与持久定时器

- 策略 `sla` 新增 `escalationMs`：默认 120 秒，范围 1 秒–24 小时；`policy.update` 支持部分更新，`policyFormFrom` 与表单校验同步。旧聚合、压缩基线或历史策略缺少该字段时，`slaPolicyOf` 返回默认值；不变量允许字段缺省但拒绝非法值，避免旧数据加载失败。
- 首次 `run.sla`/`review.sla` 检查行为保持：会话空闲且无汇报/结论时以 `no_report`/`no_verdict` 失败并进入既有重试/评审失败路径；会话运行、排队、等待审批时只催办一次（稳定 `smn-nudge:<timerId>`），并在 `timer.fired` 中记录 `nudged: true`。领域写入 `run.slaNudgedAt`。
- Actor 在 `slaNudgedAt` 存在、运行仍为 delivered/active 且无汇报/结论、尚未升级时，持久安排一个 `run.sla.escalation` 或 `review.sla.escalation` Timer，到期时间为 `slaNudgedAt + policy.sla.escalationMs`。Timer 按 `kind/refId` 唯一；重启后由现有 `timer.reconcile` 恢复。
- 二次检查到期时，TimerManager 再次读取真实 DSH 会话状态。若已空闲，仍按 `no_report`/`no_verdict` 失败；若仍运行、排队、等待输入或无法确认状态，Reducer 记录 `run.slaEscalatedAt`。二次检查不发送第二条催办，不重新投递工作单，不取消或判失败运行。

### Owner 收件箱升级

- `workItemExceptionSpec` 为已设置 `slaEscalatedAt` 的 delivered/active 运行派生 `sla_escalated` 异常，`reason` 为 `execute_sla_escalated` 或 `review_sla_escalated`，`options` 为 `['continue', 'cancel']`。异常由 Actor 的既有异常对账在同一命令批次中打开；每个工作项仍最多一个 open 异常。
- `exception.resolve` 支持该异常：`continue` 清除 `run.slaEscalatedAt` 并保持工作项/运行活动，不重新打开异常；`cancel` 走既有取消路径结束工作项与运行。`workItem.cancel`、`workItem.supersede` 等既有取消路径继续关闭异常。
- `run.reported`（执行汇报，包括 blocked）与 `review.completed`（评审结论）会在 base event 中自动把同运行的 open `sla_escalated` 异常标记为 `auto_resolved`，避免“运行已结束但异常仍 open”的不变量冲突。已分派运行在二期检查前完成的，未触发 Timer 触发后无副作用。
- 新增异常 kind、UI 标签、选项、诊断标签与 webhook 标签；未新增存储域、聚合 schema 或 HTTP 命令。

### UI 与会话视图

- 设置-策略页“超时”分组新增“催办后升级”字段，文案说明首次催办后按间隔复查、仍活动则升级到收件箱；保存通过既有 `policy.update`。
- 工作台收件箱展示 `sla_escalated` 为“SLA 升级”，处理抽屉提供“继续等待”和“取消工作项”（取消仍有既有二次确认）；异常仍可“稍后/查看工作项”。
- 诊断时间线、结构化日志、webhook 通知使用“SLA 升级”标签；`run.sla.escalation` / `review.sla.escalation` 使用“执行 SLA 升级” / “评审 SLA 升级”。会话工作视图的截止时间投影包含二次检查 Timer。
- 不新增页面、路由、一级页签或关键帧动画。

## 验证结果

### 自动化测试

- `pnpm test`：**212 项通过**，0 失败。
  - `SLA nudges a running session once, then escalates to the owner without failing it`；
  - `SLA nudges a waiting for approval session once, then escalates to the owner without failing it`：覆盖持久二次检查、`sla_escalated` 异常、重复 tick 不重复催办、owner `continue` 后保持运行并清空升级标记；
  - `configured SLA escalation rechecks an idle session at the second deadline and starts a retry`：验证 2 秒执行 SLA + 3 秒 `escalationMs`，二次检查发现空闲后按 `no_report` 失败并进入重试；
  - `review SLA second check escalates an active review instead of failing it`：验证评审运行的同一路径及 `review_sla_escalated`；
  - `owner can cancel an active run from an SLA escalation exception`：验证 owner `cancel` 结束运行/工作项且不再有 open 异常；
  - `a report after an SLA escalation closes the owner exception automatically` / `a review verdict after an SLA escalation closes the owner exception automatically`：验证正常完成自动关闭升级异常；
  - `policy updates expose gates, retry, review and SLA settings with validation and replay` 覆盖默认值、`escalationMs` 更新与范围校验；通知测试覆盖“SLA 升级”标签。
- `pnpm run check`：通过。

### 真实 DSH M1-8

- `node tests-e2e/m1-8/run.mjs`：**9 个场景全部通过，共 175 项断言**。新增 `sla-escalation` 6 项：
  1. 策略持久化 `executeMs=2000` 与 `escalationMs=8000`；
  2. 首次检查只催办一次、`slaNudgedAt` 存在、`run.sla` 已触发而 `run.sla.escalation` 仍待触发，真实会话保持运行；
  3. 二次检查打开 `sla_escalated`（`execute_sla_escalated`，选项 `continue/cancel`），Run 与工作项仍活动、`slaEscalatedAt` 存在；
  4. 二次检查前后催办 1 条、投递 `user/message` 与 `agent/inbox/spliced` 各 1 次，模型响应仍被挂起，没有重复投递；
  5. owner `continue` 后异常关闭，Run/工作项仍活动，open 异常 0；
  6. owner `workItem.cancel` 后 Run 与工作项均为 `cancelled`，open 异常 0。
- 场景使用手动分派并显式 `workItem.assign`，避免自动分派历史遗留的待安排项；先解绑协调者席位，避免自动规划干扰；模型首个工作单响应挂起使真实 DSH 会话保持活动。
- 证据：[m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)。

### 真实 DSH + Chromium 原型对齐

- `node tests-e2e/proto-alignment/run.mjs`：**41/41 通过**，0 pageerror、0 console error。
- 新增检查“设置-策略页显示可配置的 SLA 二次升级延迟”，核对默认 120 秒；其余 40 项既有检查（四页签、工作台、全部项目、目标流程、团队、约束、规划失败/重试、角色目录、依赖编辑、390px 移动端等）继续通过。
- 证据：[proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)；既有原型截图随本次完整运行刷新，本轮没有新增截图。
- 说明：SLA 升级异常的收件箱标签/选项由客户端映射、单测和真实 DSH Owner API 验证；本轮 Chromium 脚本未单独构造并断言该异常在收件箱中的渲染。

### 回归范围说明

- 由于本轮新增 `policy.sla.escalationMs` 并调整领域不变量，额外重跑 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树）：**29/29 通过**，无 pageerror/console error；旧 v2 聚合的策略缺少新字段仍能加载、迁移、回滚、旧版本继续写入、再次升级与只读降级，证据与三张截图已刷新（证据生成于 `2027-01-01T13:31:31Z`）。
- M3-5 21/21、M3-6 22/22 最近一次通过为上一轮 `main` `64c6c8b`，本轮未重跑。
- 本轮未创建新 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 仍为 v0.1.1；生产 profile 未改动。

## 限制

- 每个运行只安排一次二次升级；owner 选择“继续等待”后不再重复提醒。需要进一步处理时，owner 可在收件箱或工作项上明确取消/操作。
- 策略变更只影响之后发生的首次催办和升级时间计算；已经安排的二次检查 Timer 不会被改动。
- 首次 SLA 检查读取会话状态失败（非 session_not_found）时不催办、不判失败，也不安排二次检查；二次检查阶段无法确认状态时按活动会话升级，避免误判失败。
- 二次检查不发送第二条催办，也不重新投递工作单；活动会话仍由 DSH 继续执行。Session 状态读取和催办投递依赖 DSH 的 `sessionController.state` 与 `prompt` 接口。
- 二次检查 Timer 按要求写入项目聚合，并沿用现有 TimerManager 的启动恢复机制；本轮未单独构造该 Timer 的重启场景（M1-8 `sla-escalation` 验证了它已持久化且到期触发，通用 Timer 重启恢复由 M1-7 覆盖）。
- 二次检查/升级的收件箱 UI 没有独立 Chromium 断言；其标签/选项复用既有通用收件箱抽屉。策略字段可见性已由原型对齐脚本验证。
- 未创建新 Release，生产 profile 未改动；生产 GUI 仍运行已发布的旧版，不含本轮 SLA 升级字段与收件箱异常。

## 文件

- [host/domain/model.js](../host/domain/model.js)
- [host/application/actor.js](../host/application/actor.js)
- [host/application/timer-manager.js](../host/application/timer-manager.js)
- [host/application/diagnostics.js](../host/application/diagnostics.js)
- [host/application/notifications.js](../host/application/notifications.js)
- [host/application/session-work.js](../host/application/session-work.js)
- [client.js](../client.js)
- [tests/timer-flow.test.mjs](../tests/timer-flow.test.mjs)
- [tests/domain.test.mjs](../tests/domain.test.mjs)
- [tests/observability.test.mjs](../tests/observability.test.mjs)
- [tests-e2e/m1-8/run.mjs](../tests-e2e/m1-8/run.mjs)
- [tests-e2e/m1-8/README.md](../tests-e2e/m1-8/README.md)
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [docs/VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)
- [docs/VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)
