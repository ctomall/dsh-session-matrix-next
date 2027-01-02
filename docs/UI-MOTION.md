# 工作台界面动效与 unslop 记录

按里程碑追加：M0-5 建立方向与 token 契约，M1-7 / M2-1 / M2-2 / M2-3 复用体系，M2-4 移动端、M2-5 会话视图与诊断、M2-6 状态覆盖、M2-7 用 `ui-motion` 与 `unslop` 完成最终界面打磨，M3-1 按 `原型图-v6` 对齐设置页与诊断页，M3-2 在既有工作台内加入有界分页与加载更多（不新增页面），M3-3 在既有诊断页内加入只读运行指标区并实现日志/限流/可选通知（不新增页面），M3-4 在既有诊断页“维护操作”卡片内加入数据版本行与条件回滚入口（不新增页面、不新增动效），M3-5 在既有页头按原型 project pill 位置加入项目选择器与新建项目行内表单（不新增页面、不新增动效）。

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

## M2-4 移动端 390px 工作台（2027-01-01）

沿用 M0-5 的 unslop 方向与三行 token 契约（方向与检查清单参考 unslop，作者 @heydamir，CC BY 4.0）。本轮不改变品牌，而是把既有桌面工作台按手机阅读顺序重新编排。

### 方向（五问）

- **Product.** 单一 owner 在手机上查看待处理工作、处理门禁/异常并调整策略的会话矩阵工作台。
- **Character.** 安静、精确、列表优先。
- **World.** 夜班控制台/仪表台；石墨中性表面，少量语义信号色。
- **Moments.** 异常收件箱与底部工作项详情是主要时刻；策略与规约是安静的配置区。
- **Signature.** 8px 状态点，重复出现在收件箱、进行中、待安排、运行与详情状态中。

### 改前审计（390px）

- 桌面工作台的 7 步状态轨、策略、预算、规约面板与目标/席位/运行全部纵向堆叠，首屏需要长滚动才能到“收件箱”，不符合“390px 只保留收件箱 → 进行中 → 待安排”。
- 工作项行没有移动端详情入口；异常按钮、输入框、下拉框与标签页多为 36px 高，低于 44px 触控目标。
- 异常收件箱的“拒绝/取消工作项”直接执行，危险动作缺少二次确认。
- 长表单下方保存后的 notice/error 出现在页面最上方，移动端可能看不到反馈；后台采样推进 revision 时会直接显示冲突错误。
- 颜色、字体、状态点、空态与错误态沿用既有系统，没有 emoji、渐变、光晕或加载动画。

### 九轮处理摘要（本轮聚焦布局、触控与细节）

| 轮次 | 改动与取值 |
|---|---|
| 1. Spacing | 移动端控件 44px 高、工作项行 56px、折叠摘要 44px、移动视图按钮 44px；所有间距仍在 4px 网格。 |
| 2. Color | 不新增颜色 token；继续使用 DSH 中性表面与语义状态点；底部抽屉遮罩为中性黑 42% 透明度，不加彩色光晕。 |
| 3. Icons | 不新增图标或 emoji；详情入口使用文字“详情”，折叠状态使用“展开/收起”，状态继续使用 8px 语义点。 |
| 4. Copy | 使用“工作台 / 目标与团队 / 策略与规约”“确认拒绝？”“确认取消工作项？”等明确标签；空态给出“去创建目标”动作；不添加感叹号或夸张承诺。 |
| 5. Type | 沿用 12 / 13 / 15 字号；移动端标题仍由既有规则降为 22px；不加载字体。 |
| 6. Layout | ≤640px 提供三视图：工作台（默认，只保留收件箱、进行中、待安排与折叠已结束）、目标与团队、策略与规约；状态分布折叠；375/390 无横向溢出，≥768 回到桌面布局。 |
| 7. Details | 底部详情抽屉包含 grab 线、关闭按钮、`role="dialog"`、`aria-modal`、关闭后焦点与滚动恢复；触控目标 44px；卡片/面板圆角在移动端保持 12px。 |
| 8. Visuals | 仪表工作台不使用生成图片；工作项状态点与真实收件箱是唯一的数据可视。 |
| 9. Motion | 主效果是底部详情抽屉进入：200ms 遮罩淡入 + 240ms 抽屉上移 24px；视图切换只使用既有的颜色/边框反馈；无循环、无呼吸、无背景模糊。 |

### 明确跳过

- 底部导航与路由：移动端仍由顶部标签与工作台内分段控件切换视图，不新增独立底部导航，留给 M2-7 的全站前端打磨。
- 更新横幅折叠：页面头与 GitHub 更新横幅保持现状，本轮不改变全局 chrome。
- 抽屉拖拽：未实现手势拖拽关闭（EXP-01 的拖拽方向留待后续）；已实现关闭按钮、Escape 与遮罩点击关闭。

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 移动端底部详情抽屉进入 | `NAV-01`（底部弹窗，推导） | 从底部出现的抽屉让列表与详情保持空间连续性；只做一次短进入，不加回弹。 |
| 移动端视图切换 | 既有颜色/边框过渡（分段控件） | 与既有 tabs 语言一致；避免第二个滑动指示器或页面转场。 |
| 按钮反馈 | 既有按压与 focus-visible | 沿用既有 150ms `scale(0.98)` 与焦点环。 |
| 底部抽屉拖拽关闭 | 未选（`EXP-01` 方向留待 M2-7） | 本轮优先保证列表优先与可访问关闭路径，不引入手势拖拽。 |

### 六段式提示词（底部抽屉进入，按 NAV-01 推导）

```text
我想在 DSH Web Client 插件 client.js 的移动端工作台里实现一个底部详情抽屉进入动效。

【效果】底部工作项详情抽屉进入
【触发】点击移动端工作项的整行按钮
【过程】0–200ms 遮罩从 opacity 0 到 1；0–240ms 抽屉从 opacity 0、translateY(24px) 到 opacity 1、translateY(0)
【结束与反馈】停在视口底部；内容不滚动、不回弹；可通过“关闭”、Escape 或遮罩关闭
【参数】时长 200ms / 240ms；缓动 cubic-bezier(0.22, 1, 0.36, 1)；只动 opacity / transform
【约束】只动 opacity / transform；不改变布局；不阻塞列表点击；支持 prefers-reduced-motion；重复打开时由挂载重新播放，不叠加
【不要】瞬间弹出 / 硬切 / 弹性回弹 / 整页缩放 / 背景模糊 / 抽屉内容逐条飞入 / 循环

验收标准：
1. 打开后遮罩与抽屉都完成过渡，没有瞬间硬切。
2. 关闭后列表位置不变，页面不会滚动跳动。
3. prefers-reduced-motion 下动画退化为瞬时出现。
4. 关闭按钮、Escape 与遮罩都能关闭，且不遮挡文字。
```

实现位置：`client.js` 的 `MobileDetailSheet` 与 `.smn-sheet-backdrop` / `.smn-sheet` / `@keyframes smn-sheet-fade` / `@keyframes smn-sheet-in`；`prefers-reduced-motion` 规则关闭两个动画。

### 验收结果

1. 真实 Chromium 测得抽屉 `animationName = smn-sheet-in`、`animationDuration = 0.24s`、`animationTimingFunction = cubic-bezier(0.22, 1, 0.36, 1)`；遮罩为 200ms、同一缓动；只改变 `opacity` 与 `transform`。
2. `prefers-reduced-motion: reduce` 下抽屉与遮罩的 `animationName` 均为 `none`。
3. 关闭按钮与 `Escape` 均可关闭抽屉，关闭后 DOM 中没有 dialog；遮罩点击关闭已实现。
4. 390px 下三个视图的可见交互目标分别为 13 / 28 / 42 个，全部 ≥44px；目标与团队、策略与规约的表单在 375/390px 没有横向溢出。
5. 真实 DSH 截图：`workbench-m2-4-inbox.png`（390×1800，收件箱/进行中/待安排/已结束）、`workbench-m2-4-detail.png`（390×844，底部详情）、`workbench-m2-4-goals.png`（390×1800，目标与团队）、`workbench-m2-4-policy.png`（390×1800，策略与规约）、`workbench-m2-4-empty.png`（390×1800，空态）、`workbench-m2-4-error.png`（390×844，失败态）；团队面板细节另见 `workbench-m2-4-team.png`。
6. 页面无 pageerror 或意外 console error；验证中的浏览器网络日志只包含主动注入的失败请求与 stale revision 重试产生的预期 409。

## M2-5 会话内工作视图与诊断时间线（2027-01-01）

沿用 M0-5 / M2-4 的 unslop 方向与三行 token 契约（方向与检查清单参考 unslop，作者 @heydamir，CC BY 4.0）。本轮新增两个只读表面：会话头部的“工作”视图与工作台的折叠诊断面板；不新增动效。

### 方向（五问）

- **Product.** 在 DSH 会话内确认“这个会话现在负责什么”，以及在低频诊断中确认版本、投递、定时器、事件与最近错误。
- **Character.** 安静、精确、只读、列表优先。
- **World.** 同一套夜班控制台；会话视图是一张卡片，诊断是工作台设置区里的折叠仪表。
- **Moments.** 查看当前工作项与最近汇报、处理未绑定会话的加入、打开完整工作台定位工作项、展开诊断筛选时间线。
- **Signature.** 8px 状态点与“标签—值”式事实行；诊断时间线用等宽数字的 seq 与时间对齐。

### 改前审计

- 会话头部只有“对话 / 轨迹”，会话内没有当前席位、工作项、等待原因或最近汇报的只读入口。
- 工作台只有收件箱、目标、团队、策略、预算与规约，没有 revision、Outbox、定时器、事件保留量、最近错误与事件时间线。
- 会话视图若直接复用工作台根布局会出现页面级头部/标签与聊天输入，违背“只读当前席位与工作，不重复工作台全部功能”。
- 跨 slot 打开主面板没有工作项定位通道；需要在不写 URL 的前提下聚焦对应行。

### 处理摘要

| 轮次 | 改动与取值 |
|---|---|
| 1. Spacing | 会话卡片 padding 20（手机 16）；事实行 8/10/12px 间距；诊断格子 12px 间距；全部落在 4px 网格。 |
| 2. Color | 不新增颜色 token；沿用中性表面、边框与语义状态点；未绑定/失败/暂停复用现有 notice、error 与 warn 表面，不加渐变、光晕或彩色阴影。 |
| 3. Icons | 不新增图标或 emoji；继续使用 8px 状态点与文字动作（刷新、打开完整工作台、在工作台查看、重试）。 |
| 4. Copy | 使用“我的工作”“此会话尚未加入项目”“只读视图暂时不可用，请重试”“当前工作项还没有事件。”“已加入项目”等直接表述；不添加感叹号或夸张承诺。 |
| 5. Type | 会话标题 20px / 字重 600，工作项 14px，事实与摘要 12px，标签 11px；不加载字体。 |
| 6. Layout | 会话视图是一条只读卡片；当前职责与当前工作按列表纵向排列，390px 事实行改为 64px 标签列 + 值列；诊断在桌面位于项目规约之后、移动端位于“策略与规约”内，均为折叠 `<details>`；190px 自适应摘要格在 390px 变为单列。 |
| 7. Details | 未绑定视图提供角色选择、角色能力提示与席位名称；已绑定视图提供“打开完整工作台”和每项“在工作台查看”；工作台行聚焦时显示 2px 品牌色 focus ring；诊断筛选保留当前状态，空时间线有明确空态。 |
| 8. Visuals | 不新增插画、渐变、阴影或图片素材；诊断用细边框格子与分隔线维持信息密度。 |
| 9. Motion | 不新增任何动画或循环；折叠使用浏览器原生 `<details>`，没有自定义展开/收起动画；既有按钮过渡与 `prefers-reduced-motion` 规则不变。 |

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 会话“工作”视图出现 | 无（静态只读卡片） | 读取完成即渲染；会话视图的注意力应留给当前工作与等待原因，不做入场动画。 |
| 诊断展开/收起 | 浏览器原生 `<details>` | 低频诊断不需要额外交互动效；原生行为保留键盘与可访问性。 |
| 工作项跳转焦点 | 瞬时滚动 + focus ring（无动画） | 从会话视图跳到工作台是明确的任务切换；Instant scroll 与焦点环比平滑滚动更可预期，也避免在长列表中等待动画。 |
| 移动端会话视图与诊断 | 既有 44px 触控与颜色反馈 | 与 M2-4 的触控目标一致；不增加新的手势或循环提示。 |

