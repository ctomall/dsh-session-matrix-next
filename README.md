# Session Matrix Next

会话矩阵的新一代插件，首版聚焦**目标/任务设置**和**DSH 内 GitHub 一键更新**。

> 这是独立的新包、新存储域和新主面板入口；不会覆盖已安装的旧会话矩阵插件。

> **开发进展（main）：** 最新 GitHub Release 为 **v0.2.6**（角色 ID 与角色能力中文显示/输入；v0.2.5 策略与自动化页面排版重构；v0.2.4 项目约束自动读取与在线编辑与内置角色中文显示；v0.2.3 成员会话按角色同名预设自动选择并归入项目工作区；v0.2.2 新增会话输入区快速创建任务入口）；**v0.2.1** 修复插件页面宽屏未铺满宿主与内容超过视口时无法滚动；**v0.2.0** 为完整方案发布。`main` 已完成 M0 基座（M0-1 至 M0-7：核心引擎、“工作台”标签页、进程级崩溃注入与真实 DSH 生命周期验证）、M1-1 计划提交与 schema 校验、M1-2 角色能力与确定性自动分派、M1-3 持久 Outbox 投递、投递回执与 DSH 历史对账、M1-4 结构化工作单与 `matrix_work` 汇报、M1-5 独立评审 Run 与 `matrix_review` 结论、M1-6 任务依赖与完成后自动解锁（前置成果上下文、立即分派后继）、M1-7 持久定时器、重启对账与异常收件箱（重试退避、执行/评审 SLA、活动会话仅催办、门禁/阻塞/重试耗尽/超时/取消依赖进入 owner 收件箱并在决定后自动推进）、M1-8 真实 DSH + 脚本化模型端到端与崩溃恢复（目标→计划→执行→评审→完成；投递前/中/后与汇报前 `SIGKILL` 后自动恢复、无重复、无丢失）、M2-1 调度策略（策略化风险门禁、可配置重试/退避/SLA/评审轮次、连续失败席位隔离与自动恢复、持久暂停/恢复及工作台策略面板）、M2-2 预算与并发（项目/席位每日 Token 与唤醒、项目与席位并发、上下文高水位、DSH 投影被动采样、超限自动暂停、预算异常与“知道了”确认、`SIGKILL` 重启保持）、M2-3 项目约束分级（deny 工具守卫、require 报告检查与成果文件 `sha256`/`size` 校验、gate 约束门禁、guideline 与评审必审逐项发现、Run 约束版本快照和工作台“项目规约”面板）、M2-4 移动端 390px 工作台（≤640px 三视图：工作台 / 目标与团队 / 策略与规约；默认“异常收件箱 → 进行中 → 待安排”、底部详情抽屉、44px 触控目标、拒绝/取消二次确认、sticky 写入反馈、空/失败态与 stale revision 自动重试）、M2-5 会话内工作视图与诊断时间线（会话头部“工作”标签：席位/当前工作项/Run/waitingOn/截止时间/最新汇报，未绑定的加入项目，读取失败与重试；工作台折叠诊断面板：revision、调度、Outbox、定时器、事件保留量、最近错误与按工作项筛选的时间线），M2-6 页面空/加载/失败态与卸载清理（工作台/目标加载状态、空态下一步聚焦、会话列表与更新失败重试、诊断与会话初始请求卸载中止、更新轮询与底部详情监听器/滚动锁清理），以及 M2-7 用 `ui-motion` 与 `unslop` 完成的前端打磨（头部版本与更新入口收敛为单行安静状态、桌面把策略/预算/规约/诊断收进默认收起的“策略与规约”使工作台主栅格进入首屏（新建目标与席位可见）；11px 小字提升为 12px、去负字距与胶囊版本、统一圆角/字重并压缩说明性长文案；新增 `LOAD-04` 推导的工作台内容进入动效并外置参数，支持 reduced-motion；深色主题与 375/768/1280/1440 均验证无溢出）、M3-1 事件压缩、保留与读模型重建（保留策略默认 30 天 / 20000 条，事件超限自动压缩为基线快照 + 摘要，从基线 + 保留事件重建读模型，owner 可对账投递、重建读模型与刷新保留策略；新增顶部“设置”页签并按 `原型图-v6` 重做设置页与诊断页，移动工作台收敛为“工作台 / 目标与团队”两视图，取代 M2-4/M2-7 的三视图与折叠“策略与规约”）、M3-2 2000 工作项/1e5 事件压测与崩溃演练（确定性夹具含 100000 事件、20000 条保留事件与 80000 基线；批量事件重放使 20k 事件恢复从约 334 秒降至 0.44–0.65 秒；工作台改用有界视图，首屏载荷 33.7KB / 点击到可见 162ms，低于 200KB/1s 目标，全量 bootstrap 仍保留为 1.19MB 兼容读取；工作台内以“加载更多工作项”分页，不新增页面；真实 SIGKILL 三个提交边界与 8 路并发演练通过，20000 条保留事件重放重建读模型 845ms 且投影一致）、M3-3 指标、日志、限流降级与可选通知（诊断接口与既有诊断页内“运行指标”卡片显示工作项/运行/重试/异常/Outbox/定时器/Actor/预算/通知指标；结构化 JSON 日志写入文件并过滤 payload/report/brief 等敏感字段；命令默认 600 次/60 秒与 64 个待处理队列上限，超限返回 429 + Retry-After 且不占 operationId、读取仍可用；默认关闭的可选 webhook 在门禁/预算/阻塞等异常建立时发送最小摘要，失败不影响流程）、M3-4 跨版本升级与数据迁移（聚合 v1/v2 在启动时先写迁移前备份与迁移记录再迁移到 v3，新事件带 schemaVersion=1；新增 owner 维护命令 `data.rollback` 与既有设置-诊断页“维护操作”卡片内的数据版本行和条件回滚入口；更高版本数据只读并以 409 拒绝写入，旧目标/任务状态同样只读；真实 DSH 从 c2b52a9 旧数据升级、诊断页回滚、旧版本继续写入、再次迁移与 v4 只读 29/29 检查通过）、M3-5 多项目并发隔离与长期运行文档（单 Host/单 owner 内维护项目注册表与跨项目会话唯一绑定目录，每项目独立聚合/Actor/worker；HTTP `/projects` 与 `/core/*?projectId=` 路由；页头按原型 project pill 位置加入项目选择与新建项目；会话内加入项目可选择项目；Agent 工具按会话绑定路由到所属项目；新增 `docs/OPERATIONS.md` 运行手册；真实 DSH 两项目并行各 50 次写入、跨项目绑定 409、页头切换/新建与 390px、重启保持 21/21 检查通过）、M3-6 发布/回滚演练与 GitHub 更新链路回归（真实 DSH 隔离 profile 中固定 commit 安装 v0.1.0 并点击“一键升级”到 v0.1.1（真实 GitHub latest.json、目标/任务保留）、当前 main 固定 commit 多项目数据、当前 main 经临时分支 commit 与本地清单一键升级到 0.1.2-m36.1、回滚到公开 v0.1.1、重装 main 恢复项目/目标、发布 dry-run（未创建新 Release，候选 tag 不存在，工作流既有 Release 跳过，生产 profile 哈希不变）22/22 检查通过，任务 15 增加关闭 HMR 的 `restart-required` 检查后为 23/23）。至此 M1 自动闭环与 M2-1 至 M2-7 全部完成，M3-1 至 M3-6 也已完成（32 / 32），M0–M3 既定范围全部完成；另完成 v3–v6 原型对齐补充，并启动后续目标“完整方案未达标项补齐”：已完成 `P0` 协调者自动拆解（计划 Run、`matrix_plan`、计划校验/修订上限、目标页规划状态与失败重试）、`P0` 席位生命周期（`seat.unbind`/`seat.create`、新建会话并绑定、解绑保留记录、跨项目会话标识、失败/崩溃后的孤儿会话归档清理）、`P1` 工作项依赖编辑/角色-能力目录维护（`workItem.dependencies`、依赖环检测与状态重算、设置-策略页角色目录卡片、工作项详情依赖编辑）与 `P1` SLA 二次升级（可配置 `sla.escalationMs`、持久二次检查、运行/等待审批会话升级到 owner 收件箱、继续等待/取消）、`P1` claim 分派模式（`auto`/`manual`/`claim`、`matrix_work` 领取、容量/权限校验、领取租约与超时释放）、`P1` 会话策略补齐（显式 `phase` 与 `perPhase` 轮换、`sessionPhase`、策略新会话预设、`seat.create`/`seat.rotate` 标题与预设、标题失败归档清理、暂停/只读/预算边界）、“全部项目”工作台补齐（默认全部项目、工作项游标分页、聚合自动引擎/席位/今日自动动作/Token 预算、目标/团队/设置单项目规则）、工作台自动引擎持久化小时统计（`autoEngine.hours` 最近 48 个 UTC 小时桶、幂等重放不重复、旧快照事件回退、KPI 与 6 小时柱状改用持久化统计）、工作项详情/目标流程体验（面板内深链、详情直接决策、状态保留、流程缩放/拖拽平移与依赖路径高亮）、约束能力补齐（工作项/计划项 `paths`/`actions`、`taskType` 确定性自动推断、非 deny 约束按工作项声明匹配路径/动作、deny 守卫扩展嵌套动作/多路径/patch 提取、guideline `docRef` 项目内文件存在性与 SHA-256 校验、约束抽屉/工作项表单 UI）与移动端/会话内视图（移动端可操作详情抽屉直接处理开放异常并可进入完整详情、会话工作视图页面可见时每 5 秒自动刷新且离开后停止）、保留与维护补齐（每项目后台保留 worker 默认每 60 秒评估年龄/数量压缩；操作回执按独立 30 天 / 2000 条窗口裁剪并始终保护 `seat.create`/`seat.rotate`；`diagnostics.reconcile` 查询 DSH 会话历史回执并经幂等 `run.delivered` 补记、不重新提示会话；`readModel` 基线元数据随压缩/裁剪刷新；诊断页显示回执核对与裁剪信息）、可观测性与通知补齐（`observability/*` 辅助键每 15 秒持久化 Actor/日志/通知/全局限流累计计数并在重启恢复；Host 级跨项目全局限流默认 1200 次/60 秒；日志按大小自动轮转默认 5 MiB × 5 文件；webhook 失败指数退避重试；可选 DSH IM 通道与诊断页浏览器桌面通知开关）；规模与项目生命周期补齐（工作台单项目与全部项目列表超过 100 行启用固定行高虚拟滚动并保留服务端分页/加载更多；项目目录在创建时自动 `mkdir recursive`；单项目头部“管理项目”内联面板支持重命名（`project.update` 提交 `name`，保留角色目录）与删除（默认项目/只读/活动运行/未完成会话创建拒绝，清理项目聚合与迁移备份/记录/可观测性辅助键并重建会话目录，不删除项目目录或 DSH 会话）；迁移后插件内回滚允许的尾部事件扩展为 `timer.reconciled` 与 `budget.sampled`；新增 5 项目 × 300 工作项/1000 事件的隔离多项目压测）；真实 DSH 验证补齐（任务 15：`tests-e2e/real-dsh-gaps/run.mjs` 在隔离 profile 中用真实 DSH 与本地脚本化模型验证自动席位创建、require 约束缺失检查/缺失成果拒绝与重试恢复、唤醒预算耗尽与上下文高水位自动暂停、两个项目中真实会话的矩阵工具路由；M3-6 在关闭 HMR 的 profile 中验证候选升级返回 `restart-required` 并在重启后生效）；真实 DSH 缺口脚本 10/10、M3-6 23/23、M1-8 10 个场景 180 项、原型对齐 81/81（任务 11 新增 5 项移动端抽屉决策/完整详情与工作视图自动刷新检查；任务 13 新增 3 项诊断指标/桌面通知检查；任务 14 新增 7 项虚拟滚动、项目目录创建、重命名与删除检查）、M3-4 升级/回滚回归 29/29、M3-2 27/27 回归，`pnpm test` 254 项通过（新增 `tests/retention-maintenance.test.mjs` 5 项、`tests/observability-operations.test.mjs` 8 项与任务 14 的 8 项：领域重命名 1、Hub 生命周期 3、HTTP 2、迁移回滚条件 2、多项目压测 1）、`pnpm run check` 通过。**v0.2.6** 已发布为最新公开 Release（发布 commit `36421a7…`），生产 profile 已通过面板真实 OTA 更新；本版将角色 ID 与能力改为中文显示/输入并保持内部标识兼容；v0.2.5 重构“策略与自动化”页面排版；v0.2.4 新增约束文件自动读取与在线编辑、内置角色中文显示；v0.2.3 修复成员会话工作区与角色预设；v0.2.2 新增会话输入区快速创建任务；v0.2.1 修复宽屏铺满与内部滚动。下面的安装命令安装的是已发布最新版本（建议用 latest.json 读取固定 commit）。

