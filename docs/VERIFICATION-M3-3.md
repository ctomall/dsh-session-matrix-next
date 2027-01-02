# M3-3 指标、日志、限流降级与可选通知验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2027-01-01T06:11:03Z`，完成于 `2027-01-01T06:11:13Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless。<br>
范围：只读诊断指标、结构化 JSON 日志、命令限流与队列背压降级、默认关闭的可选 webhook 通知；界面只在既有设置-诊断页面内增加只读指标区，不新增页面、页签或导航。

## 实现范围

### 诊断指标

- 新增 `host/application/metrics.js` 的 `buildMetrics()`，从权威投影与有界运行时计数派生指标：工作项状态计数、就绪未分派数量与年龄（平均/P95/最大）、运行按状态计数、运行时长、回执阶段（已带回执/未带）、重试次数与重试工作项数、评审轮次、通过/驳回评审数、异常总数/未处理数/按类型、Outbox 状态与最老待处理年龄、定时器活动/过期/最大过期/最近到期、预算用量与限额、事件压缩计数、Actor 队列深度/峰值/处理数/失败数/最近耗时、结构化日志缓冲统计与通知统计。
- `/core/diagnostics` 新增 `metrics` 字段；只返回计数、时长、ID 和短文本，不返回报告正文、工作项说明/验收标准、原始 payload 或会话内容。
- 在既有“设置 → 诊断”页面内增加“运行指标”只读卡片（8 个指标项：工作项、运行与回执、重试与异常、Outbox、定时器、Actor 队列、预算、通知），复用现有诊断卡片样式、12px 字号与 DSH token；没有新增页面/页签/导航或设置分类。

### 结构化日志

- 新增 `host/infra/structured-log.js`：`createStructuredLogger()` 输出单行 JSON，固定 `ts/level/component/event`，并支持 `projectId`、`workItemId`、`runId`、`attempt`、`effectId`、`eventId`、`actor`、`reason`、`correlationId` 等字段；字符串截断 240 字符，嵌套对象只保留一层，敏感键（`payload`、`report`、`summary`、`brief`、`text`、`messages`、`message`、`content`、`prompt`、`secret`、`token`、`authorization`、`credentials`、`body` 等）直接丢弃；保留最近 200 条环形缓冲并统计级别。
- 新增 `createFileLogSink()` 追加写入 JSON 行；默认路径 `<dshHome>/logs/session-matrix-next.log`，可用 `SMN_LOG_FILE` 覆盖；写入失败不会影响命令或投递。
- Actor 在每次成功命令后记录 `command.committed`，并为每个已提交事件记录 `event.committed`（字段含事件 ID、序号、类型、工作项/运行/异常/定时器 ID、actor、reason、operationId 关联）；失败记录 `command.failed`；限流/队列拒绝记录 `command.rejected`；维护命令记录 `maintenance.completed`；通知进入 `notifications` 组件；HTTP 错误记录 `api.error`。
- `OutboxWorker` 记录 `delivery.sent` / `delivery.failed` / `effect.failed`（effectId、runId、workItemId、attempt/effectAttempts、code、reason）；`TimerManager` 记录 `timer.fired` / `timer.nudged`（timerId、kind、runId、overdueMs）；`BudgetManager` 记录 `budget.sampled`（sampleCount、seatIds）。这些组件原有的 logger 警告/错误在未注入结构化 logger 时保持原行为。

### 限流、队列背压与降级

- `ProjectActor` 支持 `commandRateLimit: { windowMs, max }` 与 `maxPendingCommands`：默认由 `CoreService` 传 600 次 / 60 秒和 64 个待处理写入，可用构造参数或环境变量覆盖（`SMN_COMMAND_RATE_MAX`、`SMN_COMMAND_RATE_WINDOW_MS`、`SMN_COMMAND_QUEUE_LIMIT`；`0` 关闭对应限制）。
- 队列已满拒绝（`details.reason = queue_full`）或速率窗口超出（`command_rate`）时返回 `rate_limited` 错误并带 `retryAfterMs`；不写事件、不占 `operationId` 幂等记录、不推进 revision。HTTP 将该错误映射为 **429** 并返回 `Retry-After` 秒数；读接口（bootstrap/diagnostics/session-work）仍可用，形成“写入限流、读取可用”的降级。
- Actor 运行时记录当前队列深度、峰值、已处理/失败命令数和最近 200 次耗时（平均/P95/最大），进入诊断指标。

### 可选通知（webhook）

