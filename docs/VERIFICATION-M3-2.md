# M3-2 2000 工作项 / 1e5 事件压测与崩溃演练验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；容量/崩溃/并发钻取证据生成于 `2027-01-01T05:56:00Z`，完成于 `2027-01-01T05:56:23Z`；真实 DSH 界面证据生成于 `2027-01-01T05:55:23Z`，完成于 `2027-01-01T05:55:41Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless。<br>
范围：2000 工作项 / 100,000 事件的容量夹具、批量事件重放与恢复、有界工作台视图与首屏指标、工作台列表分页、崩溃点与并发演练、读模型重建。本轮不新增页面设计，分页与“加载更多工作项”沿用现有工作台结构。

## 实现范围

### 容量夹具与事件重放

- 新增确定性夹具 `tests-support/scale-fixture.mjs`：通过真实领域 reducer 生成 1 个项目、2 个席位、1 个目标、2000 个工作项和 100,000 条事件；默认保留上限 20,000 条事件，因此基线快照覆盖 seq 1–80000，保留事件为 seq 80001–100000。夹具用 `compactAggregate()` 生成基线摘要、压缩记录与保留摘要，并通过 `recoverProjectAggregate()` 校验投影。
- 领域层新增 `applyEvents()`、`applyEventInPlace()`、`applyEventsInPlace()`：批次只克隆一次状态、逐事件校验并应用、批次结束后统一校验不变量；`applyEvent()` 保留单事件克隆与逐事件不变量校验的行为，重复/过期事件仍被跳过。
- `retention.replayFrom`、CommitStore 提交/恢复、Actor 命令准备路径改用批量应用。优化前同规模逐事件重放实测约 334 秒；现在从 80000 基线重放 20000 条保留事件恢复只需约 0.44–0.65 秒。

### 有界工作台视图与分页

- `/core/bootstrap` 新增 `view=workbench` 查询：支持 `itemLimit`（默认 50、上限 200）、`itemCursor`、`focusItemId`；默认不带参数时保持完整 snapshot 兼容行为。
- 有界视图只返回当前页工作项、当前页依赖与异常引用的最小工作项、当前页最新执行/评审运行、活跃运行、最近 20 次运行与异常引用运行，以及它们的裁决；`outbox` 只包含待执行/投递中效果；返回状态计数、按目标计数、运行/异常/Outbox/定时器计数、待投递数与 `page` 元数据。
- 游标按 `createdAt,id` 编码为不透明字符串；聚焦时把工作项放在页面中部，末页向末尾对齐，因此新建末尾项仍能看到相邻工作项；`itemLimit` 非法或游标无效返回 400。
- 客户端默认读取有界视图，首次加载只渲染 50 行；状态轨、目标进度、运行与投递计数使用服务端全量计数；工作项列表末尾增加“加载更多工作项”按钮与“已显示 X / 2000 个工作项”提示；新工作项创建后自动加载其所在页。该控件位于现有工作台内，没有新增页面或新导航。
- 诊断接口新增 `includeOptions=1`，返回排序后的全量工作项选项（`{id,title,state}`），因此工作台分页后设置诊断页的工作项筛选仍包含全部工作项。

### 崩溃、并发与读模型演练

- 新增 `tests-e2e/m3-2/`：`run.mjs` 负责容量恢复、载荷、内存、崩溃点、并发与读模型重建；`crash-child.mjs` 在子进程中使用 `AtomicFileStorage` 的 `before-write` / `after-temp` / `after-rename` 三个崩溃点注入真实 `SIGKILL`；`seed-storage.mjs` 将夹具写入隔离 DSH 的存储域文件。
- 崩溃演练在 2000 工作项 / 20000 保留事件的聚合上提交一条新增工作项命令：写入前与临时文件写后崩溃保持旧状态，重试只提交一次；rename 后崩溃文件已是新状态，重试返回 `replayed: true` 且不重复写事件；三个场景恢复后的投影摘要一致。
- 并发演练在同一大型聚合上同时提交 8 个 `workItem.create` owner 命令（每个命令使用独立 operationId，客户端式 stale revision 重试）；全部成功、每个 operation 只记录一次、事件序列连续、保留上限与基线摘要有效。
- 在恢复后的聚合上执行 `diagnostics.rebuild` 对应的 `rebuildReadModel()`，重放 20000 条保留事件并校验投影与基线摘要一致。

## 采集结果

### 夹具与查询指标

