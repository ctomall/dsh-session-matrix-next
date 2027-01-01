# 工作台界面动效与 unslop 记录（M0-5）

实现时间：2027-01-01（Asia/Shanghai，UTC+8）  
环境：DSH `0.4.0-alpha.1`、隔离 `DSH_HOME`、自定义 web profile `next-m05`。  
使用技能：`ui-motion`（`/home/llama/.dsh/skills/ui-motion/`）与 `unslop`（`/home/llama/dsh-plugins/unslop-src/skills/unslop/`）。

## unslop 方向

- **Product.** 给单一 owner 在 DeepSeek Harness 里把目标拆成工作项、绑定会话席位并分派的控制台。
- **Character.** 安静、精确、像仪表。
- **World.** 夜班控制台/仪表台；石墨中性表面，少量语义信号色。
- **Moments.** 顶部的工作项状态轨是主要时刻；运行/投递状态行是同一语言的轻声重复。
- **Signature.** 8px 状态点，固定在状态轨、工作项行、运行行中表示同一套状态。

### 三行 token 契约

- **Palette.** 不新增颜色值，全部使用 DSH 主题 token：表面 `--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2`；文本 `--dsw-alias-label-primary`、`--dsw-alias-label-secondary`；边框 `--dsw-alias-border-l1`、`--dsw-alias-border-l2`；唯一强调色 `--dsw-alias-brand-primary`；成功/警告/错误只用于状态语义。
- **Type.** 字号 12 / 13 / 15 / 20 / 22 / 24；字重 400（默认）/ 500（标签、按钮）/ 600（标题与关键数字）；计数、进度、版本使用 `font-variant-numeric: tabular-nums`。不加载 webfont，沿用 DSH 的系统字体栈。
- **Spacing.** 4px 网格，使用 4 / 8 / 12 / 16 / 20 / 24 / 32 / 48；控件圆角 8、标签页 12、卡片/面板 16（移动端 12）、状态点圆形、状态/版本胶囊 999。动效统一使用 `cubic-bezier(0.22, 1, 0.36, 1)`。

### 改前审计

旧 `client.js` 的样式里没有 emoji、渐变或彩色光晕；主要问题是尺度不成体系，且新工作台还没有状态设计：

- `.smn-eyebrow`：10px、650 字重、全大写、`letter-spacing: .12em`。
- `.smn-title`：22px、680 字重。
- `.smn-btn`、`.smn-status`：7px 12px / 3px 8px 的内边距，状态字号 10.5px。
- `.smn-card`、`.smn-goal`：13px 圆角、15px 16px / 14px 16px 13px 内边距，与面板、输入框的圆角关系不成套。
- `.smn-input`、`.smn-goal-form`、`.smn-task`、`.smn-empty`：存在 34px 高与 11 / 13 / 16 / 18px 等零散间距。
- `.smn-progress > span` 用 `width` 过渡。
- 更新横幅所有状态都使用警告色；检查中、已是最新、安装方式不支持时也会抢走视觉焦点。
- 新工作台缺少空态、加载态、错误态和可访问的标签页结构。

### 九轮处理摘要

