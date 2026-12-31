# M1-5 独立评审 Run 与评审结论验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：自动结算已汇报运行、独立评审席位选择、评审 Run 自动创建与投递、`matrix_review` 工具、评审结论 schema、pass/fail 轮次与 `maxCycles`、返工上下文与真实 DSH 工作台。

## 实现范围

- 领域新增 `planAutoReviews()`：在每个命令的基础事件之后，为 `review` 状态且尚未指定评审运行的 work item 选择评审席位。候选必须绑定、具备 `review` 能力、不是该 work item 的执行席位且未超过容量；排序为活跃运行数、历史评审 Run 数、席位 ID。评审选择不受 `policy.assignment.mode` 限制。
- `ProjectActor` 增加两段自动步骤：
  1. 结算当前所有 `reported` 运行（`run.settled`），消耗执行报告或评审结论并释放席位容量；
  2. 执行自动分派（沿用 M1-2 的 `assignment.mode` 规则），随后对等待评审的 work item 自动创建 `review.requested` 与 `run.deliver` 效果，回执新增 `autoSettled` 与 `autoReviews`。评审驳回后，自动返工执行 Run 仍遵循 `assignment.mode`：`auto` 自动重派，`manual` 等待 owner 手动分派。
- 新增 `matrix_review` Agent 工具与 `CoreService.agentReview()`：身份只取 `exec.agent.id` 并解析绑定席位，只能提交分配给自己的评审 Run；先调用领域 `normalizeVerdict()` 预校验，必要时激活 `delivered` 评审 Run，再提交 `review.complete`。重复结论返回原回执；同一 Run 的并发提交由每 Run 锁串行化。
- 评审结论 schema：`verdict` 为 `pass|fail`；`findings[]` 为非空字符串，数量与长度受限；`severity` 可选且长度受限；`review.completed` 拒绝未知字段。`reviewCycles` 在每次有效评审结论后递增；`pass` 完成工作项（或进入完成门禁），`fail` 在轮次未满时回到 `ready` 返工，达到 `policy.review.maxCycles`（默认 2）后进入 `waiting_human`、`review_cycles_exhausted`。
- WorkOrder 上下文扩展：`buildWorkOrderForRun()` 汇总该工作项的 `reportHistory` 与 `reviewHistory`。评审工作单包含待评审报告摘要、成果引用、检查项和验收标准；返工执行工作单包含上次报告与失败评审发现。`matrix_work read` 对评审 Run 返回完整工作单与 `latestReport`；`list` 增加 `verdictResult`、`reviewCycles`。评审工具与工作工具一起由 `SeatToolManager` 安装到绑定席位 Agent 作用域，并在卸载时释放。
- 工作台修复席位元信息显示：工作项显示执行席位、评审席位、评审轮次与最近结论；运行列表显示评审 Run 与状态。说明文案更新为支持 Outbox 投递、结构化汇报与独立评审。

## 自动化测试

`pnpm test` 共 90 项通过，0 失败；`pnpm run check` 通过。

新增/更新覆盖：

- `tests/domain.test.mjs`：`planAutoReviews()` 的评审能力、容量、稳定顺序、执行席位排除与后续绑定后可选；评审 `findings`/`severity`/未知字段/非法 verdict 校验；失败结论递增轮次并进入返工。
- `tests/actor.test.mjs`：报告完成后自动结算执行 Run 并自动创建评审 Run；评审通过自动结算并完成工作项；评审失败自动结算、按发现自动分派返工 Run；第二次失败达到 `maxCycles` 进入 `waiting_human`；没有评审席位时等待，之后绑定独立评审席位会在同一命令中自动创建评审 Run。
- `tests/review-flow.test.mjs`：CoreService 报告后自动评审、评审 Run 列表/读取、报告与历史发现上下文、`matrix_review` pass/fail、执行者/其他席位/未绑定会话越权拒绝、非法 findings 在激活前拒绝、重复 verdict 返回原回执、返工后第二次评审通过、并发 verdict 串行化。
- `tests/agent-tools.test.mjs`：绑定席位 Agent 同时获得 `matrix_work` 与 `matrix_review`；未绑定 Agent 没有工具；`matrix_review` schema、身份传递、Agent 创建/销毁、席位变化与工具卸载。
- `tests/outbox-worker.test.mjs`：评审与返工工作单的 `reportHistory`、`reviewHistory`、报告摘要/成果/检查项和返工提示。
- 既有 M0/M1-1/M1-2/M1-3/M1-4 测试保持通过；M1-4 的 `run.reported` 断言更新为 M1-5 的自动结算后的 `settled`。

## 真实 DSH 验证

