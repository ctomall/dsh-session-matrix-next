# M3-4 验证记录：跨版本升级、数据迁移与回滚

## 目标

建立插件数据版本、迁移和回滚规范，并验证跨版本升级。数据版本与回滚操作规范见 [DATA-VERSIONING.md](DATA-VERSIONING.md)。

## 实现范围

- 数据版本显式化：聚合 v1/v2 → v3、事件 `schemaVersion: 1`、旧目标/任务状态 v1；支持列表与版本定义在 `host/infra/data-version.js`。
- 启动迁移：`CommitStore.open()` 在接受命令前把 v1/v2 迁移到 v3；先写迁移前备份、再写 `in_progress` 记录、再写 v3 聚合、最后标记 `complete`。任一步失败不重写当前聚合，下一次启动重试或补全。
- 迁移记录与备份：`data-migration/<projectId>` 与 `data-migration-backup/<projectId>`；记录来源/目标版本、步骤、源/目标 revision 与 lastSeq、插件版本、备份 sha256 与字节数。
- 只读降级：更高版本聚合以 `schema_too_new` 只读加载，要求存在可读 snapshot；旧目标/任务状态同样只读；写入 HTTP 409；后台 Timer/Budget/Outbox 在 `CoreService.isReadOnly()` 时跳过 tick，不再反复写入报错。
- 回滚：`data.rollback` owner 维护命令与既有设置-诊断页“维护操作”卡片内条件入口；仅在迁移后无业务提交、仅允许启动 `timer.reconciled` 审计事件、Outbox/Timer 未变化且未发生压缩时可用；恢复原始记录并进入只读。
- 诊断页在既有“维护操作”卡片内显示“数据版本：聚合 v3 / 存储 v2 / 读写/只读”、迁移状态、备份可用性与条件回滚入口；没有新增页面、页签或导航。
- 事件信封新增 `schemaVersion: 1`；缺失该字段的旧事件按 v1 重放；当前读取器拒绝事件 schema 高于 v1 的提交。

## 单元测试与静态检查

`pnpm run check` 通过。`pnpm test` 共 **168 项通过**：

- `tests/migration.test.mjs` 10 项：v2→v3 迁移保留策略/暂停/活动运行；v1→v3 两步迁移；备份写入失败不重写聚合；v4 只读与写入拒绝；无新提交回滚；新提交后回滚拒绝；备份摘要不匹配/缺失拒绝；启动 `timer.reconciled` 审计事件仍允许回滚；中断的 `in_progress` 记录在下次打开补全；新事件携带 schemaVersion 且旧事件可重放；旧目标/任务未来版本只读。
- `tests/http.test.mjs` 新增 1 项：`schema_too_new` 在 core 命令与旧目标写入上映射 HTTP 409。
- 其余 157 项保持通过。

## 真实 DSH 演练

运行 `node tests-e2e/m3-4/run.mjs --keep --out tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json`，隔离 profile `next-m34`、临时 `DSH_HOME`、无模型调用、loopback HTTP。旧插件为 commit `c2b52a9`，通过 `git archive` 展开并链接当前依赖；升级/回滚通过替换 profile link 并重启 DSH 模拟。

**结果：29 / 29 检查通过**，无 pageerror、无 console error，证据见 `tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json`。关键数据：

