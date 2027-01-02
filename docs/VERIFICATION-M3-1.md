# M3-1 事件压缩、保留与读模型重建验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2027-01-01T05:29:42Z`，完成于 `2027-01-01T05:30:22Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless。<br>
范围：项目事件日志的保留策略与压缩快照、从事件重建派生读模型、诊断维护命令，以及按 `原型图-v6` 对齐的设置页（策略与自动化、项目规约、诊断）。Host 领域状态机与 DSH 会话日志未被改写。

## 实现范围

### 保留策略与压缩

- 策略新增 `retention: { eventMaxAgeDays, eventMaxEvents }`，默认 **30 天 / 20000 条**；`0` 关闭对应条件；校验范围 `0–3650` 天与 `0–1000000` 条。旧聚合重放时自动补齐默认值，`policy.update` 支持部分嵌套更新。
- 项目聚合升级为 schemaVersion 2：新增 `baseSeq`、`baseSnapshot`、`baseSnapshotHash`（sha256）、`compaction`、`retentionSummary` 与 `readModel`；旧 schemaVersion 1 聚合仍可读取，并在下一次写入时升级。
- 事件前缀满足年龄或数量条件时，自动在**同一次原子写入**中折叠为基线快照 + 摘要；`retention.refresh` 可按当前策略立即执行。摘要包含触发原因、压缩区间、丢弃事件数、按事件类型计数与策略快照；累计摘要保留压缩次数、累计事件数与类型计数。
- 压缩边界不会拆分单个命令的事件批次；保留事件从 `baseSeq + 1` 连续排列。操作回执保留用于命令幂等，允许引用已压缩事件；恢复时校验基线快照序号、不变量与摘要。
- 未到提交或手动刷新时，不运行后台保留定时器；空闲项目的年龄压缩在下次提交或 owner 刷新时触发。（任务 12 已补齐：每个项目运行时新增后台保留 worker，默认每 60 秒评估一次；见 [VERIFICATION-RETENTION-MAINTENANCE.md](VERIFICATION-RETENTION-MAINTENANCE.md)。）

### 读模型重建与对账

- `diagnostics.rebuild`：从基线快照 + 保留事件重放，校验项目不变量，写回投影并记录 `readModel`（时间、`baseSeq`、重放事件数、摘要、是否纠正）；不追加事件。
- `diagnostics.reconcile`：只处理 `run.deliver` Outbox 记录：终态运行标记完成/失败，缺失运行或工作项标记失败，过期 `inflight` 租约重新排队；不提示会话、不改事件日志。
- 三个维护命令 `diagnostics.reconcile`、`diagnostics.rebuild`、`retention.refresh` 通过 owner-only 的 `/core/commands` 调用，要求 `operationId`、`expectedRevision`、空 `payload`；校验失败/版本冲突分别返回 400/409。它们不写事件、不占用 operationId 幂等记录，重复执行自然幂等。
- `/core/diagnostics` 新增 `events.total`（保留 + 已压缩）、`retained`、`compacted`、`baseSeq`、`compactions`、`lastCompactedAt`、`compactedByType`，以及顶层 `retention`（策略与最近压缩）与 `readModel`；时间线只展示保留事件，并提示更早事件已压缩。

### 设置页与诊断页（按原型对齐）

- 顶部页签由“工作台 / 目标与任务”扩充为“工作台 / 目标与任务 / 设置”，页签指示器按 3 个页签等分。
- 设置页按 `原型图-v6` 重构：桌面为 188px 左侧分类导航（策略与自动化 / 项目规约 / 诊断）+ 右侧内容，≤900px 隐藏左侧导航并改用顶部分段；分类状态用 `aria-current="page"`（桌面）与 `role="tab"` / `aria-selected`（移动分段）。
- 策略、预算、项目规约与诊断从工作台迁出到设置页的对应分类；工作台桌面不再内嵌“策略与规约”，移动工作台由三视图（工作台 / 目标与团队 / 策略与规约）收敛为两个视图（工作台 / 目标与团队）。
- 策略表单新增“事件保留”分组：事件最长保留（天）与事件数量上限（条），默认 `30 / 20000`，随“保存策略”一起提交；保存提示改为“策略变更只影响之后的调度与保留处理”。
- 诊断页改为原型布局：页头“诊断”+ 说明 + “只读”徽标；5 张摘要卡（项目 revision、调度状态、Outbox、定时器、事件保留，各带彩色分类圆点与说明）；下方“最近错误”与“维护操作”两张卡（维护项含标题、说明与行内“执行”按钮，二次确认内联展示）；底部“事件时间线”卡保留工作项筛选、刷新与压缩说明。
- 颜色使用 DSH state token（`--dsw-alias-state-business-primary`、`success-primary`、`done-primary`、`warn-primary`、`error-primary`）绘制分类圆点；新增 5 个 16px 线性 SVG 图标（sliders、shield、pulse、shieldAlert、refresh）；保留字段与维护按钮沿用 12px 最小字号与 44px 移动触控目标。