| 轮次 | 改动与取值 |
|---|---|
| 1. Spacing | 页边 32px（移动端 16px）；面板 20px（移动端 16px）；控件 36px；表单与列表内间隙 8 / 12px；工作台栅格与面板间隙 16px；全部落在 4px 网格。 |
| 2. Color | 全部回到 DSH 中性表面与三种文本角色；品牌色只用于主操作与“进行中/已分派/执行中”状态点；成功/警告/错误只表达语义；更新横幅在检查中、已是最新、安装不支持时改为中性，只有可用更新、升级中、需重启和错误使用 attention/error。 |
| 3. Icons | 不新增图标；保留侧栏现有线性图标；状态改用 8px 语义圆点，不使用 emoji 或每张卡片一个装饰图标。 |
| 4. Copy | 去掉 `SESSION MATRIX NEXT` 这类全大写眉题，改为“会话矩阵 Next”；标题改为“工作台”“目标与任务”；空/加载/错误/成功提示均给出可执行信息；不出现感叹号、夸张承诺或表情。 |
| 5. Type | 字重限制为 400 / 500 / 600；字号收拢到 12 / 13 / 15 / 20 / 22 / 24；去掉小字负字距与全大写追踪；数字统一 tabular。旧样式中的 10 / 10.5 / 11 / 11.5 / 12.5 / 14px 已替换为收纳后的字号，22px 用于移动端标题与状态轨计数，650 / 680 字重已移除。没有因字体族新增 type token；沿用 DSH 系统字体。 |
| 6. Layout | 工作台改为“项目概览 + 状态轨 → 两栏（目标/工作项、席位/运行）”；主操作只有“创建目标”；小于 900px 收为单栏，状态轨 7 → 4 → 2 列；375 / 768 / 1280 宽度均无横向溢出。 |
| 7. Details | 控件 8、面板 16（移动端 12）的嵌套圆角；所有按钮、输入、选择、标签具备 focus-visible；加载、空、错误、重试态接入；进度条由 width 过渡改为 `transform: scaleX()`。 |
| 8. Visuals | 仪表盘不需要生成图片。工作项状态轨就是产品自身的真实数据可视，未加入装饰性图形；因此没有图片生成提示词。 |
| 9. Motion | 主效果为分段标签指示器；另有按压反馈与进度条 transform 过渡；没有循环、弹入、视差或背景动画。 |

### 明确跳过

- RTL：当前界面为中文，方向和镜像由 DSH 宿主负责；未做自定义 RTL 改动。
- 独立 Storybook / 单文件 demo：工作台本身就是可运行的真实 DSH 隔离 profile 页面，直接接入真实组件并用 Chromium 验证，避免维护第二套结构。
- 开源动效库：没有引入；本效果只是现有 DOM 的 `transform` 过渡。

## ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 主效果：工作台 / 目标与任务切换 | `NAV-01`（`references/14-navigation-transitions.md`，分段标签） | 页面唯一的导航切换是两段标签；只移动指示器与切换选中文本，能让选中态明确，同时不引发内容区布局跳动。 |
| 辅助：按钮按压 | 库外推导（按压反馈） | 需要轻量反馈但不改变业务含义；采用 0.98 缩放，150ms，支持 reduced-motion。 |
| 辅助：进度条数据变化 | 库外推导（数据状态过渡） | 原实现用 width；改为 `scaleX` 的 200ms transform 过渡，避免布局重排。 |

### 六段式提示词（主效果）

```text
我想在 DSH Web Client 插件 client.js 里实现一个分段标签动效。

【效果】工作台 / 目标与任务 两段标签的选中指示器滑动。
【触发】点击标签按钮。
【过程】0–220ms：指示器从旧标签下方平移到新标签下方；选中文字同时切换颜色；内容面板直接切换。
【结束与反馈】停在目标标签下方；选中项明确；连续点击可中断并继续到最新目标。
【参数】时长 220ms；缓动 cubic-bezier(0.22, 1, 0.36, 1)；只改变 transform。
【约束】60fps；指示器运动只动 transform；选中文字颜色只做状态反馈；不影响标签内容布局；支持 prefers-reduced-motion；不阻塞命令和标签按钮。
【不要】瞬间跳变 / 硬切 / 动画 width 或 left / 循环回弹 / 内容整体飞入 / 颜色闪烁。
```

实现位置：`client.js` 的 `Tabs` 组件与 `.smn-tabs` / `.smn-tab-indicator` / `.smn-tab` 样式。指示器宽度按两列各占一半计算，选中状态通过 `translateX(0%)` / `translateX(100%)` 切换，不使用 JS 定时器。

### 验收结果

