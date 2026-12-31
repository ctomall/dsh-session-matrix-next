# M0-5 真实验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8；对应 2026-12-31 UTC）。  
DSH 版本：`0.4.0-alpha.1`。  
验证范围：M0-5 最小 Owner 命令/查询 API、真实 DSH 存储域、工作台页面、旧目标/任务面板回归、响应式与动效。

## 环境与边界

- 使用隔离的 `DSH_HOME=/tmp/smn-m05-home`，自定义 profile `next-m05` 从内置 `web` 模板创建。
- 本地插件通过 `link:/data/会话矩阵插件/dsh-session-matrix-next` 安装到隔离 profile；该 profile 的 `package.json` 的 `dsh.profile.bundles` 已包含插件。
- 浏览器验证使用真实 Chromium（Playwright）打开隔离 profile 的 Web 页面。
- 验证过程中没有修改生产 profile 的插件代码，也没有读取或写入生产目标/任务与核心存储数据。生产 profile 仍安装 GitHub 来源的 v0.1.0；最新 GitHub Release 仍为 v0.1.1。
- 由于隔离 profile 使用本地 `link:` 安装，更新横幅按预期显示“当前安装方式不支持一键升级”。这不是 M0-5 的存储或页面错误，也不是对 GitHub 一键升级链路的回归。

## 本地检查

```text
pnpm run check  # 通过
pnpm test       # 41 项通过，0 失败
```

相关覆盖包括：

- `tests/core-service.test.mjs`：核心服务初始化、Owner 命令/查询流程、非法命令拒绝与关闭。
- `tests/http.test.mjs`：核心路由、owner 限制、冲突/不可用错误映射，以及旧 `/bootstrap` 保留。
- `tests/adapters.test.mjs`：DSH 表存储、会话、工具、上下文用量，以及 Actor 通过 DSH 表存储提交与恢复。
- 既有领域、提交存储、Actor、旧目标/任务与更新测试。

## 真实 DSH 存储

插件启动后在 DSH 的真实存储目录中创建核心域：

```text
/tmp/smn-m05-home/storages/dsh_session_matrix_next_core.json
```

文件中的 unit 为：

```json
{
  "name": "dsh_session_matrix_next_core",
  "version": 1
}
```

`tables.projects["project/project_default"]` 中保存了项目聚合。通过 API 读取并经页面操作后：

- `commitSeq` / `lastSeq`：5
- 目标：1 个
- 席位：1 个（执行席 A，角色 backend、review）
- 工作项：1 个（已分派）
- 运行：1 个（`queued`）
- 待投递 Outbox：1 个 `run.deliver`（`pending`）

工作项、席位、运行与待投递在浏览器重新加载后保持存在。

## 真实浏览器流程

在隔离 profile 中点击侧栏“会话矩阵 Next”打开面板，页面默认进入“工作台”：

1. 选择已存在的顶层 DSH 会话，绑定席位“执行席 A”，角色填写 `backend, review`。成功提示“席位已绑定。”
2. 创建目标“验证 M0-5 真实工作台”。
3. 在该目标下创建带验收标准的工作项“验证页面创建与分派”，角色要求为 `backend`。
4. 将工作项分派给“执行席 A”。界面显示：
   - 工作项状态轨：待处理 0、已分派 1、其余为 0；
   - 工作项行：已分派、角色 backend、验收标准、运行 排队 · 待投递；
   - 运行与投递：执行 · 验证页面创建与分派，排队 · 待投递 · 执行席 A。
5. 刷新页面后，目标、工作项、席位、运行和运行队列仍存在。

客户端命令路径使用最新 bootstrap revision、唯一 `operationId` 和 `expectedRevision`。命令成功后会重新读取 bootstrap 与会话列表；刷新失败时保留“操作已提交，但工作台刷新失败”的提示。版本冲突和操作冲突会先重新读取再显示冲突；服务端的响应码与错误映射由 `tests/http.test.mjs` 覆盖。

## 旧面板回归

切换到“目标与任务”标签页，原有数据与操作仍然有效：

- 创建目标“旧面板回归目标”。
- 在目标下创建任务“旧面板回归任务”。
- 点击任务状态，从“待开始”切换到“进行中”，再切换到“已完成”。
- 目标卡片显示进度 1 / 1 和“已完成”状态。

新旧两个标签页的数据分别保存在 `dsh_session_matrix_next` 与 `dsh_session_matrix_next_core` 两个 DSH 存储域，互不覆盖。

## 动效与 unslop

- 标签指示器：只使用 `transform` 过渡，220ms，`cubic-bezier(0.22, 1, 0.36, 1)`；实测 40ms 时处于中间位置，400ms 后到达目标标签。
- 快速连续切换 6 次后，选中项与指示器左边缘差值为 0。
- `prefers-reduced-motion: reduce` 下指示器与按钮的过渡时长为 `0s`。
- 1440、1280、768、375 宽度均无横向溢出；375 宽度下工作项验收标准从单行省略改为换行完整显示。
- 空状态、延迟加载状态、网络失败状态与“重试”恢复均验证；网络失败提示为“无法读取工作台，请检查 DSH 连接后重试。”。
- 正常工作流无页面错误或控制台错误；人为中断核心 bootstrap 请求时只产生一条预期的 `net::ERR_FAILED` 控制台记录。

更详细的选型、六段式提示词、token 契约与验收结果见 [UI-MOTION.md](UI-MOTION.md)。

## 截图

桌面：

![工作台 M0-5](workbench-m0-5.png)

移动端 375px（已滚动到目标卡片）：

![工作台 M0-5 移动端](workbench-m0-5-mobile.png)

## 尚未完成

- 分派只产生 `run.deliver` 待投递项，尚未向会话投递工作单（M1-3）。
- 自动分派已由 M1-2 完成，工作单投递与回执已由 M1-3 完成，结构化工作单/汇报与报告必填已由 M1-4 完成，独立评审 Run 与评审结论已由 M1-5 完成，任务依赖与自动解锁已由 M1-6 完成，持久定时器、启动对账与异常收件箱已由 M1-7 完成，门禁、重试/超时策略配置、连续失败重派与暂停已由 M2-1 完成，见 [VERIFICATION-M1-2.md](VERIFICATION-M1-2.md)、[VERIFICATION-M1-3.md](VERIFICATION-M1-3.md)、[VERIFICATION-M1-4.md](VERIFICATION-M1-4.md)、[VERIFICATION-M1-5.md](VERIFICATION-M1-5.md)、[VERIFICATION-M1-6.md](VERIFICATION-M1-6.md)、[VERIFICATION-M1-7.md](VERIFICATION-M1-7.md) 与 [VERIFICATION-M2-1.md](VERIFICATION-M2-1.md)。
- 真实存储后端上的崩溃注入未在 M0-5 执行；M0-6 已用与 DSH JSON 后端相同原子写入形态的文件存储和真实 `SIGKILL` 补做验证，见 [VERIFICATION-M0-6.md](VERIFICATION-M0-6.md)。
- 安装、卸载、热更新与生命周期验证已由 M0-7 完成，见 [VERIFICATION-M0-7.md](VERIFICATION-M0-7.md)。
- 隔离 profile 的更新横幅仅用于说明本地 `link:` 安装限制，不作为 GitHub 一键升级的回归结果；`package.json` 版本仍为 0.1.1，未创建新的 Release。
