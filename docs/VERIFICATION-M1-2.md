# M1-2 角色能力与确定性自动分派验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：项目角色-能力目录、席位/工作项能力与容量校验、确定性自动分派、自动/手动模式、工作台集成与真实 DSH Owner API。

## 实现范围

- 项目持久化显式 `roleCatalog`；默认包含 `backend`、`frontend`、`qa`、`review`、`coordinator`、`member` 六个角色及其能力。`review` 角色拥有 `review` 能力但不具备 `execute`，因此只读评审席位不会被自动分派执行工作。
- `project.created` 可选携带 `roles` 与 `policy`；owner 命令 `project.update` 替换角色目录（当前仅接受 `roles`，未知字段拒绝），事件为 `project.updated`。
- owner 命令 `policy.update` 设置 `policy.assignment.mode`，支持 `auto`（默认）与 `manual`，事件为 `policy.updated`。
- `seat.bind` 校验角色必须存在于项目角色目录；owner 命令 `seat.roles` 可更新席位的 `roles` 与 `capacity.maxRuns`，事件为 `seat.rolesUpdated`。
- 工作项新增 `requiredCapabilities` 能力要求；`workItem.create` 与 `plan.accepted` 均校验角色存在、能力存在、角色与能力组合可由目录满足，并拒绝重复/超量/超长能力。
- 执行分派要求席位具备 `execute` 能力、满足工作项的 `requiredRole` 与全部 `requiredCapabilities`，且活动运行数小于 `capacity.maxRuns`；评审请求额外要求评审席位具备 `review` 能力与空余容量。
- ProjectActor 在每个命令的基础事件之后，对投影状态运行确定性 `planAutoAssignments`，并把自动分派产生的 `workItem.assigned` 事件追加到**同一提交批次**；操作回执的 `data.autoAssignments` 返回 `{ workItemId, seatId, runId }`。分派仍产生 pending 的 `run.deliver` Outbox 效果。
- 自动分派准入与排序：`execute` 能力 → 角色与能力要求 → 活跃运行数 < 容量；排序为活跃运行数升序、历史执行运行数升序、席位 ID 字典序升序。就绪工作项按创建时间、再按工作项 ID 排序。
- `manual` 模式关闭自动分派，保留 `workItem.assign` 显式分派；切回 `auto` 的同一命令会立即分派现有就绪项。
- 角色目录变更拒绝：移除仍被席位使用的角色、使未完成工作项的角色/能力组合无法满足、使已分派席位不再匹配、使评审席位失去 `review` 能力。席位角色/容量变更拒绝：移除活动工作项依赖的角色、容量低于当前活动运行数。
- 工作台从 `project.roleCatalog` 读取角色选项，显示自动/手动分派模式并提供切换按钮，工作项行显示能力要求；可分派席位按角色、能力、执行能力和容量计算。
- 未实现：角色目录维护界面（通过 Owner API）、Outbox 实际投递与回执、评审运行自动选择、协调者计划 Run、`matrix_plan` 工具、依赖自动解锁、跨会话 claim 模式。

## 自动化测试

`pnpm test` 共 61 项通过，0 失败；`pnpm run check` 通过。

新增覆盖：

- `tests/domain.test.mjs`：项目创建自定义角色目录与手动策略；角色目录校验席位与安全变更；工作项角色/能力/组合校验与席位能力、容量限制；评审能力与容量；自动分派按能力/容量/稳定席位 ID；活跃负载与历史执行次数公平性；席位角色/容量/策略更新校验。
- `tests/actor.test.mjs`：`project.update` 自定义角色、确定性自动分派（`seat_a` 先于 `seat_b`）、容量已满保持 ready、`seat.roles` 扩容后自动补齐、`policy.update` 手动/自动切换、自动分派回执与 Outbox、`operationId` 重放。
- `tests/core-service.test.mjs`：owner 白名单下的 `project.update`、`seat.roles`、`policy.update` 与自动分派；计划提交后自动分派 ready 项。
- `tests/http.test.mjs`：`capacity_exceeded` 映射为 HTTP 409，`role_not_found` 映射为 HTTP 400。
- 原有 M0/M1-1 的提交、崩溃注入、适配层、计划 schema 与状态测试保持通过；崩溃注入种子使用项目级手动模式，继续验证显式 `workItem.assign` 的提交边界。

## 真实 DSH 验证

