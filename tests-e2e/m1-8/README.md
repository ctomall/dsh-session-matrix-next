# M1-8 真实 DSH + 脚本化模型端到端验证

本目录是 M1-8 的可复现验证环境：在隔离的 `DSH_HOME` 中启动真实 DSH，用一个本地脚本化模型走完“目标 → 计划 → 执行 → 评审 → 完成”，并在投递前、投递中（DSH 接受 prompt 前 / 接受后、回执写回前）、投递后与汇报前用真实 `SIGKILL` 杀掉 DSH，验证重启后的恢复、无重复与无丢失。后续补齐目标还加入 `seat-lifecycle` 与 `orphan-cleanup` 场景，验证 `seat.create`/`seat.unbind` 的真实矩阵工具生命周期以及启动时对孤儿会话的归档清理；这两个场景不向新会话发送 prompt，不产生模型调用。`sla-escalation` 场景用被挂起的脚本化模型响应保持真实执行会话运行，验证首次 SLA 催办后的持久二次检查、owner 升级与继续/取消路径。

`tests-e2e` 不属于 npm 包内容；`package.json` 的 `files` 不包含它，也不会进入 Release 资产。

## 前置条件

- Linux；Node.js `v24.24.0`（已测试版本）。
- `dsh` 在 `PATH` 中（`0.4.0-alpha.1`），或通过 `DSH_BIN=/path/to/dsh` 指定。
- `pnpm` 可用于 `dsh plugin --profile ... add link:...`。
- 不调用外部模型 API，不需要模型 API key。脚本化模型监听本机回环地址，由 DSH 的 `openai-completions` provider 接入。
- 使用 DSH 自带的实验性 bundle `@deepseek-ai/dsh-session-auto-resume`（见“自动续跑依赖”）。

## 运行

```sh
pnpm test:e2e:m1-8
```

等价于：

```sh
node tests-e2e/m1-8/run.mjs
```

默认把证据写到 `tests-e2e/m1-8/evidence/m1-8-evidence.json`，成功后删除临时隔离环境；失败时保留临时目录并打印路径。常用选项：

```sh
node tests-e2e/m1-8/run.mjs --out /tmp/m1-8-evidence.json --keep
node tests-e2e/m1-8/run.mjs --only baseline,crash-before-report
```

- `--out <path>`：证据输出路径（默认在仓库内）。
- `--keep`：成功后也保留隔离环境，便于查看 DSH 日志、会话存储和探针日志。
- `--only <id,...>`：只运行指定场景，便于局部排查；未指定 `--out` 时，局部证据写到系统临时目录的 `smn-m18-e2e-partial-evidence.json`，不会覆盖仓库中的完整证据。完整证据应在不带 `--only` 的运行中生成。

## 验证环境如何搭建

`run.mjs` 每次使用新的临时目录（`DSH_HOME`、工作目录、日志、会话文件、审计文件）。流程如下：

1. 用 `dsh --profile m18-e2e --from-default-profile web --help` 从内置 `web` 模板创建临时 profile。
2. 通过 `dsh plugin --profile m18-e2e add link:<repo>` 安装当前仓库插件。
3. 在 profile 的 `package.json` 的 `dsh.profile.bundles` 末尾加入 `@deepseek-ai/dsh-session-auto-resume`。
4. 写入该 profile 的 `cordis.patch.yml`：
   - `llm-pi-ai` 注册 `scripted` provider，`api: openai-completions`，`baseURL` 指向脚本化模型的回环端口，`apiKeyEnv: SCRIPTED_API_KEY`（启动 DSH 时提供哑值）；
   - `session-auto-resume` 设置 `policy: resume`、`unsettledPolicy: resume`、`settleMs: 1000`、`concurrency: 4`。