| 阶段 | revision / lastSeq | 关键结果 |
|---|---|---|
| 旧版本写入 | 7 / 8 | 聚合 v2、事件 8 条均无 schemaVersion；手动分派策略、暂停、就绪项、门禁项（waiting_human）与 1 个 open gate 异常写入；无迁移记录/备份 |
| 升级到当前版本 | 8 / 9 | 状态、策略、暂停、工作项、目标与门禁异常保持不变；启动定时器对账追加 1 条 `timer.reconciled`；聚合 v3/`eventSchemaVersion: 1`；旧 8 条事件保留且无 schemaVersion，新事件带 schemaVersion 1；备份 raw 为 v2；迁移记录 complete、步骤含 `aggregate.v2-to-v3`、备份摘要匹配；诊断 `dataVersion` 为聚合/存储 v3、读写、迁移完成、备份可用、可回滚；1440 与 390 诊断页显示数据版本且无横向溢出，回滚入口可见，一级页签 4 个（原型对齐后）、设置分类仍 3 个 |
| 诊断页回滚 | 7 / 8 | 点击“回滚迁移”并确认后页面显示存储 v2、只读，回滚入口消失；诊断 `read_only/rolled_back`；当前版本 owner 写入 HTTP 409 `read_only`；存储恢复为原始 v2 记录且迁移记录 rolled_back |
| 旧版本继续使用 | 9 / 10 | 切回旧插件后状态保持；旧插件成功写入新目标，存储仍为 v2、新事件无 schemaVersion |
| 再次升级 | 11 / 12 | 再次迁移 v2→v3；新备份包含旧插件写入的目标；当前版本写入使用 schemaVersion 1 |
| 未来版本 v4 | 11 / 12（只读） | 手动把聚合版本改为 4 后重启：只读加载，诊断 `read_only/schema_too_new`、存储 v4；owner 写入 HTTP 409 `schema_too_new`；lastSeq 与 v4 存储未被改写；插件日志无 `timer tick failed` 重复错误 |

截图：

- [桌面诊断页：数据版本 v3 与回滚入口](settings-m3-4-data-version.png)
- [移动端 390px：数据版本与回滚入口](settings-m3-4-data-version-mobile.png)
- [诊断页回滚后：存储 v2 只读](settings-m3-4-rollback.png)

## 边界与限制

- 真实 DSH 场景没有启动模型执行运行；活动 Run 的迁移保持由 `tests/migration.test.mjs` 的 v2 活动运行夹具覆盖。跨版本升级不重置策略/暂停由真实 DSH 验证。
- 未来版本 v4 通过把 v3 记录版本号改为 4 模拟；只读加载依赖未来版本仍保留可读的 `snapshot`；没有真实 v4 插件。
- 插件内回滚仅迁移后无业务提交时可用（允许启动 `timer.reconciled` 审计事件）；任何其它提交、预算采样、Outbox/Timer 变化或事件压缩后都需要用 DSH_HOME 备份恢复。
- 迁移前备份只在同一个核心存储域内按项目保存，不是 DSH_HOME 级备份，也不包含会话文件、旧目标/任务状态或其它插件。
- 插件内回滚后当前进程保持只读；若继续用当前版本重启，会重新迁移 v2 数据。要退回上一版本，需回滚后停止 DSH 并切换上一版本插件；旧版本插件本身没有未来版本只读守卫，直接读取 v3 会加载失败。
- 真实 DSH 升级以替换 profile link 并重启模拟；GitHub Release 一键升级与回滚链路留给 M3-6（已由 M3-6 完成，见 [VERIFICATION-M3-6.md](VERIFICATION-M3-6.md)）。
- 旧目标/任务状态仍为 v1，没有新数据迁移；未来更高版本仅做只读降级。事件类型未知（未提高聚合版本）时当前 reducer 仍会拒绝，不会静默跳过。

## 结论

M3-4 已完成：插件具备明确的数据版本、启动前迁移、迁移前备份、可审计迁移记录、条件回滚与更高版本只读降级；跨版本升级、回滚、旧版本继续写入、再次升级与 v4 只读在真实 DSH 中通过 29/29 检查，单测 168 项通过。下一步为 M3-5 多项目并发隔离与长期运行文档。


## 后续复跑（2027-01-01，四页签界面）

原型对齐把一级页签改为 工作台 / 目标 / 团队 / 设置 后，`tests-e2e/m3-4/run.mjs` 的当前版本断言已更新为四个一级页签（设置分类仍为 3 个）并重新执行。隔离 profile `next-m34`、旧插件 commit `c2b52a9`、最终 `main` `c635f46`（含会话自动轮换），**29/29 检查通过**，无 pageerror/console error；证据与三张截图已刷新。上文“没有新增页面、页签或导航”是 M3-4 当时相对三页签的改动；四页签来自后续原型对齐补充，不是 M3-4 本身新增的页签。

