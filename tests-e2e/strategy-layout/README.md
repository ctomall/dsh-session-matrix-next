# “策略与自动化”页面排版端到端验证

该脚本在隔离的真实 DSH 中验证“设置 → 策略与自动化”页面在桌面、暗色主题与窄屏下的排版结构，并检查关键字段仍可交互。

## 运行

```bash
pnpm test:e2e:strategy-layout
```

可用环境变量 `DSH_BIN`、`SMN_STRATEGY_PLAYWRIGHT_BASE`（或 `SMN_PLAYWRIGHT_BASE`）与 `PLAYWRIGHT_CHROMIUM` 覆盖默认路径。

## 隔离方式

- 临时 `DSH_HOME`、临时 profile `next-strategy-layout`、临时项目目录；
- 通过 `link:` 安装当前工作树；
- 仅回环 HTTP 与本地 Chromium；
- 本地 scripted 模型服务仅用于启动 Host，本场景不创建会话、不调用模型；
- 项目通过 `seat.bind` 绑定 5 个占位席位，用于渲染席位用量表；不创建真实 DSH 会话。

## 覆盖

17 项检查：

- 1440 宽：调度策略为 `[2,2,2,1]` 四行，“会话与成员”整行；无横向溢出；角色目录为两列卡片且移除按钮不拉满卡片；预算用量为带 `席位 / Token / 唤醒 / 上下文` 列头的表格；策略、预算高水位与角色 ID 输入仍可见；
- 1440 宽：角色目录的角色 ID 与角色能力输入以中文显示（不再出现内部 ID 标签）；
- “允许自动新增成员席位”仍可切换并恢复；
- 768 / 640 / 390 宽：无横向溢出，策略行全部单列；768 宽角色两列、预算表保留列头；640/390 宽角色单列、预算表隐藏列头并显示单元格标签；导航在 ≤900 宽收起、分段导航仍选中“策略与自动化”；
- 1440 暗色主题：布局结构与浅色一致、无横向溢出；
- 0 pageerror、0 console error。

证据写入 `evidence/strategy-layout-evidence.json`；截图包含：

- `strategy-layout-desktop.png` / `strategy-layout-desktop-full.png` / `strategy-layout-settings.png`
- `strategy-layout-640.png` / `strategy-layout-mobile.png`
- `strategy-layout-mobile-budget.png` / `strategy-layout-mobile-roles.png`
- `strategy-layout-dark.png`

## 限制

- 只验证排版、可见性与一个策略字段的切换；策略/预算/角色目录的保存与校验由 `tests-e2e/proto-alignment/run.mjs` 覆盖。
- 占位席位没有真实会话上下文，预算表上下文列显示“不可读”；这不影响表格布局断言。
- 链接安装会显示“当前安装方式不支持一键升级”的既有提示；文档中的桌面截图截取设置区域以避开该提示。
