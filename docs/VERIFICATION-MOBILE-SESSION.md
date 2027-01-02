# 移动端详情抽屉与会话工作视图自动刷新验证记录（后续目标 P1 任务 11）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；原型对齐证据生成于 `2027-01-02T03:42:28Z`–`2027-01-02T03:43:43Z`，M1-8 证据生成于 `2027-01-02T03:45:17Z`，M3-4 升级回归证据生成于 `2027-01-02T03:45:31Z`–`2027-01-02T03:46:36Z`，M3-2 容量回归证据生成于 `2027-01-02T03:46:39Z`–`2027-01-02T03:47:06Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless。<br>
验证范围：≤640px 工作台底部详情抽屉直接处理开放异常并可进入完整详情；会话内“工作”视图的页面可见时自动刷新、隐藏暂停、旧响应丢弃与离开清理。

## 实现

### 移动端详情抽屉可操作

- ≤640px 工作台工作项行现在打开既有 `MobileDetailSheet`（`role="dialog"`、`aria-modal`、关闭/`Escape`/遮罩关闭、body 滚动锁、`prefers-reduced-motion` 关闭动画），不再直接跳到完整工作项详情页；完整详情页仍由收件箱“查看工作项”、深链以及抽屉内“查看完整详情”进入（桌面行仍打开完整详情页）。
- 抽屉在原有只读信息（目标、等待、角色/阶段/任务类型、路径/动作、能力、席位、运行、评审、验收标准、依赖）之后新增“待你决定”区：展示该工作项的开放异常、异常摘要/提示与 `exception.options` 对应按钮；按钮复用 `exception.resolve` 命令与 `EXCEPTION_OPTION` 文案（批准/拒绝/重试/重新评审/解除阻塞/强制继续/取消工作项/知道了/继续等待）。
- 拒绝与取消工作项使用行内二次确认（确认/返回），其它动作直接提交；提交期间按钮按 `busy` 禁用。提交后不关闭抽屉，页面刷新带动抽屉按 item id 继续显示更新后的状态、异常与 `已处理：…` 提示；失败时显示错误。决策按钮在移动端为 44px 最小高度。
- 抽屉底部提供“查看完整详情”，点击会关闭抽屉并打开完整 `WorkItemDetailPage`。
- 工作台聚焦桥（会话内“在工作台查看”等）在移动端改为打开抽屉；工作台 `focusItemId` 不再跳转完整详情页。项目切换时关闭抽屉。

### 会话内“工作”视图自动刷新

- `SessionWorkView` 在文档可见时每 **5000ms** 静默请求 `/core/session-work`；不设置 `loading`，因此没有加载闪烁，旧数据保持显示。失败时设置错误条但保留已有数据，后续成功清除错误；手动“刷新”仍显示“刷新中…”。
- `visibilitychange` 隐藏时跳过轮询，重新可见时立即补一次刷新；页面隐藏期间不请求。
- 手动刷新、加入项目或切换项目正在进行时不发起轮询；每次请求递增序号并校验目标 `sessionId`/`projectId` 与挂载状态，丢弃过期响应，避免切项目/切会话/卸载后旧响应覆盖新数据。
- 离开视图时清理 `setInterval`、`visibilitychange` 监听；卸载后的轮询响应不会写状态。
- 元信息追加“自动刷新”与上次更新时间（`formatClock`），根节点暴露 `data-auto-refresh-ms="5000"` 与 `data-last-updated` 供验证。
- 视图仍只读、无聊天/审批输入框；“打开完整工作台”、按项“在工作台查看”和手动刷新保持。

## 验证方法

