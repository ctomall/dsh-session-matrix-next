# M1-7 持久定时器、重启对账与异常收件箱验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：持久 Timer 的存储与触发、重试退避、执行/评审 SLA、重启对账与恢复、异常收件箱及 owner 解决后的自动推进、工作台收件箱与移动端横向溢出检查。

## 实现范围

- **Timer 存储**：`CommitStore` 新增 `timerUpdates`，允许在同一原子批次内把 Timer 的 `firedAt` 与 `timer.fired` 事件一起写入；Timer 已触发时再次更新返回 `invalid_transition`，未知 Timer 返回 `not_found`。`timer.fired` 事件与领域转移、自动分派、自动评审和异常打开共享同一个提交。
- **重试退避**：`run.failed` 的可重试执行失败不再立即回到可自动分派状态，而是进入 `ready` / `waitingOn.retry`，记录失败 Run 的 `refId` 与 `dueAt`；退避从 30 秒开始按指数增长，上限 5 分钟。Actor 为等待项安排 `run.retry` Timer；到期后 `timer.fired` 把工作项恢复为 `waitingOn.assignment`，自动模式下在同一命令内创建下一次执行 Run。重试次数耗尽（仍使用 `policy.retry.maxAttempts` 作为允许的重试次数）进入 `waiting_human` 并打开 `retry_exhausted` 异常。`WAITING_KINDS_BY_WORK_ITEM_STATE` 现在允许 `ready` 等待 `retry`，不变量校验 `refId` 必须指向该工作项已失败的执行 Run。
- **TimerManager**：新增 `host/application/timer-manager.js`，插件启动时随 Outbox Worker 一起启动，卸载时停止。启动阶段先提交 `timer.reconcile`，从聚合补齐遗留工作项的 Timer、重试 Timer 和收件箱记录；恢复全部未触发 Timer 到内存最小堆，在聚合 revision 未变化时不重建堆；按 `dueAt`、`id` 稳定排序逐个触发。每个 Timer 通过稳定的 `operationId = timer-fire:<timerId>` 触发，重复触发由 Actor 命令幂等和 `firedAt` 双重防护。
- **执行/评审 SLA**：Actor 为 `delivered` / `active` 的执行 Run 安排 10 分钟 `run.sla`，为评审 Run 安排 20 分钟 `review.sla`。Timer 到期时 TimerManager 读取 DSH 会话状态：当会话已空闲（`running` 为 false、队列为空、无 `pendingInput`）且仍无报告/结论时，以 `sessionIdle: true` 触发，领域按 `no_report` 或 `no_verdict` 失败运行，随后进入正常重试/评审失败及异常路径；当会话仍在运行、排有消息或等待审批/提问时，只发送一次催办（稳定 `requestId = smn-nudge:<timerId>`，发送前先查 DSH 历史回执避免崩溃后重复催办），并以 `sessionIdle: false` 标记 Timer 已触发，不打断、不判失败、不重投。
- **异常收件箱**：项目投影新增 `exceptions`，领域新增 `exception.opened` / `exception.resolved`、`workItemExceptionSpec()` 和 owner 命令 `exception.resolve`。异常覆盖人工门禁、执行阻塞、重试耗尽、不可重试、评审轮次耗尽、评审运行失败/超时、执行运行取消、门禁被拒绝、已取消/取代的前置依赖以及通用输入等待；每个异常记录 `id`、`kind`、`workItemId`、`runId`、`reason`、`options[]`、`state` 和 `decision{actor,value,reason,at}`。同一工作项最多一个 open 异常；Actor 在每个命令批次末尾自动打开、关闭或替换异常，启动对账时为历史 `waiting_human` / `blocked` / 已取消依赖项补开异常。既有 `workItem.gateResolve`、`workItem.unblock`、`workItem.cancel`、`workItem.supersede` 会同步关闭匹配异常。
- **owner 解决**：`exception.resolve` 接受异常 ID 与记录中的选项。门禁异常可 `approve` / `reject`；阻塞异常可 `unblock` / `cancel`；运行类异常可 `retry` / `cancel`；评审类异常可 `retry_review` / `cancel`；已取消依赖可 `requeue`（显式强制继续，绕过已取消前置）或 `cancel`。解决时在同一原子批次中执行工作项转移（必要时重新进入评审、解锁或自动分派），并在解决后打开后续异常（例如门禁 reject 后打开 `gate_rejected`）。
- **工作台**：新增“异常收件箱”面板，位于项目概览下方、主栅格上方；展示待处理数量、异常类型、工作项、原因/摘要、运行引用与可执行选项按钮；空态显示“没有需要你处理的事项”。重试等待项显示“重试等待”和“退避中，等待定时器自动重试”，在 Timer 到期前不再显示手动分派入口。概览计数区分“项待你处理”与工作项状态轨的“待处理”。沿用 `ui-motion` / `unslop` 体系；收件箱列表项使用 200ms 淡入与 4px 上移、最多 30ms × 4 的错落，只动 `opacity` / `transform`，`prefers-reduced-motion` 下关闭。新增条目记录见 `docs/UI-MOTION.md`。
- **时钟与可测性**：`CoreService` 支持注入 `clock`，并传给 `CommitStore` 与 `ProjectActor`；`OutboxWorker` 和 `TimerManager` 同样接受时钟，使退避与 SLA 测试无需真实等待。

