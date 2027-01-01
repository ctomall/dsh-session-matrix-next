# Session Matrix Next 完整开发路线

**目标：** Session Matrix Next 完整方案开发

**目标说明：** 按架构设计文档第 9 章实施路线推进，分四阶段：M0 基座 → M1 自动闭环 → M2 策略与体验 → M3 规模与生产化。v0.1.0/v0.1.1 已交付 GitHub 固定 commit 安装、目标/任务最小功能与 DSH 内一键更新。2026-12-31 已确认 v1 先按单 Host、单 owner 设计；自动创建普通会话默认关闭、项目级显式开启；协调者使用标准预设与当前默认模型；门禁保守；多 Host/多 owner 留待后续扩展，不纳入当前 M0–M3 验收。前端动效与界面打磨明确使用 `ui-motion` 与 `unslop` 两个技能（M2-7）。验收：领域不变量与幂等、提交崩溃恢复、真实 DSH 目标→完成自动闭环、门禁/约束/评审、390px 移动端、2000 工作项/1e5 事件与跨版本升级。

**进度：** 已完成 22 / 32 项，待开始 10 项。**下一步：** M2-4 移动端 390px 工作台。

## 已交付首版

- [x] **已交付 v0.1.0：目标/任务、GitHub 安装与最小 UI** — 独立插件包、目标/任务/状态/进度、固定 commit 的 GitHub 安装与更新清单。
- [x] **已交付 v0.1.1：新版本提示与一键升级** — DSH 内检查 GitHub Release、显示新版本并调用 `pluginManager.updateBundle` 升级。
- [x] **已确认固定 commit 要求并提交验证记录** — 明确未固定 commit 的安装无法一键更新，提交验证文档、截图与 Release 自动发布流水线。

## 进入 M0 前

- [x] **确认进入 M0 前的三项前提**（已确认，2026-12-31）
  - v1 先按单 Host、单 owner 设计；多 Host/多 owner 作为后续扩展；
  - 自动创建普通会话默认关闭，项目级显式开启，并受预算/门禁限制；
  - 协调者使用标准预设 + 当前默认模型；门禁默认保守。

## M0 基座

目标：证明引擎与 DSH 集成可行。周期为假设值，约 2 周。

- [x] **M0-1 领域模型、状态机与 reducer** — 已实现纯领域模型、工作项/运行状态机、reducer、不变量与幂等测试；不依赖 DSH。`tests/domain.test.mjs` 覆盖 11 个场景。
- [x] **M0-2 单键提交批次：事件+Outbox+定时器** — 已实现项目级单键聚合：事件日志、投影快照、Outbox 和定时器在一次原子写入中提交；恢复时从事件日志重建投影并保留已提交的 Outbox/定时器。6 个提交存储测试覆盖写入前/后故障与陈旧快照修复。
- [x] **M0-3 项目 Actor 邮箱与命令幂等** — 已实现项目级单写者 Actor 邮箱、expectedRevision 版本检查、operationId 幂等结果持久化与重复/冲突识别；命令与事件、Outbox 同批提交，创建命令自动生成 ID。5 个 Actor 测试覆盖完整工作项闭环、并发、写后崩溃重试与失败重试。
- [x] **M0-4 DSH 适配层与假实现** — 已封装 `storageDomain` 表存储、`sessionController` 创建/投递/状态/等待/取消、作用域 `tools` 注册/限制/守卫和 `tokenMeter.contextPressure`；提供 `tests-support/fake-adapters.mjs`，8 个适配层测试覆盖参数映射、disposer 和 Actor 通过 DSH 表存储提交。真实 DSH Host 联调在 M0-7 完成。
- [x] **M0-5 最小 Owner 命令/查询 API 与页面** — 已实现 owner-only 的 `/core` 查询/命令接口，真实 DSH 存储域 `dsh_session_matrix_next_core` 已打开并持久化项目聚合；工作台可绑定 DSH 会话席位、创建目标和工作项、手动分派，并显示运行与待投递。原有目标/任务面板保留为独立标签页。页面使用 `ui-motion` 的分段标签滑动动效和 `unslop` 的 4px 网格、语义状态点与空/加载/错误态；`docs/UI-MOTION.md` 与 `docs/VERIFICATION-M0-5.md` 记录实现和真实 DSH 浏览器验证。自动投递仍在 M1。
- [x] **M0-6 崩溃注入与恢复验证** — 已用真实子进程 `SIGKILL` 在提交前（before-write）、临时文件写后（after-temp）与 rename 后（after-rename）三个边界注入崩溃，验证 ProjectActor 的命令/outbox/operation 回执和直接提交的事件/outbox/定时器批次均为全有或全无；提交后崩溃的同一 `operationId` 重试返回 `replayed: true` 且不重复写入。`pnpm test` 共 43 项通过；`docs/VERIFICATION-M0-6.md` 记录六个崩溃场景、DSH JSON 后端原子写入核对与边界。
- [x] **M0-7 插件生命周期与真实 DSH 集成测试** — 已从 GitHub 固定 commit 安装到隔离 DSH profile，真实页面加载工作台并完成绑定会话、创建目标/工作项、分派的最小集成；DSH 进程重启后数据仍在。通过插件管理器 switch 禁用后侧栏入口消失、API 返回 404；启用后恢复且核心存储域重新打开、revision 5 数据保持。通过本地测试清单与临时测试版本走插件自身“一键升级”，经 `pluginManager.updateBundle` 与 HMR 从 v0.1.1 热更新到 v0.1.2-m07.1，数据和侧栏入口均正常。卸载后 profile 依赖、node_modules 包、侧栏入口与 API 路由消失；项目数据文件按设计保留。测试分支在验证后删除；记录见 `docs/VERIFICATION-M0-7.md`。

