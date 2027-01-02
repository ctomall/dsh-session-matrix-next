# 约束能力补齐验证记录（后续目标 P1 任务 10）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；原型对齐证据生成于 `2027-01-02T03:11:52Z`–`2027-01-02T03:12:52Z`，M1-8 证据生成于 `2027-01-02T03:14:11Z`，M3-4 升级回归证据生成于 `2027-01-02T03:14:32Z`–`2027-01-02T03:15:38Z`，M3-2 容量回归证据生成于 `2027-01-02T03:15:41Z`–`2027-01-02T03:16:08Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：工作项路径/动作字段、`taskType` 确定性自动推断、非 `deny` 约束的路径/动作作用域与 `deny` 守卫扩展、guideline `docRef` 文件存在性与 SHA-256 校验、对应 UI。

## 实现

### 工作项路径与动作

- `workItem.create` 与计划项新增可选 `paths[]`（项目内相对路径，拒绝绝对路径、盘符与 `..`）和 `actions[]`；每条必须是非空字符串，去重后最多 20 条，路径单条最多 300 字符、动作最多 80 字符。
- 计划项校验将非法路径/动作作为计划 issue 返回；直接创建通过 `normalizeWorkItemScopeList` 以 `invalid_payload` 拒绝。字段写入工作项事件并受 `assertProjectInvariants` 校验。
- 工作单 `buildWorkOrderForRun` 携带 `paths`/`actions`，文本在非空时输出 `paths:`/`actions:` 行；`matrix_work read` 返回工作单；`matrix_plan` 的 JSON schema 接受这两个字段；work-order 计划说明列出它们。
- owner 工作项创建表单新增“涉及路径”和“涉及动作”（逗号分隔），详情页与移动底部详情显示；创建成功后重置表单。

### taskType 自动推断

- 规则常量 `TASK_TYPE_KEYWORD_RULES` 按顺序为 deploy、migrate、fix、test、docs、refactor、build、research、design、review、security、feature；每条含英文与中文关键词，英文关键词按词边界匹配，避免子串误命中。
- `inferTaskType(title, brief)` 先检查标题，再检查说明；同一文本结果稳定。显式 `taskType` 永远不被覆盖（计划项与直接创建均按显式值存储）。
- 新工作项（计划生成与直接创建）持久化推断后的 `taskType`；`effectiveTaskType(item)` 在读取旧数据时按同样规则回退。作用域匹配、工作单/`matrix_work read` 与 `toolGuardDenial` 的活动任务类型均使用有效值。
- 未命中任何规则时保持 `null`/空，不命中带 `taskTypes` 的约束。

### 路径/动作作用域与工具守卫

- 删除“只有 `deny` 支持路径/动作作用域”的限制：`require`、`gate`、`guideline` 的 `scope.paths`/`scope.actions` 现在按工作项声明的列表以现有 `*` 通配匹配；未声明路径/动作的工作项不命中带该作用域的非 `deny` 约束。
- `constraintAppliesToWorkItem` 用 `effectiveTaskType` 匹配 `taskTypes`，非 `deny` 依次检查 `roles`、`taskTypes`、`paths`、`actions`；`deny` 跳过声明式路径/动作过滤，继续由工具守卫判断。
- `deny` 守卫的动作值扩展为工具名加 `action`/`mode`/`operation`/`op` 参数；路径值覆盖 `file_path`/`filePath`/`path`/`file`/`target`/`target_file`/`target_path`/`filename`/`workdir`、嵌套 `files`/`paths`/`edits`/`changes`（字符串或带路径键的对象）以及 `patch`/`diff` 中的 `*** Add|Update|Delete File:` 与 `---`/`+++` 头；参数文本匹配对任意候选文本做通配匹配。

### guideline docRef 校验

- `CoreService.prepareConstraintDocRef` 在 owner 命令进入 reducer 前处理 `constraint.create`/`constraint.update` 中类型为 `guideline` 且带 `docRef` 的命令。
- 项目 `rootPath` 为空或目录不可用 → `constraint_doc_unverified`；路径必须是项目内相对安全路径（拒绝绝对路径、盘符和 `..`，畸形路径留给领域校验返回 `invalid_payload`）；用 `realpath` 解析并检查仍位于项目根内，逃逸按缺失处理；目标不存在或不是普通文件 → `constraint_doc_missing`。
- 计算 SHA-256；提供 `hash` 时接受 64 位十六进制（`[0-9a-f]`，忽略大小写）或带 `sha256:` 前缀，不匹配 → `constraint_doc_hash_mismatch`，格式错误 → `invalid_payload`。无论是否提供哈希，事件都写入规范化 `sha256:<hex>`。
- 非 `guideline` 的 `docRef` 仍由领域模型拒绝；三个新错误码在 HTTP 层映射为 400。

