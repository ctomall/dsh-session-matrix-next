# 席位生命周期补齐验证记录（后续目标 P0 任务 2）

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；M1-8 证据生成于 `2027-01-01T12:45:27Z`，原型对齐证据生成于 `2027-01-01T12:40:56Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：`seat.create`、`seat.unbind`、独立新建并绑定普通 DSH 会话、解绑保留记录、跨项目会话标识与创建失败/崩溃后的孤儿会话归档清理。

## 实现

### 领域与命令

- 新增 owner 命令 `seat.create` 与 `seat.unbind`；`seat.create` 发出既有 `seat.bound` 事件，`seat.unbind` 发出 `seat.unbound` 事件。
- `seat.unbound` 保持稳定 `seatId`，把席位标记为 `state = 'removed'`，递增 `bindingEpoch`，记录 `unboundAt`/`unboundReason`，保留 `sessionId`、角色、容量与 `sessionHistory` 作为审计记录；清理隔离状态，并拒绝仍有活动 Run（`active_run_exists`）或未完成工作项引用（`seat_in_use`）的席位。
- 已解绑席位保留在聚合中，但不再参与自动分派、自动评审、自动席位创建、自动规划、预算占用统计、角色目录占用校验与隔离计时器；角色目录更新与不变量允许移除只被已解绑席位引用的历史角色。`seat.bound` 的会话唯一性检查忽略未绑定席位，因此同一个 DSH 会话解绑后可以重新绑定到新席位；`seatId` 本身仍不复用。
- `seat.unbind` 的 HTTP 冲突码包含 `seat_in_use`、`active_run_exists`；`session_creation_pending` 表示上一轮创建会话的清理尚未完成。

### ProjectHub：幂等、创建日志与孤儿清理

- `seat.create` 由 Host 生成 `seatId`（可由调用方指定）与 DSH `sessionId`，在调用 `sessionController.create` 前把创建意图写入共享存储 `registry/session-creations`（`smn-session-creations/1`），记录 `operationId`、项目、操作类型、席位、会话与请求指纹。
- `seat.create` 与 `seat.rotate` 在创建新会话前先读取 `CoreService.operationRecord(operationId)`：已提交的同类型操作直接重放并校验标签/角色/容量或席位/原会话/原因等确定性参数；同 `operationId` 被不同命令或不同参数复用时返回 `operation_conflict`，不会再次创建会话。
- 绑定/换新命令失败时，Hub 通过 `DshSessionAdapter.archiveSession(sessionId, { stopActivity: true })` 归档新会话；成功后删除创建日志。DSH 没有硬删除会话 API，归档会隐藏会话、阻止模型步骤但保留历史。
- `open()` 在启动 worker 前读取创建日志并对账：已提交的 `seat.create`/`seat.rotate` 操作保留其会话；其余日志视为孤儿并归档（若会话不存在则直接清日志）。归档不可用/失败时保留日志并标记 `cleanupFailedAt`，在重启或相同 `operationId` 重试时再尝试；hub 诊断的 `sessionCreations` 返回待清理数与清理失败数。
- `DshSessionAdapter` 通过可选 `workspaceRegistry`（优先）或 `workspaceController` 归档会话；`index.js` 用 `ctx.get(...)` 惰性解析这两个服务，不把它们变成硬依赖。归档后的会话仍由工作区归档集合追踪，适配器测试覆盖 `WorkspaceUnknownSessionError` 到 `session_not_found` 的映射。
- `ProjectHub.listSessions()` 在原始 DSH 会话列表上补充 `matrixBinding`（`bound`/`conflict`、项目名、席位）与 `archived`；跨项目绑定、冲突与归档标记供 Team 页会话选择器使用。`sessionDirectory()` 仍只保存活动绑定。
- `seat.create` 自动新增席位路径（`provisionAutoSeats`）改为调用同一 `seat.create` 路径；`rotateAutomaticSeats` 继续走 `submitSeatRotate`，因此共享幂等、日志与失败补偿。
- 创建日志与绑定目录都位于核心存储域；`seat.create`/`seat.rotate` 的已提交操作在重试时不会重新创建会话。会话创建前失败、创建后绑定失败、绑定成功后崩溃、进程在创建后崩溃等路径分别由单测和真实 DSH 场景覆盖。

### Team 页 UI

- 团队页新增“新建会话”次要操作，抽屉内填写席位名称与角色（逗号分隔），调用 `seat.create`；成功创建普通顶层 DSH 会话并立即绑定，失败时后端归档新会话。
- 席位详情新增“解绑席位”危险操作与内联二次确认，说明会注销矩阵工具、保留席位记录/会话/历史任务、活动 Run 或未完成工作项存在时不可解绑；成功后关闭抽屉并刷新会话列表。
- 会话选择器继续列出普通会话，并标出“已绑定/其他项目/冲突”标签；已被本项目或其他项目绑定的会话、跨项目冲突会话禁用选择。归档会话由 `archived` 标记过滤，不显示在选择器中。
- 团队列表、目标成员卡与工作台席位面板只显示 `state !== 'removed'` 的活动席位；历史工作项/Run 标签仍通过完整 `seatsById` 解析已解绑席位。左侧 1 行说明文案更新为“选择或新建普通 DSH 会话…解绑保留席位记录与会话历史”。
- 不新增一级页签、路由或关键帧动画；新建、解绑和选择器均复用既有抽屉、表单卡片与确认样式。

## 验证结果

### 自动化测试

- `pnpm test`：**204 项通过**，0 失败；新增用例覆盖：
  - `ProjectHub creates and unbinds a seat session while keeping audit history and cross-project listing`：新建会话、幂等重放、参数冲突、解绑、工具/目录/列表状态、同一会话重新绑定；
  - `ProjectHub archives a newly created seat session when the bind command fails`：`seat.create` 绑定失败后归档新会话并清空创建日志；
  - `ProjectHub archives the replacement session when seat.rotate fails after creating it`：换新失败后归档替代会话且保留原绑定；
  - `ProjectHub startup archives orphan creation intents but keeps committed seat sessions`：启动对账归档孤儿、保留已提交席位会话；
  - `ProjectHub rejects unbinding active seats and releases role-catalog use after unbind`：活动 Run 拒绝解绑、已解绑席位不阻塞角色目录移除；
  - `DshSessionAdapter archives sessions through the optional workspace service`：工作区归档适配、`session_not_found` 映射与归档能力缺失时的错误。
- `pnpm run check`：通过（含 e2e 脚本与探针语法检查）。

### 真实 DSH M1-8

- `DSH_BIN=/data/dsh/bin/dsh node tests-e2e/m1-8/run.mjs`：**8 个场景全部通过，共 169 项断言**。
  - 既有 6 个场景仍通过：baseline 26、crash-after-delivery 28、crash-before-report 29、crash-before-delivery 33、crash-after-accepted-prompt 29、coordinator-plan 11。
  - 新增 `seat-lifecycle`（8 项）：`seat.create` 创建绑定席位与真实会话；会话列表显示 `matrixBinding` 且未归档；绑定会话安装 `matrix_work`、`matrix_review`、`matrix_plan`；session-work 显示已绑定；`seat.unbind` 保留移除记录并递增纪元；解绑后会话仍在 DSH 列表且无项目绑定；session-work 回到未绑定；解绑后三个矩阵工具均注销。
  - 新增 `orphan-cleanup`（5 项）：创建并解绑真实会话后停止 DSH，向 `registry/session-creations` 注入未提交的创建意图，重启后对账归档该会话；工作区归档集合包含会话；诊断 `hub.sessionCreations` 归零；解绑席位记录仍保留。
  - 证据：[m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)。

### 真实 DSH + Chromium 原型对齐

- `node tests-e2e/proto-alignment/run.mjs`：**33/33 通过**，0 pageerror、0 console error。
  - 新增/更新检查：会话选择器标出并禁用“已绑定到其他项目：备份复核”的真实会话；打开“新建会话”抽屉并创建 `qa` 角色的真实 DSH 会话；新席位立即绑定且会话列表可见；席位详情提供解绑入口；二次确认解绑后保留 `state=removed` 记录、会话未归档、目录无绑定、团队列表不再显示。
  - 原有全部检查通过，包括目标规划失败/重试、自动轮换、成员卡、约束抽屉、全部项目聚合与 390px 移动端。
  - 证据：[proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)；新截图：`docs/proto-team-create-session.png`、`docs/proto-team-unbind-confirm.png`（团队页现有截图也刷新）。

## 限制

- 新建会话使用项目 `rootPath` 与 DSH 默认预设；会话标题、DSH 预设/角色提示、`autoCreateSeats` 的真实 DSH 演练由后续“会话策略补齐”任务负责。
- 解绑要求没有活动 Run 且没有未完成工作项引用该席位；在途 Run 不迁移、不重投。解绑不归档原会话，只注销活动绑定与矩阵工具。
- 归档不可用或失败时不会静默丢弃孤儿登记：日志保留并标记 `cleanupFailedAt`，重试时机为重启或复用同一 `operationId`；不提供独立的后台清理定时器。
- `seat.create`/`seat.rotate` 的幂等预检依赖已提交操作的参数指纹与创建日志；极端并发下若同一 `operationId` 被同时提交为不同载荷，由 Actor 的 `operation_conflict` 拒绝，已创建但未绑定的会话会被归档。
- M0–任务 11 的聚合不裁剪已提交 operation 回执；幂等预检直接依赖这些回执。任务 12 已实现回执裁剪（默认 30 天 / 2000 条窗口），并始终保留 `seat.create`/`seat.rotate` 回执以防极旧 `operationId` 重放再次创建会话；见 [VERIFICATION-RETENTION-MAINTENANCE.md](VERIFICATION-RETENTION-MAINTENANCE.md)。
- 已解绑席位保留在聚合中，历史运行和 UI 仍可解析其标签；团队页不提供已解绑席位的历史列表，审计可通过事件时间线、诊断与会话列表查看。
- 未创建新 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 未改动且仍安装旧版。

## 文件

- [tests-e2e/m1-8/README.md](../tests-e2e/m1-8/README.md)
- [tests-e2e/proto-alignment/README.md](../tests-e2e/proto-alignment/README.md)
- [docs/VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)
- [docs/VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)
- [tests/project-hub.test.mjs](../tests/project-hub.test.mjs)
- [tests/adapters.test.mjs](../tests/adapters.test.mjs)