5. 启动 `model-server.mjs`，再以 `--patch` 加载 `probe/index.js` 启动 DSH。探针负责创建执行/评审/协调者三个会话、为它们选择 `scripted/scripted-model`、按崩溃模式包装 `sessionController.prompt`、周期性审计 DSH 会话历史，并从真实 `ctx.agents`/`agent.ctx.tools` 记录在线 Agent 的矩阵工具注册（`liveMatrixTools`）。
6. 通过 DSH 的 launch token 换取 Owner API Cookie，之后只使用 Owner API 设置目标、计划与席位、验证 `seat.create`/`seat.unbind`，并读取项目聚合、会话列表与诊断。

模型端只根据请求里最新的 `[Session Matrix 工作单]` / `[Session Matrix 计划工作单]` 和可见工具做确定性决策：

- 执行工作单：`matrix_work read` → `matrix_work report`（`done`，带成果引用与检查项）；
- 评审工作单：`matrix_work read` → `matrix_review pass`；
- 计划工作单：`matrix_work read` → `matrix_plan`（提交一个带验收标准的计划项）；
- 已成功记录后返回文本结束 Turn；
- 模型服务不会直接写入插件状态；汇报与评审都由真实 DSH 的 Agent loop 调用插件工具完成。

## 场景

| 场景 id | 杀进程位置 | 杀进程前的关键状态 | 完成后应观察到 |
|---|---|---|---|
| `baseline` | 不崩溃 | 两个有依赖的工作项，自动分派并等待评审 | 目标 → 计划 → 执行 → 评审 → 完成，无重复 |
| `crash-after-delivery` | 投递后、模型响应前 | `run.delivered` 已记录，投递效果 `done`，模型第一个工作单响应被挂起，报告不存在 | 自动续跑原 Turn；完成；只有一份报告、一次评审、一次投递 |
| `crash-before-report` | 汇报前 | 执行 Run 已投递，`matrix_work read` 完成，汇报工具调用的流式响应只发出部分 chunk，报告未写入 | 自动续跑；只产生一份报告与一次评审 |
| `crash-before-delivery` | 投递前/投递中（DSH 接受前） | 容量 2 使两个独立工作项都被分派：第一个效果 `inflight`、`attempts=1`，prompt 被阻塞在 DSH 接受前；第二个效果仍为 `pending`、`attempts=0`；DSH 历史中没有该消息 | 重启后重试第一个效果（`attempts=2`）并投递第二个效果（`attempts=1`）；两单各只有一次消息、一份报告、一次评审 |
| `crash-after-accepted-prompt` | DSH 接受 prompt 后、Worker 写回执前 | prompt 已被 DSH 接受并写入历史（`user/message` 与 `agent/inbox/spliced` 各一次），Run 仍为 `dispatching`、效果仍为 `inflight`、`attempts=1`，报告不存在 | 重启对账通过历史记录补写回执，不重复 prompt；自动续跑完成；效果 `attempts` 仍为 1 |
| `coordinator-plan` | 不崩溃 | 绑定 `coordinator` 席位且目标没有工作项；`objective.create` 自动启动计划 Run，脚本化协调者读取计划工作单并调用 `matrix_plan` | 计划 Run `settled`、`plan` 已接受、工作项已创建；手动分派下不产生执行/评审 Run；模型工具调用为 `matrix_work:read` + `matrix_plan` |
| `seat-lifecycle` | 不崩溃 | 手动分派下 `seat.create` 创建真实会话并绑定；探针审计在线 Agent 工具 | 新会话 `bound`、列表带 `matrixBinding`、安装三个矩阵工具；`seat.unbind` 后席位 `removed`、工具注销、会话未归档且无绑定 |
| `orphan-cleanup` | 正常停止（`SIGTERM`）后注入未提交创建日志并重启 | 创建并解绑真实会话；停止 DSH 后向 `registry/session-creations` 写入一条未提交操作的创建意图 | 重启后真实工作区归档集合包含该会话；创建日志清空；已解绑席位记录仍为 `removed` |
| `sla-escalation` | 不崩溃（脚本化模型首个工作单响应被挂起） | 手动分派并显式指派一个执行 Run；策略 `executeMs=2s`、`escalationMs=8s`；真实执行会话保持运行 | 首次检查只催办一次并安排持久二次检查；二次检查打开 owner 异常 `sla_escalated`，Run/工作项仍活动，投递与催办各 1 次；owner 继续等待后保持运行，取消后运行与工作项均 `cancelled` |