### 动效决策

本轮不新增动效。会话视图与诊断面板都是读取型内容；折叠、筛选、失败重试和打开完整工作台通过 DOM 状态与页面切换反馈确认。`prefers-reduced-motion` 规则保持原样，且没有新增动画需要关闭。

### 验收结果

1. 真实 DSH 1440px 截图：`workbench-m2-5-session-running.png`（会话当前 Run/截止/等待）、`workbench-m2-5-session-report.png`（最新汇报）、`workbench-m2-5-session-unbound.png`（加入项目）、`workbench-m2-5-session-joined.png`（已加入）、`workbench-m2-5-focus.png`（工作台聚焦）、`workbench-m2-5-diagnostics.png`（诊断摘要/错误/时间线）、`workbench-m2-5-diagnostics-filtered.png`（工作项筛选）、`workbench-m2-5-timeline.png`（运行/评审时间线）、`workbench-m2-5-diagnostics-empty.png`（空时间线）。
2. 390px 截图：`workbench-m2-5-session-mobile.png`（会话“工作”视图）、`workbench-m2-5-diagnostics-mobile.png`（折叠诊断在策略与规约内）；`documentElement.scrollWidth = innerWidth = 390`，会话根 383/383，诊断面板宽 358px，无横向溢出。
3. 会话视图插件根内没有聊天输入、编辑或审批控件；工作台诊断面板只读，不出现任务处理按钮。
4. 390px 下会话视图按钮与诊断摘要/选择/刷新控件均达到 44px 最小高度；诊断时间线为原生 `<details>` 折叠，无循环动画或自动滚动。
5. 页面无 pageerror 或意外 console error；控制台只有两次主动注入的网络中止（会话视图与诊断读取失败测试）。

## M2-6 空/加载/失败态与卸载清理（2027-01-01）

沿用 M0-5 / M2-4 / M2-5 的 quiet console 方向与三行 token 契约。M2-6 不新增动效或视觉元素，改为把已有状态语言补完整，并把监听器、轮询与在途初始请求的清理写实。

### 方向（五问）

- **Product.** 在状态不确定时告诉 owner 正在发生什么、哪里失败、下一步去哪里。
- **Character.** 安静、明确、无惊吓。
- **World.** 同一套夜班控制台；加载是文字状态行，错误是可执行的重试。
- **Moments.** 空目标/空目标的下一步按钮、空列表的明确事实、失败后的恢复；不制造额外动效时刻。
- **Signature.** 8px 状态点、`role="status"` 的安静文字行与 2px focus ring。

### 改前审计

- 核心 bootstrap 失败有错误与重试，旧“目标与任务”页加载有文字但失败后没有重试按钮；会话列表读取中只体现在下拉选项里，失败后也没有独立重试。
- 空目标与空目标页只有事实文案，没有直接聚焦标题输入的动作；空收件箱文案与页面方案的“没有需要你处理的事”不一致。
- 诊断与会话工作视图的初始请求只设置了取消标记，未真正中止在途 `fetch`；用户离开页面后请求仍可能完成。
- 更新轮询、媒体查询、底部详情 keydown/滚动锁、工作台请求与聚焦 rAF 已有清理，但缺少浏览器级验证来证明卸载后它们确实停止。

### 处理摘要

| 轮次 | 改动与取值 |
|---|---|
| 1. Spacing | 不新增间距；空态动作沿用 `.smn-empty-actions` 的 8px 间距与 4px 网格。 |
| 2. Color | 不新增颜色；加载用 secondary 文本，错误沿用既有 error 表面，空态保持 dashed 中性边框。 |
| 3. Icons | 不新增图标或 emoji；动作使用文字按钮，状态仍为 8px 点。 |
| 4. Copy | 空收件箱改为“没有需要你处理的事”；新增“新建第一个目标”“创建第一个目标”；失败文案继续说明下一步。 |
| 5. Type | 不改变字号与字重；加载/错误沿用 12 / 13px。 |
| 6. Layout | 空态动作在事实文案下方，不增加新卡片；席位面板加载行放在席位列表位置，错误行在席位面板内。 |
| 7. Details | 加载行加 `role="status"`，错误块加 `role="alert"`；动作聚焦 `smn-objective-title` / `smn-goal-title`，使用瞬时滚动与 focus ring，不加入场动画。 |
| 8. Visuals | 不新增插画、骨架屏或 spinner；错误/加载/空态继续由文本与边框承担。 |
| 9. Motion | 不新增动画；loading 不是循环动画，错误不是闪烁；已有 150ms 按钮反馈、200ms 状态进入与 200/240ms 移动抽屉规则保持不变。 |

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 加载状态 | 无（静态文字行） | 需要说明状态，不需要用动画证明页面还活着；避免 spinner/骨架屏的循环或闪烁。 |
| 失败与重试 | 无（错误条 + 按钮） | 失败需要用户决策；动效会弱化问题的直接性。 |
| 空态下一步 | 瞬时滚动 + 聚焦 / focus ring（无动画） | 把用户送到输入框比播放入场更短；焦点环提供结果确认。 |
| 卸载清理 | 不可见（无退出动画） | 组件离开不需要退场逻辑；直接取消订阅、计时器与请求即可。 |

### 动效决策

本轮不新增动效，不修改 `prefers-reduced-motion` 规则。加载、空、失败状态通过文字、角色与 DOM 属性表达；清理通过取消监听器、停止轮询和中止初始请求实现。M2-7 才统一处理跨页面的动效与视觉打磨。

### 验收结果

1. 真实 DSH 1440px 截图：`workbench-m2-6-loading.png`、`workbench-m2-6-goals-loading.png`、`workbench-m2-6-empty.png`、`workbench-m2-6-empty-objectives.png`、`workbench-m2-6-goals-empty.png`、`workbench-m2-6-core-error.png`、`workbench-m2-6-sessions-error.png`、`workbench-m2-6-update-error.png`、`workbench-m2-6-session-loading.png`；390px：`workbench-m2-6-mobile-detail.png`。
2. 真实 DSH 验证 38 项检查全部通过：延迟加载、空态/下一步聚焦、核心/目标/会话/更新/诊断失败与重试、会话/诊断初始请求 `AbortError`、更新轮询卸载后不再新增请求、底部详情 keydown 计数与 body 滚动锁恢复。
3. 无 pageerror；控制台只有 5 次主动注入网络失败，无额外 console error。
4. 页面未新增 color、type、spacing 或 motion token；加载/空/失败状态不依赖动画。

## M2-7 前端动效与界面打磨（2027-01-01）

本轮同时加载 `ui-motion` 与 `unslop` 两个技能：先拍真实 DSH 页面并用 Chromium 取样，按 `signs.md` 做改前审计，再按九轮顺序（Spacing → Color → Icons → Copy → Type → Layout → Details → Visuals → Motion）打磨，最后按 `ui-motion` 的方法与验收清单选择并落地动效。方向与检查清单参考 unslop（作者 @heydamir，CC BY 4.0）。改前见 `workbench-m2-7-before.png`，改后见 `workbench-m2-7-top.png`。

### 方向（五问）

- **Product.** 给单一 owner 在 DeepSeek Harness 里处理待决定事项、维护目标/工作项并查看运行与投递的控制台。
- **Character.** 安静、精确、列表优先、像仪表。
- **World.** 夜班控制台/仪表台；石墨中性表面，颜色只落在状态点、图表与唯一强调色。
- **Moments.** 工作项状态轨、异常收件箱与工作项行是主要时刻；策略、预算、规约、诊断退到可展开的配置区。
- **Signature.** 8px 状态点与 12px 等宽数字；同一套状态点出现在状态轨、收件箱、工作项行、运行行与详情中。

### 三行 token 契约（最终复核）

- **Palette.** 不新增颜色值，全部使用 DSH 主题 token：表面 `--dsw-alias-bg-base` / `bg-layer-1` / `bg-layer-2`；文本 primary / secondary；边框 border-l1 / border-l2；唯一强调色 `--dsw-alias-brand-primary`；success / warn / error 仅用于状态语义。没有渐变、彩色阴影、光晕或彩色洗底。
- **Type.** 字号 12 / 13 / 15 / 20 / 22 / 24；字重 400 / 500 / 600；计数、版本、时间与诊断序号使用 `font-variant-numeric: tabular-nums`。不加载 webfont，沿用 DSH 系统字体栈。11px 已全部移除；不再使用负字距。
- **Spacing.** 4px 网格，使用 4 / 8 / 12 / 16 / 20 / 24 / 32 / 48；控件圆角 8、标签页 12、卡片/面板 16（≤640px 12）、小徽标 6、状态点圆形；动效参数外置为 `--smn-ease`、`--smn-duration-fast/med/tab/sheet/enter`、`--smn-press-scale`、`--smn-stagger`。

### 改前审计（真实 DSH 1440px / 390px 与 probe）

- **重复更新入口**：`.smn-head-side` 有“检查更新”，`.smn-update` 里又有“检查更新”；默认“安装不支持”状态仍是一张 66px 高、两行文字 + 按钮的卡片；`.smn-version` 是 999px 胶囊（24px 高）。
- **首屏被配置区占满**：`.smn-wb` 子节点顺序为 overview → inbox → policy（471px）→ budget → constraint → diagnostics → grid → note；页面根高 3265px，`.smn-wb-note` 在 y=3125、`.smn-foot` 在 y=3186，真正的工作项列表在首屏之后。
- **小字与字重不一致**：probe 在 1440px 采到 30+ 个 11px 叶子文本（诊断标签/副文、时间线 seq/时间/元信息、会话事实与字段提示等）；`.smn-session-title` 带 `-0.01em` 负字距；`.smn-btn.primary` 字重 600，其它按钮为 500。
- **圆角不成组**：`.smn-version`、`.smn-status`、`.smn-constraint-badge` 都是 999px 全胶囊，而控件为 8、面板为 16。
- **文案冗余**：工作台底部有一段开发者说明，页脚又有一段更新机制说明；旧目标页副标题与卡片说明重复点击提示；空收件箱同时出现“没有待处理”、说明与“没有需要你处理的事”。
- **动效参数与状态**：150 / 200 / 220 / 240ms、`scale(.98)` 与 30ms 错落写死在规则里；加载行切到内容主体没有过渡（改前页面上只有策略状态 200ms 动画在跑）；标签与移动视图按钮没有 hover 颜色反馈。没有 emoji、渐变、光晕、循环动画或彩色阴影。

### 九轮处理摘要

