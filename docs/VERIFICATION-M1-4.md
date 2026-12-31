# M1-4 结构化工作单/汇报与报告必填验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：结构化 WorkOrder、`matrix_work` Agent 工具、绑定席位身份解析、工具安装生命周期、报告 schema 与必填字段、delivered→active→reported 激活链、报告幂等与真实 DSH 工作台状态。

> 本记录反映 M1-4 提交时的行为。M1-5 起，报告提交后运行会自动结算；done 报告在有独立评审席位时会自动创建评审 Run，见 [VERIFICATION-M1-5.md](VERIFICATION-M1-5.md)。

## 实现范围

- `host/application/work-order.js` 拆分为 `buildWorkOrder` 与 `renderWorkOrderText`。结构化载荷包含 `projectId`、`objectiveId`、`workItemId`、`runId`、`deliveryId`、`kind`、`title`、完整 `brief`、`acceptanceCriteria[]`、`artifacts[]`、`budget`、`deadline`、`expectedToolProtocol`、`requiredRole` 与 `requiredCapabilities[]`。投递消息只截断 brief（1200 字符）并写明汇报契约；`matrix_work read` 与 Outbox Worker 共用同一构建器。
- 领域报告 schema 扩展 `normalizeReport()`：`done` 必须有非空 `summary`、至少 1 条 `artifacts[]` 与至少 1 条 `checks[]`；`blocked` 必须有非空 `blockedReason`。`artifacts` 项为 `{ path, description? }`，路径必须为项目内相对路径（拒绝绝对路径、盘符、`..` 与空字符），路径唯一且有数量/长度限制；`checks` 项为 `{ name, status: pass|fail|skipped, detail? }`，名称唯一且有数量/长度限制。报告、成果引用与检查项均拒绝未知字段。投影不变量同步校验存储报告的结构与必填项。
- `matrix_work` 工具注册在每个绑定席位 Agent 的作用域工具表，动作为 `list`、`read`、`report`。工具身份只取 `exec.agent.id`，schema 不接受 `projectId` 或 `seatId`；CoreService 通过绑定席位解析当前会话，`list` 只返回该席位的运行，`read`/`report` 拒绝其他席位与未绑定会话。`read` 可用于评审运行（只读），`report` 只接受执行运行。
- 新增 `SeatToolManager`：监听 `agent/created`、`agent/disposed`，并订阅 `CoreService.onSeatChange()`（`seat.bind`、`seat.roles` 提交后触发），在 Agent 创建、席位绑定/角色变化时安装或移除工具；插件停止时释放全部工具注册。现有 Agent 在插件启动扫描时处理；`agents` 服务暂时不可用时保留已安装注册，只跳过本次列表刷新。
- `CoreService` 新增 `agentWorkList()`、`agentWorkRead()`、`agentWorkReport()` 和内部 Agent 命令入口。报告流程先调用领域 `normalizeReport()` 预校验；若运行为 `delivered`，先以 Agent actor 提交 `run.activate`，再提交 `run.report`。已存在报告直接返回原回执；同一 Run 的并发报告通过每 Run 串行锁保证只写入一次，其余请求返回原回执。`run.activate`/`run.report` 仍不在 Owner HTTP 命令白名单中。
- 工作台显示运行状态“已汇报”、工作项状态“评审中”；说明文案更新为支持 Outbox 投递与结构化汇报。当前不新增报告摘要/检查项详情面板。

## 自动化测试

`pnpm test` 共 81 项通过，0 失败；`pnpm run check` 通过。

新增/更新覆盖：

- `tests/domain.test.mjs`：`done` 缺成果/缺检查项、绝对路径与 `..` 路径、成果/检查结构错误、重复路径/检查名、`blocked` 缺原因、未知字段被拒绝；合法报告保存完整 `artifacts` 与 `checks`；状态不变时非法报告不推进事件、不激活运行、不改变工作项；重复报告与重复事件仍幂等。
- `tests/agent-work.test.mjs`：绑定席位解析；未绑定会话、其他席位运行的拒绝；`list`/`read` 内容与工作单字段；`done` 先预校验再激活并写入；`blocked` 报告与 unblock 前状态；重复报告返回原回执；并发报告串行化；`seat.bind`/`seat.roles` 触发席位变化通知。
- `tests/agent-tools.test.mjs`：仅给绑定 Agent 安装 `matrix_work`；工具 schema（动作、产物/检查项结构、无额外字段）；`list`/`read`/`report` 执行与身份不接受 projectId/seatId；Agent 创建/销毁、席位绑定变化与刷新；插件停止释放工具；`agents` 服务缺失时保留现有注册。
- `tests/outbox-worker.test.mjs`：结构化工作单与文本投影分离，字段完整、brief 仅在文本中截断，执行/评审/计划协议分别为 `matrix_work`/`matrix_review`/`matrix_plan`。
- 既有 M0/M1-1/M1-2/M1-3 测试及 `tests/actor.test.mjs`、`tests/core-service.test.mjs` 的 done 报告样例同步为含成果与检查项的新 schema，全部保持通过。