前五个崩溃场景都用 `SIGKILL` 终止 DSH 进程（退出信号为 `SIGKILL`）。场景之间的 DSH 正常启停使用 `SIGTERM`；进入“投递前”和“接受后”场景时，需要分别以 `block-first-prompt` 与 `accept-then-block` 的崩溃模式重启 DSH，探针据此安装 prompt 注入钩子。`orphan-cleanup` 也使用 `SIGTERM` 正常重启，用于触发启动时的孤儿归档对账。

`coordinator-plan` 不参与崩溃注入。它以手动分派模式创建空目标，因此计划接受后工作项保持 `ready`，不会产生额外的执行/评审模型调用；该场景专门验证目标自动启动计划 Run、计划工作单、`matrix_plan` 成功提交与计划接受事件。

`seat-lifecycle` 与 `orphan-cleanup` 也不注入崩溃。前者在手动分派下调用 `seat.create`，检查真实会话安装/注销 `matrix_work`、`matrix_review`、`matrix_plan`，并检查解绑后会话仍保留；后者先创建并解绑真实会话，正常停止 DSH 后直接向插件存储的创建日志写入一条孤儿意图，重启后通过真实 Workspace 归档对账清理。两个场景的新会话都不会收到 prompt。

`sla-escalation` 同样不注入崩溃。它先解绑协调者席位以避免自动规划、切到手动分派并显式指派一个执行 Run，再设置 2 秒执行 SLA 与 8 秒二次升级延迟；脚本化模型持有首个工作单响应，使真实执行会话保持运行。场景在首个 SLA 检查后核对单次催办、持久二次检查、owner 异常、继续等待与取消，结束后由脚本清理临时环境。

## 断言内容

执行/评审场景完成后检查：

- 所有工作项 `done`、`reviewCycles = 1`；
- 每项恰有 1 个执行 Run、1 个评审 Run，Run 状态为 `settled`、`attemptNo = 1`；
- 每个执行 Run 有 `done` 报告，每个评审 Run 的 verdict 为 `pass`；
- 每个 Run 恰有 1 个投递效果且为 `done`；投递效果 `attempts` 符合场景预期（投递前/中场景的第一个效果为 2）；
- 每个投递在目标会话历史中 `user/message` 恰为 1 次、`agent/inbox/spliced` 恰为 1 次，三个会话中合计也为 1；
- 每个执行 Run 恰有 `matrix_work read` 与 `matrix_work report` 各 1 次工具调用；每个评审 Run 恰有 `matrix_work read` 与 `matrix_review` 各 1 次；
- 项目事件日志中每个 Run 恰有 1 条 `run.delivered`，每个执行 Run 恰有 1 条 `run.reported`，每个评审 Run 恰有 1 条 `review.completed`；
- 没有 open 异常；相关会话在完成后都空闲；
- 脚本化模型收到了每个 Run 的工作单；
- `session-auto-resume` 的续跑次数变化：投递后、汇报前、接受后三个场景的执行会话各 +1，评审会话不变；投递前场景没有 DSH 已接受的 Turn，不产生续跑。

`coordinator-plan` 另检查：`objective.create` 自动回到计划运行、计划 Run 为 `plan` 且最终 `settled`、计划接受事件 1 条、计划项 1 个且手动分派下保持 `ready`、无执行/评审 Run、投递效果 `done` 且 attempts 为 1、协调者会话收到投递一次、工具调用为 `matrix_work:read` 与 `matrix_plan` 各 1 次、脚本化模型收到计划工作单。

