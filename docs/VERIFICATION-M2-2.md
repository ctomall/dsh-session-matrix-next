# M2-2 预算、并发、Token 上限与暂停验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2026-12-31T19:10Z` 至 `19:19Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：项目/席位每日 Token 与唤醒预算、项目并发上限、上下文高水位、DSH 投影被动采样、超限自动暂停与预算异常、`SIGKILL` 重启保持、预算面板与席位容量编辑。

## 实现与验证范围

### 预算策略

`policy.budgets` 新增并持久化以下字段；旧聚合与旧 `policy.updated` 事件重放时补齐默认值，`policy.update` 支持部分嵌套更新。

| 字段 | 默认值 | 允许范围 / 说明 |
|---|---|---|
| `budgets.project.dailyTokens` | `2000000` | 0–1,000,000,000；0 表示不限制 |
| `budgets.project.dailyWakeups` | `120` | 0–1,000,000；0 表示不限制 |
| `budgets.project.maxConcurrentRuns` | `4` | 1–100；同时活跃的执行与评审运行数上限，超出时排队 |
| `budgets.seat.dailyTokens` | `500000` | 0–1,000,000,000；应用到每个席位的每日 Token 上限 |
| `budgets.seat.dailyWakeups` | `60` | 0–1,000,000；应用到每个席位的每日唤醒上限 |
| `budgets.contextHighWaterPercent` | `80` | 0–100；达到或超过即视为上下文高水位；0 表示关闭 |

### 用量账本

- `snapshot.budgetUsage` 保存 UTC 日（`day`）、项目 `{tokens, wakeups}` 与按席位计的 `{tokens, wakeups, tokenTotal, pressureTokens, contextWindow}`。
- 每次 `run.delivered` 计入一次项目和对应席位的唤醒；同一 Run 的重试只有成功投递后才计一次。
- `BudgetManager` 每 3 秒通过 `sessionController.projections` 被动读取已绑定席位的 `tokenUsage` 和 `contextPressure`，不激活会话。它把采样提交为内部命令 `budget.sample` → 事件 `budget.sampled`。
- Token 采用 DSH `tokenUsage` 投影的累计值差分：首次采样只建立基线（不把升级前历史算入当日用量），后续按新增量累加到项目和席位；投影缺失时不估算、不记零，只跳过该指标。
- 上下文使用 `contextPressure.pressureTokens / contextWindow`；字段不完整时视为不可读，不产生上下文告警。
- 日期变化时清空 Token/唤醒计数并把席位 Token 基线置空；新日第一次采样重新建立基线。因此跨 UTC 零点到第一次采样之间的用量不计入新一天，属于可接受的采样近似。

### 阈值、自动暂停与预算异常

- `budgetStatus` 在每个命令的投影上派生警告与违规：Token/唤醒达到限值的 80% 给出 warning，达到 100% 给出 violation；上下文达到 `contextHighWaterPercent` 给出 violation。0 限制不参与判断。
- 项目并发上限不是违规，不进入收件箱；`planAutoAssignments` 与 `planAutoReviews` 计入全部活跃 Run，超出项目并发时保持排队。
- 当项目正在运行且存在 violation 时，Actor 在同一原子批次内追加 `project.paused` 与预算异常 `exception.opened`（`kind = budget`、`workItemId = null`、`runId = null`、`options = ['acknowledge']`），回执返回 `autoPaused` 与 `autoBudgetAlert`。暂停原因包含具体指标，例如“预算/上下文达到上限：项目每日 Token 已达上限（432 / 100）”。
- 预算异常在收件箱显示“预算告警 · 项目预算”，`知道了` 只关闭提示，不自动恢复调度。
- owner 提高预算或上下文回落后，下一次命令检测到不再违规会以 `apply: false` 自动关闭预算异常；项目仍保持暂停，需 owner 显式“恢复自动推进”。
- 项目已因其它原因暂停时不会再次触发自动暂停或新开预算异常；预算面板与项目 meta 仍能显示超限告警。
- 预算异常 `acknowledge` 后若仍在超限状态下恢复，下一次命令会再次自动暂停并建立新的预算异常。