| 指标 | 实测 | 目标 / 说明 |
|---|---|---|
| 夹具构建（2000 项 / 100000 事件） | 约 3.7 秒 | 一次生成基线 + 保留事件 |
| 夹具快照大小（snapshot） | 1,189,341 字节（约 1.13 MiB） | 2000 项压缩后 snapshot |
| 夹具持久化大小（aggregate） | 6,319,641 字节（约 6.0 MiB） | 基线快照 + 保留事件 + snapshot |
| 基线快照 | 1,189,340 字节 | seq 1–80000 |
| 保留事件 | 20000 条，约 3.94 MB | 上限 20000 |
| 全量 bootstrap 载荷 | 1,190,329 字节（HTTP 1,194,331） | 超过 200KB，仅作兼容读取 |
| 有界工作台首屏载荷（50 项） | 33,588 字节（HTTP 33,690） | **低于 200KB** |
| 有界视图构建耗时 | 首屏 16ms / 第二页 3ms；HTTP 8–11ms | 本地单机 |
| 真实 DSH 工作台首屏出现（点击插件到工作台可见） | 162ms（本次证据；前一次试跑 389ms） | **低于 1s 目标（本地隔离）** |
| 第二页 / 聚焦页 HTTP 载荷 | 33,701 / 33,809 字节 | 均低于 200KB |
| 从基线 + 保留事件恢复 | 646ms（钻取）/ 645–717ms（子进程） | **低于 10s** |
| 内存（GC 后 heapUsed） | 18,936,920 字节（约 18.1 MiB）；RSS 约 147 MiB | heap 低于 20 MiB 目标，检查阈值 40MB |
| 真实工作台新增工作项 | 1905ms（命令 + 刷新 + 新页聚焦） | 2000 项规模下正常写入 |
| 读模型重建 | 845ms，重放 20000 条，`changed=false`，摘要与基线一致 | 从基线 + 保留事件校验投影 |

### 崩溃演练（真实 `SIGKILL`）

| 崩溃点 | 恢复耗时 | 崩溃后文件状态 | 重试结果 | 恢复后摘要 |
|---|---|---|---|---|
| before-write | 720ms 打开 + 869ms 重试 | commitSeq 100000、2000 项、无新操作 | 提交成功一次，replayed=false | `sha256:1c772e50…` |
| after-temp | 719ms 打开 + 877ms 重试 | commitSeq 100000、2000 项、无新操作 | 提交成功一次，replayed=false | `sha256:1c772e50…` |
| after-rename | 744ms 打开 + 1ms 幂等重试 | commitSeq 100001、2001 项、操作已存在 | replayed=true，不重复 | `sha256:1c772e50…` |

三个场景恢复后均满足：保留事件 20000 条、baseSeq 80001、事件序列连续、基线摘要校验通过、新操作只出现一次、2000 → 2001 个工作项且无丢失。所有恢复 + 重试耗时均低于 10 秒。

### 并发演练

- 8 个工作线程并发提交 `workItem.create`，每个使用独立 operationId；共尝试 36 次提交（每个工作线程 1–8 次，包含 stale revision 重试），全部最终 `replayed=false`。
- 最终 commitSeq / lastSeq = 100008，工作项 2008，baseSeq 80008，保留事件 20000，压缩事件 80008，事件序列连续；8 个并发操作各出现一次；耗时约 6.4 秒（含打开 648ms）。
- 并发后的基线摘要校验与快照摘要已记录在 `tests-e2e/m3-2/evidence/m3-2-evidence.json`。

### 真实 DSH 界面验证（16 项检查全部通过）

隔离 profile `next-m32`、DSH `127.0.0.1:45617`；通过 `seed-storage.mjs` 将 2000 工作项 / 100000 事件夹具写入 `dsh_session_matrix_next_core.json`；浏览器打开真实插件面板（首次打开时关闭 DSH 的欢迎登录弹窗，未登录/未使用模型）。

- 全量 `/core/bootstrap` 仍返回 2000 项且载荷 1.19MB；工作台改用 `?view=workbench&itemLimit=50`，响应 33,690 字节，`page.total=2000`、`returned=50`、`hasMore=true`。
- 首屏渲染 50 行，状态轨显示“2000 项”，目标进度显示“0 / 2000 完成”，加载更多按钮和“已显示 50 / 2000 个工作项”提示出现；1440px 无横向溢出。
- 点击“加载更多工作项”后渲染 100 行，提示“已显示 100 / 2000 个工作项”，第二页请求带 `itemCursor` 且响应 33,701 字节。
- 通过工作台表单新增“容量演练新增工作项”：命令、刷新与自动定位合计 1905ms；页面显示“2001 项”“0 / 2001 完成”，新工作项出现在定位页（50 行上下文），表单清空，1440px 无横向溢出；API revision 100002。
- 设置诊断页的筛选器在分页后包含 2002 个选项（2001 个工作项 + “全部事件”），时间线 100 条；诊断接口带 `includeOptions=1` 时响应 148,324 字节（仍低于 200KB）。
- 390px 移动端：首屏仅渲染 50 行（移动分组标题显示“0 项 / 2001 项”），加载更多按钮高度 44px，提示“已显示 50 / 2001 个工作项”；展开状态分布显示“2001 项”；加载更多后显示 100 行，提示“已显示 100 / 2001 个工作项”；390px 无横向溢出。
- 页面无 pageerror、无 console error。

