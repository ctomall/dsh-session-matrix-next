# v0.2.0 Release 与生产 profile OTA 验证记录

验证时间：2027-01-02（Asia/Shanghai，UTC+8）。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 发布结果

- `package.json` 版本提升到 **0.2.0**，发布 commit 为 `3580ef345bf31d608322381dd38add1ec50d3fb6`（`Release v0.2.0`）。
- push `main` 后，`Publish update manifest` 工作流 run `53253277496` 完成并结论为 **success**。
- 公开 Release 现在为 `v0.1.0`、`v0.1.1`、**`v0.2.0`**（Latest），tag `v0.2.0` 指向 `3580ef345bf31d608322381dd38add1ec50d3fb6`。
- `https://github.com/ctomall/dsh-session-matrix-next/releases/latest/download/latest.json` 返回：
  ```json
  {
    "name": "dsh-session-matrix-next",
    "version": "0.2.0",
    "commit": "3580ef345bf31d608322381dd38add1ec50d3fb6",
    "publishedAt": "2027-01-02T05:18:54Z"
  }
  ```
- Release 页面：`https://github.com/ctomall/dsh-session-matrix-next/releases/tag/v0.2.0`。

## 生产 profile OTA 更新

更新前生产 profile `/data/.dsh/profiles/web/package.json` 的依赖为 `github:ctomall/dsh-session-matrix-next#b595db8a80981c7fe5c4c2a88912f752a4d7d41b`（v0.1.1），sha256 `70c49d91e47bea8bc64bdb631d5f33416656276f8d3eb573cc1caa7446049af8`，mtime `2027-01-02 09:46:41 +0800`。

通过生产面板真实更新接口执行 OTA（不直接编辑 profile）：

1. `GET /session-matrix-next/api/update?force=1` 返回 `currentVersion = 0.1.1`、`latest.version = 0.2.0`、`latest.commit = 3580ef3…`、`available = true`、`updateSupported = true`、`error = null`；
2. `POST /session-matrix-next/api/update/apply` 返回 `ok: true`，启动真实 `pluginManager.updateBundle`；
3. 更新/热重载期间面板路由短暂返回 401/404（插件包被替换、HMR 重载中）；重新认证后：
   - `GET /bootstrap` 返回 `version: 0.2.0`；
   - `GET /update?force=1` 返回 `currentVersion = 0.2.0`、`latest.version = 0.2.0`、`available = false`、`updateSupported = true`、`inFlight = null`、`lastUpdate = null`；
4. 生产 profile `/data/.dsh/profiles/web/package.json` 依赖变为 `github:ctomall/dsh-session-matrix-next#3580ef345bf31d608322381dd38add1ec50d3fb6`，sha256 `846ec3d05fbf51cb1ae9f04ccf982dc95537e0bdc0056e6c706f337fdf530f1e`，mtime `2027-01-02 13:19:40 +0800`；
5. 生产 DSH 进程仍为原进程（PID `1345433`，命令 `dsh --profile web --no-open --host 192.168.10.57 --port 3080 --public-url https://dsh-llama.ila3.top/ ...`），本次 OTA 由 HMR **直接生效**，无需重启 DSH；
6. 更新后在面板把发布任务 16 标记为 `done`：`/bootstrap` 返回目标 `goal_04116b96ea434190ac35` 的 16 个任务全部 `done`、revision **72**；面板版本为 0.2.0。

## 发布范围

- `package.json` 版本 `0.1.1 → 0.2.0`；README 顶部发布进展、安装示例与当前限制段更新；CHANGELOG 增加 v0.2.0 发布条目。
- 发布内容包含 M0–M3 既定范围与后续补齐目标全部 16 项（协调者自动拆解、席位生命周期、依赖/角色目录、SLA 二次升级、claim、会话策略、全部项目工作台、自动引擎小时桶、详情/流程、约束能力、移动端/会话内视图、保留/维护、可观测性/通知、规模/项目生命周期、真实 DSH 验证补齐），以及发布任务 16 本身。
- M3-6 发布/回滚、真实 DSH 缺口脚本、原型对齐、M1-8、M3-2、M3-4、M3-5 回归证据见各验证记录；`pnpm test` 为 254 项通过。v0.2.0 发布后 M3-6 已用新基线（v0.1.0/v0.1.1/v0.2.0、候选 0.2.1-m36.1）复跑 **23/23**（`2027-01-02T05:23:44Z`–`2027-01-02T05:26:05Z`，真实 v0.1.0→v0.2.0 一键升级、关闭 HMR 的 restart-required 候选升级、回滚到 v0.1.1、重装 main 与发布 dry-run）。

## 限制

- 发布工作流的 `release create` 分支这次真实执行了（v0.2.0 为新 tag/Release）；此前 M3-6 中的发布 dry-run 结论是历史记录，不适用于本次发布。
- 生产 profile 通过面板 OTA 更新；HMR 直接生效，未演练“生产环境无 HMR / 需重启”的实际切换（该分支由 M3-6 隔离 profile 验证）。
- 生产 DSH 在重载期间出现短暂 401/404，属于插件替换窗口；未观察到数据丢失，面板版本、任务计数与 revision 均保持/递增。
- 本次未对生产 profile 做独立备份；依赖与 package.json 哈希已记录，回滚可通过重新安装 v0.1.1 固定 commit 执行（见 [RELEASE.md](RELEASE.md)）。
- 发布后的文档/验证证据更新提交不会改变 `latest.json` 固定的发布 commit；后续如需把文档修复纳入可安装包，需另发版本。

## 证据

- Release：`https://github.com/ctomall/dsh-session-matrix-next/releases/tag/v0.2.0`
- 工作流：`https://github.com/ctomall/dsh-session-matrix-next/actions/runs/53253277496`
- 生产 profile（更新后）：`/data/.dsh/profiles/web/package.json`（sha256 `846ec3d0…`）
- 相关验证：[VERIFICATION-M3-6.md](VERIFICATION-M3-6.md)、[VERIFICATION-REAL-DSH-GAPS.md](VERIFICATION-REAL-DSH-GAPS.md)、[VERIFICATION-SCALE-LIFECYCLE.md](VERIFICATION-SCALE-LIFECYCLE.md)；后续 v0.2.1 页面铺满/滚动修复见 [VERIFICATION-UI-SCROLL-V0.2.1.md](VERIFICATION-UI-SCROLL-V0.2.1.md)。
