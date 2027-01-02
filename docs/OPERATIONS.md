# 长期运行与多项目运维手册（M3-5）

本手册面向在单个 DSH Host、单个 owner 下长期运行 `dsh-session-matrix-next` 的部署。v1 不包含多 Host 高可用、多租户、跨项目共享任务或跨项目统一并发调度；这些能力的边界见文末。发布、升级、回滚与不创建 Release 的演练步骤见 [RELEASE.md](RELEASE.md)；当前最新公开 Release 为 **v0.2.6**，生产 profile 已通过真实 OTA 更新到发布 commit `36421a7…`（v0.2.6 发布与生产 OTA 见 [VERIFICATION-RELEASE-V0.2.6.md](VERIFICATION-RELEASE-V0.2.6.md)，历史版本见 [RELEASE.md](RELEASE.md)）。

## 1. 运行前提与拓扑

- 单个 DSH 进程加载插件；`DSH_HOME` 下的 `sessions/` 与会话相关，插件数据在 `storages/dsh_session_matrix_next_core.json`（新版本）和 `storages/dsh_session_matrix_next.json`（旧目标/任务）中。备份与回滚以 `DSH_HOME` 为单位。
- 同一 Host 内可有多个项目。每个项目拥有独立聚合、独立单写者 Actor 和独立 `OutboxWorker` / `TimerManager` / `BudgetManager`；项目之间不共享工作项、目标、异常或预算计数。
- 项目注册表、跨项目会话绑定目录和每个项目聚合共用核心存储域；它们在运维上是一个整体。
- 插件只在 DSH 进程存活时推进定时器、Outbox 与预算采样。DSH 停止后不会后台推进；重启后由持久聚合、Timer 与启动对账恢复。
- 默认最多 20 个项目（`SMN_MAX_PROJECTS` 可调）。每个项目启动时都会加载其聚合并启动四组后台 worker（Outbox、Timer、预算、保留），另有 Hub 级指标持久化 worker（默认每 15 秒，`SMN_METRICS_INTERVAL_MS`），内存与定时器数量随已注册项目数增长；建议按项目数和单项目规模规划 `DSH_HOME` 资源。保留 worker 默认每 60 秒评估一次（`SMN_RETENTION_INTERVAL_MS`，正整数毫秒），只在年龄/数量压缩或操作回执裁剪确实改变聚合时写盘；只读项目跳过。

## 2. 启停与健康检查

启动 DSH 并打开插件面板后，或通过 owner API：

```sh
# 项目列表与每项目摘要（revision、lastSeq、schedule、workItemCount）
GET /session-matrix-next/api/projects

# 单项目健康摘要；?projectId=<id> 选择项目，省略时使用默认项目
GET /session-matrix-next/api/core/diagnostics?projectId=<id>&limit=100

# 全部项目只读聚合（工作台默认视图）；可选 itemLimit / itemScope / itemCursor
GET /session-matrix-next/api/core/workbench-all?inboxLimit=20&itemLimit=50&itemScope=active
```

`/core/diagnostics` 中重点关注：

- `revision` / `lastSeq` 是否在推进；
- `schedule.state` 是否为预期值（暂停是持久状态，重启后保持）；
- `exceptions.open`、`outbox.pending/failed/inflight`、`timers.active/overdue`；
- `dataVersion.mode` 应为 `read_write`；出现 `read_only` 时先按 [DATA-VERSIONING.md](DATA-VERSIONING.md) 处理；
- `hub.projectCount`、`hub.sessionDirectory.bound/conflicts`；`conflicts` 应为 0；
- 运行指标 `metrics` 中的 Actor 队列/失败、重试、异常、就绪未分派年龄、日志缓冲与通知统计；
- `operations.retained`/`operations.pruned`/`operations.lastPrunedAt`、`retention.prunedOperations`/`lastPrunedAt` 与 `readModel.updatedAt`；`readModel.updatedAt` 在每次压缩或回执裁剪刷新基线元数据时更新，`lastRebuiltAt` 只代表最近一次显式 `diagnostics.rebuild`。
- `metrics.persistence.project/global`（是否为重启恢复、最近保存时间与错误）、`metrics.logs.sink`（日志轮转次数/当前字节数）、`metrics.notifications.channels[]`（webhook/IM 各通道启用、失败、重试、耗尽）与 `metrics.globalRateLimit`（全局限流已用/放行/拒绝）；用于核对重启后的累计计数是否延续。

结构化运行日志默认在 `<DSH_HOME>/logs/session-matrix-next.log`（`SMN_LOG_FILE` 可覆盖），按 JSON 行记录 `command.committed`、`command.failed`、`command.rejected`、`event.committed`、`api.error`、`delivery.*`、`timer.*`、`budget.sampled`、`retention.applied`、`reconcile.receipts`、`notification.*`、`hub.project.*`。日志文件按大小自动轮转：默认单文件 5 MiB、共保留 5 个文件（当前 + `.1`…`.4`），可用 `SMN_LOG_MAX_BYTES`（`0` 关闭）与 `SMN_LOG_MAX_FILES` 调整；轮转是同步改名/删除且不压缩，部署方仍应监控磁盘并在需要时外部归档；`metrics.logs.sink` 提供当前字节数与累计轮转次数。

## 3. 多项目运维

### 3.1 创建、切换与项目边界

