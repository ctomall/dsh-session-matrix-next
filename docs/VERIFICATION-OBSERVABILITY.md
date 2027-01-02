# 可观测性与通知验证记录（后续目标 P2 任务 13）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；原型对齐证据生成于 `2027-01-02T04:13:57Z`–`2027-01-02T04:15:22Z`，M3-4 升级回归证据生成于 `2027-01-02T04:19:10Z`–`2027-01-02T04:20:16Z`，M3-2 容量回归证据生成于 `2027-01-02T04:17:21Z`–`2027-01-02T04:17:48Z`，M1-8 回归证据生成于 `2027-01-02T04:16:50Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless（仅原型对齐与 M3-4 打开浏览器）。<br>
验证范围：运行指标持久化与恢复、Host 级全局限流、结构化日志文件轮转、webhook 重试、可选 DSH IM 通道与浏览器桌面通知。

## 实现

### 指标持久化

- 新增 `host/application/metrics-persistence.js`：格式 `smn-observability/1`（schemaVersion 1），在核心存储域的表内使用辅助键 `observability/project/<projectId>`（单项目）与 `observability/global`（Hub 级）。读写失败或不兼容记录只记录状态并回退为空，不影响项目打开与命令提交。
- 单项目记录保存 Actor 累计计数：`processed`、`failed`、`maxQueueDepth`、最近 200 个命令耗时 `durations`、`lastCommandAt`、`lastError`；打开项目时在 `CoreService.open` 恢复（`queueDepth` 始终从 0 开始，恢复计数使用累加语义）。
- 全局记录保存结构化日志累计 `total`/`byLevel`、通知累计计数及各通道计数（`channels[]`，含 `queued/delivered/failed/dropped/retried/exhausted/lastAttemptAt/lastError`）、全局限流累计 `allowed/rejected/lastRejectedAt/lastRejectedReason`；`ProjectHub.open` 在打开项目前恢复，`ProjectHub.close` 在关闭 runtime 前最后写入一次。
- 新增 `host/application/metrics-worker.js`（`MetricsWorker`）：每项目 Hub 启动后按 `SMN_METRICS_INTERVAL_MS`（默认 15,000ms）调用 `ProjectHub.persistMetrics({ trigger: 'interval' })`；失败记 `metrics.worker.log`，成功不刷日志。写入经 `metricsQueue` 串行化，避免旧快照覆盖新快照。
- 项目处于只读/回滚模式时 `CoreService.persistMetrics` 返回 `read_only` 并不写项目聚合；全局辅助记录（日志/通知/限流计数）仍可写，不改写项目聚合、事件序列或 `dataVersion`。
- `/core/diagnostics.metrics` 新增 `persistence.project`（`restored`、`loadedAt`、`lastSavedAt`、`lastError`）与 `persistence.global`（同结构，Hub 合并）以及持久化后的 Actor/日志/通知/限流累计值；`CoreService` 独立使用时 `persistence.global` 为 `null`。

### Host 级全局限流

- 新增 `host/application/global-rate-limit.js`（`GlobalRateLimiter`）：滑动窗口默认 **1200 次 / 60 秒**，由 `SMN_GLOBAL_RATE_MAX`（`0` 关闭）与 `SMN_GLOBAL_RATE_WINDOW_MS` 配置；`index.js` 创建一个实例经 `ProjectHub` 传给所有项目 `CoreService`/`ProjectActor` 共享。
- 在 Actor 准入阶段，owner/agent 命令与 owner 维护命令额外消耗全局限流窗口；`system`/`timer`/`budget` 内部命令（Outbox、定时器、预算采样、启动对账、项目 bootstrap）绕过全局窗口，仍受项目队列上限与项目级命令限流约束。
- 超限返回 `CommandError('rate_limited')`，`details` 含 `reason: 'global_rate'`、`scope: 'global'`、`kind`、`windowMs`、`max`、`retryAfterMs`；HTTP 映射为 429 + `Retry-After`，不写事件、不占 `operationId`、不推进 revision，读取接口继续可用。
- 诊断指标新增 `globalRateLimit: { enabled, windowMs, max, used, remaining, resetAt, allowed, rejected, lastRejectedAt, lastRejectedReason }`；累计放行/拒绝计数进入全局持久化记录，窗口时间戳仅驻留进程内存（重启后窗口清空，累计计数保留）。

