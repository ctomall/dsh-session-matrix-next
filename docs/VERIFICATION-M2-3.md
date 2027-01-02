# M2-3 项目约束分级验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2027-01-01T03:40Z` 至 `03:41Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：项目约束 CRUD 与版本、Run 约束快照、工作单注入、deny 工具守卫、require 报告校验与成果文件哈希、gate 约束门禁、reviewRequired 评审必审覆盖、工作台“项目规约”面板。

## 实现与验证范围

### 约束类型与字段

`project` 新增 `constraints[]` 与 `constraintsVersion`；`constraint.created`、`constraint.updated`、`constraint.deleted` 每次变更递增版本。旧 `project.created` 重放时补齐 `constraints: []` 与 `constraintsVersion: 0`。owner 命令为 `constraint.create`、`constraint.update`、`constraint.delete`，仅 Owner 通道可提交。

| 类型 | 用途 | 专属字段 | 落点 |
|---|---|---|---|
| `deny` | 强制拦截匹配的工具调用 | `tool`（默认 `*`）、`argument`（`any`/`path`/`command`/`url`/`text`）、`pattern`（简单 `*` 通配） | DSH `tools.guard` 拒绝匹配调用 |
| `require` | 完成汇报必须满足的证据 | `requiredChecks[]`、`requiredArtifacts[]`（至少一项） | Host 成果文件检查 + 领域报告校验 |
| `gate` | 执行前或完成后的人工门禁 | `gateStage`（`execution`/`completion`） | 复用 owner gate 异常与批准流程 |
| `guideline` | 注入工作单的提示/规范 | `docRef`（可选 `{path, hash?}`） | 工作单与 `matrix_work read`；可要求评审逐项确认 |

公共字段为 `id`、`type`、`title`、`description`、`enabled`、`reviewRequired`、`scope`。本轮 `scope` 只实现 `scope.roles`（空数组表示全部角色），没有 `taskTypes`、`paths` 或任意表达式作用域。上限：最多 50 条、标题 80 字符、说明 500 字符、作用域角色 20 个、模式 200 字符、必填检查/成果各 20 项、评审约束发现最多 50 条。

被约束引用的角色不能从角色目录移除（`role_in_use`）。非法类型、未知字段、缺少类型专属必填项、重复约束 ID、非法角色与超限均返回领域校验错误。

### 版本、Run 快照与工作单

`workItem.assigned` 创建的 execute Run 与 `review.requested` 创建的 review Run 均记录当时的 `constraintsVersion` 与 `constraintSnapshot`。execute 快照包含启用且适用于工作项 `requiredRole` 的约束；review 快照包含启用且 `reviewRequired = true` 或适用于工作项角色的约束。约束更新不改变已有 Run 的快照，新 Run 使用新版本。工作单（`buildWorkOrderForRun` 与 `matrix_work read`）携带同样的快照；文本渲染包含 `constraintsVersion`、每条约束的 `id`、类型、作用域与类型专属摘要，评审工作单在有 `reviewRequired` 约束时提示必须提交 `constraintFindings`。

### deny 工具守卫

`SeatToolManager` 在绑定席位的 Agent 作用域安装 DSH 单调守卫（`tools.guard`），卸载或席位解绑时释放。守卫只读取可观察的工具名与解析后的参数，按当前项目 `deny` 约束与绑定席位角色拒绝匹配调用，并把约束标题/说明写入拒绝原因。它不替代 DSH 沙箱、审批或工具自身的路径策略；未绑定席位的会话不安装守卫。

### require 报告校验与 Host 成果检查

完成汇报（`status = done`）时，领域层遍历 Run 快照中的 `require` 约束：每条 `requiredChecks` 必须以 `status = pass` 存在；每条 `requiredArtifacts` 必须匹配至少一个汇报成果路径（简单 `*` 通配）。缺失时抛 `constraint_report_incomplete`；`blocked` 报告不强制。

