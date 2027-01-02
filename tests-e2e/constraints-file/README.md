# 约束文件自动读取与在线编辑端到端验证

该脚本在隔离的真实 DSH 中验证根目录 `AGENTS.md` 约束块与“项目规约”面板的完整链路。

## 运行

```bash
pnpm test:e2e:constraints-file
```

可用环境变量 `DSH_BIN`、`PLAYWRIGHT_BASE`、`PLAYWRIGHT_CHROMIUM` 覆盖默认路径；`--keep` 保留临时目录，`--out <path>` 指定证据 JSON 路径。

## 隔离方式

- 临时 `DSH_HOME`、临时 profile `next-constraints-file`、临时项目目录；
- 通过 `link:` 安装当前工作树；
- 仅回环 HTTP 与本地 Chromium；
- 配置本地 scripted 模型服务，但本场景不创建会话、不调用模型，因此不产生模型结果断言。

## 覆盖

14 项检查：项目创建时读取已有约束块、无块时保留文件与聚合、缺失文件不自动创建、面板来源/状态、结构化表单写回与 `AGENTS.md` 自引用哈希、面板同步状态、约束文件接口原文读取、外部修改自动同步、原文编辑器拒绝非法 JSON、原文保存保留正文、受管块后旧命令被拒绝、缺失文件首次自动导出、0 pageerror、0 console error。

证据写入 `evidence/constraints-file-evidence.json`，截图包含 `constraints-file-structured.png`、`constraints-file-raw-editor.png` 与 `constraints-file-after-raw-save.png`。

## 限制

- 不验证 DSH 重启后读取（项目打开时的读取由项目创建与文件监听场景覆盖）；
- 不验证 YAML、子目录 `AGENTS.md`、多块合并或自然语言正文转换；
- 不调用模型，因此不验证约束在 Agent 运行中的实际拦截；该部分由既有约束集成测试和真实 DSH 缺口脚本覆盖。