1. **触发即时、无硬切**：点击后指示器在过渡中位；查看 `client.js` 只在 transform 上过渡，没有 width/left。  
2. **时长与缓动**：真实 Chromium 测得 `transition-duration: 0.22s`、`transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1)`。1440 宽下指示器宽 175px；点击后约 40ms 的 transform 为 x=127.303，400ms 后为 x=175。  
3. **快速切换可重入**：按 30ms 间隔快速点击 6 次（目标与任务 → 工作台 → 目标与任务 → 工作台 → 工作台 → 目标与任务），350ms 后选中项为“目标与任务”，指示器与选中标签左边缘差值 0，控制台无错误。  
4. **减少动效**：`prefers-reduced-motion: reduce` 下指示器与按钮的 `transition-duration` 均为 `0s`；按钮按压 transform 关闭。  
5. **不造成布局跳动**：标签内容通过条件渲染切换；指示器只做 transform；375 / 768 / 1280 宽度下页面无横向溢出。  

### 辅助动效验收

- 按钮：`transform: scale(0.98)`，150ms transform 过渡；禁用态不可按压；减少动效时关闭。
- 进度条：填充宽度由 `transform: scaleX(0..1)` 表示，200ms transform 过渡；减少动效时关闭 transition；不改变容器布局。

## 真实页面证据

![工作台桌面截图](workbench-m0-5.png)

![工作台移动端 375px 截图](workbench-m0-5-mobile.png)

验证使用本地 `link:` 安装的隔离 profile，因此更新横幅显示“当前安装方式不支持一键升级”；这是 DSH 对本地链接安装的更新限制，不是 M0-5 页面错误。真实 DSH 的存储域、命令、持久化与响应式验证记录见 [VERIFICATION-M0-5.md](VERIFICATION-M0-5.md)。

## M1-7 异常收件箱与重试等待（2027-01-01）

沿用 M0-5 的 unslop 方向与三行 token 契约：安静、精确、像仪表；不新增颜色、字体或间距 token。新增的“异常收件箱”是工作台里唯一需要 owner 决定的语义区域，使用现有语义警告色表达 attention，其余表面与文字仍使用中性层。

### unslop 处理

- **位置**：项目概览下方、主栅格上方，优先于目标、席位与运行；空态只保留一行“没有需要你处理的事项”，避免大块黄色空面板。
- **颜色**：警告色只用于收件箱边框、浅底色混合与 8px 状态点；按钮沿用中性控件与现有品牌主操作，不使用渐变、光晕或彩色阴影。
- **文案**：标题“异常收件箱”；说明“需要你决定的异常和门禁；处理后引擎会继续推进。”；操作使用“批准 / 拒绝 / 重试 / 重新评审 / 解除阻塞 / 强制继续 / 取消工作项”；不使用感叹号、表情或模糊的“处理”按钮。
- **类型**：沿用 12 / 13 / 15 字号，标题 600、条目 500、说明 400；计数使用 `tabular-nums`；不新增字体。
- **间距与圆角**：面板 padding 20（移动端 16）、圆角 16（移动端 12）；条目 padding 12px 0、gap 12 / 8；操作区在 640px 以下占满一行并换行。全部落在 4px 网格。
- **状态**：有 open 异常时显示警告色；为空时切回中性边框。按钮覆盖 hover / active / disabled / focus-visible；提交时由页面级 busy 禁用所有操作，避免重复点击。
- **空/加载/失败**：收件箱空态独立于页面加载/错误态；页面级错误和通知仍在顶部显示；提交失败由页面错误条给出原因，revision 冲突时刷新最新状态。

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 主效果：工作台 / 目标与任务切换 | `NAV-01`（既有） | 页面导航保持不变。 |
| 收件箱条目进入 | 库外推导（列表项进入） | 新异常出现时把注意力引向收件箱，同时不引发内容区布局跳动；只做一次短促的淡入上移。 |
| 按钮反馈 | 库外推导（按压，既有） | 沿用既有 150ms `scale(0.98)` 与 hover/focus。 |

### 六段式提示词（收件箱条目进入，库外推导）

