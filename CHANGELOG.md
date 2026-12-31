# Changelog

## Unreleased (main)

- 完成 M0-1 至 M0-5 基座：纯领域 reducer、项目级单键提交批次、单写者 Actor 与命令幂等、DSH 存储/会话/工具/上下文用量适配层，以及真实 DSH 存储域上的 owner-only Owner API。
- 完成 M0-6 崩溃注入与恢复验证：真实子进程 `SIGKILL` 在提交前、临时文件写后、rename 后三个边界注入，验证 Actor 命令回执、outbox 与定时器批次全有或全无，重试幂等；共 43 项测试通过。记录见 `docs/VERIFICATION-M0-6.md`。
- 完成 M0-7 插件生命周期验证：GitHub 固定 commit 安装、真实 DSH 加载与最小集成、进程重启、插件管理器禁用/启用、经 `pluginManager.updateBundle` 与 HMR 的测试版本热更新、卸载清理；工作台数据按设计保留。同时更新插件管理器展示描述，使其覆盖当前工作台。记录见 `docs/VERIFICATION-M0-7.md`。
- 完成 M1-1 计划提交与 schema 校验：新增 owner 命令 `plan.submit` 和 `plan.accepted` 事件，Host 生成计划/工作项 ID，按 key 解析计划内依赖；校验目标、角色、数量、验收标准、风险、未知字段、保留键与 DAG，坏计划返回 `invalid_plan` 和逐项 `details.issues`，不写事件、不消耗 `operationId`，HTTP 返回 400。真实 DSH 隔离 profile 的 Owner API 冒烟验证了坏计划、修正计划、幂等重放与落盘；`pnpm test` 共 49 项通过。记录见 `docs/VERIFICATION-M1-1.md`。
- 完成 M1-2 角色能力与确定性自动分派：项目角色-能力目录与分派模式（`auto` 默认 / `manual`），owner 命令 `project.update`、`policy.update`、`seat.roles`；工作项 `requiredCapabilities`；席位/工作项/评审的角色、能力与容量校验。就绪工作项在同一命令批次内自动分派，回执返回 `autoAssignments`，按活跃负载、历史执行次数与席位 ID 确定性选席；角色/席位更新保护在用席位、未完成工作项和容量。工作台角色选项来自角色目录，支持模式切换、能力展示与可分派席位计算。`pnpm test` 共 61 项通过；真实 DSH 隔离 profile 验证了旧数据重放、自动分派、手动模式与 UI 切换；记录见 `docs/VERIFICATION-M1-2.md`。
- 完成 M1-3 持久 Outbox 投递、回执与对账：CommitStore 原子更新效果状态，Actor 从运行事件派生 inflight/done/failed 与租约，运行记录 `deliveryId`/`messageId`/`receiptSeq`；新增 DSH 历史回执查找与 `OutboxWorker`（插件启动/卸载生命周期、稳定 requestId 的 prompt 投递、历史对账避免重复、失败回落 `run.fail`、失效效果清理）。工作单文本包含工作项标识、摘要、验收标准与角色/能力要求。`pnpm test` 共 72 项通过；真实 DSH 隔离 profile 启动后自动清理 2 条取消运行旧效果，投递 3 条排队运行并写入真实 `messageId`/`receiptSeq`，工作台显示已投递；记录见 `docs/VERIFICATION-M1-3.md`。
- 完成 M1-4 结构化工作单/汇报与报告必填：新增结构化 `buildWorkOrder` 与文本投影、`matrix_work` Agent 工具（list/read/report，身份从绑定席位推导，只能访问自己的运行）、按绑定席位安装/释放的 `SeatToolManager`（监听 Agent 与席位生命周期）。报告要求 `done` 带至少 1 条成果引用与至少 1 条检查项（含路径与结构校验），`blocked` 必填阻塞原因；同一 Run 重复报告返回原回执，并发提交串行化；报告前先激活 delivered 运行。`pnpm test` 共 81 项通过；真实 DSH 隔离 profile 验证了矩阵工具在绑定会话作用域注册、未绑定会话不可见、非法报告被拒绝、合法报告落盘与幂等回执；记录见 `docs/VERIFICATION-M1-4.md`。
- 完成 M1-5 独立评审 Run 与评审结论：新增 `planAutoReviews()` 独立评审席位选择、Actor 自动结算 `reported` 运行并自动创建评审 Run、`matrix_review` Agent 工具（verdict/findings/severity，身份从绑定席位推导，仅接受自己的评审 Run）、评审工作单与返工工作单的 `reportHistory`/`reviewHistory` 上下文。评审 `pass` 完成工作项，`fail` 按 `maxCycles` 自动返工或进入 `waiting_human`；重复/并发结论返回原回执。工作台显示执行席位、评审席位、评审轮次与最近结论。`pnpm test` 共 90 项通过；真实 DSH 隔离 profile 绑定评审席位后自动结算 M1-4 的 `reported` 运行并创建评审 Run，Worker 投递评审工作单，评审 Agent 读取报告并通过 `matrix_review` 提交 `pass`，重复提交 `fail` 返回原回执，工作项完成且评审轮次为 1；记录见 `docs/VERIFICATION-M1-5.md`。
- 完成 M1-6 任务依赖与自动解锁：新增 `planDependencyUnlocks()`；Actor 在每个命令内先自动结算 `reported` 运行，再解锁依赖已全部完成的 `open` 后继项，随后按 `assignment.mode` 自动分派并创建后继执行 Run/Outbox 效果，回执返回 `autoUnlocked`；review pass、完成门禁批准等命令在同一原子批次内解锁并立即分派（自动模式）。需要执行审批的后继项进入 `waiting_human`；已取消/取代的前置项不会误解锁。WorkOrder 增加 `dependencies[]`（前置标题、状态、最新报告摘要/成果引用），后继 Agent 通过 `matrix_work read` 获得；工作台显示依赖项标题。`pnpm test` 共 94 项通过；真实 DSH 隔离 profile 创建依赖 `Builder item 1` 的 `M1-6 后继项`，前置项报告并评审通过后，`matrix_review` 返回 `autoUnlocked` 与后继 `autoAssignments`，Worker 投递后继 Run，后继 `matrix_work read` 返回前置成果，工作台显示依赖与分派状态且无错误；记录见 `docs/VERIFICATION-M1-6.md`。
- 完成 M1-7 持久定时器、重启对账与异常收件箱：CommitStore 支持 Timer 触发状态与事件同批原子提交；TimerManager 启动时从聚合恢复未触发 Timer、对账补齐遗留工作项的 Timer 与异常记录、按 dueAt 触发。`run.failed` 的可重试失败改为持久退避（30s 起指数增长、上限 5m），由 `run.retry` Timer 到期后恢复分派；执行 Run 10m `run.sla` / 评审 Run 20m `review.sla` 在会话 idle 且无报告/结论时判失败，running、排队或等待审批时只催办一次且不打断/不判失败/不重投。新增 `exception` 状态与 `exception.opened`/`exception.resolved`、`exception.resolve` owner 命令，覆盖门禁、阻塞、重试耗尽、不可重试、评审耗尽/失败、运行取消、门禁拒绝与取消依赖；解决后自动分派或重新评审。工作台新增异常收件箱与重试等待状态，沿用 `ui-motion`/`unslop`。`pnpm test` 共 105 项通过；真实 DSH 重启对账触发旧运行过期 SLA、30 秒后重试 Timer 自动分派；取消依赖遗留项进入收件箱，“强制继续”后自动分派；第二次重启保留全部 7 个 Timer 且无重复，390px 无横向溢出；记录见 `docs/VERIFICATION-M1-7.md`。
- 完成 M1-8 真实 DSH + 脚本化模型端到端与崩溃恢复：新增可复现的 `tests-e2e/m1-8/` 验证环境（本地 OpenAI Chat Completions 兼容脚本化模型、临时 probe、临时 `DSH_HOME` 与 profile）。Owner API 建立目标、计划与席位后，真实 DSH 的 Agent loop 中由模型调用 `matrix_work`/`matrix_review` 完成执行→评审→完成，并在投递前/中（DSH 接受 prompt 前与接受后、回执写回前）、投递后与汇报前用真实 `SIGKILL` 杀掉 DSH。重启后各场景均完成且无重复、无丢失：每 Run 恰 1 条投递、1 份报告、1 个评审通过，每个投递在 DSH 历史中恰 1 条消息，项目事件日志中 `run.delivered`/`run.reported`/`review.completed` 各 1 条；投递前/中场景的重试效果 attempts 为 2/1，DSH 已接受消息后的重试效果保持 attempts 1（不重投）。立即续跑被中断的 Turn 使用 DSH 实验性 bundle `@deepseek-ai/dsh-session-auto-resume`；本插件负责 Outbox、回执、Timer、异常与工具重装。`pnpm test` 保持 105 项通过，`pnpm run check` 通过（含 e2e 语法检查），5 个 e2e 场景共 145 项断言通过；记录见 `docs/VERIFICATION-M1-8.md`。
- 完成 M2-1 门禁、重试、重派与升级策略：`policy` 扩展为可配置的 `gates`（执行前/完成后风险级别，默认 `high`）、`review.maxCycles`（1–20）、`retry`（0–20 次重试、1s–1h 退避基数/上限、1–20 次连续失败隔离阈值、1s–1h 隔离时长）、`sla`（执行/评审 1s–24h）；旧聚合重放时补齐默认值，owner `policy.update` 支持部分字段与范围校验。风险门禁对显式 `requiresApproval` 始终生效，并按工作项/目标风险触发执行前与完成后 owner 批准；Actor 自动为 ready 项生成 `workItem.gateRequired`（回执 `autoGated`），门禁决定后由 `executionGateResolved` 防止重复拦截。席位新增 `failureStreak`/`quarantined`/`quarantineUntil`，连续失败达到阈值后隔离并跳过自动分派/自动评审；`seat.recover` Timer 到期自动恢复，owner `retry`/`retry_review` 可清除对应席位隔离。允许同一席位存在多条 `seat.recover` Timer（保留旧 Timer 审计，`timer.fire` 携带 `untilAt` 且仅在匹配当前 `quarantineUntil` 时恢复），其它 Timer 仍保持 kind/refId 唯一。新增 owner 命令 `project.pause`/`project.resume`，暂停自动分派与自动评审但保留已运行 Run、Timer、重试、超时与异常处理，手动分派仍可用，重启后保持暂停并在恢复命令内继续推进。工作台新增“调度策略”面板（暂停/恢复、风险门禁、重试/隔离、评审轮次、SLA 表单与校验），保存按钮使用普通按钮以保持“创建目标”为主操作；席位行显示隔离状态，手动分派排除隔离席位，暂停状态显示在项目 meta。沿用 `ui-motion`/`unslop`，新增暂停/恢复状态反馈进入动效。`pnpm test` 共 118 项通过；隔离 profile 的真实 DSH 验证了 UI 保存策略、暂停时自动模式不分派、高风险门禁进入收件箱、`SIGKILL` 重启后策略与暂停保持、未认证 401、恢复后自动分派、连续隔离时旧 Timer 不清除新隔离以及最终自动恢复，375/390/768/1280/1440 宽度均无横向溢出；记录见 `docs/VERIFICATION-M2-1.md`。
- 新增“工作台”标签页：默认项目、目标、工作项状态轨、会话席位、运行与待投递、手动分派；原有“目标与任务”标签页与数据保留。
- 工作台支持自动/手动分派；M1-3 起 Outbox Worker 会把 `run.deliver` 工作单投递到绑定的 DSH 会话并记录回执；M1-4 起绑定席位的 Agent 可通过 `matrix_work` 提交带成果引用与检查项的结构化汇报；M1-5 起报告提交后自动结算运行并创建独立评审 Run，评审通过后完成，驳回按 `maxCycles` 自动返工或进入待人工；M1-6 起完成后自动解锁依赖后继项、按模式立即分派，工作台显示依赖；M1-7 起重试退避、超时、门禁、阻塞和取消依赖进入异常收件箱，owner 决定后可以继续推进或取消；M1-8 起通过真实 DSH + 脚本化模型验证模型自主调用工具完成闭环及 SIGKILL 后的自动恢复；M2-1 起工作台可配置调度策略、查看和恢复暂停、查看席位隔离并在异常收件箱处理门禁。预算/并发与 Token 上限、约束分级和其余 M2 策略与体验仍在后续任务。
- 页面采用 `ui-motion` 的分段标签滑动动效、收件箱列表项进入动效与 `unslop` 的 4px 网格、语义状态点、空/加载/错误态。详情见 `docs/UI-MOTION.md` 与 `docs/VERIFICATION-M0-5.md`。
- `package.json` 版本仍为 0.1.1，本段尚未创建新的 GitHub Release。

## v0.1.1

- 发布更新链路验证版本：从 GitHub 安装 v0.1.0 后，DSH 面板可发现 v0.1.1 Release 并一键升级到清单指定的 commit。
- 版本号由 Host 的包清单读取，升级后刷新页面即可看到新的版本标识。
- 安装文档明确要求固定完整 commit；未固定 commit 的安装不会被 DSH 识别为可一键升级。

## v0.1.0

- 初始版本：目标/任务创建、任务状态切换与目标进度。
- 通过 GitHub Releases `latest.json` 检查新版本。
- DSH 内一键升级：调用 `pluginManager.updateBundle` 更新到发布清单中的固定 commit。
- 独立存储域 `dsh_session_matrix_next`，不复用旧会话矩阵的数据。
