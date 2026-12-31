# Changelog

## v0.1.1

- 发布更新链路验证版本：从 GitHub 安装 v0.1.0 后，DSH 面板可发现 v0.1.1 Release 并一键升级到清单指定的 commit。
- 版本号由 Host 的包清单读取，升级后刷新页面即可看到新的版本标识。
- 安装文档明确要求固定完整 commit；未固定 commit 的安装不会被 DSH 识别为可一键升级。

## v0.1.0

- 初始版本：目标/任务创建、任务状态切换与目标进度。
- 通过 GitHub Releases `latest.json` 检查新版本。
- DSH 内一键升级：调用 `pluginManager.updateBundle` 更新到发布清单中的固定 commit。
- 独立存储域 `dsh_session_matrix_next`，不复用旧会话矩阵的数据。
