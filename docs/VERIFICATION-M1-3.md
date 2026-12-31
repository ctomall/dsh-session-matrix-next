# M1-3 持久 Outbox 投递、回执与对账验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：CommitStore Outbox 效果更新、Actor 生命周期派生、投递回执字段、DSH 会话历史对账、Outbox Worker、插件启动恢复与真实 DSH 投递。

## 实现范围

- `CommitStore` 支持在同一事件提交批次内更新既有 Outbox 效果字段（`state`、`attempts`、`nextAttemptAt`、`leaseUntil`、`lastError`），并校验状态迁移和 attempts 单调性。另有内部 `updateEffects` 仅更新 Outbox，不追加事件/操作，也不推进 `commitSeq`/`lastSeq`，用于清理失效效果和内部簿记。
- `ProjectActor` 仍是唯一写者。它从运行事件派生 Outbox 更新：`run.dispatching` 使对应 `effect_deliver_<runId>` 变为 `inflight`、attempts 加一并写入租约；`run.delivered` 使其变为 `done`；运行变为 `failed`/`cancelled`（含工作项取消、取代）时，将尚未完成的对应效果标为 `failed`。Actor 新增 `updateOutbox`，但仅在 Actor 邮箱内串行执行。
- `CoreService` 新增内部命令入口 `submitInternal()`，只接受 `run.dispatching`、`run.delivered`、`run.fail`，强制 actor 为 `{ kind: 'system', id: 'outbox' }`，不通过 Owner HTTP API 暴露；新增 `updateOutbox()`。
- 运行记录新增 `deliveryId`、`messageId`、`receiptSeq`；`run.delivered` 接收并持久化 DSH 投递回执。成功投递以效果 ID 作为 `deliveryId`，同时记录 DSH 消息 ID 与事件序号。
- `DshSessionAdapter` 新增 `findPromptReceipt()`：通过 `sessionController.events` 扫描有界的历史消息页（最多 5 页、每页 200 条），在 `agent/inbox/spliced` 与 `user/message` 事件中按稳定 `source.rpcId` 查找投递消息。
- 新增 `OutboxWorker`：插件 `apply()` 启动，`ctx.effect` 卸载时停止；默认每 500ms 轮询一次，单次最多处理 20 条，单 Worker 串行执行，不持有 Actor 锁等待 DSH。
  - 待处理的 `run.deliver` 先通过 Actor 提交 `run.dispatching` 领取（效果转 inflight、attempts 加一、写租约），再调用 DSH `sessionController.prompt`（mode `queue`），使用稳定 `requestId = smn-deliver:<effectId>`。
  - 投递成功后通过 Actor 提交 `run.delivered`，效果转 done，并写入会话历史中查到的 `messageId`/`receiptSeq`。
  - 对已处于 inflight 的效果，先查 DSH 历史：找到投递回执则直接补记 delivered，不重复 prompt；未找到则以同一 requestId 重投（DSH 对相同 requestId 幂等），推进 attempts 后继续。
  - 运行已取消/失败、运行缺失或工作项缺失的旧效果由 Worker 标记 failed，不发送 prompt。
  - 投递异常通过 Actor 提交 `run.fail`，异常映射到 `run.failed` 与 `failed` 效果；`session/not-found`、`gateway/bad-request`、未绑定会话按不可重试处理。
  - 工作单文本包含 projectId、objectiveId、workItemId、runId、deliveryId、kind、expectedTool、title、截断到 1200 字符的 brief、全部验收标准、角色/能力要求与结果提交协议。
- 工作台沿用现有运行/投递视图，运行状态显示“已投递”，Meta 不再显示待投递。未新增独立诊断页。

## 自动化测试

`pnpm test` 共 72 项通过，0 失败；`pnpm run check` 通过。

新增/更新覆盖：

