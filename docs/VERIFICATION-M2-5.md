# M2-5 会话内工作视图与诊断时间线验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2027-01-01T04:32Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless。<br>
验证范围：真实 DSH 会话头部 View 标签行的“工作”视图（已绑定/未绑定/加入项目/读取失败与重试）、工作台诊断摘要、Outbox/定时器/事件保留量、最近错误、按工作项筛选的事件时间线、空时间线、诊断读取失败与重试，以及 390px 和 1440px 的布局与触控目标。

## 实现范围

### Host 只读投影

- `CoreService.sessionWork(sessionId)`（`host/application/session-work.js`）：仅 owner 可调用。
  - 已绑定席位：返回项目摘要、席位名/角色/容量、调度状态、该席位相关的非终态工作项，以及每项的 `waitingOn`、截止时间、当前 Run（按该席位筛选）和最近一次汇报摘要。汇报只投影 `runId/status/summary/createdAt`，不返回成果引用、检查项或原始 payload。
  - 截止时间只取与当前 `waitingOn` 匹配的活动定时器（`run.sla`、`review.sla`、`run.retry`）；已汇报 Run 的旧 SLA 定时器不会再显示为截止时间。
  - 未绑定席位：只返回当前项目、角色目录（id 与能力）和加入默认值（默认执行角色 `backend`、由会话尾号生成的席位名），不返回其他席位、项目工作项或事件。
- `CoreService.diagnostics({ itemId, limit })`（`host/application/diagnostics.js`）：
  - 摘要：项目 revision、调度状态（运行/暂停、分派模式、隔离席位数）、Outbox 计数（pending/inflight/done/failed、最老待执行、最近失败）、定时器（总数/活动/已触发、最近到期时间与类型、逾期数）、事件保留量（total/retained/matching/timelineShown、最旧/最新 seq、保留模式）、最近错误（Outbox 失败与 `run.failed`，最多 5 条）。
  - 时间线：按 seq 倒序返回最近事件，展示安全标题、摘要、来源类别、actor 类型、关联工作项/Run 与异常类型；不返回事件 payload、actor 对象、会话 ID 或投递 payload。WorkItem 过滤会解析 `workItem.*` 的 id、`run.*`/`review.*` 的 runId、`exception.*` 的 workItemId 和定时器 refId。
  - 校验：未知工作项返回 404 `not_found`；limit 只接受 1–100 的整数，否则 400 `invalid_command`。
- Owner-only GET 路由：`/session-matrix-next/api/core/session-work?sessionId=...` 与 `/session-matrix-next/api/core/diagnostics?itemId=...&limit=...`；仍由 `/core/*` 的 owner 守卫保护。

### Client 会话内“工作”视图

- 在 `conversation.view`（kind `list`，scope `session`）注册 `session-matrix-work`，order 20，label “工作”；在真实 DSH 0.4.0-alpha.1 的“对话 / 轨迹 / 工作”标签行中显示。
- `SessionWorkView` 使用与工作台一致的中性表面、字号与状态点，不新增颜色、字体或循环动效。
  - 已绑定：当前职责（席位、角色、并发）与当前工作项（标题、状态、等待原因、截止时间、当前 Run 代次、最近汇报摘要）；提供“刷新”“打开完整工作台”，以及每项的“在工作台查看”。
  - 未绑定：显示“此会话尚未加入项目”，展示只读的当前项目、角色选择（默认 `backend`，附角色能力提示）、可编辑的席位名称和“加入项目”。加入复用 owner 命令 `seat.bind`（与团队页“绑定当前会话”同一条命令），成功显示“已加入项目：当前会话已绑定席位「…」。”。
  - 读取失败：显示只读提示与“重试”，不显示空白页；已有数据时保留旧数据并显示错误与重试。
  - 不提供聊天输入框、编辑、审批或分派按钮；插件根节点 `.smn-session` 内没有 `input`/`textarea`/`contenteditable`。DSH 原生对话输入框仍属于宿主会话壳，位于插件视图之外。
- “打开完整工作台”通过注入的 `ctx.layout.selectPanel('session-matrix-next')` 切换到主面板。会话视图与主面板是两个独立 slot：模块内用一次性工作台请求把工作项 ID 传给已挂载或即将挂载的 `MatrixNextPage`，避免把 ID 写入 URL。工作台桌面端对目标工作项行滚动并聚焦（`data-work-item-id`），移动端直接打开对应底部详情抽屉。

### Client 诊断面板