| 轮次 | 改动与取值 |
|---|---|
| 1. Spacing | 不新增间距；折叠摘要 56px 高、展开后四个面板保持 16px 间距；空收件箱收为 85px；改前 3265px（3 个工作项、无待办收件箱）→ 改后 1635px（6 个工作项，含 1 个待批门禁）。 |
| 2. Color | 不新增颜色；更新默认态改为中性 `quiet`，可用更新/升级中/结果/错误才使用 warn/error 语义；“一键升级”改为 warn 填充的提示按钮而不是品牌 primary；深色主题只走宿主 token。 |
| 3. Icons | 不新增图标或 emoji；继续使用 8px 状态点与文字动作；删除无功能的页头操作区。 |
| 4. Copy | 更新检查加载改为“正在检查更新…”；不支持安装缩为“从 GitHub 地址安装后可启用”；已是最新合并为“已是最新版本 · v0.1.1”；可用更新说明缩短；工作台副标题缩短；目标页点击提示只保留一处；删除 `.smn-wb-note` 与 `.smn-foot`；空收件箱只保留结论。 |
| 5. Type | 11px 全部提升为 12px：`.smn-status`、`.smn-session-fact dt`、`.smn-session-report-label`、`.smn-session-field-hint`、`.smn-session-join-note`、`.smn-diagnostic-label`、`.smn-diagnostic-sub`、`.smn-diagnostics-error-source`、`.smn-timeline-seq`、`.smn-timeline-time`、`.smn-timeline-meta`；`.smn-session-title` 字距归 0；主按钮字重 500；字重保持 400 / 500 / 600，数字保持 tabular。没有替换字体族。 |
| 6. Layout | 桌面把策略、预算、规约、诊断收进默认收起的“策略与规约”`<details>`，摘要显示“自动推进中 · 手动分派 · 预算正常 · 规约 v0”；主栅格与“新建工作目标”进入首屏（y=732 < 900）；移动端三视图不变；375/768/1280/1440 全部无横向溢出。 |
| 7. Details | 版本胶囊与“升级中”改普通文本；`.smn-status` 圆角 8、`.smn-constraint-badge` 圆角 6；标签、移动视图按钮与设置摘要补 hover；主操作只有“创建目标”，更新可用时“一键升级”不是 primary；焦点环 2px、禁用透明度 0.45、按压 scale 0.98 保持。 |
| 8. Visuals | 不生成图片、不加插画；状态轨仍是产品自身唯一的数据时刻；不添加装饰图形或假数据。 |
| 9. Motion | 新 `LOAD-04` 推导“工作台内容落位”，240ms、6px、只动 opacity/transform；动效参数全部外置为 CSS 变量；reduced-motion 覆盖新类；既有标签、收件箱、策略状态、移动抽屉与按压动效保留。 |

### 明确跳过

- RTL：界面为中文，方向与宿主一致；未做自定义镜像。
- 独立 Storybook / 单文件 demo：真实 DSH 隔离 profile 就是可运行页面，直接验证真实组件。
- 开源动效库：没有新增依赖；所有效果用 CSS `transform` / `opacity`。
- Story video / 图片生成：unslop 的 Story video 录制器未随包提供（需要额外安装 Playwright 与 ffmpeg）；仪表盘不需要生成图片，也没有图片提示词。

### ui-motion 选型

| 用途 | 选型 | 理由 |
|---|---|---|
| 本轮主效果：工作台内容落位 | `LOAD-04`（列表落位，库外推导） | 从“正在读取工作台…”切到内容主体是一次状态切换；整体一次短落位即可说明内容到达，不把每张卡做成入场。 |
| 标签切换 | `NAV-01`（既有） | 两段标签唯一导航；指示器滑动保持 220ms。 |
| 收件箱条目 | 库外推导（M1-7 既有） | 新异常出现时 200ms 淡入 + 4px 上移、30ms 错落，保留并改为 CSS 变量驱动。 |
| 策略状态 | 库外推导（M2-1 既有） | 暂停/恢复的状态反馈 200ms 淡入 + 2px 上移，保留。 |
| 移动端底部抽屉 | `NAV-01` 底部弹窗（M2-4 既有） | 遮罩 200ms + 抽屉 240ms，同一缓动，保留。 |
| 按压反馈 | 库外推导（M0-5 既有） | 150ms `scale(0.98)`，只动 transform。 |

### 六段式提示词（工作台内容落位，按 LOAD-04 推导）

```text
我想在 DSH Web Client 插件 client.js 里实现工作台内容落位。

【效果】工作台内容落位
【触发】core bootstrap 首次到达、工作台主体挂载；从其它页签返回工作台时重新挂载
【过程】0–240ms：整体从 opacity 0、translateY(6px) 到 opacity 1、translateY(0)；不做逐卡错落，不改变布局高度
【结束与反馈】停在原位；不回弹；不阻塞按钮；刷新和审批写入不重播
【参数】时长 240ms；缓动 cubic-bezier(0.22, 1, 0.36, 1)；位移 6px；只播放一次
【约束】60fps；只动 opacity / transform；不影响布局；支持 prefers-reduced-motion；不阻塞主操作
【不要】瞬间出现 / 硬切 / 整页从不同方向飞入 / 卡片弹跳 / 动画 width 或 height / 循环
```

实现位置：`client.js` 的 `.smn-wb-body` 与 `@keyframes smn-wb-enter`；参数变量 `--smn-duration-enter`（240ms）、`--smn-ease` 与 6px 位移；`prefers-reduced-motion: reduce` 下关闭。

### 验收总结（M2-7）

1. 真实 DSH 1440px 首屏：根高 1635px、主栅格 y=732，首屏可见“新建工作目标”；更新入口 1 个、默认态高 54px；策略与规约默认收起，展开后四个面板完好。
2. 无 11px 以下文本、无渐变/阴影/emoji/负字距/循环动画；字重 400 / 500 / 600；唯一 primary 为“创建目标”，模拟更新可用时“一键升级”仍不是 primary。
3. 动效：`.smn-wb-body` 0.24s、`cubic-bezier(0.22, 1, 0.36, 1)`、只播一次；刷新与审批后 animationstart 不增加；标签、收件箱、策略状态、抽屉和按压的既有值与 M0-5/M1-7/M2-1/M2-4 一致；所有 keyframes 只含 opacity/transform。
4. `prefers-reduced-motion` 下进入、收件箱、策略状态、抽屉与按钮/标签过渡全部关闭；移动详情 Escape 关闭并恢复滚动锁。
5. 375 / 390 / 768 / 1280 / 1440 下工作台与目标页无横向溢出；390px 触控目标全部 ≥ 44px；深色主题只显示宿主 token；无 pageerror，无意外 console error（仅 1 次注入的网络中止）。
6. 截图：`workbench-m2-7-before.png`、`workbench-m2-7-top.png`、`workbench-m2-7-settings.png`、`workbench-m2-7-work-items.png`、`goals-m2-7.png`、`workbench-m2-7-update-available.png`、`workbench-m2-7-empty-inbox.png`、`workbench-m2-7-dark.png`、`workbench-m2-7-mobile.png`、`workbench-m2-7-mobile-goals.png`、`workbench-m2-7-mobile-policy.png`、`workbench-m2-7-mobile-detail.png`。完整记录见 [VERIFICATION-M2-7.md](VERIFICATION-M2-7.md)。

## M3-1 设置页与诊断页原型对齐（2027-01-01）

本轮按 `原型图-v6/settings.html`、`settings.css` 与四张设置截图对齐界面。**M2-7 中“策略与规约折叠在工作台内”和“移动端三视图”的描述已被此轮界面取代**；M2-7 记录保留为当时的历史验收。工作台本身（KPI、环图、目标流程）与旧的“目标与任务”页在本轮（M3-1）不在范围，未按 v3/v4 原型整体重做；这一范围限制已在 2027-01-01 的 v3–v6 原型对齐补充中修正，见文末。

### 对齐内容

- **一级页签**：顶部改为“工作台 / 目标与任务 / 设置”三个页签；指示器宽度按 `--smn-tab-count` 等分，切换仍使用 `--smn-duration-tab`（220ms）。
- **设置页**：沿用原型的两栏结构（188px 左侧分类 + 右侧内容，间距 24px）。分类为“策略与自动化 / 项目规约 / 诊断”；桌面导航为 `aria-current="page"`，≤900px 隐藏左侧导航、显示 3 列顶部分段（`role="tab"` + `aria-selected`）。三个视图始终挂载，用 `hidden` 切换，保留表单输入与诊断请求状态。
- **内容迁移**：策略与预算迁入“策略与自动化”；项目规约迁入“项目规约”（内嵌标题“当前约束”）；诊断迁入“诊断”；工作台桌面不再有折叠设置，移动工作台收敛为“工作台 / 目标与团队”两个视图。
- **诊断页**：页头“诊断”+ 说明 + “只读”徽标；5 张摘要卡（项目 revision / 调度状态 / Outbox / 定时器 / 事件保留）各带 6px 分类圆点、20px/600 数值与 12px 说明；“最近错误”与“维护操作”双卡；维护项为“标题 + 说明 + 右侧执行按钮”，确认内联展示；维护结果显示在卡片内；底部“时间线”卡保留筛选、刷新与压缩说明。

### 与原型不一致之处（如实记录）

- 未新增原型中的“团队”一级页签；“目标与任务”也仍是旧的表单页，未改成原型目标页（两者已在 2027-01-01 的 v3–v6 原型对齐补充中补齐）。
- 策略与自动化页新增“事件保留”分组（事件最长保留 / 事件数量上限），这是 M3-1 的可配置性需求，`原型图-v6` 策略页没有该字段。
- 诊断“对账在途投递”的说明为“结算终态投递并重新排队过期租约；不直接提示会话”，不包含原型文案里的“补记回执”。
- 原型导航说明与部分诊断文案为演示文本；实现文案以当前行为为准，并保持 12px 最小字号。

### 三行 token 契约（M3-1 增量）

- **Palette.** 不新增原始颜色值；诊断分类圆点使用 DSH 已有状态 token：`--dsw-alias-state-business-primary`（revision/Outbox 正常）、`success-primary`（调度运行）、`done-primary`（定时器）、`warn-primary`（事件保留/暂停/待处理）、`error-primary`（Outbox 失败）。其余表面、文本、边框与强调色沿用既有 token。
- **Type.** 字号保持 12 / 13 / 15 / 20 / 22 / 24；新增 `.smn-diag-value` 20px/600、`.smn-settings-heading` 20px/600、`.smn-diag-action-title` 13px/500；最小字号 12px 不变。
- **Spacing / Icons.** 仍为 4px 网格；新增 5 个 16px 线性 SVG 图标（sliders / shield / pulse / shieldAlert / refresh），`stroke-width: 1.5`、`currentColor`，不使用位图或 emoji。设置导航项最小高 40px（移动分段 44px），诊断分类卡圆角 12、卡片圆角 16，与既有体系一致。

### 动效

不新增关键帧或循环动画：设置分类切换复用既有 150ms 背景/文字过渡（`--smn-duration-fast` + `--smn-ease`），页签指示器滑动沿用 `NAV-01` 的 `--smn-duration-tab`；`prefers-reduced-motion: reduce` 已覆盖 `.smn-settings-nav-item` 与 `.smn-settings-segment`（过渡设为 `none`）以及既有的页签指示器。视图切换不做淡入/滑出，只用 `hidden` 立即切换，避免长表单重复入场。

### 验收总结（M3-1 UI）

1. 真实 DSH 1440px：顶部为三个页签；工作台 DOM 无 `.smn-wb-settings` / 折叠诊断；设置页左侧 3 个分类、诊断页 5 张摘要卡 + 3 张卡、3 个“执行”按钮（`aria-label` 为“执行：…”）。
2. 390px：设置页隐藏左侧导航，3 个分段高度均为 44px；策略与自动化保留字段值为 `0 / 6`、无横向溢出；诊断维护按钮高度均为 44px；移动工作台只有“工作台 / 目标与团队”两个视图。
3. 修复过程中确认的布局：桌面导航列 188px 下“策略与自动化”+ 元信息“推进中”不再换行；诊断摘要卡桌面 5 列、≤640px 2 列且第 5 张跨两列；双卡在 ≤640px 堆叠为单列。
4. 页面无 pageerror、无 console error。
5. 截图：`settings-m3-1-strategy.png`、`settings-m3-1-retention.png`、`settings-m3-1-diagnostics.png`、`settings-m3-1-maintenance.png`、`settings-m3-1-mobile-strategy.png`、`settings-m3-1-mobile.png`、`settings-m3-1-after-restart.png`。完整记录见 [VERIFICATION-M3-1.md](VERIFICATION-M3-1.md)。


## M3-2 容量分页与既有页面约束（2027-01-01）

本轮不新增页面、导航或视觉方向；遵循“优先使用原型页面、禁止自行设计新页面”的约束。2000 工作项/1e5 事件的首屏预算通过服务端有界视图与工作台内分页解决，没有为性能另做仪表盘或新页面。

### 交互与布局