## 角色 ID 与能力中文显示（v0.2.6）

角色与能力目录现在用中文显示并支持中文输入“角色 ID”和“角色能力”：后端、前端、测试、评审、协调者、成员，以及执行、实现、测试、质量保障、规划、协调、文档等。保存时仍映射为 `backend`、`qa`、`execute`、`review` 等内部标识，兼容 DSH 预设精确匹配、自动分派、既有数据与 API。席位角色输入、约束作用域角色输入、工作项能力展示、会话加入项目的能力提示同步中文化；角色卡片移除了英文内部 ID 标签。英文输入仍兼容；未知自定义项按原值显示和保存。

验证：`pnpm test` **277 项**、`pnpm run check` 通过；`tests-e2e/strategy-layout/run.mjs` **17/17**（新增中文显示检查），`tests-e2e/proto-alignment/run.mjs` **82/82**（新增中文显示、中文输入映射、内部值兼容断言），`quick-create` **14/14**、`constraints-file` **14/14** 回归通过。已随 v0.2.6 发布，生产 profile 已通过面板真实 OTA 更新到发布 commit `36421a7…`；生产只读验证确认角色 ID/能力输入为中文、英文内部 ID 标签已移除、席位角色输入为中文，生产项目 `AGENTS.md` 未被改写（`block_missing`、0 条约束）。详见 [验证记录](docs/VERIFICATION-ROLE-CAPABILITY-LABELS.md) 与 [v0.2.6 发布与生产 OTA 验证记录](docs/VERIFICATION-RELEASE-V0.2.6.md)。

![角色 ID 与能力中文显示](docs/strategy-layout-role-chinese.png)

## 策略与自动化页面排版（v0.2.5）

设置 → 策略与自动化已重新排版：调度策略按“分派与门禁 / 重试与超时 / 评审与保留 / 会话与成员”四行分组，最后一行整行展示；预算用量改为“当前用量 → 项目用量 → 席位用量表格”，席位 Token/唤醒/上下文带列头与对齐数字，窄屏转为带标签的堆叠行；角色与能力目录改为两列角色卡片（≤640px 单列），每张卡片头部保留中文名、内部 ID 与移除按钮，字段纵向排列，引用信息作为底部说明。全部字段、按钮、`aria-label`、内部角色 ID 与提交 payload 保持不变。

验证：`pnpm test` **277 项**、`pnpm run check` 通过；新增隔离真实 DSH + Chromium 的 `tests-e2e/strategy-layout/run.mjs` **16/16**（1440 / 768 / 640 / 390 无横向溢出，暗色主题一致；0 pageerror、0 console error）；原型对齐 81/81、快速创建 14/14、约束文件 14/14 回归通过。1440 宽整页高度由生产只读测量的约 3453px 降至隔离测量约 3082px，调度策略面板由约 1159px 降至约 972px，角色目录由约 1099px 降至约 905px；预算面板因改为可比较的席位用量表由约 791px 略增至约 813px。已随 v0.2.5 发布，生产 profile 已通过面板真实 OTA 更新到发布 commit `f915bc1…`；生产只读验证页面显示 v0.2.5，策略四行、席位用量表和角色卡片正常，生产项目 `AGENTS.md` 未被改写（`block_missing`、0 条约束）。详见 [验证记录](docs/VERIFICATION-STRATEGY-LAYOUT.md) 与 [v0.2.5 发布与生产 OTA 验证记录](docs/VERIFICATION-RELEASE-V0.2.5.md)。

> v0.2.5 发布时角色目录仍保留英文内部 ID 标签；v0.2.6 已改为中文显示角色 ID/能力并移除该标签，见上方“角色 ID 与能力中文显示（v0.2.6）”。

![策略与自动化页面排版](docs/strategy-layout.png)

## 角色中文显示（v0.2.4）

内置角色在界面中显示为中文：`backend`→后端、`frontend`→前端、`qa`→测试、`review`→评审、`coordinator`→协调者、`member`→成员。作用范围包括执行角色/角色要求/加入角色/角色筛选下拉，席位列表与详情、成员卡、工作项卡片与详情、异常抽屉、约束作用域描述，以及团队席位搜索；“角色与能力目录”在每个角色行显示中文名称并保留内部 ID 标签。角色 ID、能力名称、席位/工作项/约束的存储值和 API 仍为内部标识，以兼容 DSH 预设匹配与既有数据；自定义角色显示其角色 ID。

验证：快速创建端到端 **14/14**（角色下拉值为内部 ID，显示文本为中文）、原型对齐 **81/81**（角色目录中文名称覆盖六个内置角色）、约束文件端到端 **14/14** 回归通过；`pnpm test` **277** 项、`pnpm run check` 通过。已随 v0.2.4 发布并在生产上验证角色目录与角色筛选显示。详见 [验证记录](docs/VERIFICATION-ROLE-LABELS.md)。

## 项目约束文件自动读取与在线编辑（v0.2.4）

项目约束现在自动读取项目根目录 `AGENTS.md` 中的受管结构化约束块（`session-matrix-constraints/1`）；结构化表单和“编辑约束块”原文编辑器都写回该块，`AGENTS.md` 其他正文保持不变。文件存在且有块时以文件为准；文件不存在且聚合已有约束时自动导出；文件存在但无块时保留聚合并提示；外部修改通过文件监听与规则视图轮询自动同步。`AGENTS.md` 自引用 `docRef` 哈希按块外正文计算。旧 `constraint.create/update/delete` 在受管块存在时被拒绝（`constraint_file_managed`），需要整表 `constraints.replace` 或面板编辑。

验证：`pnpm test` **277** 项（新增 18 项）、`pnpm run check` 通过；隔离真实 DSH + Chromium 的 `tests-e2e/constraints-file/run.mjs` **14/14**（0 pageerror、0 console error）；原型对齐 81/81、真实 DSH 缺口 10/10、快速创建 14/14、会话工作区 20/20、M1-8 10 个场景 180 项、M3-2 27/27、M3-4 29/29、M3-5 21/21 回归通过。M3-6 发布演练因硬编码最新版本为 v0.2.0 的既有基线漂移失败，与本次改动无关。已随 v0.2.4 发布，生产 profile 已通过面板真实 OTA 更新；详见 [验证记录](docs/VERIFICATION-CONSTRAINTS-FILE.md) 与 [v0.2.4 发布与生产 OTA 验证记录](docs/VERIFICATION-RELEASE-V0.2.4.md)。

![项目约束文件状态与结构化编辑](docs/constraints-file-panel.png)

![约束块原文编辑器](docs/constraints-file-raw.png)

## 会话输入区快速创建任务（v0.2.2）

在当前工作树的 DSH 会话输入区，已绑定项目席位的会话会在工具行看到“创建任务”按钮。点击后在输入框上方打开快速创建面板：自动带入当前输入（首个非空行作标题，其余作说明），补填必填验收标准，选择目标（默认最新目标）与执行角色（仅提供具备 `execute` 能力的角色），即可创建矩阵工作项。面板不会发送或清空输入框；高风险目标仍按门禁进入人工审批；成功后可直接跳到目标页的工作项详情。

验证：隔离真实 DSH + Chromium 的 `tests-e2e/quick-create/run.mjs` **14/14** 检查通过，0 pageerror、0 console error；`pnpm test` 254 项、`pnpm run check` 通过。详见 [验证记录](docs/VERIFICATION-QUICK-CREATE.md) 与 [脚本说明](tests-e2e/quick-create/README.md)。**v0.2.2** 已发布；生产 profile 已通过面板真实 OTA 更新，生产绑定 `主控` 会话中已验证按钮与面板（未提交新任务）。详见 [发布与生产 OTA 验证记录](docs/VERIFICATION-RELEASE-V0.2.2.md)。

![输入区创建任务面板](docs/quick-create-panel.png)

## 成员会话工作区与预设修复（v0.2.3）

新建成员会话现在会按席位角色自动选择同名 DSH 预设（显式预设 > 角色同名 > 项目策略兜底 > DSH 默认），并优先通过 DSH `workspaceId` 创建到项目对应的工作区，不再落到“未分组”。项目运行时打开时会迁移所有席位（含轮换历史与已解绑记录）中尚未归属任何工作区的会话；已属于其他工作区的会话保持不动。手动 `seat.bind` 绑定的未归属会话也会归入项目工作区。

验证：隔离真实 DSH 脚本 `tests-e2e/session-workspace-preset/run.mjs` **20/20** 通过（含自动新增、轮换、绑定、重启迁移与其他工作区跳过）；`pnpm test` **259** 项、`pnpm run check` 通过；M1-8 回归 10 个场景 180 项、real-dsh-gaps 10/10、原型对齐 81/81、quick-create 14/14。详见 [验证记录](docs/VERIFICATION-SESSION-WORKSPACE-PRESET.md) 与 [脚本说明](tests-e2e/session-workspace-preset/README.md)。v0.2.3 已发布，生产 profile 已通过面板真实 OTA 更新；生产上已验证未归属成员会话迁移、自动 QA 席位使用 `qa` 预设与“创建任务”入口，未提交新任务。详见 [v0.2.3 发布与生产 OTA 验证记录](docs/VERIFICATION-RELEASE-V0.2.3.md)。

## 页面原型对齐补充（main）

此前为了先跑通功能，只把 `原型图-v6` 套用在“设置/诊断”，工作台、目标页和团队等页面沿用了最小实现或旧版表单，这是上一轮实现取舍的失误。2027-01-01 已按 `原型图-v3`、`原型图-v4`、`原型图-v5`、`原型图-v6` 补齐：

- 一级页签改为 **工作台 / 目标 / 团队 / 设置**；旧“目标与任务”移入“目标”页底部的折叠兼容区；
- **工作台**按 v3 重排：KPI 行、异常收件箱、状态页签与搜索、工作项列表、工作项分布环图、自动引擎、在线席位；
- **目标**按 v4/v5 实现：目标列表与详情、6 项统计、流程节点与连线、任务树、参与成员卡与成员工作抽屉；
- **团队**新增独立页签，复用席位列表与会话绑定/容量维护；
- **设置**的“新增约束/编辑约束”改为 v6 的右侧抽屉（手机底部 Sheet 样式）。