### UI

- 约束抽屉的“作用域动作/作用域路径”对所有类型显示：`deny` 提示匹配工具名/文件参数，其它类型提示匹配工作项声明的 `actions/paths`；生效预览增加对应说明。
- `guideline` 文档哈希输入提示可留空自动计算或填写 `sha256:<hex>` 校验；预览显示已填哈希或“保存时按项目目录文档自动计算”。
- 实际保存时若项目没有可用目录会被拒绝（脚本中先切换到带 `AGENTS.md` 的“编排编辑验证”项目）。

## 测试

- `pnpm test`：**233 项通过**，0 失败。新增 7 项：
  - 领域：任务类型推断确定性/标题优先/显式覆盖；
  - 领域：工作项路径与动作校验、不变量，以及非 `deny` 作用域按工作项声明匹配（require/gate）；
  - 领域：`deny` 嵌套动作、多路径参数与 patch 头提取；
  - 流程：`guideline` `docRef` 自动哈希、匹配/不匹配/缺失/逃逸；
  - 流程：无项目目录时 `docRef` 返回 `constraint_doc_unverified`；
  - 流程：推断任务类型触发带 `taskTypes` 的约束并进入工作单；
  - 流程：非 `deny` 约束按工作项声明 `paths`/`actions` 过滤。
- `pnpm run check`：通过。
- **真实 DSH 原型对齐**：**66/66**，0 pageerror；1 次后台预算采样触发的 409 `stale_revision` 浏览器 console 记录，UI 自动重试成功。新增 5 项检查：
  1. 非 deny 约束抽屉同样提供动作与路径作用域；
  2. guideline 文档引用缺失或哈希不匹配时拒绝保存；
  3. guideline 文档引用留空哈希时自动计算 sha256；
  4. 工作项未填 taskType 时自动推断，并按声明的 actions/paths 命中约束；
  5. 新增工作项表单可填写涉及路径与动作，并按标题自动推断任务类型。
  同时扩展了原有“约束抽屉扩展作用域、生效预览与文档 path/hash”“约束任务类型与文档引用保存后在项目规约中可见”检查（真实 hash 与按项目读取），并新增 API 级自动哈希工作项、gate 命中与工作项表单核对。
- **M1-8**：10 个场景 180 项通过；证据生成于 `2027-01-02T03:14:11Z`。
- **M3-4**：29/29 通过；自动引擎/约束改动不影响旧 v2/v3 数据升级、回滚、旧版本写入与 v4 只读；无 pageerror、无 console error。
- **M3-2**：27/27 通过；容量夹具、崩溃三边界、8 路并发与读模型重建保持通过。

## 证据与文件

- [host/domain/model.js](../host/domain/model.js)（`inferTaskType`/`effectiveTaskType`、`paths`/`actions` 校验与不变量、约束匹配、守卫提取）
- [host/core-service.js](../host/core-service.js)（`prepareConstraintDocRef`、工具守卫活动任务类型）
- [host/application/work-order.js](../host/application/work-order.js)、[host/application/agent-tools.js](../host/application/agent-tools.js)
- [host/http.js](../host/http.js)
- [client.js](../client.js)（约束抽屉、工作项表单/详情）
- [tests/domain.test.mjs](../tests/domain.test.mjs)、[tests/constraint-flow.test.mjs](../tests/constraint-flow.test.mjs)、[tests/outbox-worker.test.mjs](../tests/outbox-worker.test.mjs)
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- [m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)
- [m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)
- [proto-rule-drawer-desktop.png](proto-rule-drawer-desktop.png)（约束抽屉作用域与文档哈希）
- [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)、[VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)、[VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)、[VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)

## 限制

- 任务类型推断是固定关键词启发式，只读标题与说明，不理解计划依赖、文件变更或实际工具调用；可能选中宽泛的第一条规则，应在重要工作项上显式填写 `taskType`。
- `paths`/`actions` 只做声明值到作用域的简单 `*` 通配匹配，不做路径规范化（除拒绝绝对路径/盘符/`..` 外）或依赖推导；非 `deny` 约束对未声明路径/动作的工作项不命中。
- `deny` 仍只检查可观察的工具名与参数；无法观察的行为、沙箱与审批仍由 DSH 承担；patch 提取只能识别文本头，不能解析任意二进制或外部编辑器协议。
- `docRef` 只验证项目内真实文件与哈希，不解析文档内容为硬规则，也不自动刷新已保存引用；文档修改后哈希不一致只会在下一次保存/更新 `docRef` 时被发现，尚无文档变更自动提示。
- 未创建新 Release，生产 profile 未改动；生产 GUI 上公开 v0.1.1 不显示这些新功能。
