# 真实 DSH 验证补齐记录（任务 15）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；新脚本证据生成于 `2027-01-02T04:50:24Z`–`2027-01-02T04:50:40Z`，M3-6 复跑证据生成于 `2027-01-02T04:51:13Z`–`2027-01-02T04:53:11Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 目标与范围

任务 15 补齐此前真实 DSH 验证未覆盖的五类行为，不新增产品页面或业务功能：

1. 自动席位（`autoCreateSeats`）在真实 DSH 中创建并绑定真实会话；
2. `require` 约束的负向报告（缺少必填检查项）与缺失成果文件拒绝经真实 `matrix_work` 工具管线触发并恢复；
3. 项目唤醒预算耗尽与上下文高水位在真实 DSH 预算采样下自动暂停并打开预算异常；
4. 两个独立项目中的真实 DSH 会话按会话绑定路由 `matrix_work`/`matrix_review` 并完成任务；
5. 真实插件升级在关闭 HMR 的 profile 中返回 `restart-required`，重启 DSH 后新版本生效。

## 实现与验证资产

- **新脚本** `tests-e2e/real-dsh-gaps/run.mjs`：在隔离 `DSH_HOME` 与 profile `next-gaps` 中用当前工作树的 `link:` 安装启动真实 DSH，配置本地回环 OpenAI Chat Completions 兼容脚本化模型（复用 `tests-e2e/m1-8/model-server.mjs`），通过 Owner API 创建项目；席位通过 `seat.create` 创建真实 DSH 会话，不使用假 `sessionId`。脚本不启动探针插件，也不访问外部模型 provider。
- **脚本化模型控制**（`tests-e2e/m1-8/model-server.mjs` 向后兼容扩展，默认保持 M1-8 行为）：`promptTokens` 可设置 usage 的 `prompt_tokens`（默认 120）；`negativeReportRemaining` 让下一次报告携带不符合必填检查项名称的 `checks`（保留合法 `artifacts` 以通过 schema 校验），用于真实 `constraint_report_incomplete` 拒绝与重试；`rejectedReports` 记录模型侧观察到的失败报告工具结果（含错误文本）。
- **M3-6 扩展**（`tests-e2e/m3-6/run.mjs`）：新增 `disableHmr()`，在候选版本升级阶段（Stage 3）向隔离 profile 的 `cordis.patch.yml` 追加 `hmr disabled: true`；真实 DSH 插件管理器因此走无 HMR 更新路径并返回 `restart-required`，脚本按既有分支停止并重启 DSH、重新连接 Owner API，再校验候选版本、项目/目标/旧数据、数据版本与回滚链路。公开 Release 的 v0.1.0→v0.1.1 升级仍走 HMR `applied` 路径，因此两条更新分支均有真实证据。
- **脚本入口**：`package.json` 新增 `test:e2e:real-dsh-gaps`，并把 `tests-e2e/real-dsh-gaps/*.mjs` 纳入 `pnpm run check` 的语法检查。
- **产品代码**：任务 15 只新增/扩展验证脚本、测试资产与文档；未修改 `host/`、`client.js` 或数据格式，未创建新 Release，未改动生产 profile。

## 验证结果

### 1. 真实 DSH 缺口脚本：10/10

`node tests-e2e/real-dsh-gaps/run.mjs --out ...` 打开真实 DSH 并执行 5 个场景（每个场景 2 项检查）：

| 场景 | 结果 | 关键证据 |
|---|---|---|
| `auto-seat` | 2/2 | `autoCreateSeats` 在 auto 策略下为缺失的 `backend` 角色创建并绑定真实会话；该会话标题为 `自动 · backend`，与会话目录绑定一致；执行与评审闭环完成（工作项 `done`、评审轮次 1、不存在重复自动席位） |
| `constraint-negative` | 2/2 | 项目 A：脚本化模型提交缺少必填检查项 `scripted-e2e` 的报告，真实 `matrix_work` 返回 `完成汇报缺少约束...要求的检查项：scripted-e2e`，模型重试后成功（报告 checks/artifacts 正确、execute 运行快照包含该约束）；项目 B：必填成果文件尚不存在时提交含 `e2e/scripted-evidence.md` 的报告，Host 返回 `约束要求的成果文件不存在：e2e/*.md`，脚本创建文件后模型重试成功并持久化 `sha256`（64 位 hex）与 `size` |
| `budget-wakeup` | 2/2 | 项目每日唤醒上限为 1；真实 `run.delivered` 后 `budgetUsage.project.wakeups=1`，项目自动 `paused` 并打开 `budget` 异常（`options=['acknowledge']`、`workItemId=null`、`runId=null`），异常原因含“唤醒已达上限”，在途工作项未被丢弃 |
| `budget-high-water` | 2/2 | 脚本化模型 usage 的 `prompt_tokens=2000`、`contextWindow=128000`；真实预算采样记录 `pressureTokens=2000`，达到 1% 上下文高水位后项目自动暂停并打开预算异常（原因含“上下文达到高水位”“1.5% / 阈值 1%”），席位用量与项目用量持久化 |
| `tool-routing` | 2/2 | 两个独立项目各有执行/评审真实会话；两条工作项均 `done`（评审轮次 1、报告状态 `done`、评审结论 `pass`），每个项目只包含自己的工作项；`/core/sessions` 中四个真实会话的 `matrixBinding` 都精确映射到所属项目和席位；`matrix_work`/`matrix_review` 若路由到其它项目会因 runId 不存在而失败，因此完成结果同时证明会话级工具路由正确 |