`原型对齐补充` 的 8 项后续任务（面板任务 33–40、Timeline 的 `proto-remaining`）已全部完成：收件箱处理抽屉与“稍后”、独立工作项详情页、团队选择会话/筛选/席位详情、工作台“全部项目”聚合、约束作用域扩展与文档预览、会话策略与自动新增席位/自动与手动换新会话、历史 e2e 更新、以及最终验证与文档同步。真实 DSH 原型对齐脚本现为 81/81（新增规划失败与重试、席位新建/解绑与跨项目会话标识、角色目录维护与工作项依赖编辑、SLA 二次升级延迟字段、claim 分派模式与领取提示、新会话预设/显式阶段选项与新建会话标题 UI、全部项目默认范围/工作项分页与聚合指标 UI、自动引擎小时桶持久化 API 与界面检查、详情决策、深链、状态保留、流程缩放/平移与依赖高亮检查，任务 10 的非 deny 约束抽屉路径/动作字段、docRef 缺失/哈希不匹配拒绝与自动计算 sha256、taskType 自动推断并命中 actions/paths 约束、新增工作项表单路径/动作字段检查，任务 11 的移动端抽屉直接决策与刷新、进入完整详情、会话工作视图自动刷新与离开后停止检查，任务 12 的后台保留/操作回执裁剪/DSH 回执对账（原型脚本无新增检查），任务 13 的诊断页全局限流/日志与持久化指标、桌面通知开关与新异常最小摘要/关闭偏好检查，以及任务 14 的项目目录自动创建、100 项阈值前后虚拟滚动与滚动后渲染窗口更新、单项目“管理项目”重命名与内联二次确认删除检查）、M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27（均为任务 14 改动后复跑）、M3-5 21/21（任务 14 改动后复跑）、M3-6 23/23（任务 15 及 v0.2.0 发布后新基线复跑，含真实 v0.1.0→v0.2.0 升级与关闭 HMR 的 `restart-required` 分支）；真实 DSH 缺口脚本 10/10（任务 15）；`pnpm test` 254 项通过、`pnpm run check` 通过；未创建新 Release，生产 profile 未改动。差异与证据见 [原型对齐验证记录](docs/VERIFICATION-PROTO-ALIGNMENT.md)；验证脚本见 [tests-e2e/proto-alignment](tests-e2e/proto-alignment/README.md)。

![v3 工作台](docs/proto-workbench-desktop.png)

![v4 目标流程与 v5 成员卡](docs/proto-target-flow-desktop.png)

![v5 成员工作抽屉](docs/proto-member-drawer-desktop.png)

![团队页](docs/proto-team-desktop.png)

![v6 新增约束抽屉](docs/proto-rule-drawer-desktop.png)

![390px 目标流程](docs/proto-target-mobile-flow.png)

剩余项第一批：

![收件箱处理抽屉](docs/proto-inbox-drawer-desktop.png)

![独立工作项详情页](docs/proto-item-detail-desktop.png)

![团队选择会话抽屉](docs/proto-team-session-picker.png)

![席位详情抽屉](docs/proto-team-seat-detail.png)

剩余项第二批（全部项目聚合）：

![全部项目聚合工作台](docs/proto-all-projects-desktop.png)

![全部项目处理进入对应项目](docs/proto-all-projects-processing.png)

会话策略与换新会话（任务 36）：

![换新会话继续与历史会话](docs/proto-team-rotate-session.png)

## 功能

- 设置目标：标题、可选说明、创建时间与修改时间。
- 在目标下添加任务。
- 点击任务状态，在「待开始 → 进行中 → 已完成」之间切换；每个目标显示完成进度。
- 在 DSH 面板内检查 GitHub Releases 的新版本，点击“一键升级”后由 DSH `pluginManager` 替换插件。
- 所有目标/任务数据保存在本插件自己的 DSH 存储域，不写入代码仓库或会话日志。

## 安装

在 DSH 的 **Plugins** 页面通过 Git 地址安装，或使用 DSH CLI。**当前版本必须固定到完整 commit 安装**，DSH 才会把该安装识别为可一键升级的 Git 安装：

```sh
dsh plugin --profile <profile> add 'github:ctomall/dsh-session-matrix-next#<40位commit>'
```

安装最新版本的示例（自动读取 GitHub Release 清单中的 commit；当前发布为 **v0.2.6**）：

```sh
COMMIT=$(curl -fsSL https://github.com/ctomall/dsh-session-matrix-next/releases/latest/download/latest.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).commit))')
dsh plugin --profile <profile> add "github:ctomall/dsh-session-matrix-next#${COMMIT}"
```

> 不能省略 `#<commit>`。DSH 的插件更新只接受固定到 40 位 commit 的 Git 来源；省略 commit 的安装会被 DSH 标记为不可更新，面板会显示“当前安装方式不支持一键升级”。安装后只需在面板中一键升级，不需要再次手动执行安装命令。

安装后在左侧栏打开「会话矩阵 Next」。

要求：

- DSH `0.4.0-alpha.1`
- 面板由 Host 与 Web Client 两半组成
- 在线升级通过 DSH 的 pluginManager 完成，建议开启 HMR；没有 HMR 时，升级结果会明确提示需要重启 DSH

> 被中断 Agent Turn 的**立即续跑**依赖 DSH 自带的实验性 bundle `@deepseek-ai/dsh-session-auto-resume`，本插件不会自动启用它。若部署 profile 未启用该 bundle，已投递但未汇报的运行仍会由插件的 Outbox、持久 Timer、重试退避与异常收件箱在后续推进，但 DSH 重启后不会立刻续跑原 Turn。启用后，`session-auto-resume` 负责继续中断的 Turn，插件负责 Outbox、投递回执、目标/工作项、工具重装和状态恢复。

## 更新

版本升级流程由 GitHub 仓库中的 `package.json` 版本号控制：

1. 修改 `package.json` 的 `version`，并提交到 `main`。
2. `.github/workflows/release.yml` 在版本对应 Release 不存在时，自动创建 `v<version>` Release，并上传 `latest.json`（包含版本、完整 commit 和发布时间）。
3. 已安装插件打开面板时会检查最新 Release 的 `latest.json`；发现更高版本后显示“一键升级”。
4. 点击升级只会在你确认后发生；插件通过 `pluginManager.updateBundle` 更新到清单指定的 commit。失败时由 DSH 负责回滚。

`latest.json` 示例：

```json
{
  "name": "dsh-session-matrix-next",
  "version": "0.2.6",
  "commit": "<40 位 commit SHA>",
  "publishedAt": "2026-12-31T00:00:00Z"
}
```

## 验证记录

首版的安装与真实一键升级验证记录见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。面板效果：

M0 基座（含 Owner API 与工作台）的真实 DSH 验证见 [docs/VERIFICATION-M0-5.md](docs/VERIFICATION-M0-5.md)，界面动效与 unslop 记录见 [docs/UI-MOTION.md](docs/UI-MOTION.md)，M0-6 的进程级崩溃注入记录见 [docs/VERIFICATION-M0-6.md](docs/VERIFICATION-M0-6.md)，M0-7 的安装、热更新与卸载生命周期验证见 [docs/VERIFICATION-M0-7.md](docs/VERIFICATION-M0-7.md)，M1-1 的计划校验与 Owner API 冒烟见 [docs/VERIFICATION-M1-1.md](docs/VERIFICATION-M1-1.md)，M1-2 的角色能力、自动分派与工作台模式切换见 [docs/VERIFICATION-M1-2.md](docs/VERIFICATION-M1-2.md)，M1-3 的持久 Outbox、投递回执与真实 DSH 会话对账见 [docs/VERIFICATION-M1-3.md](docs/VERIFICATION-M1-3.md)，M1-4 的结构化工作单、`matrix_work` 工具与报告必填检查见 [docs/VERIFICATION-M1-4.md](docs/VERIFICATION-M1-4.md)，M1-5 的独立评审 Run、`matrix_review` 与评审轮次见 [docs/VERIFICATION-M1-5.md](docs/VERIFICATION-M1-5.md)，M1-6 的依赖自动解锁与后继分派见 [docs/VERIFICATION-M1-6.md](docs/VERIFICATION-M1-6.md)，M1-7 的持久定时器、退避重试、重启对账与异常收件箱见 [docs/VERIFICATION-M1-7.md](docs/VERIFICATION-M1-7.md)，M1-8 的真实 DSH 脚本化模型端到端与 `SIGKILL` 崩溃恢复见 [docs/VERIFICATION-M1-8.md](docs/VERIFICATION-M1-8.md)，M2-1 的调度策略、连续隔离、持久暂停与 `SIGKILL` 重启保持见 [docs/VERIFICATION-M2-1.md](docs/VERIFICATION-M2-1.md)，M2-2 的预算、并发、真实 Token 采样、超限自动暂停与 `SIGKILL` 重启保持见 [docs/VERIFICATION-M2-2.md](docs/VERIFICATION-M2-2.md)，M2-3 的项目约束、deny 工具守卫、require 报告文件校验、gate 约束与评审必审见 [docs/VERIFICATION-M2-3.md](docs/VERIFICATION-M2-3.md)，M2-4 的 390px 移动端视图、底部详情、异常确认、目标与团队、策略调整、空/失败态及 stale revision 自动重试见 [docs/VERIFICATION-M2-4.md](docs/VERIFICATION-M2-4.md)，M2-5 的会话内“工作”视图、加入项目、诊断摘要/时间线、工作项筛选、空时间线与失败重试见 [docs/VERIFICATION-M2-5.md](docs/VERIFICATION-M2-5.md)，M2-6 的加载/空/失败与重试状态、空态下一步聚焦、会话列表与更新错误恢复、诊断/会话请求中止、更新轮询停止及底部详情监听器清理见 [docs/VERIFICATION-M2-6.md](docs/VERIFICATION-M2-6.md)，M2-7 的头部/更新入口收敛、折叠策略与规约、12px 字号统一、工作台内容进入动效、reduced-motion 与深色/多宽度验证见 [docs/VERIFICATION-M2-7.md](docs/VERIFICATION-M2-7.md)，M3-1 的事件保留/自动压缩、读模型重建、owner 维护命令、按原型对齐的设置页与诊断页及压缩后两次重启恢复见 [docs/VERIFICATION-M3-1.md](docs/VERIFICATION-M3-1.md)，M3-2 的 2000 工作项/1e5 事件夹具、有界首屏、列表分页、SIGKILL 崩溃点、并发演练与读模型重建见 [docs/VERIFICATION-M3-2.md](docs/VERIFICATION-M3-2.md)，M3-3 的诊断指标、结构化日志、429 限流降级与可选 webhook 通知见 [docs/VERIFICATION-M3-3.md](docs/VERIFICATION-M3-3.md)，M3-4 的 v2→v3 迁移、迁移前备份、条件回滚、旧版本继续写入、再次迁移与 v4 只读见 [docs/VERIFICATION-M3-4.md](docs/VERIFICATION-M3-4.md)，数据版本/迁移/回滚规范见 [docs/DATA-VERSIONING.md](docs/DATA-VERSIONING.md)，M3-5 的多项目项目注册表、并行隔离、跨项目会话唯一绑定与页头项目切换见 [docs/VERIFICATION-M3-5.md](docs/VERIFICATION-M3-5.md)，长期运行手册见 [docs/OPERATIONS.md](docs/OPERATIONS.md)，M3-6 的真实 GitHub 一键升级、候选升级、回滚与发布 dry-run 见 [docs/VERIFICATION-M3-6.md](docs/VERIFICATION-M3-6.md)，发布/升级/回滚手册见 [docs/RELEASE.md](docs/RELEASE.md)，v3–v6 原型对齐补充见 [docs/VERIFICATION-PROTO-ALIGNMENT.md](docs/VERIFICATION-PROTO-ALIGNMENT.md)，席位生命周期补齐见 [docs/VERIFICATION-SEAT-LIFECYCLE.md](docs/VERIFICATION-SEAT-LIFECYCLE.md)，工作项依赖编辑与角色目录维护见 [docs/VERIFICATION-OWNER-UI.md](docs/VERIFICATION-OWNER-UI.md)，SLA 二次升级见 [docs/VERIFICATION-SLA-ESCALATION.md](docs/VERIFICATION-SLA-ESCALATION.md)，claim 分派模式见 [docs/VERIFICATION-CLAIM.md](docs/VERIFICATION-CLAIM.md)，会话策略补齐见 [docs/VERIFICATION-SESSION-POLICY.md](docs/VERIFICATION-SESSION-POLICY.md)，全部项目工作台补齐见 [docs/VERIFICATION-ALL-PROJECTS.md](docs/VERIFICATION-ALL-PROJECTS.md)，约束能力补齐见 [docs/VERIFICATION-CONSTRAINTS.md](docs/VERIFICATION-CONSTRAINTS.md)，移动端与会话内视图见 [docs/VERIFICATION-MOBILE-SESSION.md](docs/VERIFICATION-MOBILE-SESSION.md)，保留与维护补齐见 [docs/VERIFICATION-RETENTION-MAINTENANCE.md](docs/VERIFICATION-RETENTION-MAINTENANCE.md)，可观测性与通知见 [docs/VERIFICATION-OBSERVABILITY.md](docs/VERIFICATION-OBSERVABILITY.md)，真实 DSH 验证补齐见 [docs/VERIFICATION-REAL-DSH-GAPS.md](docs/VERIFICATION-REAL-DSH-GAPS.md)，v0.2.0 发布与生产 profile OTA 见 [docs/VERIFICATION-RELEASE-V0.2.0.md](docs/VERIFICATION-RELEASE-V0.2.0.md)，v0.2.1 页面布局修复见 [docs/VERIFICATION-UI-SCROLL-V0.2.1.md](docs/VERIFICATION-UI-SCROLL-V0.2.1.md)，会话输入区快速创建任务见 [docs/VERIFICATION-QUICK-CREATE.md](docs/VERIFICATION-QUICK-CREATE.md)，v0.2.2 发布与生产 profile OTA 见 [docs/VERIFICATION-RELEASE-V0.2.2.md](docs/VERIFICATION-RELEASE-V0.2.2.md)。

