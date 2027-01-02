# “全部项目”工作台补齐验证记录（后续目标 P1 任务 7）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；原型对齐证据生成于 `2027-01-02T02:29:27Z`–`2027-01-02T02:30:22Z`，M3-4 升级回归证据生成于 `2027-01-02T02:30:37Z`–`2027-01-02T02:31:42Z`，M1-8 证据生成于 `2027-01-02T02:31:44Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：工作台默认“全部项目”、跨项目工作项分页、聚合自动引擎/在线席位/今日自动动作/Token 预算，以及目标/团队/设置的单项目规则。本记录为任务 7 时点的验证；任务 8 已将自动引擎与今日自动动作改为持久化小时桶，见 [VERIFICATION-AUTO-ENGINE.md](VERIFICATION-AUTO-ENGINE.md)。

## 实现

### 默认范围与项目选择规则

- 工作台首次进入默认选择“全部项目”（`scopeAll=true`），同时后台加载当前单项目的核心数据，供目标/团队/设置页签使用。
- 带 `projectId` 或 `itemId` 的会话工作请求仍会退出全部项目范围并进入对应项目；工作项请求继续打开详情。
- 目标、团队、设置页签只允许单项目：切到这些页签会退出全部项目范围，项目选择器中不显示“全部项目”选项；切回工作台保留当时选中的单个项目，直到再次手动选择“全部项目”。
- 全部项目视图保持只读；写入、收件箱处理与工作项详情都必须先进入具体项目。点击收件箱“处理”打开对应项目的决策抽屉，点击工作项标题或“查看”进入对应项目并打开工作项详情。

### 后端接口与分页

- `GET /core/workbench-all` 新增可选查询参数：`itemLimit`（默认 50，最大 200）、`itemScope`（`active` / `pending` / `done`，默认 `active`）与 `itemCursor`（不透明游标）。
- 每个项目最多返回 `itemLimit + 1` 条工作项候选；Hub 按 `createdAt`、`id`、`projectId` 排序合并全部候选取前 `itemLimit` 条，保持单一全局游标。跨项目重复的工作项 id 不会丢失或重复，任何项目的完整工作项列表都不会一次返回。
- 游标为 JSON 数组 `[createdAt, id, projectId]` 的 base64url 编码；非法/超长游标返回 400 `invalid_command`。
- `items` 中的工作项包含所属项目 id/名称、目标标题、状态、所需角色/能力、阶段、`waitingOn`、依赖、执行/评审席位与评审轮次，供前端复用工作项行与状态页签展示。
- 响应新增 `itemCounts { active, pending, done }` 与 `itemPage { scope, limit, returned, total, hasMore, nextCursor }`；`hasMore` 以跨项目候选总量与本次返回量比较。
- 新增单元测试覆盖 `itemLimit`/`itemScope`/`itemCursor` 的 HTTP 透传、`itemCursor` 无效参数拒绝与跨项目重复 id 的游标稳定性。

### 聚合自动引擎、席位与预算

- 项目 scope 摘要新增 `seatDetails`（未移除席位，含项目标签所依赖的 `label`、状态、角色、容量、隔离、当前工作项、活跃运行/评审数、`bindingEpoch` 与创建时间）、`seatsInExecution`/`seatsInReview` 与预算摘要（日 token/唤醒上限、当前用量、最大并发、耗尽、告警/违规数量）。
- Hub 的 `autoEvents` 取每个项目 `buildDiagnostics` 最近 40 条安全事件中类型为 `workItem.assigned`、`run.reported`、`review.completed` 的条目，按时间倒序合并，全局最多返回 100 条；`autoEventsTruncated` 标记截断。
- `seats` 最多返回 50 个，按活跃运行/评审数、项目、创建时间、名称排序；`seatsTruncated` 标记截断。`totals.seats` 仍为全部项目未移除席位数，`totals.seatsReturned` 为本次返回数。
- `totals.budget` 汇总 `day`、`tokens`、`dailyTokens`、`wakeups`、`dailyWakeups`、`exhaustedProjects`、`warningProjects`、`violationProjects` 与 `projectsWithBudget`；项目行同时带有 `seatsInExecution`、`seatsInReview` 与预算标记。
- 今日自动动作与近 6 小时柱状图在任务 7 时由前端按浏览器本地时区从聚合 `autoEvents` 计算，规则与单项目自动引擎一致：所有分派/汇报/评审事件按时间分桶，今日计数只统计本地当日事件；任务 8 起改由持久化小时桶驱动。

### 界面

- 全部项目 KPI 与单项目对齐为 6 项：需要你处理、进行中、待安排、在线席位、今日自动动作、Token 预算；分别显示活跃运行、执行/评审席位数、今日分派/汇报/通过数量与预算合计百分比。
- 工作项卡片新增“进行中 / 待安排 / 最近完成”状态页签，计数来自 `itemCounts`；行内显示项目标签、工作项行与“查看”，标题/查看进入对应项目详情；页脚提供“加载更多工作项”，显示 `已显示 N / total 项`。
- 项目状态行显示工作项数、进行中、待安排、活跃运行、席位数、待处理异常与预算超限/接近标记。
- 右列在分布图之后新增“自动引擎”卡片（近 6 小时堆叠柱与最近 5 条动作、项目名）和“在线席位”卡片（项目标签、角色/当前工作项、状态）；底部说明卡更新为默认全部项目、只读与单项目页签规则。
- 复用既有 `.smn-v3-kpi`、`.smn-v3-card`、`.smn-v3-work-tabs`、`.smn-v3-work-list`、`.smn-wb-item`、`.smn-v3-seat-row` 与响应式规则，未新增大面积样式或动画；移动端维持仅前 4 个 KPI、隐藏右列的既有规则。

