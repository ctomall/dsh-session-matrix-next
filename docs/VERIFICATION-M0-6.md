# M0-6 崩溃注入与恢复验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）。  
运行环境：Node.js `v24.24.0`，Linux。  
DSH 版本：`0.4.0-alpha.1`（用于核对真实 JSON 存储后端的原子写入形态；本轮的进程级崩溃演练运行在独立测试存储上）。

## 目标与边界

M0-6 验证单键提交边界在真实进程被 `SIGKILL` 时仍然满足：

- 已提交事件 RPO = 0；
- 内存快照可由事件日志恢复；
- 同一命令重试时，Outbox 与定时器不重复；
- 未完成提交在目标文件中不可见。

本轮不执行外部副作用：给会话发提示、投递回执与对账属于 M1。定时器批次用直接 CommitStore 提交验证，因为当前 Actor 命令还不会生成定时器。真实 DSH 的安装、卸载、热更新与生命周期验证已由 M0-7 完成，见 [VERIFICATION-M0-7.md](VERIFICATION-M0-7.md)。

## 实现

- `tests-support/atomic-file-storage.mjs`：测试用文件存储，写入形态与 DSH JSON 后端一致：以 `wx` 创建同目录临时文件，写入新聚合，`fsync` 文件，`rename` 覆盖目标，在 POSIX 上再 `fsync` 目录。该存储可在 `before-write`、`after-temp`、`after-rename` 三个点写入阶段标记并调用 `process.kill(process.pid, 'SIGKILL')`。
- `tests-support/crash-child.mjs`：在独立子进程中打开 `CommitStore`，通过 `ProjectActor` 执行命令，或直接提交含定时器的批次。进程被杀死后，父测试会启动新的子进程重新打开同一文件。
- `tests/crash-recovery.test.mjs`：用子进程执行种子操作、崩溃注入与恢复/重试；每次注入前将种子文件复制到独立目录，避免场景互相污染。
- 阶段标记文件用于证明子进程确实到达了指定崩溃点，父测试同时检查子进程退出信号为 `SIGKILL`。

## 崩溃场景与结果

### Actor 命令批次：事件 + Outbox + Operation 回执

种子在崩溃前提交项目、目标、席位与工作项，共 4 个事件、4 条 operation、revision 4。随后提交 `workItem.assign`，operationId 为 `crash-assign`，`expectedRevision: 4`，并使用固定的 `run_crash`。

| 注入点 | 崩溃后目标文件 | 新事件的可见性 | 重试结果 |
|---|---|---|---|
| `before-write` | 与种子逐字节相同，revision 4 | 无 seq 5、无新 operation、无 Outbox | 同一命令执行一次，revision 5，`replayed: false` |
| `after-temp` | 与种子逐字节相同，revision 4；临时文件含完整 revision 5 批次 | 目标中无 seq 5、无新 operation、无 Outbox；临时文件被恢复忽略 | 同一命令执行一次，revision 5，`replayed: false` |
| `after-rename` | revision 5，事件、Outbox、operation 回执和快照都在 | seq 5 已提交 | 同一命令返回 `replayed: true`，不产生第二次写入 |

三种场景重试后都满足：

- 事件序号为 `[1, 2, 3, 4, 5]`，无空洞和重复；
- 共 5 条 operation，`crash-assign` 恰好 1 条；
- Outbox 恰好 1 条，`idempotencyKey` 为 `deliver:run_crash`；
- 工作项状态为 `assigned`，运行状态为 `queued`。

在 `after-rename` 场景中，重试前后目标文件逐字节相同，证明已提交命令的重复调用不会再次写入事件或副作用。

### 事件 + Outbox + Timer 批次

在另一个从同一 revision 4 种子复制的目录中，直接通过 `CommitStore` 提交一个包含以下内容的批次：

- `workItem.assigned` 事件；
- 一个 `run.deliver` Outbox；
- 一个 `run.sla` 定时器。

| 注入点 | 崩溃后目标文件 | 恢复子进程看到的状态 |
|---|---|---|
| `before-write` | 与种子逐字节相同，revision 4 | revision 4，无 Outbox，无定时器 |
| `after-temp` | 与种子逐字节相同，revision 4；临时文件含完整 revision 5 的事件、Outbox 和定时器 | revision 4，无 Outbox，无定时器 |
| `after-rename` | revision 5，含 1 个 Outbox 与 1 个 `run.sla` 定时器 | revision 5，工作项 `assigned`，运行 `queued`，Outbox 与定时器各 1 个 |

## 本地检查

```text
node --test tests/crash-recovery.test.mjs  # 2 个测试组，覆盖 6 个 SIGKILL 场景，通过
pnpm test                                   # 43 项通过，0 失败
pnpm run check                              # 通过
```

## DSH 存储后端核对

DSH `0.4.0-alpha.1` 的 `@deepseek-ai/dsh-storage-json/lib/index.js` 中，`writeAtomic` 的行为是：

1. 在目标同目录创建唯一的临时文件；
2. 写入完整内容并 `sync` 文件句柄；
3. `rename` 覆盖目标文件；
4. 在 POSIX 上同步父目录。

DSH 的 storage-domain 表的 `put` 会等待存储单元完成 `putRecord` 后才返回；单文件布局的发布和逐记录写入都经过该原子替换路径。由此，适配层把一次 `table.put` 当作提交边界是成立的。

本轮没有在真实 DSH 进程上执行存储写入中段杀进程；M0-5 已在真实 DSH 中打开核心存储域并完成页面命令流程，M0-7 已继续完成真实 DSH 生命周期与集成验证。

## 文件

- [atomic-file-storage.mjs](../tests-support/atomic-file-storage.mjs)
- [crash-child.mjs](../tests-support/crash-child.mjs)
- [crash-recovery.test.mjs](../tests/crash-recovery.test.mjs)
- [M0-5 真实验证](VERIFICATION-M0-5.md)
