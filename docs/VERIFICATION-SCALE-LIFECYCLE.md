# 规模与项目生命周期验证记录（任务 14）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；`pnpm test`、多项目压测与原型对齐为当前工作树复跑证据，M1-8 证据生成于 `2027-01-02T04:39:52Z`，M3-2 证据生成于 `2027-01-02T04:36:40Z`–`2027-01-02T04:37:07Z`，M3-4 证据生成于 `2027-01-02T04:37:27Z`–`2027-01-02T04:38:33Z`，原型对齐证据生成于 `2027-01-02T04:34:44Z`–`2027-01-02T04:36:10Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 实现范围

- **工作项虚拟滚动**：`client.js` 新增 `VirtualizedWorkList`，单项目工作台（桌面与 ≤640px 移动端）与全部项目工作项列表共用。列表 ≤100 行渲染普通 `ul`；>100 行渲染可聚焦的滚动区域（`role="region"`、`tabIndex=0`、`aria-label`），固定行高 96px，桌面视口 480px / 移动 360px，上下各保留 6 行 overscan。组件只渲染 `items.slice(start, end)`，用 `paddingTop`/`paddingBottom` 占位，并以 `--smn-virtual-row` 固定行高；切换状态页签、搜索文本或项目时滚动位置重置为 0。滚动区域带 `data-virtualized="true"`、`data-total`、`data-rendered`、`data-row-height`，不改变服务端分页与既有“加载更多工作项”按钮。
- **项目重命名**：`PATCH /session-matrix-next/api/projects/<id>`（body `{ name }`）调用 `ProjectHub.renameProject`（在 registry 队列串行）。`project.updated` 现在接受 `roles` 与/或 `name`；`name` 经过 trim 与空白折叠，1–120 字符，全局唯一（`project_name_conflict`），保留角色目录并更新 `project.updatedAt`。Hub 先校验项目存在、只读状态（`read_only`），先持久化 registry 新名称，再通过该项目 `CoreService.submitCommand` 提交 `project.update`（稳定 `operationId`，遇 `stale_revision` 最多重试 5 次）；命令失败时回滚 registry 名称并 best-effort 写回。启动时 `syncRegistryFromRuntimes` 仍可自愈 registry 与聚合名称不一致。
- **项目删除**：`DELETE /session-matrix-next/api/projects/<id>` 调用 `ProjectHub.deleteProject`。拒绝默认项目（`project_delete_forbidden`，`reason=default_project`）、只读项目（`read_only`）、存在 `queued/dispatching/delivered/active/reported` Run 的项目（`project_in_use`，`reason=active_runs`，带 `runIds`）以及存在未完成会话创建日志条目的项目（`project_in_use`，`reason=session_creation_pending`，带 `operationIds`）。校验通过后移除 registry 并持久化，调用 `onRuntimeClosed` 停止该项目后台 worker（由 `index.js` 的 `stopProjectWorkers` 实现），移除 runtime、取消席位变化订阅、关闭 runtime；随后尽力删除 `project/<id>`、`data-migration/<id>`、`data-migration-backup/<id>`、`observability/project/<id>`，返回 `cleanup.deletedKeys` 与 `cleanup.failedKeys`；重建跨项目会话绑定目录并通知席位监听器注销已删项目会话的矩阵工具；响应包含 `deleted`、`projectId`、`defaultProjectId`、`projects` 与 `cleanup`。不删除项目目录，不归档或删除 DSH 会话。
- **项目目录自动创建**：`ProjectHub.createProjectInternal` 在名称/上限/重名校验后，如 `rootPath` 非空则 `mkdir(rootPath, { recursive: true })`；成功返回 `directoryCreated: true` 与 `rootPath`，失败抛出 `project_directory_failed`（HTTP 400，`details.rootPath`、`reason`）且不登记项目、不创建 runtime。已有目录保持不变；不在启动时补建已有项目的缺失目录，不切换 DSH 工作区。
- **存储适配器**：`DshTableStorage.delete(key)` 调用 DSH KV 表的 `delete`；`tests-support/fake-adapters.mjs` 的 `FakeKvTable` 同步实现 `delete(key)`。
- **迁移回滚条件**：`host/infra/data-migrations.js` 导出 `SAFE_POST_MIGRATION_EVENT_TYPES = ['timer.reconciled', 'budget.sampled']`，`rollbackAvailability` 允许这两类迁移后尾部后台/审计事件；Outbox/Timer 摘要变化、压缩、备份缺失/摘要不匹配与其它业务提交仍拒绝回滚。`project.updated` 属于业务提交，因此迁移后重命名项目会使插件内回滚不可用；删除项目会移除其迁移记录与备份。
- **多项目压测**：新增 `tests/multi-project-scale.test.mjs`（使用 `tests-support/scale-fixture.mjs` 的 `buildScaleAggregate`，并为夹具增加 `sessionPrefix`/`startedAt` 选项，测试侧提供持久 `PersistentDomain`）。种子为 5 个项目 × 300 工作项 / 1000 事件（每项目保留 500 事件），在同一内存存储域内打开 Hub、读取并分页全部 1500 个待安排项、每项目并行 10 次 `policy.update`、关闭后重启核对项目数/revision/工作项总数。
- **UI**：单项目头部“新建项目”右侧新增“管理项目 / 取消管理”按钮（全部项目视图隐藏）；内联面板复用 `.smn-project-create` 样式，含重命名表单（`aria-label="重命名项目"`，预填当前名称）与删除行（首次点击“删除项目”进入行内二次确认，提示不会删除项目目录或 DSH 会话；“确认删除”才调用 API）。删除后选择器回退到默认项目（或下一个剩余项目）并显示“项目已删除。”；切换项目、切换新建面板或点击取消管理会关闭管理面板。未新增页面、页签、路由或动画。

