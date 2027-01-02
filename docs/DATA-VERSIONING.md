# 数据版本、迁移与回滚规范（M3-4）

本规范适用于 `dsh-session-matrix-next` 在同一个 `DSH_HOME` 下的持久数据。插件不修改 DSH 的会话文件，也不读取旧会话矩阵插件的数据；备份和回滚以 DSH 存储域为单位进行。

## 1. 数据分层与版本

| 数据层 | 位置 | 当前版本 | 兼容读取 | 版本高于当前时 |
|---|---|---|---|---|
| 旧目标/任务状态 | 存储域 `dsh_session_matrix_next`，表 `state`，键 `current` | `schemaVersion: 1` | v1 | 只读加载已有目标/任务；写入返回 `schema_too_new`（HTTP 409） |
| 项目聚合 | 存储域 `dsh_session_matrix_next_core`，表 `projects`，键 `project/<projectId>` | 聚合 `schemaVersion: 3`、`eventSchemaVersion: 1` | 聚合 v1/v2/v3；事件缺失 `schemaVersion` 视为 v1 | 只读加载已物化快照，所有写入返回 `schema_too_new`（HTTP 409） |
| 事件信封 | 项目聚合 `events[]` | `schemaVersion: 1` | 缺失字段的旧事件仍可重放 | 聚合版本通常同时更高；无法按当前 schema 重放时拒绝写入，不做猜测 |
| 投影快照 | 项目聚合 `snapshot` | `schemaVersion: 1` | 由事件重放校验 | 只读模式不重放/不校验未来投影 |
| 迁移记录 | 表 `projects` 的 `data-migration/<projectId>` | 格式 `smn-data-migration/1` | 当前版本 | 忽略未知格式不参与写入判断 |
| 迁移前备份 | 表 `projects` 的 `data-migration-backup/<projectId>` | 格式 `smn-migration-backup/1` | 当前版本 | 不自动读取 |
| 项目注册表（M3-5） | 表 `projects` 的 `registry/projects` | 格式 `smn-project-registry/1`，schemaVersion 1 | 当前版本；缺失时首次启动创建并纳管默认项目 | 启动失败（`schema_too_new`），不自动覆盖 |
| 会话绑定目录（M3-5） | 表 `projects` 的 `registry/session-bindings` | 格式 `smn-session-directory/1`，schemaVersion 1 | 当前版本；启动时从各项目席位重建 | 启动失败（`schema_too_new`），不自动覆盖 |
| 会话创建日志（后续 P0 任务 2） | 表 `projects` 的 `registry/session-creations` | 格式 `smn-session-creations/1`，schemaVersion 1 | 当前版本；缺失时初始化为空日志；启动时清理未提交的创建意图 | 启动失败（`schema_too_new`），不自动覆盖 |

### 聚合 v1 → v2 → v3

- v1 → v2（M3-1）：补齐保留与基线字段（`baseSeq`、`baseSnapshot`、`baseSnapshotHash`、`compaction`、`retentionSummary`、`readModel`）；旧事件从空状态重放。
- v2 → v3（M3-4）：记录 `eventSchemaVersion: 1`，从 M3-4 起新写入事件带 `schemaVersion: 1`。旧事件不重写，缺失 `schemaVersion` 仍表示 v1；重放结果、策略、暂停状态、工作项、异常、活动运行和 Outbox/Timer 保持不变。
- v3 是当前写入格式。读取 v1/v2 时先校验并迁移；读取版本号大于 `AGGREGATE_SCHEMA_VERSION` 的聚合时进入只读，不静默降级。

### 旧目标/任务状态

该存储域继续使用 `schemaVersion: 1`，本轮不改变其字段，也不自动迁移到项目聚合。遇到更高版本时只读展示已有目标/任务，拒绝 `POST /goals`、`POST /tasks`、`POST /tasks/status` 以及任何 `StateStore` 写入。

### 多项目辅助索引与席位创建日志