- 工作台首次进入默认选择“全部项目”（只读聚合）；目标/团队/设置页签只允许单个项目，切到这些页签会退出全部项目范围，切回工作台保留当前单项目，直到再次手动选择“全部项目”。在 Workbench/设置页头的项目选择器切换单项目；写入总是指向当前选择的具体项目（请求带 `projectId`），全部项目视图不写入任何项目。
- 全部项目聚合通过 `GET /core/workbench-all` 读取：收件箱最多 20 条，带项目标签与最近开放异常；工作项按 `itemScope`（`active`/`pending`/`done`）与 `itemCursor`（跨项目 `createdAt/id/projectId` 稳定游标）分页，`itemLimit` 默认 50、最大 200；席位明细最多 50 个、自动事件最多 100 条（每项目取最近 40 条安全诊断中的分派/汇报/评审动作），超出时返回 `seatsTruncated`/`autoEventsTruncated`；合计预算为各项目日预算与当日用量之和，不是统一账期重算；`totals.seats` 等项目计数仍为全量。工作项分页只有状态页签与“加载更多”，没有跨项目搜索、排序或项目筛选。`autoEngine` 合并各项目最近 48 个 UTC 小时的分派/汇报/评审完成计数，`autoEngineSource` 标记 `persisted`/`events`/`mixed`。
- 工作台自动引擎与“今日自动动作”由项目投影的 `autoEngine.hours` 持久化小时桶驱动（每个项目最多最近 48 个 UTC 小时）；单项目与全部项目接口分别返回 `autoEngine{retentionHours, source, hours[]}`，全部项目由 Hub 合并。旧聚合缺少该字段时，`source` 为 `events` 并从保留事件回退同一 48 小时窗口；未压缩的旧项目在启动重放事件时会补齐持久化桶。最近动作列表仍取有界诊断事件，不是小时桶明细。
- “新建项目”填写项目名称（必填，全局唯一，最长 120 字符）与项目目录（可选）。项目目录用于 `require` 约束的成果文件校验，也用于 `guideline` 文档引用（`docRef`）的存在性/目录逃逸与 SHA-256 校验；建议填写真实可访问路径，否则保存带 `docRef` 的 `guideline` 会返回 `constraint_doc_unverified`。创建项目时如填写了目录且目录不存在，Hub 会以 `mkdir recursive` 自动创建（返回值 `directoryCreated`/`rootPath`；创建失败返回 `project_directory_failed`/HTTP 400 且不登记项目）；已有目录保持不变，不自动切换 DSH 工作区。
- 单项目头部提供“管理项目”内联面板（全部项目视图不显示）：可重命名当前项目、删除当前项目。重命名提交 `project.update`（`project.updated` 事件带 `name`，同时保留已有角色目录），名称规则与创建一致（trim、折叠空白、1–120 字符、全局唯一），项目 ID 与目录不变；registry 先写新名称，运行命令失败会回滚 registry 并尽力写回，`project.update` 遇 `stale_revision` 用同一 `operationId` 自动重试；只读项目拒绝（`read_only`）。
- 删除项目为内联二次确认：先校验默认项目（`project_delete_forbidden`，`reason=default_project`）、只读（`read_only`）、活动 Run（`project_in_use`，`reason=active_runs`，带 `runIds`）与未完成的会话创建日志（`project_in_use`，`reason=session_creation_pending`）；通过后从 registry 移除、停止该项目后台 worker、关闭 runtime，并尽力删除 `project/<projectId>`、`data-migration/<projectId>`、`data-migration-backup/<projectId>`、`observability/project/<projectId>` 辅助键（返回 `cleanup.deletedKeys`/`failedKeys`），重建会话绑定目录并注销已删项目会话的矩阵工具。删除不归档/删除 DSH 会话、不删除项目目录、不恢复任何备份；删除操作没有撤销，删除前请按备份流程保留需留存的聚合与迁移证据。删除后选择器回退到默认项目（响应含 `defaultProjectId`）。
- “目标与任务”旧页签是 v0.1.x 的全局旧数据，不随项目选择器切换；多项目工作数据使用“工作台 / 设置”。
- 每个项目独立预算、并发、策略、暂停、异常、保留策略和事件日志；没有跨项目共享任务或统一并发上限。总并发资源上限是各项目并发上限之和，需按 Host 资源规划。辅助可观测性记录与全局限流由 Hub 共享：`observability/global` 保存日志/通知/限流累计计数，`observability/project/<projectId>` 保存各项目 Actor 累计计数；它们不属于项目聚合，也不参与事件重放与不变量校验。

### 3.2 会话唯一绑定