## 真实 DSH 验证

环境：隔离 `DSH_HOME=/tmp/smn-m07-home`，profile `next-m07`，插件以本地 `link:` 指向当前工作区；DSH `0.4.0-alpha.1`。起始数据来自 M1-3：`commitSeq = 26`、`lastSeq = 30`，存在 1 个已绑定席位（`seat_6e9922414c0f42d89eac` → `session-a4c981b4-4dbd-44a6-9be2-a8cf2f80e7b8`）和 3 条已投递运行。

验证方式：使用一个临时 DSH patch overlay 注入探测插件（不写入本仓库），监听 Agent 生命周期并直接调用已注册的工具定义，用真实 `agent.id` 执行 `list`、`read`、`report`。真实 DSH 中未提供模型 API key，因此没有模型自主发起工具调用。

结果：

1. 打开绑定会话后触发 Agent 创建；探测插件通过 `agent.ctx.tools.getRegistration('matrix_work', agent)` 找到工具，`host = independent`。另一未绑定席位会话的 Agent 作用域工具列表不含 `matrix_work`，说明工具按绑定席位隔离安装。
2. `matrix_work action=list` 返回绑定席位 `seat_6e9922414c0f42d89eac`，以及 5 个运行：3 个 `delivered` 运行 `canReport = true`，2 个已取消运行 `canReport = false`。
3. 对 `run_84c1b369b97d41548c70` 执行 `action=read`，返回完整结构化工作单键（`projectId`、`objectiveId`、`workItemId`、`runId`、`deliveryId`、`kind`、`title`、`brief`、`acceptanceCriteria`、`artifacts`、`budget`、`deadline`、`expectedToolProtocol`、`requiredRole`、`requiredCapabilities`），`expectedToolProtocol = matrix_work`，运行仍为 `delivered`，工作项为 `assigned`。
4. 提交 `artifacts: []`、`checks: []` 的 done 报告被拒绝，返回 `DomainError`，错误码 `report_artifacts_required`；运行未被激活、报告未写入。
5. 提交合法 done 报告（`artifacts` 1 条、`checks` 2 条）成功：`runState = reported`、`replayed = false`，报告保存 `summary`、`artifacts`、`checks`、`blockedReason: null`、`idempotencyKey: matrix_work:report:run_84c1b369b97d41548c70` 与 `createdAt`。
6. 用相同 Run、不同 summary 重复提交，返回原报告（`replayed = true`，summary 未被替换），确认真实 DSH 中的幂等回执路径。
7. 落盘聚合从 `commitSeq = 26`/`lastSeq = 30` 变为 `commitSeq = 28`/`lastSeq = 32`：`run_84c1b369b97d41548c70` 状态为 `reported`，写入 `startedAt = 2026-12-31T17:28:53.180Z`、`reportedAt = 2026-12-31T17:28:53.187Z`；对应工作项 `workItem_6c0b459d285745909666` 进入 `review`，`waitingOn = { kind: 'review', reason: 'report_done' }`。
8. 工作台重新加载后显示 Builder item 3“评审中”、对应运行“已汇报”，说明文案包含 Outbox 投递与结构化汇报；页面无 console/page 错误。其余两条已投递运行保持 `delivered`。

![工作台 M1-4（隔离 profile：运行已汇报、工作项进入评审）](workbench-m1-4.png)

## 限制与未验证项

- 本轮真实 DSH 验证直接调用已注册的工具定义，未通过模型自主调用工具；打开绑定会话时模型请求因隔离 profile 没有 API key 以 `MISSING_CREDENTIAL` 失败。模型驱动的完整目标→执行→汇报闭环已由 M1-8 完成。
- 报告校验只覆盖结构、必填项与路径形状；不校验成果文件存在、哈希或项目约束要求的检查项，这些属于 M2-3。`done` 要求至少 1 条检查项，但不要求其中至少 1 条为 `pass`。
- M1-4 时 `matrix_work` 是执行/读取工具；独立评审 Run、`matrix_review` 与评审结论已由 M1-5 完成，见 [VERIFICATION-M1-5.md](VERIFICATION-M1-5.md)。
- M1-4 时工作台只展示“已汇报/评审中”状态；M1-5 起增加评审席位、轮次与结论摘要，尚未展示报告摘要、检查项详情或报告时间线；会话内工作视图与诊断时间线属于 M2-5，完整前端状态打磨属于 M2-6。
- `matrix_work list` 当前返回该席位全部可见运行，未分页；大规模工作项/事件压缩与读模型属于 M3。
- 真实 DSH 只验证了一个绑定会话和一个未绑定会话的安装隔离；Agent 销毁释放、席位角色变化刷新、并发报告串行化由自动化测试覆盖，未在真实 DSH 上逐一注入。
- 未在真实 DSH 上执行汇报前后进程崩溃注入；自动化测试覆盖报告预校验失败不激活、重复/并发返回原回执。汇报前的进程级崩溃恢复已由 M1-8 完成；汇报后的幂等由自动化测试与报告状态机覆盖。
- 未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
