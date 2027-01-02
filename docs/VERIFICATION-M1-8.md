# M1-8 脚本化模型端到端与崩溃恢复验证记录

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；当前证据生成于 `2027-01-02T04:55:52Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：隔离 profile 的真实 DSH + 本地脚本化模型，目标→计划→执行→评审→完成；在投递前、投递中（DSH 接受 prompt 前与接受后、回执写回前）、投递后与汇报前用真实 `SIGKILL` 杀掉 DSH，验证重启后的自动恢复、无重复与无丢失；并新增 `coordinator-plan` 场景验证目标自动启动计划 Run、协调者通过 `matrix_plan` 提交计划并创建工作项；后续补齐目标又新增 `seat-lifecycle`、`orphan-cleanup`、`sla-escalation` 与 `session-policy` 场景，验证席位创建/解绑时的矩阵工具生命周期、启动时孤儿会话归档、活动会话首次催办后的二次检查与 owner 升级路径，以及自动新增真实会话、标题/预设、显式阶段轮换与标题失败归档清理；P1 任务 7、任务 8 与任务 9 只做回归，不新增 M1-8 场景。

## 实现与验证范围

- **M1-8 原始验证轮次不新增宿主业务命令、领域状态或工作台 UI**。M1-8 把 M1-1 至 M1-7 的计划、自动分派、Outbox、`matrix_work`/`matrix_review`、依赖解锁、持久 Timer 与异常收件箱串在真实 DSH 和模型驱动的 Turn 上验证。后续补齐目标在不改动既有 M1 断言的前提下，为 M1-8 增加 `coordinator-plan`、`seat-lifecycle`、`orphan-cleanup`、`sla-escalation` 与 `session-policy` 场景；前两个沿用模型/工具侧断言，后续场景验证新增的 `seat.create`/`seat.unbind`、启动归档对账、SLA 二次检查与 owner 升级，以及会话策略的自动新增/显式阶段轮换/标题与预设/失败清理。M1-8 自身不截图。
- **新增可复现验证环境** `tests-e2e/m1-8/`：
  - `model-server.mjs`：只监听本机回环地址的 OpenAI Chat Completions 兼容脚本化模型，按请求中的工作单和工具列表确定性返回 `matrix_work read`、`matrix_work report`、`matrix_review pass` 或 `matrix_plan`；含 `/control` 接口用于在模型响应前暂停。
  - `probe/index.js`：临时 DSH 插件，负责创建执行/评审/协调者三个会话、为它们选择 `scripted/scripted-model`、按场景包装 `sessionController.prompt` 注入“DSH 接受前阻塞”或“DSH 接受后阻塞”，并周期性审计会话历史、所有在线 Agent 的矩阵工具注册状态（`liveMatrixTools`）与 Agent 预设（`liveAgentPresets`）。
  - `run.mjs`：创建临时 `DSH_HOME` 与 profile、安装当前插件、启动脚本化模型与 DSH、通过 DSH Operator Connect + Owner API 设置目标/计划/席位、注入 `SIGKILL`、正常重启或孤儿清理重启并断言结果，最后生成脱敏证据。
- **脚本化模型配置**（写在临时 profile 的 `cordis.patch.yml`，不在插件默认配置中）：provider `scripted`，model `scripted-model`，`api: openai-completions`，`baseURL` 指向本机回环模型服务，`apiKeyEnv: SCRIPTED_API_KEY`（启动 DSH 时提供哑值），并把 `agent-default-model` 指向 `scripted/scripted-model`，使自动新增的真实会话也走脚本化模型；不需要真实模型 API key。
- **自动续跑配置**：临时 profile 在 `dsh.profile.bundles` 中显式启用 DSH 自带的实验性 bundle `@deepseek-ai/dsh-session-auto-resume`，配置为 `policy: resume`、`unsettledPolicy: resume`、`settleMs: 1000`、`concurrency: 4`。
- **真实 Agent loop**：`matrix_work`/`matrix_review` 的调用由真实 DSH 的 Agent loop 执行；探针只创建/选择会话、注入崩溃和审计，不代模型调用插件工具。Owner API 只用于建立目标、计划、席位和读取验证结果。
- `package.json` 增加 `test:e2e:m1-8` 脚本，并把 `tests-e2e/m1-8/**` 的语法检查纳入 `pnpm run check`；`files` 仍不包含 `tests-e2e`，验证环境不进入发布包。

## 自动化与端到端结果

- `pnpm test`：**254 项通过**，0 失败。
- `pnpm run check`：通过（含 `tests-e2e/m1-8/run.mjs`、`model-server.mjs` 与探针的 `node --check`）。
- `node tests-e2e/m1-8/run.mjs`：**10 个场景全部通过，共 180 项断言**；退出码 0。证据见 [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)，运行说明见 [tests-e2e/m1-8/README.md](../tests-e2e/m1-8/README.md)。
- 本轮（P1 任务 6，会话策略补齐）在改动后运行 M1-8，新增 `session-policy` 5 项，完整结果为 10 个场景 180 项；该轮 `pnpm test` 为 221 项通过。
- 本轮（P1 任务 7，“全部项目”工作台补齐）在改动后复跑 M1-8，未新增场景，结果仍为 10 个场景 180 项、0 失败；证据生成于 `2027-01-02T02:31:44Z`；该轮 `pnpm test` 为 223 项通过。
- 本轮（P1 任务 8，自动引擎持久化小时统计）在改动后再次复跑 M1-8，未新增场景，结果仍为 10 个场景 180 项、0 失败；证据生成于 `2027-01-02T02:41:58Z`；当前 `pnpm test` 为 226 项通过。
- 本轮（P1 任务 9，工作项详情与目标流程体验）在改动后再次复跑 M1-8，未新增场景，结果仍为 10 个场景 180 项、0 失败；证据生成于 `2027-01-02T02:56:04Z`；当前 `pnpm test` 为 226 项通过。
- 本轮（P1 任务 10，约束能力补齐）在改动后再次复跑 M1-8，未新增场景，结果仍为 10 个场景 180 项、0 失败；证据生成于 `2027-01-02T03:14:11Z`；当前 `pnpm test` 为 233 项通过。任务类型自动推断、`paths`/`actions` 进工作单与 `docRef` 校验不改变真实模型闭环与崩溃恢复断言。
- 本轮（P1 任务 11，移动端与会话内视图）在改动后再次复跑 M1-8，未新增场景，结果仍为 10 个场景 180 项、0 失败；证据生成于 `2027-01-02T03:45:17Z`；当前 `pnpm test` 为 233 项通过。本轮只改 `client.js`（移动端详情抽屉与会话工作视图自动刷新）与原型脚本，不改变真实模型闭环与崩溃恢复断言。
- 本轮（P2 任务 12，保留与维护）在改动后再次复跑 M1-8，未新增场景，结果仍为 10 个场景 180 项、0 失败；证据生成于 `2027-01-02T04:01:44Z`；当前 `pnpm test` 为 238 项通过。本轮只改后端保留/维护与诊断页维护文案（后台保留 worker、操作回执裁剪、`diagnostics.reconcile` 查询 DSH 会话回执、`readModel` 元数据），不改变真实模型闭环与崩溃恢复断言。
- 本轮（P2 任务 13，可观测性与通知）在改动后再次复跑 M1-8，未新增场景，结果仍为 10 个场景 180 项、0 失败；证据生成于 `2027-01-02T04:16:50Z`；当前 `pnpm test` 为 246 项通过。本轮修改指标持久化、全局限流、日志轮转、通知重试/路由与桌面通知，不改变真实模型闭环与崩溃恢复断言。
- 每个场景的断言覆盖：工作项完成与评审轮次、执行/评审 Run 数量与状态、报告与结论、投递效果状态与重试次数、DSH 会话历史中每条投递的 `user/message` / `agent/inbox/spliced` 计数、每个 Run 的矩阵工具调用、项目事件日志中的 `run.delivered` / `run.reported` / `review.completed` 计数、open 异常、会话完成后的空闲状态、脚本化模型是否收到每个 Run 的工作单，以及 `session-auto-resume` 的续跑次数变化。`seat-lifecycle` 与 `orphan-cleanup` 分别断言矩阵工具安装/注销、会话跨项目绑定与归档、创建日志清理和已解绑席位记录保留；`sla-escalation` 断言首次催办、持久二次检查、owner 升级、无重复投递与继续/取消决定；`session-policy` 断言策略预设名单、真实会话标题与预设、自动新增席位、显式阶段轮换与失败归档清理。

### 场景结果总览

| 场景 | 崩溃点 | 杀进程前 | 最终结果 | 投递效果 attempts | 自动续跑次数（执行/评审） |
|---|---|---|---|---|---|
| `baseline` | 不崩溃 | 两个有依赖的工作项，先执行、评审通过后自动解锁后继 | 2 项全部 `done`；2 执行 Run、2 评审 Run、2 报告、2 个 `pass` | 全部 1 | 0 / 0 |
| `crash-after-delivery` | 投递后、模型响应前 | Run `delivered`；效果 `done`；报告不存在；模型第一个工作单响应被挂起 | 1 项 `done`；1 执行 Run（attempt 1）、1 评审 Run、1 报告、1 个 `pass` | 1 | 0 → 1 / 0 |
| `crash-before-report` | 汇报前 | Run `delivered`；`matrix_work read` 完成；汇报工具调用的流式响应未完成；报告不存在 | 1 项 `done`；1 执行 Run（attempt 1）、1 评审 Run、1 报告、1 个 `pass` | 1 | 1 → 2 / 0 |
| `crash-before-delivery` | 投递前/投递中（DSH 接受前） | 第一个效果 `inflight`（attempts 1）且 prompt 被阻塞；第二个效果 `pending`（attempts 0）；DSH 历史 0 条 | 2 项全部 `done`；2 执行 Run（attempt 1）、2 评审 Run、2 报告、2 个 `pass` | 第一个 2，第二个 1 | 2 → 2 / 0 |
| `crash-after-accepted-prompt` | DSH 接受 prompt 后、回执写回前 | DSH 已记录消息（`user/message` 与 `agent/inbox/spliced` 各 1）；Run 仍 `dispatching`；效果仍 `inflight`（attempts 1）；报告不存在 | 1 项 `done`；1 执行 Run（attempt 1）、1 评审 Run、1 报告、1 个 `pass` | 1（不重投） | 2 → 3 / 0 |
| `coordinator-plan` | 不崩溃 | 绑定协调者席位，空目标触发自动计划 Run；模型读取计划工作单 | 计划 Run `settled`、计划已接受、工作项 `ready`（手动分派不产生执行/评审 Run） | 1 | 0 / 0 |
| `seat-lifecycle` | 不崩溃 | 手动分派下 `seat.create` 创建真实会话并绑定；不发送消息 | 新会话 `bound` 且安装三个矩阵工具；`seat.unbind` 后席位 `removed`、工具注销、会话保留未归档 | — | 0 / 0 |
| `orphan-cleanup` | 正常停止后注入未提交创建日志并重启 | 创建并解绑真实会话，随后停止 DSH，向 `registry/session-creations` 写入孤儿意图 | 工作区归档集合包含该会话；创建日志清空；席位记录仍为 `removed` | — | 0 / 0 |
| `sla-escalation` | 不崩溃（脚本化模型首个工作单响应被挂起） | 手动分派并显式指派一个执行 Run；`executeMs=2s`、`escalationMs=8s`；真实执行会话保持运行 | 首次检查只催办一次并安排持久二次检查；二次检查打开 `sla_escalated` 异常且 Run 仍活动，无重复投递；owner 继续等待后保持运行，取消后运行与工作项均 `cancelled` | 1 | 0 / 0 |
| `session-policy` | 不崩溃 | 新项目手动创建评审席位与两个阶段工作项；`autoCreateSeats=true`、`rotationMode=perPhase`、`agentPreset=cordis` | 自动新增真实执行席位并完成两阶段工作项；两席位按显式阶段轮换到带新标题/预设的会话；非法标题创建工作项被归档，创建日志清零 | 1 | 0 / 0 |

前五个崩溃场景的 DSH 退出信号均为 `SIGKILL`；`orphan-cleanup` 使用正常停止（`SIGTERM`）后注入创建日志并重启，`seat-lifecycle`、`sla-escalation` 与 `session-policy` 不重启。除 `sla-escalation` 中被 owner 主动取消的运行外，完成型 Run 最终都满足：执行 Run 的 `run.reported` 事件恰 1 条、评审 Run 的 `review.completed` 事件恰 1 条、两类 Run 的 `run.delivered` 事件各恰 1 条；每个投递在目标会话的 `user/message` 与 `agent/inbox/spliced` 都恰 1 次（三个会话合计也恰 1 次）；每个执行 Run 恰调用 `matrix_work read` 与 `matrix_work report` 各 1 次，每个评审 Run 恰调用 `matrix_work read` 与 `matrix_review` 各 1 次；所有场景最终 open 异常为 0。

### 协调者自动拆解（coordinator-plan）

该场景在已有执行/评审席位之外绑定 `seat_coord`（角色 `coordinator`，会话 `session-smn-m18-coord`），将分派模式设为手动，然后创建空目标。`objective.create` 在同一提交中自动生成 `planRun`；Outbox 把 `[Session Matrix 计划工作单]` 投递给协调者会话。脚本化模型先调用 `matrix_work read` 读取计划工作单，再调用 `matrix_plan` 提交一个带验收标准的计划项。Host 校验通过后创建 `plan` 和 `workItem`，计划 Run 自动结算；由于分派为手动，工作项保持 `ready`，不产生执行/评审模型调用。11 项场景断言覆盖计划 Run 类型与状态、计划条数、`plan.accepted` 事件、工作项角色与状态、无额外执行/评审 Run、无 open 异常、投递效果、投递消息次数、`matrix_work:read`/`matrix_plan` 工具调用，以及模型确实收到计划工作单。原有 6 个场景（26 + 28 + 29 + 33 + 29 + 11 = 156 项）通过；新增 `seat-lifecycle` 8 项与 `orphan-cleanup` 5 项后为 169 项；再新增 `sla-escalation` 6 项后为 175 项；最后新增 `session-policy` 5 项后完整结果为 180 项，无 pageerror。

### 席位生命周期（seat-lifecycle）

在手动分派模式下调用 `seat.create`（标签 `Lifecycle real seat`，角色 `member`），由 Host 预先创建 `registry/session-creations` 意图、调用真实 `sessionController.create` 并以同一 `operationId` 提交 `seat.create` 命令。探针的 `liveMatrixTools` 从真实 `ctx.agents` 与 `agent.ctx.tools` 读取在线 Agent 的工具注册。8 项断言验证：

- 席位为 `bound`、`sessionId` 与创建结果一致、`bindingEpoch = 1`；
- 会话列表中存在该真实会话，`archived = false`，`matrixBinding` 指向当前项目与席位；
- `matrix_work`、`matrix_review`、`matrix_plan` 三个工具均已安装；
- `session-work` 显示已绑定；
- `seat.unbind` 后席位记录为 `removed`、`bindingEpoch = 2`、`unboundAt` 存在且会话 ID 保留；
- 会话仍在 DSH 列表且未归档，`matrixBinding = null`；
- `session-work` 返回未绑定加入表单；
- 解绑后三个矩阵工具全部注销。

该场景不发送 prompt，因此创建的新会话不会触发模型调用；它验证了“新建会话并绑定”与“解绑保留会话、注销工具”两条真实 DSH 路径。新建与解绑的界面交互由原型对齐脚本覆盖（当前 81/81）。

### 孤儿会话清理（orphan-cleanup）

先通过 `seat.create` 创建真实会话并 `seat.unbind` 得到未绑定会话；然后以 `SIGTERM` 正常停止 DSH，直接修改插件核心存储的 `registry/session-creations`，为不存在已提交操作的 `operationId` 写入一条创建意图，随后重启 DSH。Hub 的 `open()` 在 worker 启动前对账创建日志：未提交操作的意图被判定为孤儿，经由真实 `workspaceRegistry.archiveSession` 归档；DSH 没有硬删除 API，归档会隐藏会话、阻止模型步骤但保留其历史。5 项断言验证：重启前会话未归档且无绑定；重启后 DSH 工作区归档集合包含该会话；诊断 `hub.sessionCreations` 为 `{ total: 0, cleanupFailed: 0 }`；会话不再作为活动绑定提供；已解绑席位记录仍为 `removed` 并保留原会话 ID。真实归档日志与证据见 `tests-e2e/m1-8/evidence/m1-8-evidence.json`。

### SLA 二次升级（sla-escalation）

该场景在完成型场景之后运行。它先解绑协调者席位以避免自动规划，保留手动分派并显式 `workItem.assign` 一个执行 Run；随后设置 `sla.executeMs = 2000`、`sla.escalationMs = 8000`，并让脚本化模型以 `hold-work-order-response` 挂起首个工作单响应。真实执行会话因此保持运行。6 项断言验证：

- 策略持久化 2 秒执行 SLA 与 8 秒二次升级延迟；
- 首次 `run.sla` 检查后会话仍活动且无 open 异常，`run.sla` 已触发、`run.slaNudgedAt` 已记录、`run.sla.escalation` 待触发；会话运行中，催办消息恰 1 条；
- 二次检查在会话仍运行时打开 `sla_escalated` 异常（`reason = execute_sla_escalated`，`options = ['continue', 'cancel']`），Run 与工作项仍活动，`slaEscalatedAt` 已记录，open 异常恰 1 个；
- 首次催办与后续升级之间没有第二次催办，也没有重复投递；DSH 历史中投递的 `user/message` 与 `agent/inbox/spliced` 各 1 次，脚本化模型仍持有该工作单响应；
- owner 对异常选择 `continue` 后，异常变为已解决、Run 与工作项仍活动、open 异常为 0、催办仍为 1 条；
- owner 通过 `workItem.cancel` 结束工作项后，Run 与工作项均为 `cancelled`，open 异常为 0。

该场景不注入崩溃，验证的是真实 DSH 会话运行期间“首次催办 → 持久二次检查 → owner 收件箱升级 → 继续等待/取消”的完整路径；它不截图，界面标签由既有收件箱渲染与客户端映射覆盖，策略字段由原型对齐脚本检查。


### 会话策略（session-policy）

该场景在独立的真实项目中运行，先以手动分派创建评审席位（`title=Policy Reviewer`、`agentPreset=standard`），再为不存在的 `autoseat` 角色设置 `autoCreateSeats=true`、`rotationMode=perPhase`、`agentPreset=cordis`。工作项 `build` 在切换为自动分派后触发自动新增真实执行席位，席位默认标题为 `自动 · autoseat`、预设为 `cordis`，脚本化模型完成执行与评审。随后创建 `verify` 阶段工作项，空闲的执行席位与评审席位都按显式阶段轮换为新的真实会话（默认标题 `席位名称 · 新会话`、预设继承策略），完成后两个席位的 `sessionPhase` 都为 `verify`。最后用只含零宽字符的标题调用 `seat.create`，DSH 拒绝标题，Host 归档刚创建的未绑定会话并清空创建日志。5 项断言验证：

- 插件 `/core/bootstrap` 暴露 DSH 的 Agent 预设名单（`standard` 与 `cordis`）；
- `seat.create` 设置了标题 `Policy Reviewer` 与预设 `standard`；
- `autoCreateSeats` 创建的真实会话绑定为执行席位，标题为 `自动 · autoseat`、预设为 `cordis`，工作项 `build` 完成且记录显式阶段；
- `perPhase` 让执行与评审席位都在 `verify` 阶段换新，旧会话进入 `sessionHistory`，新标题与预设正确，第二个工作项完成；
- 标题失败返回 `session_create_failed`，新增会话恰好 1 个且已归档，`hub.sessionCreations` 为 `{ total: 0, cleanupFailed: 0 }`，未创建 `Bad title seat` 席位。

该场景不注入崩溃；失败清理验证的是正常创建错误路径，崩溃遗留创建的归档由 `orphan-cleanup` 覆盖。真实 title/preset 由 `sessionController.rename` 与 `sessionController.create` 写入，Agent 预设通过探针 `liveAgentPresets` 读取。

### 无崩溃基线

在临时 profile `m18-e2e` 中绑定 `seat_exec`（角色 `backend`）与 `seat_review`（角色 `review`），为两个会话选择 `scripted/scripted-model`。创建依赖链 `Implement scripted feature → Verify scripted feature` 后，第一个工作项自动分派并投递，模型调用 `matrix_work read` 与 `matrix_work report`；报告提交后自动创建评审 Run，评审模型调用 `matrix_work read` 与 `matrix_review pass`；随后依赖解锁后继项并重复同一流程。最终两项均 `done`、`reviewCycles = 1`，四个 Run 均 `settled`、`attemptNo = 1`，两条执行报告均为 `done`，两个评审结论均为 `pass`，四条投递各只记录一次，模型总共收到 14 次请求（含标题等辅助请求）。

这验证了真实 DSH 的模型 Turn 能自主驱动 M1 工具完成整个“目标 → 计划 → 执行 → 评审 → 完成”链路，而不是由探针直接提交汇报或评审。

### 投递后、模型响应前崩溃

模型服务进入 `hold-work-order-response`：执行 Run 已经 `delivered`、投递效果 `done`、`attempts = 1`，模型对第一个工作单请求的响应被挂起（`held` 记录 `tool = matrix_work`、`final = false`），此时没有报告。`SIGKILL` DSH 后，用同一 `DSH_HOME` 重启：`session-auto-resume` 将执行会话的续跑次数从 0 增至 1；Run 继续由模型驱动完成，最终 1 项 `done`、1 执行 Run、1 评审 Run、1 报告、1 个 `pass`、0 个 open 异常。投递效果仍为 `done`、`attempts = 1`，DSH 历史中该投递仍只有 1 条 `user/message` 与 1 条 `agent/inbox/spliced`，没有重复投递或重复报告。模型总请求数从 14 增至 21。

这里 Worker 的 Outbox 回执已经落盘，因此重启时 Worker 不会重投；被中断的模型 Turn 由 `session-auto-resume` 续跑。

### 汇报前崩溃

模型服务进入 `hold-final-tool-response`：模型已经完成 `matrix_work read`（杀进程前审计中执行会话的 `matrix_work:read = 1`、`matrix_work:report = 0`），执行 Run 为 `delivered`，汇报工具调用的 SSE 只发出了部分 tool-call chunk 并被挂起；报告尚未写入。`SIGKILL` 后重启，执行会话续跑次数从 1 增至 2。恢复后同一执行 Run 只产生 1 条 `run.reported`、1 份报告与 1 个 `pass` 结论，投递仍为 1 条 `user/message` 与 1 条 `agent/inbox/spliced`，没有因“汇报工具调用被中断”而产生第二份报告。模型总请求数从 21 增至 28。

这说明中断的 Turn 会由 DSH 关闭并以续跑消息继续；插件侧的 `run.reported` 幂等与报告状态机保证不会重复结算。

### 投递前/投递中崩溃（DSH 接受前）

把 `seat_exec` 容量设为 2，创建两个相互独立的工作项，二者都被自动分派。探针以 `block-first-prompt` 模式包装 `sessionController.prompt`：Worker 领取第一个投递效果并调用 prompt 时，请求在 DSH 接受前被阻塞。杀进程前：

- 两个工作项均为 `assigned`；
- 第一个执行 Run 为 `dispatching`，对应投递效果为 `inflight`、`attempts = 1`；
- 第二个执行 Run 仍为 `queued`，对应投递效果为 `pending`、`attempts = 0`；
- 探针状态为 `blocking-first-prompt`，且该 `requestId` 对应的 Run 没有出现在模型服务记录中；
- DSH 历史中该 `requestId` 的 `user/message` 与 `agent/inbox/spliced` 均为 0。

`SIGKILL` 后重启：Worker 对 `inflight` 效果先查 DSH 历史，因没有回执而用稳定 `requestId` 重投（attempts 变为 2）；对 `pending` 效果正常投递（attempts 为 1）。两个工作项最终都 `done`，各产生一份报告和一个 `pass` 结论；两个执行 Run 的投递历史中各只有 1 条 `user/message` 与 1 条 `agent/inbox/spliced`；每个 Run 的 `run.delivered` 事件各 1 条，没有丢失第二次投递。因为崩溃前没有 DSH 已接受的 Turn，本场景执行/评审会话的自动续跑次数保持 2 / 0 不变，恢复完全由插件 Worker 的 Outbox 对账完成。模型总请求数从 28 增至 40。

本场景覆盖了架构设计中的“事件提交后/副作用执行前”崩溃边界，以及回执尚未产生时 `inflight` 与 `pending` 效果的恢复；重投只发生在 DSH 尚未接受消息的情况下。

### DSH 接受 prompt 后、回执写回前崩溃

探针以 `accept-then-block` 模式包装 `sessionController.prompt`：先调用原始 `prompt` 让 DSH 接受并记录消息，再在返回 Worker 之前阻塞。杀进程前：

- 探针状态为 `accepted-first-prompt`，`requestId` 与投递效果对应；
- DSH 会话历史已出现该 `requestId` 的 `user/message` 1 条与 `agent/inbox/spliced` 1 条；
- 执行 Run 仍为 `dispatching`，投递效果仍为 `inflight`、`attempts = 1`；
- 模型对第一个工作单响应被 `hold-work-order-response` 挂起，报告不存在。

此时 Worker 尚未写回执，但副作用（DSH 接受消息并开始 Turn）已经发生。`SIGKILL` 并重启后：

- Worker 在 DSH 历史中查到该 `requestId`，补写投递回执而不是再次 prompt；投递效果保持 `attempts = 1`；
- 执行会话的自动续跑次数从 2 增至 3（评审会话仍为 0）；
- 最终 1 项 `done`，同一执行 Run 只产生 1 条 `run.reported`、1 份报告，评审只产生 1 条 `review.completed`、1 个 `pass`；
- 会话历史与两个会话合计的投递消息仍各只有 1 条 `user/message` 与 1 条 `agent/inbox/spliced`；open 异常为 0。

模型总请求数从 40 增至 47。该场景是 `OutboxWorker.findPromptReceipt` 与 `session-auto-resume` 的竞态边界：两者同时面对已接受消息但 Run 仍为 `dispatching` 的持久状态；结果是对账从历史补记回执、续跑只继续原 Turn，没有重复投递、重复报告或重复评审。

## 恢复语义与边界

- **插件自身负责**：持久聚合、Outbox 效果状态与 leases、`run.dispatching`/`run.delivered` 的 Run 状态与投递回执、按稳定 `requestId` 查 DSH 历史、未找到回执时的安全重投、已取消/失败效果的清理、持久 Timer 与异常收件箱、Agent 创建/销毁和席位变化时的矩阵工具重装。
- **DSH 实验性 bundle 负责**：在 DSH Host 重启后继续被中断的普通会话 Turn。`@deepseek-ai/dsh-session-auto-resume` 默认关闭；本验证 profile 显式启用，`policy` 与 `unsettledPolicy` 均为 `resume`。
- **如果没有启用该 bundle**：本插件仍会按 M1-7 的持久 Timer 与 M1 后续的二次升级路径处理已投递但未汇报的运行（执行 Run 默认 10 分钟 `run.sla`；会话空闲且无报告时以 `no_report` 失败并进入重试退避/异常；活动会话首次只催办一次，随后按 `sla.escalationMs` 进行二次检查并在仍活动时升级到 owner 收件箱），但不会在 DSH 重启后立即续跑被中断的 Agent Turn。要做到“重启后马上继续原 Turn”，部署 profile 需要启用该实验性 bundle。
- DSH 文档明确指出：在 Turn 刚开始、持久标记尚未写入的极短窗口内发生崩溃，下个进程可能不续跑该 Turn。本验证在杀进程前等待模型请求被挂起或 DSH 历史审计到消息，确保命中可恢复边界；这不等于对任意微秒级崩溃时机的保证。
- 本验证的前五个崩溃场景都由 `SIGKILL` 终止真实 DSH 进程；场景之间的正常重启使用 `SIGTERM`。`orphan-cleanup` 也使用 `SIGTERM`，用于验证普通重启时的启动归档对账；`seat-lifecycle` 与 `sla-escalation` 不重启。未在本轮重复验证“插件升级期间运行中的模型 Turn”，升级/HMR 生命周期沿用 M0-7，Timer 与调度的持久性沿用 M1-7；M1-8 的崩溃恢复验证覆盖重启路径。

## 自动化与本地检查

```text
pnpm test                    # 254 项通过，0 失败
pnpm run check               # 通过（含 e2e 脚本语法检查）
node tests-e2e/m1-8/run.mjs  # 10 个场景全部通过，180 项断言
git diff --check             # 通过
```

`tests-e2e/m1-8` 需要 DSH `0.4.0-alpha.1`、Node.js、`pnpm` 与可写的临时目录；未加入常规 `pnpm test` 或 GitHub Actions，避免没有 DSH 运行环境时阻塞单元测试。验证使用本地脚本化模型，不访问外部模型 API。

## 限制与未实现项

- 立即续跑被中断的 Agent Turn 依赖 DSH 实验性 bundle `@deepseek-ai/dsh-session-auto-resume`；它默认关闭，且行为可能随 DSH alpha 版本变化。未启用时只保证插件侧 Outbox/Timer/异常路径的最终处理，不保证重启后立即续跑。
- 脚本化模型是确定性的控制流替身，只验证工具调用、状态机、投递/回执与恢复语义，不验证真实模型的推理质量、长上下文、Token 成本或外部 provider 延迟。
- 验证限于本机回环网络和单 Host、单 owner 的隔离 profile；没有验证多 Host、多 owner、并发多项目或生产 profile 的升级。
- M1-8 自身不验证 UI/截图；协调者计划失败/重试界面、席位新建/解绑表单、跨项目会话标识、SLA 延迟字段与“全部项目”工作台由原型对齐脚本（81/81）验证；SLA 升级异常由真实 DSH 的 owner API 与单测验证，其收件箱标签/选项沿用既有渲染，未额外做浏览器断言。
- 失败重试、门禁审批、约束分级与工具守卫的独立端到端验证属于后续 M2；M2-1 已通过真实 DSH 界面/API 验证风险门禁、暂停/恢复、`SIGKILL` 重启保持与席位隔离恢复（重试/退避/SLA 时序由 `tests/policy-flow.test.mjs` 覆盖），但未使用模型 Turn 驱动策略流程。本轮的崩溃演练集中在正常完成路径和投递/回执/汇报边界。坏计划拒绝由 M1-1、插件升级/HMR 生命周期由 M0-7、重启时 Timer 不重复由 M1-7 覆盖。
- 验证脚本没有接入 CI，且要求 DSH CLI 与本机 `pnpm` 可用；在没有 DSH 的环境中不可运行。
- 未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1；生产 profile 的生产插件由外部插件管理器更新到公开 v0.1.1（非本轮改动，本轮未修改生产 profile），本轮新功能未进入生产 GUI。

## 文件

- [tests-e2e/m1-8/README.md](../tests-e2e/m1-8/README.md)
- [tests-e2e/m1-8/run.mjs](../tests-e2e/m1-8/run.mjs)
- [tests-e2e/m1-8/model-server.mjs](../tests-e2e/m1-8/model-server.mjs)
- [tests-e2e/m1-8/probe/index.js](../tests-e2e/m1-8/probe/index.js)
- [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- [M1-7 验证记录](VERIFICATION-M1-7.md)
- [M0-6 崩溃注入与恢复验证记录](VERIFICATION-M0-6.md)
- [席位生命周期补齐验证记录](VERIFICATION-SEAT-LIFECYCLE.md)
- [工作项依赖与角色目录验证记录](VERIFICATION-OWNER-UI.md)
- [SLA 二次升级验证记录](VERIFICATION-SLA-ESCALATION.md)
- [约束能力补齐验证记录](VERIFICATION-CONSTRAINTS.md)
- [移动端与会话内视图验证记录](VERIFICATION-MOBILE-SESSION.md)
- [保留与维护验证记录](VERIFICATION-RETENTION-MAINTENANCE.md)
- [可观测性与通知验证记录](VERIFICATION-OBSERVABILITY.md)


## 后续复跑（2027-01-02，规模与项目生命周期工作区改动期间）

在规模与项目生命周期（任务 14）工作区改动期间再次运行 `node tests-e2e/m1-8/run.mjs --out /tmp/smn-m1-8-scale.json`：**10 个场景 180 项检查通过**、0 失败，证据生成于 `2027-01-02T04:39:52Z`。本轮修改工作项虚拟滚动、项目目录自动创建、项目重命名/删除、存储适配器 `delete` 与迁移回滚尾部事件扩展，不改变真实模型闭环、投递/崩溃恢复与席位/会话策略断言；当前 `pnpm test` 为 254 项通过。


## 后续复跑（2027-01-02，真实 DSH 验证补齐工作区改动期间）

在真实 DSH 缺口验证（任务 15）工作区改动期间再次运行 `node tests-e2e/m1-8/run.mjs --out /tmp/smn-m1-8-gaps.json`：**10 个场景 180 项检查通过**、0 失败，证据生成于 `2027-01-02T04:55:52Z`。本轮仅扩展共享脚本化模型的向后兼容控制（`promptTokens`、`negativeReportRemaining`、`rejectedReports`，默认保持原行为）并新增真实 DSH 缺口脚本/M3-6 HMR 关闭分支，不改变真实模型闭环、崩溃恢复、席位生命周期或会话策略断言；当前 `pnpm test` 为 254 项通过。