- 一个 DSH 会话同一时刻最多绑定一个项目的席位。`seat.bind` 经 `ProjectHub` 的全局绑定队列检查会话目录；若会话已属于其他项目，返回 `session_bound_elsewhere`（HTTP 409，带所属 `projectId` 与 `seatId`）。
- 启动时从各项目已绑定席位重建 `registry/session-bindings` 目录；目录缺失或损坏不会丢席位数据。若发现同一会话出现在多个项目，目录条目标记为 `conflict`，相关会话的 `session-work` 返回 `session_conflict`，同一会话的新绑定也被拒绝；需要人工从备份/项目快照修复冲突。
- Agent 工具（`matrix_work` / `matrix_review` / 工具守卫）按调用会话的目录归属路由到对应项目，不信任模型传入的项目或席位参数。
- 团队页可“新建会话”：`seat.create` 优先在项目对应的 DSH 工作区创建普通 DSH 会话并绑定为席位（工作区自动按项目目录解析/创建；解析失败时回退项目工作目录并记录警告），可选会话标题与 DSH 预设（留空时标题取席位名称；预设按显式选择、角色同名可用预设、项目策略 `sessions.agentPreset`、DSH 默认的优先级解析）；创建后通过 DSH `sessionController.rename` 写入标题。创建前写入 `registry/session-creations`；标题失败、绑定失败或启动对账发现未提交操作时归档新会话。空闲席位可“解绑席位”：`seat.unbind` 保留 `state=removed` 记录与会话历史、递增 `bindingEpoch`、移除目录绑定并注销矩阵工具；有活动 Run 或未完成工作项引用时拒绝（`active_run_exists` / `seat_in_use`）。解绑不归档旧会话，会话选择器会标出已绑定到其他项目/冲突的会话并禁用选择。
- 当前版本不提供直接跨项目改绑；如需更换项目，先解绑再在目标项目绑定该会话（或新建会话）。解绑后的 `seatId` 不复用，但同一个 DSH 会话可重新绑定到新席位。项目删除由 3.1 的“管理项目”入口执行，会移除该项目的会话绑定目录条目，但不会归档/删除 DSH 会话。

### 3.3 启动对账与 revision

每个项目每次 DSH 启动时，`TimerManager` 会追加一条 `timer.reconciled` 审计事件（因此 `revision`/`lastSeq` 可能各 +1）。这不是数据变更错误；分析增长时应区分业务事件与该审计事件。

- **成员会话工作区迁移**：项目运行时启动时（含 DSH 启动与通过面板切换项目），Hub 会在项目 worker 启动前把该项目所有席位（含轮换历史与 `state=removed`）中尚未归属任何 DSH 工作区的会话挂到项目工作区；已属于其他工作区的不动。没有对应工作区时按项目目录创建（标题为项目名）；失败只记录警告，不阻止项目打开。新绑定、新建、自动新增与轮换中的未归属成员会话也会即时归入；已有会话的预设不会回改。角色同名预设匹配按 `preset.id === role.id` 精确判断，按席位 `roles` 顺序取第一个可用匹配；没有同名预设时用项目策略兜底，仍为空时用 DSH 默认。

### 3.4 深链、详情决策与目标流程交互

- **面板深链**：当前面板状态写入 URL 哈希 `#smn-matrix?tab=…&project=…&objective=…&view=…&selected=…&item=…&zoom=…&x=…&y=…`，使用 `history.replaceState` 更新而不新增历史记录，并监听 `hashchange` 应用手工修改或粘贴的链接。打开链接后如 DSH 未自动选中插件面板，需要先点“会话矩阵 Next”；插件挂载后会按哈希恢复项目、页签、目标、流程/任务树、选中项、详情或缩放平移。哈希只是面板内状态，不是服务端路由；不打开插件面板不会执行恢复。
- **详情决策**：工作项详情页在存在该工作项的开放异常时显示“待你决定”卡片，按钮与收件箱一致（批准/拒绝/重试/重新评审/解除阻塞/强制继续/取消工作项/知道了/继续等待）；拒绝与取消工作项需二次确认，提交后保持详情页并刷新核心快照、详情与时间线。预算告警没有工作项，仍在工作台收件箱处理。异常决议的审计 `reason` 仍沿用“工作台收件箱处理”，不区分入口。
- **目标流程交互**：流程按依赖拓扑自动分层，连线来自真实 `dependencies`（无依赖项连根目标）；缩放范围 0.6–1.6 倍，支持“− / + / 重置”，拖动画布空白处平移（范围 ±1600），状态保存在当前面板与 URL。节点悬停、键盘聚焦、选中或从详情返回时，高亮该节点及其上游依赖闭包，其余节点/连线淡化；只高亮上游，不表示下游影响范围。移动端（≤760px）维持纵向静态列表，不提供缩放/平移手势。
- **任务树**：标题可点击进入工作项详情；从详情返回保留之前选择的流程/任务树视图、目标、选中项与流程缩放平移。切换目标或项目会重置选中项与画布变换；流程视图选择在面板会话内保留。


## 4. 日常维护建议

以下节奏是运维建议，不是插件强制定时任务：