## 自动化测试

`pnpm test` 共 105 项通过，0 失败；`pnpm run check` 通过。

新增/更新覆盖：

- `tests/timer-flow.test.mjs`（10 项）：
  - 执行 Run 的 SLA 到期、`no_report` 失败、30 秒退避重试、重试耗尽进入收件箱，以及 owner `retry` 后自动分派；
  - 运行中和等待审批会话在 SLA 到期时只催办一次，不失败、不取消、不重投；重复 tick 不重复催办；
  - 评审 Run 的 20 分钟 SLA 到期按 `no_verdict` 失败，owner `retry_review` 后创建新的评审 Run 并可提交结论；
  - 执行审批门禁产生 gate 异常，`approve` 后自动分派，`reject` 后自动产生 `gate_rejected` 异常；`workItem.cancel` 关闭未处理的 gate 异常；
  - 阻塞报告与已取消依赖产生对应异常，`unblock` / `requeue` 后恢复推进；
  - 既有 `workItem.gateResolve` 与 `workItem.unblock` 命令同步关闭已打开的异常；
  - 不可重试投递失败产生 `not_retryable` 异常，owner `retry` 后恢复自动分派；
  - 运行取消事件产生 `run_cancelled` 异常，owner `retry` 后恢复自动分派（`run.cancel` 尚未加入 Owner API 白名单，M2-1 未包含该命令，测试通过引擎级命令触发）；
  - 进程重启：在持久存储域重新打开项目，恢复已保存的过期 `run.sla`，触发 `no_report` 失败并保存 `run.retry`，同时确认 `timer.reconciled` 与 `timer.fired` 事件。
- `tests/commit-store.test.mjs`：新增 `timerUpdates` 与事件同批持久化、`firedAt` 恢复、重复触发与未知 Timer 拒绝测试。
- `tests/domain.test.mjs`：更新执行失败用例，验证 `dueAt`、等待重试、`timer.fired` 恢复分派和耗尽路径。
- `tests/actor.test.mjs`：评审耗尽用例新增 `review_cycles_exhausted` 异常与 owner `retry_review` 后自动创建新评审 Run 的断言。
- `tests/outbox-worker.test.mjs`：投递失败后等待退避 Timer，Timer 触发后自动模式下才重新分派并投递；手动模式仍停在 `ready`。
- `tests/core-service.test.mjs`：新增 `exception.resolve` 的 owner-only 隔离断言；Agent、Outbox 与 Timer 接口均以 `invalid_command` 拒绝，Owner 接口可进入命令但不存在异常时返回 `not_found` 且不推进 revision。
- 既有 `domain` / `actor` / `review-flow` / `http` 测试继续通过；`pnpm run check` 覆盖新增的 TimerManager 与领域文件。

## 真实 DSH 验证

环境：隔离 `DSH_HOME=/tmp/smn-m07-home`、profile `next-m07`、本地 `link:` 安装本仓库插件；无模型 API key。验证通过工作台与同源 Owner API 完成，未使用临时探测插件。

起始聚合（M1-6 结束）：`revision = 42`、`lastSeq = 54`、`timers = []`。两个历史执行 Run 为 `delivered`：`Builder item 2` 的 `run_12ac1684f4d34313a50b` 与 `M1-6 后继项` 的 `run_73f336296f374aaf9ea0`；`Plan result view` 仍为 `open`，依赖已取消的 `Build plan API`。

### 第一次启动：对账、过期 SLA 与退避重试