项目约束文件自动读取与在线编辑见 [docs/VERIFICATION-CONSTRAINTS-FILE.md](docs/VERIFICATION-CONSTRAINTS-FILE.md)，角色中文显示见 [docs/VERIFICATION-ROLE-LABELS.md](docs/VERIFICATION-ROLE-LABELS.md)，角色 ID 与能力中文显示见 [docs/VERIFICATION-ROLE-CAPABILITY-LABELS.md](docs/VERIFICATION-ROLE-CAPABILITY-LABELS.md)，v0.2.6 发布与生产 OTA 见 [docs/VERIFICATION-RELEASE-V0.2.6.md](docs/VERIFICATION-RELEASE-V0.2.6.md)，v0.2.5 发布与生产 OTA 见 [docs/VERIFICATION-RELEASE-V0.2.5.md](docs/VERIFICATION-RELEASE-V0.2.5.md)，v0.2.4 发布与生产 OTA 见 [docs/VERIFICATION-RELEASE-V0.2.4.md](docs/VERIFICATION-RELEASE-V0.2.4.md)。

调度策略面板（隔离 profile 真实 DSH）：

![调度策略面板](docs/workbench-m2-1-policy.png)

预算与并发面板（隔离 profile 真实 DSH，Token 用量来自脚本化模型的真实投影）：

![预算与并发面板](docs/workbench-m2-2-budget.png)

项目规约面板（隔离 profile 真实 DSH）：

![项目规约面板](docs/workbench-m2-3-constraints.png)

移动端 390px 工作台（隔离 profile 真实 DSH）：

![移动端工作台](docs/workbench-m2-4-inbox.png)

设置页：策略与自动化与事件保留配置（M3-1 按 `原型图-v6` 对齐，隔离 profile 真实 DSH）：

![设置页策略与自动化](docs/settings-m3-1-strategy.png)

![设置页事件保留](docs/settings-m3-1-retention.png)

设置页诊断：5 张摘要卡、最近错误、维护操作与事件时间线：

![设置页诊断](docs/settings-m3-1-diagnostics.png)

移动端 390px 设置页（顶部分段与诊断维护操作）：

![移动端设置页诊断](docs/settings-m3-1-mobile.png)

2000 工作项 / 100000 事件容量夹具下的工作台首屏与分页（M3-2，隔离 profile 真实 DSH，无新页面）：

![M3-2 工作台首屏](docs/workbench-m3-2-first-screen.png)

![M3-2 加载更多工作项](docs/workbench-m3-2-load-more.png)

M3-3 设置-诊断页内的只读运行指标区（隔离 profile 真实 DSH；未新增页面）：

![M3-3 运行指标](docs/settings-m3-3-metrics.png)

移动端 390px 运行指标区：

![M3-3 运行指标移动端](docs/settings-m3-3-metrics-mobile.png)

M3-4 设置-诊断页内的数据版本与条件回滚入口（隔离 profile 真实 DSH；未新增页面）：

![M3-4 数据版本与回滚入口](docs/settings-m3-4-data-version.png)

移动端 390px 数据版本区：

![M3-4 数据版本移动端](docs/settings-m3-4-data-version-mobile.png)

M3-5 页头项目选择器与项目甲工作台（隔离 profile 真实 DSH；未新增页面）：

![M3-5 项目选择与工作台](docs/workbench-m3-5-projects.png)

M3-5 设置页按当前项目加载：

![M3-5 设置页项目](docs/settings-m3-5-projects.png)

移动端 390px 项目选择与新建项目后的工作台：

![M3-5 项目选择移动端](docs/workbench-m3-5-projects-mobile.png)

M3-6 公开 Release v0.1.0 面板显示真实 GitHub 上 v0.1.1 可升级（点击“一键升级”后升级到 v0.1.1）：

![M3-6 旧版面板提示 v0.1.1](docs/release-m3-6-update-available.png)

M3-6 当前 main 面板经本地演练清单提示候选版本 0.1.2-m36.1 可升级：

![M3-6 当前面板提示候选版本](docs/release-m3-6-current-update-available.png)

M3-6 回滚到公开 v0.1.1 后重装当前 main：项目与目标保持，真实 GitHub 清单仍为 v0.1.1：

![M3-6 回滚后恢复](docs/release-m3-6-after-rollback.png)

![目标与任务面板](docs/plugin-panel.png)

发现新版本并等待一键升级：

![发现新版本](docs/plugin-panel-update.png)

## 可观测与运维配置

- 结构化日志默认写入 `<DSH_HOME>/logs/session-matrix-next.log`（可用 `SMN_LOG_FILE` 指定）；JSON 行包含 `projectId`、`workItemId`、`runId`、`attempt`、`effectId`、`eventId`、`actor`、`reason`、`correlationId` 等字段，过滤 `payload`/`report`/`brief`/`summary`/`token` 等敏感字段；默认按大小轮转：单文件 `SMN_LOG_MAX_BYTES`（默认 5 MiB，`0` 关闭）、总文件数 `SMN_LOG_MAX_FILES`（默认 5，含当前文件），不压缩。
- 项目级命令限流默认 `600` 次 / `60` 秒、待处理写入上限 `64`；可用 `SMN_COMMAND_RATE_MAX`、`SMN_COMMAND_RATE_WINDOW_MS`、`SMN_COMMAND_QUEUE_LIMIT` 调整，设为 `0` 关闭对应限制。Host 级全局限流跨项目共享，默认 `1200` 次 / `60` 秒，可用 `SMN_GLOBAL_RATE_MAX`、`SMN_GLOBAL_RATE_WINDOW_MS` 调整（`0` 关闭），覆盖 owner/agent 命令与维护命令，内部 outbox/timer/budget 与 bootstrap 不占全局额度。超限返回 `429 rate_limited` 与 `Retry-After`，不写事件、不占 `operationId`，读取接口继续可用。
- 可选异常通知默认关闭；设置 `SMN_NOTIFY_WEBHOOK_URL` 后，在 `exception.opened` 提交成功时异步 POST 最小摘要（可设 `SMN_NOTIFY_TIMEOUT_MS`、`SMN_NOTIFY_MAX_QUEUE`）。失败按网络错误/超时/408/429/5xx 指数退避重试：`SMN_NOTIFY_MAX_ATTEMPTS`（默认 3）、`SMN_NOTIFY_RETRY_BASE_MS`（默认 1000）、`SMN_NOTIFY_RETRY_MAX_MS`（默认 30000），其他 4xx 立即耗尽；重试队列只在内存，退出丢弃。另可选 DSH IM 通道：设置 `SMN_NOTIFY_IM_CHAT` 并在 DSH 中启用 `im` 服务后，向该已加入聊天发送同样的最小摘要（稳定 `operationId`）。通知失败或队列满不会影响项目状态，收件箱仍是唯一事实入口。诊断页“运行指标”卡片底部可选启用浏览器桌面通知（`Notification` 权限，面板打开时每 10 秒轮询全部项目聚合收件箱，新开放异常显示系统通知，不显示说明/验收/报告正文）。
- 项目数据版本为聚合 v3（事件 schema v1、投影 schema v1）；旧目标/任务状态仍为 v1。升级前请按 [docs/DATA-VERSIONING.md](docs/DATA-VERSIONING.md) 备份 `DSH_HOME/sessions` 与 `storages`；启动迁移会在 `dsh_session_matrix_next_core` 表内保存 `data-migration-backup/<projectId>` 与 `data-migration/<projectId>`；更高版本数据以只读 `schema_too_new`（HTTP 409）加载。运行指标累计计数保存在同表的辅助键 `observability/global` 与 `observability/project/<projectId>`（默认每 `SMN_METRICS_INTERVAL_MS=15000` 毫秒及 Hub 关闭时刷盘），不属于项目聚合、不参与事件重放。
- 多项目：项目注册表、会话绑定目录与席位创建日志位于核心存储域的 `registry/projects`、`registry/session-bindings`、`registry/session-creations`。页头项目选择器切换当前项目，`/core/*` 请求携带 `projectId`；同一会话同一时刻只能绑定一个项目；默认最多 20 个项目（`SMN_MAX_PROJECTS`）。运维手册见 [docs/OPERATIONS.md](docs/OPERATIONS.md)，发布/升级/回滚手册见 [docs/RELEASE.md](docs/RELEASE.md)。

## 当前限制

