# M3-6 发布/回滚演练与 GitHub 更新链路回归验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：公开 Release 的真实 GitHub 一键升级、当前 `main` 固定 commit 安装、临时候选版本经本地清单与真实 `pluginManager.updateBundle` 升级、回滚到公开 v0.1.1、重装当前 `main`、发布 dry-run 与生产 profile 只读检查。

## 硬约束与边界

本会话的用户明确要求：**不要创建新 Release，不要改动生产 profile**。因此本轮：

- 没有调用 `gh release create`，没有推送版本 tag，没有创建新的公开 Release；
- 最新公开 Release 仍为 **v0.1.1**，`package.json` 版本仍为 **0.1.1**；
- **发布本身是 dry-run**：只验证了候选清单生成、既有 Release 跳过分支与发布前置检查；
- 没有修改生产 profile `/data/.dsh/profiles/web`；只读取其 `package.json` 的 sha256 做前后比对；
- 候选升级使用临时 GitHub 分支 commit 与本地 HTTP 清单，经既有 `SESSION_MATRIX_NEXT_UPDATE_URL` 测试入口执行真实 `UpdateManager` → `pluginManager.updateBundle` 路径；该清单没有上传到 GitHub Releases；
- 真实验证使用隔离 `DSH_HOME`、隔离 profile `next-m36` 与真实 Chromium（Playwright），不调用模型，不影响生产数据；
- 临时分支 `m36-release-candidate` 在工作树和远端均已删除。

完整证据见 [m3-6-release-rollback-evidence.json](../tests-e2e/m3-6/evidence/m3-6-release-rollback-evidence.json) 与 [latest.json](../tests-e2e/m3-6/evidence/latest.json)，实跑脚本为 [tests-e2e/m3-6/run.mjs](../tests-e2e/m3-6/run.mjs)。

## 环境与初始状态

| 项目 | 值 |
| --- | --- |
| 当前 `main` | `103624013c08fd060d0b6d205d216fbbecabb0ce` |
| `package.json` 版本 | `0.1.1` |
| 公开 Release/tag | 仅 `v0.1.0`、`v0.1.1` |
| v0.1.0 commit | `3d0322f7ca950b453f037090f84697bf49ebb413` |
| v0.1.1 commit | `b595db8a80981c7fe5c4c2a88912f752a4d7d41b` |
| 隔离 `DSH_HOME` | `/tmp/smn-m36-Xk57gP/home`（临时目录，验证后清理） |
| 隔离 profile | `next-m36` |
| 生产 profile `package.json` sha256 | `b5641e21eb58bfc0c2976d450b645e3ce3af8694c82556a6fc01207e1072f32c` |

演练开始前通过 GitHub API/CLI 确认公开 Release 与 tag 都只有 v0.1.0/v0.1.1。发布清单 `latest.json` 为 v0.1.1、commit `b595db8a…`、`publishedAt` `2026-12-31T15:03:20Z`。

## 1. 公开 Release 真实更新链路（v0.1.0 → v0.1.1）

1. 在隔离 profile 用 GitHub 固定 commit 安装 v0.1.0：`github:ctomall/dsh-session-matrix-next#3d0322f7ca950b453f037090f84697bf49ebb413`。DSH 启动后插件版本为 `0.1.0`。
2. 通过真实 GitHub `releases/latest/download/latest.json` 检查更新：`latest.version = 0.1.1`、`available = true`、`updateSupported = true`、`error = null`。
3. 在旧版面板创建旧目标 `M3-6 升级保留目标` 与任务 `M3-6 升级保留任务`。
4. 点击面板上的真实“一键升级”按钮：触发方式 `ui`，结果为 `applied`，插件版本变为 `0.1.1`；profile 依赖更新为 `github:ctomall/dsh-session-matrix-next#b595db8a80981c7fe5c4c2a88912f752a4d7d41b`。
5. 升级后旧目标与任务仍在；该次升级不需要重启 DSH（HMR 生效）。

旧版面板的升级提示与旧目标/任务：

![v0.1.0 面板提示 v0.1.1 可升级](release-m3-6-update-available.png)

