# claim 分派模式验证记录（后续目标 P1 任务 5）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；M1-8 回归证据生成于 `2027-01-02T01:56:31Z`，原型对齐证据生成于 `2027-01-02T01:55:08Z`，M3-4 升级回归证据生成于 `2027-01-02T01:58:24Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：`assignment.mode=auto/manual/claim`、`matrix_work action=list/claim`、领取权限/容量/暂停校验、领取租约与超时释放、策略/工作台界面，以及 M1-8、原型对齐与 M3-4 回归。

## 实现

### 策略与领域

- `policy.assignment` 新增 `mode: 'claim'` 与 `claimTimeoutMs`（默认 120 秒，范围 1 秒–24 小时）。`assignmentPolicyOf` 对旧快照/未更新策略回退 `claimTimeoutMs`；不变量允许旧策略缺省该字段，但拒绝非法值。`policy.update` 可部分更新 assignment，合并时保留已有字段。
- 新增 agent-only 命令 `workItem.claim`（事件 `workItem.claimed`，payload `{ id, seatId, runId, claim }`）。`workItem.claimed` 只允许在 claim 模式下执行，校验工作项处于 `ready`/待分派且无执行门禁、无活动执行 Run、绑定席位、角色/能力、席位容量、项目并发、项目未暂停、席位未隔离、无需先换新，以及事件 actor 必须是该席位当前绑定的 Agent 会话。`workItem.assigned` 的既有 owner/auto 路径保持不变。
- 领取创建与分派相同的执行 Run、交付效果和席位当前工作项，同时写入 `run.claimedAt`/`run.claimExpiresAt`。领取不改变工作项 `assigned` 状态；claim 模式下 `planAutoAssignments` 不自动分派，工作项留在 `ready` 等待席位领取。
- 新增 `claim.expire` Timer。Actor 为有 `claimExpiresAt` 的 queued/dispatching/delivered/active 执行 Run 持久安排该 Timer；TimerManager 到期时：queued/dispatching 直接释放；delivered 读取 DSH 会话状态，仅当会话空闲（或会话不存在）时释放；active、reported、settled、failed、cancelled 或无活动领取的工作项不释放。
- 释放由 `timer.fired` 的 `claim.expire` 分支完成：取消未开始 Run（`cancellationReason=claim_expired`），工作项回到 `ready/assignment`，清空 assignee/评审席位和席位 `sessionWorkItemId`，释放席位和项目容量；投递效果由既有派生逻辑标记失败。释放不增加失败计数、不建立异常；工作项可被再次领取（新 Run 递增 attemptNo）。
- 租约只覆盖“领取后尚未开始”的窗口；已投递且会话仍运行/排队/等待审批的 Run 不会因租约到期被取消，继续走既有 SLA 二次升级路径。未新增聚合 schema、存储域或 HTTP 路由。

### Agent 工具与 CoreService

- `matrix_work` 的 `action` 扩展为 `list/claim/read/report`，新增参数 `workItemId`。`action=list` 在 claim 模式下返回 `assignmentMode` 与 `available[]`（该席位当前可领取的 ready 工作项）；`action=claim` 调用 `CoreService.agentWorkClaim(sessionId, workItemId)`，席位由当前会话反查，不接受模型传入 projectId/seatId。
- `agentWorkClaim` 按工作项串行化，经 `submitAgentCommand` 提交 `workItem.claim`；返回领取的 `runId`、`claimExpiresAt`、`runState`、席位和工作项摘要。权限/容量等拒绝由领域 reducer 返回稳定错误码（如 `not_your_seat`、`capability_mismatch`、`capacity_exceeded`、`invalid_transition`）。
- `agentWorkList` 新增 `available` 与 `assignmentMode`；`claimableWorkItemsForSeat` 复用席位角色/能力、容量、项目并发、暂停、门禁与换新约束。`ProjectHub` 新增 `agentWorkClaim` 路由；`SeatToolManager` 通过既有 `matrix_work` 工具暴露领取能力。
- `workbench-view` 的 minimal run 保留 `claimExpiresAt`，工作台可在领取 Run 上显示租约到期时间。

### 界面与可观测性

- 设置-策略页新增“分派方式”分组：自动分派 / 手动分派 / 领取模式（claim）与“领取超时”字段；保存经既有 `policy.update`，不新增设置分类。
- 工作台按 `assignment.mode` 调整模式说明；在领取模式下，待安排工作项的侧栏显示“领取模式：等待席位领取”，同时保留 owner 的显式手动分派作为覆盖；领取未开始的 Run 显示“领取租约至 HH:MM”。
- 诊断/客户端定时器标签新增“领取超时检查/领取租约到期”；`workItem.claimed` 进入时间线（“工作项已被领取·由席位领取·运行”）；会话工作视图的截止时间包含 `claim.expire`；任务规则文案在 claim 模式下说明等待席位领取。
- 不新增页面、一级页签或关键帧动画。

## 验证结果

### 自动化测试

