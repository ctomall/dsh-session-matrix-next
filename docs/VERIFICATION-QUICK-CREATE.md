# 会话输入区“创建任务”入口验证记录（main，尚未发布）

验证时间：2027-01-02 14:33:21–14:33:50（Asia/Shanghai，UTC+8）。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 目标与实现

需求：在绑定项目席位的 DSH 会话输入区增加“创建任务”按钮，点击后弹出快速创建面板，把当前会话输入整理为矩阵工作项，不替换原有的输入、发送和面板操作。

实现只修改 Web Client 与测试/文档，没有修改 Host API、数据格式或任务语义：

- **输入区按钮**：在 `conversation.input.left` 增加 `session-matrix-create-task`（order 8），与输入框工具行中的“工作区内修改 / 完全权限”“优化”等控件并列。按钮只在当前会话已绑定项目席位时显示；未绑定时不渲染。按钮文案为“创建任务”，带 `aria-label`、`title` 和 `aria-expanded`；窄屏（≤560px）隐藏文字，仅显示图标。
- **快速创建面板**：在 `conversation.input.dock` 增加 `session-matrix-create-task-panel`（order 6），显示在输入框上方。点击按钮时读取当前输入草稿：首个非空行作为任务标题，其余行作为说明；标题超过 160 字符会截断，溢出内容和后续行（最多 4000 字符）进入说明。
- **面板字段**：所属目标（列出当前项目全部目标，默认最新的目标；高风险目标标记“· 高风险”）、任务标题（必填，160 字符）、验收标准（必填，500 字符）、执行角色（可选，只列出具备 `execute` 能力的项目角色）、说明（可选，4000 字符）。面板会提示项目自动推进暂停、以及按当前门禁策略任务将需要人工审批。
- **数据路径**：先请求 `/core/session-work?sessionId=…` 判断会话绑定并取得项目；再请求 `/core/bootstrap?view=workbench&itemLimit=1&projectId=…` 取得目标、角色目录、门禁策略和 revision；最后通过 owner 命令 `workItem.create` 创建任务。请求显式携带绑定项目的 `projectId`，不依赖面板当前选中的项目；`stale_revision` 时重取 bootstrap 并用同一 `operationId` 重试（最多两次）。
- **创建语义**：新工作项写入所选目标，`risk` 为 `medium`、`requiresApproval` 为 `false`、`requiredCapabilities` 为空、无依赖；执行角色可为空。仍由现有策略决定自动分派、并发、预算与人工门禁。高风险目标会因为目标风险命中 `gates.executionRisks`/`completionRisks` 而进入人工审批，这一点在面板中明确提示，不被快捷入口绕过。
- **输入保护**：面板不会发送或清空输入框内容；“创建任务”失败时保留输入与表单；创建成功后保留输入框文本，清空本次表单字段并显示成功提示与“在目标页查看”。
- **目标页跳转**：成功链接写入插件既有哈希深链（`tab=goals&project=…&objective=…&item=…`），并切换到“会话矩阵 Next”面板打开对应工作项详情；当前目标页没有目标时，面板给出“打开目标页”入口（不创建目标）。
- **客户端依赖顺序**：`package.json` 的 `dsh.client.inject` 增加 `@deepseek-ai/dsh-client-ui-conversation`，与输入区插槽的 owner 对齐。

## 验证结果

正式脚本：`tests-e2e/quick-create/run.mjs`，在隔离 `DSH_HOME` 与 profile `next-quick-create` 中用当前工作树的 `link:` 安装启动真实 DSH，复用本地回环脚本化模型；通过 Owner API 创建项目和高风险目标，在真实 DSH UI 中创建工作区、发送首条消息得到非空白的真实会话，再用 `seat.bind` 绑定为“主控”席位。随后在 Chromium 1360×920 中执行 UI 流程。

证据生成于 `2027-01-02T06:33:21Z`–`2027-01-02T06:33:50Z`，**14/14 检查通过**、0 pageerror、0 console error：