1. TimerManager 启动对账后，为两个遗留 `delivered` Run 建立 `run.sla` Timer，并立即按过期的 `dueAt` 触发：
   - `run_12ac…`：`dueAt = 2026-12-31T17:24:44.928Z`，`firedAt = 2026-12-31T18:04:48.995Z`；
   - `run_73f3…`：`dueAt = 2026-12-31T17:59:55.855Z`，`firedAt = 2026-12-31T18:04:49.006Z`。
   两个绑定的 DSH 会话当时均为 `running: false` 且队列/待输入为空，TimerManager 以 idle 触发；领域把两个 Run 标记为 `failed`，错误码 `no_report`，工作项进入 `ready / waitingOn.retry`，`retryCount = 1`，并产生 30 秒后的 `run.retry` Timer（`dueAt = 18:05:18.995Z` / `18:05:19.006Z`）。
2. 同一启动对账为 `Plan result view` 打开 `exception_f53e2d1bd51646bf905e`，`kind = dependency_cancelled`、`options = [requeue, cancel]`；工作台收件箱显示“前置项已取消 · Plan result view”“前置项：Build plan API”及“强制继续 / 取消工作项”，页面无 console/page 错误。截图为 `workbench-m1-7.png`。
3. 30 秒后两个 `run.retry` Timer 自动触发（`firedAt = 18:05:19.250Z` / `18:05:19.262Z`），Actor 在同一命令内自动分派并投递新的执行 Run：
   - `Builder item 2` → `run_bf92ad192d864166b236`（attempt 2，`delivered`），新 `run.sla` 到期于 `18:15:19.813Z`；
   - `M1-6 后继项` → `run_f9cfc68f285e4ff9b389`（attempt 2，`delivered`），新 `run.sla` 到期于 `18:15:19.895Z`。

### 收件箱解决：强制继续并自动分派

4. 在工作台收件箱点击 `Plan result view` 的“强制继续”。Owner API 记录 `exception.resolve` 决定为：
   - `decision = { actor: "owner", value: "requeue", reason: "工作台收件箱处理", at: "2026-12-31T18:05:34.910Z" }`；
   - 异常变为 `resolved`，`Plan result view` 进入 `ready` 并由 Actor 自动分派到 `M0-7 执行席`，新执行 Run `run_d7f665753a2649968df7` 由 Worker 投递为 `delivered`（`messageId = b74e36bd-4cc9-45b8-ac17-3f05346b807d`、`receiptSeq = 50`），`run.sla` 到期于 `18:15:35.352Z`；
   - 收件箱清空；Worker 投递后刷新/重启工作台显示 `Plan result view`“已分派”，运行“已投递”，无 console/page 错误。

### 第二次启动：Timer 恢复与不重复

5. 关闭 DSH 后重新启动（未改任何数据）。两次启动之间：
   - 启动前：`revision = 54`、`lastSeq = 70`、Timer 共 7 个（4 个已触发、3 个未触发）、open 异常 0；
   - 启动后：`revision = 55`、`lastSeq = 71`、Timer 仍为 7 个，ID、`dueAt`、`firedAt` 完全一致；仅新增一条 `timer.reconciled` 事件；open 异常仍为 0，工作项状态不变。说明已有 Timer 从聚合恢复且未重复创建/触发。
6. 重启后工作台显示 `Plan result view`“已分派”、运行“已投递”，收件箱空态“没有需要你处理的事项”；页面无 console/page 错误。截图为 `workbench-m1-7-resolved.png`。
7. 390px 宽度测量：`innerWidth = 390`、`documentElement.scrollWidth = 390`、`.smn-root` 的 `clientWidth/scrollWidth` 均为 390、收件箱宽度 358px，无横向溢出。

### 真实门禁异常与收件箱操作

8. 通过 Owner API 创建 `requiresApproval = true` 的 `M1-7 门禁验收项`（`revision = 56`），回执 `autoExceptionsOpened` 返回 `exception_1d14a10dac9c4bdaa6b9`，`kind = gate`、`options = [approve, reject]`。工作台收件箱显示“人工门禁 · M1-7 门禁验收项”与“批准 / 拒绝”，概览显示“1 项待你处理”；截图为 `workbench-m1-7-gate.png`。
9. 在工作台点击“批准”：异常解决，工作项变为 `ready`（`waitingOn.kind = assignment`）；此时 `M0-7 执行席` 容量 3 已被前三个 `delivered` 运行占满，因此没有立即分派，符合容量策略。随后用 `workItem.cancel` 清理该验证工作项（`revision = 58`，状态 `cancelled`），收件箱为空，无错误。

### 真实 DSH 中未覆盖、由自动化测试覆盖的路径