## M1 自动闭环

目标：正常路径无人推进。周期为假设值，约 3–4 周。

- [x] **M1-1 目标/计划提交与 schema 校验** — 新增 owner 命令 `plan.submit` 与单个 `plan.accepted` 领域事件；Host 生成计划与工作项 ID，按 key 解析计划内依赖，校验目标/角色/数量/验收标准/风险/未知字段/DAG 与保留键，坏计划返回 `invalid_plan` 与逐项 `details.issues`，不写事件、不消耗 `operationId`；HTTP 映射为 400。初始就绪仅由已存在且完成的工作项依赖决定。真实 DSH 隔离 profile 的 Owner API 冒烟验证了坏计划 400、修正计划 200、同操作重放 `replayed: true` 与落盘；`pnpm test` 当时共 49 项通过。协调者计划 Run、`matrix_plan` 工具与自动解锁仍在后续 M1 任务（自动分派已由 M1-2 完成）；记录见 `docs/VERIFICATION-M1-1.md`。
- [x] **M1-2 角色能力与确定性自动分派** — 项目新增显式角色-能力目录（默认 `backend`、`frontend`、`qa`、`review`、`coordinator`、`member`）与持久 `policy.assignment.mode`（默认 `auto`，可切 `manual`）；新增 owner 命令 `project.update`（角色目录）、`policy.update`（分派模式）与 `seat.roles`（席位角色/容量）。`seat.bind` 与工作项校验角色/能力存在与组合可满足性；工作项新增 `requiredCapabilities`；执行分派要求 `execute` 能力、角色/能力匹配且容量未满，评审请求要求 `review` 能力与容量。ProjectActor 在每个命令基础事件后自动选择就绪工作项，把 `workItem.assigned` 与 `run.deliver` Outbox 追加到同一提交批次，回执返回 `autoAssignments`；排序为活跃运行数、历史执行次数、席位 ID 的确定性顺序。角色/席位更新会拒绝破坏在用席位、未完成工作项、已分派席位、评审能力或当前容量。工作台从角色目录读取角色选项、显示并切换分派模式、展示能力要求，并按能力/容量计算可手动分派的席位。`pnpm test` 当时共 61 项通过；真实 DSH 隔离 profile 冒烟验证了旧数据重放、角色目录更新、取消后自动分派、手动模式保持 ready、扩容后自动补齐与 UI 模式切换；记录见 `docs/VERIFICATION-M1-2.md`。Outbox 实际投递/回执已由 M1-3 完成；评审自动选择与依赖自动解锁仍在后续任务。
- [x] **M1-3 持久 Outbox 投递、回执与对账** — CommitStore 支持在事件批次内原子更新 Outbox 效果，并支持不推进事件 revision 的仅 Outbox 清理；ProjectActor 从 `run.dispatching`/`run.delivered`/取消失败事件派生效果状态、attempts 与租约。运行记录新增 `deliveryId`、`messageId`、`receiptSeq`；`DshSessionAdapter` 通过 `sessionController.events` 分页扫描 DSH 历史，按稳定 `source.rpcId` 查找已投递消息。新增 `OutboxWorker`：插件启动时自动运行、卸载时停止；以 Actor 内部命令领取待投递运行，使用稳定 `requestId = smn-deliver:<effectId>` 调用 DSH prompt（mode `queue`），成功后写回投递回执与历史消息 ID；对 inflight 效果先查历史、找到则补记回执，未找到则同 requestId 重投；清理已取消/失败运行的旧效果；投递异常通过 `run.fail` 进入领域重试。工作单文本包含工作项/运行/投递标识、标题、截断说明、验收标准与角色/能力要求。`pnpm test` 共 72 项通过；真实 DSH 隔离 profile 启动后自动清理 2 条已取消运行的旧 pending 效果，并把 3 条排队运行投递为 delivered，记录真实 `messageId`/`receiptSeq`，工作台无待投递计数且无错误；记录见 `docs/VERIFICATION-M1-3.md`。Agent 开始执行/结构化汇报已由 M1-4 完成，独立评审已由 M1-5 完成；退避定时器与异常收件箱已由 M1-7 完成。
- [x] **M1-4 结构化工作单/汇报与报告必填** — 工作单拆分为结构化 `buildWorkOrder` 载荷与文本投影，包含 runId、deliveryId、kind、标题、完整说明、验收标准、成果/预算/截止占位、`expectedToolProtocol` 与角色/能力；`matrix_work read` 返回完整工作单、工作项、运行与当前报告。新增 `matrix_work` Agent 工具（list/read/report）：身份由 `exec.agent.id` 反查绑定席位，只读写该席位自己的运行，不接受模型传入 projectId/seatId；新增按绑定席位安装/释放工具的 `SeatToolManager`，监听 Agent 创建/销毁与席位绑定/角色变更。报告 schema 要求 `done` 带非空摘要、至少 1 条 `artifacts`（相对项目路径，拒绝绝对路径与 `..`）与至少 1 条 `checks`（pass/fail/skipped），`blocked` 必填 `blockedReason`；同一 Run 的重复报告返回原回执，并发提交串行化。`matrix_work report` 先做领域预校验，再把 delivered 运行通过 Agent 身份提交 `run.activated`，随后提交 `run.reported` 并保存报告。M1-4 当时工作台显示运行“已汇报”、工作项“评审中”；M1-5 起报告提交后运行会自动结算，并创建独立评审 Run。`pnpm test` 共 81 项通过；真实 DSH 隔离 profile 验证了工具在绑定会话作用域注册、未绑定会话不可见、非法报告被拒绝、合法报告落盘与重复报告返回原回执；记录见 `docs/VERIFICATION-M1-4.md`。独立评审已由 M1-5 完成；模型自主调用工具的端到端已由 M1-8 完成。
- [x] **M1-5 独立评审 Run 与评审结论** — 领域新增 `planAutoReviews()`，按 `review` 能力、执行席位独立性、容量、活跃负载与历史评审数确定性选择评审席位；Actor 自动结算所有 `reported` 运行，执行自动分派后为等待评审项自动创建 `review.requested` 与投递效果，回执返回 `autoSettled`/`autoReviews`。新增 `matrix_review` Agent 工具与 `CoreService.agentReview()`，身份来自绑定席位、仅接受自己的评审 Run；verdict schema 校验 `pass|fail`、`findings[]` 与 `severity`，重复评审返回原回执并串行化并发。评审工作单与 `matrix_work read` 带 `reportHistory`/`reviewHistory` 与 `latestReport`；返工执行工作单包含上次报告与失败发现。`pass` 完成工作项，`fail` 在 `policy.review.maxCycles` 内自动返工、耗尽后进入 `waiting_human`（`review_cycles_exhausted`）；返工执行 Run 的自动分派仍遵循 `assignment.mode`。工作台显示执行席位、评审席位、评审轮次与最近结论。`pnpm test` 共 90 项通过；真实 DSH 隔离 profile 在绑定评审席位时自动结算原 `reported` 运行并创建评审 Run，Worker 投递评审工作单，评审 Agent `matrix_work read` 读取 M1-4 报告与成果，`matrix_review` 提交 `pass` 后工作项完成、评审轮次 1，重复提交 `fail` 返回原回执；工作台显示 `M1-5 评审席`、“评审轮次 1”、“结论 通过”，无 console/page 错误；记录见 `docs/VERIFICATION-M1-5.md`。评审必审约束与逐项发现覆盖属于 M2-3；可配置评审策略 UI 已由 M2-1 完成；模型自主端到端已由 M1-8 完成。
- [x] **M1-6 任务依赖与自动解锁** — 领域新增 `planDependencyUnlocks()`，按创建顺序返回依赖全部完成且仍为 `open`/等待依赖的工作项；`workItem.ready` 继续校验依赖满足性与执行审批（需审批项进入 `waiting_human` 门禁）。Actor 在每个命令的自动步骤中先自动结算 `reported` 运行，再解锁满足依赖的后继项，随后按 `assignment.mode` 自动分派并创建后继执行 Run 与 `run.deliver` 效果，回执返回 `autoUnlocked`；review pass、完成门禁批准等使前置项变为 `done` 的命令会在同一原子批次内解锁并立即分派（自动模式）。已取消/取代的前置项不视为完成，后继保持等待。WorkOrder 增加 `dependencies[]`（前置标题、状态、最新报告摘要与成果引用），后继 Agent 可通过 `matrix_work read` 获得；工作台显示依赖项标题。`pnpm test` 共 94 项通过；真实 DSH 隔离 profile 创建依赖 `Builder item 1` 的 `M1-6 后继项`，前置项报告并由评审通过后，同一 `matrix_review` 命令返回 `autoUnlocked` 与后继 `autoAssignments`，Worker 投递后继 Run，后继 `matrix_work read` 返回前置完成状态、报告摘要与成果引用，工作台显示依赖与分派状态且无错误；记录见 `docs/VERIFICATION-M1-6.md`。工作台依赖编辑表单尚未实现；模型自主端到端已由 M1-8 完成；已取消前置项的异常升级已由 M1-7 的异常收件箱承接。
- [x] **M1-7 持久定时器、重启对账与异常收件箱** — CommitStore 支持 Timer 的 `firedAt` 与触发事件同批原子更新；TimerManager 启动时从聚合恢复未触发 Timer（内存最小堆）、对账并补齐遗留工作项/运行缺少的 Timer 与收件箱记录、按 dueAt 触发。领域新增持久退避重试：`run.failed` 未耗尽时进入 `ready/waitingOn.retry`，记录 30s 起指数退避（上限 5m）的 `dueAt`，到期由 `run.retry` Timer 恢复为 `waitingOn.assignment` 并在自动模式下分派；耗尽后进入异常收件箱。执行 Run 投递后安排 10m `run.sla`，评审 Run 安排 20m `review.sla`：会话 idle 且无报告/结论时按 `no_report`/`no_verdict` 失败并进入重试或异常；会话 running、排队或等待审批时只发送一次稳定 requestId 的催办，不打断、不判失败、不重投。新增 `exception` 状态与 `exception.opened`/`exception.resolved` 事件、`exception.resolve` owner 命令，覆盖人工门禁、阻塞报告、重试耗尽、不可重试、评审轮次耗尽/评审运行失败、运行取消、门禁拒绝与已取消前置依赖；同一批自动打开/关闭，解决后自动分派/重新评审；既有 `workItem.gateResolve`/`unblock`/`cancel`/`supersede` 同步关闭对应异常。工作台新增异常收件箱（数量、类型、原因、运行引用、批准/拒绝/重试/重新评审/解除阻塞/强制继续/取消）与重试等待状态，移除退避期间的误分派入口，沿用 `ui-motion`（列表项进入）与 `unslop`（语义警告色、4px 网格、空态）。`pnpm test` 共 105 项通过；真实 DSH 隔离 profile 重启对账后，遗留 delivered 运行的过期 SLA Timer 立即触发并进入重试退避，30 秒后重试 Timer 自动分派并投递；取消依赖的 `Plan result view` 进入收件箱，工作台“强制继续”后自动分派并投递；第二次重启保留全部 Timer（7 个）且无重复，只新增一条 `timer.reconciled`；390px 无横向溢出。记录见 `docs/VERIFICATION-M1-7.md`。活动/等待审批会话仅催办一次后的再次升级仍未实现；可配置重试/SLA/门禁策略与暂停已由 M2-1 完成；M1-7 的真实 DSH 验证未跑完整模型闭环或 SIGKILL，完整脚本化模型闭环与 SIGKILL 崩溃恢复已由 M1-8 完成。
- [x] **M1-8 脚本化模型端到端与崩溃恢复** — 新增可复现的 `tests-e2e/m1-8/`：临时 `DSH_HOME`/profile、本地 OpenAI Chat Completions 兼容脚本化模型、临时 probe（创建/选择会话、注入 prompt 崩溃、审计会话历史）与 orchestrator。Owner API 建立目标、计划与席位后，真实 DSH 的 Agent loop 自主调用 `matrix_work`/`matrix_review` 完成执行→评审→完成；无崩溃基线中两个有依赖工作项均完成，模型各调用一次 read 与 report/review，4 条投递各只记录一次。四个崩溃场景用真实 `SIGKILL` 杀掉 DSH，重启后各 Run 仍只在目标会话记录 1 条 `user/message` 与 1 条 `agent/inbox/spliced`，`run.delivered`/`run.reported`/`review.completed` 事件各 1 条，报告 1 份、评审 `pass` 1 个、open 异常 0：投递后/汇报前/接受后场景由 DSH 实验性 `@deepseek-ai/dsh-session-auto-resume` 续跑被中断的 Turn；投递前/中场景由 Worker 重试 `inflight`（attempts 2）并投递 `pending`（attempts 1）；DSH 已接受消息但回执未写回的场景由 Worker 查历史补回执，效果 attempts 保持 1，不重复 prompt。`pnpm test` 保持 105 项通过，`pnpm run check` 通过（含 e2e 语法检查），5 个 e2e 场景共 145 项断言全部通过；记录见 `docs/VERIFICATION-M1-8.md`。立即续跑依赖 profile 显式启用该实验性 bundle；未启用时回落到 M1-7 的 SLA/重试/异常路径。

