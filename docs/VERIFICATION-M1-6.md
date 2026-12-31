# M1-6 任务依赖与自动解锁验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：任务依赖前置校验、完成后的自动解锁、后继立即分派、审批门禁、已取消前置项的等待行为、后继工作单的前置成果上下文与工作台依赖显示。

## 实现范围

- 领域新增 `planDependencyUnlocks(state)`：按创建时间与工作项 ID 稳定排序，返回所有 `open`、等待 `dependency` 且全部依赖已 `done` 的工作项。`workItem.ready` 仍由领域 reducer 再次校验依赖满足性；需要执行审批的后继项进入 `waiting_human`（`gate/execution`），不直接进入分派。
- `ProjectActor` 在每个命令的自动步骤中增加依赖解锁，顺序为：
  1. 基础事件；
  2. 自动结算所有 `reported` 运行；
  3. 为满足依赖的 `open` 后继项追加 `workItem.ready`；
  4. 执行自动分派（`assignment.mode=auto` 时立即创建后继执行 Run 与 `run.deliver` 效果）；
  5. 自动评审选择。
  回执新增 `autoUnlocked`。因此 review pass、完成门禁批准等使前置项变为 `done` 的命令，会在同一原子批次中解锁并（自动模式下）分派后继项。
- 任务依赖本身继续在 `workItem.create`、计划接受与投影不变量中校验：依赖必须存在、不能自依赖、不能重复、计划依赖必须无环；已取消/取代的前置项不视为完成，依赖项保持 `open` 等待，不会被误解锁。
- WorkOrder 增加结构化依赖上下文 `dependencies[]`：每项包含 `workItemId`、`title`、`state` 和该前置工作项的最新执行报告 `latestReport`。`renderWorkOrderText` 显示前置标题/状态/报告摘要/成果路径；完整前置报告通过 `matrix_work read` 读取。后继 Agent 因而能直接获得已满足依赖的成果摘要和引用。
- 工作台工作项元信息显示依赖项标题；原有“等待依赖”状态、`Plan result view` 等依赖项可以直观看到前置关系。
- `matrix_work report` 与 `matrix_review` 的工具结果透传 `autoSettled`/`autoUnlocked`/`autoAssignments`/`autoReviews`，便于 Agent 看到本次命令的自动推进结果。

## 自动化测试

`pnpm test` 共 94 项通过，0 失败；`pnpm run check` 通过。

新增/更新覆盖：

- `tests/domain.test.mjs`：`planDependencyUnlocks()` 的未满足依赖、多依赖、传递解锁与稳定顺序；已取消前置项不触发解锁；带执行审批的后继项解锁后进入 `waiting_human` 门禁。
- `tests/actor.test.mjs`：前置项评审通过命令在同一批次返回 `autoUnlocked`，并自动创建后继执行 Run、记录后继 `waitingOn` 与 `run.deliver` 效果；后继 Run 初始为 `queued`。
- `tests/outbox-worker.test.mjs`：后继 WorkOrder 的 `dependencies[]` 包含前置标题、完成状态、最新报告摘要/成果引用，文本包含 `dependencies:` 区块。
- `tests/review-flow.test.mjs`：`matrix_work report` 与 `matrix_review` 返回的自动字段（`autoSettled`、`autoReviews`、`autoUnlocked`、`autoAssignments`）。
- 既有 M0/M1-1 至 M1-5 测试保持通过；M1-5 的评审选择、自动结算与自动评审测试不受依赖解锁插入影响。

## 真实 DSH 验证

环境：隔离 `DSH_HOME=/tmp/smn-m07-home`，profile `next-m07`，插件以本地 `link:` 指向当前工作区；DSH `0.4.0-alpha.1`。起始数据为 M1-5 后状态：`revision = 33`、`lastSeq = 40`，`Builder item 1` 为 `assigned`，其执行 Run `run_738b95c12b804346a251` 为 `delivered`（`canReport = true`）；执行席 `M0-7 执行席`、评审席 `M1-5 评审席` 均已绑定。

验证方式：通过临时 DSH patch overlay 注入探测插件（不写入本仓库），解析执行席与评审席会话的 Agent，等待 Owner API 创建依赖后继项后：