```text
我想在 DSH Web Client 插件 client.js 的异常收件箱里实现条目进入动效。

【效果】收件箱条目进入
【触发】工作台加载或刷新后，收件箱首次出现 open 异常条目
【过程】0–200ms：条目从 opacity 0、translateY(4px) 到 opacity 1、translateY(0)；每个条目最多错开 30ms，最多错开 4 项
【结束与反馈】停在原位；不改变布局高度；不阻塞按钮点击；无回弹
【参数】时长 200ms；缓动 cubic-bezier(0.22, 1, 0.36, 1)；stagger 30ms；最大延迟 120ms
【约束】只动 opacity / transform；不循环；支持 prefers-reduced-motion；快速刷新不叠加
【不要】瞬间出现 / 整页飞入 / 弹跳 / 闪烁 / 文字被遮挡 / 动画 width 或 height
```

实现位置：`client.js` 的 `InboxPanel` 与 `.smn-wb-inbox-item` 样式；`animationDelay` 按条目序号取 `Math.min(index, 4) * 30ms`。相同异常 ID 在 React 刷新中保留 key，不会重复触发进入动画；新异常才挂载并播放一次。

### 验收结果

1. 真实 Chromium 测得 `.smn-wb-inbox-item` 的 `animationName = smn-inbox-item-in`、`animationDuration = 0.2s`、`animationTimingFunction = cubic-bezier(0.22, 1, 0.36, 1)`、`animationDelay = 0.12s`；`prefers-reduced-motion: reduce` 下 `animationName = none`。
2. 动画只使用 `opacity` 与 `transform`，没有改变高度、top/left 或 margin；`min(index, 4) * 30ms` 的错落上限为 120ms。
3. 有 open 异常时显示警告色边框与浅底，空态切回中性；颜色全部来自 DSH 语义 token。
4. 按钮在 busy 时禁用，hover / active / focus-visible 沿用既有控件样式；快速重复点击不会重复提交。
5. 真实 DSH 1440px 截图：`workbench-m1-7.png`、`workbench-m1-7-gate.png`、`workbench-m1-7-resolved.png`；页面无 console/page 错误。
6. 真实 DSH 390px 测量在收件箱空态的工作台完成：`innerWidth = documentElement.scrollWidth = 390`，收件箱宽度 358px，无横向溢出；带多个收件箱条目的完整移动端交互留 M2-4。

## M2-1 调度策略与暂停（2027-01-01）

沿用 M0-5 与 M1-7 的 unslop 方向与三行 token 契约：安静、精确、像仪表；不新增颜色值、字体或间距 token。新增的“调度策略”是工作台里的中性策略配置面板，不新增主操作；异常收件箱仍是唯一需要 owner 决定的语义区域。

### unslop 处理

- **位置**：异常收件箱之后、主栅格（目标、席位、运行与待投递）之前。先处理异常，再调整自动推进的边界，最后查看运行。
- **主操作**：每屏唯一主操作仍是“创建目标”。保存策略使用普通 `.smn-btn`，不使用 `primary`；“暂停自动调度 / 恢复自动推进”也是普通按钮，避免与创建目标争抢注意力。
- **颜色**：面板表面、边框、输入与标签沿用中性层级；运行状态使用现有 success 状态点，暂停使用现有 warn 状态点；不新增渐变、光晕或彩色阴影。复选框使用既有 `--dsw-alias-brand-primary`。
- **类型**：沿用 12 / 13 / 15 字号；字段标签、提示与单位 12px，分组标题字重 500；数字使用 `font-variant-numeric: tabular-nums`；不新增字体。
- **间距与圆角**：面板沿用 `.smn-wb-panel`（padding 20、圆角 16；≤640px padding 16、圆角 12）；表单 gap 16、字段网格 gap 12、输入最小高 36；全部落在 4px 网格。
- **状态**：策略状态在“自动推进中”（success 点）与“自动推进已暂停”（warn 点）之间切换；项目 meta 同步显示“自动推进已暂停”；席位行显示“隔离中至 HH:MM”或“连续失败 N 次”；暂停/恢复与保存按钮在页面 busy 时禁用。
- **空/加载/失败**：策略面板在 core 未加载时不渲染，沿用页面加载态；表单非法值禁用保存并显示范围提示；保存失败沿用页面级错误条；未认证请求由 API 返回 401。
- **响应式**：表单双列（≥901px），≤900px 单列；字段网格按 `repeat(auto-fit, minmax(150px, 1fr))` 自适应；≤640px 保存按钮占满一行。

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 主效果：工作台 / 目标与任务切换 | `NAV-01`（既有） | 页面导航保持不变。 |
| 策略状态反馈（暂停 / 恢复） | 库外推导（状态反馈进入） | 暂停/恢复是同一面板内的小范围状态变化，不需要拉走注意力；用一次 200ms 的淡入 + 2px 上移确认新状态，不改变布局。 |
| 按钮反馈 | 库外推导（按压，既有） | 沿用既有 150ms `scale(0.98)` 与 hover/focus。 |