## 测试与检查

- `pnpm run check` 通过（语法检查包含 `tests-e2e/m3-2/*.mjs`）。
- `pnpm test` 共 **149 项通过**：新增 `tests/scale.test.mjs` 5 项（批量事件应用一致性、工作台分页/游标/聚焦/上限、关联工作项/活跃运行/异常、2000 项/100k 事件恢复与载荷预算、CoreService 有界视图与诊断选项）；`tests/http.test.mjs` 增加工作台查询参数与诊断 `includeOptions` 转发断言。
- `pnpm run test:e2e:m3-2` 共 **27 项检查通过**，证据写入 [tests-e2e/m3-2/evidence/m3-2-evidence.json](../tests-e2e/m3-2/evidence/m3-2-evidence.json)。
- 真实 DSH 界面证据写入 [tests-e2e/m3-2/evidence/m3-2-ui-evidence.json](../tests-e2e/m3-2/evidence/m3-2-ui-evidence.json)。

## 截图

- [2000 工作项首屏（1440）](workbench-m3-2-first-screen.png)
- [加载更多后（1440）](workbench-m3-2-load-more.png)
- [大规模项目新增工作项后定位（1440）](workbench-m3-2-after-create.png)
- [390px 移动工作台（2001 项，首屏 50 行）](workbench-m3-2-mobile.png)
- [390px 加载更多后（100 行）](workbench-m3-2-mobile-more.png)

## 边界

- 架构性能条目提到“列表分页与虚拟滚动”；本轮采用服务端有界分页（每页 50 项）+ 现有工作台内“加载更多工作项”控件，使首屏 DOM 只渲染当前加载页，未引入虚拟滚动库或新页面；用户反复加载很多页后 DOM 行数会继续增长，后续可按需评估虚拟化。
- 有界视图包含全部目标与当前开放异常；在 2000 工作项/1 个目标的容量夹具中满足预算。若未来项目包含数千个目标或数千个开放异常，目标列表与异常列表也需要进一步分页（不在本轮 2000 工作项目标内）。
- 工作台侧运行列表由“当前页最新执行/评审运行 + 活跃运行 + 最近 20 次运行 + 异常引用运行”组成，运行面板标题使用服务端总运行数；完整运行历史仍由诊断时间线与 `/core/diagnostics` 提供。
- 首屏点击到可见时间在隔离本地环境测得（162ms，试跑 389ms）；该值不包括 DSH 壳页面首次加载，也不代表远程或冷启动场景。
- 崩溃演练使用与 DSH 存储相同的原子临时文件 + rename 语义的 `AtomicFileStorage` 子进程注入；真实 DSH 验证的是启动读取压缩夹具、首屏、分页、新增工作项与诊断，不是真实 DSH 进程在提交瞬间被 SIGKILL（此前 M0-6/M1-8 的崩溃语义仍有效）。
- 并发演练是同一 Actor 队列内的 8 个并发调用与 stale revision 重试，不是多进程/多 Host 写同一存储；v1 仍是单 Host 单写者。
- 内存数据为子进程 GC 后 `heapUsed`（18.1 MiB），RSS 约 147 MiB（含 Node 运行时）；目标针对项目状态 + 读模型，不能直接等同于插件进程总 RSS。
- 夹具为确定性合成事件（2000 个 `workItem.created` + 97996 个 `policy.updated`），用于容量与恢复路径；不是完整 2000 个执行/评审 Run 的语义夹具。
- 未创建新 Release；最新公开 Release 仍为 v0.1.1。

## 文件

- [host/domain/model.js](../host/domain/model.js)
- [host/infra/commit-store.js](../host/infra/commit-store.js)
- [host/infra/retention.js](../host/infra/retention.js)
- [host/application/actor.js](../host/application/actor.js)
- [host/application/workbench-view.js](../host/application/workbench-view.js)
- [host/application/diagnostics.js](../host/application/diagnostics.js)
- [host/core-service.js](../host/core-service.js)
- [host/http.js](../host/http.js)
- [client.js](../client.js)
- [tests/scale.test.mjs](../tests/scale.test.mjs)
- [tests/http.test.mjs](../tests/http.test.mjs)
- [tests-support/scale-fixture.mjs](../tests-support/scale-fixture.mjs)
- [tests-e2e/m3-2/run.mjs](../tests-e2e/m3-2/run.mjs)
- [tests-e2e/m3-2/crash-child.mjs](../tests-e2e/m3-2/crash-child.mjs)
- [tests-e2e/m3-2/seed-storage.mjs](../tests-e2e/m3-2/seed-storage.mjs)
- [docs/UI-MOTION.md](UI-MOTION.md)

