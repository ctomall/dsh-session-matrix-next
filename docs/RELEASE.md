# 发布、升级与回滚手册（M3-6）

本手册记录 `dsh-session-matrix-next` 的公开 Release 发布流程、固定 commit 升级/回滚流程，以及在**不创建 Release** 时如何演练候选版本。M3-6 的历史演练遵守“不创建新 Release、不改动生产 profile”的约束，发布部分为 dry-run；任务 16 已获明确授权，正式发布 **v0.2.0**（发布 commit `3580ef3…`）并将生产 profile 通过真实 OTA 更新到该 commit，随后发布 v0.2.1（`13c033c…`）修复页面布局、v0.2.2（`5f5d744…`）新增会话输入区快速创建任务、v0.2.3（`e4c5bcd…`）修复成员会话工作区与角色预设、v0.2.4（`9c9569e…`）新增项目约束文件读取/在线编辑与内置角色中文显示、v0.2.5（`f915bc1…`）重构“策略与自动化”设置页排版、v0.2.6（`36421a7…`）将角色 ID 与能力改为中文显示/输入，公开最新版本现为 **v0.2.6**（见 [VERIFICATION-RELEASE-V0.2.2.md](VERIFICATION-RELEASE-V0.2.2.md)、[VERIFICATION-RELEASE-V0.2.3.md](VERIFICATION-RELEASE-V0.2.3.md)、[VERIFICATION-RELEASE-V0.2.4.md](VERIFICATION-RELEASE-V0.2.4.md)、[VERIFICATION-RELEASE-V0.2.5.md](VERIFICATION-RELEASE-V0.2.5.md)、[VERIFICATION-RELEASE-V0.2.6.md](VERIFICATION-RELEASE-V0.2.6.md)；历史见 [VERIFICATION-RELEASE-V0.2.0.md](VERIFICATION-RELEASE-V0.2.0.md)、[VERIFICATION-UI-SCROLL-V0.2.1.md](VERIFICATION-UI-SCROLL-V0.2.1.md)）。

## 1. 版本与更新机制

- 公开版本由仓库 `package.json` 的 `version` 与 `.github/workflows/release.yml` 共同决定：推送到 `main`（或手动 `workflow_dispatch`）时，工作流读取版本，检查 `v<version>` Release 是否已存在；不存在则生成 `dist/latest.json` 并执行 `gh release create v<version> --target <main commit> --title v<version> ... dist/latest.json`；已存在则输出 `Release v<version> already exists; nothing to publish.` 并跳过。
- 更新清单 `latest.json` 字段为 `name`、`version`、`commit`、`publishedAt`；`commit` 是 40 位完整 Git commit。
- 插件面板检查 `releases/latest/download/latest.json`；仅当清单版本高于当前安装版本且当前安装为固定 commit 的 Git 来源时，才提供“一键升级”。升级由 DSH `pluginManager.updateBundle` 安装清单中的固定 commit；不会自动升级。
- 第一次安装也必须固定 commit：

```sh
dsh plugin --profile <profile> add \
  'github:ctomall/dsh-session-matrix-next#<完整40位commit>'
```

## 2. 正式发布（获得授权时才执行）

> 以下步骤会创建公开 GitHub Release。M3-6 历史演练**没有**执行本节；任务 16 在 owner 明确授权后按本节发布了 v0.2.0。执行前必须确认用户明确授权发布。不要在不准备发布时把更高的 `package.json` 版本推送到 `main`，否则工作流会自动创建 Release。

1. **准备版本**：确认功能、文档与验证记录已提交；将 `package.json` 的 `version` 提升到高于当前最新 Release 的版本（例如 v0.1.2），同步 `CHANGELOG.md`、`README.md`、`docs/ROADMAP.md` 与相关验证文档。
2. **本地验证**：运行 `pnpm test`、`pnpm run check` 与对应里程碑的真实 DSH 演练；记录通过项与限制。使用隔离 `DSH_HOME`/profile，不修改生产 profile。
3. **推送并等待工作流**：把版本提交推送到 `main`，观察 `Publish update manifest` 工作流完成。
4. **核对 Release**：

```sh
gh release view v<version> --repo ctomall/dsh-session-matrix-next \
  --json tagName,targetCommitish,isDraft,isPrerelease,url,assets
gh release download v<version> --repo ctomall/dsh-session-matrix-next \
  --pattern latest.json --dir /tmp/smn-release-check
```

   确认 Release 非 draft/非 prerelease，`latest.json` 的 `version` 等于 `package.json` 版本，`commit` 等于该版本在 `main` 上的完整 commit；若已存在同名 Release，工作流不会重发或覆盖资产。
5. **真实安装/升级回归**：在隔离 profile 用固定 commit 安装上一公开版本并打开插件，确认真实 GitHub 清单发现新版本、“一键升级”成功、profile 依赖更新为新 commit、目标/任务与项目数据保留；再核对最新 `latest.json` 与 Release 一致。
6. **发布后**：确认生产 profile（如适用且获批）才手动安装/升级；本仓库流程不自动改动任何用户 profile。

## 3. 升级（用户侧）