## 2. 当前 main 固定 commit 与多项目数据

1. 安装当前 `main` 固定 commit `github:ctomall/dsh-session-matrix-next#103624013c08fd060d0b6d205d216fbbecabb0ce`。
2. DSH 启动后版本为 `0.1.1`；`GET /projects` 可用，`GET /core/diagnostics` 返回聚合 schemaVersion 3、事件 schemaVersion 1、模式 `read_write`，旧目标/任务保留。
3. 创建项目 `M3-6 回滚保留项目`（ID `project_8f07cb53d16648b59a29`），并在其聚合中创建目标 `M3-6 回滚保留目标`。
4. 对真实 GitHub 清单检查更新：`latest.version = 0.1.1`、`available = false`、`updateSupported = true`，说明当前已是最新公开版本。

## 3. 候选版本升级（当前 main → 0.1.2-m36.1）

为在“不创建 Release”的前提下演练“升级到当前 main 之后的新版本”，脚本从当前 `main` 创建临时分支 `m36-release-candidate`，仅修改 `package.json` 的版本为 `0.1.2-m36.1`，提交并推送到 origin，得到候选 commit `6551dcb1e19a539447545c47003c48fce7c5cf76`。同一时间用 loopback HTTP 提供演练清单：

```json
{
  "name": "dsh-session-matrix-next",
  "version": "0.1.2-m36.1",
  "commit": "6551dcb1e19a539447545c47003c48fce7c5cf76",
  "publishedAt": "2027-01-01T07:06:21.284Z"
}
```

1. 以 `SESSION_MATRIX_NEXT_UPDATE_URL` 指向本地清单启动 DSH。`/update` 报告 `available = true`、`updateSupported = true`、候选版本与 commit 正确。
2. 在当前 M3 面板点击真实“一键升级”按钮（触发方式 `ui`）：`pluginManager.updateBundle` 执行 Git 来源安装，结果 `applied`；profile 依赖变为候选 commit。
3. 升级后版本为 `0.1.2-m36.1`；项目 `M3-6 回滚保留项目`、目标 `M3-6 回滚保留目标`、旧目标/任务以及 schemaVersion 3 均保留；页面无 pageerror/console error；该次升级也不需要重启 DSH。

当前 M3 面板提示候选版本可升级：

![当前 M3 面板提示候选版本可升级](release-m3-6-current-update-available.png)

边界说明：本次候选升级的真实 Git 安装与更新管理器路径未做任何 mock；只有清单 URL 使用产品已有的 `SESSION_MATRIX_NEXT_UPDATE_URL` 测试入口。候选分支不是公开 Release，验证后已删除。

## 4. 回滚到公开 v0.1.1

1. 停止 DSH，重新安装公开 v0.1.1 的固定 commit `github:ctomall/dsh-session-matrix-next#b595db8a80981c7fe5c4c2a88912f752a4d7d41b`，再启动。
2. 启动后插件版本为 `0.1.1`；旧目标/任务仍保留；旧插件没有 `/projects` 路由，请求返回 HTTP 404。
3. 核心存储文件 `storages/dsh_session_matrix_next_core.json` 中仍存在 schemaVersion 3 的 `project_8f07cb53d16648b59a29` 记录与目标 `M3-6 回滚保留目标`；回滚到不识别核心数据的旧版本不会删除或改写该项目记录。
4. 本条是**插件版本回滚（固定 commit 切换）**，不是 M3-4 的 `data.rollback` 维护命令；后者用于迁移后的数据版本回滚，见 [DATA-VERSIONING.md](DATA-VERSIONING.md)。

## 5. 重装当前 main 与恢复验证

1. 重新安装当前 `main` 固定 commit `103624013c08fd060d0b6d205d216fbbecabb0ce` 后启动 DSH。
2. 版本为 `0.1.1`；项目 `M3-6 回滚保留项目` 与目标 `M3-6 回滚保留目标` 保持；旧目标/任务保持；诊断显示聚合 schemaVersion 3、`read_write`、`hub.projectCount = 2`、`maxProjects = 20`、`bound = 0`、`conflicts = 0`。
3. 真实 GitHub 清单仍为 v0.1.1，`available = false`；没有因演练产生新的公开版本。
4. 在面板中切换到 `M3-6 回滚保留项目`，页面显示目标与“已是最新版本 · v0.1.1”。

