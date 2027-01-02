# v0.2.4 发布与生产 OTA 验证记录

## 发布

- 版本：`0.2.4`
- 发布 commit：`9c9569e32586fa0ba9b2f08da55552fa670980bf`
- GitHub 发布工作流：run `53275883183` success
- 公开 Release：`v0.2.4`（Latest）
- `latest.json`：`version=0.2.4`、`commit=9c9569e…`、`publishedAt=2027-01-02T09:03:56Z`
- 本版本内容：根 `AGENTS.md` 约束块自动读取/在线编辑；内置角色中文显示。

## 功能验证摘要

- `pnpm test` **277 项通过**，`pnpm run check` 通过。
- 新增 `tests-e2e/constraints-file/run.mjs` **14/14**（隔离真实 DSH + Chromium，0 pageerror、0 console error）。
- 快速创建端到端 **14/14**（新增中文角色显示断言），原型对齐 **81/81**（角色目录中文名称覆盖六个内置角色）。
- 回归通过：真实 DSH 缺口 10/10、会话工作区预设 20/20、M1-8 10 个场景 180 项、M3-2 27/27、M3-4 29/29、M3-5 21/21。
- M3-6 发布演练仍失败于其硬编码的公开 Release 基线（期待最新为 v0.2.0，而当前为 v0.2.4），与本次改动无关，未修改该演练。详见 [VERIFICATION-CONSTRAINTS-FILE.md](VERIFICATION-CONSTRAINTS-FILE.md)、[VERIFICATION-ROLE-LABELS.md](VERIFICATION-ROLE-LABELS.md)。

## 生产 OTA

- 通过本机已运行的生产 Host 认证入口（不记录 launch token/cookie）调用面板 `/session-matrix-next/api/update?force=1` 与 `/update/apply`。
- 更新前：插件版本 `0.2.3`，最新 `0.2.4`，`available=true`，`updateSupported=true`。
- `apply` 返回 HTTP 200；重载期间短暂出现 404，随后恢复到插件版本 `0.2.4`、`available=false`，核心 bootstrap 版本 `0.2.4`。
- 生产 profile 依赖：`github:ctomall/dsh-session-matrix-next#e4c5bcd8f894def55a0c6f6000e2dd285f66c20c`（v0.2.3）→ `github:ctomall/dsh-session-matrix-next#9c9569e32586fa0ba9b2f08da55552fa670980bf`（v0.2.4）。
- 生产 profile sha256：`3b2179f410a1ebdba2dd6eb9ed7f8c2a1cf613c664d17564b65ddda979dd25aa` → `8bc28668e37f6d4fa8d8fad2239269d71c77555203decad655f948b6c791a042`，mtime `2027-01-02T17:07:08+08:00`。
- 生产 DSH PID `2420785` 在 OTA 过程中未重启，HMR 直接生效。（该进程于 OTA 前 16:53 启动，取代了旧记录中的 PID `1345433`。）

## 生产验证

- 插件页面版本显示 `v0.2.4`；生产项目核心 bootstrap 返回版本 `0.2.4`。
- 生产项目的 `AGENTS.md` 在 OTA 前后文件存在、字节数与 SHA-256 均未变化；受管块不存在，约束文件状态为 `block_missing`，`hasBlock=false`、`constraintsVersion=0`、聚合约束 0 条、`error=null`、只读为 false。该状态符合“文件存在但无受管块时不自动改写”的规则，生产 `AGENTS.md` 未被修改。
- “项目规约”面板显示“约束来源 AGENTS.md · 尚未配置约束块；保存约束时会写入”，无同步错误、无约束条目。
- “角色与能力目录”六个内置角色行显示中文名称：后端、前端、测试、评审、协调者、成员；同时保留内部 ID 小标签。团队角色筛选的下拉选项显示中文（当前有席位的角色为全部角色/后端/协调者/前端/测试/评审；`member` 因暂无席位引用未出现在筛选项），选项值仍为内部 ID。
- 生产页面 `pageerror` 0 项、插件相关 console error 0 项。宿主级 `__remote/lan-status` 404 与 inspector `127.0.0.1:9230/ingest` WebSocket 403 属于生产宿主组件，不是本插件；已在验证中单独记录，不计入插件结果。
- 验证过程只读：未发送会话消息、未创建目标/工作项、未提交任何表单、未修改生产 `AGENTS.md`。

## 回滚与限制

- 上一公开 Release 为 v0.2.3，固定 commit `e4c5bcd8f894def55a0c6f6000e2dd285f66c20c`；生产 profile 未单独制作备份，回滚按 [RELEASE.md](RELEASE.md) 与 [OPERATIONS.md](OPERATIONS.md) 的固定 commit 重装/回退流程处理。
- 生产项目的现有 `AGENTS.md` 是自然语言开发约束，不含 `session-matrix:constraints` 受管块；因此发布后“项目规约”仍为空，需要用户通过面板新增约束或保存约束块后才会写入受管块。插件不会在文件存在但无块时自动插入或改写。自然语言正文不会自动转换为结构化约束。
- 内置角色显示为中文是客户端静态映射；角色 ID、能力名称、API、存储值与 DSH 预设精确匹配仍使用英文内部标识。自定义角色继续显示其 ID。
