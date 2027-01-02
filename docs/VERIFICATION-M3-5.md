# M3-5 验证记录：多项目并发隔离与长期运行文档

## 目标

在单 Host、单 owner 的 v1 边界内支持多项目并发隔离，验证项目创建/切换、独立 Actor/worker、跨项目会话唯一绑定、重启恢复与运维手册。

## 实现范围

- 新增 `host/application/project-hub.js`：共享一个核心存储域句柄，持有项目注册表（`registry/projects`）和跨项目会话绑定目录（`registry/session-bindings`）；为每个项目创建/持有独立 `CoreService`，由 `index.js` 为每个项目启动独立 `OutboxWorker`、`TimerManager`、`BudgetManager`。
- HTTP 新增 owner-only `GET/POST /projects`；所有 `/core/*` 路由接受可选 `projectId` 查询参数，省略时使用默认项目以保持旧客户端兼容。新增 `project_not_found`（404）、`session_bound_elsewhere`/`project_name_conflict`（409）、`project_limit`（400）等映射。
- `ProjectHub.submitCommand` 对 `seat.bind` 使用全局绑定队列：检查目录，跨项目冲突返回 `session_bound_elsewhere`，提交成功后写目录；启动时从各项目实际席位重建目录，发现重复时标记 `conflict` 并在诊断页/日志报告。Agent 工具通过 Hub facade 按会话绑定路由到所属项目。
- 客户端在既有页头标题旁按 `原型图-v6` 的 project pill 位置加入项目选择器与“新建项目”行内表单（不新增页面/页签）；工作台、设置、诊断、命令均按当前项目加载/提交；会话内“工作”视图的未绑定表单可选择目标项目加入，绑定会话自动解析所属项目。
- 项目限制：名称必填、全局唯一、最长 120 字符；`SMN_MAX_PROJECTS` 默认 20；不支持重命名/删除/解绑。项目创建成功前写入注册表，聚合创建失败时回滚注册表；已有默认项目数据在无注册表时自动纳管。
- 新增 [OPERATIONS.md](OPERATIONS.md) 长期运行手册；[DATA-VERSIONING.md](DATA-VERSIONING.md) 补充多项目目录键与版本边界；[UI-MOTION.md](UI-MOTION.md) 记录页头增量。

## 单元测试与静态检查

`pnpm run check` 通过（含 `tests-e2e/m3-5/*.mjs` 语法检查）。`pnpm test` 共 **177 项通过**：

- `tests/project-hub.test.mjs` 7 项：项目独立聚合/策略/暂停/revision；两个项目并发各 20 次写入互不交叉；同一会话并发绑定时仅一个成功、另一个 `session_bound_elsewhere`；Agent 工具 facade 按会话路由且无法读取其他项目 run；重启后项目注册表、会话目录和工具路由保持；已有默认项目数据无注册表时被纳管且席位进入目录；项目名称/字段/数量限制与创建补偿。
- `tests/http.test.mjs` 新增 2 项：`/projects` 与 `projectId` 转发及 owner 校验；多项目错误码 404/409/400 映射。
- 其余 168 项保持通过。

## 真实 DSH 演练

运行 `node tests-e2e/m3-5/run.mjs --keep --out tests-e2e/m3-5/evidence/m3-5-multiproject-evidence.json`，隔离 profile `next-m35`、临时 `DSH_HOME`、无模型调用、loopback HTTP、当前工作区插件链接。

**结果：21 / 21 检查通过**，无 pageerror/console error，证据见 `tests-e2e/m3-5/evidence/m3-5-multiproject-evidence.json`。关键数据：

| 阶段 | 结果 |
|---|---|
| 初始与创建 | 初始只有 `project_default`；通过 API 创建项目甲/乙，列表变为 3；诊断 `hub.projectCount=3`，`sessionDirectory.bound=2, conflicts=0` |
| 独立配置 | 甲：手动分派、`review.maxCycles=3`、暂停；乙：手动分派、默认评审、运行中；两项目目标/工作项/席位互不出现；各自 `revision` 独立 |
| 跨项目绑定 | 甲绑定 `m35-session-a` 后，乙尝试绑定同一会话返回 HTTP 409 `session_bound_elsewhere`，`details.projectId` 为甲；乙 revision 不变；不存在项目返回 404 `project_not_found` |
| 并行写入 | 两个项目并行循环，各自 50 次 `objective.create`：甲 revision 7 → 57、lastSeq 7 → 57；乙 revision 6 → 56、lastSeq 6 → 56；两项目各 51 个目标且标题前缀互不交叉 |
| UI 项目切换 | 页头选择器列出全部项目（仅工作台）、默认/甲/乙；切换甲后设置页显示“M3-5 项目甲 · 仅 owner 可修改”和暂停状态，工作台在“待安排”状态页签下仅含甲目标；切换乙后仅含乙目标且选择器值正确 |
| UI 新建项目 | 通过既有页头“新建项目”/行内表单创建“M3-5 界面项目”（目录 `/tmp/m35-ui`），列表变为 4 并自动切换到新项目，新项目 revision ≥ 1 |
| 390px | 项目选择器可见且高度 ≥ 44px，无横向溢出 |
| 会话读取路由 | `session-work`：已绑定 `m35-session-a` 解析到甲（即使请求带 `projectId=乙` 仍返回甲）；未绑定 `m35-unbound` 带 `projectId=乙` 返回乙的加入表单 |
| 重启 | 重启 DSH 后 4 个项目仍在；甲/乙各 51 个目标、工作项、策略（3/2）与暂停（甲暂停、乙运行）保持；重启后 revision 因启动 `timer.reconciled` 各 +1（甲 58、乙 57）；会话目录与路由保持，跨项目绑定仍 409 拒绝；`hub.projectCount=4`、`bound=2, conflicts=0` |