### 六段式提示词（策略状态反馈，库外推导）

```text
我想在 DSH Web Client 插件 client.js 的调度策略面板里实现一个策略状态反馈动效。

【效果】策略状态反馈进入
【触发】工作台加载或刷新后策略状态首次出现，或点击“暂停自动调度 / 恢复自动推进”后 schedule 改变导致状态节点以新 key 重挂载
【过程】0–200ms：状态文字从 opacity 0、translateY(2px) 到 opacity 1、translateY(0)；唯一的状态点随文字一起出现，其它字段和按钮不动
【结束与反馈】停在原位；不回弹；不阻塞按钮点击；不改变面板高度
【参数】时长 200ms；缓动 cubic-bezier(0.22, 1, 0.36, 1)；无 stagger
【约束】只动 opacity / transform；不循环；支持 prefers-reduced-motion；快速连续切换时由新状态替换旧状态，不叠加
【不要】瞬间出现 / 硬切 / 直接变色 / 整块面板飞入 / 布局跳动 / 闪烁 / 状态点单独旋转
```

实现位置：`client.js` 的 `PolicyPanel` 与 `.smn-policy-state` / `.smn-policy-state-enter` 样式；状态节点使用 `key: schedule`，`schedule` 变化时重挂载并播放一次。面板本身不加入场动画，避免策略配置与异常收件箱争夺注意力。

### 验收结果

1. 真实 Chromium 测得 `.smn-policy-state` 的 `animationName = smn-policy-state-in`、`animationDuration = 0.2s`、`animationTimingFunction = cubic-bezier(0.22, 1, 0.36, 1)`；动画只使用 `opacity` 与 `transform`，没有改变高度、top/left 或 margin。
2. `prefers-reduced-motion: reduce` 下状态 `animationName = none`、按钮 `transitionDuration = 0s`；普通状态下按钮过渡为 0.15s × 4，缓动与全站一致。
3. 375 / 390 / 768 / 1280 / 1440 宽度均满足 `document.documentElement.scrollWidth = innerWidth`，无横向溢出；1440 策略面板宽 1096px、双列各 519px；390 宽 358px、单列 324px。
4. “保存策略”使用普通 `.smn-btn`，不是 `primary`；合法表单保存后出现“策略已保存。”，非法值禁用保存并显示范围提示；状态语义只使用既有 success / warn token。
5. 真实 DSH 1440px 截图：`workbench-m2-1-policy.png`、`workbench-m2-1-paused-gate.png`、`workbench-m2-1-paused.png`、`workbench-m2-1-quarantine.png`；390px 策略面板：`workbench-m2-1-mobile.png`。
6. 页面无 pageerror；唯一出现的 console error 是验证脚本故意发出未认证 `fetch` 时浏览器记录的两条 401，不是页面自身请求。

## M2-2 预算与并发（2027-01-01）

