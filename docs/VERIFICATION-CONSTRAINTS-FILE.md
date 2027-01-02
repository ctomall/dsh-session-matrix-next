# 项目约束文件自动读取与在线编辑验证记录

本功能已随 **v0.2.4** 发布：项目约束自动读取项目根目录 `AGENTS.md` 中的结构化约束块，并在插件“项目规约”面板支持结构化表单与约束块原文在线编辑。发布与生产 OTA 见 [VERIFICATION-RELEASE-V0.2.4.md](VERIFICATION-RELEASE-V0.2.4.md)。

## 已确认规则

1. **约束文件**：根 `AGENTS.md` 中的结构化约束块，不新建独立 JSON 文件。
2. **在线编辑**：同时支持现有结构化表单（新增/编辑/删除）和约束块原文编辑器。
3. **同步规则**：文件优先，首次自动导出。文件存在且有约束块时以文件为准替换聚合约束；文件不存在但聚合已有约束时自动导出生成文件；文件存在但没有约束块时保留聚合并提示，不擅自改写现有 `AGENTS.md`；外部改文件自动生效，面板编辑写回文件并更新聚合。

## 文件格式

`AGENTS.md` 中由插件管理、可逆的 Markdown 段如下：

````md
<!-- session-matrix:constraints:begin lead-newlines="1" -->
## 会话矩阵项目约束

此块由会话矩阵插件读写；修改 AGENTS.md 其他正文不会影响约束。

```json
{
  "format": "session-matrix-constraints/1",
  "constraints": []
}
```
<!-- session-matrix:constraints:end -->
````

- JSON 顶层为 `{ format, constraints }`；也接受顶层约束数组。`format` 可省略，写入时补为 `session-matrix-constraints/1`。
- 约束沿用现有 `deny` / `require` / `gate` / `guideline` 模型与 50 条上限。缺少 `id` 的约束在导入/保存时按内容与顺序生成确定性 ID，重试不抖动；显式 ID 保留。
- 由 `lead-newlines` 记录首次插入时增加的前置换行数，移除块时可恢复原正文；替换块时保留该属性。`AGENTS.md` 的 `guideline` `docRef` 哈希先去除受管约束块再计算，其余文件按完整字节计算，因此 `AGENTS.md` 可以引用自身而不会因写入约束块立即失效。
- 仅识别上述完整标记；重复/不完整标记、非法 JSON、未知顶层字段、格式错误均作为错误状态返回并保留原有聚合约束。

## 实现

- `host/domain/constraint-file.js`：标记定位、JSON 解析/格式化、块插入/替换/移除、去块文本、确定性 ID。
- `host/adapters/constraint-file.js`：根目录解析与边界检查、拒绝符号链接/非普通文件、只读检测、临时文件 + `fsync` + `rename` 原子写、原文件模式保留、缺失文件回滚删除、`fs.watch`。
- `host/domain/model.js`：新增 `constraints.replaced` 事件，整表替换约束、逐项规范化、拒绝重复 ID/超限并递增 `constraintsVersion`。
- `host/application/commands.js`：新增 owner 命令 `constraints.replace`，确定性补齐 ID，结果返回 `constraintCount`。
- `host/core-service.js`：约束文件操作队列、打开时初始同步、`fs.watch` 监听（250ms 防抖）、外部文件导入、缺失文件自动导出、在线保存写文件后提交事件及失败回滚、旧约束命令守卫、`prepareConstraintDocRef` 支持整表与去块哈希、`constraintsFileSnapshot({ includeBlock, refresh })`。
- `host/application/project-hub.js`：`constraintFileSync` 选项（默认关闭，`index.js` 生产入口开启）；`bootstrap` 附带 `constraintsFile`；新增约束文件快照转发方法。
- `host/http.js`：`GET /core/constraints-file`（`includeBlock=1` 返回可编辑 JSON，`refresh=1` 先同步文件），并映射新错误码。
- `client.js`：结构化表单改为提交整张约束表（`stale_revision` 重试时基于最新约束重新应用同一 mutation）；新增“编辑约束块”原文抽屉；状态行显示 `AGENTS.md` 来源、已同步/未配置/文件缺失/只读/错误；规则视图打开时每 4 秒调用约束文件接口，发现约束版本、文件指纹、状态或错误变化后静默刷新；文件只读/不可用时禁用编辑入口。

### 在线保存与同步语义

- 保存前校验文件与聚合状态、准备 `docRef` 哈希、在聚合上 dry-run 事件校验；先原子写 `AGENTS.md`，再以 owner 命令提交 `constraints.replace`；命令失败时写回原文件（原本不存在则删除）。
- 同一 `operationId` 已提交时，直接从已提交事件恢复规范化约束并交给 actor 重放/冲突判断，不重写文件。
- 打开/刷新/文件监听时：有块则导入并比较后提交系统 `constraints.replace`；无块则 `block_missing` 且保留聚合；文件不存在且聚合为空则 `file_missing` 且不创建文件；文件不存在且聚合有约束则导出。已管理文件被删除后再次出现在缺失状态时，会按该导出路径恢复，避免聚合约束无文件承载。
- 文件监听以外的兜底：面板规则视图每 4 秒请求 `refresh=1`，读取并同步文件；`GET` 本身默认只读，只有客户端显式请求 `refresh=1` 才可能写文件或提交系统事件。
- 旧 `constraint.create/update/delete` 在文件存在且含受管约束块时被拒绝为 `constraint_file_managed`（HTTP 409），避免绕过文件产生双源；文件缺失或无块时仍兼容旧命令，若随后导出则后续旧命令被拒绝。
- 项目聚合只读（`readOnly`）时状态为 `read_only`，不写文件；文件自身只读时可导入但不能在线保存（`constraint_file_read_only`）；符号链接/目录/不可读文件报告错误并禁用编辑。