回滚并重装当前 `main` 后的项目与数据：

![重装当前 main 后项目与数据保持](release-m3-6-after-rollback.png)

## 6. 发布 dry-run 与仓库只读检查

- `gh release view v0.1.1` 成功（非 draft、非 prerelease）；`gh release view v0.1.2-m36.1` 返回退出码 1、`release not found`；
- 演练前后 `gh release list` 与 `git ls-remote --tags origin` 都只有 `v0.1.0`、`v0.1.1`；
- 按 `.github/workflows/release.yml` 的清单字段在本地生成 `latest.json` 并校验字段、版本、40 位 commit 与 `publishedAt`；演练清单已复制到证据目录；
- 演练时最近一次 `main` 的 `Publish update manifest` 工作流 run 为 `53102346332`（success），日志包含 `Release v0.1.1 already exists; nothing to publish.`，即既存 Release 时不会重复创建；
- **未执行** `gh release create`，因此发布流程的“创建 GitHub Release”分支只做了 dry-run，没有在真实 GitHub 上执行；
- 演练前后生产 profile `package.json` 的 sha256 相同（`b5641e21…f32c`）；临时分支删除后远端无 `m36-release-candidate`；
- 工作区没有产品代码改动；`pnpm test` 仍为 177 项通过，`pnpm run check` 通过。

## 7. 汇总与限制

- 真实 DSH 隔离 profile 共 **22/22** 项检查通过；两次升级都由真实面板“一键升级”按钮触发并返回 `applied`；无 pageerror/console error。
- 该轮没有创建新 Release，公开版本仍为 v0.1.1；“发布”仅为 dry-run。
- 真实公开 GitHub 清单的升级链验证的是既有 v0.1.0 → v0.1.1；当前 `main` 之后的候选升级只能用本地清单演练，因为不创建新 Release。这两条路径都走真实 Git 安装与 HMR/更新管理器。
- 这次两次升级都返回 `applied`，没有触发 `restart-required`；脚本包含该状态的处理（停止并重启 DSH 后继续校验），但该分支在本轮未被实际演练。M0-7 记录了此前 HMR 热更新路径。
- 未启动模型、未绑定真实 DSH 会话；项目与目标数据通过 owner API 写入；未做多日浸泡或多项目并发驻留压测。
- 临时候选分支与 worktree 已在清理阶段删除；证据中的候选 commit 在远端不再可达，这是演练产物，不是可安装版本。
- 脚本以当前公开 Release 基线 v0.1.0/v0.1.1 与版本 0.1.2-m36.1 作断言；未来真正发布新版本或提升 `package.json` 版本后，需要同步更新脚本中的版本与发布检查预期。

下一步公开发布与回滚操作见 [RELEASE.md](RELEASE.md)；运行手册见 [OPERATIONS.md](OPERATIONS.md)。


## 后续复跑（2027-01-01，四页签界面）

原型对齐后 `tests-e2e/m3-6/run.mjs` 更新为当前版本的四页签界面：`openPluginPage` 接受 `.smn-v3-workbench`，重装当前 `main` 后切回项目并在“目标”页签确认目标保留。已在最终 `main` `c635f466e90f78d6af46eb2dd2239337544d6ec0`（含会话自动轮换、全部项目聚合与约束作用域）上重跑：候选 commit 为 `b8a02b0baa5cb99aa036306326de5dcc42edc3a0`，项目 ID 为 `project_3eaa6a8ef63d4a7880b9`；**22/22 检查通过**，无 pageerror/console error，证据与三张截图已刷新。公开 Release/tag 仍只有 `v0.1.0`、`v0.1.1`；生产 profile 未改动，候选分支与 worktree 已清理。上文详细记录中的旧 commit/项目 ID 属于首次演练，最新数字以本次复跑证据和本节为准。

## 后续复跑（2027-01-01，席位生命周期工作区改动期间）