1. 在 DSH 左侧栏打开「会话矩阵 Next」；面板检查最新 `latest.json`。
2. 若显示“GitHub 上有新版本 vX”，点击“一键升级”；升级由 DSH 插件管理器执行，结果可能为 `applied`（HMR 生效，刷新页面）或 `restart-required`（重启 DSH 后生效）。M3-6 已验证公开 v0.1.0→v0.1.1 的 `applied` 路径；任务 15 在关闭 `hmr` 插件的隔离 profile 中验证了候选升级的 `restart-required` 路径（重启后新版本、项目/目标与数据保持），见 [VERIFICATION-REAL-DSH-GAPS.md](VERIFICATION-REAL-DSH-GAPS.md)。
3. 核对：面板版本、profile 的 `dependencies["dsh-session-matrix-next"]` 固定 commit、目标/任务与项目数据、`/core/diagnostics` 的 `dataVersion.mode` 与聚合版本。
4. 更早的 v0.1.0/v0.1.1 面板没有 M3 的 `/projects` 与核心项目数据；只能看到旧“目标与任务”。升级到当前 `main` 后首次启动会按 M3-4 流程处理核心数据版本。

## 4. 插件版本回滚

适用于“新版本插件本身有问题，需要回到上一发布版本”的情况；与 M3-4 的 `data.rollback` 数据版本回滚不同。

1. 停止 DSH（或确认当前无在途重要运行），保留 `DSH_HOME` 原样，不要删除存储文件。
2. 将 profile 重新固定到上一公开版本的完整 commit：

```sh
dsh plugin --profile <profile> add \
  'github:ctomall/dsh-session-matrix-next#<上一发布commit>'
```

3. 启动 DSH，核对版本、旧目标/任务、profile 依赖和插件路由。旧版本不会识别当前核心项目数据；这些数据文件应保持在原处，不能以“清理”为由删除。
4. 若回滚后还需要回到新版本，重新安装新版本固定 commit 并核对项目、聚合数据版本、会话目录、异常与运行；新版本会重新读取/迁移它能处理的数据。
5. 回滚的验证基线见 [VERIFICATION-M3-6.md](VERIFICATION-M3-6.md)：v0.1.1 回滚后旧目标/任务保留，核心 `project/<id>` 记录未删除，当前 main 重装后项目与目标恢复。若需要恢复数据版本本身（如迁移后回滚到 v2 数据），按 [DATA-VERSIONING.md](DATA-VERSIONING.md) 使用 `data.rollback` 或 `DSH_HOME` 备份恢复；两者不要混用。

## 5. 不创建 Release 的候选版本演练

当用户明确禁止创建新 Release，或需要在发布前演练升级/回滚时，使用 [tests-e2e/m3-6/run.mjs](../tests-e2e/m3-6/run.mjs) 的流程：

1. 从当前 `main` 创建临时 worktree/分支，**只修改 `package.json` 的版本**为临时预发布版本并提交；推送到临时分支（不要推送 `main`，不要打 tag）。
2. 用本地 HTTP 服务提供临时 `latest.json`，`version` 为临时版本、`commit` 为临时分支 commit、`publishedAt` 为当前 UTC 时间。
3. 启动隔离 profile 的 DSH 时设置 `SESSION_MATRIX_NEXT_UPDATE_URL=http://127.0.0.1:<port>/latest.json`；这是产品已有的测试入口，`UpdateManager` 仍调用真实的 `pluginManager.updateBundle` 安装临时 commit。
4. 在面板点击“一键升级”，核对版本、profile 依赖、数据保留与页面错误；随后安装上一公开版本固定 commit 做回滚检查，再重装当前 `main` 固定 commit 做恢复检查。
5. 演练结束后删除临时远端分支与 worktree，删除本地临时目录；确认公开 Release、tag、生产 profile、工作区与演练前一致。
6. **不要调用 `gh release create`**；本地清单不是公开 Release 资产，演练记录中应明确“发布为 dry-run”。

## 6. 发布前只读检查与故障处理

- 发布前可只读确认：`gh release list`、`git ls-remote --tags origin`、`gh release view v<version>`；若版本已存在，工作流会跳过 Release 创建，但不会自动把 `package.json` 降回去。
- 若工作流失败：先检查失败日志与 GitHub 权限，不要用另一个版本号绕过坏状态；确认失败发生在 `gh release create` 之前还是之后，避免重复创建同名 Release。
- 若候选演练失败：保留日志与证据，确认临时分支已删除、生产 profile 未被改动；修复脚本后重跑，不要把临时 commit 作为可安装版本记录到文档。
- 发布后更新 `README.md`、`CHANGELOG.md`、`docs/ROADMAP.md` 的当前版本/进度与本文档的“最新 Release”；不要声称未实际执行的发布步骤已经完成。

## 7. 限制

- 本手册与 M3-6 演练不覆盖多 Host、多租户、蓝绿部署或自动回滚；升级/回滚以单个 Host 的 DSH profile 与 `DSH_HOME` 为单位。
- GitHub 工作流只创建 Release 与 `latest.json`；它不会在用户 DSH 中自动安装、自动升级或重启。
- 插件无法替旧版本补齐其没有的路由或数据理解能力；回滚后某些新页面/项目数据对旧版本不可见是预期行为，应保留数据并重新安装新版本恢复。
- M3-6 演练的候选分支 commit 已删除，不可作为发布版本安装；发布仍需通过正式的版本提交流程获得授权后执行。
