# 成员会话工作区与角色预设修复验证记录

验证时间：2027-01-02（Asia/Shanghai，UTC+8）。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 问题与根因

1. **新成员会话不在当前项目工作区**：插件调用 DSH `sessionController.create` 时只传了项目目录 `cwd`，没有传 `workspaceId`。DSH 对只带 `cwd` 的会话不建立工作区成员关系，因此这些会话在侧栏显示为“未分组”。
2. **新成员会话没有按角色选择预设**：插件只使用项目级 `policy.sessions.agentPreset`（通常为空），所以所有新成员会话都落到 DSH 默认预设，没有使用 DSH 中与项目角色同名（如 `frontend`、`backend`、`qa`）的预设。

## 已确认规则

- **预设**：按成员角色自动匹配同名 DSH 预设；无同名预设时使用项目策略预设，仍为空时使用 DSH 默认预设。显式传入的预设优先于自动匹配。
- **现有会话迁移**：把项目所有席位（含历史轮换、已解绑席位）中尚未属于任何 DSH 工作区的会话挂到项目工作区；已经属于其他 DSH 工作区的会话保持不动。项目没有对应 DSH 工作区时自动按项目目录创建，标题使用项目名。

## 实现要点

- `host/adapters/sessions.js`
  - 新增 `ensureWorkspace(rootPath, title)`：按项目目录解析或创建 DSH 工作区；DSH 工作区服务不可用时返回 `null`。
  - 新增 `reconcileSessionWorkspaces({ rootPath, title, sessionIds })`：只对 `workspaceRegistry.resolveBySession()` 为空的会话调用 `workspace.attachSession()`；已有工作区、并发被其他工作区认领或归档不可用等情况分别计入已归属/失败摘要；不会把其他工作区的会话移走。
- `host/application/project-hub.js`
  - 新增 `resolveAgentPresetForSeat()`：显式预设 > 按席位角色顺序第一个可用（非 broken）同名预设 > 项目策略 `sessions.agentPreset` > `null`（DSH 默认）。
  - `seat.create`、`seat.rotate` 和自动新增席位（复用 `seat.create`）在创建会话前解析预设与项目工作区。DSH 的 `workspaceId` 与 `cwd` 互斥，因此解析到工作区时请求只带 `workspaceId`；工作区解析失败时回退为只带 `cwd` 并记录警告。创建日志、请求键与成功日志新增 `workspaceId` 便于审计。
  - `ProjectHub.openRuntime()` 在项目 worker 启动前执行 `reconcileSeatWorkspaces()`，收集项目快照中所有席位的当前 `sessionId` 与 `sessionHistory[].sessionId`（包含 `state=removed` 的席位），交给适配器迁移。失败只记录警告，不阻止项目打开。
  - `syncSeatBinding()` 在席位处于 `bound` 后调用 `ensureSeatSessionWorkspace()`，使后来通过 `seat.bind` 绑定的未归属会话也立即归入项目工作区；已在其他工作区的会话不动。
- `client.js`
  - 团队“新建会话”抽屉的预设留空项改为“自动：按角色同名预设”，说明文字同步新的优先级。
  - 设置-策略页的策略预设标签改为“新会话兜底预设”（`aria-label` 仍为“新会话 DSH 预设”），说明文字说明先按角色同名匹配、再用兜底预设、最后用 DSH 默认预设。

## 单元与接口测试

- `pnpm test`：**259 项通过**（新增 5 项：适配器工作区解析/迁移 1 项，ProjectHub 工作区创建/轮换/绑定 1 项、工作区失败回退 1 项、按角色预设优先级 1 项、重启迁移当前/历史/已解绑/其他工作区会话 1 项）。
- `pnpm run check`：通过。
- 新增测试覆盖：
  - 只挂接未归属会话，已属于其他工作区的会话保持不变，不存在的会话计入失败；
  - `seat.create`/`seat.rotate` 请求只传 `workspaceId`，不传 `cwd`；工作区解析失败时回退为 `cwd`；
  - 角色同名预设覆盖策略预设，策略预设兜底，DSH 默认兜底，显式预设优先，broken 预设被跳过；
  - 自动新增席位按角色预设选择；
  - 项目打开/重启时迁移当前会话、轮换历史会话、已移除席位会话与自动席位会话，且不会移动其他工作区的会话。

## 隔离真实 DSH 验证

正式脚本：`tests-e2e/session-workspace-preset/run.mjs`。在隔离 `DSH_HOME` 与 profile `next-session-workspace` 中，以当前工作树 `link:` 安装启动真实 DSH，配置本地回环脚本化模型；在同一进程内通过真实 Owner API 和 DSH Host `/api` 创建项目、席位、会话，并通过 DSH `workspace/create` 返回的权威 `sessionIds` 核对成员关系。

