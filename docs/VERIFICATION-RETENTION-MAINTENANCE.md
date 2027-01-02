# 保留与维护验证记录（后续目标 P2 任务 12）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；M3-4 升级回归证据生成于 `2027-01-02T03:58:53Z`，M3-2 容量回归证据生成于 `2027-01-02T03:58:53Z`–`2027-01-02T03:59:20Z`，原型对齐证据生成于 `2027-01-02T03:59:20Z`–`2027-01-02T04:00:35Z`，M1-8 回归证据生成于 `2027-01-02T04:01:44Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless（仅原型对齐与 M3-4 打开浏览器）。<br>
验证范围：后台年龄/数量压缩与操作回执裁剪、DSH 投递回执对账、`readModel` 元数据刷新，以及诊断页对应的维护结果与保留策略说明。

## 实现

### 后台保留定时器

- 新增 `host/application/retention-worker.js` 中的 `RetentionWorker`（`start/tick/stop`、防重入、`lastResult`/`lastError`），由 `index.js` 在每个项目 runtime 的 `startRuntimeWorkers` 中与其他 worker 一起启动、在 `stopRuntimeWorkers` 中停止。
- 默认间隔 **60,000ms**，由 `SMN_RETENTION_INTERVAL_MS` 调整（非正整数回退默认值）；`tick` 调用 `CoreService.runBackgroundRetention({ now })`。
- `CoreService.runBackgroundRetention` 在聚合只读时返回 `{ skipped: 'read_only', compacted: false, prunedOperations: 0 }`，否则通过 `CommitStore.compact({ now, trigger: 'background' })` 走 store 队列，与普通提交串行。没有事件或回执变化时不写存储、不追加事件；发生变化时写 `retention.applied` 结构化日志（`baseSeq`/`droppedEvents`/`prunedOperations`/`trigger`）。
- 后台 tick 不修改 Run/Outbox/Timer/席位状态，也不读写 DSH 会话日志；项目暂停不影响保留（只受只读限制）。

### 操作回执裁剪

- `host/infra/retention.js` 新增 `DEFAULT_OPERATION_RETENTION = { maxAgeDays: 30, maxCount: 2000 }` 与 `pruneOperationReceipts(aggregate, { now, preserveOperationIds, maxAgeDays, maxCount })`。
- 裁剪窗口独立于事件保留策略：`at` 早于 `now - maxAgeDays` 的非保护回执先裁剪；若剩余回执仍超过 `maxCount`，按最旧 `commitSeq` 继续裁剪未保护回执。`seat.create` 与 `seat.rotate` 回执始终保护，`preserveOperationIds`（本次提交的 operation）也保留；保护回执即使使总数高于上限也不会被裁剪。缺少 `at` 的旧回执只参与数量窗口。
- 裁剪在 `CommitStore.commitInternal` 的自动压缩之后（保留新 operation）、`CommitStore.compactInternal`（`retention.refresh` 与后台 tick）中执行，并和压缩共用一次原子写入。无变化时不写盘。
- `retentionSummary.prunedOperations` 为累计裁剪数，`lastPrunedAt` 为最近裁剪时间；`retention.refresh`/后台压缩结果中的 `prunedOperations` 为本次调用裁剪数，另返回累计 `totalPrunedOperations`；`lastCompactedAt` 仍只表示最近一次事件压缩。
- 压缩或裁剪后调用 `refreshedReadModel`，刷新 `readModel.baseSeq`、`eventsReplayed`、`digest`（`snapshotDigest(snapshot)`）与 `updatedAt`，保留 `rebuiltAt` 等字段；只有显式 `diagnostics.rebuild` 才写 `rebuiltAt`。

### DSH 投递回执对账