## 验证结果

- **`pnpm test`**：**254 项通过**，0 失败。新增 8 项：
  - `tests/domain.test.mjs` 1 项：`project.updated` 重命名、trim/折叠空白、保留角色目录、与 `roles` 同提交，以及空名/非字符串/超长/未知字段拒绝；
  - `tests/project-hub.test.mjs` 3 项：目录自动创建 + 重命名/删除持久化/清理键/会话绑定移除/重启；默认项目、活动 Run、未完成会话创建、只读项目拒绝与非法字段校验；目录创建失败不登记项目；
  - `tests/http.test.mjs` 2 项：`PATCH`/`DELETE /projects/<id>` 转发与所有者校验（扩展现有 project 路由测试），以及项目生命周期错误 404/409/400 映射；
  - `tests/migration.test.mjs` 2 项：迁移后仅 `budget.sampled` 尾部事件仍允许回滚；允许事件与 `project.resumed` 业务提交混合时拒绝回滚；
  - `tests/multi-project-scale.test.mjs` 1 项：见下。
- **多项目压测**（`node --test tests/multi-project-scale.test.mjs`）：**1/1 通过**。本次输出 `{"openMs":273.6,"pages":8,"paginateMs":30.2,"writeMs":3612.4,"projects":5,"items":1500,"eventsPerProject":1000,"retainedEventsPerProject":500}`。5 个项目全部打开（`runtimes.size === 5`，每个项目 300 工作项、初始 revision 1000）；`workbenchAll({itemScope:'pending', itemLimit:200})` 逐游标取完全部 1500 个待安排项，共 8 页、无重复 key、每个项目 300 项且 `projectName`/`state=ready` 正确，末页 `hasMore=false` 且 `nextCursor=null`；5 个项目各并行 10 次 `policy.update`，每个项目 revision/lastSeq 各自 1000→1010、工作项数不变、互不串项目；关闭并用同一存储域重启后项目数、revision 与 `itemPage.total=1500` 保持。耗时阈值（打开 <15 秒、分页 <15 秒、并行写入 <10 秒）均在宽松上限内。
- **真实 DSH 原型对齐**：**81/81 通过**，0 pageerror、0 console error；新增 7 项检查：项目创建自动创建目录；全部项目工作项加载到 100 项时未出现虚拟列表；加载到 150 项后虚拟列表启用（`data-total >= 150`、`renderedCount === data-rendered`、`renderedCount <= 50`、视口 480px、行高 96px）；滚动到底部后渲染窗口首尾 `data-work-item-id` 更新且行数不变；单项目“管理项目”入口预填当前名称；重命名后选择器与 `/core/bootstrap` 项目名更新且项目 ID 不变；删除需要内联二次确认并提示不删除项目目录/DSH 会话，确认后选择器移除项目并回退默认项目、API 项目列表不含它且目录保留。脚本共 81 项检查，种子分页项目扩至 8 批 × 20 = 160 个工作项，并新增“生命周期验证”项目（嵌套不存在目录）。证据见 [proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)，脚本说明见 [tests-e2e/proto-alignment/README.md](../tests-e2e/proto-alignment/README.md)，检查清单见 [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)。
- **M1-8 回归**：`node tests-e2e/m1-8/run.mjs` **10 个场景 180 项通过**、0 失败；本轮只新增虚拟滚动、项目生命周期与迁移回滚条件，不改变真实模型闭环与崩溃恢复断言。证据见 [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)。
- **M3-4 升级/回滚回归**：`node tests-e2e/m3-4/run.mjs --keep` **29/29 通过**，无 pageerror、无 console error；迁移/回滚/旧版本写入/再次升级/v4 只读断言保持不变，回滚允许事件扩展与 `project.updated`/删除的影响见 [DATA-VERSIONING.md](DATA-VERSIONING.md) 与本文件实现范围。
- **M3-2 容量回归**：`node --expose-gc tests-e2e/m3-2/run.mjs` **27/27 通过**；容量夹具、崩溃三边界、8 路并发与读模型重建保持通过。
- **M3-5 多项目回归**：`node tests-e2e/m3-5/run.mjs` **21/21 通过**，无 pageerror、无 console error；两项目独立状态/并行 50 次写入、跨项目会话绑定 409、页头项目切换/新建、390px 选择器、session-work 路由与重启保持均保持通过。
- **`pnpm run check`**：通过（`index.js`、`client.js`、host、tests-support 与全部 e2e/probe 脚本均经 `node --check`；新增测试文件由 `node --test` 执行解析）；`git diff --check` 通过。