- 工作台首屏只渲染当前页 50 个工作项；目标卡片进度、状态轨总数、运行/投递计数使用服务端全量计数，因此不会把“当前已加载 50 项”误显示成项目总数。
- 现有目标卡片列表末尾追加一个 `.smn-wb-more` 区域：左侧沿用 `.smn-btn` 的“加载更多工作项”，右侧 12px secondary 文案“已显示 50 / 2000 个工作项”；加载后追加下一页并更新文案；全部加载后该区域隐藏。
- 新增工作项后，客户端读取命令返回的 `workItemId` 并自动加载包含该工作项的页面；后端聚焦页把工作项放在页面中部，末页向末尾对齐，避免新建项单独成页。
- 设置诊断页的工作项筛选通过诊断接口的 `includeOptions=1` 取得全量选项，不受工作台分页影响。
- 未新增页签、弹窗、抽屉或路由；未改变 1440/390px 的既有工作台、设置页和移动端分组结构。

### 三行 token 契约（M3-2 增量）

- **Palette.** 不新增颜色；`.smn-wb-more` 使用既有 `--dsw-alias-border-l2`（虚线边框）、`--dsw-alias-bg-layer-1` 与 `--dsw-alias-label-secondary`。
- **Type.** 不新增字号；提示保持 12px，按钮沿用既有 13px/500。
- **Spacing / Motion.** 4px 网格；分页区 12px 内边距、12px 圆角；不新增动画、关键帧或过渡，加载更多只做列表追加与文案更新，不重播 `.smn-wb-body` 进入动画，`prefers-reduced-motion` 既有规则不变。

### 验收总结（M3-2 UI）

1. 真实 DSH 首屏（2000 项）：请求 `?view=workbench&itemLimit=50` 响应 33,690 字节（<200KB），点击插件到工作台可见 162ms（试跑 389ms）；首屏 50 行，状态轨“2000 项”，目标进度“0 / 2000 完成”。
2. 加载更多：100 行，“已显示 100 / 2000 个工作项”；第二页请求带游标且 33,701 字节。
3. 大规模项目新增工作项：1905ms 内提交并定位到新项所在页（50 行上下文），状态轨/进度变为 2001。
4. 390px：首屏 50 行、分组计数 0/2001、按钮高度 44px、加载更多后 100 行、无横向溢出。
5. 页面无 pageerror/console error。完整记录见 [VERIFICATION-M3-2.md](VERIFICATION-M3-2.md)，截图 `workbench-m3-2-first-screen.png`、`workbench-m3-2-load-more.png`、`workbench-m3-2-after-create.png`、`workbench-m3-2-mobile.png`、`workbench-m3-2-mobile-more.png`。


## M3-3 诊断指标、日志、限流与通知（2027-01-01）

本轮仍遵守“优先使用原型页面、禁止自行设计新页面”：没有新增页签、导航、弹窗或路由。运行指标以只读区块追加在既有“设置 → 诊断”页面内，位于“最近错误/维护操作”双卡与“事件时间线”之间，沿用同一诊断卡片样式。

### 界面增量

- “运行指标”卡片使用 `.smn-diag-card smn-diag-metrics`，标题带既有 `pulse` 线图标与“只读”提示；卡片内 8 个指标项：工作项、运行与回执、重试与异常、Outbox、定时器、Actor 队列、预算、通知。
- 指标项使用既有字号与层级：12px secondary 标签/说明、13px/500 数值（等宽数字），1px `border-l1` 分隔线，卡片圆角 16px；1440px 每行自适应 5/3 列，390px 自动变为 2 列，无横向溢出。
- 指标区只展示计数、时长、ID 与短状态，不显示报告正文、工作项说明或会话内容；诊断页原有 3 个设置分类、5 张摘要卡、最近错误、维护操作与时间线保持原结构。

### 三行 token 契约（M3-3 增量）

- **Palette.** 不新增颜色；指标卡片沿用 `--dsw-alias-bg-layer-1`、`--dsw-alias-border-l1`、`--dsw-alias-label-secondary` 与 primary 文本。
- **Type.** 不新增字号；沿用 12px 说明与 13px 数值，数字使用 `tabular-nums`。
- **Spacing / Motion.** 4px 网格；指标网格 10px/16px 间隙；不新增动画、过渡或关键帧；加载/刷新诊断仍使用既有文字状态与 `role=status`。

### 验收总结（M3-3 UI）

1. 真实 DSH 1440px：页签仍为“工作台 / 目标与任务 / 设置”，设置分类仍为 3 个，诊断页 5 张摘要卡 + 8 项运行指标；“工作项 2 项”“异常 1 待处理”“通知 已启用 / webhook · 已发送 1 · 失败 0 · 丢弃 0”等与服务端指标一致。
2. 390px：三个设置分段高度均 44px，指标区可见且无横向溢出；诊断指标项仍为 8 项。
3. 指标卡不包含工作项说明/验收标准/报文内容；页面无 pageerror/console error。
4. 截图：`settings-m3-3-metrics.png`、`settings-m3-3-metrics-mobile.png`。完整记录见 [VERIFICATION-M3-3.md](VERIFICATION-M3-3.md)。


## M3-4 数据版本与条件回滚（2027-01-01）

本轮仍遵守“优先使用原型页面、禁止自行设计新页面”：没有新增页签、导航、弹窗或路由。数据版本信息与条件回滚入口追加在既有“设置 → 诊断 → 维护操作”卡片内，位于该卡片标题与维护动作列表之间。

### 界面增量

- 维护操作卡片内新增 `.smn-diag-data-version` 信息块：第一行 `.smn-diag-data-version-title` 显示“数据版本：聚合 v3 · 读写”或“聚合 v3 · 存储 v2 · 只读”；第二行沿用 `.smn-diagnostic-sub` 显示迁移状态、备份可用性与回滚条件说明。信息块为 1px `border-l1`、8px 圆角、`--dsw-alias-bg-base` 背景，12px 字号与现有诊断卡片一致。
- “回滚迁移”仅在 `dataVersion.rollback.available` 为真时出现在维护动作列表末尾，复用现有“执行”按钮、行内 `.smn-diag-confirm` 二次确认与 `runMaintenance`/notice 反馈；不可用时完全不显示，不用禁用按钮占位。
- 回滚后同一位置显示只读版本行、提示“已回滚迁移，请切换到上一版本插件后重启”，维护动作列表恢复原有三项；诊断页原有 5 张摘要卡、最近错误、维护操作、运行指标与事件时间线保持。

### 三行 token 契约（M3-4 增量）

- **Palette.** 不新增颜色；信息块沿用 `--dsw-alias-bg-base`、`--dsw-alias-border-l1`、`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`。
- **Type.** 不新增字号；标题 12px/500、说明 12px，沿用既有行高。
- **Spacing / Motion.** 4px 网格，12px 内边距与 8px 圆角；不新增动画、过渡或关键帧；回滚确认与结果提示沿用既有诊断交互，加载/刷新文案仍不引入新动效。

### 验收总结（M3-4 UI）

1. 真实 DSH 1440px：页签仍为“工作台 / 目标与任务 / 设置”，设置分类仍为 3 个；诊断页显示“数据版本：聚合 v3 · 读写”、迁移说明与“回滚迁移”入口，无横向溢出。
2. 390px：数据版本信息块可见，无横向溢出；维护按钮保持 44px 触控目标。
3. 回滚确认后：提示“迁移已回滚”，版本行变为“聚合 v3 · 存储 v2 · 只读”，回滚入口消失；无 pageerror/console error。
4. 截图：`settings-m3-4-data-version.png`、`settings-m3-4-data-version-mobile.png`、`settings-m3-4-rollback.png`。完整记录见 [VERIFICATION-M3-4.md](VERIFICATION-M3-4.md)，规范见 [DATA-VERSIONING.md](DATA-VERSIONING.md)。


## M3-5 多项目页头选择与新建项目（2027-01-01）

本轮继续遵守“优先使用原型页面、禁止自行设计新页面”：没有新增页签、导航、弹窗或路由。项目选择器放在 `原型图-v6` 页头标题旁的项目胶囊（project pill）位置；原型未给出新建项目的表单，因此在同一页头标题区追加了行内“新建项目”表单（一个名称、一个可选的目录输入和创建按钮），不跳转新页面。

### 界面增量

- 页头标题行 `.smn-title-row` 在“工作台/设置”页签显示项目选择器 `#smn-project-select`（`.smn-select.smn-project-select`）与普通按钮“新建项目/取消新建”；“目标与任务”旧页签仍为全局数据，因此不显示项目选择器。
- “新建项目”触及后，在页头副标题下方展开 `.smn-project-create` 行内表单：项目名称（必填，最长 120）、项目目录（可选，占位“工作产物目录”）与主按钮“创建项目”；失败信息显示在表单内，成功后关闭表单并切换到新项目。
- 选择器切换项目时清空项目相关视图并重新读取工作台/设置/诊断；项目选择值保存在浏览器本地，供下次打开恢复。会话内“工作”视图未绑定时，原只读项目文本改为项目下拉，复用既有加入表单与错误/提示区域。
- 未新增动效：选择器复用 `.smn-select` 既有 focus/disabled/移动端 44px 规则；按钮复用 `.smn-btn` 的 hover/active/focus/disabled；表单只使用 4px 网格的 8/12px 间距与既有 8px 圆角、1px 边框、DSH 表面与错误语义色。

### 三行 token 契约（M3-5 增量）

- **Palette.** 不新增颜色；选择器与行内表单沿用 `--dsw-alias-bg-layer-1`、`--dsw-alias-border-l1/l2`、`--dsw-alias-label-primary/secondary`、`--dsw-alias-state-error-primary`。
- **Type.** 不新增字号；选择器与字段标签 12px/500 或 400，输入复用 `.smn-input` 的 13px。
- **Spacing / Motion.** 4px 网格，行内表单 12px 内边距、8px 间距；不新增动画、过渡或关键帧；不引入循环/弹跳/布局属性动画。

### 验收总结（M3-5 UI）

1. 真实 DSH 1440px：页头项目选择器列出默认/甲/乙，设置页显示“M3-5 项目甲 · 仅 owner 可修改”与暂停状态；工作台只显示当前项目的目标；切换乙后标题与目标随之切换。
2. 通过页头“新建项目”创建“M3-5 界面项目”后，列表变为 4 个项目并自动切换到新项目。
3. 390px：项目选择器可见且高度 ≥44px，页面无横向溢出；未出现新的横向滚动或触控目标缩小。
4. 会话内“工作”视图的未绑定项目选择下拉已实现，但本轮未做浏览器点击验证；会话目录与 `session-work` 路由由 API 与单测覆盖。
5. 页面无 pageerror/console error。截图：`workbench-m3-5-projects.png`、`settings-m3-5-projects.png`、`workbench-m3-5-projects-mobile.png`。完整记录见 [VERIFICATION-M3-5.md](VERIFICATION-M3-5.md)，运维手册见 [OPERATIONS.md](OPERATIONS.md)。


## v3–v6 原型对齐补充（2027-01-01）

本轮是对此前页面实现取舍的修正：M0–M2 的工作台、目标页和团队页没有按已经存在的 v3/v4/v5 原型实现，M3-1 也只把 v6 用在设置/诊断。本轮按原型重做这些页面，**没有新增原型之外的页面、路由或一级导航**；唯一的额外区域是“目标”页底部折叠的旧版“目标与任务”兼容入口（保留前一个版本的数据与操作）。

### 界面增量

