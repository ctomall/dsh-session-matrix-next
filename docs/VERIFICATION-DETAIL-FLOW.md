# 工作项详情与目标流程体验验证记录（后续目标 P1 任务 9）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；原型对齐证据生成于 `2027-01-02T02:58:09Z`–`2027-01-02T02:59:09Z`，M3-4 升级回归证据生成于 `2027-01-02T02:54:57Z`–`2027-01-02T02:56:02Z`，M3-2 容量回归证据生成于 `2027-01-02T02:54:57Z`–`2027-01-02T02:55:23Z`，M1-8 证据生成于 `2027-01-02T02:56:04Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：面板内深链、详情页直接决策、任务树/流程视图与画布状态保留、目标流程缩放/平移、依赖路径高亮。

## 实现

### 面板内深链

- 当前面板状态写入 URL 哈希 `#smn-matrix?tab=…&project=…&objective=…&view=…&selected=…&item=…&zoom=…&x=…&y=…`；只有目标页编码 `objective`、`view`、`selected`、缩放平移；详情打开时编码 `item`。全部项目工作台使用 `project=__all__`。
- 状态变化通过 `history.replaceState` 写回（120ms 合并），不新增浏览器历史条目；监听 `hashchange`，粘贴/修改哈希可在当前页面直接应用。
- 初始化优先处理会话内“打开完整工作台”的待处理请求；没有待处理请求时读取深链并恢复项目、页签、目标、流程/任务树、选中项、详情和缩放的平移。无效的页签/视觉值忽略并回到默认值。
- 深链是 DSH 主面板内的状态，不是新的服务端路由；如宿主未自动打开插件面板，需要先点击“会话矩阵 Next”。

### 详情页直接决策

- `WorkItemDetailPage` 接收 `onResolveException`；当该工作项存在开放异常时，在“状态与信息”之前显示“待你决定”卡片，展示异常类型、摘要、提示和 `exception.options` 对应的按钮（批准/拒绝/重试/重新评审/解除阻塞/强制继续/取消工作项/知道了/继续等待）。
- 拒绝与取消工作项先显示内联确认区，确认后才提交；其它操作直接提交。提交复用既有 `exception.resolve` 命令（`reason: 工作台收件箱处理`），成功后保持当前详情页，刷新核心快照、详情与活动时间线；后续自动生成的异常（例如门禁拒绝后的 `gate_rejected`）会在同一卡片继续显示。
- 预算告警等没有 `workItemId` 的异常不出现在详情页，仍在工作台收件箱处理。

### 视图与画布状态保留

- 目标视图模式（流程/任务树）、选中工作项、流程缩放平移从 `GoalsPage` 提升到 `MatrixNextPage`；详情打开时 `GoalsPage` 卸载但父组件保留这些状态，返回后保持原视图、选中项与画布变换。
- 目标切换与项目切换会重置选中项和画布变换；标签页切换不丢失目标视图状态。任务树标题改为按钮，可直接进入工作项详情；详情内点击依赖跳转到相邻工作项时，目标页选中项同步更新。
- `TargetFlow` 新增受控 `transform` 与 `onTransformChange`；桌面端（>760px）可用，移动端使用静态纵向列表并隐藏缩放控件。

### 流程布局、缩放/平移与依赖高亮

- `v3FlowLayers` 改为按依赖拓扑分层（最长依赖链深度），门禁项保持在最后层；仅无依赖项连接根目标，其余连线来自真实 `item.dependencies`（过滤掉当前布局中位置更靠后的异常依赖）。
- 缩放范围 0.6–1.6，步长 0.1；提供“−”“+”“重置流程视图”按钮和百分比读数；平移范围为 ±1600，拖动画布空白处平移，节点和表单控件不启动拖拽。桌面端指针捕获，移动端禁用拖拽。
- 依赖高亮取当前节点及其上游依赖闭包：悬停、键盘聚焦、选中（详情返回后）或深链 `selected` 均可触发；路径节点与连线加 `.is-path`，其余节点/连线在 `.has-focus` 下淡化；根节点随路径高亮。流程卡显示“拖动空白处平移画布；悬停或选中节点高亮其依赖路径。”提示。
- 不提供手工拖拽改布局或依赖、下游影响高亮或节点拖拽；这符合“布局由引擎决定、变更只走依赖/计划命令”的设计约束。

## 测试

- `pnpm test`：**226 项通过**，0 失败（本轮未新增后端命令或领域模型改动，沿用上一轮 226 项）。
- `pnpm run check`：通过。
- **真实 DSH 原型对齐**：**61/61**，0 pageerror、0 console error。新增 9 项检查：
  1. 工作项详情直接展示开放异常与决策动作；
  2. 详情页拒绝决策二次确认后刷新状态（拒绝后生成 `gate_rejected` 并继续显示重试/取消）；
  3. 目标流程提供缩放、重置与拖拽平移提示；
  4. 节点悬停高亮其依赖路径；
  5. 目标流程支持缩放与拖拽平移；
  6. 从任务树打开详情返回后保留任务树视图；
  7. 详情返回后保留流程缩放与平移状态；
  8. 工作项详情写入可分享深链（`tab/project/objective/view/item`）；
  9. 新页面通过深链恢复详情并在返回后回到目标流程。
  此外原有“工作项详情直接展示开放异常”“目标流程节点打开独立工作项详情页”等检查继续通过。
- **M1-8**：10 个场景 180 项通过；证据生成于 `2027-01-02T02:56:04Z`。
- **M3-4**：29/29 通过；自动引擎/详情流程改动不影响旧 v2/v3 数据升级、回滚、旧版本写入与 v4 只读；无 pageerror、无 console error。
- **M3-2**：27/27 通过；有界首屏 35,355 字节、恢复约 824ms，前端交互改动不改变数据载荷。

## 证据与文件

- [client.js](../client.js)（深链、详情决策、目标视图状态、`TargetFlow` 缩放/平移/高亮、任务树入口）
- [tests-e2e/proto-alignment/run.mjs](../tests-e2e/proto-alignment/run.mjs)
- [proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- [m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- [m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)
- [m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)
- 新截图：[proto-item-decision-desktop.png](proto-item-decision-desktop.png)、[proto-item-deep-link.png](proto-item-deep-link.png)、[proto-target-flow-highlight.png](proto-target-flow-highlight.png)
- [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)、[VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)、[VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)、[VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)

## 限制

- 深链为面板内 URL 哈希，不是独立服务端路由；如 DSH 未自动选中插件面板，打开链接后仍需点击“会话矩阵 Next”；哈希不写入项目聚合或 `localStorage`，清理哈希或打开基础 URL 会回到默认全部项目工作台。
- 流程画布只支持缩放与平移，不支持拖拽节点改布局、拖拽改依赖或下游影响高亮；缩放/平移状态只在当前面板和 URL 中保留，切换项目或目标会重置。
- 移动端（≤760px）：流程保持纵向静态列表，缩放控件隐藏，不提供触摸缩放/平移手势。
- 详情页只处理 `workItemId` 等于当前工作项的开放异常；预算告警无工作项仍在收件箱处理；拒绝/取消需要二次确认，其他决策直接提交。审计 `reason` 仍沿用“工作台收件箱处理”，入口可在事件与诊断中区分。
- 深链不改变权限；详情决策仍以 owner 身份提交既有 `exception.resolve`，读取失败与普通详情页一样显示错误与重试。
- 本轮未创建新 Release，未改动生产 profile；生产 GUI 上已安装的公开 v0.1.1 不显示这些新功能。
