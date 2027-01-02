# 工作台自动引擎持久化小时统计验证记录（后续目标 P1 任务 8）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；原型对齐证据生成于 `2027-01-02T02:39:39Z`–`2027-01-02T02:40:35Z`，M3-4 升级回归证据生成于 `2027-01-02T02:39:42Z`–`2027-01-02T02:40:16Z`，M3-2 容量回归证据生成于 `2027-01-02T02:40:54Z`–`2027-01-02T02:41:19Z`，M1-8 证据生成于 `2027-01-02T02:41:58Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：项目投影持久化自动引擎小时桶、单项目与全部项目读取、工作台 KPI 与近 6 小时柱状改用持久化统计，以及旧快照回退。

## 实现

### 投影与事件更新

- 项目投影新增 `autoEngine: { hours: { '<UTC 小时>': { assigned, reported, reviewed } } }`；小时键格式为 `YYYY-MM-DDTHH`（UTC），分别统计 `workItem.assigned`、`run.reported`、`review.completed` 三类事件。`review.completed` 同时包含通过与驳回，界面类别名因此由“通过”改为“评审”。
- 计数只在事件真正提交状态变更时累加：`workItem.assigned` 在创建运行后、`run.reported` 与 `review.completed` 在完成实际汇报/结论后记录；相同幂等键的重放事件、以及序号重复的事件不会重复计数。
- 每个项目最多保留最近 48 个 UTC 小时桶（覆盖 6 小时图表与任何时区的本地“今天”窗口）。新事件到来时按事件时间裁剪更早桶并限制总数为 48。
- `createEmptyState()` 自带空的 `autoEngine.hours`；旧聚合或旧压缩基线缺少该字段时仍通过不变量校验，不提升聚合数据版本，也不需要数据迁移。新事件首次到达时会初始化该字段。
- `assertProjectInvariants` 校验 `autoEngine.hours` 的对象结构、小时键格式、计数为非负安全整数且不超过 48 个桶。

### 读取与回退

- `buildAutoEngineView(aggregate, { now })` 返回 `{ retentionHours: 48, source: 'persisted' | 'events', hours: [{ hour, at, assigned, reported, reviewed }] }`；只返回当前 48 小时窗口内的小时桶并按时间升序。
- 若旧快照没有 `autoEngine`（典型是升级前已压缩的基线），读取视图从保留事件中统计同一 48 小时窗口并返回 `source: 'events'`，避免升级后图表变空；未压缩的旧项目在启动重放事件时会由新 reducer 自动补齐持久化桶。
- `buildWorkbenchView` 与 `CoreService.workbenchScopeSummary` 分别输出单项目 `autoEngine`；`ProjectHub.workbenchAll` 通过 `mergeAutoEngineViews` 合并全部项目小时桶，并按项目汇总 `autoEngineSource`（全部持久化、全部回退或混合）。`GET /core/bootstrap?view=workbench` 与 `GET /core/workbench-all` 都可读取；`autoEvents` 仍返回有界事件列表，仅作为最近动作来源。

### 工作台界面

- 单项目与全部项目共用 `autoEngineClientView`：优先使用服务端持久化小时桶，缺失时回退到诊断时间线的最近事件；`今日自动动作` 的分派/汇报/评审数量和 `近 6 小时动作` 堆叠柱都由该函数生成。
- 小时桶按 UTC 持久化，浏览器端把桶起始时刻映射到本地时区的小时柱和本地“今天”；默认部署（UTC+8）整小时对齐，非整小时时区在跨日边界按桶起点归属。
- KPI 副标题由“分派 X · 汇报 Y · 通过 Z”改为“分派 X · 汇报 Y · 评审 Z”；最近动作列表仍来自事件时间线（单项目最近 3 条、全部项目最近 5 条，全部项目事件列表上限 100 条）。
- 没有新增页面、路由或样式 token；引擎卡片复用既有 `.smn-v3-chart`、`.smn-v3-bar-*`、`.smn-v3-feed` 与 KPI 布局。

## 测试

- `pnpm test`：**226 项通过**，0 失败。新增覆盖：
  - 领域：`automatic engine persists hourly counters, ignores idempotent replays and prunes old buckets`（三类事件计数、幂等重放不重复、48 小时裁剪、非法桶不变量）；
  - 读取视图：`workbench view exposes persisted auto-engine hour buckets with legacy event fallback`（持久化桶、48 小时窗口、缺失字段时从保留事件回退）；
  - ProjectHub：全部项目聚合的 `autoEngine` 合并、`autoEngineSource` 与 48 小时字段；
  - CommitStore：`automatic engine hour buckets persist in the aggregate snapshot across reopen`（快照写入并在 reopen 后恢复）。
- `pnpm run check`：通过。
- **原型对齐**：52/52，0 pageerror、0 console error。新增 1 项 API 检查（自动引擎小时桶持久化并在单项目与全部项目接口返回），并把默认全部项目 UI 检查扩展到要求“评审”KPI 副标题与自动引擎柱状段存在。
- **M1-8**：10 个场景 180 项通过；证据生成于 `2027-01-02T02:41:58Z`。
- **M3-4**：29/29 通过，无 pageerror、无 console error；本轮改动不涉及迁移/回滚，旧 v2 数据与旧快照缺少 `autoEngine` 仍可升级、回滚和只读加载。
- **M3-2**：27/27 通过；有界工作台首屏载荷 35,355 字节（低于 200KB），恢复约 766ms，2000 工作项/100000 事件规模下崩溃与并发演练保持通过。

## 证据与文件

- [host/domain/model.js](../host/domain/model.js)（`autoEngine` 投影、事件计数、裁剪与不变量）
- [host/application/workbench-view.js](../host/application/workbench-view.js)（`buildAutoEngineView`、`mergeAutoEngineViews`、工作台视图）
- [host/application/project-hub.js](../host/application/project-hub.js)（全部项目合并与 `autoEngineSource`）
- [host/core-service.js](../host/core-service.js)（单项目实施与全部项目摘要）
- [client.js](../client.js)（`autoEngineClientView`、KPI 与柱状图）
- [tests/domain.test.mjs](../tests/domain.test.mjs)、[tests/scale.test.mjs](../tests/scale.test.mjs)、[tests/project-hub.test.mjs](../tests/project-hub.test.mjs)、[tests/commit-store.test.mjs](../tests/commit-store.test.mjs)
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- [m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)
- [m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)
- [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)、[VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)、[VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)、[VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)

## 限制

- 小时桶按 UTC 存储，界面按浏览器本地时区展示；对于 UTC+5:30 等非整小时时区，跨越本地午夜的单个小时桶只能按桶起点归入某一天，今日计数在午夜边界有最多 1 小时的归属误差。
- 只保留最近 48 个 UTC 小时桶；不提供更长的趋势、按项目/席位下钻或按小时查看明细，也不持久化事件 payload。
- 自动引擎只统计 `workItem.assigned`、`run.reported`、`review.completed` 三类事件；`workItem.claimed` 等其它事件不单独计数，`review.completed` 不区分通过与驳回。
- 旧版本已压缩的基线没有 `autoEngine`：在首次新自动事件前由保留事件回退近似；首次新事件写入后只统计之后的持久化桶，不会回溯压缩前缀。未压缩的旧项目会随事件重放补齐。
- 最近动作列表仍由有界事件时间线提供（全部项目最多 100 条、单项目取诊断最近 3 条自动动作），不是小时桶的明细；全部项目小时桶合并后只提供总览，不提供各项目小时曲线。
- 本轮未创建新 Release，未改动生产 profile；生产 GUI 上已安装的公开 v0.1.1 仍不显示这些新功能。