- **四个一级页签**：`工作台 / 目标 / 团队 / 设置`，继续复用既有 `Tabs` 指示器与 220ms 切换过渡；旧“目标与任务”不再是一级页签。
- **工作台**：按 v3 分为 6 张 KPI 卡、异常收件箱（复用既有 M1/M2 组件与内联决策按钮）、状态页签 + 搜索 + 工作项列表、右侧分布环图/自动引擎/在线席位。新增 `.smn-v3-*` 样式只做布局和图形，不新增弹窗或页面。移动端 CSS 隐藏第 5/6 个 KPI 与右侧数据列，保留前 4 个 KPI、收件箱与工作项列表。
- **目标**：目标列表、详情统计、成员卡、依赖分层流程（绝对定位节点 + SVG 连线）、流程/任务树切换、流转记录与流程规则；点击成员卡打开 `.smn-v3-drawer` 成员工作抽屉；点击节点打开既有工作项详情抽屉。
- **团队**：复用 `SeatPanel` 的列表、会话选择、绑定和容量表单；页面只增加原型要求的标题/说明。
- **设置**：项目规约的“新增约束/编辑约束”改为 `.smn-constraint-drawer-form` 右侧抽屉（≤760px 变为底部 Sheet 样式），保留既有的字段、校验和版本递增。

### 动效与三行 token 契约

- **Motion.** 不新增关键帧、循环、弹跳或布局属性动画；新页面复用既有按钮/页签过渡与抽屉背景，成员工作抽屉关闭后可回到同一目标页；`prefers-reduced-motion` 规则仍适用于既有动效，新抽屉没有额外动画。
- **Palette.** 新布局继续使用 `--dsw-alias-*` 表面/文本/边框/状态 token；分布环图、自动引擎柱状与流程连线使用原型 v3/v4 的固定语义色（蓝 `#4d93f8`、紫 `#a78bfa`、青 `#2dd4bf`、橙 `#f7ad31`、粉 `#f472b6`、绿 `#4ed17e`），仅用于数据图形和图例，不用于 chrome。
- **Type / Spacing.** 仍为 12px 最小字号、4px 网格；目标标题 22px（移动 20px）与原型保持一致，其余卡片标题 13–16px；新页面不引入外部字体或位图图标。
- **No extra page.** 成员工作视图是目标页内抽屉，不是新路由；约束编辑是设置页内抽屉，不是新页签；旧目标/任务是折叠兼容区，不是新导航。

### 验收总结

1. 真实 DSH 1440×1000：四个一级页签；工作台 6 张 KPI、收件箱、工作项卡和右侧数据列；目标流程的根节点/基础任务/4 个并行项/门禁节点与成员卡可见；任务树可切换；成员卡打开含 4 个分组的抽屉；团队页显示 5 个席位与绑定表单；项目规约打开右侧新增约束抽屉。
2. 真实 DSH 390×844：工作台无横向溢出，只显示前 4 个 KPI 并隐藏右侧数据列；目标流程纵向堆叠，无横向溢出。
3. 页面无 pageerror/console error；`pnpm test` 177 项通过，`pnpm run check` 通过；原型对齐脚本 11/11 通过。
4. 截图：`proto-workbench-desktop.png`、`proto-target-flow-desktop.png`、`proto-target-tree-desktop.png`、`proto-member-drawer-desktop.png`、`proto-team-desktop.png`、`proto-rule-drawer-desktop.png`、`proto-workbench-mobile.png`、`proto-target-mobile.png`、`proto-target-mobile-flow.png`。完整记录与剩余差异见 [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md)。


## 原型剩余项第一批（2027-01-01，面板任务 33–35）

本轮继续遵守“使用原型页面、不另造版式”，完成三项此前列出的剩余差异：

- **收件箱（v3）**：异常卡片只保留“稍后 / 处理”；“处理”打开侧边抽屉，抽屉内展示摘要、关联对象与决策按钮；批准/重试等直接执行，拒绝/取消进入二次确认；关闭后回到原页面；“稍后”仅本地隐藏，点击工作台刷新后重新出现。移动端复用既有抽屉底部化规则。
- **工作项详情页**：新增可返回的页内详情子视图，包含状态与信息、验收标准、依赖、执行与评审历史、最近事件；工作项行、目标流程节点和收件箱“查看工作项”均可进入。（任务 9 已加入面板内 URL 深链与详情直接决策，见文末。）
- **团队页**：新增“选择会话”抽屉（普通会话、搜索、本项目绑定标记与禁用重复绑定）、席位搜索和角色筛选、席位详情抽屉（完整会话 ID、会话标题、当前运行、角色与容量保存）。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：不新增页面级颜色或字号；抽屉、列表与元信息行沿用既有的 `--dsw-alias-*` 表面/边框/文本/状态 token，最小字号 12px、4px 网格。
- **Motion.** 不新增关键帧、循环、弹跳或布局属性动画；抽屉复用既有 backdrop/drawer 的静态显示，没有新增过渡；危险操作确认沿用既有按钮与内联确认区。
- **No extra page.** 详情页是页内子视图；收件箱处理和团队选择会话/席位详情都是抽屉，不是新路由或新页签。

### 验收总结（剩余项第一批）

1. 真实 DSH 1440×1000：收件箱“处理”打开含 3 个分区的抽屉，“稍后”隐藏后刷新恢复；工作台行与目标节点均打开独立工作项详情页；团队页打开选择会话抽屉和席位详情抽屉并可编辑角色/容量。
2. 真实 DSH 390×844：工作台与目标流程无横向溢出，前 4 个 KPI 与隐藏右侧数据列规则保持。
3. 页面无 pageerror/console error；`pnpm test` 177 项通过，`pnpm run check` 通过；原型对齐脚本 17/17 通过。
4. 新截图：`proto-inbox-drawer-desktop.png`、`proto-item-detail-desktop.png`、`proto-team-session-picker.png`、`proto-team-seat-detail.png`。剩余项（会话策略与换新会话继续、最终文档）见 [VERIFICATION-PROTO-ALIGNMENT.md](VERIFICATION-PROTO-ALIGNMENT.md) 与 Timeline `proto-remaining`。


## 原型剩余项第二批：全部项目聚合（2027-01-01，面板任务 38）

- **范围选择**：工作台页头的项目选择器新增“全部项目”；目标、团队、设置仍使用单项目，切离工作台时自动回到最近选择的项目。默认仍为最近项目。（该默认已在 2027-01-02 的 P1 任务 7 改为默认“全部项目”，目标/团队/设置退出聚合范围，见文末。）
- **只读聚合**：新增 `GET /core/workbench-all`（`ProjectHub.workbenchAll`），只读聚合各项目的项目计数、状态计数和最近 20 条开放异常；返回带项目标签的摘要，以及关联工作项、直接依赖和运行错误的有界上下文。聚合视图不提供写命令。
- **处理交接**：聚合收件箱只保留“稍后 / 处理”；“稍后”本地隐藏，刷新后恢复；“处理”切换到对应项目并打开该项目的收件箱处理抽屉，决策仍在项目工作台完成。
- **工作台布局**：复用 v3 的 KPI 行、收件箱、项目状态列表与右侧分布/说明卡；移动端复用前 4 个 KPI 和隐藏右侧数据列的规则。没有新增页面、路由或一级导航。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：只新增项目标签、项目状态行与“聚合范围”说明的 CSS；沿用 `--dsw-alias-*` token，最小字号 12px，4px 网格，项目标签使用既有边框/圆角语言。
- **Motion.** 聚合收件箱复用既有收件箱条目进入动效和 reduced-motion 关闭规则；没有新增关键帧、循环、弹跳或布局动画。
- **No extra page.** “全部项目”是工作台的范围选择，不是新页签；处理通过切换项目进入既有收件箱抽屉。

### 验收总结（剩余项第二批）

1. 真实 DSH 1440×1000：工作台可切到“全部项目”，显示 6 个聚合 KPI、2 个项目状态和带 2 个项目标签的收件箱；“稍后”隐藏后刷新恢复；“处理”切换到所属项目并打开对应处理抽屉。
2. 真实 DSH 390×844：工作台与目标流程仍无横向溢出，前 4 个 KPI 与隐藏右侧数据列规则保持。
3. 页面无 pageerror/console error；`pnpm test` 179 项通过，`pnpm run check` 通过；原型对齐脚本 21/21 通过。
4. 新截图：`proto-all-projects-desktop.png`、`proto-all-projects-processing.png`。历史 M3-4/M3-5/M3-6 e2e 已更新到四页签并重跑通过；任务 36 的自动轮换也已完成。


## 原型剩余项第三批：约束作用域与文档预览（2027-01-01，面板任务 37）

- **作用域**：约束抽屉新增“作用域任务类型”；`deny` 额外显示“作用域动作”“作用域路径”。`taskTypes` 按工作项的可选 `taskType` 过滤门禁、工作单与评审快照；`paths`/`actions` 只在工具守卫按可观察参数匹配，其他类型不支持路径/动作作用域（保存会被后端拒绝）。（任务 10 已取消该限制并改为按工作项声明匹配，见文末。）
- **文档预览**：`guideline` 抽屉在“生效预览”卡中显示文档 path 与 hash；未提供 hash 时明确显示“仅按路径提示”。这是引用预览，不读取文档内容，也不自动计算哈希。（任务 10 起改为保存时校验并自动计算，见文末。）
- **生效预览**：抽屉底部显示“生效位置”（工具守卫/报告校验/人工门禁/提示评审）与解析后的作用域；工作项表单新增可选任务类型，工作项详情显示“任务类型”。
- **限制**：`taskType` 必须显式填写，未填写的工作项不会命中带 `taskTypes` 的约束；路径/动作只匹配带路径参数的可观察工具调用。（任务 10 起按标题/说明自动识别 `taskType`，见文末。）

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用既有常量 token 与边框/圆角；只新增“生效预览”的卡片样式，最小字号 12px、4px 网格。
- **Motion.** 不新增关键帧、循环、弹跳或布局属性动画；约束抽屉沿用既有静态显示。
- **No extra page.** 作用域输入与文档预览放在既有约束抽屉内，不新增路由或页面。

### 验收总结（剩余项第三批）