- `diagnostics.reconcile` 仍先通过 `ProjectActor.maintain` 执行本地对账（终态/缺失 Run 结算、过期 inflight 租约重排），随后 `CoreService.reconcileDeliveries` 对当前聚合中仍为 `pending`/`inflight`、`kind=run.deliver`、Run 为 `dispatching` 且存在会话 ID 的副作用（最多 20 个）调用 `sessions.findPromptReceipt({ sessionId, requestId: 'smn-deliver:' + effect.id, signal })`，每次查询 5 秒 `AbortController` 超时。
- 找到回执时：若本地对账已将 pending 副作用重新排队，先通过 `updateOutbox` 领取为 `inflight`（`run.delivered` 派生的 Outbox 更新要求 inflight）；再经 `submitInternal({ type: 'run.delivered', operationId: 'reconcile-delivery:' + effect.id, payload: { runId, deliveryId, messageId?, receiptSeq? } })` 补记投递事件，派生的 Outbox 更新把副作用记为 `done`。若派生更新未结算，再兜底写 `done`。不会调用 `promptText`，不会重复提示会话。
- 返回摘要新增 `receiptChecked`、`receiptsFound`、`delivered`、`receiptsUpdated`、`receiptErrors`；`updated` 为本地对账更新数加本次显式 Outbox 更新数。查询异常、事件写入异常（如并发下状态已变）只增加 `receiptErrors` 并继续处理其他副作用，下一次对账或 Outbox tick 可再次尝试。存在回执核对时写 `reconcile.receipts` 结构化日志。
- 聚合只读时退化为原本地对账结果，不查询 DSH；`diagnostics.reconcile` 仍不追加审计事件、不占用 operationId 幂等记录。

### 诊断与界面

- `/core/diagnostics` 新增 `retention.prunedOperations`、`retention.lastPrunedAt`、顶层 `operations { retained, pruned, lastPrunedAt }` 与 `readModel.updatedAt`。
- 诊断页（不新增页面/动效）：“对账在途投递”的说明与确认文案说明会核对 DSH 会话回执、找到时补记投递事件且不重复提示；结果行追加“核对会话回执 N 项 / 补记投递 N”；“刷新保留策略”结果追加“裁剪 N 条操作回执”；底部保留策略行追加“已裁剪操作回执 N 条”和“读模型元数据更新于 …”。

## 测试

- `pnpm test`：**238 项通过**，0 失败（原 233 项 + 新增 `tests/retention-maintenance.test.mjs` 5 项）。
- `pnpm run check`：通过。
- 新增测试：
  1. `operation receipt pruning honors age and count windows, protects session receipts and refreshes readModel metadata`：验证默认窗口 `{ 30, 2000 }`、30 天过期裁剪、`preserveOperationIds`、`seat.create`/`seat.rotate` 保护、数量窗口按 `commitSeq` 裁剪、无变化返回原聚合、`prunedOperations` 累计与 `lastPrunedAt`、`readModel.updatedAt` 及摘要更新（保留 `rebuiltAt`）、原始聚合不被修改。
  2. `background retention compacts an idle project once, prunes receipts, refreshes readModel and stops writing`：空闲项目经 `runBackgroundRetention` 压缩并裁剪回执，revision/lastSeq 不变、写盘 1 次；再次调用 `compacted:false`/`prunedOperations:0` 且不写盘；诊断接口暴露 `operations`/`retention.prunedOperations`/`readModel.updatedAt` 与摘要；只读跳过且不写盘；重启后压缩与裁剪状态保持；压缩后的新提交保留自己的 operation 回执。
  3. `RetentionWorker runs on an interval, logs applied maintenance and stops cleanly`：真实引擎 `tick` 触发压缩与 `retention.applied` 日志、无变化不重复记日志；假 core 验证周期 tick 与 `stop` 后不再 tick；只读 core 的 `runBackgroundRetention` 不被调用。
  4. `owner reconcile verifies DSH receipts for dispatching deliveries and settles them without prompting again`：模拟 DSH 已接受消息但本地未记回执，`diagnostics.reconcile` 返回 `receiptChecked:1/receiptsFound:1/delivered:1`，Run 变为 `delivered` 且带 `deliveryId`/`messageId`/`receiptSeq`，副作用 `done`，没有额外 `promptText`；再次对账不重复查询或提示。
  5. `owner reconcile keeps local lease requeue when history lacks a receipt and settles once the receipt appears`：过期租约先被本地对账重排为 pending（`requeued:1`、`updated:1`），无回执时 `receiptChecked:1/receiptsFound:0/delivered:0`；DSH 随后接受消息后再对账，先领取 pending 回执再补记 `run.delivered`（`receiptsUpdated:1`、`updated:1`），最终 Run `delivered`、副作用 `done`。
