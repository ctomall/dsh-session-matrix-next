# 角色 ID 与角色能力中文显示验证记录

- 日期：2027-01-02
- 范围：角色与能力目录、席位角色输入、约束作用域角色输入、工作项/席位/约束中的能力展示
- 状态：已随 **v0.2.6** 发布并完成生产 OTA；生产 profile 已更新到发布 commit `36421a7…`。
- 目标：让角色 ID 与角色能力在界面中使用中文显示和中文输入；保存时仍映射到内部标识，保持既有数据、DSH 预设匹配、API 与自动分派兼容。

## 1. 中文映射

### 角色 ID

| 界面中文 | 内部标识 |
| --- | --- |
| 后端 | `backend` |
| 前端 | `frontend` |
| 测试 | `qa` |
| 评审 | `review` |
| 协调者 | `coordinator` |
| 成员 | `member` |

### 角色能力

| 界面中文 | 内部标识 |
| --- | --- |
| 执行 | `execute` |
| 实现 | `implementation` |
| 后端 | `backend` |
| 前端 | `frontend` |
| 测试 | `testing` |
| 质量保障 | `qa` |
| 评审 | `review` |
| 规划 | `plan` |
| 协调 | `coordination` |
| 文档 | `documentation` |
| 文档资料 | `docs` |
| 构建 | `build` |
| 设计 | `design` |
| 部署 | `deploy` |
| 发布 | `release` |
| 审计 | `audit` |
| 安全 | `security` |
| 调研 | `research` |
| 分析 | `analysis` |
| 迁移 | `migration` |
| 重构 | `refactor` |
| 功能 | `feature` |
| 修复 | `fix` |

未知的自定义角色 ID/能力保持输入原值，不强制翻译；中文或英文输入均可保存。

## 2. 实现摘要

- **角色目录。** “角色 ID”和“能力（逗号分隔）”输入以中文显示；保存时通过映射写回内部 ID/能力。移除了原先角色卡片标题旁的英文内部 ID 标签；面板说明更新为“角色 ID 与能力名称以中文显示；保存时映射为内部标识”。新增中文输入占位示例。若中文能力与英文能力映射后重复，前端在校验阶段提示“同一角色的能力不能重复”。
- **席位角色输入。** 团队页绑定/编辑/新建会话角色输入以中文显示，默认值由 `member` 改为“成员”；提交时映射为内部角色。保留对英文输入（例如 `backend`、`qa`）的兼容。旧席位面板同样改为中文默认值与中文占位示例。
- **约束作用域角色。** 作用域角色输入回显中文角色名，预览和提交时映射为内部角色；留空表示全部角色。
- **能力展示。** 工作项卡片、工作项详情“能力要求”、会话加入项目的角色能力提示改为中文显示；页面提示中的 `plan` 能力文案改为“规划能力”。
- **保持不变的契约。** `roleCatalog`、席位 `roles`、工作项 `requiredRole`/`requiredCapabilities`、约束 `scope.roles` 的存储与 API 值仍为内部标识；角色目录保存 payload 仍为内部值；DSH 预设仍按 `preset.id === role.id` 精确匹配；自动分派仍检查内部 `execute`/`review`/`plan` 与能力集合。

## 3. 验证

- `pnpm test` **277 项通过**，`pnpm run check` 通过。
- 隔离真实 DSH 排版脚本 `tests-e2e/strategy-layout/run.mjs` **17/17**：新增检查确认 6 个默认角色的“角色 ID”和“角色能力”输入均以中文显示，且角色目录不再出现内部 ID 标签；原 1440 / 768 / 640 / 390 与暗色主题布局、无横向溢出检查保持通过。
- 原型对齐脚本 `tests-e2e/proto-alignment/run.mjs` **82/82**：
  - 角色目录以中文显示角色 ID 与能力；保存后 API 中的角色仍为 `backend` 等内部 ID，能力仍为 `review`/`testing`/`documentation` 等内部值；
  - 角色目录中文能力“评审, 测试, 文档”可保存并映射为 `review, testing, documentation`，`auditor` 自定义角色仍按原 ID 保存；
  - 席位详情“编辑席位角色”显示中文；
  - 新建会话角色默认显示“成员”，输入“测试”后保存的席位角色为内部 `qa`；
  - 约束作用域角色输入“后端”后，保存约束的 `scope.roles` 为 `backend`，预览显示“角色 后端”。
- 回归：`tests-e2e/quick-create/run.mjs` **14/14**、`tests-e2e/constraints-file/run.mjs` **14/14**。
- 0 pageerror、0 console error；证据见 [strategy-layout-evidence.json](../tests-e2e/strategy-layout/evidence/strategy-layout-evidence.json) 与 [proto-alignment-evidence.json](../tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json)。

## 4. 截图

![角色 ID 与能力中文显示](strategy-layout-role-chinese.png)

![移动端角色目录中文显示](strategy-layout-role-chinese-mobile.png)

## 5. 限制与状态

- 只有命中映射表的角色 ID/能力和中文输入会映射到内部标识；自定义英文 ID/能力不会自动翻译，需自行改为中文。自定义中文 ID/能力按原值存储。
- 界面中文化不改变内部值：API、数据存储、DSH 预设 ID、自动分派能力检查仍使用英文内部标识。
- 角色目录仍只允许至少一个角色；同一角色至少一项能力、最多 20 项，能力名称最多 80 字符；这些既有校验不变。
- 原始 JSON 约束编辑器仍显示内部标识，因为它编辑的是存储契约，不是展示字段。

## 6. 发布与生产 OTA

- 版本：**v0.2.6**；发布 commit `36421a7f979843c737608765ca454e18e08e787e`；发布工作流 run `53284608408` success；Release `v0.2.6`（Latest）与 `latest.json` 已创建。
- 生产 profile 通过面板真实 OTA 从 v0.2.5 `#f915bc1…` 更新到 `#36421a7…`；sha256 从 `b134c24e…` 变为 `37b43c14…`。生产 DSH PID `2420785` 在 OTA 过程中未重启。
- 生产只读 UI 验证：页面显示 `会话矩阵 Next v0.2.6`；6 个默认角色的角色 ID 与能力输入均为中文，英文内部 ID 标签已移除；席位详情角色输入显示中文；1440 宽无横向溢出，根滚动高度约 3117px；0 pageerror、0 插件 console error。Host 自身的 `/__remote/lan-status` 404 与 inspector WebSocket 403 单独记录。
- 生产项目 `AGENTS.md` 未被改写，约束文件仍为 `block_missing`、0 条约束；服务端角色目录 ID 仍为内部标识；验证未发送消息、未创建任务或改动生产业务数据。
- 发布与 OTA 详情见 [VERIFICATION-RELEASE-V0.2.6.md](VERIFICATION-RELEASE-V0.2.6.md)。
