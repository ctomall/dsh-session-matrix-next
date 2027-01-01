# M3-4 跨版本升级与回滚验证

本目录用于在隔离的真实 DSH 中验证：上一版本插件写入的 v2 数据可被当前版本升级到 v3；迁移前备份、迁移记录与诊断数据版本可见；诊断页提供条件回滚入口；回滚后当前版本只读、旧版本插件可继续读写 v2 数据；再次升级可重新迁移；更高版本数据只读拒绝写入。

## 运行

```sh
pnpm run test:e2e:m3-4
```

等价于：

```sh
node tests-e2e/m3-4/run.mjs
```

常用选项：

```sh
node tests-e2e/m3-4/run.mjs --keep
node tests-e2e/m3-4/run.mjs --skip-ui
node tests-e2e/m3-4/run.mjs --out /tmp/m3-4-evidence.json
```

- `--keep`：成功后保留临时 `DSH_HOME`、日志与截图目录，便于排查。
- `--skip-ui`：跳过浏览器检查，改用 API 调用 `data.rollback`；证据不包含界面截图，默认证据必须用完整运行生成。
- `--out`：证据输出路径。
- 环境变量：`SMN_M34_OLD_COMMIT`（默认 `c2b52a9`）、`DSH_BIN`、`SMN_M34_PLAYWRIGHT_BASE`、`PLAYWRIGHT_CHROMIUM`。

脚本每次创建临时 `DSH_HOME` 与 `next-m34` profile，用 `git archive <旧 commit>` 展开旧插件并链接当前仓库依赖，然后通过 `dsh plugin --profile next-m34 add link:<目录>` 与重启 DSH 在旧/新插件之间切换。该切换模拟“旧数据由上一版本写入、由当前版本读取并迁移”；GitHub Release 的一键升级链路由 M3-6 单独回归。

## 阶段

| 阶段 | 操作 | 主要断言 |
|---|---|---|
| 1 旧版本写入 | 旧插件创建手动分派策略、暂停、就绪项、门禁项与门禁异常 | 存储聚合为 v2、事件无 `schemaVersion`、无迁移记录/备份 |
| 2 升级到当前版本 | link 到当前仓库并启动，打开迁移后的项目 | revision/lastSeq 不倒退、状态与策略/暂停/异常保持；聚合变 v3、`eventSchemaVersion: 1`；旧事件保留、新事件带 schemaVersion；迁移备份与完整记录存在；`diagnostics.dataVersion` 可读；桌面/390 诊断页显示数据版本与回滚入口，一级页签为 工作台 / 目标 / 团队 / 设置 四个（设置分类仍为 3 个）；无 pageerror/console error |
| 3 诊断页回滚 | 点击“回滚迁移”并二次确认 | 页面显示存储 v2、只读、移除回滚入口；诊断进入 `read_only/rolled_back`；owner 写入 409 `read_only`；存储恢复原 v2 记录 |
| 4 旧版本继续使用 | link 回旧插件并重启 | 状态保持；旧插件写入成功，存储仍为 v2、新事件无 schemaVersion |
| 5 再次升级 | link 回当前版本并重启 | 再次迁移 v2 → v3，新备份包含旧插件写入；当前版本写入使用显式 schemaVersion |
| 6 未来版本数据 | 将存储聚合 `schemaVersion` 设为 4 后重启 | 只读加载可读快照；诊断 `read_only/schema_too_new`；写入 409 `schema_too_new`；存储 v4 与 lastSeq 不被改写；后台定时器不再重复写入报错 |

## 证据

完整运行证据位于 `evidence/m3-4-upgrade-evidence.json`，包含环境、各阶段数据版本/存储版本/写入状态、页面错误与截图文件名；不写入 launch token、Cookie 或完整 URL。截图在 `docs/`：

- `settings-m3-4-data-version.png`
- `settings-m3-4-data-version-mobile.png`
- `settings-m3-4-rollback.png`

## 限制

- 真实 DSH 场景没有启动模型运行；活动执行 Run、策略和暂停的迁移保持由 `tests/migration.test.mjs` 中的 v2 活动运行夹具覆盖。
- 未来版本只用“将 v3 聚合版本号改为 4、保留 v3 快照”模拟；没有可用的真实 v4 插件。
- 回滚入口仅迁移后无业务提交（允许启动 `timer.reconciled` 审计事件）时可用；已有新提交时按 `docs/DATA-VERSIONING.md` 的 DSH_HOME 备份流程处理。
- 当前升级切换使用 profile link 替换并重启 DSH，不代表 GitHub Release 的 `pluginManager.updateBundle` 路径。