## 后续复跑（2027-01-01，席位生命周期工作区改动期间）

在席位生命周期工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树）：**29/29 检查通过**，无 pageerror/console error，证据已刷新。本轮未改动 M3-4 的迁移、回滚和只读断言；新增的 `registry/session-creations` 为当前版本的共享日志，旧版本忽略该键，迁移/回滚路径保持不变。

## 后续复跑（2027-01-01，SLA 二次升级工作区改动期间）

在 SLA 二次升级工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-01T13:31:31Z`）：**29/29 检查通过**，无 pageerror/console error，三张诊断页截图与证据已刷新。本轮新增的 `policy.sla.escalationMs` 在旧 v2 聚合中不存在；当前版本通过可选不变量与 `slaPolicyOf` 默认值加载并完成 v2→v3 迁移、回滚、旧版本继续写入、再次升级与 v4 只读检查，迁移/回滚断言保持不变。

## 后续复跑（2027-01-02，claim 分派模式工作区改动期间）

在 claim 分派模式工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T01:58:24Z`）：**29/29 检查通过**，无 pageerror/console error，三张诊断页截图与证据已刷新。新增的 `policy.assignment.claimTimeoutMs` 在旧 v2 策略中不存在；当前版本通过可选不变量与 `assignmentPolicyOf` 回退默认值。M3-4 的“升级后项目状态保持不变”比较把新增可选字段的默认值规范化后比较，迁移/回滚断言保持不变。

## 后续复跑（2027-01-02，会话策略补齐工作区改动期间）

在会话策略补齐工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T02:16:13Z`）：**29/29 检查通过**，无 pageerror/console error，三张诊断页截图与证据已刷新。`policy.sessions.agentPreset` 是可选字段，旧 v2 策略中不存在，当前版本经 `sessionPolicyOf` 回退为 null；`phase` 也是工作项可选字段，旧工作项保持无阶段并沿用运行边界回退。M3-4 的迁移/回滚与状态保持断言保持不变。

## 后续复跑（2027-01-02，“全部项目”工作台补齐工作区改动期间）

在“全部项目”工作台补齐工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T02:30:37Z`–`2027-01-02T02:31:42Z`）：**29/29 检查通过**，无 pageerror、无 console error，三张诊断页截图与证据已刷新。本轮改动集中在全部项目聚合读取与工作台界面，不涉及迁移、回滚与只读逻辑；迁移/回滚/旧版本写入/再次升级/v4 只读断言保持不变。本轮 `pnpm test` 为 223 项通过。

## 后续复跑（2027-01-02，自动引擎持久化小时统计工作区改动期间）

在自动引擎持久化小时统计工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T02:39:42Z`–`2027-01-02T02:40:16Z`）：**29/29 检查通过**，无 pageerror、无 console error，三张诊断页截图与证据已刷新。本轮新增的 `snapshot.autoEngine` 是可选投影字段，旧 v2/v3 数据与旧快照缺少该字段时仍能通过不变量、升级、回滚、旧版本写入、再次升级与 v4 只读检查；迁移/回滚断言保持不变。本轮 `pnpm test` 为 226 项通过。

## 后续复跑（2027-01-02，工作项详情与目标流程体验工作区改动期间）

在工作项详情与目标流程体验工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T02:54:57Z`–`2027-01-02T02:56:02Z`）：**29/29 检查通过**，无 pageerror、无 console error，三张诊断页截图与证据已刷新。本轮改动只涉及工作台页面、目标流程、工作项详情与面板内 URL 哈希，不涉及聚合数据版本、迁移或回滚逻辑；迁移/回滚/旧版本写入/再次升级/v4 只读断言保持不变。本轮 `pnpm test` 为 226 项通过。

## 后续复跑（2027-01-02，约束能力补齐工作区改动期间）