Host 在提交 done 报告前按项目 `rootPath` 或会话工作目录解析项目根，对真实存在的成果文件计算 `sha256` 与字节 `size` 并随报告持久化；必填模式匹配的成果若没有任何文件存在，抛 `constraint_artifact_missing`；无法确定项目根时，如果存在必填成果则抛 `constraint_artifact_unverified`。路径仍由领域层限定为项目内相对路径（拒绝绝对路径、盘符与 `..`）。Host 只校验报告声明的成果，不做内容扫描或密钥检测。

### gate 约束

`workItemRequiresExecutionGate` 与 `workItemRequiresCompletionGate` 在原有显式审批和风险门禁之外检查适用的 `gate` 约束。`workItem.created` 在计算执行门禁时传入 `requiredRole`，因此角色作用域的 gate 约束在创建时即进入 `waiting_human`（`waitingOn = {kind: 'gate', reason: 'execution'}`）并打开 `gate` 异常；owner 批准后继续自动分派，`executionGateResolved` 防止重复拦截。完成后门禁在评审通过时生效。

### guideline 与评审必审

评审结论 `verdict` 可与 `findings[]`、`severity` 一起提交 `constraintFindings[]`，每项为 `{constraintId, status: pass|fail, finding}`，不允许重复约束 ID。领域层先检查 `constraintFindings` 只能引用 Run 快照内的约束；`verdict = pass` 时不允许存在 `status = fail` 的约束发现；快照中启用的 `reviewRequired = true` 约束必须逐项出现，缺失抛 `constraint_review_incomplete`。`fail` 结论仍按既有评审轮次进入返工或升级。`guideline` 的 `docRef.hash` 目前仅随约束保存，不校验文件内容；其文档性约束仍由工作单和评审发现承载。

### 工作台

在“预算与并发”面板之后新增“项目规约”面板：列表显示类型语义点、约束标题与类型、`评审必审`/`已停用` 徽标、说明、作用域角色和类型摘要；每行有“编辑”“删除”；表单支持四类约束的专属字段、作用域角色（逗号分隔，留空=全部）、“评审必审（要求 constraintFindings 覆盖）”与“启用”，并显示“规约 vN · N 条”。添加/保存/删除使用普通 `.smn-btn` 或 quiet 按钮，不新增主操作；页面唯一主操作仍是“创建目标”。本轮不新增动效，沿用既有列表与状态反馈。

## 自动化测试结果

- `pnpm test`：**134 项通过**，0 失败。
- `pnpm run check`：通过（Host、Client、测试适配器与 e2e 脚本语法检查）。
- 新增/扩展覆盖：
  - `tests/constraint-flow.test.mjs`（5 项）：约束 CRUD/版本/owner-only/deny 纯逻辑；约束更新后旧 Run 快照稳定、新 Run 使用新版本；require 检查项、成果模式、文件存在性、`sha256`/`size` 与 blocked 放行；reviewRequired 逐项发现、未知 ID、与 `fail` 结论冲突及缺失拒绝；gate 约束创建异常与批准后自动分派。
  - `tests/domain.test.mjs`：gate 约束按角色作用、`workItemRequiresExecutionGate`/`workItemRequiresCompletionGate`、deny 守卫纯函数、非法约束校验、被约束引用角色的移除保护。
  - `tests/agent-tools.test.mjs`：`SeatToolManager` 在绑定 Agent 上安装并移除 deny guard。
  - `tests/outbox-worker.test.mjs`：完整 WorkOrder 字段包含 `constraints`/`constraintsVersion`；工作单文本渲染约束 ID、类型专属摘要与评审必审提示。
  - 既有 M0/M1/M2-1/M2-2 测试保持通过。

## 真实 DSH 验证

隔离环境：临时 `DSH_HOME`、自定义 web profile `next-m23`、本仓库 `link:` 安装、临时工作目录。profile 配置本地 OpenAI Chat Completions 兼容脚本化模型（基于 `tests-e2e/m1-8/model-server.mjs` 的临时副本，额外解析工作单约束 `id` 并在评审时提交 `constraintFindings`；属于临时验证资产，不随包发布），临时 probe 创建执行/评审真实会话并选择 `scripted/scripted-model`。脚本化模型只监听回环地址；DSH 运行于本机回环端口，证据与文档不写入 cookie、launch token 或完整 URL。验证脚本共执行 **69 项检查**，全部通过。

