# M2-1 门禁、重试、重派与持久暂停验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2026-12-31T18:52Z` 至 `18:59Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：策略化执行/完成风险门禁、可配置重试/退避/执行与评审 SLA/评审轮次、连续失败席位隔离与重派、持久暂停/恢复、Owner API 权限、工作台策略面板与响应式布局；含真实 DSH 的 `SIGKILL` 重启保持与连续隔离恢复。

## 实现与验证范围

### 策略模型与权限

`policy` 扩展为以下字段，旧聚合和旧 `policy.updated` 事件重放时补齐默认值；`policy.update` 支持部分嵌套更新，未给出的字段保持原值。

| 字段 | 默认值 | 允许范围 / 说明 |
|---|---|---|
| `assignment.mode` | `auto` | `auto` / `manual` |
| `review.maxCycles` | `2` | 1–20 |
| `retry.maxAttempts` | `2` | 0–20，表示允许的额外重试次数 |
| `retry.backoffBaseMs` | `30000` | 1000–3600000 |
| `retry.backoffMaxMs` | `300000` | 1000–3600000，且不得小于 `backoffBaseMs` |
| `retry.quarantineAfterFailures` | `3` | 1–20 |
| `retry.quarantineMs` | `300000` | 1000–3600000 |
| `sla.executeMs` | `600000` | 1000–86400000 |
| `sla.reviewMs` | `1200000` | 1000–86400000 |
| `gates.executionRisks` | `['high']` | 去重后的 `low` / `medium` / `high` 数组，可为空 |
| `gates.completionRisks` | `['high']` | 去重后的 `low` / `medium` / `high` 数组，可为空 |

`policy.update`、`project.pause`、`project.resume` 都属于 owner 命令。`CoreService` 的 agent、Outbox 内部与 Timer 通道对这三类命令均返回 `invalid_command`；真实 DSH 页面使用 owner 会话，未认证的 bootstrap 与命令请求返回 HTTP 401。

### 风险门禁

- 显式 `requiresApproval` 始终要求执行前批准，不受风险配置清空影响。
- 风险门禁同时匹配工作项 `risk` 与目标 `risk`；命中 `executionRisks` 时在执行前进入门禁，命中 `completionRisks` 时在完成后进入门禁。
- Actor 的执行顺序为：自动结算 `reported` 运行 → 依赖解锁 → 自动执行门禁 → 执行自动分派/评审自动分派与创建。新增内部事件 `workItem.gateRequired`，命令结果通过 `autoGated` 返回被门禁的工作项；策略收紧时已经 `ready` 的工作项会立即被门禁。
- 工作项新增 `executionGateResolved`；门禁决定（批准或拒绝）后置为 `true`，避免批准后被同一策略再次门禁。`workItem.assigned` 断言当前没有未决执行门禁。
- 门禁继续使用 M1-7 的 `gate` 异常与异常收件箱，选项为 `approve` / `reject`；拒绝后进入 `gate_rejected`，批准后继续自动分派或解锁后续流程。

### 重试、退避、SLA 与评审

- 执行失败仍由持久 `run.retry` Timer 驱动，但退避使用 `policy.retry.backoffBaseMs` 与 `backoffMaxMs`，重试上限使用 `policy.retry.maxAttempts`。
- 执行 Run 与评审 Run 的 `run.sla` / `review.sla` 分别使用 `policy.sla.executeMs` / `reviewMs`。
- 评审驳回后的自动返工与耗尽使用 `policy.review.maxCycles`。
- 重试耗尽、不可重试、评审耗尽/评审失败等继续进入 owner 异常收件箱，由现有 `exception.resolve` 选项继续推进或取消。

### 席位隔离与重派

- 席位新增 `failureStreak`、`quarantined` 与 `quarantineUntil`。失败 Run 的席位累加连续失败；成功结算重置 streak；达到 `quarantineAfterFailures` 时置为隔离并设置 `now + quarantineMs` 的恢复时间。
- `planAutoAssignments` 与 `planAutoReviews` 跳过隔离中的席位；其它满足角色、能力与容量的席位仍可被选择，从而让后续工作项或重试重派到其它席位。前端手动分派候选同样排除隔离席位。
- Actor 为隔离席位规划 `seat.recover` Timer；TimerManager 触发 `timer.fired`，reducer 在隔离到期后恢复席位并清零 streak。
- owner 在异常收件箱选择 `retry` 或 `retry_review` 时，会先清除失败 Run 所属席位的隔离（显式 owner 覆盖），再恢复工作项的后续流程。
- 同一席位可以反复隔离。`seat.recover` 因此是 Timer `kind`/`refId` 唯一性的显式例外：新隔离周期可以创建新的 `seat.recover`，旧 Timer 保留用于审计。`timer.fire` 为 `seat.recover` 携带 `untilAt`（等于该 Timer 的 `dueAt`），reducer 仅当 `seat.quarantineUntil === untilAt` 时清除隔离；旧恢复 Timer 不会提前结束新隔离。其它 Timer（`run.sla`、`run.retry`、`review.sla`）仍保持 kind/refId 唯一。