## 验证

### 单元与集成测试

`pnpm test` **277 项通过**（原 259 项 + 新增 18 项），`pnpm run check` 通过。

新增 `tests/constraint-file.test.mjs` 6 项：块往返与正文保留、lead-newlines 稳定、JSON/数组/裸 JSON 解析、异常标记与未知字段、块格式、确定性 ID。

新增 `tests/constraint-file-sync.test.mjs` 12 项：打开时导入、结构化保存与自引用哈希、缺失文件首次导出与旧命令拒绝、缺失文件带哈希自引用时阻止重建并可重置哈希恢复、外部改动监听与无块保留、非法 JSON 保留聚合并恢复、操作重放不重写文件、stale revision 回滚、只读文件可导入不可编辑、畸形标记、关闭文件同步时整表命令仍可用、块格式幂等。

### 隔离真实 DSH 端到端

`tests-e2e/constraints-file/run.mjs` 使用临时 `DSH_HOME`、临时项目目录、独立 profile `next-constraints-file`、`link:` 安装和回环 Chromium；本地回环模型服务仅确保 Host 配置完整，**未创建会话、未调用模型**。结果 **14/14**，0 pageerror、0 console error：

- `AGENTS.md` 无块时保留文件与聚合并显示 `block_missing`；
- 项目创建时自动读取预先存在的约束块；
- 文件不存在且聚合为空时不自动创建文件；
- 面板显示 `AGENTS.md` 来源与“尚未配置约束块”；
- 结构化表单新增 `guideline` 写回 `AGENTS.md`，正文往返一致，且 `AGENTS.md` 自引用哈希按块外正文计算；
- 写回后面板显示“已同步”与新增约束；
- 约束文件接口可返回可编辑 JSON 块；
- 外部修改 `AGENTS.md` 后自动同步到聚合与面板；
- 原文编辑器拒绝非法 JSON 且不改写文件；
- 原文编辑器保存约束块、保留正文并更新面板；
- 文件成为约束来源后旧 `constraint.create` 被拒绝（409 `constraint_file_managed`）；
- 文件不存在时首次聚合约束导出为 `AGENTS.md` 约束块；
- 页面 0 pageerror、0 console error。

证据：`tests-e2e/constraints-file/evidence/constraints-file-evidence.json`；截图 `constraints-file-structured.png`、`constraints-file-raw-editor.png`、`constraints-file-after-raw-save.png`。文档截图副本为 [constraints-file-panel.png](constraints-file-panel.png) 与 [constraints-file-raw.png](constraints-file-raw.png)。

### 回归

- 原型对齐 **81/81**；真实 DSH 缺口 **10/10**；快速创建 **14/14**；会话工作区预设 **20/20**；
- M1-8 **10 个场景 / 180 项**；M3-2 **27/27**；M3-4 **29/29**；M3-5 **21/21**；
- M3-6 发布演练失败于其硬编码基线（仍期待公开 Release 只有 `v0.1.0/v0.1.1/v0.2.0`、最新为 `v0.2.0`，而当前公开最新为 `v0.2.6`）。该失败发生在发布演练的基线检查阶段，与约束文件改动无关；本次未改动 M3-6 的发布基线。

## 限制与发布状态

- 只读取根目录 `AGENTS.md`，不读取 `src/AGENTS.md`、`backend/AGENTS.md` 或其它自定义约束文件；现有自然语言正文不会自动转换为结构化约束。
- 约束块只支持 JSON，不引入 YAML；`AGENTS.md` 之外的文件仍只用 `docRef` 引用。
- 文件存在但没有受管块时不会自动插入或覆盖；首次通过表单/原文编辑器保存或缺失文件自动导出时才写入受管块。
- 受管文件缺失且聚合仍有约束时会导出恢复；尚未实现持久化的“仅首次导出”标记。若聚合中存在带哈希的 `AGENTS.md` 自引用 `guideline`，不会自动重建该文件（返回 `constraint_file_self_reference`），可在“编辑约束块”中清空/重算哈希后保存恢复。
- 外部修改同步由 `fs.watch` 与面板规则视图 4 秒轮询共同提供；未打开面板时仍依赖文件监听，插件进程退出期间不监听。
- 50 条约束、字段边界与现有约束模型一致；不支持跨项目共享约束、YAML/注释保留、多块合并或非根目录约束文件。
- 已随 v0.2.4 发布并完成生产 OTA。生产项目现有 `AGENTS.md` 未包含受管块，生产验证时面板显示“尚未配置约束块”、0 条约束，文件字节数与哈希未变化；通过面板新增约束或保存约束块后才会写入。生产验证未发送消息、未创建任务、未改写 `AGENTS.md`。
