# M1-1 目标/计划提交与 schema 校验验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：`plan.submit` 应用命令、`plan.accepted` 领域事件、计划 schema/DAG/角色/上限校验、失败原因返回、幂等与真实 DSH Owner API。

## 实现范围

- `plan.submit` 是 owner-only 应用命令，产生单个 `plan.accepted` 事件；一个事件批次同时写入 1 条计划记录与 N 条工作项。沿用现有 ProjectActor 的单写者邮箱、提交批次、`operationId` 幂等与 revision 校验。
- Host 始终生成 `planId` 和每项的 `workItemId`；输入中的同名字段会被覆盖，Agent/调用方不能指定实体 ID。
- 计划项通过必填 `key` 在计划内引用依赖；结果返回 `items: [{ key, workItemId }]`，依赖在工作项中解析为实际 `workItemId`。依赖也可以引用已存在的工作项 ID。
- M1-1 初次实现时角色存在性按“至少一个已绑定席位拥有该角色”判定；M1-2 已改为项目角色-能力目录，并新增 `requiredCapabilities` 与自动分派，见 [VERIFICATION-M1-2.md](VERIFICATION-M1-2.md)。
- 依赖全部指向已存在且 `done` 的工作项时，新工作项初始为 `ready` 且等待分派；包含新计划项或未完成依赖时初始为 `open` 且等待依赖。
- 失败计划抛出 `invalid_plan`，携带 `details.issues`（`path`、`code`、`message`，依赖环另含 `cycle`）。失败不修改投影、不写入事件、不消耗 `operationId`，`planId` 与 `workItemId` 不占用。
- HTTP 将 `invalid_plan` 映射为 400，并保留 `error.details.issues`。
- M1-1 当时未实现协调者计划 Run、`matrix_plan` Agent 工具、自动分派、Outbox 效果、自动解锁或计划提交 UI；自动分派已由 M1-2 完成，其余属于后续 M1 任务。

## 计划 schema 与限制

顶层字段仅允许：`planId`、`objectiveId`、`items`。  
计划项字段仅允许：`key`、`workItemId`、`title`、`brief`、`acceptanceCriteria`、`requiredRole`、`dependencies`、`risk`。

| 字段 | 规则 |
|------|------|
| `planId` | 事件内必填且不重复；应用命令由 Host 生成 |
| `objectiveId` | 必填，必须指向当前项目已存在的目标 |
| `items` | 1–20 项，每项必须是对象 |
| `key` | 必填，计划内唯一，不超过 80 字符，不能与已有工作项 ID 冲突，也不能与其他计划项的生成 ID 冲突 |
| `workItemId` | 事件内必填、计划内唯一且不与已有工作项冲突；应用命令由 Host 生成 |
| `title` | 必填，不超过 160 字符 |
| `brief` | 可省略，默认空字符串，不超过 4000 字符 |
| `acceptanceCriteria` | 1–10 条非空且不重复的字符串，每条不超过 500 字符 |
| `requiredRole` | 可省略/null；非空时不超过 80 字符。M1-1 当时检查已绑定席位的角色并集；M1-2 起改为项目角色目录中的角色，并须与能力要求组合可满足 |
| `dependencies` | 可省略，最多 20 条；可引用计划内 `key` 或已有工作项 ID；未知依赖、自依赖、重复依赖与环均拒绝 |
| `risk` | 可省略，默认 `medium`；仅允许 `low`、`medium`、`high` |

M1-2 扩展：计划项还可携带 `requiredCapabilities`（最多 10 条，去重且名称不超过 80 字符），必须存在于项目角色目录，并与 `requiredRole` 一起可由某个角色满足；执行类工作项还隐含要求 `execute` 能力，无法满足时计划会被拒绝。详见 [VERIFICATION-M1-2.md](VERIFICATION-M1-2.md)。

额外拒绝未知字段、非法类型、保留对象键（`__proto__`、`prototype`、`constructor`）与重复计划 ID。计划条目与生成的工作项 ID 使用自有属性检查，避免坏计划沿原型链引用不存在的工作项或污染状态。

## 自动化测试

`pnpm test` 共 49 项通过，0 失败；`pnpm run check` 通过。

新增覆盖：