### 持久暂停 / 恢复

- 新增 owner 命令 `project.pause` / `project.resume` 与事件 `project.paused` / `project.resumed`。项目默认 `schedule: running`，暂停时保存 `pausedAt`、`pausedBy`、`pauseReason`，恢复时清空。
- 暂停期间 `planAutoAssignments` 与 `planAutoReviews` 返回空：不自动分派、不自动创建评审；已创建的 Run、Timer、重试等待、SLA 超时与异常处理继续推进。owner 仍可手动分派、处理异常或取消工作项。
- 暂停状态保存在项目聚合中，`SIGKILL` 重启后保持；`project.resume` 在同一命令的自动步骤中重新分派等待项。

### 工作台

- 新增“调度策略”面板，位置在异常收件箱之后、主栅格之前。面板显示“自动推进中 / 自动推进已暂停”状态与暂停/恢复按钮，提供风险门禁复选框、重试/退避/隔离阈值与时长、评审轮次、执行/评审 SLA（以秒输入、按毫秒保存）以及原有分派模式控制。
- 表单校验与后端口径一致：非法数值或退避上限小于首次退避时禁用保存并给出提示；保存/暂停后刷新 core 并显示“策略已保存。”“已暂停自动调度。”“已恢复自动调度。”。
- 保存策略使用普通 `.smn-btn`，每屏唯一主操作仍是“创建目标”。
- 席位行显示“隔离中至 HH:MM”或“连续失败 N 次”；项目 meta 在暂停时显示“自动推进已暂停”；手动分派候选排除隔离席位。
- 界面沿用 `ui-motion` / `unslop`：新增 200ms 状态反馈进入动效（`opacity` + 2px `translateY`，按 `schedule` 重播），`prefers-reduced-motion` 下关闭。详细动效记录见 [UI-MOTION.md](UI-MOTION.md)。

## 自动化测试结果

- `pnpm test`：**118 项通过**，0 失败。
- `pnpm run check`：通过（含 Client 与 Host 语法检查）。
- 新增/扩展覆盖：
  - `tests/domain.test.mjs`：策略字段解析、范围与风险数组校验、旧数据重放、风险门禁、项目暂停、席位隔离与 `seat.recover`。
  - `tests/actor.test.mjs`：策略收紧后 ready 项被门禁并进入收件箱；暂停状态跨 Actor 重建保持，恢复命令在同一批次内自动分派。
  - `tests/policy-flow.test.mjs`：可配置重试/退避/执行 SLA；连续失败隔离、重派到其它席位与恢复；owner `retry` 清除隔离且旧恢复 Timer 不清除新隔离；可配置评审 SLA/轮次；暂停期间到期的重试 Timer 不提前分派，恢复后继续。
  - `tests/core-service.test.mjs`：`policy.update` / `project.pause` / `project.resume` 拒绝 agent、Outbox 内部与 Timer 调用者。
  - `tests/commit-store.test.mjs`：允许同席位多条 `seat.recover` Timer，并保持原有 `run.sla` 重复拒绝断言。
- `policy-flow` 测试使用可推进时钟与真实 `CommitStore` 校验，因此覆盖了退避与 SLA 的精确到期顺序，而不是只断言最终状态。

## 真实 DSH 验证

隔离环境：临时 `DSH_HOME`、自定义 web profile `next-m21`、本仓库 `link:` 安装、独立端口。为了验证连续隔离的修正，测试期间重启 DSH 加载最新后端后补跑 phase4。真实 DSH 没有模型 API key，使用假席位仅用于触发真实 Outbox 的 `session/not-found` 投递失败；模型 Turn 驱动的策略流程不在本轮范围。

### Phase 1：工作台策略、暂停与风险门禁