### 日志轮转

- `createFileLogSink(file, options)` 增加按大小轮转：`maxBytes` 默认 `5 * 1024 * 1024`（`SMN_LOG_MAX_BYTES`，`0` 关闭轮转），`maxFiles` 为包含当前文件在内的总文件数，默认 `5`（`SMN_LOG_MAX_FILES`，最小 1）。写入前若 `当前大小 > 0` 且追加本行将超过 `maxBytes`，先滚动归档：删除最旧 `.maxFiles-1`，依次改名 `.n → .n+1`，当前文件 → `.1`；`maxFiles=1` 时删除当前文件后重建。单行大于上限时仍完整写入，下一次写入再轮转。
- 文件写入仍为同步追加且异常静默（日志不阻断流程）；`createFileLogSink` 暴露 `stats() { file, maxBytes, maxFiles, bytes, rotations, lastRotatedAt }`，经 `index.js` 的 sink `stats` 进入 `createStructuredLogger().stats().sink` 与诊断 `metrics.logs.sink`。不压缩归档文件、不按日期轮转。

### Webhook 重试

- `host/application/notifications.js` 重构出共享重试队列：`NotificationDispatcher`（webhook）与 `ImNotificationDispatcher`（DSH IM）共用有界队列、按通道顺序投递、指数退避（`retryBaseMs * 2^(attempt-1)`，上限 `retryMaxMs`）与重试上限。
- 配置：`SMN_NOTIFY_MAX_ATTEMPTS`（默认 3，含首次尝试）、`SMN_NOTIFY_RETRY_BASE_MS`（默认 1000）、`SMN_NOTIFY_RETRY_MAX_MS`（默认 30000）；原有 `SMN_NOTIFY_WEBHOOK_URL`、`SMN_NOTIFY_TIMEOUT_MS`、`SMN_NOTIFY_MAX_QUEUE` 保持。网络错误/超时与 HTTP 408/429/5xx 可重试；其他 4xx 立即耗尽。
- 统计新增 `retried`、`exhausted`、`lastSuccessAt`、`lastRetryAt` 及各通道 `pending`/`maxAttempts`/`retryBaseMs`/`retryMaxMs`；`queued` 按通知条数计，`failed` 按失败尝试次数计，`exhausted` 按用尽重试的通知条数计；`queue` 上限包含等待重试的任务。日志新增/扩展 `notification.retry_scheduled`、`notification.exhausted`，`notification.failed` 带 `attempt`/`maxAttempts`/`willRetry`/`status`。
- 队列满仍丢弃并记 `notification.dropped`；关闭时清空待发与定时器。

### IM 与桌面通知