在约束能力补齐工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T03:14:32Z`–`2027-01-02T03:15:38Z`）：**29/29 检查通过**，无 pageerror、无 console error，三张诊断页截图与证据已刷新。本轮改动涉及约束作用域匹配、工作项可选 `paths`/`actions`、`taskType` 自动推断与 `docRef` 校验，不涉及聚合数据版本、迁移或回滚逻辑；工作项新增字段为可选，旧 v2/v3 数据与旧快照仍通过不变量、升级、回滚、旧版本写入、再次升级与 v4 只读检查。本轮 `pnpm test` 为 233 项通过。

## 后续复跑（2027-01-02，移动端详情抽屉与会话工作视图自动刷新工作区改动期间）

在移动端详情抽屉与会话工作视图自动刷新工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T03:45:31Z`–`2027-01-02T03:46:36Z`）：**29/29 检查通过**，无 pageerror、无 console error，三张诊断页截图与证据已刷新。本轮仅修改 `client.js` 的移动端抽屉与工作视图自动刷新，不涉及聚合数据版本、迁移或回滚逻辑；迁移/回滚/旧版本写入/再次升级/v4 只读断言保持不变。本轮 `pnpm test` 为 233 项通过。

## 后续复跑（2027-01-02，保留与维护工作区改动期间）

在保留与维护（任务 12）工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs --keep`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T03:57:48Z`–`2027-01-02T03:58:53Z`）：**29/29 检查通过**，无 pageerror、无 console error，诊断页截图与证据已刷新。本轮只修改后端保留/维护（后台保留 worker、操作回执裁剪、`diagnostics.reconcile` 查询 DSH 回执、`readModel` 元数据）与诊断页维护文案，不涉及聚合数据版本、迁移或回滚逻辑；迁移/回滚/旧版本写入/再次升级/v4 只读断言保持不变。本轮 `pnpm test` 为 238 项通过。


## 后续复跑（2027-01-02，可观测性与通知工作区改动期间）

在可观测性与通知（任务 13）工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs --keep`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T04:19:10Z`–`2027-01-02T04:20:16Z`）：**29/29 检查通过**，无 pageerror、无 console error。本轮修改运行指标持久化、全局限流、日志轮转、通知重试/路由与诊断页指标/桌面通知开关；迁移/回滚/旧版本写入/再次升级/v4 只读断言保持不变。为消除重启后启动 `timer.reconciled` 审计事件与 owner 写入的 `stale_revision` 竞态，回滚后旧版本写入与再次升级后的新版本写入改为用同 `operationId` 在 `stale_revision` 时读取最新 revision 自动重试（与面板行为一致），仍校验写入推进 revision、v2 目标保留与新版本事件 `schemaVersion=1`。本轮 `pnpm test` 为 246 项通过。

## 后续复跑（2027-01-02，规模与项目生命周期工作区改动期间）

在规模与项目生命周期（任务 14）工作区改动期间再次运行 `node tests-e2e/m3-4/run.mjs --keep`（隔离 profile `next-m34`、旧插件 commit `c2b52a9`、当前工作树，证据生成于 `2027-01-02T04:37:27Z`–`2027-01-02T04:38:33Z`）：**29/29 检查通过**，无 pageerror、无 console error。迁移/回滚/旧版本写入/再次升级/v4 只读断言保持不变；本轮将插件内回滚允许的尾部事件从仅 `timer.reconciled` 扩展为 `timer.reconciled` 与 `budget.sampled`（`SAFE_POST_MIGRATION_EVENT_TYPES`），`tests/migration.test.mjs` 新增允许预算采样与其它业务提交含 `project.resumed` 阻断回滚的用例；项目重命名提交的 `project.updated` 与删除项目移除迁移记录/备份已在 [DATA-VERSIONING.md](DATA-VERSIONING.md) 说明。`tests/http.test.mjs` 新增项目重命名/删除路由与 404/409/400 映射；本轮 `pnpm test` 为 254 项通过。