- 真实页面打开工作台，先通过分派模式按钮切到手动分派。
- 通过工作台保存策略：评审轮次 3、重试上限 1、首次退避 15 秒、最大退避 120 秒、连续失败隔离阈值 2、隔离时长 60 秒、执行 SLA 300 秒、评审 SLA 600 秒、完成后风险门禁为 `medium` + `high`；回执显示“策略已保存。”。
- 通过工作台暂停：`schedule: paused`、`pausedBy: owner`、`pauseReason: 工作台暂停自动调度`。
- 暂停后切回自动分派，等待中的工作项仍为 `ready`、`waitingOn.kind = assignment`；该工作项的执行 Run 数与投递效果数均为 0。
- 通过 Owner API 创建高风险工作项：回执返回 `autoExceptionsOpened`，异常 `kind = gate`、`options = ['approve', 'reject']`；收件箱显示“人工门禁 · M2-1 高风险门禁项”。
- 页面无 pageerror/console error；页面截图见 `workbench-m2-1-paused-gate.png`。

### Phase 2：`SIGKILL` 重启保持、未认证 401、恢复与响应式

- 用 `kill -9` 杀掉 DSH 进程后，以同一 `DSH_HOME` 重启：`schedule` 仍为 `paused`，暂停原因与 `pausedBy` 保持；保存过的策略保持；`ready` 工作项仍无 Run；高风险门禁异常仍为 open，工作项仍为 `waiting_human/gate/execution`。
- 未认证请求：`/core/bootstrap` 与 `/core/commands` 均返回 401。
- 点击“恢复自动推进”：`project.resume` 回执返回 `autoAssignments`，包含 `workItemId`、`seatId: seat_m21_ui` 与新 `runId`；`schedule` 恢复 `running`，工作项变为 `assigned`，Run 为 `queued`，Outbox 有 pending 效果。随后通过 `workItem.cancel` 取消两个测试项，open 异常归零。
- 宽度探测（`document.documentElement.scrollWidth === innerWidth`）：375、390、768、1280、1440 全部无横向溢出。1440 下策略面板宽 1096px、双列各 519px；390 下宽 358px、单列 324px。
- 动效计算值：策略状态 `animationName = smn-policy-state-in`、`animationDuration = 0.2s`、`animationTimingFunction = cubic-bezier(0.22, 1, 0.36, 1)`；按钮 `transitionDuration = 0.15s`（四个属性）。`prefers-reduced-motion: reduce` 下状态 `animationName = none`、按钮 `transitionDuration = 0s`。
- 页面无 pageerror；console error 仅两条，来自脚本故意发出的未认证 `fetch` 请求（401），不是页面自身请求。

### Phase 3：假席位连续失败、隔离与自动恢复

- 假席位 `seat_m21_ui`（sessionId `session_m21_fake_ui`）在两次真实 Outbox 投递失败（`session/not-found`）后 `failureStreak = 2`、`quarantined = true`、`quarantineUntil = 2026-12-31T18:54:42.152Z`。
- 失败的工作项 A 进入 `waiting_human/input/not_retryable`；另一个工作项 B 因席位隔离保持 `ready`，未创建 Run。收件箱显示 `not_retryable` 异常与“重试 / 取消工作项”；席位行显示“策略验证席 | …_fake_ui · backend · 隔离中至 02:54”（本地 UTC+8 显示）。
- 隔离到期后从存储确认：`seat_m21_ui` 为 `quarantined = false`、`failureStreak = 0`、`quarantineUntil = null`；`timer_seat_recover_seat_m21_ui` 的 `firedAt = 2026-12-31T18:54:42.177Z`。
- 页面无 pageerror/console error；截图见 `workbench-m2-1-quarantine.png`。

### Phase 4：连续隔离时旧恢复 Timer 不提前解除新隔离

为覆盖 `seat.recover` 可重复与 `untilAt` 保护，重启 DSH 加载最新后端后，用 `quarantineAfterFailures = 1`、`quarantineMs = 20 秒`、`maxAttempts = 0` 创建新的假席位 `seat_m21_stale2` 与工作项：

