# M2-7 前端动效与界面打磨验证记录

验证时间：2027-01-01（Asia/Shanghai，UTC+8）；真实 DSH 证据生成于 `2027-01-01T05:00:35Z`，完成于 `2027-01-01T05:01:11Z`。<br>
DSH 版本：`0.4.0-alpha.1`；Node.js `v24.24.0`；Linux x64；Playwright Chromium 1260 headless。<br>
使用技能：`ui-motion`（方法、选型与验收）与 `unslop`（审计、方向、九轮打磨与清单）。unslop 作者 @heydamir，CC BY 4.0。<br>
范围：`client.js` 的插件客户端界面与动效；Host、领域模型和存储契约未变。工作台、旧“目标与任务”页、会话“工作”视图与移动端面板。

## 实现范围

### 头部与更新入口

- 删除页头右侧重复的“检查更新”按钮与版本胶囊；版本改为眉题中的普通文本“会话矩阵 Next v0.1.1”。
- 更新横幅保留为页面唯一的更新入口：默认“已是最新版本 / 当前安装方式不支持一键升级”收敛为高 54px 的安静单行；只有可用更新、升级中、上次升级结果与错误保留 attention / error 语义。
- 可用更新时“一键升级”使用 `.smn-btn.upgrade`（warn 语义填充）而不是 `.primary`；页面唯一主操作仍是“创建目标”。
- 删除页面底部两段开发者说明（`.smn-wb-note` 与 `.smn-foot`），把更新限制写进更新横幅本身的简短说明。

### 工作台首屏与折叠设置

- 桌面工作台将“调度策略 / 预算与并发 / 项目规约 / 诊断”收进默认收起的“策略与规约”`<details>`；摘要行显示“自动推进中 · 手动分派 · 预算正常 · 规约 v0”，展开后四个面板与既有内容保持不变。
- 移动端三个视图（工作台 / 目标与团队 / 策略与规约）保持不变；桌面折叠设置不进入移动端 DOM。
- 工作台主体包在 `.smn-wb-body` 中，只有数据到达后才挂载；详情抽屉放在主体外，避免进入动画的 `transform` 影响固定定位。
- 空收件箱只保留标题与“没有需要你处理的事”，去掉重复的“没有待处理”与说明；有异常时仍显示说明与“N 项待处理”。

### 类型、圆角、文案与细节

- 全部 11px 文本提升至 12px；移除会话标题的 `-0.01em` 负字距；主按钮字重回到 500，与其它按钮一致，层级交给颜色与填充。
- 版本胶囊与“升级中”胶囊改为普通文本；旧任务状态按钮 `.smn-status` 的圆角由 999 改为 8，约束徽标由 999 改为 6。
- 删减重复说明：工作台副标题缩短；“目标与任务”页的点击提示只保留在副标题，卡片说明不再重复；更新横幅说明缩短。
- 补齐 hover 反馈：标签页、移动端视图按钮与“策略与规约”摘要行；焦点环仍为 2px 品牌色。
- 动效参数全部外置为 CSS 变量：`--smn-ease`、`--smn-duration-fast`（150ms）、`--smn-duration-med`（200ms）、`--smn-duration-tab`（220ms）、`--smn-duration-sheet`（240ms）、`--smn-duration-enter`（240ms）、`--smn-press-scale`（0.98）、`--smn-stagger`（30ms）；收件箱错落通过 `--smn-item-index` 计算。
- 没有新增颜色、字体或间距 token；没有渐变、光晕、emoji、阴影（移动端详情抽屉的既有中性阴影除外）或循环动画；深色主题完全来自宿主 token。

### 新增动效（ui-motion）

`LOAD-04`（列表落位，库外推导为“工作台内容落位”）：数据到达、工作台主体首次挂载时，整体从 `opacity: 0`、`translateY(6px)` 进入 `opacity: 1`、`translateY(0)`，240ms，`cubic-bezier(0.22, 1, 0.36, 1)`，只播放一次。刷新与审批写入不重挂载、不重播；切换标签返回工作台会重新挂载并重播一次；`prefers-reduced-motion: reduce` 下 `animation-name: none`。

既有动效保持：`NAV-01` 分段标签指示器 220ms `transform`；收件箱条目 200ms 淡入上移、30ms 错落（最多 4 项）；调度状态 200ms 进入；移动端底部抽屉 240ms、遮罩 200ms；按钮按压 150ms `scale(0.98)`。

## 真实 DSH 验证

隔离 profile `next-m27`、2 个真实 DSH 会话、本地脚本化模型与临时探针；验证开始时项目包含 1 个目标、2 个席位、6 个工作项与 1 个待批准的人工门禁。脚本化模型只用于会话预热与已分派工作项的状态推进，本轮未调用外部模型供应商。共 **63 项检查全部通过**。

### 布局、文案与首屏

- 1440px：`documentElement.scrollWidth = innerWidth = 1440`，插件根 `scrollWidth = clientWidth = 1160`。
- 首屏：项目概览 y=243（高 221）、异常收件箱 y=480（高 163）、折叠“策略与规约” y=660（高 56）、主栅格 y=732；新建工作目标面板在首屏内（y=732 < 900）。
- 工作台根高度 **3265px → 1635px**（改前 3 个工作项、无待办收件箱；改后 6 个工作项，含 1 个待批门禁）；改前策略/预算/规约/诊断 4 个面板从首屏依次排到工作项之前，改后收进 56px 摘要行。
- 唯一更新入口：`.smn-update` 内 1 个“检查更新”按钮；页头无“检查更新”、无版本胶囊；更新默认态高 54px、class 含 `quiet`。
- 主操作只有“创建目标”；模拟“更新可用”响应时“一键升级”为 `.smn-btn.upgrade` 且不是 `.primary`，页面仍只有 1 个 primary。
- 页面无 11px 及以下文本、无渐变、无阴影、无负字距、无 emoji；字重只出现 400 / 500 / 600；状态轨在 1440px 保持 7 列。
- 策略与规约默认收起；展开后策略、预算、规约与诊断均存在且可见，可再次收起。
- 旧“目标与任务”页同样只有 1 个更新入口、无页头操作区、无 11px 以下文本、无横向溢出。
- 空收件箱：高 85px，文本为“异常收件箱 / 没有需要你处理的事”，无重复计数与说明。

