# Changelog

## v0.1.0

- 初始版本：目标/任务创建、任务状态切换与目标进度。
- 通过 GitHub Releases `latest.json` 检查新版本。
- DSH 内一键升级：调用 `pluginManager.updateBundle` 更新到发布清单中的固定 commit。
- 独立存储域 `dsh_session_matrix_next`，不复用旧会话矩阵的数据。