沿用 M0-5 / M1-7 / M2-1 的 unslop 方向与三行 token 契约：安静、精确、像仪表；不新增颜色值、字体或间距 token。预算面板用于调整自动推进的成本与并发边界，不作为新的主操作，也不与异常收件箱争夺注意力。

### unslop 处理

- **位置**：调度策略面板之后、主栅格之前；异常收件箱仍在最前，预算面板排在策略面板之后，形成“异常 → 推进边界 → 成本边界 → 运行”的顺序。
- **主操作**：每屏唯一主操作仍是“创建目标”。预算保存与席位容量保存都使用普通 `.smn-btn`，不增加 primary 按钮。
- **颜色**：面板表面、输入、标签全部使用既有中性 token；预算告警块使用既有 warn 语义色的 5% 浅底与 40% 混合边框；项目 meta 只在状态文案中体现预算超限/接近上限，不新增色块。
- **类型**：沿用 12 / 13 / 15 字号；字段标签、单位、提示 12px，用量数字使用 `tabular-nums`；不加载字体。
- **间距与圆角**：面板沿用 `.smn-wb-panel` 的 padding 20 / 圆角 16（≤640px padding 16 / 圆角 12）；字段网格、告警块与用量行使用 4 / 8 / 12 / 16 间距；全部在 4px 网格。
- **状态**：预算面板在无告警、80% 警告、100%/上下文超限三种状态之间切换；超限时告警块显示具体指标与处理提示，项目 meta 显示“预算/上下文已达上限”；收件箱显示“预算告警 · 项目预算”与“知道了”；席位行显示“并发 N”。
- **空/加载/失败**：无席位时用量区显示“绑定席位后显示席位用量与上下文水位”；非法数值禁用保存并显示范围提示；保存失败沿用页面级错误条；未认证由 API 返回 401。
- **响应式**：预算面板在 ≥901px 为双列，≤900px 单列；字段网格按 `auto-fit, minmax(150px, 1fr)` 自适应；≤640px 保存按钮占满一行。

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 主效果：工作台 / 目标与任务切换 | `NAV-01`（既有） | 页面导航保持不变。 |
| 预算异常条目进入 | 库外推导（收件箱条目进入，M1-7 既有） | 项目级预算告警沿用同一条目进入动效，避免新增第二套列表动效。 |
| 预算超限暂停状态 | 库外推导（状态反馈，M2-1 既有） | 暂停/恢复仍使用同一状态反馈；本轮不新增动画。 |
| 按钮反馈 | 库外推导（按压，既有） | 沿用既有 150ms `scale(0.98)` 与 hover/focus。 |

### 动效决策

本轮不新增动效。预算告警块是静态状态块：不做呼吸、闪烁、脉冲或无限循环；数字超限时显示“已达上限”而不是持续变大的百分比；预算异常使用 M1-7 的 `.smn-wb-inbox-item` 进入动效，暂停状态使用 M2-1 的 `.smn-policy-state-enter`。这样成本告警不会变成持续干扰，符合“少打扰、可控”的方向。

### 验收结果

1. 预算告警块为静态状态块，没有 `animation` / 循环 / 闪烁；预算异常条目与暂停状态沿用既有动画类，`prefers-reduced-motion` 下仍由既有规则关闭。
2. 375 / 390 / 768 / 1280 / 1440 宽度均满足 `document.documentElement.scrollWidth = innerWidth`，无横向溢出；1440 预算面板宽 1096px、双列各 519px；390 宽 358px、单列 324px。
3. “保存预算”与“保存席位容量”均使用普通 `.smn-btn`；非法值禁用保存并显示范围提示；“知道了”只关闭预算异常，不自动恢复调度。
4. 真实 DSH 1440px 截图：`workbench-m2-2-budget.png`、`workbench-m2-2-paused.png`；390px 面板：`workbench-m2-2-mobile.png`。
5. 页面无 pageerror/console error。

## M2-3 项目约束分级（2027-01-01）