- `tests/commit-store.test.mjs`：事件批次内原子更新 Outbox 状态、attempts/lease；终态不可回退；事件无关的 Outbox 更新不改变 commitSeq/lastSeq 且可恢复；空更新、未知效果与非法转换拒绝。
- `tests/actor.test.mjs`：`run.dispatching` 领取效果、`run.delivered` 写入回执并完成效果、取消工作项将待投递效果标为 failed。
- `tests/adapters.test.mjs`：DSH 历史回执查找（`agent/inbox/spliced` 与 `user/message`、跨页扫描、`beforeSeq` 游标、requestId 匹配）。
- `tests/outbox-worker.test.mjs`：正常投递与回执、不重复投递、inflight 历史对账不重投、无历史时同 requestId 重投、投递失败与手动模式保持 ready、自动模式失败后新 Run 投递、`start()`/`stop()` 自动投递、工作单文本内容与 brief 截断。
- `tests-support/fake-adapters.mjs`：假会话记录稳定 requestId 与消息序号，并提供 `findPromptReceipt`。
- 既有 M0/M1-1/M1-2 测试保持通过。

## 真实 DSH 验证

环境：隔离 `DSH_HOME=/tmp/smn-m07-home`，profile `next-m07`，插件以本地 `link:` 指向当前工作区；DSH `0.4.0-alpha.1`。起始数据来自 M1-2：`commitSeq = 20`、`lastSeq = 24`，Outbox 有 5 条 pending 的 `run.deliver`——其中 2 条属于已取消的运行，3 条属于 3 个排队运行，目标均为已绑定的 builder 席位会话。

启动真实 DSH 后，Worker 自动完成：

1. 2 条已取消运行的旧效果被清理为 `failed`，`attempts = 0`、`leaseUntil = null`、`lastError` 记录对应取消原因（`M1-2 smoke cleanup`），未发送 prompt。
2. 3 条排队运行依次经历 `run.dispatching` → `run.delivered`：效果 `done`、`attempts = 1`、`leaseUntil = null`；运行状态均为 `delivered`。
3. 3 个运行均写入真实 DSH 回执：
   - `run_738b95c12b804346a251`：`messageId = 3760ad7c-334b-4686-a11c-e041217a19f7`，`receiptSeq = 4`；
   - `run_12ac1684f4d34313a50b`：`messageId = ca7c6b80-3673-43cf-892f-5586ea2c8848`，`receiptSeq = 8`；
   - `run_84c1b369b97d41548c70`：`messageId = 9be395dd-08a0-4c83-8e37-3dc46e66846d`，`receiptSeq = 9`。
4. 最终聚合为 `commitSeq = 26`、`lastSeq = 30`：3 次领取 + 3 次投递回执共 6 次事件提交；2 次失效效果清理是仅 Outbox 更新，不推进事件 revision。
5. 工作台重新加载后项目概览为“1 个目标 · 1 个席位 · 自动分派”，无待投递计数；运行列表显示 3 条“已投递”、2 条“已取消”；DSH 会话列表中对应会话已出现由工作单文本生成的标题。页面无 console/page 错误。Worker 在 Host 输出中没有警告。

![工作台 M1-3（隔离 profile：3 条运行已投递）](workbench-m1-3.png)

## 限制与未验证项

- M1-3 当时只验证工作单被 DSH 接受、写入会话历史并在插件侧记录投递回执；Agent 开始执行（`run.activated`）与结构化汇报已由 M1-4 完成，见 [VERIFICATION-M1-4.md](VERIFICATION-M1-4.md)。独立评审仍属于 M1-5。
- M1-3 时工作单文本已标注后续协议工具 `matrix_work` / `matrix_review`；`matrix_work` 已由 M1-4 接入，`matrix_review` 仍待 M1-5。
- 投递失败当前通过 `run.fail` 进入领域重试/等待人工；未实现带退避的持久重试定时器、投递异常收件箱与超时催办，属于 M1-7。
- 仅实现 `run.deliver` 效果类型；其他未来效果类型会被 Worker 忽略。
- 失效效果的仅 Outbox 清理不推进 `commitSeq`/`lastSeq`；当前工作台通过刷新读取，尚未提供实时 Outbox 诊断订阅。
- Worker 为单实例；租约字段已持久化并用于状态记录，但未实现多 Worker fencing。
- 本轮没有在真实 DSH 上执行 Worker 崩溃注入；自动化测试通过预先领取为 inflight、历史有/无回执两种路径验证对账与幂等。进程级提交崩溃注入仍由 M0-6 覆盖，M1 目标端到端崩溃演练已由 M1-8 完成，见 [VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)。
- 未创建新的公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