- `DiagnosticsPanel` 位于工作台“项目规约”之后（移动端在“策略与规约”视图内），默认折叠在“诊断” `<details>` 中，低频呈现。
- 展开后显示五格摘要（项目 revision、调度、Outbox、定时器、事件保留量）、工作项筛选、刷新按钮、最近错误列表和事件时间线；时间线按 seq 倒序，显示标题、摘要、时间、来源、工作项与事件类型。
- 工作项筛选请求服务端 `itemId`；切换后摘要显示“筛选后 N 条”，时间线只保留该工作项事件。计划创建但尚未产生逐项事件的条目会显示“当前工作项还没有事件。”空态。
- 诊断读取失败显示持有操作影响的错误条与“重试”，重试成功后恢复摘要；筛选状态保留。

## 自动化测试结果

- `pnpm test`：**138 项通过**，0 失败（新增 `tests/session-views.test.mjs` 的 4 个测试：未绑定隔离、绑定视图投影、诊断时间线/筛选/安全、错误聚合；并扩展 `tests/http.test.mjs` 覆盖两个新路由和 owner 守卫）。
- `pnpm run check`：通过（Host、Client、测试适配器与 e2e 脚本语法检查）。

## 真实 DSH 验证

隔离环境：临时 `DSH_HOME`、临时工作目录、自定义 web profile `next-m25`、本仓库 `link:` 安装、临时 probe 与本地脚本化模型（loopback `openai-completions`）。probe 注册真实工作区并创建 4 个真实普通会话：执行席 A、执行席 B、评审席、未加入会话；先发送普通预热消息使其进入侧栏可见，再重命名并选择脚本化模型。验证不调用外部模型、不写入 launch token、Cookie 或会话文本到证据。

验证脚本执行 **69 项检查**，全部通过：

1. **会话读取失败与重试**：拦截 `/core/session-work` 后打开执行席 A 的“工作”标签，显示“只读视图暂时不可用，请重试”、错误条与“重试”，不是空白页；解除拦截后重试进入已绑定视图。
2. **已绑定当前工作**：执行席 A 显示席位“执行席 A”、角色 `backend`、并发 1、工作项“运行中的工作项 A”、等待“等待执行运行完成”、截止时间（run SLA 到期）与“执行 #1 · 已投递”；插件视图内无输入框，操作仅有“刷新”“打开完整工作台”“在工作台查看”。
3. **最新汇报**：执行席 B 显示“已汇报的工作项 B”“等待评审结论”“执行 #1 · 已结算”和“最近汇报 · 完成”摘要“Scripted model completed: 已汇报的工作项 B”。
4. **未绑定与加入项目**：未加入会话显示“此会话尚未加入项目”、只读项目“默认项目”、默认角色 `backend` 和默认席位名；填写“加入验证席”后加入，显示已加入提示、席位名和角色，插件视图恢复只读（无输入）；`sessionWork` API 返回绑定席位和 0 个工作项。
5. **工作台入口与聚焦**：执行席 A 点击“在工作台查看”进入主面板工作台，焦点落在 `data-work-item-id` 等于该工作项的行；从执行席 B 的会话头部点击“打开完整工作台”也进入工作台。
6. **诊断摘要**：面板显示项目 revision、调度“运行中/手动分派”、Outbox“待执行 0 · 失败 1”、定时器“3 个活动/最近到期”、事件“42 条/保留 42 条（全量）/最新 #42”，以及最近错误两条（Outbox 投递失败、运行失败，消息为缺失会话 `session-smn-m25-missing` 的真实错误）。API 返回 Outbox failed=1、timers active=3、events total=42、recentErrors=2。
7. **时间线覆盖**：API 与 UI 时间线覆盖 `workItem.assigned`、`run.dispatching`、`run.delivered`、`run.activated`、`run.reported`、`run.settled`、`review.requested`、`review.completed`、`workItem.gateRequired`、`exception.opened`、`run.failed`、`workItem.ready`、`plan.accepted` 等类型；时间线按 seq 倒序。门禁事件由高风险工作项 G、依赖完成后的 G2 与收紧风险门禁后的 L 真实产生，评审事件由绑定评审席后的独立评审真实产生。
8. **工作项筛选**：筛选“已汇报的工作项 B”后，时间线只包含 B 的执行/汇报/评审事件（含 `review.requested` 与 `review.completed`，不含 `seat.bound`）；摘要显示“已筛选”和“筛选后 13 条”；每条时间线元信息都显示 B 的工作项标题。
9. **空时间线**：通过 owner 命令 `plan.submit` 创建的计划项“计划项（空时间线）”在诊断筛选中匹配 0 条事件，UI 显示“当前工作项还没有事件。”。
10. **诊断失败与重试**：拦截 `/core/diagnostics` 后点击刷新，显示错误条与“重试”；解除拦截后重试成功恢复摘要，错误条消失。
11. **移动端**：390×844 下会话“工作”视图保持已绑定、插件视图无输入、按钮最小 44px，`documentElement.scrollWidth = innerWidth = 390`，插件根 `scrollWidth = clientWidth = 383`；诊断面板在“策略与规约”中可展开，控件最小 44px，页面无横向溢出，诊断面板宽 358px。
12. **安全与权限投影**：Session Work 未绑定响应不含其他席位或工作项；诊断时间线不包含 `payload`/`actor` 字段，诊断 JSON 不含 4 个真实会话 ID、`deliveryId` 或 `constraintSnapshot`。HTTP 路由测试验证匿名 401、非 owner 403。
13. **页面错误**：无 pageerror；浏览器控制台仅有两次预期网络中止（分别来自会话视图与诊断面板的注入失败），无其他 console error。

