# 会话策略补齐验证记录（后续目标 P1 任务 6）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）；M1-8 证据生成于 `2027-01-02T02:15:01Z`，原型对齐证据生成于 `2027-01-02T02:18:16Z`，M3-4 升级回归证据生成于 `2027-01-02T02:16:13Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。<br>
验证范围：`autoCreateSeats` 的真实 DSH 路径、工作项显式 `phase` 与 `perPhase` 轮换、`sessions.agentPreset`、新会话标题/预设、标题失败清理，以及暂停/只读/预算边界。

## 实现

### 显式阶段

- 工作项新增可选 `phase` 字段（空或空白非法，最多 80 字符）；`workItem.create` 与计划 item 校验并保存，`plan.accepted` 复制到新建工作项，`matrix_plan` 工具、工作单与 `matrix_work read`/`list` 暴露阶段，owner 工作台快速添加与目标页表单可填写阶段，工作项行与详情显示阶段。
- 席位新增内部字段 `sessionPhase`；执行或评审运行创建时记录该工作项的阶段，保留到下一次赋值或轮换。
- `perPhase` 改为按显式阶段轮换：席位当前 `sessionPhase` 与下一工作项 `phase` 都非空且不同时，自动分派/评审/领取与自动轮换都要求先换新；阶段相同则复用会话。任一侧没有阶段时保留旧的“当前会话已有终态运行则换新”回退，兼容旧数据。
- `planAutomaticSessionRotations` 对 `perPhase` 只在确实存在需要换阶段的待执行/待评审工作项且项目仍有并发额度时安排轮换；不再在每次运行结束后无条件换新。

### 新会话标题与预设

- `policy.sessions.agentPreset` 为可选字段（默认 null；旧快照经 `sessionPolicyOf` 回退为 null，保存策略时清空可恢复 null），设置-策略页“新会话预设”列出 DSH 预设名单。
- `seat.create` 与 `seat.rotate` 接受可选 `title` 与 `agentPreset`；未填写时创建默认标题为席位名称、轮换默认标题为“席位名称 · 新会话”，预设默认取策略 `agentPreset` 或 DSH 默认。
- `DshSessionAdapter.renameSession` 调用 DSH `sessionController.rename`；`ProjectHub` 在创建真实会话后、提交席位命令前写入标题。标题最多 80 字符，DSH 侧按其配置的 80 UTF-8 字节截断或拒绝空标题。
- 团队页“新建会话”抽屉新增会话标题输入与 DSH 预设选择；设置-策略页新增“新会话预设”；席位详情继续读取并显示 DSH 会话标题。

### 失败清理

- 标题设置失败、绑定命令失败或 DSH 返回当前会话 ID 时，`ProjectHub` 通过既有 `registry/session-creations` 创建日志归档未绑定会话；归档不可用或失败时保留日志并在重启或相同 `operationId` 重试时再次清理。
- 失败响应统一为 `session_create_failed`，详情携带 `seatId`、`sessionId` 与 `cleaned`；不会创建席位记录或跨项目绑定。

### 暂停、只读与预算边界

- `planAutoSeatCreation` 在项目暂停或 `budgetStatus` 已耗尽时返回空；`planAutomaticSessionRotations` 同样在暂停、预算耗尽时返回空。
- `ProjectHub.provisionAutoSeats` 在 `core.isReadOnly()` 为真时直接停止，`rotateAutomaticSeats` 已有只读保护；只读/回滚或更高版本数据期间不会创建或轮换真实会话。
- 上下文高水位仍只轮换空闲、未隔离席位并清零旧压力；预算 `budgets.contextHighWaterPercent` 与 `sessions.contextHighWaterPercent` 是两个阈值，预算耗尽/自动暂停优先。
- `autoCreateSeats` 仍要求 `assignment.mode = auto` 且角色缺人（不是容量耗尽）；claim 模式不自动新增席位。

## 测试