### 约束、deny 守卫与 require 报告

- 初始 `project.constraints = []`、`constraintsVersion = 0`；通过 Owner API 依次创建 4 条约束后版本到 4、列表与 ID 完全一致。
- deny 守卫在真实绑定 Agent 作用域内验证：临时 probe 通过 `agent.ctx.tools.execute` 调用真实 `bash` 工具，参数 `{ command: "echo smn-denied-probe" }` 被拒（工具结果 `isError = true`，原因“项目约束「禁止探测命令」拒绝工具 bash：工具守卫拒绝包含 smn-denied 的 bash 命令。”）；`{ command: "printf smn-allowed-probe" }` 被放行并真实输出 `smn-allowed-probe`。
- 执行工作项要求角色 `backend`。脚本化模型在真实 DSH Agent loop 中读取工作单并提交 done 报告；工作项完成且 `reviewCycles = 1`，execute/review Run 均为 `settled`。
- execute Run 快照版本为 4，包含 `constraint_evidence`、`constraint_deny_probe`、`constraint_guideline` 三条 backend 约束；review Run 同样包含这三条。
- 报告成果 `e2e/scripted-evidence.md` 经 Host 计算并持久化 `sha256` 与 `size`，与预置文件内容一致；必填检查 `scripted-e2e` 为 `pass`。
- 工作项完成后聚合中 `constraint.created` 恰为 4 条，execute Run 的 `run.reported` 恰 1 条，review Run 的 `review.completed` 恰 1 条。

### 评审必审：缺失拒绝与补交恢复

- 模板中 `constraint_guideline` 设置 `reviewRequired = true`。第一个工作项的评审由脚本化模型在真实 `matrix_review` 中提交 `constraintFindings`，评审通过并持久化该约束发现。
- 第二个 backend 工作项的评审先把临时脚本化模型设为“首次省略 constraintFindings”。真实工具返回 `Error: 评审结论缺少必审约束的逐项发现：遵循项目约定`，模型随后补交逐项发现并评审通过；工作项完成。模型控制面记录 `reviewRejectionObserved = 1`，模型日志保留被拒绝结果；聚合中该 review Run 仍只有 1 条 `review.completed`、没有因首次拒绝写入结论。
- 这说明真实 `matrix_review` 的必审缺失拒绝与补交恢复都经过 DSH 工具管线，而不是仅在单元测试中验证。

### gate 约束与分派

- 创建 `requiredRole = frontend` 的工作项后，`frontend` 的 `gate` 约束立即拦截：工作项 `waiting_human`、`waitingOn = {kind: 'gate', reason: 'execution'}`，并打开 `gate` 异常（选项 `approve`/`reject`）。
- 执行席当前只有 `backend` 角色，owner 批准后工作项进入 `ready`（等待分派），没有误分派；随后通过 `seat.roles` 把执行席改为 `frontend`，同一命令自动分派已批准的项，模型执行并评审通过，工作项完成。
- 该 work item 的 execute 快照只包含 `constraint_frontend_gate`；review 快照包含 `constraint_frontend_gate` 与 `constraint_guideline`（reviewRequired 与角色作用域分别命中），评审通过。
- 最终快照：3 个工作项均为 `done`、评审轮次 1；无 open 异常、无活跃 Run；约束版本为 7（4 条项目约束 + UI 新增/编辑/删除各一次）。

### 工作台验证

- 真实页面加载后，“项目规约”面板显示 `规约 v4 · 4 条`，列出 4 条约束及其角色作用域；“评审必审”徽标显示在 `guideline` 上；工作台显示已完成的执行项与门禁项。
- 通过面板添加一条临时 `guideline` 约束 → notice“约束已添加。”、`规约 v5 · 5 条`；点击“编辑”保存 → “约束已保存。”、`规约 v6 · 5 条`；点击“删除” → “约束已删除。”、`规约 v7 · 4 条`，4 条原约束保留，临时项消失。
- 宽度探测（`document.documentElement.scrollWidth === innerWidth`）：375、390、768、1280、1440 全部无横向溢出；1440 约束面板宽 1096px，390 宽 358px。页面无 pageerror/console error。