- **DSH IM 通道**：新增 `ImNotificationDispatcher`，`SMN_NOTIFY_IM_CHAT` 配置已加入的 DSH IM 聊天键；通过 `index.js` 惰性获取 `ctx.get('im')`，调用 `sendMarkdown(chat, summary, { operationId: 'smn-notify:<exceptionId>' })` 发送最小摘要（不含说明/验收/报告/会话正文），稳定 `operationId` 用于重试去重；结果仅 `status === 'confirmed'` 视为成功，其余走同一重试队列。DSH IM 服务或聊天未配置时通道禁用；服务缺失时发送失败并按重试处理（最多 `maxAttempts` 后耗尽）。
- **浏览器桌面通知**：在既有“设置 → 诊断”页“运行指标”卡片底部新增桌面通知开关（不新增页面/页签/路由/动效）。启用时读取/请求浏览器 `Notification` 权限，权限允许后在 `localStorage.smn-next-desktop-notify = '1'` 记住；面板打开期间每 **10 秒**调用 `/core/workbench-all?inboxLimit=20`，首次轮询只建立已有开放异常基线；之后出现新的开放异常时调用 `new Notification('会话矩阵 · <异常类型>', { body: '<项目名> · <工作项标题>', tag: 'smn-exception-<异常ID>' })`，不包含原因/说明/验收标准/报告正文，点击调用 `window.focus()` 并关闭通知。关闭开关停止轮询并写入 `'0'`；不支持或权限被拒时按钮保持“启用桌面通知”并显示原因。离开面板/卸载时清理定时器与取消标记。
- **通知路由**：`NotificationRouter` 同时扇出到 webhook 与 IM 通道，每通道独立队列、重试与丢弃，互不阻塞；`stats()` 给出 `enabled/configured/channel`（如 `webhook+im`）、聚合计数与 `channels[]`；`restoreStats` 按通道恢复累计计数。诊断页“通知”指标显示各通道启用/未连接/发送/失败/重试计数；新增“全局限流”“日志与持久化”两项只读指标（共 10 项）。

## 测试

- `pnpm test`：**246 项通过**，0 失败（原 238 项 + 新增 `tests/observability-operations.test.mjs` 8 项；`tests/observability.test.mjs` 更新通知配置与日志统计断言）。
- `pnpm run check`：通过。
- 新增 `tests/observability-operations.test.mjs` 8 项：
  1. 日志按大小与文件数轮转、归档数上限、归档行完整保留、`maxBytes=0` 关闭轮转、`readLogRotationConfig` 默认/环境覆盖/非法回退；
  2. 结构化日志 `stats().sink` 暴露轮转信息，`restoreStats` 跨实例累计 `total`/`byLevel` 且当前缓冲独立；
  3. webhook 可重试失败（503→503→204）按指数退避重试至成功，`retried`/`exhausted` 正确，日志含 `notification.failed`/`retry_scheduled`/`sent`；持续 503 达到 `maxAttempts` 后耗尽；400 不重试立即耗尽；通知配置默认值与环境覆盖；
  4. DSH IM 通道发送最小摘要与稳定 `operationId`，服务缺失时禁用，惰性解析 resolver 可用后成功；`NotificationRouter` 向 webhook + IM 扇出、聚合/通道统计、恢复统计且不含 webhook URL；
  5. `GlobalRateLimiter` 窗口、`max: 0` 关闭、累计统计与恢复；Actor 级 owner 命令被 `global_rate` 拒绝、`system` actor 绕过；两个 `CoreService` 共享限流器跨项目合计达到上限后第 3 个命令返回 `global_rate`、revision 不变、诊断指标显示放行 2 / 拒绝 1；
  6. 单项目 `persistMetrics` 写 `observability/project/<id>` 并在重开 `CoreService` 后恢复 Actor 累计计数与耗时分布；只读时返回 `read_only` 不写；
  7. `ProjectHub` 持久化/恢复全局日志、通知（webhook+IM）与全局限流累计计数，项目 Actor 计数跨 Hub 重启保持；
  8. `MetricsWorker` 周期 tick、停止后不再 tick、失败记录错误日志、写失败返回告警且不抛出。
- 回归：
  - **真实 DSH 原型对齐**：**74/74**，0 pageerror、0 console error；新增 3 项检查：诊断页显示“全局限流/日志与持久化”指标与桌面通知开关、桌面通知为新开放异常显示最小摘要（标题/项目/工作项标题，不含说明/验收）、关闭后偏好写入本地。证据生成于 `2027-01-02T04:13:57Z`–`2027-01-02T04:15:22Z`。
  - **M1-8**：10 个场景、**180 项通过**；证据生成于 `2027-01-02T04:16:50Z`。
  - **M3-4**：**29/29**；无 pageerror、无 console error；证据生成于 `2027-01-02T04:19:10Z`–`2027-01-02T04:20:16Z`。
  - **M3-2**：**27/27**；证据生成于 `2027-01-02T04:17:21Z`–`2027-01-02T04:17:48Z`。