- **每班次/每日**：检查各项目 `schedule`、异常收件箱、`outbox.failed`、`timers.overdue`、`dataVersion.mode`；查看 `hub.sessionDirectory.conflicts`；确认 DSH 进程存活。
- **每周**：检查日志轮转是否正常（默认自动按 5 MiB/5 文件轮转，仍建议外部监控/归档）；检查保留策略是否仍符合事件量；后台保留 worker 会按策略和回执窗口自动压缩/裁剪，需要立即执行或怀疑空闲项目未及时压缩时再运行 `retention.refresh`；出现投递中 Run 长时间未结算时运行 `diagnostics.reconcile`（同时核对 DSH 会话回执）；对 `DSH_HOME/sessions` 与 `storages` 做完整备份。
- **变更前/升级前**：暂停相关项目或确认在途运行可控；按 [DATA-VERSIONING.md](DATA-VERSIONING.md) 备份并记录 revision/lastSeq、策略与暂停状态；按 [RELEASE.md](RELEASE.md) 的发布/回滚流程执行。
- **角色目录与依赖变更**：角色目录在设置-策略页维护；被活动席位、约束或未完成工作项直接引用的角色不能移除，需先处理引用。工作项依赖只能在尚未开始执行（无 Run）的工作项上编辑；保存会重新计算就绪/门禁状态，若返回 `409 dependency_cycle`，按提示移除环中的一条依赖后重试。修改后可在工作项详情与诊断时间线查看“工作项依赖已更新”，并用 `workItem.dependencies` 的 owner 回执核对。
- **SLA 二次升级**：设置-策略页“催办后升级”配置首次催办后的二次检查延迟（默认 120 秒，1 秒–24 小时）。首次检查只在会话空闲且无汇报/结论时失败；运行中或等待审批时只催办一次。二次检查若会话已空闲则按超时失败，仍活动/等待审批则进入收件箱“SLA 升级”，由 owner 选择“继续等待”或“取消工作项”。继续等待后本次运行不再安排重复提醒；如需进一步处理，请在收件箱或工作项上进行明确操作并查看诊断时间线。
- **claim 分派模式**：设置-策略页“分派方式”可选择自动/手动/领取，并设置“领取超时”（默认 120 秒）。领取模式下就绪工作项不自动分派，绑定席位通过 `matrix_work action=list` 查看可领取项并 `action=claim` 领取；项目暂停、项目/席位容量已满、席位隔离、无执行角色/能力或需要换新时领取会被拒绝。未投递或已投递但会话空闲的未开始领取到期后释放回待安排；活动/等待审批会话不会被打断。claim 为拉取模式，当前不自动唤醒空闲席位；owner 仍可在工作台手动分派作为覆盖。
- **会话策略与显式阶段**：设置-策略页“会话与成员”可配置自动新增席位、轮换模式（手动/按工作项/按显式阶段）、上下文高水位、是否允许替代会话以及“新会话兜底预设”（角色无同名 DSH 预设时使用）。新会话预设实际优先级为：手动指定的显式预设 > 按角色同名可用预设 > 这里的兜底预设 > DSH 默认预设；团队“新建会话”抽屉的预设留空项为“自动：按角色同名预设”。工作项表单、计划项与 `matrix_work` 可携带可选 `phase`；按阶段轮换只在该工作项阶段与席位当前 `sessionPhase` 不同时换新，未填写阶段的旧工作项沿用运行边界。自动新增与自动轮换只在项目运行、非只读、预算未耗尽且无活动 Run 时进行；预算耗尽或只读时应先恢复项目/预算，不能期待自动新增或轮换。标题/预设创建失败会在同一次请求返回错误并归档未绑定会话；如创建日志仍有待清理项，查看诊断 `hub.sessionCreations` 并在归档可用后重试或重启。
- **全部项目巡检**：工作台默认进入全部项目；如看不到部分工作项/席位/自动事件，先确认状态页签（进行中/待安排/最近完成）、是否点击过“加载更多”，并检查响应中的 `itemPage.hasMore`、`seatsTruncated`、`autoEventsTruncated` 与各项目预算标记。自动引擎柱状与今日数量来自 `autoEngine.hours`（最多 48 个 UTC 小时桶，`source` 应为 `persisted`；旧压缩基线可能为 `events`），最近动作列表仍受每项目最近 40 条诊断与全局 100 条事件上限限制。需要写入或处理异常时进入对应项目；目标/团队/设置选择器没有“全部项目”是正常规则。若合计 Token 预算与单个项目不一致，先核对各项目日预算与当日用量，合计不做统一账期重算。
- **长期归档**：事件保留默认 30 天 / 20000 条；超限事件折叠为基线快照与摘要。操作回执默认保留 30 天或最多 2000 条（先超限者），`seat.create`/`seat.rotate` 回执始终保留以防旧 `operationId` 重放再次创建会话；回执窗口独立于事件保留策略。`diagnostics.reconcile` 先做本地终态/租约对账，再对至多 20 个处于 `dispatching` 的 Run 的 `run.deliver` 副作用查询 DSH 会话历史（每次查询 5 秒超时），找到消息回执后通过幂等 `run.delivered` 命令补记并结算副作用，不重新提示会话。运行指标和 Actor/日志缓冲是派生统计，重启归零，不作为审计账本；审计以事件与迁移记录为准。

