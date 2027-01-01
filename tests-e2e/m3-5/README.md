# M3-5 多项目并发隔离验证

本目录在隔离的真实 DSH 中验证：单 Host/单 owner 下多项目创建与列表、项目独立状态与策略、并行写入隔离、跨项目会话唯一绑定、诊断 Hub 摘要、页头项目选择/新建、390px 布局与会话目录路由的重启保持。

## 运行

```sh
pnpm run test:e2e:m3-5
```

等价于：

```sh
node tests-e2e/m3-5/run.mjs
```

常用选项：

```sh
node tests-e2e/m3-5/run.mjs --keep
node tests-e2e/m3-5/run.mjs --skip-ui
node tests-e2e/m3-5/run.mjs --out /tmp/m3-5-evidence.json
```

- `--keep`：成功后保留临时 DSH_HOME、日志与截图目录。
- `--skip-ui`：跳过浏览器，改用 API 创建“M3-5 界面项目”；默认证据使用完整 UI 运行。
- `--out`：证据输出路径。
- 环境变量：`DSH_BIN`、`SMN_M35_PLAYWRIGHT_BASE`、`PLAYWRIGHT_CHROMIUM`。

## 阶段

1. 校验初始只有默认项目；通过 `POST /projects` 创建甲/乙并确认列表。
2. 分别为甲/乙设置手动分派、策略、暂停/运行、目标、工作项和席位；跨项目绑定同一会话应返回 409 `session_bound_elsewhere`；不存在项目返回 404。
3. 两个项目并行各执行 50 次 `objective.create`，校验 revision/lastSeq 各自 +50 且目标标题互不交叉。
4. 诊断返回每项目 `hub` 摘要（项目数、会话绑定/冲突）。
5. Playwright 验证页头项目选择器（含仅工作台可用的“全部项目”选项）、设置页项目名与暂停状态、工作台在“待安排”状态页签下只显示当前项目、新建项目并自动切换、390px 选择器 44px 与无横向溢出、无 pageerror/console error。
6. API 验证已绑定会话的 `session-work` 始终解析到所属项目，未绑定会话按 `projectId` 返回加入表单。
7. 重启 DSH 后校验四个项目、甲/乙状态与数据、会话目录/路由、跨项目冲突仍被拒绝，以及 Hub 摘要。

## 证据与限制

证据位于 `evidence/m3-5-multiproject-evidence.json`；截图在 `docs/`：

- `workbench-m3-5-projects.png`
- `settings-m3-5-projects.png`
- `workbench-m3-5-projects-mobile.png`

限制：本演练不创建真实 DSH 会话，也不调用 Agent 工具；Agent 工具按会话路由由 `tests/project-hub.test.mjs` 覆盖。50 次/项目的并发写入是短时验证，不是多日浸泡；未同时驻留多个大项目测量内存。完整边界见 `docs/VERIFICATION-M3-5.md` 与 `docs/OPERATIONS.md`。