- `tests/domain.test.mjs`：有效计划创建多条工作项、key→workItemId 依赖解析、已有完成/未完成依赖的就绪判定、计划记录、事件重放一致；空/超量、未知字段、目标不存在、缺关键字段、重复 key/ID、既有 ID 冲突、角色不存在、非法风险、字符/数量上限、非数组依赖、未知/自/重复/环依赖、保留键均返回 `invalid_plan` 且投影不变；依赖环附带 `cycle`。
- `tests/actor.test.mjs`：坏计划不写入、不消耗 `operationId`；用同一操作和修正后的计划成功；输入中的 `planId`/`workItemId` 被 Host 生成值覆盖；相同有效计划重试返回 `replayed: true`，不重复写入计划或工作项。
- `tests/core-service.test.mjs`：通过 owner 白名单与 CoreService 提交坏计划/修正计划；坏计划不推进 revision 与事件序号；修正后计划、工作项和依赖投影正确；重试幂等。
- `tests/http.test.mjs`：`invalid_plan` 映射为 HTTP 400，并保留 `details.issues`。
- 既有 M0 的存储、提交、崩溃注入、适配层、状态与更新测试保持通过。

## 真实 DSH Owner API 冒烟

环境：隔离 `DSH_HOME=/tmp/smn-m07-home`，profile `next-m07`，插件以本地 `link:` 指向当前工作区；生产 profile 未改动。该隔离数据在 M0-7 验证后处于 revision 5，已有 1 个目标、1 个已分派工作项、1 条 pending Outbox。

通过真实 DSH Web 页面的同源 `fetch` 调用 Owner API：

1. 读取 `GET /session-matrix-next/api/core/bootstrap`：状态 200，revision 5，尚无计划。
2. `POST /session-matrix-next/api/core/commands` 提交坏计划（`operationId: op_m1_1_plan`、`expectedRevision: 5`，角色 `pilot` 不存在、依赖 `missing-dependency` 不存在）：HTTP 400，`error.code = invalid_plan`，返回 2 条 issues：

   - `items[0].requiredRole` / `role_not_found`
   - `items[0].dependencies[0]` / `unknown_dependency`

   再次读取 bootstrap：revision 与 lastSeq 仍为 5，计划为空，工作项仍为 1 个。
3. 用**同一** `operationId: op_m1_1_plan` 和 `expectedRevision: 5` 提交修正计划（2 项：`api` 要求 `backend`；`ui` 依赖 `api`）：HTTP 200，`replayed: false`，revision 6，返回 Host 生成的 `planId` 与两项 `workItemId`。
4. 再次读取 bootstrap，确认：

   - `plans[planId].state = accepted`，items 为 `key → workItemId` 映射；
   - `api` 工作项为 `ready`，`waitingOn.kind = assignment`，无依赖；
   - `ui` 工作项为 `open`，`waitingOn.kind = dependency`，依赖解析为 `api` 的 `workItemId`；
   - Outbox 仍为 1 条，`plan.accepted` 未额外产生副作用。
5. 用相同请求重试修正计划：HTTP 200，`replayed: true`，revision 仍为 6。
6. 检查真实存储文件 `/tmp/smn-m07-home/storages/dsh_session_matrix_next_core.json`：`commitSeq` 与 `lastSeq` 均为 6；事件序列为 `project.created → seat.bound → objective.created → workItem.created → workItem.assigned → plan.accepted`；`operations` 中 `op_m1_1_plan` 只出现一次；快照含 1 个计划与 3 个工作项。

本轮使用真实页面同源 fetch，不修改 UI；M0-5 工作台仍可读取并展示新增工作项。计划提交表单、计划结果视图与 Agent 工具不在 M1-1 范围。

## 限制与未验证项

- M1-1 当时没有协调者计划 Run、`matrix_plan` 工具调用、自动分派、工作单投递或自动解锁；自动分派已由 M1-2 完成，其余仍待后续。
- 高风险的 `requiresApproval` 仍为 `false`，门禁策略属于 M2。
- 没有重新创建公开 Release；`package.json` 版本仍为 `0.1.1`，最新公开 Release 仍为 v0.1.1，生产 profile 仍为 v0.1.0。
- 真实 DSH 冒烟只在隔离 profile 执行，并使用本地 `link:` 安装；GitHub 固定 commit 生命周期证据仍以 M0-7 为准。
- 本轮没有新增计划提交的 UI 截图或移动端验证；相关前端工作由后续任务与 M2-7 承担。