## 5. 常见故障处理

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 成员会话仍在“未分组” | 该会话已属于其他 DSH 工作区；项目目录解析/工作区服务不可用；会话在迁移前刚由外部方式创建 | 先确认会话是否已在其他工作区（已属于其他工作区按设计不移动）；查看 Hub 日志中的 `seat.workspace_*` 警告；确认项目目录存在且 DSH Workspace 服务可用；在项目运行时重新打开/重启会重试迁移。新成员会话应由 `seat.create`/`seat.rotate` 或自动新增创建 |
| 请求返回 `project_not_found` (404) | 选择了不存在的项目/旧标签页缓存 | 刷新项目列表 `GET /projects` 并重新选择；不要手改项目注册表 |
| `409 session_bound_elsewhere` | 会话已绑定其他项目 | 在工作台确认项目与会话；不要重复绑定；先按既有席位流程处理原项目 |
| `409 project_name_conflict` / `400 project_limit` | 项目重名或达到项目上限 | 改名或调整 `SMN_MAX_PROJECTS`（需重启 DSH） |
| `409 schema_too_new` / `409 read_only` | 数据版本更高或迁移已回滚 | 按 [DATA-VERSIONING.md](DATA-VERSIONING.md) 使用匹配版本或恢复备份；不要删除迁移记录 |
| 启动失败、某项目数据损坏 | 聚合校验失败会阻止 Hub 启动（fail-fast） | 停止 DSH，保留现场并按备份恢复该项目的 `project/<id>` 聚合；不要删除其他项目数据 |
| Outbox 卡住/失败 | 投递效果 inflight 租约、DSH 拒绝、会话失联 | 诊断页看 `outbox.lastError`，执行“对账在途投递”；检查会话绑定与 DSH 会话状态；不要手工改事件 |
| 运行重试/超时/异常堆积 | 会话未汇报、门禁、预算、重试耗尽 | 在异常收件箱逐项处理；必要时 owner 重试/重新评审/暂停；查看 `policy.retry`/`sla` |
| 项目自动推进停止 | `schedule.state` 为 paused 或预算超限 | 在“策略与自动化”恢复；预算异常需调整预算或等待 UTC 日重置；确认没有未处理的门禁/异常 |
| 429 `rate_limited` | 单项目 Actor 命令速率窗口或待处理队列上限 | 按 `Retry-After` 重试同一 `operationId`；读取接口仍可用；调整 `SMN_COMMAND_RATE_*` / `SMN_COMMAND_QUEUE_LIMIT` 后重启 |
| 日志文件持续增长 | append-only JSON 行，无自动轮转 | 外部 logrotate/截断；保留必要审计后轮转，避免磁盘满 |
| 会话“工作”视图未加入项目/显示了其他项目 | 会话未绑定，或目录冲突 | 在会话视图选择目标项目加入；若 `session_conflict`，检查各项目席位并恢复目录/备份 |
| 活动/等待审批会话长时间无汇报或评审结论 | 首次催办后仍未完成，或状态读取异常 | 查看收件箱“SLA 升级”异常；确认会话仍在运行/等待审批后选择继续等待或取消工作项；检查策略 `sla.escalationMs` 与诊断中的 `run.sla.escalation` / `review.sla.escalation` 定时器 |
| claim 模式有就绪工作项但无人领取 | 空闲席位未主动调用 `matrix_work`；角色/能力/容量/并发不满足；项目暂停或席位隔离 | 在席位会话调用 `matrix_work action=list` 查看 `available`，确认绑定席位、角色/能力、容量与项目并发；恢复项目运行；必要时由 owner 在“待安排”手动分派覆盖 |
| 自动新增/自动轮换未发生 | 角色/能力仍有人可用（非缺角色）；项目暂停/只读/预算耗尽；当前会话仍有活动 Run；`perPhase` 下一工作项阶段与当前 `sessionPhase` 相同；未允许替代会话 | 检查策略 `sessions.autoCreateSeats`/`rotationMode`/`allowReplacement`/`agentPreset`、项目 schedule、预算与诊断中的创建日志/自动轮换日志；`perPhase` 需给工作项填写不同的 `phase` |
| 新建会话报 `session_create_failed`（标题/预设） | DSH 拒绝标题（例如规范化后为空）、预设不存在或只读部署不允许 rename；Host 会归档未绑定会话 | 从错误详情读取 `sessionId`/`cleaned`，检查诊断 `hub.sessionCreations`；修正标题/预设后重试；若 `cleaned:false`，归档服务恢复后重启或使用相同 `operationId` 重试 |
| 面板有多个项目但空项目没有数据 | 新项目尚无目标/工作项 | 在新项目下创建目标或计划；确认项目选择器值正确 |
| 打开深链后没有恢复详情/目标 | DSH 未自动打开插件面板，或链接被去掉哈希；旧版面板不认识 `#smn-matrix?` | 手动点击“会话矩阵 Next”，确认地址栏仍有 `#smn-matrix?` 哈希；在本插件面板内复制当前 URL；不要手改项目/目标的真实 id |
| 流程节点无法拖动/缩放没有变化 | 当前为 ≤760px 移动布局、在节点按钮上按下拖动，或已达 0.6–1.6 倍边界 | 只在桌面流程空白处拖动平移；使用“− / + / 重置”控件；移动端保持静态列表是设计行为；流程布局由依赖拓扑生成，不支持拖拽改布局或依赖 |
| 详情页“待你决定”与收件箱按钮不一致 | 详情只列出 `workItemId` 等于当前工作项的开放异常；预算告警没有关联工作项 | 预算告警在收件箱处理；工作项详情处理后会刷新并可能生成后续异常（如门禁拒绝后出现重试/取消） |
| 全部项目工作项/席位/自动事件少于预期 | 页签范围、分页未加载完，或达到返回上限（工作项每页 50；席位 50；自动事件每项目最近 40 条诊断、全局 100） | 切换“进行中 / 待安排 / 最近完成”，点击“加载更多工作项”，检查响应 `itemPage.hasMore`、`seatsTruncated`、`autoEventsTruncated`；席位/自动事件上限不提供翻页，需要完整视图时进入具体项目或查看诊断时间线 |
| 自动引擎柱状或今日自动动作偏少/为 0 | 只统计最近 48 个 UTC 小时；旧快照可能 `source: events`；低版本已压缩基线在首次新自动事件后不回溯压缩前缀；非整小时时区跨本地午夜有最多 1 小时归属误差；仅统计分派/汇报/评审完成三类事件 | 查看单项目 `GET /core/bootstrap?view=workbench` 与全部项目接口的 `autoEngine.source`、`retentionHours` 和小时桶；在最近动作列表或诊断时间线确认事件时间；等待新事件写入或进入具体项目核对；无更早历史时只能依据事件/备份恢复 |
| 目标/团队/设置页没有“全部项目”选项，或切回工作台仍显示单个项目 | 正常规则：只有工作台支持全部项目范围，切到其它页签会退出聚合并保留当前单项目 | 在工作台项目选择器重新选择“全部项目”；需要写入时先选定具体项目 |
| 合计 Token 预算与单项目页不同 | 合计为各项目日预算/当日用量求和，不是统一账期重算；项目可能未设置预算 | 逐项目核对设置-策略页预算与当日用量；全部项目只读，修改预算需进入具体项目 |