`seat-lifecycle` 检查：席位 `bound`、会话在 DSH 列表中且带正确 `matrixBinding`、三个矩阵工具安装、session-work 已绑定、解绑后 `removed`/`bindingEpoch=2`、会话未归档且无绑定、session-work 回到未绑定、三个矩阵工具注销。`orphan-cleanup` 检查：重启前会话未归档且无绑定、重启后真实工作区归档集合包含它、诊断创建日志归零、会话不再作为活动绑定、已解绑席位记录保留。

`sla-escalation` 检查：策略持久化 `executeMs=2000`、`escalationMs=8000`；首次 SLA 检查后 Run/工作项仍活动、`slaNudgedAt` 存在、`run.sla` 已触发而 `run.sla.escalation` 未触发、会话仍在运行、催办消息 1 条；二次检查后 `sla_escalated` 异常打开、Run/工作项仍活动、`slaEscalatedAt` 存在，投递与催办均无新增；owner `continue` 后异常关闭、Run/工作项仍活动且无 open 异常；owner 取消后 Run 与工作项均 `cancelled`、无 open 异常。

证据文件还保留了杀进程前的项目快照（工作项/Run/投递效果/报告/工具调用）以及重启后的完整摘要。ID 与时间戳每次运行都会变化；检查项名称与期望值是稳定的。

## 证据与隐私

- 已提交的 `evidence/m1-8-evidence.json` 来自一次完整的真实运行；默认运行会刷新其中的 ID 与时间戳。
- 证据只包含 DSH 版本、profile、bundle 列表、脚本化模型与自动续跑配置以及脱敏后的项目/会话计数；不写入 launch token、Cookie、完整 URL 或完整模型请求。
- 模型服务默认只写请求摘要；设置 `SMN_M18_LOG_REQUEST_BODIES=1` 才会把完整请求体写到临时目录，且不会进入仓库证据。
- 成功运行会删除包含 DSH 存储、会话和日志的临时环境；失败或 `--keep` 时保留并打印路径。

## 自动续跑依赖

本插件负责 Outbox、持久 Timer、异常收件箱、投递回执对账、工具重装和聚合状态恢复；**被中断的 Agent Turn 的立即续跑依赖 DSH 的实验性 bundle `@deepseek-ai/dsh-session-auto-resume`**。本验证 profile 显式启用了它。若目标 profile 未启用该 bundle，已投递但未汇报的 Run 仍会由插件现有的 `run.sla`、二次检查/升级、重试退避与异常收件箱路径处理（默认 10 分钟执行 SLA、2 分钟二次升级延迟），不会在 DSH 重启后立即续跑原 Turn。

该 bundle 的已知限制同样适用：`settleMs` 内来不及写入持久标记的 Turn、或启动后经过 `settleMs` 才算已稳定进程的语义，受 DSH 实现约束；本验证在杀进程前等待模型请求被挂起或消息被审计到，确保崩溃发生在可恢复边界。若 DSH 升级改变该实验性 bundle 的配置或标记语义，需要重新运行本验证。

## 文件

- `run.mjs`：临时 profile、DSH 与模型进程、Owner API、场景、断言与证据生成。
- `model-server.mjs`：OpenAI Chat Completions 兼容的回环脚本化模型，含 `/control` 故障注入控制。
- `probe/index.js`、`probe/package.json`：DSH 临时探针插件；创建会话、选择模型、注入 prompt 崩溃、审计会话历史与在线 Agent 的矩阵工具注册。
- `evidence/m1-8-evidence.json`：一次完整运行的脱敏证据。
- `../../docs/VERIFICATION-M1-8.md`：实现范围、证据摘要、限制与结论。
- `../../docs/VERIFICATION-SEAT-LIFECYCLE.md`：席位生命周期实现与验证记录。
- `../../docs/VERIFICATION-OWNER-UI.md`：工作项依赖编辑与角色目录验证记录。
- `../../docs/VERIFICATION-SLA-ESCALATION.md`：SLA 二次升级实现与验证记录。