已发布的 **v0.2.0** 包含自动分派、成员会话编排、任务依赖、评审、门禁、任务树等完整方案能力，覆盖 M1-1 至 M1-8（计划提交、角色能力/自动分派、Outbox 投递/回执、结构化工作单/汇报、独立评审、任务依赖/自动解锁、持久定时器/异常收件箱，以及真实 DSH 脚本化模型端到端与崩溃恢复）、M2-1（策略化风险门禁、可配置重试/退避/SLA/评审轮次、连续失败席位隔离与恢复、持久暂停/恢复以及工作台策略面板）、M2-2（项目/席位每日 Token 与唤醒预算、项目与席位并发、上下文高水位、DSH 投影采样、超限自动暂停与预算异常）、M2-3（deny 工具守卫、require 报告校验与成果文件校验、gate 约束、guideline 与评审必审、Run 约束快照及项目规约面板）、M2-4（≤640px 移动端三视图、列表优先与底部详情抽屉、44px 触控、拒绝/取消二次确认、sticky 写入反馈、空/失败态与 stale revision 自动重试）、M2-5（会话头部“工作”标签、加入项目、只读当前工作/Run/汇报、折叠诊断面板、Outbox/定时器/事件保留摘要、最近错误与按工作项筛选的时间线）、M2-6（工作台/目标加载状态、空态下一步聚焦、会话列表/核心/更新/诊断失败重试、诊断与会话初始请求卸载中止、更新轮询停止、底部详情监听器与滚动锁清理）、M2-7（头部与更新入口收敛、桌面折叠策略与规约、字号/圆角/文案统一、工作台内容进入动效与 reduced-motion 验证）、M3-1（保留策略与自动压缩、基线快照与摘要、读模型重建、owner 维护命令、顶部“设置”页签与按原型重做的设置页/诊断页；M2-4 的三视图与 M2-7 的折叠“策略与规约”已由 M3-1 的设置页取代）、M3-2（2000 工作项/100000 事件夹具、有界分页首屏与加载更多、SIGKILL 崩溃点与并发演练）、M3-3（诊断指标、结构化日志、429 限流降级与可选 webhook 通知）、M3-4（聚合 v1/v2→v3 启动迁移、迁移前备份与迁移记录、条件回滚、更高版本只读降级；诊断页内数据版本与回滚入口）、M3-5（项目注册表与多项目 Hub、跨项目会话唯一绑定、页头项目选择/新建、长期运行手册）与 M3-6（真实 GitHub v0.1.0→v0.1.1 一键升级与候选版本升级、回滚到公开 v0.1.1、重装 main 恢复、发布 dry-run）以及后续补齐任务 1–15；这些能力已随 **v0.2.0** 发布。详见 [docs/DETAIL.md](docs/DETAIL.md)。