截图：

- [页头项目选择器与项目甲工作台](workbench-m3-5-projects.png)
- [设置页项目甲与暂停状态](settings-m3-5-projects.png)
- [390px 项目选择器与新建项目后的工作台](workbench-m3-5-projects-mobile.png)

## 边界与限制

- 真实 DSH 场景使用任意 `sessionId`（`m35-session-a`、`m35-session-b`）验证跨项目唯一绑定、目录与 `session-work` 路由；没有创建真实 DSH 会话执行 Agent 工具调用（工具 facade 路由由 `tests/project-hub.test.mjs` 覆盖）。会话内“工作”视图的多项目选择下拉未做浏览器点击验证。
- 真实验证为两个项目并行各 50 次写入、重启恢复；不是多日长期浸泡，也未同时驻留多个 2000 工作项/100000 事件项目测量内存。
- 每个项目启动时都会加载聚合并启动三组后台 worker；项目上限默认 20。任一项目聚合打不开会使 Hub 启动失败（fail-fast），没有单项目降级运行。
- 项目注册表/会话目录采用 `format` + `schemaVersion: 1`；遇到更高版本或未知格式当前直接失败（`schema_too_new`），未实现只读加载。
- 项目创建后不支持重命名/删除/解绑；项目目录不自动创建；旧“目标与任务”页签仍是全局数据，不随项目选择器切换。
- 单 Host、单 owner；没有跨项目共享任务、跨项目统一并发限制或多 Host 高可用。
- 与 M3-4 的关系：项目聚合仍为 v3；`registry/projects` 与 `registry/session-bindings` 是 M3-5 新增辅助键，旧版本插件忽略它们；从旧版本升级时自动创建注册表并从已有席位重建目录。

## 结论

M3-5 已完成：单 Host/单 owner 内可创建、切换、隔离运行多个项目；项目之间的聚合、策略、暂停、并发写入互不影响；同一会话跨项目绑定被拒绝并在重启后保持；页头项目选择器与新建项目位于既有页面内；长期运行手册已补齐。M3-6 发布/回滚演练与 GitHub 更新链路回归已完成，见 [VERIFICATION-M3-6.md](VERIFICATION-M3-6.md) 与 [RELEASE.md](RELEASE.md)。


## 后续复跑（2027-01-01，四页签与全部项目选项）

原型对齐后页头选择器增加仅工作台可用的“全部项目”选项，工作台改为 v3，项目目标在“待安排”状态页签下查看。`tests-e2e/m3-5/run.mjs` 已更新选择器与断言并在最终 `main` `c635f46`（含会话自动轮换）上重跑：隔离 profile `next-m35`，**21/21 检查通过**，无 pageerror/console error；证据与三张截图已刷新。M3-5 原有的单项目切换与隔离语义保持不变。

## 后续复跑（2027-01-01，席位生命周期工作区改动期间）

在席位生命周期工作区改动期间再次运行 `node tests-e2e/m3-5/run.mjs`（当前工作树 link，隔离 profile `next-m35`）：**21/21 检查通过**，无 pageerror/console error，证据已刷新。本轮未修改 M3-5 的多项目隔离、跨项目绑定拒绝与页头选择器断言；该复跑用于确认 `.listSessions()` 的 `matrixBinding`/`archived` 补充与 `seat.unbind`/`seat.create` 没有破坏跨项目绑定目录和 session-work 路由。

## 后续复跑（2027-01-02，规模与项目生命周期工作区改动期间）

在规模与项目生命周期（任务 14）工作区改动期间再次运行 `node tests/e2e/m3-5/run.mjs`（隔离 profile `next-m35`、无模型调用，证据生成于 `2027-01-02T04:40:27Z`–`2027-01-02T04:41:17Z`）：**21/21 检查通过**，无 pageerror、无 console error。两个项目独立状态/并行 50 次写入、跨项目会话绑定 409、页头项目选择与新建、390px 选择器、session-work 路由与重启保持均保持通过；本轮新增项目目录自动创建、项目重命名/删除与工作台虚拟滚动，未改变既有项目切换、创建表单与持久化断言。本轮 `pnpm test` 为 254 项通过。


## 后续补齐（2027-01-02，任务 15 真实 DSH 缺口验证）

M3-5 当时使用任意 `sessionId` 验证跨项目会话唯一绑定与目录/路由，未用真实 DSH 会话执行 Agent 工具调用；本轮已用 `tests-e2e/real-dsh-gaps/run.mjs` 的两个独立项目场景补齐：每个项目绑定真实执行/评审会话并完成 `matrix_work`/`matrix_review`，工作项、报告、评审结论与 `/core/sessions` 的 `matrixBinding` 均只归属各自项目。详见 [VERIFICATION-REAL-DSH-GAPS.md](VERIFICATION-REAL-DSH-GAPS.md)。
