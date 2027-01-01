# M2-6 页面空/加载/失败态与卸载清理验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2027-01-01T04:45Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless。<br>
验证范围：工作台与旧“目标与任务”页的加载、空、失败与重试状态；目标/席位/运行/规约/诊断等列表的空态下一步；会话工作视图与诊断面板的加载/失败/重试；底部详情、更新轮询、会话工作请求与诊断请求的卸载清理。

## 实现范围

### 加载、空与失败状态

- **工作台加载**：`core` 尚未返回时显示带 `role="status"` 的“正在读取工作台…”；刷新时保留旧数据并把概览刷新按钮改为“刷新中…”。
- **目标与任务加载**：旧目标页在 `state` 为空且 `loading` 时显示带 `role="status"` 的“正在读取目标与任务…”。
- **空目标下一步**：工作台空目标块保留事实文案，并新增“新建第一个目标”按钮，点击后滚动并聚焦 `#smn-objective-title`；旧目标页空态新增“创建第一个目标”，聚焦 `#smn-goal-title`。两处按钮均为普通按钮，原有表单主按钮仍是该页唯一 primary。
- **空收件箱文案**：对齐页面方案的“没有需要你处理的事”；空收件箱不制造额外动作。
- **会话列表**：首次加载且无席位时显示带 `role="status"` 的“正在读取 DSH 会话…”，选择器同时显示“读取会话中…”；列表失败时在席位面板显示带 `role="alert"` 的错误和“重试”，重试复用工作台 `refreshCore` 并恢复；候选会话为空且列表中已有会话时提示已绑定或带父级/来源，避免把“没有可绑定会话”误解为加载失败。
- **诊断与会话视图**：保留 M2-5 的加载、失败重试、空时间线与空工作项文案；会话视图初始加载显示带 `role="status"` 的“正在读取当前会话的工作…”；两者失败均显示 `role="alert"` 错误和重试。
- **更新横幅**：检查中显示“正在检查 GitHub 上的新版本…”，失败显示“检查更新失败”与“重试”，强制检查恢复后错误清除。
- **工作台核心读取失败**：`core` 缺失时显示 `role="alert"` 错误和“重试”，不显示空白工作台。
- **加载表达**：不引入旋转 spinner、骨架屏或循环动画；用文字状态行 + `role="status"`，延续安静的工作台语言。

### 卸载清理

- 既有清理保持：`useMediaQuery` 的 `change` 监听、更新中状态的 2 秒轮询、`workbenchRequestListeners`、工作台聚焦 `requestAnimationFrame`、底部详情 `keydown`/`body.style.overflow`，以及旧页面/会话/诊断 effect 的取消标记。
- 新增：诊断面板与会话工作视图的**初始加载**使用 `AbortController`，effect 清理时中止在途 `fetch` 并忽略 `AbortError`；诊断面板在 revision/筛选变化重载时也会中止旧请求。
- 2 秒更新轮询仍在组件卸载时 `clearInterval`；轮询请求使用既有 `checkUpdate`，不新增全局定时器。

## 自动化测试结果

- `pnpm test`：**138 项通过**，0 失败；`pnpm run check` 通过。M2-6 只改动 `client.js` 的状态与清理逻辑，未改变 Host/领域契约，因此既有 138 项测试保持不变。
- 客户端状态与卸载行为由下方真实 DSH 浏览器验证覆盖；M2-4/M2-5 已覆盖移动端视图、会话内工作视图与诊断时间线。

## 真实 DSH 验证

隔离环境：临时 `DSH_HOME`、临时工作目录、自定义 web profile `next-m26`、本仓库 `link:` 安装、临时 probe 与本地脚本化模型（loopback `openai-completions`）。probe 注册真实工作区并创建 2 个真实普通会话（A/B），先用普通消息预热使侧栏可见，再重命名。验证不调用外部模型供应商，不把 launch token、Cookie 或会话文本写入证据。

验证脚本执行 **38 项检查**，全部通过：