## 测试

- `pnpm test`：**223 项通过**，0 失败。新增或扩展覆盖：
  - ProjectHub：跨项目工作项分页与重复 id 游标稳定、`itemScope` 过滤、`itemPage` 字段与非法参数、席位明细与截断、自动事件来源与项目标签、合计 Token 预算；
  - HTTP：`/core/workbench-all` 透传 `itemLimit`/`itemScope`/`itemCursor` 且继续忽略 `projectId`；
  - 既有全部项目聚合、预算、会话策略与 M3 回归用例保持通过。
- `pnpm run check`：通过（`node --check` 覆盖 `client.js`、`host/**`、`tests-e2e/**` 等）。

## 真实 DSH 与浏览器

- **原型对齐**：`node tests-e2e/proto-alignment/run.mjs` 通过 **51/51**，0 pageerror、0 console error。本轮新增 6 项检查：
  1. 全部项目工作项接口按游标分页且跨项目不重复（测试数据新增第 6 个项目“分页验证”，3 个目标 × 20 个 `plan.submit` 待安排项 = 60 项；请求 `itemScope=pending&itemLimit=5` 两页，核对 `hasMore`、项目标签与两页无重复）；
  2. 全部项目聚合接口返回工作项分页、席位、自动引擎与 Token 预算字段（`seats`、`autoEvents`、`itemCounts`、`totals.budget`、`seatsInExecution`/`seatsInReview`）；
  3. 工作台默认范围为全部项目并显示聚合 KPI、自动引擎、席位与预算（项目选择器默认 `__all__`、KPI 含今日自动动作与 Token 预算、两张聚合卡片可见）；
  4. 全部项目工作项支持状态页签、项目标签与分页（待安排页签首批 50 条、均有项目标签、存在加载更多）；
  5. 全部项目工作项“加载更多”追加下一页（点击后工作项行数大于 50）；
  6. 目标/团队/设置强制使用单项目并退出全部项目范围（三个页签均无 `__all__` 选项且落到具体项目，切回工作台保留该单项目）。
- **M1-8**：`node tests-e2e/m1-8/run.mjs` 通过 **10 个场景 180 项**（本轮为任务 7 回归，无新增 M1-8 场景）；证据生成于 `2027-01-02T02:31:44Z`。
- **M3-4**：`node tests-e2e/m3-4/run.mjs` 通过 **29/29**，0 pageerror、0 console error；验证任务 7 改动未影响旧 v2 数据升级、回滚、旧版本写入、再次升级与更高版本只读；证据生成于 `2027-01-02T02:30:37Z`–`2027-01-02T02:31:42Z`。

## 证据与文件

- 单测：`node --test tests/*.test.mjs`（`pnpm test`）
- [host/application/workbench-view.js](../host/application/workbench-view.js)（分页、游标、席位/预算摘要）
- [host/application/project-hub.js](../host/application/project-hub.js)（跨项目合并、自动事件与席位截断、合计预算）
- [host/core-service.js](../host/core-service.js)（`workbenchScopeSummary`、`workbenchItemPage`）
- [host/http.js](../host/http.js)（全部项目查询参数）
- [client.js](../client.js)（默认范围、页签规则、工作项分页与聚合卡片）
- [tests/project-hub.test.mjs](../tests/project-hub.test.mjs)、[tests/http.test.mjs](../tests/http.test.mjs)
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- [tests-e2e/m1-8/evidence/m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- [tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)
- [docs/VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)
- [docs/VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)
- [docs/VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)

## 限制

- 全部项目视图只读；处理收件箱或查看工作项详情都会切换/进入具体项目，不提供跨项目写入。
- 工作项分页只有状态页签与“加载更多”，不提供跨项目搜索、排序、项目筛选或虚拟滚动；反复加载很多页后 DOM 行数会增长。
- 自动引擎与今日自动动作在任务 7 时仍是每项目最近 40 条诊断事件、全局最多 100 条的有界近似；任务 8 已改为最近 48 个 UTC 小时的持久化小时桶（见 [VERIFICATION-AUTO-ENGINE.md](VERIFICATION-AUTO-ENGINE.md)）。
- 席位最多返回 50 个、自动事件最多返回 100 条，超出时通过 `seatsTruncated`/`autoEventsTruncated` 与界面提示说明，不提供翻页；`totals.seats` 等项目计数仍为全量。
- Token 预算合计为各项目日预算/当日已用量的简单合计（项目各自账期与预算上限），不是统一账期重算，也不在全部项目视图内修改预算；超限/接近项目数来自各项目预算状态摘要。
- 工作台默认全部项目后，切换目标/团队/设置会自动退出聚合范围并保留当前单项目；该规则通过切换页签触发，不写入 URL 或本地存储。
- 本轮未创建新 Release，未改动生产 profile；生产 GUI 上的已安装版本仍不显示这些新功能。
