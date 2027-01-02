# v0.2.3 Release 与生产 profile OTA 验证记录

验证时间：2027-01-02（Asia/Shanghai，UTC+8）。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 发布结果

- 修复提交：`4e34eb3ad78d605340fa40be50a9b6c8e370300d`（`Create member sessions in project workspaces with role presets`）。
- owner 在本会话中明确授权发布 v0.2.3 并更新生产 profile 后，`package.json` 版本提升到 **0.2.3**，发布 commit 为 **`e4c5bcd8f894def55a0c6f6000e2dd285f66c20c`**（`Release v0.2.3`）。
- push `main` 后 `Publish update manifest` 工作流 run `53267850415` 完成且结论为 **success**；工作流创建公开 Release `v0.2.3`（Latest，`publishedAt=2027-01-02T07:44:31Z`），tag 指向 `e4c5bcd…`。
- `https://github.com/ctomall/dsh-session-matrix-next/releases/latest/download/latest.json` 返回：

```json
{
  "name": "dsh-session-matrix-next",
  "version": "0.2.3",
  "commit": "e4c5bcd8f894def55a0c6f6000e2dd285f66c20c",
  "publishedAt": "2027-01-02T07:44:29Z"
}
```

- Release 页面：`https://github.com/ctomall/dsh-session-matrix-next/releases/tag/v0.2.3`。公开 Releases/tags 现包含 `v0.1.0`、`v0.1.1`、`v0.2.0`、`v0.2.1`、`v0.2.2`、`v0.2.3`。

## 生产 profile OTA

更新前生产 profile `/data/.dsh/profiles/web/package.json` 的依赖为 `github:ctomall/dsh-session-matrix-next#5f5d744d4281e0f84ce7ad5a96efdb79c8045383`（v0.2.2），sha256 `3b71cddd5acca31e792d9a11cad631aaa3cd844dbbd84e6b7fa76f92bc8f2fc3`，mtime `2027-01-02 14:45:31 +0800`。

通过生产面板的真实更新接口执行 OTA（与“一键升级”使用同一后端路径，不直接编辑 profile）：

1. `GET /session-matrix-next/api/update?force=1` 返回 `currentVersion=0.2.2`、`latest.version=0.2.3`、`latest.commit=e4c5bcd…`、`available=true`、`updateSupported=true`。
2. `POST /session-matrix-next/api/update/apply` 返回 HTTP 200 `ok: true`；插件替换期间面板路由短暂返回 404。
3. 约 58 秒后 `GET /update?force=1` 与 `GET /core/bootstrap` 均恢复并返回 `version=0.2.3`；`/update?force=1` 显示 `currentVersion=0.2.3`、`available=false`、`updateSupported=true`。
4. 生产 profile 依赖更新为 `github:ctomall/dsh-session-matrix-next#e4c5bcd8f894def55a0c6f6000e2dd285f66c20c`，sha256 `3b2179f410a1ebdba2dd6eb9ed7f8c2a1cf613c664d17564b65ddda979dd25aa`，mtime `2027-01-02 15:46:10 +0800`。
5. 生产 DSH 进程 PID `1345433` 未重启；HMR 使新版本直接生效，`dsh.profile.bundles` 仍包含 `dsh-session-matrix-next`。

## 生产会话迁移与预设验证

生产快照与 DSH Host `/api/workspace/create` 的权威 `sessionIds`、插件日志和 DSH UI 侧栏共同核对：

| 检查 | 更新前 | 更新后 |
| --- | --- | --- |
| 项目当前/历史成员会话数 | 18（6 个席位，含 1 个 `removed`） | 18；随后自动新增 QA 席位，最终为 19 |
| 位于项目 DSH 工作区的成员会话 | 1 / 18 | 18 / 18；最终 19 / 19 |
| 项目工作区会话总数（含非成员 UI 会话） | 9 | 26；最终 27 |
| 成员会话在其他工作区或“未分组” | 17 个不在项目工作区 | 0 个不在项目工作区 |

- 插件日志记录 `seat.workspace_sessions_attached`：`workspaceId` 为项目工作区，`attached=17`，即更新前 17 个未归属成员会话全部挂接到项目工作区；该迁移与 UI“未分组”变化一一对应。
- **预设生产验证**：更新后约 1 分半，项目自动创建了一个 QA 席位。插件日志 `seat.created` 记录新会话的 `agentPreset=qa`、`workspaceId` 为项目工作区；插件 API 中该会话的 `agentPreset` 为 `qa`，DSH UI 侧栏项目工作区下显示“自动 · qa”，且该会话属于 19 个成员会话之一。这表明 v0.2.3 在真实生产上按角色同名预设 `qa` 选择新会话，并同时归入项目工作区。更新前已有的主控、frontend、backend 会话仍保留旧的 `cordis` 预设（不迁移历史预设，符合设计）。
- **UI 分组验证**（Chromium 1440×920）：项目工作区组可见 **20** 条会话行，其中 **19** 条为全部当前/历史成员会话；同时侧栏“未分组”组可见 **2** 条会话，均不是项目成员会话。3 个 frontend 席位会话全部位于项目工作区组，当前绑定主控会话也在项目工作区组。0 pageerror。
- **v0.2.2 创建任务入口回归**：在当前绑定主控会话中，输入区工具行显示“创建任务”（`data-smn-quick-create-trigger` 数量为 1，`title="用当前输入创建会话矩阵任务"`）；点击后快速创建面板打开并显示当前项目、目标与执行角色，随后关闭。本次验证**未提交新任务、未发送消息、未改动生产会话输入框**。
- 生产浏览器控制台仍存在与本次修复无关的既有资源 404 与浏览器遥测 WebSocket 403；页面本身无 pageerror。

## 证据与回归

- 发布前验证记录见 [VERIFICATION-SESSION-WORKSPACE-PRESET.md](VERIFICATION-SESSION-WORKSPACE-PRESET.md)：`pnpm test` **259 项通过**、`pnpm run check` 通过；隔离真实 DSH 脚本 `tests-e2e/session-workspace-preset/run.mjs` **20/20**；M1-8 **10 个场景 / 180 项**、real-dsh-gaps **10/10**、原型对齐 **81/81**、quick-create **14/14**。
- 发布工作流：run `53267850415`；Release：v0.2.3；生产 profile：`/data/.dsh/profiles/web/package.json`（更新后 sha256 `3b2179f4…`）。
- 生产历史成员会话迁移前有 18 个，迁移后 18 个均在项目工作区；新增 QA 席位后为 19 个且均在项目工作区。生产截图未写入公开仓库，以避免包含项目/会话业务内容；生产证据以上述接口、日志、profile 和 UI 检查记录为准。

## 限制与回退

- 旧会话的 `agentPreset` 不会回改，只有新建、自动新增或轮换的成员会话使用新的角色同名预设规则；生产上已验证新自动 QA 席位使用 `qa`，其余角色（`frontend`、`backend` 等）的同名匹配在隔离真实 DSH 脚本中验证。
- 本次未修改 M3-6 的发布/回滚脚本基线（仍为 v0.2.0，最近 23/23 证据）；v0.2.3 未重跑 M3-6 升级/回滚演练。
- 本次发布未单独备份生产 profile；如需回退插件版本，按 [RELEASE.md](RELEASE.md) 重新安装上一发布 commit `5f5d744d4281e0f84ce7ad5a96efdb79c8045383`（v0.2.2）。回退不会自动撤销已经完成的工作区成员关系；旧版本插件不迁移这些关系但会按原有方式读取会话。
- 生产验证没有创建或删除任务、没有发送消息；唯一的新增成员会话来自项目自身的自动 QA 席位创建。
