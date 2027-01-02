# 会话输入区“创建任务”e2e 脚本

`run.mjs` 在隔离 `DSH_HOME` 与 profile `next-quick-create` 中用当前工作树的 `link:` 安装启动真实 DSH，配置本地回环脚本化模型，并在 Chromium 中验证：

1. 未绑定项目的真实会话不显示“创建任务”按钮；
2. 通过真实 UI 创建工作区、发送首条消息得到非空白会话，并用 `seat.bind` 绑定为“主控”席位；
3. 绑定会话的输入区显示按钮，点击后在输入框上方打开快速创建面板；
4. 面板按当前草稿预填标题/说明、默认选中最新的高风险目标、提供具备 `execute` 能力的角色，且创建按钮在验收标准填写前禁用；
5. 填写验收标准并选择 `backend` 后创建任务，工作项在 API 中持久化正确字段，并因高风险目标进入 `waiting_human` 门禁；
6. 创建不会发送或清空输入框；成功后可以跳到目标页工作项详情；
7. 页面无 pageerror、无 console error。

## 运行

```sh
pnpm run test:e2e:quick-create
# 或
node tests-e2e/quick-create/run.mjs --out tests-e2e/quick-create/evidence/quick-create-evidence.json
```

参数：`--out <file>` 指定证据输出；`--keep` 保留临时目录、DSH 日志和模型日志。脚本使用隔离 profile，不创建 Release、不修改生产 profile，不访问外部模型 provider。

浏览器依赖：默认复用生产 profile 下的 Playwright 模块与已安装 Chromium；可通过 `SMN_QUICK_CREATE_PLAYWRIGHT_BASE`/`SMN_PLAYWRIGHT_BASE` 和 `PLAYWRIGHT_CHROMIUM` 覆盖。DSH 可执行文件默认 `/data/dsh/bin/dsh`，可用 `DSH_BIN` 覆盖。

## 证据

- `evidence/quick-create-evidence.json`：14 项检查及环境信息。
- `evidence/quick-create-trigger.png`：绑定会话输入区的按钮。
- `evidence/quick-create-panel.png`：预填并填写验收标准的快速创建面板。
- `evidence/quick-create-success.png`：创建成功状态。
- `evidence/quick-create-detail.png`：跳转后的目标页工作项详情。

说明：脚本复用 `tests-e2e/m1-8/model-server.mjs` 仅用于让真实 DSH 会话完成一次普通对话，从而出现在侧栏；矩阵任务创建通过真实 owner API 与真实面板校验，不依赖模型生成。
