# v0.2.6 发布与生产 OTA 验证记录

## 发布

- 版本：`0.2.6`
- 发布 commit：`36421a7f979843c737608765ca454e18e08e787e`
- GitHub 发布工作流：run `53284608408` success
- 公开 Release：`v0.2.6`（Latest）
- `latest.json`：`version=0.2.6`、`commit=36421a7…`、`publishedAt=2027-01-02T10:27:42Z`
- 本版本内容：角色 ID 与角色能力在界面中显示和输入中文，保存映射回内部标识；角色目录移除英文内部 ID 标签；席位角色输入、约束作用域角色输入、工作项能力展示同步中文化。

## 功能验证摘要

- `pnpm test` **277 项通过**，`pnpm run check` 通过。
- `tests-e2e/strategy-layout/run.mjs` **17/17**（新增 6 个默认角色的角色 ID/能力中文显示与无内部 ID 标签检查）。
- `tests-e2e/proto-alignment/run.mjs` **82/82**（新增角色目录中文显示与内部值兼容、席位角色中文默认/中文输入、约束作用域中文输入与预览检查）。
- 回归：`tests-e2e/quick-create/run.mjs` **14/14**、`tests-e2e/constraints-file/run.mjs` **14/14**。
- 0 pageerror、0 console error；详见 [VERIFICATION-ROLE-CAPABILITY-LABELS.md](VERIFICATION-ROLE-CAPABILITY-LABELS.md)。

## 生产 OTA

- 通过本机已运行的生产 Host 认证入口（不记录 launch token/cookie）调用面板 `/session-matrix-next/api/update?force=1` 与 `/session-matrix-next/api/update/apply`。
- 更新前：插件版本 `0.2.5`，最新 `0.2.6`，`available=true`，`updateSupported=true`，生产 profile 依赖 `github:ctomall/dsh-session-matrix-next#f915bc1cee55054327f7fecf8d0e5141cdc37bd3`（v0.2.5），sha256 `b134c24e8d8637547e48f75a0b772c08e25a4cb516094be27222ca29ddba2a71`。
- `apply` 返回 HTTP 200；重载期间短暂出现 404（尝试 2–15），随后在尝试 16–17 恢复到插件版本 `0.2.6`、核心 bootstrap 版本 `0.2.6`、`available=false`、最新版本与 commit 分别为 `0.2.6` / `36421a7…`，`inFlight=null`。
- 生产 profile 依赖更新为 `github:ctomall/dsh-session-matrix-next#36421a7f979843c737608765ca454e18e08e787e`，sha256 `37b43c143791b49b5561b7f2d430f0d30ac661be771498d0ce9c48a3c4a31d91`，mtime `2027-01-02T10:28:50.407Z`。
- 生产 DSH PID `2420785` 在 OTA 过程中未重启；HMR 直接应用新版本。

## 生产 UI 验证（只读）

- 生产页面版本显示 `会话矩阵 Next v0.2.6`。
- 角色与能力目录：6 个默认角色的“角色 ID”输入均为中文（后端、前端、测试、评审、协调者、成员），“角色能力”输入均为中文（执行、实现、测试、质量保障、规划、协调、文档等）；英文内部 ID 标签已移除；角色卡片两列；1440 宽根滚动高度约 3117px，无横向溢出。
- 团队页席位详情：“编辑席位角色”输入以中文显示，不包含英文内部角色 ID。
- 项目规约：来源行显示“约束来源 AGENTS.md / 尚未配置约束块；保存约束时会写入”，约束条目 0、聚合约束 0；服务端 `constraintsFile.status=block_missing`，`exists=true`、`hasBlock=false`、`readOnly=false`；生产项目 `AGENTS.md` 字节数 11230、sha256 `959fdbf0…` 未变；服务端角色目录 ID 仍为 `backend/frontend/qa/review/coordinator/member`。
- 生产验证未发送消息、未创建任务/工作项、未改动约束文件或生产业务数据；生产截图未写入仓库。
- 页面 `pageerror` 0 项、插件相关 console error 0 项。Host 自身的 `/__remote/lan-status` 404 与 inspector WebSocket 403（共 7 条 console 记录）为既有宿主问题，与插件无关，单独记录。

## 回滚与限制

- 上一公开 Release 为 v0.2.5，固定 commit `f915bc1cee55054327f7fecf8d0e5141cdc37bd3`；生产 profile 未单独制作备份，回滚按 [RELEASE.md](RELEASE.md) 与 [OPERATIONS.md](OPERATIONS.md) 的固定 commit 重装/回退流程处理。
- 只有命中映射表的角色 ID/能力和中文输入会映射为内部标识；自定义英文 ID/能力不会自动翻译，需自行改为中文。自定义中文 ID/能力按原值存储。
- 内部 API、数据存储、DSH 预设 ID、自动分派能力检查与原始 JSON 约束编辑器仍使用英文内部标识；界面中文化不改变这些兼容契约。