- 新增 `host/application/notifications.js`：`NotificationDispatcher` 默认关闭；仅在配置 `SMN_NOTIFY_WEBHOOK_URL` 时启用，异步有界队列（默认 50，满则丢弃并计数）、请求超时（默认 2s）、失败不影响流程；`stats()` 返回 enabled/configured/channel/queued/delivered/failed/dropped/pending/lastError，不暴露 URL。
- Actor 在提交包含 `exception.opened` 事件的命令后，仅对每个新异常调用 best-effort 通知；`buildExceptionNotification()` 生成最小摘要：来源、类型、项目/工作项/运行/异常 ID、工作项标题（截断）、kind、reason（截断）、revision、`summary`/`text`（如“`[会话矩阵] 人工门禁：门禁工作项 · execution`”），不含说明、验收标准、报告正文、凭据或原始 payload；收件箱仍是唯一事实入口。
- 通知统计（已发送/失败/丢弃/未启用）进入诊断指标与“运行指标”卡片的“通知”项。

## 测试与检查

- `pnpm run check` 通过（包含新增文件与现有 e2e 脚本语法检查）。
- `pnpm test` 共 **157 项通过**：新增 `tests/observability.test.mjs` 7 项（指标派生；结构化日志 JSON/截断/脱敏/环形缓冲；文件日志写入；通知默认关闭/最小摘要/成功/失败/超时/队列丢弃；Actor 结构化日志、异常通知与失败日志；Actor 队列/速率限流与读取可用；CoreService 诊断指标、日志/通知统计与限流后读取）；`tests/http.test.mjs` 新增 429 + `Retry-After` 映射测试。

## 真实 DSH 验证（13/13 项通过）

隔离 profile `next-m33`、DSH `127.0.0.1:45619`；未调用模型或外部网络。启动时设置 `SMN_NOTIFY_WEBHOOK_URL=http://127.0.0.1:45620/hook`、`SMN_COMMAND_RATE_MAX=10`、`SMN_COMMAND_RATE_WINDOW_MS=3000`、`SMN_COMMAND_QUEUE_LIMIT=8`；本机 45620 启动临时 webhook 接收器。

- 准备：通过 Owner API 创建 1 个目标、1 个低风险工作项与 1 个高风险需审批工作项（示例标题“门禁工作项”，说明/验收标准含 `M33_SECRET_BRIEF` / `M33_SECRET_ACCEPTANCE` 标记）；revision 从 2 到 5。
- 诊断接口 `metrics`：工作项总数 2（ready 1、waiting_human 1）、就绪未分派 1（最久 5.2s 左右）、异常 1（gate）、Actor 已处理 5、日志缓冲 13 条（info 12 / warn 1）、通知 configured=true/enabled=true、queued=1/delivered=1/failed=0/dropped=0。
- Webhook 收到 1 条 POST `/hook`：`kind=gate`、`workItemId` 与工作项一致、`exceptionId` 与自动建立异常一致、`summary/text` 为“`[会话矩阵] 人工门禁：门禁工作项 · execution`”；载荷不含工作项说明/验收标记，也不含 `payload`/`report` 字段；请求体字段包含 source/type/event/projectId/workItemId/runId/exceptionId/kind/reason/revision/summary/text。
- 结构化日志文件 `/tmp/smn-m33-home/logs/session-matrix-next.log`：每行均为合法 JSON，含 `ts/level/component/event`；找到 `command.committed`（`m33-objective` 等）与 `event.committed`（`eventType=exception.opened`、`workItemId`、`exceptionId`、`kind=gate`、`actor={kind:'owner',id:'owner'}`、`eventId`、`seq`、`correlationId=m33-item-gate`、`level=warn`）；全文不含 `M33_SECRET_BRIEF` / `M33_SECRET_ACCEPTANCE`。
- 真实界面（1440 与 390）：设置页仍为 3 个分类（策略与自动化 / 项目规约 / 诊断），诊断页仍为 5 张摘要卡；“运行指标”卡片渲染 8 项，显示“工作项 2 项”“异常 1 待处理”“通知 已启用 / webhook · 已发送 1 · 失败 0 · 丢弃 0”等；1440/390 均无横向溢出，390 三个分段高度 44px；未新增页签或页面；页面无 pageerror/console error。
- 限流：快速连续提交 `policy.update` 10 次成功（76ms），第 11 次返回 HTTP **429**、`rate_limited`、`details.reason=command_rate`、`Retry-After: 3`；被拒绝后 revision/lastSeq 未变化，工作台 bootstrap 与诊断读取仍返回 200。等待 3.3 秒窗口恢复后，用**同一被拒 operationId** 重试成功（revision 16、replayed=false）。
- 日志记录：`command.rejected`（operationId `m33-rate-10`、code `rate_limited`、reason `command_rate`、retryAfterMs）、`api.error`（status 429、code `rate_limited`、path `/core/commands`）以及窗口恢复后的 `command.committed`（operationId `m33-rate-10`、revision 16、eventTypes `["policy.updated"]`）；最终指标显示通知 delivered=1、logs.total=37、Actor queueDepth=0、processed=16、failed=0。
- 证据写入 [tests-e2e/m3-3/evidence/m3-3-ui-evidence.json](../tests-e2e/m3-3/evidence/m3-3-ui-evidence.json)。