1. **延迟加载**：同时挂起 core bootstrap、旧 bootstrap、core sessions、diagnostics 与 update 请求；打开面板后分别验证“正在读取工作台…”、“正在检查 GitHub 上的新版本…”与目标页“正在读取目标与任务…”的 `role="status"` 状态；释放 core 后验证席位面板“正在读取 DSH 会话…”、选择器“读取会话中…”与诊断“正在读取诊断…”。
2. **空态与下一步**：验证空收件箱“没有需要你处理的事”、空目标事实 + “新建第一个目标”、空运行、空规约、空席位与空预算席位提示；点击“新建第一个目标”后焦点落到 `smn-objective-title`；释放 sessions 后显示空席位与真实会话选项；释放 diagnostics 后显示“没有记录到错误。”与 `project.created` 基线时间线；释放旧 bootstrap 后空目标页显示事实 + “创建第一个目标”，点击后焦点落到 `smn-goal-title`。
3. **失败与重试**：分别拦截并中止 core bootstrap、旧 bootstrap、core sessions、update 与 diagnostics；验证错误块 `role="alert"`、可操作“重试”、核心/目标/会话/更新/诊断全部在解除拦截后恢复。核心与目标测试中两类 bootstrap 同时失败、分别重试并分别恢复。
4. **会话工作请求清理**：挂起 `/core/session-work`，打开会话 A 的“工作”标签，验证加载状态；切换到会话 B 后，请求在客户端被 `AbortController` 中止，`fetch` 记录 `aborted=true` 且错误名为 `AbortError`。
5. **诊断请求清理**：打开诊断并完成一次加载；挂起新的诊断刷新请求，点击“刷新”后切换到会话 A 卸载工作台，验证该请求 `aborted=true` 且错误名为 `AbortError`。
6. **更新轮询清理**：将 `/update` 模拟为 `inFlight` 状态，验证升级横幅显示“正在升级到 v0.1.2…”；卸载工作台前轮询请求数为 2（初始 + 至少一次 2 秒轮询），卸载后立即为 2，等待 3.2 秒后仍为 2；工作台标题已消失。
7. **移动端详情卸载**：390px 下点击“移动端详情清理验证项”打开底部详情，浏览器内 `document` 的 keydown 监听器计数从 0 增至 1、`body.style.overflow` 从空串变为 `hidden`；点击“关闭”后监听器计数回到 0、滚动锁恢复为空串、`dialog` 已移除。
8. **页面错误**：无 pageerror；控制台仅有 5 次预期网络中止（核心/旧 bootstrap 各 1、会话列表、更新、诊断各 1），无其他 console error。

### 真实 DSH 的限制

- 客户端单元测试基础设施未引入 jsdom/React 测试库；本轮客户端状态与清理行为由真实浏览器验证，Host/领域契约继续由 138 项 Node 测试覆盖。
- 卸载时中止的是会话工作视图与诊断面板的初始加载请求；用户主动点击的“刷新”与“加入项目”请求在组件卸载后仍由请求自身完成（组件已卸载时 React 忽略状态更新），未专门为这两类用户动作增加取消令牌。
- 加载态使用文字状态行而非骨架屏或旋转指示器；这是既有安静控制台风格的选择。
- 席位与规约的空态由紧邻的绑定/新增表单承担下一步动作，没有额外增加第二个按钮；目标空态新增了明确的聚焦按钮。
- 验证在隔离 `link:` 安装下进行，更新横幅显示“当前安装方式不支持一键升级”；更新失败/恢复使用浏览器路由拦截，不模拟真实下载或热更新。
- 宿主资源（OutboxWorker、TimerManager、BudgetManager、SeatToolManager 的 `stop`/监听器释放）在 M0-7/M1 系列已有生命周期验证，M2-6 未重复做真实插件禁用/启用；本轮重点验证客户端监听器、轮询与请求清理。
- 未新增 Release；`package.json` 仍为 `0.1.1`，最新公开 Release 为 v0.1.1。

## 界面与截图

- [工作台加载态（1440）](workbench-m2-6-loading.png)
- [目标页加载态（1440）](workbench-m2-6-goals-loading.png)
- [工作台空态（1440）](workbench-m2-6-empty.png)
- [工作台空目标下一步与空状态（1440）](workbench-m2-6-empty-objectives.png)
- [目标页空态与下一步（1440）](workbench-m2-6-goals-empty.png)
- [工作台核心读取失败（1440）](workbench-m2-6-core-error.png)
- [会话列表读取失败与重试（1440）](workbench-m2-6-sessions-error.png)
- [更新检查失败与重试（1440）](workbench-m2-6-update-error.png)
- [会话工作视图加载态（1440）](workbench-m2-6-session-loading.png)
- [移动端详情卸载清理验证（390）](workbench-m2-6-mobile-detail.png)

## 文件

- [client.js](../client.js)
- [docs/UI-MOTION.md](UI-MOTION.md)
- [docs/ROADMAP.md](ROADMAP.md)
- [docs/DETAIL.md](DETAIL.md)
- [M2-5 验证记录](VERIFICATION-M2-5.md)