## 真实 DSH 验证

隔离 profile `next-m31`、2 个真实 DSH 会话、本地脚本化模型与临时探针；初始种子为 1 个目标、2 个席位、3 个工作项，事件日志 46 条，6 个 `run.deliver` Outbox 记录均已 `done`。共 **32 项检查全部通过**。

### 采集结果

| 阶段 | revision | lastSeq | 事件（总/保留/压缩） | baseSeq | 压缩次数 | 数据 |
|---|---|---|---|---|---|---|
| 初始 | 34 | 46 | 46 / 46 / 0 | 0 | 0 | 1 目标、2 席位、3 工作项 |
| UI 保存保留策略 0 天 / 6 条后 | 35 | 47 | 47 / 6 / 41 | 41 | 1 | 1 目标、2 席位、3 工作项 |
| 重启 #1 后 | 37 | 49 | 49 / 6 / 43 | 43 | 3 | 数据与重建元数据保持；启动对账追加了 2 条事件 |
| 重启后新增工作项 | 47 | 63 | 63 / 6 / 57 | 57 | 12 | 4 工作项 |
| 重启 #2 后 | 49 | 65 | 65 / 6 / 59 | 59 | 14 | 4 工作项、2 席位、1 目标 |

### 主要断言

- 初始策略为默认 `30 天 / 20000 条`，诊断处于 `full` 模式；UI 呈现相同的两个保留字段。
- 顶部为“工作台 / 目标与任务 / 设置”三个页签；工作台 DOM 中不再有 `.smn-wb-settings` 或折叠诊断。设置页左侧 3 个分类依次为策略与自动化、项目规约、诊断，默认显示策略与自动化，其余两个视图以 `hidden` 保留状态。
- 诊断页呈现 5 张摘要卡、“最近错误”“维护操作”“事件时间线”三张卡；无错误时显示“没有记录到错误”；3 个维护按钮文本均为“执行”，`aria-label` 为“执行：对账在途投递 / 重建读模型 / 刷新保留策略”。
- 通过 UI 将保留策略改为 `0 天 / 6 条` 并保存：策略变更提交时自动压缩 41 条事件，`baseSeq = 41`、保留 6 条、摘要含按类型计数；目标、席位、工作项与 Outbox 均未丢失。
- 诊断页“事件保留”卡显示 `6` 与“保留年龄不限 · 上限 6 条”，时间线说明“更早的 41 条事件已压缩到基线快照 #41”，维护卡底部显示“保留策略：事件 0 天 / 6 条 · 已压缩 41 条（1 次）”。
- 维护操作：`重建读模型` 返回“读模型已重建：重放 6 条事件，投影一致。”，记录 `readModel.lastRebuiltAt = 2027-01-01T05:29:51.914Z`、摘要 `sha256:01deed25…`，不新增事件；`刷新保留策略` 返回“保留策略已刷新：6 条事件均保留。”且不改变基线；`对账在途投递` 返回“投递对账完成：检查 6 项。”且 6 个投递保持 `done`。
- 390px 下设置页隐藏左侧导航，显示 3 个高度 44px 的顶部分段；策略与自动化视图的保留字段值为 `0 / 6`，页面无横向溢出；诊断维护按钮高度均 ≥ 44px；移动工作台仅剩“工作台 / 目标与团队”两个视图且不含设置区块。
- 未认证的维护命令 POST 返回 `401`。
- 重启 #1：从基线快照 + 6 条保留事件恢复 1 个目标、2 个席位、3 个工作项、已完成 Outbox 与 `readModel` 元数据；启动对账使事件继续前进并再次压缩，保留数与策略保持有界（6 条、6 条上限）。证据中的 revision/lastSeq 因此在重启后从 35/47 增至 37/49，这是启动对账事件而不是状态丢失。
- 重启后新增工作项成功（4 个工作项），事件继续基于 `baseSeq` 追加并自动压缩到 6 条保留。
- 重启 #2：revision 49、lastSeq 65、4 个工作项，保留 6 条 / 压缩 59 条；恢复后进入设置的诊断分类，仍显示压缩状态与“保留策略：事件 0 天 / 6 条”。
- 前后浏览器页面均无 pageerror 或 console error。

### Host 测试

`pnpm test` 共 **144 项通过**（新增 `tests/retention.test.mjs` 6 项：策略默认值与校验、按数量自动压缩与操作边界、按年龄压缩与空日志后继续写入、旧 v1 聚合兼容、读模型重建、owner 维护命令；HTTP 测试补充维护命令转发断言）；`pnpm run check` 通过。

## 截图