## 证据

- 原型对齐证据：[tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- M1-8 证据：[tests-e2e/m1-8/evidence/m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- M3-2 证据：[tests-e2e/m3-2/evidence/m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)
- M3-4 证据：[tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)

## 限制

- 虚拟滚动使用固定 96px 行高，行内文本超过该高度会被裁切（标题仍可进入详情查看）；仅单项目与全部项目工作项列表启用虚拟滚动，收件箱、席位、目标列表不虚拟化；移动端虚拟滚动使用相同行高但未在 >100 行移动列表上单独做浏览器检查；不改变服务端分页与每页 50 项。
- 重命名先写 registry 再提交聚合命令，命令失败会回滚并 best-effort 写回 registry；如果回滚写回也失败或进程在两步之间崩溃，重启前的 registry 与聚合名称可能短暂不一致，启动 `syncRegistryFromRuntimes` 会按聚合名称自愈。重命名不修改项目 ID、目录、角色目录或历史事件。
- 删除没有归档、恢复或撤销；不删除项目目录，不归档或删除 DSH 会话，不恢复任何备份。默认项目、只读项目、存在活动 Run 或未完成会话创建的项目会被拒绝。辅助键删除失败不会中止删除，只记录在 `cleanup.failedKeys`。会话绑定目录重建以剩余项目为准；已删项目上的 matrix 工具随席位监听器通知注销。
- 项目目录仅在创建时自动创建，不在启动时补建已有项目的缺失目录；不切换 DSH 工作区；目录创建失败不会登记项目但不会清理失败前可能已部分创建的空目录。
- 迁移后仅允许 `timer.reconciled` 与 `budget.sampled` 作为尾部事件；`budget.sampled` 记录的 Token 采样用量会在回滚恢复旧聚合时被丢弃；项目重命名（`project.updated`）与其它业务提交一样使插件内回滚不可用，需使用 `DSH_HOME` 备份恢复；删除项目会一并移除迁移记录与备份。
- 多项目压测使用单进程内存存储域与合成夹具（300 工作项 / 1000 事件每项目），不是多日浸泡，也不是在真实 DSH 进程中同时驻留多个 2000 工作项/100000 事件项目；真实 DSH 多项目回归 M3-5 为当前工作树复跑，M3-6 本轮未重跑（上一轮结果 22/22）。
- 未创建新 Release，公开 Release 仍为 v0.1.0/v0.1.1；未改动生产 profile；未修改 DSH 会话日志。