- `registry/projects`：项目 ID、名称、项目目录、创建/更新时间；首次 M3-5 启动时创建并纳管默认项目，通过 `POST /session-matrix-next/api/projects` 创建新项目。项目聚合仍是项目状态的唯一事实来源。
- `registry/session-bindings`：`sessionId → { status: bound|conflict, projectId, seatId, updatedAt }`。启动时从各项目实际绑定席位重建；`seat.bind` 由 `ProjectHub` 单写者绑定队列先查目录、再向项目 Actor 提交、成功后写目录。崩溃窗口由下次启动重建修复；本版不持久化预留状态。发现同一会话出现在多个项目时标记 `conflict` 并拒绝该会话的新绑定/工具调用。
- `registry/session-creations`：`operationId → { projectId, operationType, origin, seatId, sessionId, requestKey, createdAt, cleanupFailedAt? }`。`seat.create`/`seat.rotate` 在调用 DSH 创建会话前写入意图，成功后删除；启动时对账，未提交意图对应的会话被归档（DSH 无删除 API），已提交操作则保留其会话。记录缺失时不能自动清理历史孤儿，但不影响正常席位绑定；崩溃后启动对账会再次尝试归档并删除日志。
- 这些键不改变项目聚合 v3；旧版本插件会忽略它们。目录缺失时不会丢失席位（从聚合重建）；创建日志缺失不影响会话数据，只影响孤儿清理的自动恢复能力。
- **限制：** 三个键目前只在格式为当前版本时打开；遇到更高 `schemaVersion` 或未知 `format` 会 fail-fast（`schema_too_new`），未实现聚合那样的只读加载，也不参与 `data.rollback`。恢复方式仍是按备份回退整个核心存储域。

## 2. 启动迁移流程

迁移必须在接受命令之前完成，由 `CommitStore.open()` 执行：

1. 读取 `project/<projectId>` 原始聚合；若不存在则以空聚合启动。
2. 若 `schemaVersion > AGGREGATE_SCHEMA_VERSION`：构建只读视图（要求存在可读的 `snapshot`），记录 `storedAggregateVersion`，所有写入口拒绝写入。
3. 若 `schemaVersion < AGGREGATE_SCHEMA_VERSION`：先用当前 domain reducer 校验并恢复出 v3 聚合，再依次：
   1. 写入迁移前备份 `data-migration-backup/<projectId>`（原样保存旧记录，含 sha256 摘要与字节数）；
   2. 写入状态为 `in_progress` 的迁移记录（含 `fromVersion`、`toVersion`、步骤、源 revision/lastSeq、备份摘要、插件版本）；
   3. 把 v3 聚合写入 `project/<projectId>`；
   4. 把迁移记录更新为 `complete`（`toCommitSeq`/`toLastSeq` 为迁移后水位）。
4. 任一步失败都向上抛出，不加载部分写入的数据；下一次启动会从原始记录重试。若已写入 v3 聚合但记录仍为 `in_progress`，下一次启动会补全为 `complete`。
5. 迁移记录和备份写入失败时不会先改写当前聚合；v3 自身不会重复迁移。

迁移时 `pluginVersion` 写入记录用于审计；迁移不重置策略、暂停状态、运行、异常、Outbox 或 Timer。旧事件不因迁移而增删字段。

## 3. 只读降级

- 触发条件：聚合 `schemaVersion > 3`，或旧目标/任务状态 `schemaVersion > 1`。
- 写入错误：`schema_too_new`，HTTP 409；消息会给出存储版本、当前支持版本与“只读模式”。
- 读取能力：聚合只读视图直接暴露未来版本已保存的 `snapshot`，并提供轻量聚合外壳（事件、Outbox、Timer、保留摘要、读模型）供 bootstrap、诊断、工作台与会话视图读取；不执行未来事件重放、不校验未来投影不变量、不运行维护操作。
- 后台行为：`CoreService.isReadOnly()` 为真时，TimerManager、BudgetManager、OutboxWorker 直接在 tick 层跳过，不再反复尝试被拒绝的写入。
- 回滚后的同进程状态：`data.rollback` 成功后当前进程同样进入只读（`readOnlyReason: rolled_back`），写入返回 `read_only`（HTTP 409）；需要切换到上一版本插件后重启，或明确接受重新迁移。

**限制：** 若未来版本删除了可读的 `snapshot` 或改变其结构，只读视图无法保证可读；此时会以 `schema_too_new` 拒绝启动，需要匹配版本插件或恢复备份。

## 4. 备份与回滚规范

### 4.1 自动迁移备份

- 每次从 v1/v2 迁移到 v3 前，自动保存该项目的完整旧聚合到 `data-migration-backup/<projectId>`；同一项目再次迁移（例如回滚后重新升级）会覆盖上一次迁移备份。
- 备份仅在同一个核心存储域内，不是 `DSH_HOME` 级完整备份；不包含会话文件、旧目标/任务状态或其它插件数据。
- 回滚前必须校验备份摘要；摘要不匹配或备份缺失时拒绝回滚。

### 4.2 插件内回滚（`data.rollback`）

适用范围：

- 迁移记录为 `complete`，且备份存在、摘要匹配；
- 当前聚合仍为迁移后的 v3；
- 迁移后**没有业务提交**。仅允许两类后台/审计尾部事件：启动时 `TimerManager` 产生的 `timer.reconciled`（不改变 domain 状态）与 `BudgetManager` 产生的 `budget.sampled`（只记录 Token 采样用量）；
- Outbox 与 Timer 集合仍与迁移时摘要一致，且迁移后没有发生事件压缩（`baseSeq` 未越过迁移水位）。

