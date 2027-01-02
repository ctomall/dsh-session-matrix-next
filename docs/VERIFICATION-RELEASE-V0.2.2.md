# v0.2.2 Release 与生产 profile OTA 验证记录

验证时间：2027-01-02（Asia/Shanghai，UTC+8）。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 发布结果

- 功能提交：`ecad1d5ce78bc79ae745a72953b2b4457bb3888b`（`Add composer quick-create task entry; verify in real DSH`），公开 Release 仍为 v0.2.1（工作流成功跳过）。
- owner 在本会话中明确授权发布 v0.2.2 并更新生产 profile 后，`package.json` 提升到 **0.2.2**，发布 commit 为 **`5f5d744d4281e0f84ce7ad5a96efdb79c8045383`**（`Release v0.2.2`），基于 `ecad1d5`。
- push `main` 后 `Publish update manifest` 工作流 run `53261251207` 完成且结论为 **success**；工作流创建公开 Release `v0.2.2`（Latest，`publishedAt=2027-01-02T06:38:56Z`），tag 指向 `5f5d744…`。
- `https://github.com/ctomall/dsh-session-matrix-next/releases/latest/download/latest.json` 返回：

```json
{
  "name": "dsh-session-matrix-next",
  "version": "0.2.2",
  "commit": "5f5d744d4281e0f84ce7ad5a96efdb79c8045383",
  "publishedAt": "2027-01-02T06:38:54Z"
}
```

- Release 页面：`https://github.com/ctomall/dsh-session-matrix-next/releases/tag/v0.2.2`。公开 Releases/tags 现为 `v0.1.0`、`v0.1.1`、`v0.2.0`、`v0.2.1`、`v0.2.2`。

## 生产 profile OTA

更新前生产 profile `/data/.dsh/profiles/web/package.json` 的依赖为 `github:ctomall/dsh-session-matrix-next#13c033c79ccd609124e75a1a412e257732474713`（v0.2.1），sha256 `394b9f3b0a053d1f9e188e9ca0af9a9c547cf8941b187b9d496565be549934fa`，mtime `2027-01-02 13:52:26 +0800`。

通过生产面板的真实更新接口执行 OTA（与“一键升级”使用同一后端路径，不直接编辑 profile）：

1. `GET /session-matrix-next/api/update?force=1` 在 v0.2.2 刚发布后的首次检查短暂返回旧的 `latest=0.2.1`，此时 `POST /update/apply` 返回 HTTP 409 `upgrade_not_available`；未做任何强制写入。
2. 随后更新检查返回 `currentVersion=0.2.1`、`latest.version=0.2.2`、`latest.commit=5f5d744…`、`available=true`、`updateSupported=true`；再次调用 `POST /session-matrix-next/api/update/apply` 返回 `ok: true`。
3. 插件替换期间（依赖由插件管理器临时移除、`pnpm-native add …#5f5d744…` 安装）面板路由短暂返回 404；约 26 秒后 `/update?force=1` 与 `/bootstrap` 均返回 `version=0.2.2`。
4. 安装完成后 `/update?force=1` 返回 `currentVersion=0.2.2`、`available=false`、`updateSupported=true`；`/bootstrap` 返回 `version=0.2.2`。
5. 生产 profile 依赖更新为 `github:ctomall/dsh-session-matrix-next#5f5d744d4281e0f84ce7ad5a96efdb79c8045383`，sha256 `3b71cddd5acca31e792d9a11cad631aaa3cd844dbbd84e6b7fa76f92bc8f2fc3`，mtime `2027-01-02 14:45:31 +0800`。
6. 生产 DSH 进程 PID `1345433` 未重启；HMR 使新版本直接生效。生产 profile 的 `dsh.profile.bundles` 仍包含 `dsh-session-matrix-next`。

操作观察：刚创建的 Release 在 GitHub 最新版解析/插件更新检查中存在传播延迟，首次检查可能仍返回上一版本；应等检查结果显示新版本可用后再点击升级（或重试）。这不是 v0.2.2 功能错误。

## 生产界面验证

在生产绑定 `主控` 席位的真实会话中（项目运行中，会话正在执行中；该会话当时处于侧栏“未分组”分组并需要展开）验证：

- 输入区工具行出现“创建任务”按钮，`data-smn-quick-create-trigger` 数量为 1，`aria-label`/文案为“创建任务”，`title` 为“用当前输入创建会话矩阵任务”。
- 点击按钮后输入框上方打开快速创建面板；面板读取到当前项目和目标、执行角色列表（`不限角色`、`backend`、`frontend`、`qa`、`member`），当前输入为空时任务标题为空，“创建任务”按钮禁用。
- 验证过程中**未提交新任务**、未发送消息、未改动生产会话输入框，只打开并关闭面板；面板关闭后 DOM 中不再存在面板。
- 0 pageerror。生产浏览器控制台仍有与本次功能无关的已有连接/资源错误（浏览器遥测 WebSocket 403 与一个 404 资源）；隔离 e2e 中为 0 console error。

## 证据与相关记录

- 隔离真实 DSH e2e：`tests-e2e/quick-create/run.mjs` **14/14**；证据 [quick-create-evidence.json](../tests-e2e/quick-create/evidence/quick-create-evidence.json)；详细记录见 [VERIFICATION-QUICK-CREATE.md](VERIFICATION-QUICK-CREATE.md)。
- 发布前回归：`pnpm test` **254 项通过**；`pnpm run check` 通过。
- 发布工作流：run `53261251207`；生产 profile：`/data/.dsh/profiles/web/package.json`（更新后 sha256 `3b71cddd…`）。
- M3-6 升级/回滚演练的脚本基线仍为 v0.2.0（候选 `0.2.1-m36.1`），v0.2.1/v0.2.2 未重跑 M3-6；其最近证据仍为 v0.2.0 发布后 23/23。本次发布未单独备份生产 profile；如需回退，按 [RELEASE.md](RELEASE.md) 重新安装 v0.2.1 固定 commit `13c033c…`。
- 生产截图未写入公开仓库，以避免包含项目/会话业务内容；生产证据以上述接口、profile 和界面检查记录为准。