### 动效

- `.smn-wb-body`：`animationName = smn-wb-enter`、`animationDuration = 0.24s`、`animationTimingFunction = cubic-bezier(0.22, 1, 0.36, 1)`、`animationIterationCount = 1`、`animationFillMode = both`。
- 首次加载仅 1 次 `smn-wb-enter` animationstart；点击“刷新”后不增加，审批写入刷新后也不增加。
- `.smn-tab-indicator`：`transitionDuration = 0.22s`、`transitionProperty = transform`、缓动一致；6 次连续快速切换后选中项与指示器左缘差 0px。
- `.smn-wb-inbox-item`：`smn-inbox-item-in`、0.2s、缓动一致；刷新不重播；`animationDelay` 由 `--smn-stagger × --smn-item-index` 得到。
- `.smn-policy-state-enter`：`smn-policy-state-in`、0.2s。
- 按钮：hover 背景色变化；按下时计算 `transform` 缩放至约 0.98，松开恢复 `none`；空标题时“创建目标”为 disabled 且透明度 0.45；Tab 键盘焦点得到 2px 实线焦点环。
- 移动详情：`.smn-sheet` 为 `smn-sheet-in` 0.24s、遮罩为 `smn-sheet-fade` 0.2s，同一缓动；打开时 `body.style.overflow = hidden`，Escape 关闭后恢复。
- 所有 `@keyframes` 只包含 `opacity` / `transform`，没有 width/height/top/left/margin/padding；页面没有 `animation-iteration-count` 非 1 的循环动画。
- `prefers-reduced-motion: reduce`：`.smn-wb-body`、`.smn-wb-inbox-item`、`.smn-policy-state-enter` 的 `animationName = none`；按钮与标签过渡为 `0s`；移动端抽屉与遮罩 `animationName = none`。

### 响应式与移动端

- 375 / 390 / 768 / 1280 / 1440 宽度下，工作台与“目标与任务”页均满足 `documentElement.scrollWidth = innerWidth` 且插件根 `scrollWidth ≤ clientWidth + 1`。
- 390px：移动三视图存在，桌面折叠设置组不渲染；可见按钮/选择/输入/摘要均 ≥ 44px；无 11px 以下文本；打开“目标与团队”“策略与规约”视图均无横向溢出。
- 390px：工作台默认视图可打开工作项底部详情；Escape 关闭并恢复滚动锁。

### 主题、状态回归与错误

- 深色主题（`prefers-color-scheme: dark`）：根背景 `rgb(21, 21, 23)`、前景 `rgb(249, 250, 251)`，无渐变、无横向溢出，唯一 primary 仍为“创建目标”。
- 拦截核心 bootstrap 失败：页面仍显示 `role="alert"` 的“无法读取工作台…”与“重试”，不渲染工作台主体；解除拦截后点击“重试”恢复主体。
- 无 pageerror；无意外 console error；仅 1 次主动注入的网络中止（预期 `net::ERR_FAILED`）。

## 截图

1440px：

- [改前首屏](workbench-m2-7-before.png)
- [改后首屏](workbench-m2-7-top.png)
- [策略与规约展开](workbench-m2-7-settings.png)
- [工作项与席位/运行](workbench-m2-7-work-items.png)
- [目标与任务](goals-m2-7.png)
- [模拟可用更新（一键升级不是 primary）](workbench-m2-7-update-available.png)
- [空收件箱](workbench-m2-7-empty-inbox.png)
- [深色主题](workbench-m2-7-dark.png)

390px：

- [工作台默认视图](workbench-m2-7-mobile.png)
- [目标与团队视图](workbench-m2-7-mobile-goals.png)
- [策略与规约视图](workbench-m2-7-mobile-policy.png)
- [底部工作项详情](workbench-m2-7-mobile-detail.png)

## 边界

- 本轮仅客户端与文档变更；`pnpm test` 保持 138 项通过，`pnpm run check` 通过；客户端布局、动效与状态在真实 DSH 浏览器中验证，Host 契约未变。
- `LOAD-04` 是本项目对“列表落位”的推导，不是原版视频提示词；六段式提示词与验收清单记录在 `docs/UI-MOTION.md`。
- 首次进入工作台/从其它标签返回工作台时内容进入动画会播放一次；刷新、审批写入与其它原地状态更新不重播。
- 桌面折叠设置是 M2-7 的布局整理；四个设置面板的内容、保存逻辑与权限不变，移动端三视图不变。诊断面板在折叠时仍保持挂载与只读读取。
- 深色主题通过 Chromium 的 `prefers-color-scheme: dark` 验证；没有新增主题切换控件。
- 本轮未重新执行 M1-8 的模型自主闭环与崩溃恢复，也未重复 M2-1 至 M2-6 的完整套件；只回归了核心读取失败/重试、空/加载/失败状态与移动端详情清理。

## 文件

- [client.js](../client.js)
- [docs/UI-MOTION.md](UI-MOTION.md)
- [docs/ROADMAP.md](ROADMAP.md)
- [docs/DETAIL.md](DETAIL.md)
- [M2-6 验证记录](VERIFICATION-M2-6.md)