1. 通过 Owner API 创建 `M1-6 后继项`（ID `workItem_23703ba294a54551811c`），`dependencies = [workItem_3afe1fccf6064fa09281]`（`Builder item 1`）、`requiredRole = builder`，创建命令返回 `revision = 34`、`lastSeq = 41`，无自动分派，后继项保持 `open`。
2. 执行 Agent 调用 `matrix_work action=report` 提交 `Builder item 1` 的 done 报告（成果 `docs/VERIFICATION-M1-6.md`、检查项 2 条）：
   - 结果 `runState = settled`、`workItemState = review`、`autoSettled = [run_738b95c12b804346a251]`；
   - 自动创建评审 Run `reviewRun_1d218b45cb4d4fcda0a2` 并投递（`messageId = 959d9e6e-3fff-4cd8-b9f9-3b97ac1f99aa`、`receiptSeq = 20`），评审 Agent 的 `matrix_work read` 返回 `reportHistory` 1 与 M1-6 报告摘要。
3. 评审 Agent 调用 `matrix_review` 提交 `pass`、findings 1 条、`severity = low`：
   - 结果 `runState = settled`、`workItemState = done`、`reviewCycles = 1`；
   - `autoUnlocked = [workItem_23703ba294a54551811c]`；
   - `autoAssignments = [{ workItemId: workItem_23703ba294a54551811c, seatId: seat_6e9922414c0f42d89eac, runId: run_73f336296f374aaf9ea0 }]`。
4. Outbox Worker 投递后继 Run `run_73f336296f374aaf9ea0`：`messageId = 340c6fae-8f54-4b7c-93d2-d065d6cbf966`、`receiptSeq = 25`；后继项为 `assigned`、`waitingOn = { kind: "run", refId: run_73f336296f374aaf9ea0 }`，执行 Run 为 `delivered`。
5. 执行 Agent 用 `matrix_work read` 读取后继 Run，返回 `workOrder.dependencies`：
   - `Builder item 1`、`state = done`；
   - `latestReport.summary = "M1-6 真实 DSH 依赖前置项完成：Builder item 1"`；
   - 成果引用 `docs/VERIFICATION-M1-6.md` 与 2 条检查项。
6. 最终聚合为 `revision = 42`、`lastSeq = 54`：前置项 `done`、`reviewCycles = 1`；后继项 `assigned`，绑定执行席，依赖持续满足；前置执行/评审 Run 均为 `settled`，后继执行 Run 为 `delivered`。
7. 工作台显示 `M1-6 后继项`“已分派”、`依赖：Builder item 1`、运行“已投递”；`Builder item 1` 已完成并显示评审席位、轮次与结论。原有 `Plan result view` 仍显示“等待依赖 / 依赖：Build plan API”，因为 `Build plan API` 已取消，未被误解锁。页面无 console/page 错误。

![工作台 M1-6（后继项自动解锁并分派）](workbench-m1-6.png)

## 限制与未验证项

- 本轮真实 DSH 只验证了一层依赖的完成解锁与自动分派；多依赖、传递解锁、审批门禁与已取消前置项由自动化测试覆盖。多级链路尚未在真实 DSH 上额外注入。
- 隔离 profile 没有模型 API key，真实 DSH 中的报告与评审工具由临时探测插件直接执行已注册工具定义，未验证模型自主选择工具；完整模型闭环已由 M1-8 完成。
- 工作台提供依赖显示，但尚未提供依赖编辑表单；依赖目前通过 `workItem.create` Owner API 或 `plan.submit` 写入。完整依赖编辑体验留待后续 UI 任务。
- 已取消/取代的前置项不会自动解锁或升级后继项；其后继项保持 `open` 等待。M1-7 已在启动对账/后续命令中为这类后继项打开 `dependency_cancelled` 收件箱异常，owner 可“强制继续”或取消；真实 DSH 的 `Plan result view` 已在 M1-7 中通过“强制继续”自动分派，见 [VERIFICATION-M1-7.md](VERIFICATION-M1-7.md)。
- `workItem.ready` 对需要执行审批的后继项转到 `waiting_human` 执行门禁，不自动分派；执行门禁批准由 M1-7 的异常收件箱承接，风险门禁策略已由 M2-1 完成，见 [VERIFICATION-M2-1.md](VERIFICATION-M2-1.md)。
- 工作台只显示依赖标题；完整依赖图、诊断时间线与移动端体验属于 M2-4/M2-5。
- 未在真实 DSH 上执行依赖解锁前后进程崩溃注入；自动解锁与命令提交共享同一原子批次，提交崩溃边界由 M0-6 覆盖，M1 崩溃演练已由 M1-8 完成。
- 未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