隔离 profile 的可用预设为 `standard`（默认）、`chat`、`ptc`、`minimal`、`cordis`。由于隔离 profile 不含生产环境的自定义 **角色专用预设包**，脚本为项目角色目录增加了一个与内置预设同名的角色 `minimal`，用于验证同名匹配；策略兜底使用 `cordis`，DSH 默认预设为 `standard`，角色 `backend` 没有同名预设用于验证兜底。

**结果：20 / 20 项检查通过。**

| 检查 | 结果 |
| --- | --- |
| `seat.create` 使用角色同名预设 `minimal`，而不是策略预设 `cordis` | 通过 |
| 角色 `backend` 无同名预设时回退到策略预设 `cordis` | 通过 |
| 角色与策略预设都为空时使用 DSH 默认预设 `standard` | 通过 |
| 显式预设 `cordis` 优先于角色同名预设 | 通过 |
| `seat.rotate` 继续按席位角色选择 `minimal` | 通过 |
| `seat.create` 自动创建并加入项目 DSH 工作区（标题为项目名） | 通过 |
| `seat.rotate` 的新会话与历史会话都在项目工作区 | 通过 |
| 绑定既有未归属会话时归入项目工作区 | 通过 |
| 已属于其他工作区的成员会话保持不动 | 通过 |
| 自动新增席位使用角色同名预设并加入对应项目工作区 | 通过 |
| 重启前项目工作区包含全部当前与历史成员会话（7 个） | 通过 |
| 重启前自动席位项目工作区包含全部成员会话（1 个） | 通过 |
| 删除项目工作区模拟历史未归属状态 | 通过 |
| 重启后按项目目录自动创建带项目标题的工作区 | 通过 |
| 重启后迁移当前、轮换历史、已解绑席位会话到项目工作区 | 通过 |
| 重启后迁移自动成员会话到对应项目工作区 | 通过 |
| 重启后其他工作区会话保持不动 | 通过 |
| 重启后席位历史与已移除席位记录仍在，预设保持不变 | 通过 |

验证方式补充：脚本通过 DSH Host 的 `workspace/create` 返回视图核对 `sessionIds`，该成员关系是 DSH 侧栏分组的权威来源。隔离脚本中的插件席位会话大多没有对话消息，DSH UI 默认不显示空白会话，因此脚本没有把浏览器侧栏分组作为断言；修复后生产或升级后的面板显示效果应在真实成员会话中确认。

## 回归

- `tests-e2e/m1-8/run.mjs`：**10 个场景 / 180 项**通过（含 `session-policy` 5 项、投递与汇报边界崩溃恢复、会话席位生命周期等）；隔离 profile 无角色同名自定义预设，预设相关断言保持原有结果。
- `tests-e2e/real-dsh-gaps/run.mjs`：**10 / 10** 通过。
- `tests-e2e/proto-alignment/run.mjs`（Chromium）：**81 / 81** 通过，0 pageerror、0 console error；新增的设置页“新会话兜底预设”与团队“自动：按角色同名预设”文案未破坏既有引用和交互。
- `tests-e2e/quick-create/run.mjs`（真实 DSH + Chromium）：**14 / 14** 通过，0 pageerror、0 console error。
- 上述回归均使用隔离 DSH_HOME/profile，且在发布前完成；随后 owner 明确授权发布 v0.2.3 并更新生产 profile，详见 [VERIFICATION-RELEASE-V0.2.3.md](VERIFICATION-RELEASE-V0.2.3.md)。

## 限制与后续

- 旧会话不会回改已有 `agentPreset`，只对之后创建、自动新增或轮换的新会话生效；同名匹配按 DSH 预设 `id` 与席位角色 `id` 精确相等，多角色按 `roles` 顺序取第一个可用匹配。
- 迁移只挂接未归属任何 DSH 工作区的会话；已属于其他工作区的不动。不存在或已无法读取的会话会跳过并记录警告，后续启动会再次尝试。
- 工作区成员关系依赖 DSH 的 Workspace 服务；服务不可用或项目目录无法解析时，新会话回退为旧的 `cwd` 创建方式并保持“未分组”，同时记录警告。
- 迁移在项目运行时打开时执行（启动或通过面板切换项目都会触发），不会后台轮询；新建/轮换/绑定/自动新增路径会即时归入工作区。
- 已获 owner 明确授权发布 v0.2.3；公开最新版本为 v0.2.3，生产 profile 已通过面板真实 OTA 更新，详见 [VERIFICATION-RELEASE-V0.2.3.md](VERIFICATION-RELEASE-V0.2.3.md)。