## M2 策略与体验

目标：少打扰、可控。周期为假设值，约 3 周。

- [x] **M2-1 门禁、重试、重派与升级策略** — `policy` 扩展为可配置的 `review.maxCycles`（1–20）、`retry`（`maxAttempts` 0–20、退避基数/上限 1s–1h、`quarantineAfterFailures` 1–20、`quarantineMs` 1s–1h）、`sla`（执行/评审 1s–24h）与 `gates`（执行前/完成后风险级别，默认 `high`）；旧聚合与旧 `policy.updated` 重放补齐默认值，`policy.update` 支持部分嵌套更新与范围校验。显式 `requiresApproval` 始终生效；风险门禁按工作项或目标风险触发执行前/完成后 owner 批准，Actor 自动为 ready 项生成 `workItem.gateRequired`（回执 `autoGated`），批准后由 `executionGateResolved` 防止重复拦截。席位新增 `failureStreak`/`quarantined`/`quarantineUntil`，连续失败达到阈值后隔离并跳过自动分派/自动评审，`seat.recover` Timer 到期自动恢复；owner `retry`/`retry_review` 清除对应席位隔离。允许同一席位保留多条 `seat.recover` Timer（旧 Timer 留作审计，`timer.fire` 携带 `untilAt` 且仅匹配当前 `quarantineUntil` 时恢复），其它 Timer 仍保持 kind/refId 唯一。新增 owner 命令 `project.pause`/`project.resume`，暂停自动分派与自动评审但保留已创建 Run、Timer、重试、超时与异常处理，手动分派仍可用；暂停状态与策略跨 DSH 重启/升级保留，恢复命令在同一批次内继续自动推进。工作台新增“调度策略”面板（暂停/恢复、门禁风险、重试/隔离、评审轮次、SLA 表单与校验），保存按钮使用普通按钮，主操作仍是“创建目标”；席位行显示隔离/连续失败信息，手动分派排除隔离席位，项目 meta 显示暂停状态，并新增 200ms 状态反馈进入动效。`pnpm test` 共 118 项通过；真实 DSH 隔离 profile 验证了 UI 保存策略、暂停时自动模式不分派、高风险门禁进入收件箱、`SIGKILL` 重启后策略/暂停/门禁保持、未认证 401、恢复后自动分派、连续隔离时旧 Timer 不清除新隔离而新 Timer 最终恢复席位，以及 375/390/768/1280/1440 宽度无横向溢出。记录见 `docs/VERIFICATION-M2-1.md`；完整策略 UI 与真实 DSH 证据之外的重试/退避/SLA 精确时序由 `tests/policy-flow.test.mjs` 覆盖。
- [x] **M2-2 预算、并发、Token 上限与暂停** — `policy.budgets` 新增项目每日 Token（默认 2,000,000，0 不限制）、每日唤醒（120，0 不限制）、项目并发（4，1–100）、每席位每日 Token（500,000）、每席位每日唤醒（60）与上下文高水位（80%，0 关闭）；旧策略重放补齐默认值，`policy.update` 支持部分嵌套更新。`snapshot.budgetUsage` 按 UTC 日记录项目/席位 Token 与唤醒；`run.delivered` 计入唤醒；新增 `BudgetManager` 每 3 秒通过 `sessionController.projections` 被动读取真实 `tokenUsage`/`contextPressure`，以内部 `budget.sample` → `budget.sampled` 记录 Token 差分（首次采样只建立基线），投影缺失不估算；UTC 日切换重置日计数并重建基线。`budgetStatus` 派生 80% 警告与 100%/上下文高水位违规；项目运行时超限自动 `project.paused` 并打开项目级 `budget` 异常（`workItemId = null`、选项 `acknowledge`），提高预算或上下文回落后自动关闭；“知道了”只关闭提示，恢复仍需 owner 显式操作。`planAutoAssignments`/`planAutoReviews` 计入全部活跃执行与评审 Run 并受项目并发上限约束，超出时排队不丢任务；席位容量继续使用 `seat.capacity.maxRuns`，工作台新增席位并发编辑。工作台新增“预算与并发”面板（项目/席位预算、项目并发、上下文高水位、当前用量、告警块与保存），项目 meta 显示预算超限/接近上限，收件箱显示“预算告警 · 项目预算”。本轮不新增动效，沿用既有收件箱与状态反馈动效。`pnpm test` 共 126 项通过；真实 DSH 隔离 profile 用本地脚本化模型产生真实 Token 用量，验证项目用量 432 / 100 超限后自动暂停、预算异常进入收件箱、面板保存预算后异常自动关闭、恢复自动推进、席位容量从 1 调到 2、`SIGKILL` 重启后预算用量/暂停/预算异常保持，375/390/768/1280/1440 宽度无横向溢出；记录见 `docs/VERIFICATION-M2-2.md`。真实 DSH 未触发唤醒与上下文高水位超限，二者由 `tests/budget-flow.test.mjs` 覆盖；席位预算为策略中的每席位默认上限，尚未支持单个席位独立覆盖。
- [x] **M2-3 项目约束分级：守卫/报告/评审/门禁** — `project` 新增 `constraints[]`/`constraintsVersion`；owner 命令 `constraint.create`/`constraint.update`/`constraint.delete` 与对应事件，支持 `deny`（`tool`/`argument`/`pattern`）、`require`（`requiredChecks`/`requiredArtifacts`）、`gate`（`gateStage`）与 `guideline`（`docRef`），公共字段含 `enabled`、`reviewRequired` 与 `scope.roles`（本轮作用域只实现角色）；每次变更递增版本，旧聚合重放补齐空列表与版本 0，被约束引用的角色不能移除。execute 与 review Run 在创建时记录 `constraintsVersion` 与 `constraintSnapshot`，旧 Run 快照不随后续更新变化；工作单与 `matrix_work read` 使用 Run 快照，文本包含约束 ID、类型专属摘要与 `(评审必审)` 标记。`SeatToolManager` 在绑定 Agent 作用域安装/移除 DSH `tools.guard`，匹配 deny 时拒绝调用并给出约束原因，放行非匹配调用；`require` 在 done 报告时要求必填检查项为 `pass`、必填成果匹配成果路径，Host 对项目根下真实文件计算 `sha256`/`size` 并随报告持久化，缺失文件或无法解析必填成果的项目根分别以 `constraint_artifact_missing`/`constraint_artifact_unverified` 拒绝，`blocked` 不强制；gate 约束接入执行前/完成后门禁与 owner gate 异常；评审结论支持 `constraintFindings[]`，`reviewRequired` 必须逐项覆盖，`pass` 结论不得含失败约束发现。工作台新增“项目规约”面板（列表、类型语义点、`评审必审`/`已停用` 徽标、角色作用域与摘要、四类约束表单、编辑/删除、`规约 vN · N 条`），保存/删除使用普通按钮，不新增动效。`pnpm test` 共 134 项通过；真实 DSH 隔离 profile 用本地脚本化模型副本与临时 probe 验证 69 项检查：真实 `tools.guard` 拒绝匹配 bash、放行非匹配 bash；done 报告成果带正确 `sha256`/`size`；评审必审首次缺失被真实 `matrix_review` 拒绝、补交发现后恢复并完成；gate 约束创建异常、批准后由角色变更自动分派并完成；工作台添加/编辑/删除约束（版本 4→7），375/390/768/1280/1440 无横向溢出、无 console/page 错误。真实 DSH 未跑 require 约束负向报告，由 `tests/constraint-flow.test.mjs` 覆盖；scope 仅角色、deny 守卫不替代 DSH 沙箱与审批、guideline 文档哈希仅作提示；记录见 `docs/VERIFICATION-M2-3.md`。
- [ ] **M2-4 移动端 390px 工作台** — 移动端可查看工作台、处理门禁/异常、查看目标与团队、调整策略，检查空/失败态。
- [ ] **M2-5 会话内工作视图与诊断时间线** — 提供会话内工作项入口、只读视图与诊断时间线。
- [ ] **M2-6 UI 空/加载/失败态与卸载清理** — 覆盖页面空态、加载态、失败态、重试与卸载后的监听/定时器清理。
- [ ] **M2-7 用 ui-motion 与 unslop 实现前端动效与界面打磨** — 进入 M2 前端阶段时加载 `ui-motion` 与 `unslop` 两个技能，把动效决策和界面去 AI 味落到工作台与现有面板。

