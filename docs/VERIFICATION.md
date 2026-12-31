# 首版验证记录

验证环境：DSH `0.4.0-alpha.1`，2026-12-31（UTC）。验证使用隔离的 `DSH_HOME` 和临时 profile，不修改生产 profile 中的旧会话矩阵插件，也不使用生产数据。

## 发布与自动流水线

| 版本 | Commit | GitHub Actions | Release |
|---|---|---|---|
| v0.1.0 | `3d0322f7ca950b453f037090f84697bf49ebb413` | 运行 `52986694230`，成功 | `v0.1.0` |
| v0.1.1 | `b595db8a80981c7fe5c4c2a88912f752a4d7d41b` | 运行 `52986921427`，成功 | `v0.1.1`（Latest） |

两次推送均由 `.github/workflows/release.yml` 自动创建 Release，并上传包含版本与完整 commit 的 `latest.json`。已读取 v0.1.1 的 Release 资产确认其中 commit 与 `package.json` 对应。

## 安装与升级

1. 使用固定 commit 的 GitHub 地址安装 v0.1.0：`github:ctomall/dsh-session-matrix-next#3d0322f7ca950b453f037090f84697bf49ebb413`。在隔离 profile `next-e2e` 与 `next-ui` 中安装成功。
2. 生产 profile 也通过 DSH `plugin_manager` 以同样方式安装了 v0.1.0；`list_bundles` 显示其 `source` 为上述固定 commit，状态为启用。
3. 在 v0.1.0 的运行实例中，`GET /session-matrix-next/api/update` 返回 `currentVersion: 0.1.0`、`latest.version: 0.1.1`、`available: true`、`updateSupported: true`。
4. 调用 `POST /session-matrix-next/api/update/apply` 后，通过 DSH `pluginManager.updateBundle` 将隔离 profile 从 v0.1.0 升级到 v0.1.1；热重载后插件 API 恢复并报告版本 `0.1.1`。
5. 在真实 Chromium 中打开隔离 profile 的 DSH Web 页面：面板显示“GitHub 上有新版本 v0.1.1”；点击“一键升级”后显示“正在升级到 v0.1.1…”；热重载完成后面板显示 `v0.1.1`，无页面错误或控制台错误。最后重新检查，显示“已是最新版本”。

截图：

- [目标/任务与已是最新版本](plugin-panel.png)
- [发现 v0.1.1 并等待一键升级](plugin-panel-update.png)
- [一键升级完成后的 v0.1.1](plugin-panel-after-update.png)

## 功能与权限

- 目标创建、任务创建、任务状态切换均在隔离实例中通过 API 与真实页面完成。
- 未认证访问 `/session-matrix-next/api/bootstrap` 返回 401；owner 登录后可正常读写。
- 浏览器测试通过 DSH 自身的侧栏入口打开面板，目标、任务与更新横幅均正常渲染。

## 检查

本地 `pnpm run check` 与 `pnpm test` 通过；共 7 项单元测试，覆盖聚合状态写入、输入校验、孤立数据清理、并发串行写入、版本比较、GitHub 清单更新与不支持更新时的拒绝。

## 已知限制

- 中文首版只包含目标、任务与状态/进度，不含成员会话、自动分派、评审、门禁、任务树或项目作用域。
- 安装来源必须固定完整 commit；未固定 commit 的安装可运行，但 DSH 不允许将其一键升级，插件会明确提示。
- 更新为手动确认，不会自动升级；Git 安装替换失败时由 DSH `pluginManager` 负责回滚。
- 生产 profile 的 Web 入口需要认证，未在该入口做浏览器点击验收；浏览器验收在隔离 profile 中完整完成。
- DSH 当前为 alpha 版本，后续插件 API 或更新规范可能变化。