操作入口：现有“设置 → 诊断”页“维护操作”卡片中的“回滚迁移”（仅当 `dataVersion.rollback.available` 时出现），或 owner 维护命令：

```json
{
  "type": "data.rollback",
  "operationId": "manual-rollback-1",
  "expectedRevision": 8,
  "payload": {}
}
```

结果：把 `project/<projectId>` 写回原始 v2 记录，迁移记录标记为 `rolled_back`，当前进程进入只读并向 owner 显示回滚结果。

注意：

- 回滚后若继续用当前版本重启，当前版本会把它当作 v2 重新迁移一次，并生成新的迁移备份；因此要真正退回上一版本，应在回滚后停止 DSH、切换上一版本插件，再启动。
- 迁移后若已有其它业务提交（例如 `policy.update`、`workItem.*`、项目重命名产生的 `project.updated`、`project.pause`/`project.resume`）、Outbox 更新、Timer 变化或事件压缩，插件内回滚会拒绝（`rollback_unavailable`），应改用 DSH_HOME 备份恢复流程。
- 删除项目会移除 `data-migration/<projectId>` 与 `data-migration-backup/<projectId>`，删除后的项目不存在迁移备份与回滚入口；删除前如需保留迁移证据，应先外部备份核心存储域。
- 允许的 `budget.sampled` 尾部事件会在回滚恢复旧聚合时被丢弃（Token 采样用量回到迁移前值）；预算已在此后触发暂停或其它业务变化时不会命中该条件，仍会拒绝回滚。
- 当前进程处于只读（`rolled_back`）时，其它维护操作与写入都会被拒绝。

### 4.3 插件外回滚（已发生新提交或需要回退插件版本）

1. 停止 DSH。
2. 保留现场：备份 `DSH_HOME/sessions` 与 `DSH_HOME/storages`（尤其是 `storages/dsh_session_matrix_next_core.json`）。
3. 若仅有迁移问题且迁移后尚无新提交，可从 `data-migration-backup/<projectId>` 复制备份值回 `project/<projectId>`；否则从升级前的 `DSH_HOME` 备份恢复 storages。
4. 把插件安装/链接切换回上一版本并重启 DSH。
5. 验证恢复后的 `schemaVersion`、revision、策略、暂停、工作项与异常；确认正常后再接受新写入。

上一版本插件（例如 c2b52a9）没有未来版本只读守卫；若直接把 v3 数据交给它，会在加载时失败而不是进入只读。因此**降级前必须先恢复 v2 记录**。M3-4 及之后的插件对更高版本数据提供只读降级，但写入会被拒绝而不是覆盖。

## 5. 升级与回滚检查清单

升级前：

- 暂停/确认在途工作；建议对 `DSH_HOME/sessions` 与 `DSH_HOME/storages` 做完整备份；
- 记录当前插件版本/commit、项目 revision 与 lastSeq、策略/暂停状态。

升级后：

- 调用 `GET /session-matrix-next/api/core/diagnostics`，检查 `dataVersion`：
  - `aggregateSchemaVersion: 3`、`storedAggregateVersion: 3`、`mode: "read_write"`；
  - `migration.status: "complete"`、`fromVersion`/`toVersion` 与步骤符合预期；
  - `backupAvailable: true`；`rollback.available` 可判断是否仍可插件内回滚。
- 核对 revision/lastSeq 不倒退（启动定时器对账可能追加一条 `timer.reconciled`，所以 revision 可能 +1）、策略、暂停、工作项、异常和活动运行未丢失。
- 旧目标/任务数据由 `GET /session-matrix-next/api/bootstrap` 的 `dataVersion` 与 `state` 检查。
- 观察到 `mode: "read_only"` 或写入 409 时，不要重复尝试写入或手工删除迁移记录；按第 4 节处理。

## 6. 相关实现与证据

- 版本常量：`host/infra/data-version.js`
- 迁移/备份/记录工具：`host/infra/data-migrations.js`
- 聚合加载、迁移、只读与回滚：`host/infra/commit-store.js`
- 旧目标/任务只读守卫：`host/state.js`
- 维护命令与后台只读跳过：`host/core-service.js`、`host/application/actor.js`、`host/application/timer-manager.js`、`host/application/budget-manager.js`、`host/application/outbox-worker.js`
- 诊断页数据版本与回滚入口：`client.js`（既有“设置 → 诊断 → 维护操作”卡片内，无新页面）
- 单测：`tests/migration.test.mjs`、`tests/http.test.mjs`
- 真实 DSH 演练：`tests-e2e/m3-4/run.mjs`、`tests-e2e/m3-4/README.md`、`tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json`
- 验证记录：`docs/VERIFICATION-M3-4.md`