## 证据与文件

- [host/application/metrics-persistence.js](../host/application/metrics-persistence.js)（辅助存储格式与校验）
- [host/application/metrics-worker.js](../host/application/metrics-worker.js)（周期持久化 worker）
- [host/application/global-rate-limit.js](../host/application/global-rate-limit.js)（Host 级滑动窗口）
- [host/application/notifications.js](../host/application/notifications.js)（webhook/IM 重试队列与通知路由）
- [host/infra/structured-log.js](../host/infra/structured-log.js)（日志轮转与累计统计恢复）
- [host/application/actor.js](../host/application/actor.js)（全局限流准入、Actor 指标导出/恢复）
- [host/core-service.js](../host/core-service.js)（单项目指标读写、诊断透传）
- [host/application/project-hub.js](../host/application/project-hub.js)（全局指标恢复/刷盘、诊断合并）
- [host/application/metrics.js](../host/application/metrics.js)（新指标字段）
- [index.js](../index.js)（环境变量、全局限流器、通知路由、日志轮转、MetricsWorker 生命周期）
- [client.js](../client.js)（诊断指标项、桌面通知开关与轮询）
- [tests/observability-operations.test.mjs](../tests/observability-operations.test.mjs)、[tests/observability.test.mjs](../tests/observability.test.mjs)
- [proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)、[m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)、[m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)、[m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)
- [VERIFICATION-M3-3.md](VERIFICATION-M3-3.md)、[VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)、[VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)、[VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)、[VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)

## 限制

- 指标持久化不写入项目聚合，而是辅助键；没有事件/审计记录。周期写入默认 15 秒，进程崩溃最多丢失一个周期的累计计数；正常关闭会补齐。最近日志缓冲、当前 Actor 队列深度、通知待发队列与全局限流窗口时间戳不持久化；恢复后队列深度/窗口从零开始，累计计数跨重启累加。
- 只读/回滚模式跳过单项目指标写入，但 Hub 仍写全局辅助键（日志/通知/限流累计），不修改更高版本项目聚合。
- 全局限流仅在单 Host 进程内共享；不跨多进程/多 Host 持久化窗口；覆盖 owner/agent 命令与维护命令，不覆盖只读查询、旧版 `/goals`/`/tasks` 状态写入、预算/定时器/Outbox 内部命令及项目 bootstrap。`SMN_COMMAND_*` 项目级限流与 `SMN_COMMAND_QUEUE_LIMIT` 仍生效；全局拒绝时使用的 token 已在项目检查前消耗（极端情况下项目级拒绝也消耗全局容量）。
- 日志轮转为同步重命名/删除，不做 gzip 压缩、按日期轮转或跨进程锁；`maxFiles` 为含当前文件在内的总数；并发写同一文件不保证顺序。
- webhook 重试只在进程内存中排队；进程退出会丢弃待重试通知，重启不重放历史失败通知。`failed` 统计为失败尝试次数而非最终失败通知数；无死信持久化。非重试 4xx 立即耗尽；IM 通道依赖 DSH IM 服务与已加入聊天配置，本轮真实验证未配置真实 IM bot/聊天，IM 发送与重试由单测假服务覆盖。
- 桌面通知依赖浏览器 `Notification` API 与用户授权（需安全上下文/兼容浏览器），只在插件面板打开且启用开关时每 10 秒轮询全部项目聚合收件箱（最多 20 条开放异常）；不是服务端推送，首次轮询只建立基线、不补发历史异常；不显示原因/说明/验收/报告正文，也不修改异常状态。面板卸载/关闭后不再轮询；浏览器后台定时器节流可能延迟通知；本轮原型验证用 `window.Notification` 替身验证调用参数，不依赖操作系统实际弹窗。
- 未创建新 Release，未改动生产 profile；公开 Release 仍为 v0.1.0/v0.1.1。
