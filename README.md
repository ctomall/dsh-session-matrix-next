# Session Matrix Next

会话矩阵的新一代插件，首版聚焦**目标/任务设置**和**DSH 内 GitHub 一键更新**。

> 这是独立的新包、新存储域和新主面板入口；不会覆盖已安装的旧会话矩阵插件。

## 功能

- 设置目标：标题、可选说明、创建时间与修改时间。
- 在目标下添加任务。
- 点击任务状态，在「待开始 → 进行中 → 已完成」之间切换；每个目标显示完成进度。
- 在 DSH 面板内检查 GitHub Releases 的新版本，点击“一键升级”后由 DSH `pluginManager` 替换插件。
- 所有目标/任务数据保存在本插件自己的 DSH 存储域，不写入代码仓库或会话日志。

## 安装

在 DSH 的 **Plugins** 页面通过 Git 地址安装，或使用 DSH CLI：

```sh
dsh plugin --profile <profile> add 'github:ctomall/dsh-session-matrix-next'
```

固定版本的安装方式：

```sh
dsh plugin --profile <profile> add 'github:ctomall/dsh-session-matrix-next#<完整 commit SHA>'
```

安装后在左侧栏打开「会话矩阵 Next」。

要求：

- DSH `0.4.0-alpha.1`
- 目标/任务页面由 Host 与 Web Client 两半组成
- 在线升级通过 DSH 的 pluginManager 完成，建议开启 HMR；没有 HMR 时，升级结果会明确提示需要重启 DSH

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
  "version": "0.1.1",
  "commit": "<40 位 commit SHA>",
  "publishedAt": "2026-12-31T00:00:00Z"
}
```

## 当前限制

首版**不包含**自动分派、成员会话编排、任务依赖、评审、门禁、任务树等完整方案功能。它们会在安装/更新链路与目标/任务基础稳定后逐步加入。详见 [docs/DETAIL.md](docs/DETAIL.md)。

## 安全与权限

- 页面 API 仅 owner 可访问；其他身份无法读取或修改目标/任务。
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