1. 第一次投递失败后席位隔离，`quarantineUntil = 18:59:12.418Z`，并创建恢复 Timer（id `timer_seat_recover_seat_m21_stale2`，`dueAt = 18:59:12.418Z`）。
2. 在第一次隔离到期前等待约 6 秒，owner 通过 `exception.resolve` 执行 `retry`；隔离被清除，第二次投递再次失败，席位在新的期限 `18:59:18.925Z` 再次隔离。
3. 此时同一席位有两条 `seat.recover` Timer：旧 `dueAt = 18:59:12.418Z`，新 `dueAt = 18:59:18.925Z`。
4. 旧 Timer 在 `18:59:12.433Z` 触发；到 `18:59:13.951Z` 检查时席位仍为 `quarantined = true`、`quarantineUntil = 18:59:18.925Z`，证明旧 Timer 没有提前解除新隔离。
5. 新 Timer 在 `18:59:18.938Z` 触发后席位恢复：`quarantined = false`、`failureStreak = 0`、`quarantineUntil = null`，两条恢复 Timer 都已 `firedAt`。
6. 工作项仍为 `waiting_human/not_retryable`（有 open 异常）；取消后 `openExceptions = 0`。页面无错误。

这一轮验证了 M2-1 为连续隔离加入的 `seat.recover` 可重复性与旧 Timer 保护，同时没有破坏其它 Timer 的唯一性约束。

## 界面与截图

- `docs/workbench-m2-1-policy.png`：1440px 策略面板（1096×472，面板局部）。
- `docs/workbench-m2-1-paused-gate.png`：暂停 + 高风险门禁的完整工作台（1440×1800）。
- `docs/workbench-m2-1-paused.png`：`SIGKILL` 重启后的暂停状态、异常收件箱与策略值（1440×1800）。
- `docs/workbench-m2-1-quarantine.png`：席位隔离与 `not_retryable` 收件箱（1440×1800）。
- `docs/workbench-m2-1-mobile.png`：390px 策略面板（358×930，面板局部）。

## 限制与未实现项

- 本轮未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。未验证升级期间的数据保留；`SIGKILL` 重启后的策略与暂停保持已在本轮验证。
- 真实 DSH 验证没有模型 API key：门禁、暂停、隔离与恢复通过工作台/Owner API 和真实 Outbox 投递失败触发，没有让模型自主走策略流程。重试次数/退避/SLA/评审轮次的精确时序由 `tests/policy-flow.test.mjs` 覆盖，未在真实 DSH 上等待完整 SLA 或多次退避。
- 真实 DSH 的 Phase 3/Phase 4 使用假会话 id 触发 `session/not-found`；这不是完整的 DSH 会话执行，不代表真实模型的汇报/评审行为。真实模型端到端仍以 M1-8 为基础。
- 本轮未新增 owner 手动覆盖命令 `run.cancel`、`run.retry` 或 `item.reassign`；这些命令仍未加入 Owner API 白名单。现有的异常收件箱 `retry` / `cancel` 与 owner 手动分派继续工作。
- M2-1 时活动会话/等待审批会话的 SLA 只催办一次；后续 P1 任务 4 已加入可配置的 `sla.escalationMs`、持久二次检查与 owner 升级路径（见 [VERIFICATION-SLA-ESCALATION.md](VERIFICATION-SLA-ESCALATION.md)），M2-1 本身未包含该升级路径。
- `seat.recover` 之外的 Timer 仍按 kind/refId 唯一；`seat.recover` 的多 Timer 行为是为连续隔离保留审计记录而做的显式例外。
- 未在本轮实现 M2-2（预算/并发/Token 上限）、M2-3（约束分级）、M2-4（完整移动端交互）、M2-5（会话内工作视图/诊断时间线）与 M2-6（完整空/加载/失败态）；390px 仅验证策略面板与工作台的横向溢出，未验证所有移动端交互。
- 未在真实 DSH 上验证跨 principal 的 HTTP 越权；owner 命令隔离由 `tests/core-service.test.mjs` 覆盖，未认证 401 已在本轮验证。

## 文件

- [client.js](../client.js)
- [host/domain/model.js](../host/domain/model.js)
- [host/application/actor.js](../host/application/actor.js)
- [host/application/commands.js](../host/application/commands.js)
- [host/application/timer-manager.js](../host/application/timer-manager.js)
- [host/infra/commit-store.js](../host/infra/commit-store.js)
- [tests/policy-flow.test.mjs](../tests/policy-flow.test.mjs)
- [tests/commit-store.test.mjs](../tests/commit-store.test.mjs)
- [UI 动效与 unslop 记录](UI-MOTION.md)
- [M1-7 验证记录](VERIFICATION-M1-7.md)
- [M1-8 验证记录](VERIFICATION-M1-8.md)