在 M3-6 脚本固定安装的当前 `main` 基线 `b0903a1bbacf2b40e1aeffa9de2300b3857fd043`（不含随后工作区的席位生命周期改动）上再次运行 `node tests-e2e/m3-6/run.mjs`：候选 commit 为 `758d47e6b59691ab397c53dbab43979de172e243`，项目 ID 为 `project_d0b354274445407296b7`；**22/22 检查通过**，pageerror 为 0。浏览器 console 记录到 1 次 `Failed to load resource: the server responded with a status of 404 (Not Found)`，证据的 `expectedConsoleNote` 已注明插件替换/回滚期间路由可能短暂移除；该 404 出现在旧版本面板切换阶段，检查项均通过，不是功能失败。公开 Release/tag 仍只有 `v0.1.0`、`v0.1.1`；生产 profile 未改动；候选分支与 worktree 已清理。席位生命周期改动提交后的发布链路由后续发布任务复跑。

## 后续复跑（2027-01-02，规模与项目生命周期/真实 DSH 缺口验证工作区改动期间）

在任务 15（真实 DSH 验证补齐）工作区改动期间再次运行 `node tests-e2e/m3-6/run.mjs --out /tmp/smn-m3-6-gaps.json`（隔离 profile `next-m36` + Chromium，证据生成于 `2027-01-02T04:51:13Z`–`2027-01-02T04:53:11Z`）：**23/23 检查通过**，0 pageerror、0 console error。脚本新增 `disableHmr()`，在候选版本升级阶段（Stage 3）向隔离 profile 的 `cordis.patch.yml` 追加 `hmr disabled: true`：真实插件管理器的候选升级（临时 commit `ec899c7b05b29298b8863b92a0249980efaa6f47`、版本 `0.1.2-m36.1`，项目 `project_e95f65c1fc414013b574`）由真实面板“一键升级”触发并返回 `updateToCandidate.status = restart-required`、`lastUpdate.status = restart-required`、`error = null`；脚本停止并重启 DSH 后重连 Owner API，确认候选版本、固定 profile 依赖、项目/目标/旧目标与任务、聚合 v3 保持，随后回滚到公开 v0.1.1、重装当前 main 与发布 dry-run 仍全部通过。公开 v0.1.0→v0.1.1 升级仍验证 HMR `applied` 分支，因此两种更新结果均有真实证据。该轮公开 Release 仍只有 v0.1.0/v0.1.1，生产 profile 未改动，临时候选分支与 worktree 已清理；`pnpm test` 为 254 项通过。

## 后续复跑（2027-01-02，v0.2.0 发布后新基线）

v0.2.0 正式发布（`3580ef3…`）并把 M3-6 脚本基线更新为 `v0.1.0/v0.1.1/v0.2.0`、候选版本 `0.2.1-m36.1` 后再次运行 `node tests-e2e/m3-6/run.mjs --out /tmp/smn-m3-6-v020.json`（隔离 profile `next-m36` + Chromium，证据生成于 `2027-01-02T05:23:44Z`–`2027-01-02T05:26:05Z`）：**23/23 检查通过**，0 pageerror、0 console error。Stage 1 用真实 GitHub latest.json 验证 v0.1.0 一键升级到 **v0.2.0**（profile 依赖 `#3580ef3…`，旧目标/任务保留）；Stage 2 安装当前 main `0c7d238…`（版本 0.2.0，项目 `project_3aedca7954eb49f6940c`）；Stage 3 候选版本 `0.2.1-m36.1`（临时 commit `97283b42…`）在关闭 hmr 的 profile 中由真实面板一键升级返回 `restart-required`，重启 DSH 后生效；Stage 4 回滚到公开 v0.1.1（`/projects` 404、核心记录保留）；Stage 5 重装当前 main 恢复；Stage 6 确认 Release/tag 为 `v0.1.0/v0.1.1/v0.2.0`、候选 tag 不存在、既有 Release 工作流跳过、生产 profile 未被本演练改动、临时候选分支与 worktree 已清理。该轮 `pnpm test` 为 254 项通过；公开 Release 仍为 v0.1.0/v0.1.1/v0.2.0。