环境：隔离 `DSH_HOME=/tmp/smn-m07-home`，profile `next-m07`，插件以本地 `link:` 指向当前工作区。生产 profile 未改动。起始数据来自 M0-7/M1-1，revision 6：1 个目标、1 个席位（`backend`、容量 1）、3 个工作项（旧工作项 assigned、`Build plan API` ready、`Plan result view` open）、1 条 pending Outbox。

通过真实 DSH Web 页面同源调用 Owner API，并在页面中验证工作台：

1. 读取 bootstrap：默认六个角色、`policy.assignment.mode = auto`、旧数据中的工作项自动补齐 `requiredCapabilities: []`。
2. 通过 `project.update` 尝试移除仍被席位使用的 `backend` 角色：HTTP 409，`error.code = role_in_use`，revision 保持 6。
3. 通过 `project.update` 增加 `builder` 角色（`capabilities: ['execute', 'build']`）：HTTP 200，revision 7。
4. 取消旧的已分派工作项：HTTP 200，revision 8；该命令批次包含 `workItem.cancelled` 与自动追加的 `workItem.assigned`，操作回执含 `autoAssignments`，原先 ready 的 `Build plan API` 被自动分派到空闲席位。
5. 取消 `Build plan API`：revision 9，席位活动运行归零，`Plan result view` 因依赖未完成保持 open。
6. 通过 `seat.roles` 把席位改为 `roles: ['builder']`、`capacity.maxRuns: 2`：HTTP 200，revision 10。
7. 在自动模式下创建两个要求 `requiredRole: builder`、`requiredCapabilities: ['build']` 的工作项：分别 revision 11、12，均在创建命令内自动分派，回执含 `autoAssignments`，每个回执有 2 个事件。
8. 通过 `policy.update` 切换为 `manual`：revision 13。
9. 创建第三个 builder 工作项：revision 14，没有 `autoAssignments`，保持 `ready`。
10. 手动模式下通过 `seat.roles` 把容量提高到 3：revision 15，仍不自动分派，第三个工作项保持 `ready`。
11. 通过 `policy.update` 切回 `auto`：revision 16，同一命令自动分派第三个工作项；席位活动运行数为 3，回执含 `autoAssignments`。
12. 重新加载工作台：项目概览显示“自动分派”；角色要求下拉包含 `builder`；builder 工作项行显示角色 `builder` 与能力 `build`。点击“切换为手动分派”后概览更新为“手动分派”，点击“切换为自动分派”后恢复“自动分派”，无控制台或页面错误。主冒烟结束时 revision 18。
13. 对最终代码重启同一隔离 profile 复验 UI：执行类角色选项为 `backend`、`builder`、`frontend`、`member`、`qa`（工作项表单不提供仅评审或协调的角色）；再次切换手动/自动模式仍正常，无控制台或页面错误。最终聚合为 `commitSeq = 20`、`lastSeq = 24`。

![工作台 M1-2（隔离 profile 测试数据）](workbench-m1-2.png)

最终写入 `/tmp/smn-m07-home/storages/dsh_session_matrix_next_core.json` 的聚合为 `commitSeq = 20`、`lastSeq = 24`（主冒烟为 18/22，最终 UI 复验再追加两次策略切换）。事件序列包含 `project.updated`、`seat.rolesUpdated`、`policy.updated`，以及多个一次提交内的 `workItem.created`/`workItem.assigned`、`workItem.cancelled`/`workItem.assigned` 组合；操作回执中的 `autoAssignments` 与事件一致。Outbox 中有 5 条 pending 的 `run.deliver`，其中包含已取消运行的历史效果；实际投递与对账仍属于 M1-3。

## 限制与未验证项

- 角色目录与席位角色的编辑目前通过 Owner API；工作台只提供角色选项读取、模式切换和能力展示，没有独立的角色管理设置页。
- M1-2 当时 Outbox 只入队不投递；M1-3 已实现投递、回执与对账，并在同一隔离数据上清理了旧 pending 效果，见 [VERIFICATION-M1-3.md](VERIFICATION-M1-3.md)。
- 评审请求已要求 `review` 能力与容量，但评审席位的自动选择、独立评审 Run 工作流与 `matrix_review` 工具仍属于 M1-5。
- 协调者计划 Run、`matrix_plan`、依赖自动解锁、claim 模式与移动端 390px 验证仍未实现。
- 本轮未重复执行进程级崩溃注入；自动分派事件与基础事件使用同一 CommitStore 提交批次，M0-6 的崩溃一致性证据继续适用。M1 目标的端到端崩溃恢复已由 M1-8 完成，见 [VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)。
- 未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