## M3 规模与生产化

目标：长期运行。周期为假设值，约 3 周。

- [ ] **M3-1 事件压缩、保留与读模型重建** — 实现事件保留/压缩策略，并从事件重建派生读模型。
- [ ] **M3-2 2000 工作项/1e5 事件压测与崩溃演练** — 执行容量压测和崩溃/并发演练，验证首屏与查询指标。
- [ ] **M3-3 指标、日志、限流降级与可选通知** — 实现诊断指标与结构化日志、限流降级和可选通知渠道。
- [ ] **M3-4 跨版本升级与数据迁移规范** — 建立插件数据版本、迁移和回滚规范，并验证跨版本升级。
- [ ] **M3-5 多项目并发隔离与长期运行文档** — 验证多项目并发隔离、长跑运维与运行手册。
- [ ] **M3-6 发布/回滚演练与 GitHub 更新链路回归** — 演练发布、升级、回滚，并回归固定 commit 安装和 GitHub 一键更新链路。

## 对应关系

- 插件面板里的开发目标与任务使用同一份清单；首版已发布为 v0.1.0/v0.1.1，M0 基座（M0-1 至 M0-7）、M1 自动闭环（M1-1 至 M1-8）、M2-1、M2-2 与 M2-3 已在仓库 `main` 完成但尚未发布为新的 Release；下一步进入 M2-4。
- DSH 的长期目标与 Timeline 按里程碑跟踪同一批工作；任何任务完成时，需要同步更新插件数据、Timeline 和本文档。
- 设计依据：`架构设计文档-会话矩阵插件.md` 与 `会话矩阵插件-完整方案.md`（本地设计文档，不包含在本代码仓库中）。