## 后续复跑（2027-01-02，自动引擎持久化小时统计工作区改动期间）

在自动引擎持久化小时统计工作区改动期间再次运行 `node --expose-gc tests-e2e/m3-2/run.mjs`（证据生成于 `2027-01-02T02:40:54Z`–`2027-01-02T02:41:19Z`）：**27/27 检查通过**。容量夹具仍为 2000 工作项 / 100000 事件（80000 基线 + 20000 保留事件），崩溃三边界、8 路并发与读模型重建保持通过；新增的空 `autoEngine.hours` 让有界工作台首屏载荷由旧记录的 33,588 字节升到 **35,355 字节**（仍低于 200KB 目标），恢复耗时约 766ms，构建首屏视图约 17ms。本轮未重新生成旧的真实 DSH 界面截图，界面验证仍由原型对齐脚本覆盖；本轮 `pnpm test` 为 226 项通过。

## 后续复跑（2027-01-02，工作项详情与目标流程体验工作区改动期间）

在工作项详情与目标流程体验工作区改动期间再次运行 `node --expose-gc tests-e2e/m3-2/run.mjs`（证据生成于 `2027-01-02T02:54:57Z`–`2027-01-02T02:55:23Z`）：**27/27 检查通过**。容量夹具（2000 工作项 / 100000 事件）、崩溃三边界、8 路并发与读模型重建保持通过；有界工作台首屏载荷 35,355 字节（低于 200KB），构建首屏视图 16ms、第二页 3ms，恢复约 824ms。本轮改动只涉及前端页面交互，工作台数据载荷不变；本轮 `pnpm test` 为 226 项通过。

## 后续复跑（2027-01-02，约束能力补齐工作区改动期间）

在约束能力补齐工作区改动期间再次运行 `node --expose-gc tests-e2e/m3-2/run.mjs`（证据生成于 `2027-01-02T03:15:41Z`–`2027-01-02T03:16:08Z`）：**27/27 检查通过**。容量夹具（2000 工作项 / 100000 事件）、崩溃三边界、8 路并发与读模型重建保持通过；新增的 `paths`/`actions` 是工作项可选字段，证据采集未重新声明首屏载荷数值，本轮改动不涉及有界工作台查询。本轮 `pnpm test` 为 233 项通过。

## 后续复跑（2027-01-02，移动端详情抽屉与会话工作视图自动刷新工作区改动期间）

在移动端详情抽屉与会话工作视图自动刷新工作区改动期间再次运行 `node --expose-gc tests-e2e/m3-2/run.mjs`（证据生成于 `2027-01-02T03:46:39Z`–`2027-01-02T03:47:06Z`）：**27/27 检查通过**。容量夹具（2000 工作项 / 100000 事件）、崩溃三边界、8 路并发与读模型重建保持通过；本轮仅修改 `client.js` 与原型脚本，不涉及有界工作台查询或存储格式。本轮 `pnpm test` 为 233 项通过。

## 后续复跑（2027-01-02，保留与维护工作区改动期间）

在保留与维护（任务 12）工作区改动期间再次运行 `node --expose-gc tests-e2e/m3-2/run.mjs`（证据生成于 `2027-01-02T03:58:53Z`–`2027-01-02T03:59:20Z`）：**27/27 检查通过**。容量夹具（2000 工作项 / 100000 事件）、崩溃三边界、8 路并发与读模型重建保持通过；本轮只修改后端保留/维护与诊断页维护文案，不涉及有界工作台查询或存储格式。本轮 `pnpm test` 为 238 项通过。

## 后续复跑（2027-01-02，可观测性与通知工作区改动期间）

在可观测性与通知（任务 13）工作区改动期间再次运行 `node --expose-gc tests-e2e/m3-2/run.mjs`（证据生成于 `2027-01-02T04:17:21Z`–`2027-01-02T04:17:48Z`）：**27/27 检查通过**。容量夹具（2000 工作项 / 100000 事件）、崩溃三边界、8 路并发与读模型重建保持通过；本轮只修改运行指标持久化、全局限流、日志轮转、通知重试与诊断页指标/桌面通知开关，不涉及有界工作台查询或存储格式。本轮 `pnpm test` 为 246 项通过。