## 6. 性能与容量基线

- 单项目 2000 工作项/100000 事件的隔离压测与崩溃演练见 [VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)：20k 保留事件恢复约 0.44–0.65 秒，首屏有界载荷约 33.7KB、点击到可见约 162ms，读模型重建约 845ms。
- 多项目在本轮用两个项目并行各 50 次写入、重启恢复与 UI 切换验证（见 [VERIFICATION-M3-5.md](VERIFICATION-M3-5.md)）；任务 14 增加 5 个项目 × 300 工作项 / 1000 事件（每项目保留 500 事件）的隔离压测（`tests/multi-project-scale.test.mjs`，见 [VERIFICATION-SCALE-LIFECYCLE.md](VERIFICATION-SCALE-LIFECYCLE.md)）；未做多项目大规模长期浸泡或每项目 2000 工作项同时驻留的压测。
- 每项目后台 worker 会各自定时 tick；项目数增加会增加定时器、内存和日志量。已达到上限/资源紧张时，优先减少注册项目或拆分 DSH Host，而不是调大单 Actor 队列。
- 工作台分页每页 50 项；单项目与全部项目工作项列表超过 100 行后自动启用虚拟滚动（固定行高 96px、视口桌面 480px / 移动 360px、上下各 6 行 overscan），只渲染可视窗口附近的条目并保留 `data-virtualized`/`data-total`/`data-rendered`/`data-row-height`；≤100 行仍渲染普通列表。虚拟滚动不改变服务端分页与“加载更多”逻辑，DOM 行数不再随已加载页数线性增长；行高固定，超出 96px 的文本会被裁切（标题仍可进入详情查看）。

## 7. 备份、升级与回滚

- 备份：停止或低峰时复制 `DSH_HOME/sessions` 与 `DSH_HOME/storages`，并记录 DSH/插件版本、项目列表、每项目 revision/lastSeq、策略与暂停状态。
- 升级：使用 [RELEASE.md](RELEASE.md) 中 M3-6 验证的固定 commit / GitHub Release 流程；有 HMR 时升级返回 `applied`（刷新页面生效），关闭/不可用 HMR 时真实插件管理器返回 `restart-required`，需按提示重启 DSH 后生效（任务 15 已在关闭 `hmr` 的隔离 profile 中验证重启后版本/数据保持）；启动后检查 `projects`、`diagnostics.dataVersion`、`hub` 目录摘要与异常收件箱。
- 回滚：插件版本回滚（固定 commit 切换）与数据版本回滚（[DATA-VERSIONING.md](DATA-VERSIONING.md) 的 `data.rollback` / `DSH_HOME` 备份）按 [RELEASE.md](RELEASE.md) 区分处理；M3-5 新增的 `registry/projects` 与 `registry/session-bindings` 以及后续席位生命周期新增的 `registry/session-creations` 是辅助目录/日志，旧版本插件忽略它们；回到含这些能力的版本时会按项目席位重新对账，创建日志缺失只影响孤儿清理的自动恢复能力。迁移后仅允许 `timer.reconciled` 与 `budget.sampled` 作为尾部后台/审计事件；项目重命名会提交 `project.updated` 业务事件，会使插件内迁移回滚不可用（需使用 DSH_HOME 备份恢复）；删除项目会移除其 `data-migration/<projectId>` 与备份键，已删除项目不再提供回滚。
- 恢复后验证：项目列表、项目聚合 revision/lastSeq、策略/暂停、工作项/异常、会话绑定与工具路由；真实 DSH 缺口（自动席位、约束负向、唤醒/高水位预算、跨项目工具路由与 `restart-required`）的当前证据见 [VERIFICATION-REAL-DSH-GAPS.md](VERIFICATION-REAL-DSH-GAPS.md)。

## 8. 项目约束文件（AGENTS.md）