1. 真实 DSH 1440×1000：切换到 `deny` 时显示动作/路径输入；预览含“动作 write, apply_*”“路径 secrets/*”“任务类型 deploy”和工具守卫说明；切回 `guideline` 后填写 `AGENTS.md` / `sha256-demo-agent`（当时为示例哈希；任务 10 起需为真实 sha256），预览显示文档 path 与 hash；保存后 API 约束与列表均含 `taskTypes: ['deploy']` 和 `docRef`。
2. 真实 DSH 390×844：工作台与目标流程无横向溢出；前 4 个 KPI 与隐藏右侧数据列保持。
3. 页面无 pageerror/console error；`pnpm test` 182 项通过，`pnpm run check` 通过；原型对齐脚本 23/23 通过。
4. 截图：`proto-rule-drawer-desktop.png`（含作用域、生效预览、文档 path/hash）。任务 36 的自动轮换也已完成。



## 原型剩余项第四批：自动新增席位与自动/手动换新会话（2027-01-01，面板任务 36）

- **策略页**：保留“会话与成员”分组，非手动轮换（按工作项、按阶段）已启用。自动新增席位、自动轮换需要 `allowReplacement` 为真；策略保存会校验组合。
- **自动新增席位**：ProjectHub 在 `autoCreateSeats` 开启、角色缺人且工作项已就绪时，创建普通顶层会话并绑定为席位；已有可处理席位的容量不足不视为角色缺人。由 ProjectHub 单测（FakeSessionAdapter）覆盖；真实 DSH 演练未开启自动分派到新会话，以避免触发模型调用。
- **自动轮换**：`ProjectHub.rotateAutomaticSeats` 与每 runtime 1.5s 的 `SessionRotationWorker` 驱动。只轮换没有活动 Run 且未隔离的席位；在途 Run 不迁移、不重投。`perWorkItem` 用 `sessionWorkItemId` 绑定当前工作项，自动分派/评审会跳过需要轮换的席位，不同待处理工作项出现后再换新；`perPhase` 在当前会话任一运行终态、席位空闲后换新；上下文高水位用预算采样压力与 `sessions.contextHighWaterPercent` 在空闲时触发，并在轮换时清零旧压力。项目暂停或只读时不自动轮换。轮换写入 `sessionHistory`（reason 与交接摘要），后续工作单只带结构化上下文。
- **手动换新会话继续**：保留二次确认；空闲席位可手动触发，写入真实 DSH 新会话与历史；旧会话不再作为该席位当前会话。
- **限制**：`perPhase` 以运行/尝试边界近似阶段；新会话使用默认 DSH 标题/预设；创建失败时可能留下未绑定会话（后续席位生命周期任务已补充创建日志与归档清理）；上下文高水位与预算阈值独立，预算自动暂停优先时需 owner 恢复后再轮换。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用 `--dsw-alias-*` 与既有策略表单/抽屉/历史会话列表样式；不新增颜色或字号，最小 12px。
- **Motion.** 不新增关键帧、循环、弹跳或布局属性动画；轮换确认复用既有内联确认区。
- **No extra page.** 自动新增与轮换不增加页面；策略在既有设置-策略页，历史会话在既有席位详情抽屉。

### 验收总结（第四批）

1. 真实 DSH 1440×1000：策略页会话与成员字段（含可用的按工作项/按阶段选项）；对空闲席位手动“换新会话继续”创建真实新会话，`bindingEpoch=2`，旧会话进入历史；另建项目验证按工作项自动轮换：真实 DSH 创建新会话，旧会话入历史，工作项保持待分派（manual 模式，无模型调用）。
2. 真实 DSH 390×844：工作台与目标流程无横向溢出；前 4 个 KPI 与隐藏右侧数据列规则保持。
3. 页面无 pageerror/console error；`pnpm test` 190 项通过，`pnpm run check` 通过；原型对齐脚本 26/26 通过；单测覆盖自动新增席位、自动轮换门禁与 ProjectHub/Worker 行为。
4. 新截图：`proto-team-rotate-session.png`。任务 36 已完成。


## 最终验证与文档同步（2027-01-01，面板任务 33–40 全部完成）

- 真实 DSH 隔离环境：原型对齐脚本 26/26、M3-4 29/29、M3-5 21/21、M3-6 22/22 全部通过，均无 pageerror/console error。
- `pnpm test` 190 项通过，`pnpm run check` 通过。
- 证据与截图已刷新到 `docs/` 与 `tests-e2e/**/evidence/`；未创建新 Release（最新仍为 v0.1.1），生产 profile 的 `package.json` sha256 未变。
- 任务 33–40、Timeline `proto-remaining` 与长期目标全部完成。

## 完整方案未达标项补齐：协调者自动拆解（2027-01-01，后续目标 P0）

- **规划状态卡**：目标页在目标没有工作项时显示“规划状态”卡（`data-plan-status`），按计划 Run 展示“协调者正在拆解目标”、等待协调者席位、自动推进已暂停或“规划未完成”。规划失败时展示后端返回的 `issues` 摘要，并提供“重试规划”按钮；点击后经 `plan.retry` 新建计划 Run。目标页顶部说明改为“绑定具备 plan 能力的协调者席位后自动拆解；没有协调者时仍可手动添加工作项”，不再无条件承诺协调者拆解。目标列表状态相应显示“协调者拆解中 / 规划失败 / 待拆解”。
- **静态与反馈**：不新增关键帧或布局属性动画；沿用既有卡片、按钮和状态色。计划运行历史在团队席位详情中可显示目标标题，不再出现空工作项 ID。
- **No extra page.** 规划状态与重试入口位于既有目标详情页；不新增路由、不改变一级页签。

### 验收总结

1. 真实 DSH M1-8 `coordinator-plan`：协调者会话收到计划工作单，模型调用 `matrix_work read` 与 `matrix_plan` 各 1 次，计划 Run `settled`，工作项创建且手动分派下保持 `ready`；完整 M1-8 6 个场景 156 项通过。
2. 真实 DSH 原型对齐 28/28：目标页显示“规划未完成”与“重试规划”，点击后 API 出现第二个计划 Run；`pnpm test` 198 项通过、`pnpm run check` 通过。
3. 页面无 pageerror；本次原型对齐运行记录到 1 次由后台预算采样触发的 409 `stale_revision` 浏览器 console error，UI 按既有 stale revision 逻辑自动重试成功。
4. 新截图：`proto-plan-failed-desktop.png`。未创建新 Release，生产 profile 未改动。
5. 限制：活动计划 Run 暂无超时或 UI 取消入口，失败不自动重试；计划项需显式填写 `key` 与验收标准，且不支持 `requiresApproval`；计划 Run 计入项目与席位并发。

## 完整方案未达标项补齐：席位生命周期（2027-01-01，后续目标 P0）

- **团队页新建会话**：页头在“选择会话”旁新增“新建会话”次要按钮；抽屉内填写席位名称与角色（逗号分隔），提交后调用 `seat.create`，由 Host 在项目工作区创建普通 DSH 会话并立即绑定。成功后关闭抽屉、刷新团队列表与会话列表；失败时保留抽屉并显示错误。
- **解绑席位**：席位详情新增“解绑席位”危险操作与内联二次确认，文案明确“会话与历史保留、矩阵工具会注销、活动 Run/未完成工作项存在时不可解绑”。已有活动 Run 或关联未完成工作项时按钮禁用并显示原因。
- **会话选择器**：已在本项目绑定显示“已绑定”，其他项目绑定显示“其他项目”及“已绑定到其他项目：项目名”，绑定冲突显示“冲突”；这三类会话禁止选择。归档会话不出现在选择器；未绑定会话仍显示“选择”。
- **静态与反馈**：不新增关键帧、循环、弹跳或布局属性动画；复用既有抽屉、表单卡片、内联确认和按钮样式，最小字号 12px、4px 网格与既有 token。
- **No extra page.** 新建与解绑均位于既有团队页与抽屉内；不新增路由、一级页签或页面。活动席位列表、目标成员卡与工作台席位面板过滤已解绑记录，历史运行标签仍可解析。

### 验收总结

1. 真实 DSH M1-8 `seat-lifecycle`（8 项）：`seat.create` 创建真实普通会话并绑定；会话列表返回 `matrixBinding` 与 `archived:false`；新会话安装 `matrix_work` / `matrix_review` / `matrix_plan`；解绑后席位 `state=removed`、`bindingEpoch=2`，会话仍在 DSH 且无项目绑定，三个矩阵工具全部注销。`orphan-cleanup`（5 项）：重启后真实归档遗留未绑定会话并清空创建日志。完整 M1-8 8 个场景 169 项通过。
2. 真实 DSH 原型对齐 33/33：团队页“新建会话”抽屉创建并绑定真实会话，席位详情二次确认解绑后记录保留且会话未归档，会话选择器禁用并标注已绑定到其他项目的会话；`pnpm test` 204 项通过、`pnpm run check` 通过。
3. 页面无 pageerror、无 console error；本次运行 0 次浏览器 console 记录。
4. 新截图：`proto-team-create-session.png`、`proto-team-unbind-confirm.png`；团队页既有截图已刷新。未创建新 Release，生产 profile 未改动。
5. 限制：新建会话使用项目目录与 DSH 默认预设，标题/预设与 `autoCreateSeats` 真实 DSH 路径留给后续任务；解绑不归档旧会话、已解绑席位 ID 不可复用，但同一会话可重新绑定到新席位；归档失败会保留创建日志并在重启或同 `operationId` 重试时再尝试。

## 完整方案未达标项补齐：工作项依赖编辑与角色-能力目录维护（2027-01-01，后续目标 P1 任务 3）

- **位置**：设置-策略页在既有“策略与自动化”分类内新增第三张“角色与能力目录”卡片；工作项详情页的依赖区增加“编辑依赖”内联编辑器。不新增一级页签、设置分类、路由或独立页面。
- **角色目录**：角色 ID 与能力行沿用既有输入、按钮、卡片与提示样式；直接引用提示使用次级文字，阻止移除时通过 `disabled` 与 `title` 说明。列表在 640px 以下改为单列，保存按钮保持既有主操作样式。
- **依赖编辑**：复用既有卡片、按钮和表单控件；编辑态替换依赖列表为内联区域，保存/取消使用现有按钮层级。未新增拖拽、动画或图形化依赖图。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；不覆盖既有的页面进入、页签切换和抽屉动效。状态变更通过 notice/error 区与时间线呈现。
- **No extra page.** 角色目录是设置卡片，依赖编辑是工作项详情页内联状态；没有新增导航入口。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：全部使用 `--dsw-alias-*` 与既有设置/详情 token；不新增颜色、字号或圆角；辅助文字 12px，4px 网格与既有卡片内边距保持一致。
- **Motion.** 没有新增动效；既有 reduced-motion 规则无需扩展。
- **No extra page.** 保持四页签结构。

### 验收总结

1. 真实 DSH 原型对齐 40/40：设置-策略页可添加/编辑/移除角色并保存；工作项详情可编辑尚未开始工作项的依赖，替换前置后状态重算并出现 `workItem.dependenciesUpdated` 审计事件；0 pageerror、0 console error。
2. 390px 工作台与目标流程无横向溢出；新角色行在移动端为单列，依赖选择器为单列；`pnpm test` 207 项通过、`pnpm run check` 通过；M1-8 回归 8 个场景 169 项通过。
3. 新截图：`proto-role-catalog-editor.png`、`proto-dependency-editor.png`；完整运行刷新了既有原型截图。
4. 限制：依赖只能在工作项尚未开始执行时调整，且无拖拽/批量编辑；角色目录不提供描述、权限、版本历史、合并或导入，直接引用中的角色不能移除；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：SLA 二次升级（2027-01-01，后续目标 P1 任务 4）

- **位置**：设置-策略页“超时”分组新增“催办后升级”数字字段；工作台收件箱沿用既有异常条目与处理抽屉，新增 `sla_escalated` 的“SLA 升级”标签和“继续等待 / 取消工作项”决策。不新增一级页签、路由或独立页面。
- **样式**：字段复用既有 `smn-policy-field`/`smn-policy-input`；收件箱异常条目、抽屉、决策按钮与“取消工作项”的既有二次确认完全复用；最小字号、颜色、圆角和间距不新增 token。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画。升级异常进入既有收件箱列表时沿用列表项进入动效；`continue` 保留运行，`cancel` 继续使用既有确认区与写入反馈。
- **No extra page.** SLA 配置在既有设置-策略页，升级处理在既有收件箱抽屉；不增加导航入口。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：全部复用 `--dsw-alias-*` 与既有策略字段/收件箱样式；不新增颜色、字号或圆角。
- **Motion.** 无新增动画；现有 reduced-motion 规则继续覆盖收件箱进入动效。
- **No extra page.** 四页签结构不变。

### 验收总结

1. 真实 DSH M1-8 9 个场景 175 项通过；新增 `sla-escalation` 6 项，验证真实执行会话保持运行时首次只催办一次、持久二次检查、owner `sla_escalated` 异常、继续等待和取消，投递与催办各 1 次且 0 重复投递。
2. 真实 DSH 原型对齐 41/41：设置-策略页“催办后升级”字段显示默认 120 秒；原有收件箱、工作台与移动端检查继续通过；0 pageerror、0 console error。
3. `pnpm test` 212 项通过、`pnpm run check` 通过；M1-8 与单测覆盖活动/等待审批、二次检查空闲失败、owner 继续/取消、运行/评审完成后自动关闭异常。
4. 本轮没有新增截图；既有原型截图随 41/41 运行刷新。SLA 升级异常在收件箱的标签/选项沿用通用渲染，本轮未额外增加其 Chromium 断言。
5. 限制：每次运行只升级一次，继续等待后不再重复提醒；策略变更只影响之后的催办/升级；首次会话状态读取失败不催办也不判失败；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：claim 分派模式（2027-01-02，后续目标 P1 任务 5）

- **位置**：设置-策略页“分派方式”分组新增分派模式选择（自动/手动/领取）和“领取超时”字段；工作台待安排项侧栏在领取模式显示“领取模式：等待席位领取”，领取未开始的 Run 显示“领取租约至 HH:MM”；诊断时间线显示“工作项已被领取/领取超时检查”。不新增一级页签、路由或独立页面。
- **样式**：字段复用既有 `smn-policy-field`、`smn-select`、`smn-input`；领取提示复用 `smn-wb-hint`；租约、标签与按钮全部复用既有工作项行与诊断样式，不新增颜色、字号或圆角。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；工作台已有列表进入动效与 reduced-motion 规则不变。领取与释放通过工作项状态、运行状态、时间线和写入反馈呈现。
- **No extra page.** 策略配置在既有设置-策略页，领取提示在既有工作台待安排列表，领取处理仍在既有 Agent 工具会话内；不新增导航入口。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用 `--dsw-alias-*` 与既有策略/工作台样式。
- **Motion.** 无新增动画。
- **No extra page.** 四页签结构不变。

### 验收总结

1. `pnpm test` 215 项通过；新增覆盖 claim 模式权限/容量/暂停、Agent 可领取列表、领取租约未开始释放与活动会话不打断等单测。
2. 真实 DSH 原型对齐 43/43：设置页显示自动/手动/领取与领取超时，保存领取模式后工作台显示领取提示并可恢复手动分派；0 pageerror、0 console error。
3. 真实 DSH M1-8 9 个场景 175 项回归通过；M3-4 旧数据升级/回滚 29/29 通过；`pnpm run check` 通过。
4. 本轮没有新增截图；既有原型截图随 43/43 运行刷新。claim 的 Agent 领取动作未在 Chromium 中触发，由 CoreService/工具单测覆盖。
5. 限制：claim 为拉取模式，当前不自动唤醒空闲席位；租约只释放未开始且会话空闲或未投递的 Run，活动/等待审批会话不被打断；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：会话策略补齐（2027-01-02，后续目标 P1 任务 6）

- **位置**：设置-策略页“会话与成员”新增“新会话预设”选择，并把轮换模式的阶段选项文案改为“按阶段（按显式阶段轮换）”；团队页“新建会话”抽屉新增“会话标题（可选）”和“DSH 预设”字段；工作项新建表单（工作台快速添加与目标页）新增“阶段（可选）”输入，工作项行和详情显示阶段；席位详情继续显示会话标题。不新增一级页签、路由或独立页面。
- **样式**：全部复用既有 `smn-policy-field`、`smn-select`、`smn-input`、`smn-project-field`、`smn-v3-meta-row`；不新增颜色、字号、圆角或图标。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；输入/选择沿用既有焦点样式，工作台内容进入动效与 reduced-motion 规则不变。
- **No extra page.** 策略在既有设置-策略页，创建会话在既有团队抽屉，阶段在既有工作项表单/详情；四页签结构不变。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用 `--dsw-alias-*` 与既有策略/团队/工作项样式。
- **Motion.** 无新增动画。
- **No extra page.** 四页签结构不变。

### 验收总结

1. `pnpm test` 221 项通过；新增覆盖显式阶段校验/计划、`perPhase` 阶段边界与旧回退、自动新增暂停/预算边界、会话预设与自动新增标题/预设、标题失败归档清理、只读保护与适配器 rename。
2. 真实 DSH 原型对齐 45/45：设置-策略页显示“新会话预设”和显式阶段选项，新建会话抽屉可填写标题/选择预设并在席位详情显示；0 pageerror；本次运行记录 1 次新建会话后背景预算采样触发的 409 `stale_revision`（UI 自动重试成功），属既有可恢复竞态。
3. 真实 DSH M1-8 10 个场景 180 项通过（新增 `session-policy` 5 项）；M3-4 旧数据升级/回滚 29/29 通过；`pnpm run check` 通过。
4. 本轮没有新增截图；既有原型截图随 45/45 运行刷新。阶段轮换、自动新增与标题失败清理的真实行为由 M1-8 覆盖；界面只验证设置/新建/标题显示。
5. 限制：阶段字段可选、未填写沿用旧运行边界；标题最多 80 字符（DSH 按 80 字节截断），非法标题由 DSH 拒绝后清理；预设由 DSH 校验；自动新增仅在 auto 分派且角色缺人时发生；暂停/只读/预算耗尽不自动创建或轮换；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：“全部项目”工作台补齐（2027-01-02，后续目标 P1 任务 7）

- **位置**：工作台默认进入“全部项目”范围（项目选择器值为 `__all__`）；全部项目仍复用既有 v3 工作台、KPI 行、收件箱、右侧数据列与项目选择器，工作项卡片新增“进行中 / 待安排 / 最近完成”状态页签与“加载更多工作项”，项目行补充活跃运行/席位/预算标记，右列在分布图之后新增“自动引擎”和“在线席位”卡片。目标/团队/设置页签继续复用既有页面，不新增一级页签、路由或独立页面。
- **样式**：新增状态页签复用 `.smn-v3-work-tabs`/`.smn-v3-work-tab`；工作项行复用 `.smn-v3-work-list`/`.smn-wb-item`；席位行复用 `.smn-v3-seat-row`；自动引擎复用 `.smn-v3-chart`/`.smn-v3-feed`；项目标签复用 `.smn-v3-all-project-tag`；未新增颜色、字号、圆角或图标 token。移动端维持仅前 4 个 KPI、隐藏右侧数据列的既有规则。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；列表项进入动效、页签指示器、切换全项目/单项目的过滤过渡沿用既有 reduced-motion 覆盖。加载更多使用既有按钮禁用态与“正在加载…”文案，不新增骨架或进度动画。
- **No extra page.** 状态页签与卡片都在既有“工作台”内；目标/团队/设置仍为单项目页签；不增加导航入口。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用 `--dsw-alias-*` 与既有工作台卡片/工作项/席位样式。
- **Motion.** 无新增动画。
- **No extra page.** 四页签结构不变。

### 验收总结

1. `pnpm test` 223 项通过；新增覆盖跨项目工作项分页与重复 id 游标、状态过滤、席位/自动事件/预算聚合与 HTTP 查询参数。
2. 真实 DSH 原型对齐 51/51：默认全部项目与 6 项聚合 KPI、自动引擎/在线席位卡片、待安排页签首批 50 条与“加载更多”、跨项目无重复；目标/团队/设置无“全部项目”选项并退出聚合范围；0 pageerror、0 console error。
3. 真实 DSH M1-8 10 个场景 180 项回归通过；M3-4 旧数据升级/回滚 29/29 通过；`pnpm run check` 通过。
4. 本轮没有新增截图；既有原型截图随 51/51 运行刷新（`proto-all-projects-desktop.png` 等已更新）。自动引擎/今日动作当时仍为最近事件近似，真实持久化小时统计已在后续任务 8 完成（见文末）。
5. 限制：全部项目视图只读；工作项分页无跨项目搜索/排序/筛选；席位最多 50、自动事件最多 100，超出截断且不翻页；Token 预算为项目日预算/用量合计；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：工作台自动引擎持久化小时统计（2027-01-02，后续目标 P1 任务 8）

- **位置**：不新增页面、页签或路由。单项目工作台与全部项目工作台继续使用既有“自动引擎”卡片、近 6 小时堆叠柱与最近动作列表；KPI“今日自动动作”的副标题由“分派 · 汇报 · 通过”改为“分派 · 汇报 · 评审”，数据改由服务端持久化小时桶驱动，事件列表仅作为最近动作。单项目最近动作列表修正为显示最新的 3 条自动事件。
- **样式**：不新增颜色、字号、圆角或图标 token；继续使用 `.smn-v3-chart`、`.smn-v3-bar-col`、`.smn-v3-bar-stack`、`.smn-v3-bar-seg`、`.smn-v3-feed` 与 `.smn-v3-kpi-sub`。柱状图仍为蓝/青/绿三段，绿色段语义由“通过”调整为“评审完成”。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；柱高变化沿用既有静态渲染，不新增动画或延时。刷新建模、切换全部项目/单项目与 reduced-motion 行为不变。
- **No extra page.** 持久化统计只改变既有卡片与 KPI 的数据来源和一处副标题文案。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：全部复用既有工作台 KPI/图表/列表样式。
- **Motion.** 无新增动画。
- **No extra page.** 四页签结构不变。

### 验收总结

1. `pnpm test` 226 项通过；新增领域小时桶/幂等重放/48 小时裁剪、读取视图与旧快照事件回退、ProjectHub 合并与 `autoEngineSource`、CommitStore 重开恢复用例。
2. 真实 DSH 原型对齐 52/52：新增自动引擎小时桶持久化 API 检查（单项目与全部项目 `source: persisted`、`retentionHours: 48`、小时桶 `assigned >= 1`），默认全部项目 UI 检查要求 KPI 副标题包含“评审”且自动引擎柱状段存在；0 pageerror、0 console error。
3. 真实 DSH M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27 回归通过；`pnpm run check` 通过。M3-2 有界工作台首屏载荷 35,355 字节（低于 200KB），恢复约 766ms。
4. 本轮截图随 52/52 运行刷新（`proto-workbench-desktop.png`、`proto-all-projects-desktop.png` 等已更新）；没有新增页面或截图类型。
5. 限制：小时桶只保留最近 48 个 UTC 小时，浏览器按桶起点映射本地时区（非整小时时区跨本地午夜最多 1 小时归属误差）；只统计分派/汇报/评审完成三类事件，评审不区分通过与驳回；旧已压缩基线首次新自动事件后不回溯压缩前缀；最近动作列表仍有界且不是小时桶明细；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：工作项详情与目标流程体验（2027-01-02，后续目标 P1 任务 9）

- **位置**：不新增页面、页签或路由。工作项详情页在既有“状态与信息”之前新增“待你决定”卡片（仅当该工作项存在开放异常）；目标流程卡片新增缩放控件、操作提示与可平移画布，节点悬停/聚焦/选中时高亮依赖路径；任务树标题改为可点击进入详情。截图新增 `proto-item-decision-desktop.png`、`proto-item-deep-link.png`、`proto-target-flow-highlight.png`。
- **样式**：全部复用既有 `--dsw-alias-*` token、`smn-v3-card`、`smn-btn`、`smn-v3-decision-*`、`smn-v3-flow-*` 与 `smn-v3-tree-*` 样式；未新增颜色、字号、圆角或图标 token。依赖高亮使用现有品牌色描边与透明度层级（非路径节点与连线淡化，路径节点/连线保持不透明）；详情决策危险操作复用 `smn-btn quiet` 与内联确认区。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；缩放/平移通过直接更新 canvas `transform` 实现，不添加过渡或缓动；节点 hover/focus 的高亮为即时状态切换，既有 reduced-motion 规则保持不变。
- **No extra page.** 深链是当前 DSH 面板内的 URL 哈希状态，不是新路由或新页面；详情、目标流程、任务树都在既有页签内。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用既有卡片、按钮、流程与树样式；仅增加基于现有 token 的控件/确认/淡化规则。
- **Motion.** 无新增动画；拖拽与缩放为直接操作反馈。
- **No extra page.** 四页签结构与既有目标页布局不变。

### 验收总结

1. `pnpm test` 226 项通过；本轮未新增后端命令或领域测试，前端行为由真实 DSH 原型对齐覆盖。
2. 真实 DSH 原型对齐 61/61：新增 9 项检查——详情开放异常决策展示、详情拒绝二次确认并刷新、流程缩放/重置/拖拽提示、节点悬停依赖高亮、缩放与拖拽平移、任务树打开详情后保留树视图、详情返回保留缩放/平移、详情深链哈希、新页面深链恢复详情并返回目标流程；0 pageerror。
3. M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27（首屏 35,355 字节）回归通过；`pnpm run check` 通过。
4. 截图随最终 61/61 运行刷新：新增 `proto-item-decision-desktop.png`、`proto-item-deep-link.png`、`proto-target-flow-highlight.png`；`proto-target-flow-desktop.png`、`proto-target-tree-desktop.png`、`proto-target-mobile-flow.png` 等也刷新。
5. 限制：深链为 DSH 面板内哈希；流程只高亮上游依赖闭包，不支持拖拽改布局/依赖、下游高亮或节点拖拽；移动端保持纵向静态列表无缩放手势；详情只处理该工作项的开放异常（预算告警无工作项仍在收件箱处理）；状态保存在当前面板内存与 URL 中，不写入项目数据；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：约束能力补齐（2027-01-02，后续目标 P1 任务 10）

- **位置**：不新增页面、页签或路由。约束抽屉的“作用域动作/作用域路径”改为四类约束都显示（占位提示按 `deny` 与非 `deny` 区分）；`guideline` 的哈希输入与“生效预览”改为提示保存时校验/自动计算；工作项创建表单新增“涉及路径/涉及动作”，工作项详情与移动底部详情显示这两项。截图随最终运行刷新（`proto-rule-drawer-desktop.png` 等），没有新增页面。
- **样式**：全部复用既有 `smn-input`、`smn-policy-fields`、`smn-constraint-preview`、`smn-v3-form-card` 与详情信息行；未新增颜色、字号、圆角或图标 token。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；新字段沿用既有表单与抽屉显示，reduced-motion 规则不变。
- **No extra page.** 所有改动都在既有约束抽屉、工作项表单与工作项详情内。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用既有表单输入与详情行样式。
- **Motion.** 无新增动画。
- **No extra page.** 四页签结构与工作台/目标布局不变。

### 验收总结

1. `pnpm test` 233 项通过；新增领域与约束流测试覆盖 `taskType` 确定性推断/标题优先/显式覆盖、工作项 `paths`/`actions` 校验与不变量、非 `deny` 约束按工作项声明匹配、`deny` 嵌套动作/多路径/patch 提取、`docRef` 自动计算/校验/缺失/逃逸/无法验证。
2. 真实 DSH 原型对齐 66/66：新增 5 项检查——非 `deny` 抽屉提供动作/路径作用域、`docRef` 缺失或哈希不匹配拒绝保存、留空哈希自动计算 sha256、工作项自动推断 `taskType` 并按声明 `actions/paths` 命中约束、新增工作项表单保存路径/动作；0 pageerror、0 console error。约束抽屉保存改为在带真实 `AGENTS.md` 的项目目录下验证；任务类型推断与工作项表单也由 API 核对。
3. M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27、M3-5 21/21 回归通过；`pnpm run check` 通过。
4. 限制：任务类型推断是固定关键词规则，可显式覆盖；路径/动作只对声明值做 `*` 通配匹配，不做依赖或内容推断；`docRef` 仍是提示/评审引用，不转成硬规则；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：移动端详情抽屉可操作与会话工作视图自动刷新（2027-01-02，后续目标 P1 任务 11）

- **位置**：不新增页面、页签或路由。≤640px 工作台行继续打开既有底部详情抽屉，抽屉新增“待你决定”区与“查看完整详情”；收件箱、深链和完整详情页保持不变。会话内“工作”视图仍是原有 `conversation.view` 标签，只增加自动刷新与更新时间文案。截图随本轮运行刷新（`proto-workbench-mobile.png` 等），没有新增截图类型。
- **样式**：复用既有 `smn-sheet`、`smn-sheet-row`、`smn-v3-decision-row`、`smn-v3-decision-confirm`、`smn-btn` 与 `smn-notice`/`smn-error`；只新增抽屉内分隔线与操作区的细边框/间距规则，未新增颜色、字号、圆角或图标 token。决策按钮在移动端沿用 `.smn-root .smn-btn` 的 44px 最小高度。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；抽屉沿用既有 200ms 遮罩 + 240ms 底部进入，`prefers-reduced-motion` 下关闭；自动刷新是静默数据更新，不增加骨架/闪烁或进入动画。
- **No extra page.** 交互仍发生在既有底部抽屉、完整工作项详情页和会话“工作”标签内。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用既有抽屉/决策/通知样式；只加内部分隔线。
- **Motion.** 无新增动画；自动刷新不触发页面动效。
- **No extra page.** 四页签、底部抽屉与完整详情页结构不变。

### 验收总结

1. `pnpm test` 233 项通过（本轮仅改客户端，未新增后端命令；后端 233 项保持通过）。
2. 真实 DSH 原型对齐 71/71：新增 5 项检查——390px 抽屉展示开放异常决策按钮（44px）与“查看完整详情”、点击“重试”后在抽屉内保持并刷新 `exception.resolve` 结果、抽屉进入完整详情页、会话“工作”视图在外部 `seat.bind` 后经 5 秒自动刷新显示绑定（`/core/session-work` 请求 1→2，`data-auto-refresh-ms=5000`）、离开视图后 6.5 秒内不再请求（计数保持 2）；0 pageerror、0 console error。
3. M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27 回归通过；`pnpm run check` 通过。
4. 限制：自动刷新是页面可见时 5 秒轮询，不是实时推送；隐藏标签页不刷新、恢复可见时立即补一次；移动端抽屉只为工作台行打开，深链/收件箱仍进完整详情页；抽屉只处理该工作项的开放异常，不提供依赖编辑或分派；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：保留与维护（2027-01-02，后续目标 P2 任务 12）

- **位置**：不新增页面、页签或路由。只更新既有“设置 → 诊断”页的维护操作文案与底部保留策略说明：`diagnostics.reconcile` 说明追加“向 DSH 会话历史核对投递回执”，确认文案说明找到已接受消息时会补记投递事件且不重复提示会话；对账结果行追加“核对会话回执 N 项 / 补记投递 N”；“刷新保留策略”结果行在对账/刷新裁剪了回执时追加“裁剪 N 条操作回执”；底部保留策略行追加“已裁剪操作回执 N 条”与“读模型元数据更新于 …”。无新增截图类型。
- **样式**：复用既有 `smn-diag-policy`、`smn-diag-confirm-copy` 与维护结果显示样式；未新增颜色、字号、圆角或图标 token。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；维护操作仍为行内确认与文字结果，reduced-motion 规则不变。
- **No extra page.** 所有变化都在既有诊断页的“维护操作”卡片与保留策略说明内；后台保留 worker 没有 UI 入口或通知。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用既有诊断卡片与说明文字样式。
- **Motion.** 无新增动画。
- **No extra page.** 四页签、设置页三分类与诊断页布局不变。

### 验收总结

1. `pnpm test` 238 项通过：新增 `tests/retention-maintenance.test.mjs` 5 项覆盖操作回执年龄/数量裁剪与 `seat.create`/`seat.rotate` 保护、后台压缩与只读跳过/重启保持、`RetentionWorker` 周期 tick/停止/只读跳过、`diagnostics.reconcile` 查询 DSH 回执补记投递与本地租约重排。
2. 真实 DSH 原型对齐 71/71（本轮只改诊断文案与后端维护，原型脚本无新增检查）；M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27 回归通过；`pnpm run check` 通过。
3. 限制：后台保留默认 60 秒且只在 DSH 存活时运行；只读项目跳过；回执窗口固定 30 天/2000 条，受保护会话创建/轮换回执不裁剪；对账最多核对 20 个 dispatching 副作用，每次会话历史查询 5 秒超时；不修改 DSH 会话日志；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：可观测性与通知（2027-01-02，后续目标 P2 任务 13）

- **位置**：不新增页面、页签或路由。只在既有“设置 → 诊断”页的“运行指标”卡片新增两项只读指标（“全局限流”“日志与持久化”），更新“通知”指标说明为按通道显示 webhook/IM 的发送/失败/重试计数；在同一卡片底部新增“桌面通知”开关行（标题、说明、右侧“启用桌面通知 / 关闭桌面通知”按钮），沿用维护操作行的 `.smn-diag-action` 布局与 `.smn-btn`。无新增截图类型。
- **样式**：复用既有 `smn-metrics-grid`/`smn-metrics-item`/`smn-diag-action`/`smn-btn` 与 `smn-diag-notify` 的单条分隔线；未新增颜色、字号、圆角或图标 token。桌面通知说明区分未启用/已启用/权限被拒/浏览器不支持。
- **动效**：不新增关键帧、循环、弹跳或布局属性动画；桌面通知轮询不显示加载态或闪烁，浏览器系统通知由操作系统展示，`prefers-reduced-motion` 规则不变。
- **No extra page.** 所有变化都在既有诊断页运行指标卡片内；桌面通知轮询在面板后台静默运行，离开面板即停止。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用既有诊断指标项与维护操作行样式，只增加一条分隔线。
- **Motion.** 无新增动画；后台轮询无加载动画。
- **No extra page.** 四页签、设置页三分类与诊断页布局不变。

### 验收总结

1. `pnpm test` 246 项通过：新增 `tests/observability-operations.test.mjs` 8 项覆盖日志轮转、日志统计恢复、webhook 重试/耗尽/非重试、IM 通道与通知路由、全局限流与跨项目共享、项目与 Hub 指标持久化恢复、`MetricsWorker`。
2. 真实 DSH 原型对齐 74/74：新增 3 项检查——设置-诊断页显示“全局限流/日志与持久化”指标与桌面通知开关、桌面通知为新开放异常显示最小摘要（标题/项目名/工作项标题，不含说明/验收）、关闭后偏好写入本地；0 pageerror、0 console error。
3. M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27 回归通过；`pnpm run check` 通过。
4. 限制：桌面通知是页面打开时的 10 秒轮询，不是服务端推送，首次只建立基线；需要浏览器通知权限与安全上下文；不显示原因/说明/验收/报告正文；未创建新 Release，生产 profile 未改动。

## 完整方案未达标项补齐：规模与项目生命周期（2027-01-02，后续目标 P2 任务 14）

- **位置**：不新增页面、页签或路由。工作台的工作项列表（单项目桌面/移动与全部项目）改为共用 `VirtualizedWorkList`：≤100 行仍为普通 `ul`，>100 行渲染带 `role="region"`、`aria-label` 和 `tabIndex=0` 的可滚动容器（`.smn-virtual-list`，移动端附加 `.smn-virtual-list-mobile`）；单项目头部“新建项目”右侧新增“管理项目 / 取消管理”按钮，打开后在同一位置复用 `.smn-project-create` 的表单面板（重命名输入 + “保存名称”，删除行 + 行内“删除项目 / 确认删除 / 取消”）。
- **样式**：`.smn-virtual-list` 固定高 480px（移动端 360px）、`overflow-y: auto`、`overscroll-behavior: contain`，行高由 `--smn-virtual-row` 固定 96px，复用既有边框与焦点轮廓；管理面板仅新增 `.smn-project-manage*` 布局类（纵向、分隔线、提示与警告文字），使用现有颜色/字号/圆角 token，不引入新色值或字体。
- **动效**：不新增关键帧、循环或弹跳；虚拟列表滚动只更新渲染窗口，无进入动画；行内确认、禁用与保存文案沿用既有按钮状态，`prefers-reduced-motion` 规则不变。
- **No extra page.** 虚拟滚动不改变服务端分页与“加载更多”；管理面板在当前头部内联展开，删除需二次确认，不新增抽屉或模态。

### 三行 token 契约（增量）

- **Palette / Type / Spacing**：复用既有 `.smn-project-create`、`.smn-project-error`、`.smn-btn` 与列表分隔线；新增的 `--smn-virtual-row` 由组件按行高写入。
- **Motion.** 无新增动画；仅滚动时替换渲染的列表项。
- **No extra page.** 四页签、设置页三分类与工作台卡片布局不变；管理入口在全部项目视图隐藏。

### 验收总结

1. `pnpm test` 254 项通过：新增 8 项（领域重命名 1、Hub 生命周期 3、HTTP 2、迁移回滚条件 2、多项目压测 1）。
2. 真实 DSH 原型对齐 81/81：新增 7 项——项目目录自动创建、≤100 项不虚拟化、>100 项虚拟滚动、滚动后渲染窗口更新、管理面板预填与重命名、删除内联二次确认、删除后回退默认项目并保留目录；0 pageerror、0 console error。
3. M1-8 10 个场景 180 项、M3-4 29/29、M3-2 27/27 回归通过；`pnpm run check` 通过。
4. 限制：虚拟滚动固定行高，超出 96px 的文本被裁切，且仅工作项列表启用；删除无撤销/归档，不删除项目目录或 DSH 会话；未创建新 Release，生产 profile 未改动。