- [设置页策略与自动化分类（1440）](settings-m3-1-strategy.png)
- [设置页事件保留字段与保存结果（1440）](settings-m3-1-retention.png)
- [设置页诊断分类：5 张摘要卡与双卡（1440）](settings-m3-1-diagnostics.png)
- [维护操作结果（1440）](settings-m3-1-maintenance.png)
- [390px 设置页策略与自动化分类](settings-m3-1-mobile-strategy.png)
- [390px 设置页诊断维护操作](settings-m3-1-mobile.png)
- [重启后诊断仍显示压缩状态（1440）](settings-m3-1-after-restart.png)

## 边界

- 压缩只涉及插件事件日志；DSH 会话日志仍由 DSH 管理，不复制、不压缩。
- 单个命令批次不会被拆分；若候选边界落在批次内部，压缩会退到批次之前，因此保留事件数可能略高于 `eventMaxEvents`（本次实测保持 6 条）。保留事件数只在有上限时尽量收敛，不会因操作边界而丢失状态。
- 操作回执（operation receipts）在 M3-1 仍完整保留以保证幂等，并可引用已压缩事件；操作记录本身的长期裁剪不在 M3-1 范围。（任务 12 已补齐：按 30 天 / 2000 条窗口裁剪，`seat.create`/`seat.rotate` 始终保留；见 [VERIFICATION-RETENTION-MAINTENANCE.md](VERIFICATION-RETENTION-MAINTENANCE.md)。）
- 维护命令不是事件溯源命令：不产生事件、不占用 operationId 幂等记录，依赖 `expectedRevision` 与自然幂等；`diagnostics.reconcile` 不代替 Outbox Worker 的会话回执核对，只处理终态/缺失运行与过期租约。
- 年龄压缩在提交或手动刷新时评估，没有后台周期任务；空闲项目超过保留期的事件会在下一次提交/刷新处理。（任务 12 已补齐后台保留 worker；只读项目跳过，无变更不写盘。）
- `readModel` 记录的是最近一次重建时的 `baseSeq` 与事件数；之后基线继续前进时，该历史记录不会自动改写，恢复时仍总是从当前基线与保留事件重建投影。
- 真实 DSH 验证使用本地脚本化模型与临时探针；脚本化模型只用于会话预热与工作单投递后的状态推进，没有调用外部模型供应商。本轮未重跑 M1-8 崩溃恢复与 M2 各完整套件。
- 本轮原型对齐只覆盖 `原型图-v6` 的设置页与诊断页：当时未新增原型中的“团队”一级页签，未把“目标与任务”改成原型的目标页，也未把工作台整体重做成 v3/v4 原型的仪表盘（这些已在 2027-01-01 的 v3–v6 原型对齐补充中补齐，见 [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)）；策略页的“事件保留”字段是 M3-1 为可配置性新增的，原型策略页没有该字段。
- 诊断页“对账在途投递”说明以本次实现为准：结算终态投递并重新排队过期租约，不查询 DSH 会话、不补记会话回执；原型文案中的“补记回执”未实现。（任务 12 已补齐：对账会查询 DSH 会话回执并通过 `run.delivered` 补记投递，不重新提示会话；M3-1 当时的 32 项历史验证结果保持原样。）
- 未创建新 Release；最新公开 Release 仍为 v0.1.1。

## 文件

- [host/infra/retention.js](../host/infra/retention.js)
- [host/infra/commit-store.js](../host/infra/commit-store.js)
- [host/application/maintenance.js](../host/application/maintenance.js)
- [host/application/actor.js](../host/application/actor.js)
- [host/application/diagnostics.js](../host/application/diagnostics.js)
- [host/core-service.js](../host/core-service.js)
- [host/domain/model.js](../host/domain/model.js)
- [client.js](../client.js)
- [tests/retention.test.mjs](../tests/retention.test.mjs)
- [docs/UI-MOTION.md](UI-MOTION.md)
- [docs/ROADMAP.md](ROADMAP.md)
- [docs/DETAIL.md](DETAIL.md)


## 后续变更（任务 12）

任务 12（2027-01-02）补齐了本记录中的两项历史限制：每个项目运行时新增后台保留 worker（默认 60 秒，`SMN_RETENTION_INTERVAL_MS` 可调，只读跳过），以及操作回执按 30 天 / 2000 条窗口裁剪（`seat.create`/`seat.rotate` 始终保留）；`diagnostics.reconcile` 在本地终态/租约对账后查询 DSH 会话回执并补记 `run.delivered`，`readModel` 基线元数据（`baseSeq`/`eventsReplayed`/`digest`/`updatedAt`）随压缩与裁剪刷新，诊断页显示回执核对与裁剪计数。实现、测试与限制见 [VERIFICATION-RETENTION-MAINTENANCE.md](VERIFICATION-RETENTION-MAINTENANCE.md)。