- **位置与格式。** 项目约束的受管来源是项目根目录 `AGENTS.md` 中的 `session-matrix:constraints:begin/end` 标记段，段内为 `{"format":"session-matrix-constraints/1","constraints":[...]}`（也接受顶层数组）。只管理该段，不解析或改写 `AGENTS.md` 其他正文；子目录 `AGENTS.md` 不参与。`guideline` 引用 `AGENTS.md` 时，`docRef.hash` 按去除受管段后的正文计算，其他文件仍按完整文件计算。
- **同步规则。** 项目运行时打开、文件变更（`fs.watch`，250ms 防抖）或面板规则视图请求 `refresh=1` 时，文件有受管段→校验后替换聚合约束；文件无受管段→保留聚合、状态 `block_missing`，不自动改写文件；文件不存在且聚合为空→`file_missing`，不创建文件；文件不存在且聚合有约束→自动导出受管段；非法标记/JSON/字段→保留原聚合并显示错误。受管文件被删除后再次同步会按缺失导出恢复；若聚合中存在带哈希的 `AGENTS.md` 自引用 `guideline`，自动导出被阻止并返回 `constraint_file_self_reference`，避免自引用哈希失效，可通过原文编辑器清空/重算哈希后保存。面板规则视图打开时每 4 秒请求一次 `refresh=1` 作为监听兜底；默认 `GET /core/constraints-file` 只读。
- **在线编辑。** 表单通过 owner 命令 `constraints.replace` 提交整表；原文编辑器只编辑受管段 JSON，保存前校验并先原子写 `AGENTS.md`，再提交事件；命令失败时恢复原文件（原来不存在则删除）。同一 `operationId` 已提交时只重放事件，不重写文件。文件存在受管段时旧 `constraint.create/update/delete` 返回 `constraint_file_managed`（HTTP 409），须改用整表命令或面板。
- **权限与错误。** 文件必须位于项目目录内且为普通文件；符号链接、目录、不可读文件返回 `constraint_file_symlink`/`constraint_file_not_file`/`constraint_file_unreadable`，文件只读返回 `constraint_file_read_only`（可读取导入但不可在线保存），项目聚合只读时为 `read_only`。标记/JSON 问题为 `constraint_file_malformed`。上述错误均保留当前聚合；`constraint_file_unavailable` 映射 HTTP 503，写失败/回滚失败映射 500。
- **运维操作。** 需要手工合并约束时，停止插件对该项目的写入，直接编辑 `AGENTS.md` 受管段（保留 begin/end 标记，避免重复/不完整标记），再在“项目规约”面板刷新或调用 `GET /core/constraints-file?refresh=1` 触发同步；也可关闭文件同步选项后使用聚合命令。恢复文件时不要删除其他正文或用非 UTF-8 编码。面板显示 `已同步 / 尚未配置约束块 / 未找到 / 同步失败 / 只读 / 不可用`，错误详情在状态行与 API 中返回。
- **限制。** 仅支持根 `AGENTS.md` 的 JSON 块，不支持 YAML、多块合并或自然语言规则自动转换；没有持久化的“一次性导出”标记，文件缺失且聚合仍有约束时会导出恢复；未打开面板时仍依赖进程内文件监听；约束数量受 50 条上限限制。
- **状态。** 已随 v0.2.4 发布，生产 profile 已通过面板真实 OTA 更新；验证见 [VERIFICATION-CONSTRAINTS-FILE.md](VERIFICATION-CONSTRAINTS-FILE.md) 与 [VERIFICATION-RELEASE-V0.2.4.md](VERIFICATION-RELEASE-V0.2.4.md)。生产项目现有 `AGENTS.md` 无受管块，面板显示 `block_missing` 且 0 条约束；插件未改写该文件。

## 9. 明确限制

