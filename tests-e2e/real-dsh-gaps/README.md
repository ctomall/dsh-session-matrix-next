# 真实 DSH 验证补齐脚本（任务 15）

`run.mjs` 在隔离 `DSH_HOME` 与隔离 profile `next-gaps` 中用当前工作树启动真实 DSH，配置本地回环 OpenAI Chat Completions 兼容脚本化模型（复用 `tests-e2e/m1-8/model-server.mjs`），通过 Owner API 创建真实项目、席位（`seat.create` 创建真实 DSH 会话）与约束，并让真实 DSH Agent loop 执行 `matrix_work` / `matrix_review` 工具。脚本覆盖此前真实 DSH 证据未覆盖的五类缺口：

1. `auto-seat`：`autoCreateSeats` 在真实 DSH 中为缺失的 `backend` 角色创建并绑定真实会话（标题 `自动 · backend`），执行与评审闭环完成；
2. `constraint-negative`：`matrix_work report` 缺少 `require` 约束要求的检查项时被真实工具管线拒绝（`constraint_report_incomplete`），模型重试后成功；必填成果文件不在磁盘时 Host 拒绝并返回 `constraint_artifact_missing`，文件出现后重试成功并持久化 `sha256`/`size`；
3. `budget-wakeup`：项目每日唤醒上限设为 1，真实 `run.delivered` 计入唤醒后项目自动暂停、打开 `budget` 异常并保留在途工作项；
4. `budget-high-water`：脚本化模型上报真实 `usage`（`prompt_tokens=2000`、`contextWindow=128000`），预算采样得到 `pressureTokens=2000`，达到 1% 上下文高水位后自动暂停并打开 `budget` 异常；
5. `tool-routing`：在两个独立项目中分别创建执行/评审真实会话并完成任务，核对两条真实会话的矩阵工具调用只作用于各自项目、`/core/sessions` 的 `matrixBinding` 与席位归属一致。

## 运行

```sh
pnpm run test:e2e:real-dsh-gaps
# 或
node tests-e2e/real-dsh-gaps/run.mjs --out tests-e2e/real-dsh-gaps/evidence/real-dsh-gaps-evidence.json
```

参数：`--out <file>` 指定证据输出；`--keep` 保留临时目录与 DSH 日志。脚本不访问外部模型 provider，不创建 Release，不修改生产 profile。

## 脚本化模型控制

复用 `tests-e2e/m1-8/model-server.mjs`，新增控制字段（默认值保持 M1-8 行为不变）：

- `promptTokens`：usage 响应中的 `prompt_tokens`（默认 120），用于通过真实 DSH 投影触发上下文高水位；
- `negativeReportRemaining`：下一次报告缺少必填检查项的次数，用于约束负向验证；
- `rejectedReports`：模型收到的失败报告工具结果列表（含错误文本），用于确认真实工具管线返回了约束拒绝。

## 证据

- [real-dsh-gaps-evidence.json](evidence/real-dsh-gaps-evidence.json)
- 验证记录见 [docs/VERIFICATION-REAL-DSH-GAPS.md](../../docs/VERIFICATION-REAL-DSH-GAPS.md)。

## 限制

- 脚本使用真实 DSH 进程与本地脚本化模型，验证的是协议、工具管线、预算采样与路由语义，不是模型推理质量或成本评估；
- 约束负向验证依赖项目内真实文件出现/缺失的时序，脚本在观察 `constraint_artifact_missing` 后创建文件并等待重试；
- `restart-required` 的真实 DSH 验证不在本脚本内，而由 `tests-e2e/m3-6/run.mjs` 在关闭 `hmr` 插件的 profile 中演练，见 [docs/VERIFICATION-REAL-DSH-GAPS.md](../../docs/VERIFICATION-REAL-DSH-GAPS.md)。
