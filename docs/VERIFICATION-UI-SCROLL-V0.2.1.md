# v0.2.1 页面布局修复验证记录（宽屏铺满与内部滚动）

验证时间：2027-01-02（Asia/Shanghai，UTC+8）。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64。

## 问题与根因

用户反馈：生产插件页面“没有平铺也不可以滚动”。在生产面板（`http://192.168.10.57:3080`，Chromium 1440×1000）复现并定位：

- 宿主布局链为 `.pI_x6G_frame`（`height: 100%; overflow: hidden`）→ `.pI_x6G_centerCol`（`overflow: hidden`）→ `.pI_x6G_mainPanel`（`height: 1000px`，`overflow: visible`）→ `.smn-root`。
- 修复前 `.smn-root` 的 `max-width: 1160px`、`height: auto`、`overflow: visible`：在 1920px 宽窗口中只占 1160px（宿主主面板宽约 1640px），宽屏下没有铺满；内容超过宿主高度时被 `centerCol` 的 `overflow: hidden` 裁切，而窗口（`html/body scrollHeight === clientHeight === 1000`）和插件内部都没有可滚动容器。
- 修复前实测：1440×1000 下 `.smn-root` 高 `1011.6px`、宿主主面板高 `1000px`，窗口滚动 `scrollY` 保持 0、无内部可滚动元素；1280×720 下根容器高 `1031px`（裁切 311px）；1366×768 下高 `1012px`（裁切 244px）；1920×1080 下宽 `1160px`。

## 修复

`client.js` 样式调整：

- `.smn-root`：`max-width: none`，宽度占满宿主可用宽度（保留 `width: 100%` 与原有 padding）；
- 新增 `.smn-root:not(.smn-session)`：`height: 100%; overflow-y: auto; overflow-x: hidden`，让主页签页面在宿主固定高度内自行纵向滚动；
- 会话内“工作”视图（`.smn-root.smn-session`）保持原有最大宽度与滚动行为，不受影响。

对应提交：`13c033c79ccd609124e75a1a412e257732474713`（`Fix plugin page width and internal scrolling; release v0.2.1`），基于 `b78c761`。

## 发布与生产 profile OTA

- `v0.2.1` 发布 workflow run `53256055249` success；公开 Release `v0.2.1`（Latest）tag 指向 `13c033c…`，`latest.json` 返回 `version: 0.2.1`、`commit: 13c033c…`、`publishedAt: 2027-01-02T05:46:58Z`；公开 Release 现为 `v0.1.0 / v0.1.1 / v0.2.0 / v0.2.1`。
- 生产 profile `/data/.dsh/profiles/web/package.json` 通过插件管理器完成更新：更新前为 v0.2.0 的 `#3580ef3…`（sha256 `846ec3d0…`），更新后依赖为 `github:ctomall/dsh-session-matrix-next#13c033c79ccd609124e75a1a412e257732474713`，sha256 `394b9f3b0a053d1f9e188e9ca0af9a9c547cf8941b187b9d496565be549934fa`，mtime `2027-01-02 13:52:26 +0800`。更新期间匹配到插件管理器执行 `pnpm-native add git+https://github.com/ctomall/dsh-session-matrix-next.git#13c033c…`，旧依赖暂时移除、面板 API 短暂返回 404；安装完成后 profile 依赖与 bundle 恢复。生产 DSH 进程仍为 PID `1345433`（未重启，HMR 应用到 0.2.1）。
- 更新后重新认证：`/session-matrix-next/api/bootstrap` 返回 `version: 0.2.1`；`/session-matrix-next/api/update?force=1` 返回 `currentVersion: 0.2.1`、`latest.version: 0.2.1`、`available: false`、`updateSupported: true`、`inFlight: null`；面板目标 16/16、revision 72。

## 生产页面验证（v0.2.1，无注入 CSS）

用 Chromium 打开生产面板并点击“会话矩阵 Next”：

| 视口 | 根容器宽 | 根容器高 | scrollHeight / clientHeight | 可滚动 | 滚轮后 scrollTop | pageerror |
|---|---:|---:|---:|---|---:|---|
| 1920×1080 | 1640（铺满主面板） | 1080 | 1080 / 1080 | 无需滚动 | 0 | 0 |
| 1280×720 | 1000 | 720 | 1031 / 720 | 是 | 311 | 0 |

计算样式：`overflow-y: auto`、`max-width: none`。修复前注入同样候选 CSS 的对照结果也一致（1920 宽 1640；1280×720 滚动 311；1366×768 滚动 244）。

截图：

- [1920×1080 页面对照](plugin-v021-1920x1080.png)
- [1280×720 页面（已滚动到底）](plugin-v021-1280x720.png)

## 限制

- 本次仅修复主插件页面的根容器宽度与滚动；会话内“工作”视图保持原布局。
- 宿主主面板的 `centerCol` 仍为 `overflow: hidden`，因此插件内部滚动是适配该宿主结构的方式；若宿主未来改变容器滚动策略，需同步调整。
- 生产环境 HMR 直接生效且未重启 DSH；无 HMR/需重启路径仍由 M3-6 隔离 profile 覆盖。
- 本次发布后的文档/截图提交不改变 `latest.json` 固定的发布 commit `13c033c…`。
- M3-6 发布演练脚本仍以 v0.2.0 为发布基线（其最近一次证据为 v0.2.0 发布后 23/23）；v0.2.1 为布局补丁，本轮未重跑 M3-6，后续正式发布前需更新脚本中的发布基线。
