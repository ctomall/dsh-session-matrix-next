# 工作项依赖编辑与角色-能力目录维护验证记录（后续目标 P1 任务 3）

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；M1-8 回归证据生成于 `2027-01-01T13:12:24Z`，原型对齐证据生成于 `2027-01-01T13:13:29Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：owner 命令 `workItem.dependencies`、依赖环检测与状态重算、设置-策略页角色与能力目录维护、工作项详情页依赖编辑、审计时间线，以及既有 M1-8 与原型对齐路径的回归。

## 实现

### 依赖编辑命令与领域校验

- 新增 owner 命令 `workItem.dependencies`（事件 `workItem.dependenciesUpdated`，payload `{ id, dependencies }`，回执 `{ workItemId, dependencies }`）；`OWNER_COMMAND_TYPES` 仅允许 owner 调用，Agent 工具不暴露该命令。
- 仅当工作项没有任何 Run，且处于以下状态时可编辑：`open` 且等待依赖、`ready` 且等待分派、`waiting_human` 且等待执行前门禁。已分派、已开始运行、评审中、完成或终态工作项由 reducer 以 `invalid_transition` 拒绝。
- reducer 校验字段白名单、依赖数组、最多 `PLAN_LIMITS.maxDependencies`（20）条、字符串数组、唯一性、单条长度、自依赖与依赖存在性，并用 `findDependencyCycles` 对整个工作项依赖图做环检测；有环时抛 `dependency_cycle`，`host/http.js` 将其映射为 HTTP 409。
- 保存后重新计算状态：任一依赖未完成 → `open/dependency`；否则若执行前门禁仍待处理 → `waiting_human/gate`（`reason: 'execution'`）；否则 → `ready/assignment`。同时清空 `assigneeSeatId`/`reviewerSeatId`，更新 `version`/`updatedAt`。既有 Actor 的依赖解锁、执行门禁异常结算和自动分派逻辑在同一命令批次内继续生效。
- 事件进入诊断时间线，标题为“工作项依赖已更新”，摘要附加“依赖 N 项”；Actor 事件日志字段归入工作项 ID。
- 角色目录不新增后端命令：编辑器通过既有 `project.update` 提交 `{ roles }`，继续使用 `normalizeRoleCatalog` 与既有的在用角色安全校验。

### 角色与能力目录 UI

- 设置-策略页的“策略与自动化”分类新增第三张卡片“角色与能力目录”，不新增一级页签、路由或设置分类。
- 每行可编辑角色 ID 与逗号分隔能力，支持“添加角色”“移除”与“保存角色目录”。前端校验：至少 1 个、最多 32 个角色，ID 非空、唯一、≤80 字符且不使用保留名称；每个角色 1–20 项能力、每项 ≤80 字符。缺少 `execute`/`review`/`plan` 能力时显示警告但允许保存。
- 每行显示直接引用统计：活动席位、约束的 `scope.roles`、未完成工作项的 `requiredRole`。有直接引用时禁用该行的移除按钮并显示原因；后端仍会再次校验并拒绝移除在用角色。
- 保存后刷新项目数据；后续 `catalogKey` 由项目 ID 与角色目录组成，切换项目时会重置编辑状态。新增 `.smn-role-catalog`、`.smn-role-row` 等样式及移动端单列规则，不新增动效。

### 工作项详情依赖编辑 UI

- 独立工作项详情页始终显示“依赖”区：有依赖时列出可点击的前置工作项，无依赖时显示“暂无依赖。”。
- 仅对无 Run 且处于 `open/dependency`、`ready/assignment` 或 `waiting_human/execution gate` 的工作项显示“编辑依赖”。编辑态提供已选依赖列表、逐项移除、候选选择器、添加、保存与取消；候选排除自身、已选、`cancelled` 与 `superseded` 工作项。
- 保存调用 `workItem.dependencies`；成功后关闭编辑态并刷新详情，失败时保留编辑态与后端错误。`submitCore` 成功后会刷新主页面与详情 bootstrap；若详情刷新失败，保留成功通知并显示“操作已提交，但工作项详情刷新失败；请返回后重新打开。”。
- 保存成功页面显示“工作项依赖已保存。”通知，诊断时间线出现 `workItem.dependenciesUpdated`。本轮未新增页面、路由或关键帧动画。

## 验证结果

### 自动化测试

- `pnpm test`：**207 项通过**，0 失败（新增 3 项）。
  - 领域用例 `owner dependency edits recompute readiness, reject cycles and only apply to unstarted items`：覆盖 `open`/`ready` 状态重算、清空分派、执行前门禁保留、自依赖/重复/不存在、`dependency_cycle`、已分派与终态拒绝。
  - CoreService 用例 `CoreService edits owner work item dependencies and rejects dependency cycles`：通过 owner 命令提交依赖修改，验证状态与回执，并验证成环操作被拒绝且不落盘。
  - HTTP 用例 `dependency cycle conflicts map to HTTP 409 with a stable error code`：验证 `dependency_cycle` 映射为 409 并保留 `details.cycle`。
- `pnpm run check`：通过（含客户端、宿主模块与全部 e2e 脚本语法检查）。

### 真实 DSH M1-8 回归

- `node tests-e2e/m1-8/run.mjs`：**8 个场景全部通过，共 169 项断言**（baseline 26、crash-after-delivery 28、crash-before-report 29、crash-before-delivery 33、crash-after-accepted-prompt 29、coordinator-plan 11、seat-lifecycle 8、orphan-cleanup 5）。本轮未新增 M1-8 场景；该回归确认依赖编辑命令与事件接入没有破坏计划、执行、评审、崩溃恢复、席位创建/解绑与孤儿清理流程。
- 证据：[m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)。

### 真实 DSH + Chromium 原型对齐

- `node tests-e2e/proto-alignment/run.mjs`：**40/40 通过**，0 pageerror、0 console error。
- 新增第五个项目“编排编辑验证”（手动分派、无席位、无协调者、无模型调用），写入目标“角色与依赖编辑验证”和三个工作项：`依赖编辑前置`、`依赖编辑待改`（初始依赖前置）、`依赖编辑替代`。
- 新增 7 项检查：
  1. 设置-策略页显示角色与能力目录编辑器；
  2. 角色目录可添加角色并编辑既有角色能力（新增 `auditor`，给 `backend` 增加 `documentation`）；
  3. 角色目录可移除未引用角色并恢复既有能力；
  4. 工作项详情显示依赖并允许尚未开始的工作项编辑；
  5. 依赖编辑可移除旧前置、选择替代前置；
  6. 保存依赖后重新计算状态并保留 `workItem.dependenciesUpdated` 审计事件；
  7. 诊断时间线出现依赖编辑事件。
- 原有 33 项检查（四页签、工作台、全部项目、目标流程/任务树/成员抽屉、团队页新建/解绑/换新、约束抽屉、规划失败/重试、390px 移动端等）继续通过。
- 证据：[proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)；新截图：`docs/proto-role-catalog-editor.png`、`docs/proto-dependency-editor.png`；本轮完整重跑同时刷新了既有 `proto-*.png` 截图。

### 未重跑的回归

- M3-4、M3-5、M3-6 的 e2e 脚本最近一次通过是在上一轮 `main` `64c6c8b`（29/29、21/21、22/22），本轮未重跑；本轮修改集中在 owner 命令、工作项详情与设置-策略角色卡片，未改项目隔离、迁移回滚或发布链路。

## 限制

- 依赖编辑仅适用于尚未开始执行（无 Run）的工作项；开始执行后不能再改依赖。不提供拖拽、多选、批量编辑或依赖图可视化；最多 20 条与依赖环由后端权威校验，前端错误提示显示在详情页 notice/error 区。
- 角色目录没有独立页面，位于既有“策略与自动化”设置中；只维护 ID 与能力，不提供描述、权限、版本历史、合并、重命名引用迁移或批量导入。被活动席位、约束或未完成工作项直接引用的角色不能移除，必须先在对应位置解除引用。
- 保存角色目录会更新项目角色目录；未实现角色目录变更历史视图（事件 `project.updated` 与诊断时间线仍可审计）。
- 依赖编辑保存会使已清空分派席位的工作项重新进入自动分派流程；若项目策略为自动且存在可用席位，后续命令批次可能立即分派，因此需要在保存前确认策略与席位状态。
- 本轮未新增聚合 schema、存储域或数据版本；`package.json` 版本仍为 `0.1.1`，未创建新 Release，最新公开 Release 仍为 v0.1.1；生产 profile 未改动，生产界面仍运行已发布的旧版，不含本轮 owner UI。

## 文件

- [host/application/commands.js](../host/application/commands.js)
- [host/domain/model.js](../host/domain/model.js)
- [host/core-service.js](../host/core-service.js)
- [host/http.js](../host/http.js)
- [host/application/diagnostics.js](../host/application/diagnostics.js)
- [host/application/actor.js](../host/application/actor.js)
- [client.js](../client.js)
- [tests/domain.test.mjs](../tests/domain.test.mjs)
- [tests/core-service.test.mjs](../tests/core-service.test.mjs)
- [tests/http.test.mjs](../tests/http.test.mjs)
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [tests-e2e/proto-alignment/README.md](../tests-e2e/proto-alignment/README.md)
- [docs/VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)
- [docs/VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)