- 真实 DSH 起始会话均处于 idle，因此本轮真实环境验证的是 `sessionIdle = true` 的超时失败；`running` 与 `pendingInput` 场景下的“仅催办一次、不失败”由 `tests/timer-flow.test.mjs` 覆盖（后续 P1 任务 4 的二次检查与 owner 升级另由 M1-8 `sla-escalation` 场景在真实 DSH 上验证，见 [VERIFICATION-SLA-ESCALATION.md](VERIFICATION-SLA-ESCALATION.md)）。
- 真实 DSH 首次启动的过期 Timer 是启动对账为旧聚合补齐后立即触发的；第二次启动验证了已有 Timer 的恢复与不重复。`持久化过期 Timer 在新进程启动后触发` 由重启自动化测试覆盖，真实 DSH 未单独构造该场景。
- 三轮重试耗尽进入 `retry_exhausted`、评审 SLA/`retry_review`、阻塞报告、`not_retryable`、运行取消与门禁拒绝后的后续异常由自动化测试覆盖；真实 DSH 验证了 `dependency_cancelled`、`gate` 与超时→退避→重试链路。
- 本轮真实 DSH 未执行模型自主调用、脚本化模型端到端或 SIGKILL 崩溃注入；模型闭环已由 M1-8 完成，提交崩溃边界由 M0-6 覆盖。

## 界面与动效

- 收件箱使用现有“安静、精确、像仪表”的方向：中性表面、唯一的语义警告色、8px 状态点、既有按钮圆角 8、面板圆角 16（移动端 12）；不引入 emoji、渐变、光晕或新的字体/颜色 token。
- 文案使用可操作动词（“批准”“拒绝”“重试”“重新评审”“解除阻塞”“强制继续”“取消工作项”），不使用感叹号或夸张承诺；空态为“没有需要你处理的事项”。
- `ui-motion` 选型：主效果仍为 `NAV-01` 分段标签；新增的收件箱条目进入为库外推导：200ms `opacity 0→1` 与 `translateY(4px)→0`，最多 4 项、每项 30ms 错落，只动 `opacity` / `transform`；`prefers-reduced-motion` 下关闭。按钮沿用既有 `scale(0.98)` 150ms 按压反馈。详细记录与六段式提示词见 `docs/UI-MOTION.md`。
- 真实桌面截图：

![M1-7 收件箱与重试等待](workbench-m1-7.png)

![M1-7 门禁异常收件箱](workbench-m1-7-gate.png)

![M1-7 解决后自动分派](workbench-m1-7-resolved.png)

## 限制与未实现项

- 本记录中活动会话或等待审批会话的 SLA 只催办一次；催办后的二次检查与 owner 升级路径已由后续 P1 任务 4 补齐（见 [VERIFICATION-SLA-ESCALATION.md](VERIFICATION-SLA-ESCALATION.md)）。M1-7 当时的验证范围仍是单次催办；后续任务新增了持久二次检查、`sla_escalated` 收件箱异常与继续/取消决定，并保留“不判失败、不取消、不重投”。
- 重试次数、退避基数/上限、执行与评审 SLA 已由 M2-1 改为可配置策略，并提供 owner 命令与工作台策略面板，见 [VERIFICATION-M2-1.md](VERIFICATION-M2-1.md)。
- 启动对账每次会提交一条 `timer.reconciled` 事件；事件压缩与保留策略属于 M3-1。
- 工作台只展示 open 异常；已解决异常的决定保留在 `snapshot.exceptions` 与事件日志中，但还没有独立的已处理历史视图（M2-5/M2-6）。
- 收件箱按钮使用固定 `reason`（“工作台收件箱处理”）；Owner API 可以传自定义 `reason`，工作台尚无自由文本输入。
- 已取消/取代依赖的“强制继续”是 owner 显式越过后继依赖等待；依赖编辑表单仍未实现（M2-4/M2-5）。
- 门禁、重试、重派与暂停的策略配置已由 M2-1 完成，见 [VERIFICATION-M2-1.md](VERIFICATION-M2-1.md)；owner 手动覆盖命令 `run.cancel` / `run.retry` 仍未加入 Owner API 白名单，`run_cancelled` 异常路径由引擎级测试覆盖。
- 390px 只做了工作台/收件箱空态的横向溢出测量；带多个收件箱条目的完整移动端交互、策略面板与诊断视图属于 M2-4/M2-5。
- 真实 DSH 的模型自主端到端与 SIGKILL 崩溃注入已由 M1-8 完成；跨 principal 的 HTTP 越权仍未在真实 DSH 上验证，提交崩溃边界由 M0-6 覆盖，`exception.resolve` 的 owner/agent/outbox/timer 隔离由 `tests/core-service.test.mjs` 覆盖。
- 未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