## 界面与截图

- [项目规约面板（1440px）](workbench-m2-3-constraints.png)：约束列表、徽标、版本与结构化表单（1096×823，面板局部）。
- [工作台（1440px）](workbench-m2-3-workbench.png)：预算、项目规约与已完成工作项（1440×1800）。
- [项目规约面板（390px）](workbench-m2-3-mobile.png)：窄屏单列布局（358×1207，面板局部）。

## 限制与未实现项

- 本轮未创建新的公开 Release；`package.json` 仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
- 约束作用域只实现 `scope.roles`；未实现按任务类型、路径或任意表达式的 `scope`。deny 的路径/命令匹配通过 `tool` + `argument` + `pattern` 的简单通配完成，不暴露完整正则。
- deny 守卫只检查可观察的工具名与参数文本，不是安全边界；DSH 沙箱、审批与工具自身策略仍承担底层安全。绑定前或未绑定席位的会话没有该守卫。
- `require` 的成果文件校验依赖项目根可解析（项目 `rootPath` 或会话工作目录）与真实文件存在；读不到项目根时按 `constraint_artifact_unverified` 拒绝存在必填成果的 done 报告。只校验报告声明的成果，不检查普通文件是否被改动，也不做内容/密钥扫描；`blocked` 报告不强制 require。
- `guideline.docRef.hash` 仅作为提示信息保存，尚未校验文档实际哈希；`guideline` 本身仍是提示/评审约束，不冒充硬保证。
- 真实 DSH 未执行 require 约束的负向报告与缺失成果拒绝（这些由 `tests/constraint-flow.test.mjs` 覆盖）；真实 DSH 的评审必审缺失/补交通过临时脚本化模型副本完成，模型不是推理质量或成本评估。
- 工作台只展示约束配置与版本，尚未在面板中展示 `constraintFindings` 或报告文件哈希详情；这些数据已持久化在聚合中，可在后续会话内工作视图/诊断时间线中展示。
- 未实现 M2-4 完整移动端交互、M2-5 会话内工作视图/诊断时间线、M2-6 完整空/加载/失败态与 M2-7 全量前端打磨；本轮只验证项目规约面板在 375–1440 宽度的无横向溢出与 390px 布局。

## 文件

- [client.js](../client.js)
- [host/domain/model.js](../host/domain/model.js)
- [host/application/commands.js](../host/application/commands.js)
- [host/application/work-order.js](../host/application/work-order.js)
- [host/application/agent-tools.js](../host/application/agent-tools.js)
- [host/core-service.js](../host/core-service.js)
- [host/http.js](../host/http.js)
- [tests/constraint-flow.test.mjs](../tests/constraint-flow.test.mjs)
- [tests/domain.test.mjs](../tests/domain.test.mjs)
- [tests/agent-tools.test.mjs](../tests/agent-tools.test.mjs)
- [tests/outbox-worker.test.mjs](../tests/outbox-worker.test.mjs)
- [UI 动效与 unslop 记录](UI-MOTION.md)
- [M2-2 验证记录](VERIFICATION-M2-2.md)


## 后续补齐（2027-01-02，任务 15 真实 DSH 缺口验证）

真实 DSH 此前未执行 `require` 约束的负向报告与缺失成果拒绝，本轮已用 `tests-e2e/real-dsh-gaps/run.mjs` 补齐：真实 `matrix_work report` 缺少必填检查项时被拒（`constraint_report_incomplete`）并重试成功；必填成果文件不在磁盘时 Host 拒绝（`constraint_artifact_missing`），文件出现后重试成功并持久化 `sha256`/`size`。详见 [VERIFICATION-REAL-DSH-GAPS.md](VERIFICATION-REAL-DSH-GAPS.md)。