### 项目并发与席位并发

- 项目并发上限由 `budgets.project.maxConcurrentRuns` 控制；执行 Run 与评审 Run 都计入，`queued`/`dispatching`/`delivered`/`active`/`reported` 等非终态运行均视为活跃。超出时 `ready`/待评审项保持等待，不丢任务。
- 席位并发继续使用既有 `seat.capacity.maxRuns`；工作台新增“席位并发容量”编辑表单（选择席位 → 输入容量 → 保存席位容量），调用既有 `seat.roles` owner 命令。席位列表显示“并发 N”。

### 工作台

- 在“调度策略”面板之后新增“预算与并发”面板：项目预算与并发（每日 Token、每日唤醒、项目并发）、席位预算与上下文（每席位每日 Token、每席位每日唤醒、上下文高水位）、当前用量（项目与每个席位）和预算告警块；保存按钮为普通 `.smn-btn`，不改变“创建目标”的主操作地位。
- 项目 meta 在超限时显示“预算/上下文已达上限”，接近上限时显示“预算接近上限”；预算异常进入异常收件箱。
- 席位设置表单沿用中性面板、4px 网格与 12 / 13 / 15 字号；390px 下字段单列、保存按钮占满一行。
- 本轮不新增动效；预算异常条目沿用 M2-1 的收件箱列表项 200ms 进入动效，暂停状态沿用 200ms 状态反馈进入动效，预算告警块为静态状态块，不做呼吸/闪烁。详细记录见 [UI-MOTION.md](UI-MOTION.md)。

## 自动化测试结果

- `pnpm test`：**126 项通过**，0 失败。
- `pnpm run check`：通过（含 Host、Client、测试适配器与 e2e 脚本语法检查）。
- 新增/扩展覆盖：
  - `tests/budget-flow.test.mjs`（5 项）：唤醒预算自动暂停并建立预算异常、owner 确认后提高预算再恢复；Token 差分累积、80% 提醒与 100% 暂停；降低预算后预算异常自动关闭；上下文高水位；项目并发排队与释放后自动分派；UTC 日切换重置日计数并重建 Token 基线。
  - `tests/domain.test.mjs`：预算策略默认值/范围/重放，预算采样差分，项目与席位用量，上下文高水位，预算异常打开/重复拒绝/确认，席位与项目预算警告。
  - `tests/core-service.test.mjs`：`budget.sample` 只能走内部预算通道，Owner / Outbox / Timer / Agent 通道均拒绝；`bootstrap` 暴露派生预算状态。
  - `tests/adapters.test.mjs`：sessionController 被动 `projections` 适配，以及旧 controller 缺少该方法时返回 null。
  - 既有 M0/M1/M2-1 测试全部保持通过。

## 真实 DSH 验证

隔离环境：临时 `DSH_HOME`、自定义 web profile `next-m22`、本仓库 `link:` 安装。为产生真实 Token 用量，profile 配置了测试环境自带的本地脚本化模型（`tests-e2e/m1-8/model-server.mjs`，OpenAI Chat Completions 兼容），并通过临时 probe 插件创建/选择两个真实 DSH 会话；模型服务只监听回环地址。临时 probe 与模型服务不随插件发布。DSH 运行于本机回环端口，未写入 cookie/launch token 到文档。

### 真实页面与真实 Token 用量

