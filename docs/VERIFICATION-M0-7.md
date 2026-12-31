# M0-7 插件生命周期与真实 DSH 集成验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`。  
验证范围：GitHub 固定 commit 安装、真实 DSH 加载、最小 Owner 集成、进程重启、插件禁用/启用、一键热更新、卸载。

## 环境与边界

- 隔离 `DSH_HOME=/tmp/smn-m07-home`，自定义 web profile `next-m07` 从内置 `web` 模板创建。
- 初始安装来源为 GitHub 固定 commit：

```text
dsh plugin --profile next-m07 add \
  'github:ctomall/dsh-session-matrix-next#68738c6539e55686bf8f91e386ac117248848f67'
```

- 浏览器使用真实 Chromium（Playwright）。测试 profile 与生产 profile 相互隔离；验证过程中没有改动生产 profile 的插件代码与数据。
- 本轮没有创建 public Release，`package.json` 版本仍为 `0.1.1`。热更新测试使用一个临时测试分支提交与本地更新清单，详见下文。

## 1. 安装与加载

- profile 的依赖保存为固定 commit 的 GitHub 来源，`dsh.profile.bundles` 包含 `dsh-session-matrix-next`。
- 真实 DSH 启动后，侧栏出现“会话矩阵 Next”，主面板加载“工作台”；`GET /session-matrix-next/api/core/bootstrap` 返回 200。
- 插件管理器详情显示：版本 `0.1.1`、代码来源为 `github:ctomall/dsh-session-matrix-next#68738c65...`、状态“运行中”。
- 由于当时最新 GitHub Release 仍为 v0.1.1，面板更新横幅显示“已是最新版本”。

## 2. 真实 DSH 最小集成

通过 owner API（与工作台按钮相同的 `core` 路由）完成：

1. 从 DSH `sessionController.list` 读取顶层会话；
2. 绑定会话为执行席（角色 backend）；
3. 创建目标与带验收标准的工作项；
4. 分派工作项给席位。

结果：

- 实时 revision 5；
- 事件序号 `[1, 2, 3, 4, 5]`；
- 工作项 `assigned`，运行 `queued`；
- Outbox 队列有 1 条 pending 的 `run.deliver`；
- DSH 真实存储文件 `/tmp/smn-m07-home/storages/dsh_session_matrix_next_core.json` 存在，`commitSeq` 与 `lastSeq` 均为 5，事件与 operation 回执各 5 条。

页面加载后显示“已分派 1”的状态轨与工作项卡片。

## 3. DSH 进程重启

- 停止 DSH Host 进程后，用同一 `DSH_HOME` 与 profile 重新启动。
- 重新打开真实 DSH 页面后，插件仍从配置的 GitHub commit 加载，API 返回 `version: 0.1.1`、`revision: 5`。
- 工作项仍为 `assigned`、运行仍为 `queued`、Outbox 仍为 1 条；页面工作项状态轨仍显示已分派 1。

## 4. 禁用 / 启用（同版本热重载）

在 DSH 插件管理器详情中切换角色的 switch（无障碍标签为“启用 会话矩阵 Next”）：

| 状态 | 侧栏插件入口 | `/core/bootstrap` | 插件管理器 switch |
|---|---|---|---|
| 启用 | 1 个 | 200，v0.1.1，revision 5 | checked=true，文本“停用插件” |
| 禁用 | 0 个 | 404，空响应体 | checked=false，文本“启用插件” |
| 再次启用 | 1 个 | 200，v0.1.1，revision 5，数据完整 | checked=true |

禁用后，插件的 Web 路由和客户端 slot 被移除；再次启用时同一核心存储域成功重开，没有出现 `already-open`，数据保持。说明 `ctx.effect` 的资源释放路径在本次真实 DSH 热重载中生效。

测试过程中唯一一条浏览器控制台错误是测试脚本主动请求已被移除的 `/core/bootstrap` 得到的 404。

## 5. 一键热更新

由于本轮不发布新版本，验证使用临时测试目标：

- 从 main `68738c6` 创建临时分支 `m07-hot-update-target`，只把 `package.json.version` 改为 `0.1.2-m07.1`，提交 `f879f4c7ee544afa2c2c617d3333b8f5bcf5c4b7`；验证后删除该远端分支。
- 通过代码已有的 `SESSION_MATRIX_NEXT_UPDATE_URL` 测试入口，把更新清单指向本地 HTTP 服务；清单声明版本 `0.1.2-m07.1` 与上述完整 commit。
- 使用同一隔离 profile 重启 DSH 后，面板显示“GitHub 上有新版本 v0.1.2-m07.1”，点击“一键升级”。

真实更新过程：

- 点击后旧插件被插件管理器移除，`/session-matrix-next/api/core/bootstrap` 在替换窗口短暂返回 404；
- DSH 重新安装目标 Git commit，HMR 加载新版本，未重启 DSH Host；
- 更新后 API 返回 `version: 0.1.2-m07.1`、`revision: 5`，工作项仍 `assigned`、运行仍 `queued`、Outbox 仍 1 条；
- profile 依赖更新为 `github:ctomall/dsh-session-matrix-next#f879f4c7...`；
- 刷新页面后版本标识为 `v0.1.2-m07.1`，侧栏入口仍只有 1 个，核心存储域成功重开并保留数据；
- 插件管理器读取的是真实 GitHub commit 的 `git+https` 安装规格，走的是 `UpdateManager` → `pluginManager.updateBundle` → HMR 的产品路径，仅更新清单 URL 被测试入口替换。

替换窗口内浏览器控制台的 5 条 `Failed to load resource` 均发生在插件路由短暂消失期间，其中包含测试脚本每秒对旧路由的轮询；这些不是更新完成后 UI 的错误。

## 6. 卸载

在插件管理器详情中通过“更多 → 卸载 → 确认”执行卸载：

- “已安装”列表中的插件入口消失；侧栏插件入口数量为 0；
- `/core/bootstrap` 返回 404；
- profile 的 `package.json` 不再包含 `dsh-session-matrix-next` 依赖；
- `node_modules` 中的插件包被移除；
- 测试用本地更新清单服务与临时测试分支已清理。

`dsh_session_matrix_next_core.json` 数据文件被有意保留，`commitSeq` 仍为 5。卸载移除的是运行资源与插件包，不静默删除 owner 的项目数据；重新安装后的读取验证见下节。

## 7. 重新安装与展示元数据

卸载后，把包含 M0-7 展示元数据更新的工作区通过本地 `link:` 重新安装到同一隔离 profile：

- 插件重新加载，侧栏入口恢复，工作台页面可打开；
- API 返回 `version: 0.1.1`、`revision: 5`，工作项仍为 `assigned`、运行仍为 `queued`、Outbox 仍为 1 条，证明卸载没有留下阻塞重装的运行残留，核心项目数据可重新读取；
- 插件管理器详情显示更新后的中文描述“在 DSH 内管理目标、工作项、会话席位与运行，并检查 GitHub 新版本。”，版本仍为 `0.1.1`，代码来源为本地 `link:` 路径。

## 检查

```text
pnpm test       # 43 项通过，0 失败
pnpm run check  # 通过
```

## 限制

- 本轮没有对真实 DSH 进程执行存储写入中段的 `SIGKILL`；进程级崩溃注入在 M0-6 用相同原子写入形态的测试存储完成。
- 给会话自动投递、回执与外部副作用核对仍属 M1。
- 未创建 public Release；生产 profile 仍停留在 v0.1.0，最新公开 Release 仍为 v0.1.1。
- 热更新测试目标版本为临时预发布版本，不是公开版本；该测试分支已删除。