- 真实 DSH 隔离 `next-proto` 原型对齐脚本新增一个仅存在于临时 profile 的 probe：创建真实工作区（标题为临时目录名）和一个带标题“工作视图验证会话”的会话；因 DSH 默认模型在隔离 profile 中不可用，脚本同时在临时 profile 通过 `--patch` 配置本地回环 scripted 模型并发送一次预热 prompt 使会话进入侧栏（不访问外部 provider，probe 与脚本模型不随插件发布）。
- 390×844 下在“备份复核”项目打开“备份恢复演练”工作项行（此前桌面步骤已拒绝其门禁，处于 `gate_rejected`），核对抽屉有“重试/取消工作项”按钮、44px 高度与“查看完整详情”；点击“重试”，核对抽屉保持、出现“已处理：门禁被拒绝 → 重试”，并通过 Owner API 核对该异常 `state=resolved`、`decision.value=retry`；点击“查看完整详情”核对进入完整详情页并显示该工作项标题。
- 在 1440×1000 下通过侧栏搜索打开“工作视图验证会话”，切到“工作”标签，核对初态为未绑定；记录 `/core/session-work` 请求数（1），通过 Owner API 把该会话绑定为“会话视图验证席”，等待页面自动变为 `data-session-state="bound"` 且显示该席位名；核对请求数变为 2、`data-auto-refresh-ms=5000`，期间未点击“刷新”。
- 点击“对话”标签离开工作视图，等待 6.5 秒后再次统计，`/core/session-work` 请求数保持 2，证明自动刷新随视图卸载停止。
- 页面 0 pageerror、0 console error。

## 测试

- `pnpm test`：**233 项通过**，0 失败（本轮只改 `client.js` 与真实 DSH 验证脚本，未新增后端命令或领域测试；原 233 项保持通过）。
- `pnpm run check`：通过（含 `tests-e2e/proto-alignment/probe/*.js` 语法检查）。
- **真实 DSH 原型对齐**：**71/71**，0 pageerror、0 console error。新增 5 项检查：
  1. 移动端详情抽屉可直接处理开放异常并提供完整详情入口（决策按钮 44px）；
  2. 移动端抽屉提交决策后保持打开并刷新异常状态（`gate_rejected` → 重试，`exception.resolve` 结果与工作项刷新）；
  3. 移动端抽屉可进入完整工作项详情页（显示“备份恢复演练”）；
  4. 会话内“工作”视图自动刷新并显示外部席位绑定（未绑定 → 已绑定，请求 1→2，`data-auto-refresh-ms=5000`）；
  5. 离开会话工作视图后停止自动刷新（6.5 秒内请求数保持 2）。
- **M1-8**：10 个场景 180 项通过；证据生成于 `2027-01-02T03:45:17Z`。
- **M3-4**：29/29 通过；无 pageerror、无 console error。
- **M3-2**：27/27 通过；容量夹具、崩溃三边界、8 路并发与读模型重建保持通过。

## 证据与文件

- [client.js](../client.js)（`MobileDetailSheet` 决策区/完整详情入口、工作台移动端打开抽屉、`SessionWorkView` 自动刷新与清理）
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [tests-e2e/proto-alignment/probe/index.js](../tests-e2e/proto-alignment/probe/index.js)（临时工作区/会话探针）
- [proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- [m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)
- [m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)
- 截图：[proto-workbench-mobile.png](proto-workbench-mobile.png) 等随本轮 71/71 运行刷新。
- [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)、[VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)、[VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)、[VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)

## 限制

- 自动刷新是**页面可见时的 5 秒轮询**，不是服务端推送或 WebSocket 订阅；隐藏标签页不轮询，恢复可见时补一次；最坏可见延迟约 5 秒。
- 会话视图的轮询请求失败只显示错误并保留旧数据，不会自动退避；下一轮仍会按 5 秒尝试，手动“刷新”可立即重试。
- 移动端抽屉只为工作台工作项行打开；收件箱“查看工作项”、深链和桌面行仍进入完整详情页。抽屉只展示该工作项的基本信息与开放异常处理，不提供依赖编辑、手动分派或运行历史；需要这些操作时点“查看完整详情”。
- 抽屉与完整详情页一样只处理 `workItemId` 等于该工作项的开放异常；预算告警等无工作项异常仍在收件箱处理。
- 自动刷新状态不写入 URL 或项目数据；`data-last-updated` 只在当前视图内存中。
- 验证用的脚本模型仅用于让会话进入 DSH 侧栏；真实模型回合内容、触屏软键盘和 iOS Safari 不在本轮验证范围。
- 未创建新 Release，未改动生产 profile；生产 GUI 上公开 v0.1.1 不显示这些新功能。