## 截图

- [设置-诊断页运行指标区（1440）](settings-m3-3-metrics.png)
- [设置-诊断页运行指标区（390）](settings-m3-3-metrics-mobile.png)

## 边界

- 指标按请求从快照与运行时计数派生，不持久化；Actor 队列/耗时、日志缓冲与通知统计在插件重启后归零；工作项年龄以 `updatedAt` 计算。（任务 13 已补齐：项目 Actor 计数与全局日志/通知/全局限流累计计数写入 `observability/*` 辅助键并在重启时恢复；最近日志缓冲、当前队列深度与限流窗口仍不持久化。）
- 限流按单个项目 Actor 实例的实时窗口计数（包含内部 timer/outbox/budget 命令），不跨重启持久化，不是多进程/多 Host 全局限流；“降级”指过载时拒绝写入（429）而保留读取，未实现存储故障熔断或只读副本。（任务 13 已新增 Host 内跨项目共享的全局限流窗口与 1200/60 秒默认值；窗口仍不持久化、不跨多 Host，内部 timer/outbox/budget 命令与旧版状态写入不在全局额度内。）
- 队列上限/速率默认值 64/600 每 60 秒适用于单用户正常操作；脚本或高温窗口可通过环境变量调高或将其设为 0 关闭。
- 结构化日志文件为 append-only JSON 行，**M3-3 未实现自动轮转/压缩**；运维需按磁盘策略轮转。写入为同步追加，日志量很大时会占用事件循环；敏感键过滤是字段名黑名单，调用方仍不得传入新的敏感字段名。（任务 13 已实现按大小轮转，默认单文件 5 MiB、共 5 个文件，仍不压缩。2027-01-02 注：M3-3 当时的历史 e2e 脚本未随仓库保留，当前仅有本记录与截图；任务 13 的新增验证见 VERIFICATION-OBSERVABILITY.md。）
- 通知仅实现通用 webhook（可用于 IM 机器人/桌面通知网关），未直接对接具体 IM 平台签名格式或 DSH 桌面通知 API；仅 `exception.opened` 触发，失败不重试、队列满即丢弃，收件箱仍是事实入口。（任务 13 已加入 webhook 指数退避重试、可选 DSH IM 通道（`SMN_NOTIFY_IM_CHAT`）与浏览器桌面通知开关；仍只在 `exception.opened` 触发，收件箱仍是事实入口。）
- 运行指标卡片是在既有设置-诊断页面内追加的只读区块，不是新页面/新导航；原型图-v6 诊断原型未包含该卡片，其余结构（3 个设置分类、5 张摘要卡、最近错误/维护操作、时间线）保持不变。
- 未创建新 Release；最新公开 Release 仍为 v0.1.1。

## 文件

- [host/application/metrics.js](../host/application/metrics.js)
- [host/infra/structured-log.js](../host/infra/structured-log.js)
- [host/application/notifications.js](../host/application/notifications.js)
- [host/application/actor.js](../host/application/actor.js)
- [host/application/outbox-worker.js](../host/application/outbox-worker.js)
- [host/application/timer-manager.js](../host/application/timer-manager.js)
- [host/application/budget-manager.js](../host/application/budget-manager.js)
- [host/core-service.js](../host/core-service.js)
- [host/http.js](../host/http.js)
- [index.js](../index.js)
- [client.js](../client.js)
- [tests/observability.test.mjs](../tests/observability.test.mjs)
- [tests/http.test.mjs](../tests/http.test.mjs)
- [tests-e2e/m3-3/README.md](../tests-e2e/m3-3/README.md)
- [docs/UI-MOTION.md](UI-MOTION.md)


## 后续变更（任务 13）

任务 13（2027-01-02）补齐了本记录中的可观测性/通知限制：指标累计计数通过 `observability/global` 与 `observability/project/<projectId>` 辅助键持久化并在重启时恢复（每 15 秒及关闭时刷盘）；新增 Host 内跨项目共享的 `GlobalRateLimiter`（默认 1200/60 秒，超限 429 `global_rate`）；结构化日志按大小轮转（默认 5 MiB × 5 文件）；webhook 失败按指数退避重试并统计 `retried`/`exhausted`；新增可选 DSH IM 通道（惰性解析 `ctx.get('im')` + `SMN_NOTIFY_IM_CHAT`）与诊断页浏览器桌面通知开关（10 秒轮询全部项目聚合收件箱，最小摘要）。实现、测试与限制见 [VERIFICATION-OBSERVABILITY.md](VERIFICATION-OBSERVABILITY.md)。
