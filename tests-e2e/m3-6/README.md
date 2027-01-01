# M3-6 发布/回滚演练脚本

`run.mjs` 在隔离 `DSH_HOME` 与隔离 profile `next-m36` 中，用真实 DSH 和真实 Chromium 演练固定 commit 安装、公开 Release 一键升级、临时候选版本升级、回滚到公开版本、重装当前 `main`，以及不创建 Release 的发布 dry-run。

## 运行

```sh
pnpm run test:e2e:m3-6
# 或
node tests-e2e/m3-6/run.mjs --out tests-e2e/m3-6/evidence/m3-6-release-rollback-evidence.json
```

常用参数：

- `--keep`：保留临时 `DSH_HOME`、日志和截图目录，便于排查；默认成功后删除；
- `--skip-ui`：不启动浏览器，只用 Owner API 验证升级/回滚链路（本轮 API 试跑也是 22/22，但最终证据与截图使用完整 UI 运行）。

## 依赖与影响

- DSH 可执行文件默认 `/data/dsh/bin/dsh`，可用 `DSH_BIN` 覆盖；
- Playwright 模块来自 `/data/.dsh/profiles/web/node_modules/`，Chromium 默认 `/home/llama/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome`，可用 `SMN_M36_PLAYWRIGHT_BASE`、`PLAYWRIGHT_CHROMIUM` 覆盖；
- 需要访问 GitHub（安装固定 commit、读取真实 `latest.json`、查询 Release/工作流日志）；
- `gh` 只需只读权限（`release list/view`、`run list/view`）；脚本**不会**调用 `gh release create`；
- 需要向 `origin` 推送并删除临时分支 `m36-release-candidate`；脚本在成功或失败时都会尽力删除远端分支与本地 worktree；
- 只读生产 profile `/data/.dsh/profiles/web/package.json` 的 sha256 做前后比对，不修改生产 profile，也不写入生产 `DSH_HOME`；测试数据只进入临时目录；
- 不调用模型，不创建真实 DSH 会话；项目与目标通过 Owner API 写入；
- 演练用的本地 `latest.json` 会被复制到 `evidence/latest.json`；候选 commit 与分支在清理后不再存在。

## 脚本执行的阶段

1. 记录演练前 Release/tag 基线、当前 `main`、临时 DSH_HOME/profile 与生产 profile 哈希；
2. 固定 commit 安装 v0.1.0，读取真实 GitHub 清单，创建旧目标/任务，点击“一键升级”到 v0.1.1；
3. 固定 commit 安装当前 `main`，验证四页签界面、`/projects`、诊断数据版本 v3 与旧数据，创建项目 `M3-6 回滚保留项目` 和目标 `M3-6 回滚保留目标`；
4. 从当前 `main` 建临时分支，仅提升 `package.json` 版本到 `0.1.2-m36.1` 并推送；用本地清单 + `SESSION_MATRIX_NEXT_UPDATE_URL` 启动 DSH，点击“一键升级”到候选 commit；
5. 固定 commit 安装公开 v0.1.1 做回滚，验证旧数据保留、旧插件无 `/projects`、核心 `project/<id>` 文件仍在；
6. 重装当前 `main` 固定 commit，验证项目/目标/旧数据/数据版本与真实 GitHub 清单；界面检查在切回项目后进入“目标”页签确认目标保留。
7. 发布 dry-run：候选 Release 不存在、Release/tag 仍只有 v0.1.0/v0.1.1、既有 Release 工作流跳过日志、生产 profile 哈希不变；
8. 删除临时分支、清理 worktree、关闭服务器并写入证据。

## 断言基线

脚本针对当前 M3-6 状态固定断言：公开 Release/tag 为 `v0.1.0`、`v0.1.1`，当前 `main` 版本为 `0.1.1`，候选版本为 `0.1.2-m36.1`。将来真正发布新版本或提升 `package.json` 版本后，需要同步更新脚本中的版本与发布检查预期。

证据文件：`evidence/m3-6-release-rollback-evidence.json`；dry-run 清单：`evidence/latest.json`。验证记录见 [docs/VERIFICATION-M3-6.md](../../docs/VERIFICATION-M3-6.md)，发布/回滚手册见 [docs/RELEASE.md](../../docs/RELEASE.md)。
