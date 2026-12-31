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