### 真实 DSH 的限制

- 验证使用本地脚本化模型，未调用外部模型供应商。执行席 A 的模型响应被故意挂起，因此 Run 稳定保持“已投递”以验证当前 Run 与截止时间；该 Run 在验证结束后未完成。执行席 B 的完成与评审通过由脚本化模型真实调用 `matrix_work`/`matrix_review` 产生；异常来自门禁与投递失败。
- 验证集中在会话内只读投影和诊断时间线，不验证真实模型回合内容、触屏设备、软键盘、iOS Safari 或系统手势。
- “无聊天输入框”指插件视图组件内无输入；DSH 宿主在会话壳底部仍渲染原生输入框，不属于插件视图，也不受插件控制。
- 诊断面板是只读摘要与时间线；设计稿提到的“对账在途投递”“重建读模型”“刷新保留策略”属于 M3-1 的事件保留与读模型重建范围，本轮未实现。
- 当前为单项目，未绑定视图的项目字段为只读展示，没有多项目选择器；计划项若只产生 `plan.accepted` 而没有逐项事件，按工作项筛选会得到空时间线。
- 诊断面板界面最多显示最近 100 条事件；超过时只显示最近的 100 条，摘要保留完整计数。错误消息会被截断到 200 个字符，仍可能包含导致失败的会话标识；诊断接口仅 owner 可访问，原始 payload 与投递 payload 不会返回。
- 真实浏览器验证覆盖了桌面端的“在工作台查看”焦点与“打开完整工作台”入口；移动端工作项焦点复用 M2-4 已验证的底部详情抽屉，M2-5 未单独断言该移动端跳转。非 owner 在浏览器中的会话视图/诊断渲染未单独验证，路由与 API 的 owner 守卫由 `tests/http.test.mjs` 覆盖。
- 会话“工作”视图使用手动刷新，没有实时订阅；从会话视图切换到工作台使用内存请求桥（非 URL 深链）。移动端会话头部标签由 DSH 宿主在窄屏收进“更多”菜单，本插件只注册标签，不修改宿主标签行。
- 未新增 Release；`package.json` 仍为 `0.1.1`，最新公开 Release 为 v0.1.1。

## 界面与截图

- [会话“工作”视图：当前 Run 与截止时间（1440）](workbench-m2-5-session-running.png)
- [工作项：最新汇报摘要（1440）](workbench-m2-5-session-report.png)
- [未绑定会话：加入项目（1440）](workbench-m2-5-session-unbound.png)
- [加入成功（1440）](workbench-m2-5-session-joined.png)
- [会话读取失败与重试（1440）](workbench-m2-5-session-error.png)
- [会话“工作”视图（390）](workbench-m2-5-session-mobile.png)
- [工作台聚焦工作项](workbench-m2-5-focus.png)
- [诊断摘要与时间线（1440）](workbench-m2-5-diagnostics.png)
- [按工作项筛选后的诊断（1440）](workbench-m2-5-diagnostics-filtered.png)
- [筛选后的运行/评审时间线（1440）](workbench-m2-5-timeline.png)
- [诊断空时间线（1440）](workbench-m2-5-diagnostics-empty.png)
- [诊断面板（390）](workbench-m2-5-diagnostics-mobile.png)

## 文件

- [client.js](../client.js)
- [host/application/session-work.js](../host/application/session-work.js)
- [host/application/diagnostics.js](../host/application/diagnostics.js)
- [host/core-service.js](../host/core-service.js)
- [host/http.js](../host/http.js)
- [tests/session-views.test.mjs](../tests/session-views.test.mjs)
- [docs/UI-MOTION.md](UI-MOTION.md)
- [docs/ROADMAP.md](ROADMAP.md)
- [docs/DETAIL.md](DETAIL.md)
- [M2-4 验证记录](VERIFICATION-M2-4.md)