- 会话输入区快速创建任务（v0.2.2）：在已绑定项目席位的 DSH 会话输入区提供“创建任务”按钮，点击后在输入框上方打开快速创建面板，预填当前输入（首个非空行作标题、其余作说明），要求填写验收标准，可选择目标与具备 `execute` 能力的执行角色；通过既有 owner 命令 `workItem.create` 创建 `risk=medium`、`requiresApproval=false` 的工作项。高风险目标和既有门禁仍生效（面板提示执行前/完成后人工审批）；不会发送或清空输入框，成功后可直接跳到目标页工作项详情。验证：隔离真实 DSH + Chromium 的 `tests-e2e/quick-create/run.mjs` **14/14**（0 pageerror、0 console error），`pnpm test` 254 项、`pnpm run check` 通过。限制：只创建工作项、不创建目标；默认最新目标；不提供阶段/路径/动作/父工作项/多验收标准/风险字段；仅在已绑定会话显示，绑定变更需重新挂载/刷新；已随 v0.2.2 发布，生产 profile 已通过真实 OTA 更新并在生产绑定 `主控` 会话中验证按钮与面板（未提交新任务）。详见 [会话输入区快速创建任务验证记录](docs/VERIFICATION-QUICK-CREATE.md)。
- 立即续跑被中断的 Agent Turn 依赖 DSH 实验性 bundle `@deepseek-ai/dsh-session-auto-resume`；它默认关闭，需要部署 profile 显式启用。未启用时，插件仍以持久 Timer、重试退避与异常收件箱处理未汇报运行，但不会在重启后立刻续跑原 Turn。
- M1-8、M2-2、M2-3、M2-5、M2-6 与 M2-7 的验证使用本地脚本化模型、隔离 profile 与临时探针插件；M2-1、M2-4 与 M2-6 的验证使用隔离 profile 与临时探针（M2-1 以假席位注入真实投递失败，M2-4 以真实 390px 浏览器视口验证，M2-5 使用真实会话视图并挂起首个模型响应以稳定展示已投递 Run，M2-6 以路由挂起/中止与浏览器监听器计数验证加载/失败/清理）；M2-7 使用隔离 profile、2 个真实会话、本地脚本化模型与临时探针，在 375/390/768/1280/1440 与深浅色下验证布局、动效与 reduced-motion；M3-1 使用隔离 profile `next-m31`、2 个真实会话、本地脚本化模型与临时探针，验证保留策略、自动压缩、三条维护操作、390px 设置页与压缩后两次重启恢复（32 项检查）；M3-2 使用隔离 profile `next-m32`（无模型调用）与 2000 工作项/100000 事件夹具验证真实面板首屏/分页/新增工作项，并用 `tests-e2e/m3-2/run.mjs` 在相同规模夹具上执行恢复、SIGKILL 三个提交边界、8 路并发与读模型重建演练（27 项检查）；探针不随包发布；任务 11 起原型对齐脚本为会话工作视图增加临时 probe（仅隔离 profile）与本地回环 scripted 模型预热一次会话，未访问外部 provider。约束作用域支持 `roles`、`taskTypes`、`paths`、`actions`；`taskType` 可显式填写，留空时按标题/说明的关键词规则确定性推断（显式值不被覆盖），推断值用于作用域匹配、工作单与工具守卫的活动任务类型；非 `deny` 约束的路径/动作按工作项声明的 `paths`/`actions` 匹配（未声明不命中），`deny` 仍按可观察的工具名/参数匹配；guideline 的 `docRef` 在保存时校验项目内文档、按需校验 SHA-256 并写入规范化 `sha256:<hex>`，缺失/目录逃逸/哈希不匹配会被拒绝（`constraint_doc_missing`/`constraint_doc_unverified`/`constraint_doc_hash_mismatch`），文档内容仍只作引用与提示；会话策略支持 `sessions.autoCreateSeats / rotationMode / contextHighWaterPercent / allowReplacement / agentPreset`：自动新增席位在真实 DSH 中已验证（缺角色时创建普通会话并绑定，按策略设置标题与预设，M1-8 `session-policy` 5 项）；手动与自动轮换只作用于无活动 Run 且未隔离的席位，在途 Run 不迁移、不重投；`perWorkItem` 由 `sessionWorkItemId` 限定；`perPhase` 按工作项显式 `phase` 字段轮换，未填写阶段的旧工作项沿用运行边界回退；上下文高水位在席位空闲时轮换并清零旧压力；项目暂停、只读或预算耗尽时停止自动新增/轮换，预算自动暂停优先；每次轮换写 `sessionHistory`（新会话标题默认“席位名称 · 新会话”；预设按显式 > 角色同名可用预设 > 策略兜底 > DSH 默认解析，见上文本轮修复），后续工作单只带结构化上下文。限制：阶段字段可选，未填写时 `perPhase` 沿用旧运行边界回退；新会话标题最多 80 字符且 DSH 按 80 UTF-8 字节截断，非法标题由 DSH 拒绝后归档清理；预设由 DSH 校验，失效预设会导致创建失败并清理；上下文高水位与预算 `budgets.contextHighWaterPercent` 是两个阈值，预算自动暂停优先；手动新建默认标题为席位名称；未填写预设时按显式预设 > 角色同名可用预设 > 项目策略兜底 > DSH 默认解析（v0.2.3 修复，此前手动新建留空为 DSH 默认、自动路径使用策略 `agentPreset`）；角色提示仍由工作单与预设提供，不自动修改 DSH 全局预设；创建/换新失败时会归档新会话，归档不可用或失败时保留创建日志并在重启或相同 operationId 重试时再尝试；移动端视图仅在 ≤640px 启用，工作台行打开可操作的底部详情抽屉（显示该工作项开放异常并可直接批准/拒绝/重试/取消等，拒绝与取消二次确认；可进入完整详情页），收件箱与深链仍打开完整详情页；会话内工作视图在页面可见时每 5 秒自动刷新、页面隐藏时暂停并在恢复可见时立即刷新、离开视图时清理定时器和监听，加入项目可选择项目；诊断页摘要只读，owner 维护操作（对账在途投递 / 重建读模型 / 刷新保留策略）需二次确认、不追加事件；M2-6 卸载时中止的是会话/诊断的初始加载请求，用户主动刷新与加入请求仍由请求自身完成；M2-7 从其它页签返回工作台时会重播一次内容进入动画，刷新、审批写入与其它原地状态更新不重播；深色主题通过 Chromium 的 `prefers-color-scheme: dark` 验证；M3-1 的年龄压缩当时只在提交或手动刷新时评估（任务 12 已新增每项目默认 60 秒的后台保留 worker，`SMN_RETENTION_INTERVAL_MS` 可调，只读跳过、无变更不写盘），操作幂等回执当时不裁剪（任务 12 已按 30 天 / 2000 条窗口裁剪并始终保护 `seat.create`/`seat.rotate`；回执窗口固定，未通过策略或环境变量暴露），`diagnostics.reconcile` 当时不查询 DSH 会话回执（任务 12 已在本地终态/租约对账后对至多 20 个 dispatching `run.deliver` 副作用查询会话历史并补记 `run.delivered`，每次查询 5 秒超时），`readModel` 当时只记录上次重建元数据（任务 12 在压缩/裁剪时刷新 `baseSeq`/`eventsReplayed`/`digest`/`updatedAt`）；M3-1 时原型对齐只覆盖 `原型图-v6` 的设置页与诊断页；2027-01-01 的补充对齐已按 v3–v6 重做工作台、目标页、团队页与约束抽屉，剩余差异见 [docs/VERIFICATION-PROTO-ALIGNMENT.md](docs/VERIFICATION-PROTO-ALIGNMENT.md)，策略页的“事件保留”字段为 M3-1 新增；M3-2 的工作台分页每页 50 项并通过“加载更多工作项”追加，当时未引入虚拟滚动（任务 14 已对超过 100 行的单项目/全部项目工作项列表启用虚拟滚动，DOM 行数不再随已加载页数线性增长），有界视图包含全部目标与开放异常，运行面板为当前页/活跃/最近 20 次/异常引用运行的子集（计数仍为全量），首屏 162ms、恢复 646ms 与内存 18.1MiB 为本机隔离测量；崩溃演练使用与 DSH 存储相同原子语义的 AtomicFileStorage 子进程注入，并发演练为单 Actor 队列内 8 路。M3-3 的运行指标当时按请求从快照与运行时派生、不持久化（任务 13 已将 Actor 累计计数与全局日志/通知/限流累计写入 `observability/*` 辅助键并在重启恢复，最近日志缓冲、当前队列深度、通知待发队列与限流窗口仍不持久化）；限流当时仅为单项目 Actor 内的实时窗口（任务 13 已新增 Host 内跨项目共享的全局限流 `SMN_GLOBAL_RATE_MAX` 默认 1200/60 秒，窗口不持久化、不跨进程，内部 timer/outbox/budget 命令与旧版 `/goals`/`/tasks` 写入不在全局额度内）；结构化日志当时为 append-only JSON 行且未实现自动轮转（任务 13 已按大小轮转，默认 5 MiB × 5 文件、不压缩）；可选通知当时仅通用 webhook（任务 13 已加入指数退避重试、可选 DSH IM 通道与浏览器桌面通知开关；仍只对 `exception.opened` 触发、收件箱仍是事实入口）；运行指标卡片是在既有设置-诊断页面内追加的只读区块，原型图-v6 诊断原型本身没有该卡片。M3-4 的插件内回滚仅适用于迁移后无业务提交（允许启动 `timer.reconciled` 与预算采样 `budget.sampled` 两类后台/审计尾部事件；项目重命名会提交 `project.updated` 使回滚不可用，删除项目会移除迁移记录与备份）、Outbox/Timer 未变化且未压缩的数据；已有新提交时需按 `docs/DATA-VERSIONING.md` 使用 DSH_HOME 备份恢复；旧目标/任务状态仍为 v1，未来更高版本只读降级要求保留可读 snapshot；真实 DSH 演练以替换 profile link 与重启模拟升级；真实 GitHub Release 一键升级链路已在 M3-6 回归（v0.1.0→v0.1.1），且未启动模型运行（活动 Run 保持由单测夹具覆盖）。M3-5 的多项目为单 Host 单 owner 内的多项目：项目切换/重命名/删除由任务 14 补齐（删除不删除项目目录或 DSH 会话，默认项目与活动运行/未完成会话创建拒绝），项目目录在创建时自动创建，旧版目标与任务移入“目标”页的折叠兼容区（仍为全局数据）；每个项目启动时加载聚合并启动四组后台 worker（Outbox、Timer、预算、保留），默认最多 20 个项目；任一项目聚合打不开会使 Hub 启动失败（fail-fast）；项目注册表/会话目录遇到更高版本/未知格式 fail-fast；M3-5 当时使用任意 `sessionId` 验证唯一绑定与路由，未用真实 DSH 会话执行 Agent 工具调用（任务 15 已用两个独立项目的真实执行/评审会话补齐 `matrix_work`/`matrix_review` 路由验证），未做多日浸泡；任务 14 增加 5 项目 × 300 工作项 / 1000 事件的隔离压测（见 [VERIFICATION-SCALE-LIFECYCLE.md](docs/VERIFICATION-SCALE-LIFECYCLE.md)）。M3-6 的真实验证使用隔离 profile 与临时 DSH_HOME，公开 GitHub 清单的升级链只覆盖既有 v0.1.0→v0.1.1；当前 main 到候选版本（0.1.2-m36.1）的升级用临时分支 commit 与本地清单（`SESSION_MATRIX_NEXT_UPDATE_URL`）演练，未创建新 Release，发布流程只做 dry-run；公开 v0.1.0→v0.1.1 升级返回 `applied`；任务 15 在关闭 `hmr` 的隔离 profile 中复跑候选升级，真实插件管理器返回 `restart-required` 并在重启 DSH 后生效；两次升级均未调用模型或绑定真实 DSH 会话；候选分支与 worktree 已删除。M2 策略与体验已全部完成，M3-1 至 M3-6 已完成，M0–M3 既定范围全部完成。
- 协调者自动拆解（后续目标 `P0`）：仅当存在具备 `plan` 能力的协调者席位、目标无工作项、没有已接受计划且没有历史计划 Run 时，`objective.create` 才自动启动计划 Run；计划 Run 计入项目和席位并发。`matrix_plan` 由真实 DSH 协调者会话调用，Host 校验 DAG、角色/能力、数量与验收标准，最多允许 3 次修订拒绝；失败后由 owner 的 `plan.retry` 重试，不自动重试。限制：活动中的计划 Run 目前没有超时或 UI 取消入口；计划项不支持 `requiresApproval`，门禁由风险策略决定；自动规划不会为已有工作项的旧目标补建计划。完成时真实 DSH `M1-8` 为 8 个场景 169 项（`coordinator-plan` 11 项、`seat-lifecycle` 8 项、`orphan-cleanup` 5 项）与原型对齐 33/33 通过；该次原型对齐运行 0 次浏览器 console error（当前 M1-8 为 10 个场景 180 项，见任务 6）。
- 席位生命周期（后续目标 `P0`）：新增 `seat.create` 与 `seat.unbind` owner 命令；Team 页可直接新建普通 DSH 会话并立即绑定为席位，也可对空闲席位二次确认后解绑；解绑保留席位记录（`state=removed`）、会话与历史任务，递增 `bindingEpoch`，移除跨项目绑定目录，并注销该会话的矩阵工具；有活动 Run 或未完成工作项引用时拒绝解绑。会话选择器标出“已在本项目绑定/已绑定到其他项目/跨项目绑定冲突”并禁用不可选会话；会话列表附带 `matrixBinding` 与 `archived`。`seat.create` 与 `seat.rotate` 使用 Host 预生成会话 ID、提交前创建日志、已提交 operation 预检和失败归档补偿；DSH 无删除会话 API，清理使用 `workspaceRegistry.archiveSession(..., { stopActivity: true })`，启动时对崩溃遗留的创建日志执行归档清理。真实 DSH 验证：M1-8 `seat-lifecycle`（8 项）验证新建会话安装 `matrix_work`/`matrix_review`/`matrix_plan`、解绑后工具注销且会话保留；`orphan-cleanup`（5 项）验证重启后真实归档遗留未绑定会话；原型对齐 33/33 验证新建、解绑与跨项目标识 UI。限制：`seat.unbind` 会保留已解绑席位记录且不允许活动 Run/未完成工作项；`seat.create` 的可选标题/预设与自动新增席位的真实 DSH 路径已由后续任务 6 补齐（当前 M1-8 10 个场景 180 项）；归档不可用或失败时保留创建日志，并在重启或相同 `operationId` 重试时再尝试，`seat.unbind` 不归档旧会话；同 `operationId` 重放会校验确定性参数，已解绑席位 ID 不能复用但同一会话可重新绑定到新席位。详见 [席位生命周期验证记录](docs/VERIFICATION-SEAT-LIFECYCLE.md)。
- 工作项依赖编辑与角色-能力目录（后续目标 `P1`）：新增 `workItem.dependencies` owner 命令与 `workItem.dependenciesUpdated` 事件；仅无 Run 且处于待依赖、待分派或执行前门禁状态的工作项可调整依赖，保存时校验字段、最多 20 条、唯一性、存在性、自依赖并检测依赖环（`dependency_cycle` 返回 HTTP 409），随后重算为 `open/dependency`、`ready/assignment` 或 `waiting_human/gate` 并清空分派/评审席位。设置-策略页新增角色与能力目录卡片，可增删角色、编辑能力并提示活动席位/约束/未完成工作项的直接引用；被直接引用的角色不能移除（前端禁用、后端再次校验）。工作项详情页选择/移除前置并保存，保留“工作项依赖已更新”审计时间线。验证：`pnpm test` 207 项（新增领域、CoreService 与 HTTP 映射测试）；真实 DSH 原型对齐 40/40（新增 7 项角色/依赖 UI 检查，0 pageerror、0 console error）；M1-8 回归 8 个场景 169 项；`pnpm run check` 通过。限制：依赖编辑仅限尚未开始执行的工作项，不提供拖拽、多选或批量编辑；角色目录使用既有设置分类，不提供描述/权限/版本历史/合并/导入，直接引用保护要求先处理席位、约束或未完成工作项。详见 [工作项依赖与角色目录验证记录](docs/VERIFICATION-OWNER-UI.md)。
- SLA 二次升级（后续目标 `P1`）：策略新增 `sla.escalationMs`（默认 120 秒，1 秒–24 小时；旧快照回退默认值）。活动或等待审批会话在首次 `run.sla`/`review.sla` 催办后记录 `slaNudgedAt` 并持久安排 `run.sla.escalation`/`review.sla.escalation`；二次检查若会话已空闲按 `no_report`/`no_verdict` 失败，仍活动/等待审批则记录 `slaEscalatedAt` 并在 owner 收件箱打开 `sla_escalated` 异常，提供“继续等待/取消工作项”，不判失败、不取消、不重投、不重复催办。继续等待清除升级标记并保持运行；取消结束工作项与运行；正常汇报/评审完成后自动关闭异常；收件箱、诊断与 webhook 使用“SLA 升级”标签。验证：`pnpm test` 212 项；真实 DSH M1-8 9 个场景 175 项（新增 `sla-escalation` 6 项）；原型对齐 41/41（新增策略页 SLA 字段检查）；M3-4 旧数据升级/回滚回归 29/29；`pnpm run check` 通过。限制：每次运行只升级一次，继续等待后不再重复提醒；策略变更只影响之后的催办/升级；首次读取会话状态失败时不催办也不判失败；未创建新 Release，生产 profile 未改动。详见 [SLA 二次升级验证记录](docs/VERIFICATION-SLA-ESCALATION.md)。
- claim 分派模式（后续目标 `P1`）：`policy.assignment.mode` 支持 `auto`/`manual`/`claim`，新增 `assignment.claimTimeoutMs`（默认 120 秒）。claim 模式下绑定席位通过 `matrix_work action=list` 查看可领取的就绪工作项，并用 `action=claim`（`workItemId`）领取；领取校验席位绑定、角色/能力、席位容量、项目并发、项目暂停、隔离与换新要求。领取会创建执行 Run 与领取租约；未开始且会话空闲/未投递的 Run 到期后释放回待领取，取消 Run 并释放席位容量；活动或等待审批会话不被打断，之后沿用正常 SLA。设置-策略页新增“分派方式/领取超时”，工作台待安排项显示领取模式、运行显示领取租约，诊断和节点使用领取事件/定时器标签。验证：`pnpm test` 215 项；真实 DSH M1-8 9 个场景 175 项回归通过；原型对齐 43/43（新增分派模式/领取提示 UI 检查）；M3-4 升级/回滚回归 29/29；`pnpm run check` 通过。限制：claim 为拉取模式，当前不自动唤醒空闲席位，需席位会话主动调用 `matrix_work`；租约只释放未开始且会话空闲/未投递的 Run；未创建新 Release，生产 profile 未改动。详见 [claim 分派模式验证记录](docs/VERIFICATION-CLAIM.md)。
- 会话策略补齐（后续目标 `P1`）：工作项可选 `phase` 字段贯穿计划、工作单、Agent 读取与 owner UI；席位记录 `sessionPhase`，`perPhase` 按显式阶段轮换，未填写阶段的旧工作项沿用运行边界；策略 `sessions.agentPreset` 作为自动新增/自动轮换的新会话兜底预设（后续修复改为：显式预设 > 角色同名预设 > 策略兜底 > DSH 默认）；`seat.create`/`seat.rotate` 支持标题与预设，标题经 DSH `sessionController.rename` 写入，标题或绑定失败会归档未绑定会话并保留创建日志；自动新增和自动轮换在项目暂停、只读或预算耗尽时停止。验证：`pnpm test` 221 项；真实 DSH M1-8 10 个场景 180 项（新增 `session-policy` 5 项）；原型对齐 45/45（新增新会话预设/显式阶段选项与新建会话标题 UI 检查）；M3-4 升级/回滚回归 29/29；`pnpm run check` 通过。限制：阶段可选、标题 80 字符/DSH 80 字节、预设由 DSH 校验、自动新增仅限 auto 分派与角色缺人、预算自动暂停优先；未创建新 Release，生产 profile 未改动。详见 [会话策略验证记录](docs/VERIFICATION-SESSION-POLICY.md)。
- “全部项目”工作台补齐（后续目标 `P1`，历史记录）：工作台首次进入默认选择“全部项目”；目标/团队/设置强制单项目并退出全部项目范围。`GET /core/workbench-all` 支持 `itemLimit`/`itemCursor`/`itemScope`，跨项目分页返回带项目标签的工作项与状态页签计数；聚合返回席位明细、最近自动事件、项目预算与执行/评审中席位计数。全部项目 KPI 对齐单项目（含今日自动动作与 Token 预算），工作项卡片支持状态页签、加载更多与“查看”进入项目详情，右列增加自动引擎与在线席位卡片。验证：`pnpm test` 223 项；真实 DSH 原型对齐 51/51（新增 6 项检查，0 pageerror/console error）；M1-8 10 个场景 180 项与 M3-4 29/29 回归通过；`pnpm run check` 通过。限制：全部项目视图只读；工作项分页无跨项目搜索；自动引擎/今日动作当时为最近事件近似（已在任务 8 改为持久化小时统计）；席位与自动事件有返回上限；未创建新 Release，生产 profile 未改动。详见 [全部项目工作台验证记录](docs/VERIFICATION-ALL-PROJECTS.md)。
- 工作台自动引擎持久化小时统计（后续目标 `P1`）：项目投影新增 `autoEngine.hours`，按 UTC 小时保留最近 48 个桶，统计 `workItem.assigned`、`run.reported`、`review.completed` 三类事件；仅实际状态变更时累加，幂等重放不重复计数并裁剪旧桶。单项目与全部项目接口分别输出 `autoEngine`（含 `source`、`retentionHours`、`hours[]`），全部项目由 Hub 合并小时桶并给出每个项目的 `autoEngineSource`。工作台 KPI“今日自动动作”和近 6 小时柱状改用持久化小时桶（缺失时回退保留事件），KPI 类别名由“通过”改为“评审”；最近动作列表仍取诊断事件。验证：`pnpm test` 226 项（新增领域、视图、Hub 与 CommitStore 重开恢复用例）；真实 DSH 原型对齐 52/52（新增持久化 API 检查与界面柱状检查，0 pageerror/console error）；M1-8 10 个场景 180 项、M3-4 29/29 与 M3-2 27/27 回归通过；`pnpm run check` 通过。限制：只保留 48 个 UTC 小时桶；非整小时时区跨本地午夜有最多 1 小时归属误差；只统计三类事件且评审不区分通过与驳回；旧已压缩基线首次新自动事件后不回溯压缩前缀；无更长趋势与按项目小时曲线；未创建新 Release，生产 profile 未改动。详见 [自动引擎验证记录](docs/VERIFICATION-AUTO-ENGINE.md)。
- 工作项详情与目标流程体验（后续目标 `P1`）：面板内 URL 哈希 `#smn-matrix?tab=…&project=…&objective=…&view=…&selected=…&item=…&zoom=…&x=…&y=…` 保存当前视图，初始化与 `hashchange` 可恢复；详情页新增开放异常“待你决定”卡片，可直接批准/拒绝/重试/重新评审/解除阻塞/强制继续/取消/知道了/继续等待（拒绝/取消二次确认），提交后保持详情并刷新；目标视图模式、选中项与流程缩放平移提升到父组件，详情返回与依赖跳转后保留，任务树标题可直接进入详情；流程按依赖拓扑分层并绘制真实依赖边，支持 0.6–1.6 倍缩放、重置与拖动平移，悬停/聚焦/选中节点高亮其上游依赖路径；移动端保持纵向静态列表。验证：`pnpm test` 226 项；真实 DSH 原型对齐 61/61（新增 9 项检查，0 pageerror）；M1-8 10 个场景 180 项、M3-4 29/29 与 M3-2 27/27 回归通过；`pnpm run check` 通过。限制：深链为面板内哈希，流程不支持拖拽改布局/依赖、下游高亮或节点拖拽，移动端无缩放手势，详情只处理该工作项的开放异常；未创建新 Release，生产 profile 未改动。详见 [详情与流程验证记录](docs/VERIFICATION-DETAIL-FLOW.md)。
- 约束能力补齐（后续目标 `P1` 任务 10）：工作项与计划项新增可选 `paths[]`/`actions[]`（项目相对路径、最多 20 条），进入工作项存储/不变量、工作单与 `matrix_work read`；工作项未显式填写 `taskType` 时由领域模型按标题优先、说明次之的关键词规则确定性推断（deploy/migrate/fix/test/docs/refactor/build/research/design/review/security/feature），显式值不被覆盖，推断值进入作用域匹配、工作单与工具守卫活动任务类型；非 `deny` 约束的 `paths`/`actions` 改为匹配工作项声明，`deny` 仍按可观察工具调用匹配并扩展嵌套动作、多路径参数与 patch 头提取；`guideline` 的 `docRef` 在提交命令前校验项目内真实文件、拒绝目录逃逸、按需校验 `sha256:` 或 64 位十六进制哈希并统一写入 `sha256:<hex>`，新增 `constraint_doc_missing`/`constraint_doc_unverified`/`constraint_doc_hash_mismatch`（HTTP 400）；约束抽屉对所有类型显示动作/路径作用域并提示哈希自动计算，工作项表单/详情新增路径与动作字段。验证：`pnpm test` 233 项；真实 DSH 原型对齐 66/66（新增 5 项检查，0 pageerror/console error）；M1-8 10 个场景 180 项、M3-4 29/29 与 M3-2 27/27 回归通过；`pnpm run check` 通过。限制：任务类型推断是固定关键词启发式，可通过显式 `taskType` 覆盖；路径/动作只按声明值做简单通配匹配，不解析依赖或文件内容；`docRef` 文档内容仍只作提示，不转成硬规则；未创建新 Release，生产 profile 未改动。详见 [约束能力验证记录](docs/VERIFICATION-CONSTRAINTS.md)。
- 移动端与会话内视图（后续目标 `P1` 任务 11）：≤640px 工作台工作项行打开可操作的底部详情抽屉，展示该工作项开放异常并直接调用 `exception.resolve`（拒绝/取消工作项需行内二次确认），提交后保持抽屉并刷新异常与工作项，决策按钮 44px；“查看完整详情”进入完整详情页；工作台聚焦、收件箱与深链仍打开完整详情页。会话内“工作”视图在页面可见时每 5 秒静默读取 `/core/session-work` 自动刷新（无加载闪烁、失败保留旧数据并显示错误），页面隐藏时暂停并在恢复可见时立即刷新，请求序号/会话/项目校验避免旧响应覆盖，离开视图时清理定时器与 `visibilitychange` 监听；手动刷新保持，元信息显示自动刷新与更新时间。验证：`pnpm test` 233 项；真实 DSH 原型对齐 71/71（新增 5 项检查，0 pageerror/console error）；M1-8 10 个场景 180 项、M3-4 29/29 与 M3-2 27/27 回归通过；`pnpm run check` 通过。限制：自动刷新是 5 秒轮询而非实时推送，隐藏标签页不刷新；抽屉只处理该工作项的开放异常，不提供依赖编辑或分派；未创建新 Release，生产 profile 未改动。详见 [移动端与会话视图验证记录](docs/VERIFICATION-MOBILE-SESSION.md)。
- 保留与维护（后续目标 `P2` 任务 12）：每个项目运行时新增后台保留 worker，默认每 60 秒（`SMN_RETENTION_INTERVAL_MS`）调用 `CoreService.runBackgroundRetention` 执行年龄/数量压缩与回执裁剪，只读项目跳过、无变更不写盘、不追加事件，变更写 `retention.applied` 结构化日志；`pruneOperationReceipts` 使用独立于事件保留的窗口（默认 30 天 / 2000 条，按 `at`/最旧 `commitSeq` 裁剪），始终保护 `seat.create`/`seat.rotate` 与当前提交 operation，提交、`retention.refresh`、后台 tick 均在同一原子写内执行并更新 `retentionSummary.prunedOperations`/`lastPrunedAt`；压缩或裁剪后刷新 `readModel` 的 `baseSeq`/`eventsReplayed`/`digest`/`updatedAt`（保留 `rebuiltAt`）；`diagnostics.reconcile` 在本地终态/过期租约对账后，对至多 20 个仍为 pending/inflight 且 Run 为 dispatching 的 `run.deliver` 副作用调用 DSH `findPromptReceipt`（5 秒超时，requestId 为 `smn-deliver:<effectId>`），找到回执时先领取 pending effect 再经内部 `run.delivered`（`reconcile-delivery:<effectId>`）补记 `messageId`/`receiptSeq` 并结算为 done，不重新提示会话，返回 `receiptChecked`/`receiptsFound`/`delivered`/`receiptsUpdated`/`receiptErrors`；诊断接口与页面显示裁剪计数、读模型元数据更新时间与回执核对结果。验证：`pnpm test` 238 项（新增 `tests/retention-maintenance.test.mjs` 5 项）；真实 DSH M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27、原型对齐 71/71 回归通过；`pnpm run check` 通过。限制：后台保留只在 DSH 存活时运行且只读跳过；回执窗口固定 30 天 / 2000 条，`at` 缺失的旧回执仅受数量裁剪，受保护会话创建/轮换回执永不裁剪，其他回执过期后重放按新命令校验 revision/参数；对账每次最多核对 20 项，查询/补记失败计入 `receiptErrors` 并留待下次重试；不修改 DSH 会话日志；未创建新 Release，生产 profile 未改动。详见 [保留与维护验证记录](docs/VERIFICATION-RETENTION-MAINTENANCE.md)。
- 可观测性与通知（后续目标 `P2` 任务 13）：新增 `host/application/metrics-persistence.js`、`metrics-worker.js` 与 `global-rate-limit.js`。指标累计计数写入核心存储域辅助键 `observability/project/<projectId>` 与 `observability/global`，每 `SMN_METRICS_INTERVAL_MS`（默认 15000）及 Hub 关闭时串行刷盘，重启恢复 Actor 累计处理/失败/峰值队列/耗时分布、日志 `total/byLevel`、通知各通道计数与全局限流 `allowed/rejected`；只读项目跳过单项目写入，诊断返回 `metrics.persistence.project/global`。全局限流在单 Host 内跨项目共享（默认 1200 次/60 秒；`SMN_GLOBAL_RATE_MAX`/`SMN_GLOBAL_RATE_WINDOW_MS`，0 关闭），owner/agent/维护命令超限返回 429 `rate_limited`（`reason=global_rate`、`scope=global`），内部 outbox/timer/budget 与 bootstrap 绕过。日志文件按大小自动轮转（`SMN_LOG_MAX_BYTES` 默认 5 MiB、0 关闭；`SMN_LOG_MAX_FILES` 默认 5 含当前文件），`metrics.logs.sink` 暴露轮转统计。通知重构为共享重试队列与 `NotificationRouter`：webhook 对网络/超时/408/429/5xx 指数退避重试（`SMN_NOTIFY_MAX_ATTEMPTS` 默认 3、`SMN_NOTIFY_RETRY_BASE_MS` 默认 1000、`SMN_NOTIFY_RETRY_MAX_MS` 默认 30000），其他 4xx 立即耗尽；可选 DSH IM 通道（惰性 `ctx.get('im')` + `SMN_NOTIFY_IM_CHAT`，`sendMarkdown` 最小摘要、稳定 `operationId`）；统计 `retried`/`exhausted`/`channels[]`。诊断页运行指标新增“全局限流”“日志与持久化”与按通道通知/重试说明，并提供“桌面通知”开关（浏览器 `Notification` 权限，面板打开时每 10 秒轮询 `/core/workbench-all?inboxLimit=20`，首次建立基线，新开放异常显示“项目 · 工作项标题”系统通知，关闭后停止并本地记忆）。验证：`pnpm test` 246 项（新增 `tests/observability-operations.test.mjs` 8 项）；真实 DSH 原型对齐 74/74（新增 3 项检查，0 pageerror/console error）；M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27 回归通过；`pnpm run check` 通过。限制：指标写入辅助键且每 15 秒刷盘（崩溃最多丢一个周期），当前 Actor 队列深度、最近日志缓冲、通知待发队列与全局限流窗口时间戳不持久化；全局限流仅单 Host 进程内跨项目、不覆盖只读查询/旧版状态写入/内部命令；日志轮转不压缩、无跨进程锁；webhook/IM 重试只在内存队列、退出丢弃，IM 需 DSH IM 服务与已加入聊天（本轮未配置真实 IM bot，单测假服务覆盖）；桌面通知是面板打开时的 10 秒轮询与浏览器权限，不是服务端推送，首次只建立基线且最多覆盖聚合收件箱前 20 条；未创建新 Release，生产 profile 未改动。详见 [可观测性与通知验证记录](docs/VERIFICATION-OBSERVABILITY.md)。
- 规模与项目生命周期（后续目标 `P2` 任务 14）：单项目工作台与全部项目工作项列表共用 `VirtualizedWorkList`，超过 100 行时启用固定行高（96px）虚拟滚动（桌面视口 480px、移动 360px、上下各 6 行 overscan），只渲染可视窗口附近的条目并保留 `data-virtualized`/`data-total`/`data-rendered`/`data-row-height`，≤100 行仍渲染普通列表；服务端分页与“加载更多”保持不变，切换状态页签/搜索/项目时重置滚动位置。项目创建在填写项目目录时自动 `mkdir recursive`（返回 `directoryCreated`/`rootPath`，失败 `project_directory_failed`/HTTP 400 且不登记）；单项目头部新增“管理项目”内联面板：重命名走 `PATCH /projects/<id>` → `project.update` 的 `name` 字段（`project.updated` 现在接受 `roles` 与/或 `name`，保留角色目录，名称 trim/折叠空白/1–120 字符/全局唯一），先写 registry 再提交，失败回滚 registry 并对 `stale_revision` 用同一 `operationId` 重试；删除走 `DELETE /projects/<id>`，拒绝默认项目（`project_delete_forbidden`）、只读（`read_only`）、活动 Run 与未完成会话创建（`project_in_use`，带 `runIds`/`operationIds`），通过后移除 registry、停止该项目后台 worker、关闭 runtime、尽力删除 `project/<id>`、`data-migration/<id>`、`data-migration-backup/<id>`、`observability/project/<id>` 并重建会话目录（返回 `cleanup.deletedKeys`/`failedKeys`），不删除项目目录或 DSH 会话，UI 需内联二次确认；存储适配器新增 `delete(key)`。迁移回滚允许的尾部事件扩展为 `timer.reconciled` 与 `budget.sampled`，其它业务提交（含项目重命名的 `project.updated`）仍使插件内回滚不可用。新增 `tests/multi-project-scale.test.mjs`：5 项目 × 300 工作项 / 1000 事件（每项目保留 500 事件）在内存存储域打开、分页读取 1500 个待安排项（游标 8 页、无重复、项目标签正确）、每个项目并行 10 次写入互不串项目、关闭后重启保持计数与 revision。`pnpm test` 254 项通过（新增 8 项：领域重命名 1、Hub 生命周期 3、HTTP 2、迁移回滚条件 2、多项目压测 1），`pnpm run check` 通过；真实 DSH 原型对齐 81/81（新增 7 项：目录自动创建、≤100 项不虚拟化、>100 项虚拟滚动与滚动后窗口更新、管理面板预填、重命名、删除二次确认、删除后回退默认并保留目录；0 pageerror/console error）；M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27、M3-5 21/21 回归通过。限制：虚拟滚动为固定行高，超出 96px 的文本被裁切；仅工作台工作项列表虚拟化，收件箱/席位/目标列表不虚拟化；重命名注册表先写但失败会回滚并 best-effort 写回，提交失败后可能短暂出现 registry 与聚合名称不一致直到重启 `syncRegistryFromRuntimes` 自愈；删除不归档/恢复，也不删除目录或 DSH 会话，清理辅助键失败会记录在 `cleanup.failedKeys` 并继续；多项目压测为单进程内存存储域，不是多日浸泡或真实 DSH 大容量驻留；未创建新 Release，生产 profile 未改动。详见 [规模与项目生命周期验证记录](docs/VERIFICATION-SCALE-LIFECYCLE.md)。
- 真实 DSH 验证补齐（后续目标 `P2` 任务 15）：新增 `tests-e2e/real-dsh-gaps/run.mjs`（隔离 `DSH_HOME`/profile `next-gaps`、真实 DSH + 本地回环脚本化模型、`seat.create` 创建真实会话），5 个场景 10 项检查覆盖：`autoCreateSeats` 自动创建并绑定缺失角色真实会话（标题 `自动 · backend`，执行/评审闭环完成）；真实 `matrix_work` 报告缺少 `require` 检查项被拒后模型重试成功，必填成果文件缺失被 Host 拒绝、文件出现后重试成功并持久化 `sha256`/`size`；每日唤醒上限 1 时真实 `run.delivered` 触发自动暂停与 `budget` 异常；usage `prompt_tokens=2000`/`contextWindow=128000` 触发预算采样 `pressureTokens=2000` 与 1% 上下文高水位自动暂停；两个独立项目中真实执行/评审会话的 `matrix_work`/`matrix_review` 路由与 `matrixBinding` 归属。`tests-e2e/m1-8/model-server.mjs` 增加兼容的 `promptTokens`/`negativeReportRemaining`/`rejectedReports` 控制。M3-6 新增 `disableHmr()`，候选升级阶段在关闭 `hmr` 的隔离 profile 中由真实 `pluginManager.updateBundle` 返回 `restart-required`，重启 DSH 后候选版本生效且项目/目标/旧数据与聚合 v3 保持；公开 v0.1.0→v0.1.1 仍验证 HMR `applied`。验证：真实 DSH 缺口脚本 **10/10**、M3-6 **23/23**（0 pageerror/console error）、`pnpm test` **254 项**、`pnpm run check` 通过。限制：脚本化模型与 usage 上报值不是推理质量/成本评估；约束负向由错误检查项名称触发、缺失成果在 Host 拒绝后由脚本创建文件；工具路由未构造跨项目 runId 负向调用（单测与目录规则覆盖）；`restart-required` 通过关闭隔离 profile 的 HMR 触发 `no-hmr` 分支而非修改包结构；M3-6 临时候选 commit 已删除；未创建新 Release，生产 profile 未改动。详见 [真实 DSH 验证补齐记录](docs/VERIFICATION-REAL-DSH-GAPS.md)。
- v0.2.0 发布与生产 profile OTA（发布任务 16，已获 owner 明确授权）：`package.json` 提升到 `0.2.0`，发布 commit `3580ef3…`，GitHub 工作流 run `53253277496` 创建公开 `v0.2.0` Release 与 `latest.json`（`commit=3580ef3…`、`publishedAt=2027-01-02T05:18:54Z`）；通过生产面板真实 `/update?force=1` 与 `/update/apply` 触发 OTA，生产 profile 依赖由 `b595db8…`（v0.1.1）更新为 `3580ef3…`（v0.2.0）、sha256 由 `70c49d91…` 变为 `846ec3d0…`，HMR 直接生效（PID `1345433` 未重启），`/bootstrap` 返回版本 0.2.0，面板目标 16/16、revision 72。验证：`pnpm test` 254 项、`pnpm run check` 通过；v0.2.0 发布后 M3-6 以新基线复跑 23/23（v0.1.0→v0.2.0 真实 GitHub 一键升级、关闭 HMR 的 `restart-required` 候选升级、回滚 v0.1.1、重装 main 与发布 dry-run）。限制：生产环境有 HMR 所以直接生效，无 HMR/重启分支由 M3-6 隔离 profile 覆盖；未单独备份生产 profile（回滚按 RELEASE.md 重装 v0.1.1 固定 commit）；发布后的文档/证据提交不改变 latest.json 固定的发布 commit。详见 [v0.2.0 发布与生产 profile OTA 记录](docs/VERIFICATION-RELEASE-V0.2.0.md)。
- v0.2.1 页面布局修复：根容器 `.smn-root` 改为占满宿主可用宽度（`max-width: none`），主页面根容器设置 `height: 100%` 与 `overflow-y: auto; overflow-x: hidden`，修复宽屏下页面未铺满、以及内容超过宿主固定高度时被 `centerCol { overflow: hidden }` 裁切且窗口不可滚动的问题；会话内“工作”视图保持原行为。验证：生产面板在 1920×1080 下根宽 1640、根高 1080；1280×720 下根高 720、scrollHeight 1031、滚轮后 scrollTop=311（修复前 1280×720 裁切 311px 且无法滚动）；0 pageerror。发布 `v0.2.1`（commit `13c033c…`，workflow `53256055249` success），生产 profile 依赖更新为 `#13c033c…`（sha256 `394b9f3b…`，mtime `2027-01-02 13:52:26 +0800`），生产 DSH PID `1345433` 未重启。限制：仅主插件页面；宿主容器策略变化需同步调整；M3-6 发布基线仍为 v0.2.0，本轮未重跑。详见 [v0.2.1 页面布局修复验证记录](docs/VERIFICATION-UI-SCROLL-V0.2.1.md)。
- 项目约束文件（v0.2.4）：只读取根目录 `AGENTS.md` 的受管 JSON 约束块，不读取子目录 `AGENTS.md` 或其它自定义文件，也不把现有自然语言正文自动转成结构化约束；文件存在但没有受管块时不会自动插入或覆盖。`AGENTS.md` 自引用 `docRef` 哈希按块外正文计算；受管文件缺失且聚合仍有约束时会导出恢复（尚无持久化的一次性导出标记）；若聚合中存在带哈希的 `AGENTS.md` 自引用 `guideline`，不会自动重建该文件（`constraint_file_self_reference`），可在“编辑约束块”中清空/重算哈希后保存。外部修改依赖 `fs.watch` 与规则视图打开时每 4 秒的 `refresh=1` 轮询，未打开面板或进程退出期间不监听；文件只读/符号链接/目录/不可读时禁用在线编辑并报错。已随 v0.2.4 发布并通过生产 OTA 更新；生产项目现有 `AGENTS.md` 无受管块，面板显示 `block_missing` 且未改写文件。详见 [项目约束文件验证记录](docs/VERIFICATION-CONSTRAINTS-FILE.md)。
- 角色中文显示（v0.2.4）：内置角色使用界面静态映射显示中文；自定义角色若仍使用英文 ID 则显示英文 ID，尚不支持为自定义角色单独配置中文名称。角色 ID 与能力名称仍为英文内部标识（用于 DSH 预设精确匹配、能力校验、席位/约束/工作项数据），本次未翻译能力名称或服务端错误信息；验证见 [角色中文显示验证记录](docs/VERIFICATION-ROLE-LABELS.md)。

完整开发路线与验收项见 [docs/ROADMAP.md](docs/ROADMAP.md)；插件面板中的开发目标与 DSH Timeline 会按同一份路线维护。

## 安全与权限

- 面板 API（目标/任务与工作台）仅 owner 可访问；其他身份无法读取或修改。
- 不读取或写入其他插件的存储域；不修改 DSH 会话日志。
- 更新只使用本仓库 Release 中的版本号、完整 commit；不会执行任意下载脚本。
- 不自动升级：必须点击页面上的“一键升级”。

## 开发检查

```sh
pnpm install
pnpm run check
pnpm test
```

目录结构：`index.js`（Host 入口）、`host/`（状态、HTTP、更新）、`client.js`（Web Client 主面板）、`locale/`（显示元数据）。
