# v0.2.5 发布与生产 OTA 验证记录

## 发布

- 版本：`0.2.5`
- 发布 commit：`f915bc1cee55054327f7fecf8d0e5141cdc37bd3`
- GitHub 发布工作流：run `53279289999` success
- 公开 Release：`v0.2.5`（Latest）
- `latest.json`：`version=0.2.5`、`commit=f915bc1…`、`publishedAt=2027-01-02T09:36:18Z`
- 本版本内容：“策略与自动化”设置页排版重构（调度策略四行分组、预算席位用量表、角色目录两列卡片）。

## 功能验证摘要

- `pnpm test` **277 项通过**，`pnpm run check` 通过。
- 新增 `tests-e2e/strategy-layout/run.mjs` **16/16**（隔离真实 DSH + Chromium，1440 / 768 / 640 / 390 与 1440 暗色主题，无横向溢出，0 pageerror、0 console error）。
- 回归通过：原型对齐 **81/81**、快速创建 **14/14**、约束文件 **14/14**。
- 页面高度与断点数据见 [VERIFICATION-STRATEGY-LAYOUT.md](VERIFICATION-STRATEGY-LAYOUT.md)。

## 生产 OTA

- 通过本机已运行的生产 Host 认证入口（不记录 launch token/cookie）调用面板 `/session-matrix-next/api/update?force=1` 与 `/session-matrix-next/api/update/apply`。
- 更新前：插件版本 `0.2.4`，最新 `0.2.5`，`available=true`，`updateSupported=true`，生产 profile 依赖 `github:ctomall/dsh-session-matrix-next#9c9569e32586fa0ba9b2f08da55552fa670980bf`（v0.2.4），sha256 `8bc28668e37f6d4fa8d8fad2239269d71c77555203decad655f948b6c791a042`。
- `apply` 返回 HTTP 200；重载期间短暂出现 404（尝试 2–5），随后在尝试 6 恢复到插件版本 `0.2.5`、核心 bootstrap 版本 `0.2.5`、`available=false`、最新版本与 commit 分别为 `0.2.5` / `f915bc1…`，`inFlight=null`。
- 生产 profile 依赖更新为 `github:ctomall/dsh-session-matrix-next#f915bc1cee55054327f7fecf8d0e5141cdc37bd3`，sha256 `b134c24e8d8637547e48f75a0b772c08e25a4cb516094be27222ca29ddba2a71`，mtime `2027-01-02T09:37:18.858Z`。
- 生产 DSH PID `2420785` 在 OTA 过程中未重启；HMR 直接应用新版本。

## 生产 UI 验证（只读）

- 生产页面版本显示 `会话矩阵 Next v0.2.5`。
- 设置 → 策略与自动化：
  - 调度策略为 4 行，列结构 `[2,2,2,1]`；最后一行“会话与成员”宽度与所在行一致（842 / 842），不再出现半列空白。
  - 预算用量表存在，列头 4 个，按席位分行展示。
  - 角色目录 6 张卡片为两列；内置角色中文名称正常；移除按钮保持窄按钮，不拉满卡片。
  - 1440 宽根滚动高度约 **3117px**（重构前生产只读测量约 3441–3453px）；无横向溢出。
- 项目规约：来源行显示“约束来源 AGENTS.md / 尚未配置约束块；保存约束时会写入”，约束条目 0、聚合约束 0；服务端 `constraintsFile.status=block_missing`，`exists=true`、`hasBlock=false`、`readOnly=false`；生产项目 `AGENTS.md` 字节数 11230、sha256 `959fdbf0…` 未变。
- 生产验证未发送消息、未创建任务/工作项、未改动约束文件或生产业务数据；生产截图未写入仓库。
- 页面 `pageerror` 0 项、插件相关 console error 0 项。Host 自身的 `/__remote/lan-status` 404 与 inspector WebSocket 403（共 7 条 console 记录）为既有宿主问题，与插件无关，单独记录。

## 回滚与限制

- 上一公开 Release 为 v0.2.4，固定 commit `9c9569e32586fa0ba9b2f08da55552fa670980bf`；生产 profile 未单独制作备份，回滚按 [RELEASE.md](RELEASE.md) 与 [OPERATIONS.md](OPERATIONS.md) 的固定 commit 重装/回退流程处理。
- 本版本仅调整排版、信息层级与说明文案，未新增功能；全部字段、按钮、`aria-label`、内部角色 ID、API 与提交 payload 保持不变。
- 生产项目现有 `AGENTS.md` 是自然语言开发约束，不含 `session-matrix:constraints` 受管块；因此“项目规约”仍为空，插件未自动插入或改写。角色目录仍只内置角色显示中文，自定义角色继续显示其 ID。