- 通过工作台把真实会话 `session-smn-m18-exec` 绑定为“预算验证席”（role `backend`）。
- 通过“预算与并发”面板保存：项目每日 Token `100`、每日唤醒 `0`（不限制）、项目并发 `4`、每席位每日 Token / 唤醒 `0`、上下文高水位 `0`（关闭）；回执显示“预算已保存。”。
- 通过 Owner API 创建目标与工作项；自动分派创建执行 Run，Outbox 真实投递工作单到 DSH 会话。脚本化模型在真实 DSH Agent loop 中读取工作单并提交报告，产生真实 `tokenUsage` 投影。
- 预算采样从基线 `432` Token 起算，下一次模型回合后新增 `432` Token，项目用量变为 `432`；超过 `100` 的限值后：
  - `project.schedule` 变为 `paused`，`pausedBy = budget`，`pauseReason = 预算/上下文达到上限：项目每日 Token 已达上限（432 / 100）`；
  - `budget.exhausted = true`，violation 为项目 `tokens`；项目活跃运行 `0`，Run 已结算；
  - 打开预算异常：`kind = budget`、`options = ['acknowledge']`；
  - 收件箱显示“预算告警 · 项目预算”，meta 显示“自动推进已暂停 · 预算/上下文已达上限”；
  - 预算面板显示告警块、项目 Token `432 / 100`、项目和席位当前用量、上下文 `0.1%`（120 / 128000）。
- 通过面板把每日 Token 提高到 `1,000,000`：`budget.exhausted = false`，预算异常自动变为 `resolved`，项目仍保持 `paused`；随后点击“恢复自动推进”，`schedule` 恢复 `running`。
- 通过“席位并发容量”表单把该席位容量从 1 调到 2：命令成功，席位行显示“并发 2”，回执“席位容量已保存。”。
- 页面无 pageerror/console error。

### `SIGKILL` 重启保持

- 把每日 Token 改为 `1`：已有项目用量超过限值，项目自动暂停并打开预算异常（`pausedBy = owner`，因为由 owner 的 `policy.update` 命令触发自动暂停；暂停原因仍明确为预算超限）。
- 用 `kill -9` 杀掉 DSH 进程后，以同一 `DSH_HOME`、同一 probe 与模型服务重启：
  - `schedule` 仍为 `paused`，暂停原因、预算策略、已有预算用量与预算异常均保持；
  - 重启后核对：项目 Token `432`、项目唤醒 `2`、席位 Token `432`、`tokenTotal = 864`、`pressureTokens = 120`、`contextWindow = 128000`，预算异常仍为 open；
  - 工作台收件箱仍显示“预算告警 · 项目预算”，预算面板继续显示超限告警与 `432 / 1`。
- 通过面板提高预算并恢复自动推进：预算异常自动关闭，`schedule` 恢复 `running`。
- 宽度探测（`document.documentElement.scrollWidth === innerWidth`）：375、390、768、1280、1440 全部无横向溢出。1440 下预算面板宽 1096px、双列各 519px；390 下宽 358px、单列 324px。
- 重启后页面无 pageerror/console error。

### 预算异常确认与恢复

- 再次把每日 Token 设为 `1`，自动暂停并打开预算异常；点击收件箱“知道了”：
  - notice 为“已处理：预算告警 → 知道了。”；
  - 预算异常变为 `resolved`，open 异常为 0，项目仍保持 `paused`；
- 提高预算并点击“恢复自动推进”后，`schedule` 恢复 `running`，`budget.exhausted = false`。
- 这一路径验证了“确认只关闭提示、不自动恢复调度”，以及预算回落后残留异常会被自动关闭。

### 真实 DSH 的边界

- 本轮真实 DSH 验证聚焦 Token 预算采样与自动暂停、预算异常、`SIGKILL` 重启保持、面板编辑与恢复；唤醒预算的自动暂停与上下文高水位由 `tests/budget-flow.test.mjs` 使用可控投影覆盖，因为脚本化模型的真实 `contextPressure` 只有 120 / 128000（约 0.1%），无法触发最小正阈值 1%。真实 DSH 中已观察到 `contextPressure` 被采样并记录，说明投影读取链路可用。
- 真实 DSH 的模型是本地确定性脚本化模型，不验证真实模型的推理质量或成本差异。
- 预热/升级前已有的 Token 用量在首次采样时作为基线，不计入升级后的预算；这是为了避免升级时把历史成本当成新一天的用量。
- 真实 DSH 验证没有使用临时 projection 调试探针作为产品行为；临时探针仅用于确认公开投影值是扁平 `tokenUsage` 形状，随后 BudgetManager 已兼容该真实形状。

