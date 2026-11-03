# `dsh-ui/` —— **UI 层逐字复刻** dsh 前端（MIT）

本目录是「daluo Web 前端视觉 1:1 对齐 dsh」的落地形态：**只复刻 UI（结构 / 样式 / 交互皮肤），
不复刻功能与架构**。功能、数据、事件、运行时全部还是 daluo 自己的（见 `CLAUDE.md` 的红线：
不复刻上游实现、不伪造上游血统）。这是用户 2026-11-03 明确的口径：「可以复刻 dsh 的 web，
但只是复刻 UI，功能还是我们自己的」。

## 来源与许可

| 项 | 值 |
|---|---|
| 上游 | deepseek-harness（`/Users/zhangzhi/Documents/myproject/deepseek-harness`），**MIT** |
| 版本 | tag `dsh-v0.2.1-rc.5`（= 装机应用 `/Applications/DeepSeek Harness.app` 的 0.2.1-rc.5） |
| 许可副本 | 本目录 `LICENSE`（上游 MIT 原文，Copyright (c) 2026 DeepSeek） |
| 抽取 | `git archive dsh-v0.2.1-rc.5 packages/client \| tar -x -C /tmp/dsh-src-rc5` |

已核：装机 asar 的 `\0dsh-css:` CSS 与该 tag 的 `*.module.css` 规范化后**逐字符一致**（仅类名
hash 前缀与压缩空白不同）。故「源码声明」可以当等同真值的证据；真机计算值仍作最终判据。

## 机械转换（唯一允许的偏离）

- **类选择器加前缀**（避免全局撞名）：`.root` → `.dsh-think-root`、`.dsh-dr-*`、`.dsh-shimmer-*`；
- **CSS 变量换成本仓 token 前缀**：`--dsw-*` → `--daluo-*`、`--dsh-*` → `--daluo-*`、
  `--ds-ease-in-out` → `--daluo-ease-in-out`（本仓 token 层就是按这个映射建的，见 `styles/page.css` 顶部）；
- 声明本身**不改**。生成脚本：`.scratch/dsh-web-style/vendor-css.mjs`（重跑即与上游同步，diff = 上游改了什么）。

## 组件（TSX）

TSX **复刻结构与交互**，但依赖换成本地实现（不引入 dsh 的 slots / i18n / connection 运行时）：

| 本目录 | 上游 | 差异（只有这些） |
|---|---|---|
| `TextShimmer.tsx` | `ui-primitives/src/TextShimmer.tsx` | 无 `clsx`（本地 `cx`）；`DecorativeCopy` context 同款保留（嵌套实例共享外层动画） |
| `DisclosureRow.tsx` | `ui-primitives/src/DisclosureRow.tsx` | 同上；DOM / `data-disclosure-*` / `data-open` / `data-expandable` 逐条保留 |
| `ReasoningRow.tsx` | `ui-chat/src/client/chat/ReasoningRow.tsx` | dsh 的 `useDisclosure`/`usePresentation`/`renderSlot`/`t` 改为调用方传 `expanded`/`onToggle`/`running`/`children`；摘要算法（`firstLine` / `latestCompletedParagraphFirstLine`）逐字保留；标题用 dsh locale 的「思考」 |
| `MessageActions.tsx` | `ui-chat/src/client/chat/MessageIconActions.tsx` | 图标动作只实现**复制**（点赞/点踩要反馈后端，大罗没有 ⇒ 不做假按钮）；复制成功原地换对勾 1.4s，dsh 用 toast；时间/几何/类名逐条同 dsh |
| `TurnProcessRow.tsx` | `ui-chat/src/client/chat/TurnProcessNodeView.tsx` | `useTurnProcess`/`usePresentation` 换成调用方传 `open`/`onToggle`/`label`；文案与 `formatRunDuration` 口径逐字同 dsh（`core/duration.ts`）；aria-live 播报保留 |
| `icons.tsx` | `ui-primitives/src/icons/index.tsx` | 只搬用到的 SVG（think / chevron down / chevron up / copy / check / file / search / edit） |

**样式落地**：`styles/*.css`（逐字搬运 + 机械前缀），由组件 `import`。全局只多了 `.dsh-*` 一节：
`text-shimmer.css` / `disclosure-row.css` / `reasoning-row.css` / `turn-process.css` / `message-actions.css` /
`turn-tail.css` / `markdown.css` / `tool-row.css` / `exit-code-badge.css` / `stats-pills.css`；`page.css` 里旧的 `.think*`、
`.tgroup*`、`.actions/.tstart/.tend/.act`、`.md` 手抄排印、`.tool/.tool-head/.tool-body` 手写规则已删
（`grep -nE '\.think|\.tgroup|\.tstart|\.tend|\.tool-head' styles/page.css` 只剩注释为空）。

## 统计 dock（dsh `ui-chat` StatsPills）

`SessionStats`（`stream/chrome.tsx`）按 dsh `StatsPills.tsx` 的静态形态渲染：每个统计项是一个
`data-composer-stat` 条目（`activity` / `usage`），条目内 `dsh-stat-anchor > dsh-stat-pill >
dsh-stat-label` 三层，视觉全部来自 `styles/stats-pills.css`（12/20、`padding:1px 8px`、8 圆角、
label-tertiary）；容器 `.dsh-stat-dock` 对应 dsh `InputBar.module.css` 的 `.dock`（gap 12、
`padding-top:4`、居中）。dsh 的胶囊可点开 `stat-dialog` 明细，大罗没有那份数据 ⇒ 只画静态读数。

## 工具行（dsh `ui-tool`）

`ToolCard`（`stream/blocks.tsx`）直接复刻 dsh `ToolRow` 的结构：`DisclosureRow` 24px 单行
（前置工具族图标 14px / 标题 13-24/400 / 2×2 分隔点 / 摘要 13-24 截断）+ 展开态 generic 变体的
IN/OUT `ioCard`（0.5px 边框、16 圆角、code-block 底、11px 代码字体、12-16 内边距、每段
`max-height:150px` 自滚、中间 0.5px l2 分隔线、标签 11-16 caption）。失败卡默认展开；
`exitSemantics` 走 dsh `ExitCodeBadge`（4px 圆点 + 标签）。

**边界（不假装对齐）**：dsh 的 `terminal/diff/read/image/search/web/code` 专属正文是各工具插件
自带视图（`TerminalBlock`/`DiffBlock`/`ReadBlock`…），大罗工具结果没有那份结构 ⇒ 统一走 generic
IN/OUT 卡，不伪造终端皮肤；工具前置图标只按「文件 / 搜索 / 编辑」三族映射（dsh 是 20+ 工具
各自自报的图标，没有对应数据）；`inspectButton`（跳轨迹记录胶囊）未搬（轨迹联动属第七批）。

## 已记边界（不假装对齐）

- 推理正文：dsh 用 `MarkdownText variant="compact"`（紧凑 markdown）；本仓先按纯文本
  `.thinkraw` 画（次级排印、不设高度上限）。紧凑 markdown 的排印表未移植。
- dsh 的 a11y「running」读屏标签（`visuallyHidden`）未搬；扫光动画、折叠语义已一致。
- 回合尾的 `TurnUsagePanel`（token 用量 pill + 点击弹窗）与「加载更早」chip 未搬：前者随输入区/统计组（第五批），
  后者大罗一次性装载会话、没有分页（不放假控件）；点赞/点踩同理（无反馈后端）。