- `pnpm test`：**215 项通过**，0 失败。
  - `claim mode validates actor, seat, capacity, pause and lease release`：覆盖 claim 模式不自动分派、错误 actor/角色、项目暂停、领取租约字段、席位容量、项目并发、`claim.expire` 非空闲不释放、空闲释放回 ready、释放后可再次领取，以及旧策略缺少 `claimTimeoutMs` 的默认回退。
  - `claim mode lists eligible ready work and validates seat, project capacity, pause and role permissions`：覆盖 `agentWorkList.available`、`agentWorkClaim`、无自动分派、暂停/容量/项目并发/角色能力拒绝、领取事件 actor 与 `workItemId`。
  - `claim leases release unstarted work and never interrupt an active session`：覆盖未投递领取到期释放（投递效果失败）、已投递但会话空闲时释放、活动会话的领取到期不释放、三次领取/释放后的状态与容量。
  - `matrix_work list/read resolve the bound seat and keep runs private to that seat` 与工具测试的 `action` 枚举/`claim` 分支覆盖 Agent 工具接线；`policy updates expose gates, retry, review and SLA settings with validation and replay` 覆盖 assignment 模式/租约默认值/校验。
- `pnpm run check`：通过。

### 真实 DSH M1-8 回归

- `node tests-e2e/m1-8/run.mjs`：**9 个场景、175 项断言全部通过**，无新增真实 DSH claim 场景。该回归确认 claim 的策略字段、默认 auto 路径、TimerManager 新分支和 `matrix_work` 工具描述/分发未改变既有的目标→计划→执行→评审→完成、崩溃恢复、协调者计划、席位生命周期、孤儿清理与 SLA 二次升级路径。
- 证据：[m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)。

### 真实 DSH + Chromium 原型对齐

- `node tests-e2e/proto-alignment/run.mjs`：**43/43 通过**，0 pageerror、0 console error。
- 新增 2 项检查：
  1. 设置-策略页显示自动/手动/领取分派模式与领取超时（默认 120 秒）；
  2. 保存领取模式后，工作台“待安排”项显示“领取模式：等待席位领取”，随后在设置页恢复手动分派并通过 Owner API 核对。
- 既有 SLA 延迟字段、角色目录、依赖编辑、全部项目、目标流程、团队与移动端检查继续通过。本轮没有新增截图，既有原型截图随完整运行刷新。
- 证据：[proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)。

### M3-4 升级/回滚回归

- 由于 `policy.assignment` 新增字段，额外运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树）：**29/29 通过**，无 pageerror/console error。旧 v2 策略缺少 `claimTimeoutMs`，当前版本通过 `assignmentPolicyOf` 回退默认值并完成 v2→v3 迁移、回滚、旧版本继续写入、再次升级与 v4 只读；迁移/回滚断言保持不变。证据与三张诊断截图已刷新。
- M3-5（21/21）与 M3-6（22/22）最近一次通过为上一轮 `main`，本轮未重跑。

## 限制

- claim 为拉取模式：当前没有在就绪工作项出现时自动向空闲席位发送领取通知或唤醒提示，席位会话需要主动调用 `matrix_work action=list/claim`（例如由 owner 或协调者会话提示它）。这是与自动分派模式的主要行为差异。
- 领取租约只释放 queued/dispatching 或 delivered 且会话空闲/不存在的未开始 Run；活动、排队或等待审批的会话不会被取消，之后由正常 SLA 处理。租约到期且会话仍活动的 Run 不会再次安排领取检查。
- 领取需要项目处于 running、项目并发与席位容量均未满、席位未隔离且无需换新；项目暂停期间席位不能领取。claim 模式下 owner 仍可从工作台显式手动分派。
- 每个领取 Run 的租约到期时间固定为领取时的策略值；策略变更只影响之后创建的领取。未开始领取释放不会打开异常或计入失败次数。
- 本轮没有真实 DSH Agent 调用 `matrix_work action=claim` 的端到端场景；Agent 工具、CoreService、领域 reducer、租约 Timer 均有单测覆盖，策略字段与工作台领取提示由真实 DSH + Chromium 原型对齐覆盖。
- 未创建新 Release，生产 profile 未改动；生产 GUI 仍运行已发布的旧版，不含本轮 claim 策略字段与领取提示。

## 文件

- [host/domain/model.js](../host/domain/model.js)
- [host/application/commands.js](../host/application/commands.js)
- [host/application/actor.js](../host/application/actor.js)
- [host/application/timer-manager.js](../host/application/timer-manager.js)
- [host/application/agent-tools.js](../host/application/agent-tools.js)
- [host/application/project-hub.js](../host/application/project-hub.js)
- [host/application/diagnostics.js](../host/application/diagnostics.js)
- [host/application/session-work.js](../host/application/session-work.js)
- [host/core-service.js](../host/core-service.js)
- [client.js](../client.js)
- [tests/domain.test.mjs](../tests/domain.test.mjs)
- [tests/agent-work.test.mjs](../tests/agent-work.test.mjs)
- [tests/agent-tools.test.mjs](../tests/agent-tools.test.mjs)
- [tests/timer-flow.test.mjs](../tests/timer-flow.test.mjs)
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [tests-e2e/m1-8/run.mjs](../tests-e2e/m1-8/run.mjs)
- [tests-e2e/m3-4/run.mjs](../tests-e2e/m3-4/run.mjs)
- [docs/VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)
- [docs/VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)
- [docs/VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)
