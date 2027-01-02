# 成员会话工作区与角色预设 e2e 脚本

`run.mjs` 在隔离 `DSH_HOME` 与 profile `next-session-workspace` 中用当前工作树的 `link:` 安装启动真实 DSH（`0.4.0-alpha.1`），配置本地回环脚本化模型，并通过真实 Owner API 与 DSH Host `/api` 验证：

1. `seat.create` 按角色同名预设自动选择（显式预设优先）；
2. 角色无同名预设时回退项目策略预设，仍为空时回退 DSH 默认预设；
3. `seat.rotate` 继续按席位角色选择预设；
4. `seat.create`、`seat.rotate` 与自动新增席位进入项目对应的 DSH 工作区（优先传 `workspaceId`，不传 `cwd`）；
5. `seat.bind` 绑定的既有未归属会话归入项目工作区；
6. 已属于其他工作区的成员会话保持不动；
7. 删除项目工作区模拟历史未归属状态后，重启 DSH 会按项目目录重新创建工作区（标题为项目名），并迁移所有席位（含轮换历史与 `state=removed`）的当前/历史会话；
8. 自动新增席位同样按角色预设并进入项目工作区；
9. DSH 成员关系通过 `workspace/create` 的权威 `sessionIds` 核对，不修改生产 profile、不访问外部模型 provider。

## 运行

```sh
pnpm run test:e2e:session-workspace-preset
# 或
node tests-e2e/session-workspace-preset/run.mjs --out tests-e2e/session-workspace-preset/evidence/session-workspace-preset-evidence.json
```

参数：`--out <file>` 指定证据输出；`--keep` 保留临时目录、DSH 日志和模型日志。DSH 可执行文件默认 `/data/dsh/bin/dsh`，可用 `DSH_BIN` 覆盖。

## 证据

- `evidence/session-workspace-preset-evidence.json`：20 项检查、隔离环境、选用的预设/角色映射与迁移计数。
- 脚本不写入 Release、不改动生产 profile，也不创建生产会话。

说明：隔离 `web` profile 的默认预设为 `standard`，可用预设为 `standard`、`chat`、`ptc`、`minimal`、`cordis`。脚本会为项目角色目录增加一个与内置预设同名的角色 `minimal` 来验证同名匹配（生产环境的 `frontend`/`backend`/`qa` 等自定义预设包同样按 `preset.id === role.id` 匹配），并用 `cordis` 验证策略兜底、`standard` 验证 DSH 默认，用没有同名预设的 `backend` 角色验证兜底链。生产环境需安装与项目角色同名的 DSH 预设，否则对应角色会走项目策略或 DSH 默认预设。
