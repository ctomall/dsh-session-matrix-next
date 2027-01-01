# v3–v6 原型对齐验证脚本

`run.mjs` 在隔离 `DSH_HOME` 和隔离 profile `next-proto` 中，用当前工作树（`link:` 安装）启动真实 DSH，在默认项目写入目标、工作项和席位，并创建第二个项目“备份复核”（含席位、目标和工作项门禁），用真实 Chromium 检查原型对齐页面与全部项目聚合。

## 运行

```sh
pnpm run test:e2e:proto
# 或
node tests-e2e/proto-alignment/run.mjs --out tests-e2e/proto-alignment/evidence/proto-alignment-evidence.json
```

参数：`--keep` 保留临时目录与截图；`--skip-ui` 只写入验证数据并检查 API 状态。

## 验证内容

- 四个一级页签 `工作台 / 目标 / 团队 / 设置`；
- 工作台 v3：KPI、收件箱、状态页签、工作项列表、分布环图、自动引擎柱状与在线席位；收件箱“处理”抽屉与“稍后”本地隐藏/刷新恢复；
- 全部项目：`/core/workbench-all` 项目计数与带项目标签的收件箱、工作台“全部项目”视图、聚合收件箱“稍后”隐藏/刷新恢复，以及“处理”切换到所属项目并打开收件箱抽屉；
- 目标页 v4/v5：目标列表、目标详情统计、流程节点与连线、任务树、成员卡、成员工作抽屉；
- 工作项行、目标流程节点和收件箱“查看工作项”进入独立工作项详情页；
- 团队页选择会话抽屉、席位搜索/角色筛选、席位详情抽屉（角色/容量编辑）和手动“换新会话继续”（真实 DSH 新会话、旧会话历史、`bindingEpoch` 审计）；设置-策略页显示会话与成员字段（非手动轮换选项可用）；独立项目通过 API 验证按工作项自动轮换（真实 DSH 新会话、旧会话历史、待分派工作项不被自动分派）；与 v6 项目规约新增约束抽屉；约束抽屉的 `deny` 动作/路径作用域、`taskTypes` 输入、生效预览与 guideline 文档 path/hash 预览，以及通过 UI 保存后 API/列表可见；
- 1440×1000 与 390×844，移动端无横向溢出、只显示前 4 个 KPI 并隐藏右侧数据列；当前脚本共 26 项检查。

## 说明

- 默认 DSH 可执行文件 `/data/dsh/bin/dsh`，Playwright 模块与 Chromium 路径可用环境变量覆盖；
- 只写临时 `DSH_HOME`，不修改生产 profile；
- 初始验证席位使用假 `sessionId`，因此 Outbox 投递会失败并产生“运行不可重试”异常；这是用于展示收件箱的真实业务状态，不是页面错误；团队页“换新会话继续”和按工作项自动轮换会创建真实 DSH 会话；自动轮换验证项目使用 manual 分派，因此不会把后续工作项自动投递到新会话、不会触发模型调用；自动新增席位只由 ProjectHub 单测覆盖，本脚本为避免自动分派触发模型调用而不开启该流程；
- 所有验证数据通过 Owner API 写入，没有调用模型；
- 本脚本不创建 Release，也不修改 `package.json` 版本。

证据输出：`evidence/proto-alignment-evidence.json`；截图会写入临时工作树 `shots/`，本次交付的截图已复制到 `docs/proto-*.png`。验证记录见 [docs/VERIFICATION-PROTO-ALIGNMENT.md](../../docs/VERIFICATION-PROTO-ALIGNMENT.md)。