环境：隔离 `DSH_HOME=/tmp/smn-m07-home`，profile `next-m07`，插件以本地 `link:` 指向当前工作区；DSH `0.4.0-alpha.1`。起始数据来自 M1-4：`revision = 28`、`lastSeq = 32`，`Builder item 3` 处于 `review`，其执行 Run `run_84c1b369b97d41548c70` 仍为 `reported`，尚无评审席位。

验证方式：通过临时 DSH patch overlay 注入探测插件（不写入本仓库），用 `sessionController.create` 创建普通会话 `session-smn-reviewer-m15` 并解析其 Agent；随后通过 Owner API 绑定 `seat_review_m15`（标签 `M1-5 评审席`，角色 `review`，容量 1）。探测插件等待工具注册并直接调用已注册的 `matrix_work` / `matrix_review` 工具定义，使用真实 Agent 身份。

结果：

1. `seat.bind` 命令返回 `revision = 29`、`lastSeq = 35`，其中：
   - `autoSettled = ["run_84c1b369b97d41548c70"]`；
   - `autoReviews = [{ workItemId: "workItem_6c0b459d285745909666", reviewerSeatId: "seat_review_m15", reviewRunId: "reviewRun_d9d0de93aaa24670a371" }]`。
   初始 M1-4 的 `reported` 执行 Run 被自动结算，且原 `review` 工作项在同一命令中获得独立评审 Run。
2. 评审 Agent 的工具作用域同时出现 `matrix_work` 与 `matrix_review`。
3. Outbox Worker 自动投递评审 Run：`messageId = 6e417159-77ae-41c2-9476-9ae35bca3c55`、`receiptSeq = 3`；评审 Run 为 `delivered`，`reviewCycles = 0`。
4. `matrix_work action=list` 返回该评审 Run（`kind = review`、`state = delivered`、`verdictResult = null`、`canReport = false`）；`matrix_work action=read` 返回：
   - `workOrder.kind = review`、`expectedToolProtocol = matrix_review`；
   - `reportHistory` 1 条，`latestReportSummary = "M1-4 真实 DSH 工具探测：结构化工作单、成果引用与检查字段"`；
   - 成果引用 `docs/VERIFICATION-M1-4.md`、验收标准 `M1-2 smoke acceptance`、`reviewHistory` 为空。
5. `matrix_review` 提交 `pass`、findings 1 条、`severity = low`：返回 `runState = settled`、`workItemState = done`、`reviewCycles = 1`、`replayed = false`。
6. 同一评审 Run 改用 `fail` 重复提交，返回原 `pass` 结论与 `replayed = true`，原 findings 未被替换。
7. 最终数据为 `revision = 33`、`lastSeq = 40`：`Builder item 3` 为 `done`、`reviewerSeatId = seat_review_m15`、`reviewCycles = 1`、`waitingOn = null`；执行 Run 与评审 Run 均为 `settled`；评审结论与 M1-4 报告均保留。
8. 工作台显示 `Builder item 3`“已完成”、`M1-5 评审席`、“评审轮次 1”、“结论 通过”；运行列表同时显示执行 Run 与评审 Run 已结算；说明文案包含“结构化汇报与独立评审”；无 console/page 错误。

![工作台 M1-5（隔离 profile：Builder item 3 完成，独立评审通过）](workbench-m1-5.png)

## 限制与未验证项

- 本轮真实 DSH 验证了评审通过路径；评审驳回后的自动返工、第二次评审与 `maxCycles` 耗尽由自动化测试覆盖，未在真实 DSH 上额外注入驳回。
- 隔离 profile 没有模型 API key，真实 DSH 的工具调用由临时探测插件直接执行已注册工具定义，未验证模型自主选择评审工具；模型驱动的完整闭环已由 M1-8 完成。
- `review.maxCycles` 当前读取项目策略中已持久化的值（默认 2）；owner 修改 `review.maxCycles` 的命令/UI 已由 M2-1 完成，见 [VERIFICATION-M2-1.md](VERIFICATION-M2-1.md)。
- `findings` 目前为非空字符串数组；评审必审约束项、逐项发现覆盖与漏审拒绝属于 M2-3。`fail` 不强制要求至少 1 条 finding。
- 评审选择始终自动；`assignment.mode = manual` 时执行 Run 的手动政策仍适用于返工，owner 需要手动分派返工项。
- 工作台只显示评审席位、轮次与结论摘要；完整报告/发现视图与会话内诊断时间线属于 M2-5/M2-6。
- 未在真实 DSH 上执行评审前/后进程崩溃注入；`run.activated`/`review.completed` 的重试与幂等由自动化测试及 M0-6 提交崩溃边界覆盖，M1 崩溃演练已由 M1-8 完成（覆盖投递/回执与汇报前边界）。
- 未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