- `pnpm test`：**221 项通过**，0 失败。新增或扩展覆盖：
  - 领域：显式阶段创建/计划校验、`perPhase` 显式阶段轮换与旧回退、`agentPreset` 校验/回退、暂停与预算耗尽的自动新增/轮换边界。
  - ProjectHub：自动新增席位使用策略预设并写入默认标题、`seat.create`/`seat.rotate` 的标题与预设、标题失败归档清理、只读时跳过自动新增。
  - 适配器：`renameSession` 转发与旧 DSH 版本缺少 rename 时的错误。
  - Agent 工具/工作单：阶段字段进入 `matrix_plan` schema、工作单、`matrix_work list/read`。

## 真实 DSH 与浏览器

- **M1-8**：`node tests-e2e/m1-8/run.mjs` 通过 **10 个场景 180 项**；新增 `session-policy` 5 项：
  1. `/core/bootstrap` 暴露 DSH Agent 预设名单（`standard`、`cordis`）；
  2. `seat.create` 设置标题 `Policy Reviewer` 与预设 `standard`；
  3. `autoCreateSeats` 自动创建并绑定真实执行席位，标题 `自动 · autoseat`、预设 `cordis`，`build` 阶段工作项完成；
  4. 下一 `verify` 阶段使执行与评审席位都按 `per_phase` 换新，标题/预设正确，`verify` 阶段工作项完成；
  5. 非法标题（零宽字符）创建失败，恰好新增 1 个会话且已归档，`hub.sessionCreations = { total: 0, cleanupFailed: 0 }`，未创建席位。
  该场景使用独立真实项目，profile 将 `agent-default-model` 指向脚本化模型，使自动新增的真实会话也由真实 DSH Agent loop 执行。
- **原型对齐**：`node tests-e2e/proto-alignment/run.mjs` 通过 **45/45**；新增检查为设置-策略页“新会话预设”/显式阶段选项、新建会话标题/预设字段、真实会话标题与席位详情标题；0 pageerror。本次运行记录 1 次新建会话后后台预算采样推进 revision 触发的 409 `stale_revision`，UI 自动重试成功（既有可恢复竞态，不是数据错误）。
- **M3-4**：`node tests-e2e/m3-4/run.mjs` **29/29**，验证旧 v2 策略缺少 `agentPreset`、旧工作项缺少 `phase` 时仍可升级、回滚、旧版本写入、再次升级与 v4 只读；无 pageerror/console error。

## 证据与文件

- 单测：`node --test tests/*.test.mjs`（`pnpm test`）
- [tests/domain.test.mjs](../tests/domain.test.mjs)
- [tests/project-hub.test.mjs](../tests/project-hub.test.mjs)
- [tests/adapters.test.mjs](../tests/adapters.test.mjs)
- [tests/agent-tools.test.mjs](../tests/agent-tools.test.mjs)
- [tests/agent-work.test.mjs](../tests/agent-work.test.mjs)
- [tests/outbox-worker.test.mjs](../tests/outbox-worker.test.mjs)
- [tests-e2e/m1-8/evidence/m1-8-evidence.json](../tests-e2e/m1-8/evidence/m1-8-evidence.json)
- [tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)
- [tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json](../tests-e2e/m3-4/evidence/m3-4-upgrade-evidence.json)
- [docs/VERIFICATION-M1-8.md](VERIFICATION-M1-8.md)
- [docs/VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)
- [docs/VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)

## 限制

- `phase` 可选；未填写阶段的旧工作项继续使用运行边界回退，因此混合新旧数据时阶段边界只在填写阶段的工作项之间精确生效。
- 标题插件校验 80 字符，DSH 使用 80 UTF-8 字节上限并会截断；标题或预设非法时由 DSH 拒绝并由 Host 归档清理。
- 标题写入依赖 DSH `sessionTitle` 服务；缺少该服务的旧部署会在清理未绑定会话后返回 `session_create_failed`。
- 角色提示仍由工作单、预设和项目角色能力提供，不自动修改 DSH 系统提示或全局预设。
- `autoCreateSeats` 仅用于 auto 分派且角色缺人；claim 模式需席位主动领取。暂停、只读或预算耗尽时不自动创建/轮换会话，预算自动暂停优先。
- 本轮未创建新 Release，未改动生产 profile；生产界面仍不显示这些新功能。