证据：[tests-e2e/real-dsh-gaps/evidence/real-dsh-gaps-evidence.json](../tests-e2e/real-dsh-gaps/evidence/real-dsh-gaps-evidence.json)；脚本说明：[tests-e2e/real-dsh-gaps/README.md](../tests-e2e/real-dsh-gaps/README.md)。

### 2. M3-6 升级/回滚演练：23/23

`node tests-e2e/m3-6/run.mjs --out ...` 在隔离 profile `next-m36` + Chromium 下复跑：**23/23 检查通过**，0 pageerror、0 console error。

- Stage 1：公开 v0.1.0 → 真实 GitHub latest.json → v0.1.1 仍返回 `applied`（HMR 路径），旧目标/任务保留；
- Stage 3：关闭 `hmr` 插件后，当前 main → 本地演练清单声明的候选版本 `0.1.2-m36.1`（临时 commit `ec899c7b…`）由真实面板“一键升级”触发，`lastUpdate.status = restart-required`、`error = null`；脚本停止并重启 DSH 后版本变为候选版本，profile 依赖固定到候选 commit，项目/目标/旧数据与聚合 v3 保持；
- Stage 4/5：回滚到公开 v0.1.1、重装当前 main、数据与旧目标/任务恢复均保持通过；
- Stage 6：发布 dry-run、Release/tag 仍只有 v0.1.0/v0.1.1、生产 profile 哈希不变、候选分支与 worktree 已清理均保持通过。

证据：[tests-e2e/m3-6/evidence/m3-6-release-rollback-evidence.json](../tests-e2e/m3-6/evidence/m3-6-release-rollback-evidence.json)；详情见 [VERIFICATION-M3-6.md](VERIFICATION-M3-6.md)。

### 3. 回归与静态检查

- `pnpm test`：**254 项通过**（任务 15 未新增单测；既有单测保持通过）。
- M1-8 回归：`node tests-e2e/m1-8/run.mjs` **10 个场景 180 项通过**、0 失败（证据生成于 `2027-01-02T04:55:52Z`）；共享模型控制默认保持 M1-8 行为。
- `pnpm run check`：通过（含新增 `tests-e2e/real-dsh-gaps/*.mjs` 语法检查）；`git diff --check` 通过。

## 限制

- 真实 DSH 缺口脚本使用本地脚本化模型，验证协议/工具管线/预算采样/路由，不是模型推理质量或成本评估；`promptTokens=2000` 是 usage 上报值，不是真实 prompt 长度，但经过真实 DSH `tokenUsage`/`contextPressure` 投影与预算采样路径。
- 约束负向的“必填检查项缺失”通过脚本化模型提交错误检查项名称触发；schema 仍要求至少一条 artifact/check，因此不是空报告。缺失成果场景由脚本在观察到 Host 拒绝后创建真实文件，再等待模型重试成功。
- 工具路由验证两个项目各自完成真实会话工具调用与绑定映射；未构造“在一个会话中显式尝试读取另一个项目 runId”的负向调用；该跨项目访问拒绝由 `tests/agent-tools.test.mjs` 与既有会话目录规则覆盖。
- `restart-required` 通过关闭隔离 profile 的 `hmr` 插件触发（真实 DSH 插件管理器的 `no-hmr` 分支），不是修改包结构或模拟插件管理器返回值；公开 Release 升级仍验证 `applied` 分支。M3-6 的临时候选 commit 只存在于远端临时分支并已删除，不是可安装版本。
- M3-6 依赖 GitHub 网络与真实公开 Release 基线 v0.1.0/v0.1.1；候选版本使用本地清单与临时分支，未来版本提升需同步更新脚本预期。
- 任务 15 完成时公开 Release 为 v0.1.0/v0.1.1、生产 profile 仍为 v0.1.1；随后任务 16（已获 owner 明确授权）发布 **v0.2.0** 并更新生产 profile，见 [VERIFICATION-RELEASE-V0.2.0.md](VERIFICATION-RELEASE-V0.2.0.md)。任务 15 本身未修改 DSH 会话文件或插件业务代码。