沿用 M0-5 / M1-7 / M2-1 / M2-2 的 unslop 方向与三行 token 契约：安静、精确、像仪表；不新增颜色值、字体或间距 token。项目规约面板用于查看与维护约束，不替代“创建目标”的主操作，也不与异常收件箱争夺注意力。

### unslop 处理

- **位置**：预算与并发面板之后、主栅格之前；顺序为“异常 → 推进边界 → 成本边界 → 规约 → 运行”。
- **主操作**：每屏唯一主操作仍是“创建目标”。约束的“添加约束”“保存修改”“取消编辑”“编辑”“删除”均使用普通 `.smn-btn` 或 quiet 按钮，不使用 primary。
- **颜色**：面板表面、边框、输入与标签全部使用既有中性 token；约束类型用既有语义点表达（强制拦截=error、报告校验=brand、人工门禁=warn、仅提示/评审=neutral），`评审必审` 与 `已停用` 使用中性描边胶囊，不新增渐变色、光晕或彩色阴影。
- **类型**：沿用 12 / 13 / 15 字号；约束标题 13px / 字重 500，类型标签、徽标、说明与元信息 12px；不加载字体。
- **间距与圆角**：面板沿用 `.smn-wb-panel` 的 padding 20 / 圆角 16（≤640px padding 16 / 圆角 12）；约束列表项 12px 垂直间距、8px 横向操作间距，表单字段沿用现有 `.smn-policy-fields` 网格；全部落在 4px 网格。
- **状态**：列表行显示类型语义点、类型标签、`评审必审`/`已停用` 徽标、作用域（“角色：全部”或具体角色）与类型摘要；面板 meta 显示“规约 vN · N 条”；编辑行切换为“保存修改/取消编辑”，表单校验不通过时禁用提交并显示提示；保存/删除失败沿用页面级错误条。
- **空/加载/失败**：无约束时显示“还没有项目约束”及四类说明；面板在 core 未加载时不渲染；非法字段禁用提交；未认证由 API 返回 401。
- **响应式**：字段网格按 `repeat(auto-fit, minmax(150px, 1fr))` 自适应；约束项在窄屏将操作区换行；≤640px 表单按钮占满一行。

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 主效果：工作台 / 目标与任务切换 | `NAV-01`（既有） | 页面导航保持不变。 |
| 约束新增/编辑/删除反馈 | 既有 notice 与表单状态 | 约束维护是低频配置操作；成功由页面 notice 与版本号变化确认，不增加列表入场或删除动画，避免把配置操作做成持续干扰。 |
| 样式反馈 | 既有按压与 hover/focus | 沿用既有 150ms `scale(0.98)` 与 focus-visible。 |

### 动效决策

本轮不新增动效。约束列表是静态列表，不做逐行入场、折叠、脉冲或删除滑出；添加/编辑/删除通过既有 `.smn-notice` 状态文案和“规约 vN”更新反馈。这样符合“少打扰、可控”的方向，也避免约束维护抢走工作项与异常处理的注意力。

### 验收结果

1. 真实 DSH 1440px 截图：`workbench-m2-3-constraints.png`（约束面板局部，1096×823）、`workbench-m2-3-workbench.png`（工作台全页，1440×1800）；390px 面板：`workbench-m2-3-mobile.png`（358×1207）。
2. 375 / 390 / 768 / 1280 / 1440 宽度均满足 `document.documentElement.scrollWidth = innerWidth`，无横向溢出；1440 约束面板宽 1096px，390 宽 358px。
3. 面板显示 `规约 v4 · 4 条`、四类约束、角色作用域与 `评审必审` 徽标；通过 UI 添加临时约束（v5）、编辑（v6）、删除（v7）后保留原 4 条，notice 分别为“约束已添加。”“约束已保存。”“约束已删除。”。
4. 所有约束保存/删除按钮为普通 `.smn-btn`/quiet，不是 primary；页面唯一主操作仍是“创建目标”。
5. 页面无 pageerror/console error。