| 检查 | 结果 |
|---|---|
| 未绑定项目的会话不显示创建任务按钮 | 通过 |
| 真实 DSH 会话绑定到主控席位且 `session-work` 可见 | 通过 |
| 已绑定会话的输入区显示创建任务按钮（数量、文案、title） | 通过 |
| 面板预填当前输入并默认选中最新的高风险目标（标题/说明/目标/创建禁用/门禁提示） | 通过 |
| 执行角色只提供具备 `execute` 能力的角色（backend/frontend/qa/member） | 通过 |
| 创建任务不会自动发送输入框内容 | 通过 |
| 填写必填验收标准后可以创建任务 | 通过 |
| 面板显示任务创建成功（含目标页入口） | 通过 |
| 创建的工作项持久化了目标、标题、说明、验收标准与角色 | 通过 |
| 高风险目标按门禁进入待人工审批状态 | 通过 |
| 任务创建后输入框内容保持不变 | 通过 |
| 创建成功后可跳转到目标页的工作项详情（哈希、标题、人工门禁、验收标准、面板关闭） | 通过 |
| 页面无 pageerror | 通过 |
| 页面无 console error | 通过 |

其他检查：

- `pnpm test`：**254 项通过**（未新增单元测试；本功能由 e2e 覆盖）。
- `pnpm run check`：通过，包含 `tests-e2e/quick-create/*.mjs` 语法检查。
- 证据：[quick-create-evidence.json](../tests-e2e/quick-create/evidence/quick-create-evidence.json)
- 截图：
  - [输入区按钮](../tests-e2e/quick-create/evidence/quick-create-trigger.png)
  - [快速创建面板](../tests-e2e/quick-create/evidence/quick-create-panel.png)
  - [创建成功](../tests-e2e/quick-create/evidence/quick-create-success.png)
  - [目标页工作项详情](../tests-e2e/quick-create/evidence/quick-create-detail.png)
- 测试说明：[tests-e2e/quick-create/README.md](../tests-e2e/quick-create/README.md)

## 尚未发布与限制

- 当前 `package.json` 仍为 **0.2.1**，公开最新 Release 仍为 **v0.2.1**；本功能只在 `main` 与隔离 profile 中验证，尚未创建 `v0.2.2` Release，生产 profile 也仍是 `#13c033c…`。要让生产会话出现该按钮，需要 owner 明确授权发布并完成 OTA 更新。
- 快捷面板只创建**工作项**，不创建目标；项目没有目标时只能打开目标页。默认目标是最新创建的目标，不读取面板上次选中项，也不提供目标创建/编辑/删除。
- 表单不提供阶段、涉及路径/动作、上游工作项、多个验收标准、附件或自定义风险；验收标准只能填写一条，`taskType` 仍由领域模型推断，`risk` 固定为 `medium`、`requiresApproval` 固定为 `false`。这些字段仍可在工作项详情/依赖编辑中按既有能力处理。
- 高风险目标仍需要人工审批（执行前/执行完成后），快捷创建不会绕过门禁、预算、暂停、容量或分派策略；创建后的工作项不会自动发送消息，也不会自动清空输入框。
- 按钮只在已绑定项目席位的会话显示；会话未绑定、绑定冲突或绑定读取失败时不显示。绑定状态在会话/组件挂载时读取，外部绑定变更后需要重挂载（切换会话/页面）才会刷新。
- 面板没有主模态、焦点陷阱或全局 Escape 关闭；通过按钮再次点击、头部关闭、底部关闭或成功链接关闭。移动端仅显示图标（保留 `aria-label` 与 `title` 提示）。
- 该验证使用本地脚本化模型，仅用于在真实 DSH 中创建非空白会话和驱动 UI；没有调用外部模型 provider，不是模型质量或真实 Agent 协作测试。它不覆盖生产 profile、不创建 GitHub Release，也不修改任何发布清单。