- 回归：
  - **M1-8**：10 个场景、**180 项通过**；证据生成于 `2027-01-02T04:01:44Z`。
  - **M3-4**：**29/29**；无 pageerror、无 console error；证据生成于 `2027-01-02T03:58:53Z`。
  - **M3-2**：**27/27**；证据生成于 `2027-01-02T03:58:53Z`–`2027-01-02T03:59:20Z`。
  - **原型对齐**：**71/71**；0 pageerror、0 console error；证据生成于 `2027-01-02T03:59:20Z`–`2027-01-02T04:00:35Z`（本轮未新增原型检查项）。

## 证据与文件

- [host/application/retention-worker.js](../host/application/retention-worker.js)（后台保留 worker）
- [host/infra/retention.js](../host/infra/retention.js)（`DEFAULT_OPERATION_RETENTION`、`pruneOperationReceipts`、`refreshedReadModel`）
- [host/infra/commit-store.js](../host/infra/commit-store.js)（提交与 `compact` 路径裁剪回执、写盘条件、`readModel` 同步）
- [host/core-service.js](../host/core-service.js)（`runBackgroundRetention`、`findDeliveryReceipt`、`reconcileDeliveries`、`diagnostics.reconcile` 路由）
- [host/application/diagnostics.js](../host/application/diagnostics.js)（`operations`、`prunedOperations`/`lastPrunedAt`、`readModel.updatedAt`）
- [host/application/actor.js](../host/application/actor.js)（维护日志摘要新增裁剪数）
- [index.js](../index.js)（`SMN_RETENTION_INTERVAL_MS` 与 worker 生命周期）
- [client.js](../client.js)（诊断维护文案、结果与保留策略底部说明）
- [tests/retention-maintenance.test.mjs](../tests/retention-maintenance.test.mjs)
- [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)、[m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)、[m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)、[proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- [VERIFICATION-M3-1.md](VERIFICATION-M3-1.md)、[VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)、[VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)、[VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)、[VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)

## 限制

- 后台保留只在 DSH 进程存活时运行（默认 60 秒）；DSH 停止期间不推进，重启后由下次 tick 或提交处理。只读项目跳过，不写盘。
- 操作回执窗口固定为 30 天 / 2000 条，没有加入项目策略字段或环境变量；旧回执缺少 `at` 时只受数量窗口约束。`seat.create`/`seat.rotate` 永不裁剪；其他回执过期后，相同 `operationId` 重放会按新命令校验 revision 与参数，极旧重放可能得到 `stale_revision` 或产生新的业务效果（不保证跨窗口幂等）。
- 回执裁剪与压缩共享一次写盘，但事件摘要 `lastCompactedAt` 只反映事件压缩；仅裁剪回执时只更新 `lastPrunedAt` 与 `readModel.updatedAt`。
- `diagnostics.reconcile` 每次最多核对 20 个 dispatching `run.deliver` 副作用，每个查询 5 秒超时；查询失败或补记失败只计入 `receiptErrors`，不中断其余副作用，也不自动重试（由下次对账或 Outbox tick 触发）。结果中的 `updated` 只统计显式 Outbox 更新，`run.delivered` 派生的自动结算不单独计数。
- 对账读取 DSH 会话历史但不修改 DSH 会话日志，也不向会话发送新提示；若 Run 已离开 `dispatching`，不会查询会话回执，只由本地终态/租约对账处理。
- 未创建新 Release，未改动生产 profile；公开 Release 仍为 v0.1.0/v0.1.1，生产 GUI 的 v0.1.1 不包含这些改动。