## 界面与截图

- `docs/workbench-m2-2-budget.png`：1440px“预算与并发”面板（1096×608，面板局部）。
- `docs/workbench-m2-2-paused.png`：预算超限、预算异常、暂停状态与完整工作台（1440×1800）。
- `docs/workbench-m2-2-mobile.png`：390px 预算面板（358×1101，面板局部）。

## 限制与未实现项

- 本轮未创建新的公开 Release；`package.json` 仍为 `0.1.1`，最新公开 Release 为 v0.1.1，生产 profile 仍为 v0.1.0。
- 席位预算使用 `policy.budgets.seat` 的每席位默认上限，尚未支持单个席位独立覆盖；席位并发按席位独立配置（`capacity.maxRuns`）。
- Token 预算依赖 DSH `tokenUsage` 投影；投影不可用时不会估算 Token 用量，但 `contextPressure` 仍可独立触发上下文高水位。
- BudgetManager 每 3 秒采样一次，Token/上下文超限的自动暂停最多有约一个采样周期的延迟；唤醒预算在 `run.delivered` 事件所在命令内即时检查。
- 日期切换采用“首次采样建立基线”的近似：UTC 零点到第一次采样之间的 token 用量可能不计入新一天。
- 项目因其他原因已暂停时，不会额外打开预算异常；预算面板仍显示超限告警。收件箱“知道了”只关闭提示，恢复仍需 owner 调整预算后显式操作。
- 项目并发上限只排队，不建立异常；活跃运行包含执行与评审运行，因此并发为 1 时评审也必须等执行 Run 结束。
- 真实 DSH 验证未触发上下文高水位（脚本化模型 pressure 约 0.1%），也未在真实 DSH 上触发唤醒预算耗尽；两者由集成测试覆盖。
- 未实现 M2-3 约束分级、M2-4 完整移动端交互、M2-5 会话内视图/诊断时间线、M2-6 完整空/加载/失败态；本轮只验证预算面板在 375–1440 宽度的无横向溢出与 390px 布局。

## 文件

- [client.js](../client.js)
- [host/domain/model.js](../host/domain/model.js)
- [host/application/actor.js](../host/application/actor.js)
- [host/application/budget-manager.js](../host/application/budget-manager.js)
- [host/core-service.js](../host/core-service.js)
- [host/adapters/sessions.js](../host/adapters/sessions.js)
- [tests/budget-flow.test.mjs](../tests/budget-flow.test.mjs)
- [tests/domain.test.mjs](../tests/domain.test.mjs)
- [tests/core-service.test.mjs](../tests/core-service.test.mjs)
- [tests/adapters.test.mjs](../tests/adapters.test.mjs)
- [UI 动效与 unslop 记录](UI-MOTION.md)
- [M2-1 验证记录](VERIFICATION-M2-1.md)


## 后续补齐（2027-01-02，任务 15 真实 DSH 缺口验证）

真实 DSH 唤醒预算与上下文高水位此前只由 `tests/budget-flow.test.mjs` 覆盖，本轮已用 `tests-e2e/real-dsh-gaps/run.mjs` 补齐：项目每日唤醒上限设为 1 时，真实 `run.delivered` 计入唤醒后项目自动暂停并打开 `budget` 异常；脚本化模型上报 usage `prompt_tokens=2000`、`contextWindow=128000`，真实预算采样记录 `pressureTokens=2000` 并达到 1% 上下文高水位后自动暂停、打开预算异常。详见 [VERIFICATION-REAL-DSH-GAPS.md](VERIFICATION-REAL-DSH-GAPS.md)。