- 单 Host、单 owner、单进程；无多主机 HA、多租户、跨项目共享任务、跨项目统一并发调度。
- 项目支持重命名与删除，但没有归档/恢复/回收站；删除不删除项目目录、不归档或删除 DSH 会话，也不撤销已产生的审批/运行历史。默认项目不可删除、只读项目不可重命名/删除、仍有活动 Run 或未完成会话创建的项目不可删除。项目目录仅在创建时自动创建（不补建已有项目的缺失目录、不切换 DSH 工作区）；`docRef` 必须是项目目录内真实文件，缺失返回 `constraint_doc_missing`，哈希不匹配返回 `constraint_doc_hash_mismatch`。
- 任一项目聚合打不开时 Hub 会整体启动失败，未实现单项目降级运行；运维必须通过备份恢复而不删除其他项目数据。
- 项目注册表与会话目录的新版本格式目前是启动即失败（`schema_too_new`），未实现像项目聚合那样的只读加载。
- 通知渠道（通用 webhook / 可选 DSH IM / 浏览器桌面通知）为全局共享，webhook 默认关闭，失败在内存队列内按指数退避重试（退出即丢弃）；结构化日志按大小轮转但不压缩；指标每 15 秒写辅助键，崩溃最多丢一个周期。
- 项目约束文件（v0.2.4）：仅根目录 `AGENTS.md` 的受管 JSON 块，不读取子目录文件、不支持 YAML 或多块合并；文件存在但无受管块时不自动插入；外部同步依赖文件监听与面板规则视图 4 秒轮询；未打开面板或进程退出期间不监听。文件缺失且聚合仍有约束时会导出恢复；没有持久化的一次性导出标记；如果聚合中存在带哈希的 `AGENTS.md` 自引用 `guideline`，自动重建会被阻止并返回 `constraint_file_self_reference`，可在原文编辑器清空/重算哈希后保存。文件只读/符号链接/目录/不可读时拒绝在线编辑。已随 v0.2.4 发布并通过生产 OTA 更新；生产项目现有 `AGENTS.md` 无受管块，面板显示 `block_missing` 且未改写文件。
- 角色中文显示（v0.2.4）：内置角色在界面显示中文，角色 ID、能力名称、API/存储值和 DSH 角色同名预设匹配仍使用英文内部标识；自定义角色若仍使用英文 ID 则显示英文 ID，不支持独立的中文显示名称。
- 角色 ID 与能力中文显示（v0.2.6）：已知角色 ID 与能力在界面以中文显示并支持中文输入，保存时映射回英文内部标识；未命中映射的自定义英文项保持原值。API、数据存储与 DSH 预设匹配不变。已随 v0.2.6 发布并通过生产面板 OTA 更新。
- M3-5 真实验证使用任意会话 ID 验证跨项目唯一绑定与目录/路由，Agent 工具路由由单测夹具覆盖；未用真实 DSH 会话执行工具调用，会话内“工作”视图的多项目选择未做浏览器点击验证。
- SLA 二次升级每个运行只升级一次，owner 选择“继续等待”后不再重复提醒；策略变更只影响之后的催办/升级；首次读取会话状态失败时不催办、不判失败，也不安排二次检查。
- claim 为拉取模式，不自动向空闲席位发送领取通知或唤醒提示；领取租约只释放未开始且会话空闲或未投递的 Run，活动/等待审批会话不释放；未创建新 Release，生产 profile 未改动。
- 会话策略限制：`phase` 可选，未填写时 `perPhase` 沿用旧运行边界；标题插件限制 80 字符、DSH 按 80 UTF-8 字节截断；预设由 DSH 校验；自动新增仅在 auto 分派且角色缺人时发生，claim 模式不自动新增席位；角色提示由工作单/预设提供，不自动修改 DSH 全局预设。成员会话的角色同名预设按 `preset.id === role.id` 精确匹配，项目需安装与角色同名的 DSH 预设；已有会话不会回改预设。工作区服务不可用或项目目录无法解析时新会话回退 `cwd` 并仍可能在“未分组”，迁移失败只记警告、下次项目运行时再试。v0.2.3 已发布，生产 profile 已通过真实 OTA 更新。
- 全部项目限制：仅工作台支持全部项目且为只读；工作项分页只有状态页签与加载更多（无跨项目搜索/排序/项目筛选）；超过 100 行时列表虚拟化，席位最多 50、自动事件最多 100，超出截断且不翻页；自动引擎/今日自动动作使用最近 48 个 UTC 小时持久化桶（旧快照回退事件），非整小时时区跨本地午夜最多 1 小时归属误差，只统计三类事件且不区分评审通过与驳回；合计 Token 预算为各项目日预算/当日用量之和；目标/团队/设置强制单项目并退出聚合范围；未创建新 Release，生产 profile 未改动。
- 自动引擎限制：小时桶按 UTC 保留 48 个，不提供更长趋势、按项目/席位下钻或小时明细；最近动作列表仍是事件列表；旧版本已压缩基线首次新自动事件后不回溯压缩前缀；未创建新 Release，生产 profile 未改动。
- 详情与流程限制：面板深链不是服务端路由、需打开插件面板；流程只高亮上游依赖闭包，不支持手工拖拽改布局/依赖、下游高亮或节点拖拽；移动端无缩放/平移手势；详情只处理该工作项的开放异常，拒绝/取消需二次确认；视图模式、选中项与画布变换保存在当前面板内存和 URL 哈希，不写入项目聚合；未创建新 Release，生产 profile 未改动。
- 移动端与会话视图限制：≤640px 工作台行打开可操作的底部详情抽屉（可直接处理该工作项开放异常，拒绝/取消需二次确认），收件箱与深链仍进入完整详情页；会话内“工作”视图在页面可见时每 5 秒自动刷新、隐藏标签页暂停并在恢复可见时补一次，属于轮询而非实时推送；离开视图会清理定时器与 `visibilitychange` 监听。
- 保留与维护限制：后台保留只在 DSH 进程存活时运行（默认 60 秒），停止期间不推进；只读项目跳过；操作回执窗口固定为 30 天/2000 条，未通过策略或环境变量暴露，`at` 缺失的旧回执只受数量窗口约束；`seat.create`/`seat.rotate` 永不裁剪，其他回执一旦超过窗口，相同 `operationId` 重放会按新命令校验 revision/参数（极旧重放可能得到 `stale_revision` 或重复语义）；`diagnostics.reconcile` 每次最多核对 20 个 dispatching 副作用，查询失败或事件写入失败只计 `receiptErrors` 并跳过，下一次对账/Outbox 会再尝试；回执只读取 DSH 会话历史，不修改 DSH 日志；未创建新 Release，生产 profile 未改动。
- 可观测性与通知限制：指标持久化写入辅助键 `observability/global` 与 `observability/project/<projectId>`（核心存储域表内），不是事件/审计记录；每 15 秒（`SMN_METRICS_INTERVAL_MS`）及 Hub 关闭时刷盘，进程崩溃最多丢失一个周期；最近日志缓冲、Actor 当前队列深度、通知待发队列与全局限流窗口时间戳不持久化。全局限流（`SMN_GLOBAL_RATE_MAX` 默认 1200，`SMN_GLOBAL_RATE_WINDOW_MS` 默认 60000，`0` 关闭）只在单 Host 进程内跨项目共享，不持久化窗口、不跨多进程/多 Host，不覆盖只读查询、旧版 `/goals`/`/tasks` 写入、内部 outbox/timer/budget 命令与项目 bootstrap，且在全局限额拒绝时可能已消耗项目级窗口。webhook 重试（`SMN_NOTIFY_MAX_ATTEMPTS` 默认 3、`SMN_NOTIFY_RETRY_BASE_MS` 默认 1000、`SMN_NOTIFY_RETRY_MAX_MS` 默认 30000）只保存在进程内存，退出即丢弃待重试通知、无死信持久化；IM 通道需要 DSH IM 服务与 `SMN_NOTIFY_IM_CHAT` 已加入聊天，本轮未配置真实 IM bot；浏览器桌面通知需要插件面板打开、浏览器 `Notification` 权限与安全上下文，每 10 秒轮询全部项目聚合收件箱（最多 20 条开放异常），首次只建立基线，不是服务端推送；未创建新 Release，生产 profile 未改动。
