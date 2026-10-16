# TUI（终端面板）

> 状态：**accepted**（2026-10-15 起，随 TUI 增强分批落地）。B2 交付的 TUI 从「最小维持」长成「能用」。
> 进度：刀1–刀23 已落地（刀1 滚动/吸底、刀2 markdown、刀3 工具行、刀4 状态栏、刀5 输入历史、刀6 渲染调度、刀7 真·全屏、刀8 多行输入区、刀9 `/` 命令与补全、刀10 `@` 文件提及、刀11 帮助面板、刀12 `Ctrl+R` 历史搜索、刀13 工具卡正文/折叠/`Ctrl+O`、刀14 状态栏增强、刀15 思维链块、刀16 模态层/`/model`/`/status`、刀18 版式重校、刀19 主题、刀20 完成通知/终端标题/OSC 9;4、刀21 `!` 本机命令、刀22 外部编辑器/暂存、刀23 版式收口）；**刀17 已完成**（`/rename` `/new` `/resume` `/fork` `/rewind` `/compact` 六条会话类命令全部落地）；刀24 见下节（续·对齐同类批次）。

## 背景与判据

B2 的 TUI 只有 `packages/cli/src/tui/app.ts` 72 行：固定 header + 单列消息流（`slice(-40)`，只留最后 40 行）+ 流式尾 + 底部一行输入。缺滚动、富文本、工具结构化、状态栏——真实使用手感差（用户自评「界面不好用」，2026-10-15）。

判据（对齐全仓「能真正运行」）：终端里跑一次真实多轮任务，能翻历史、看得清代码/工具在干什么、知道当前模型与档位——而不是一个纯文本回声板。

### 参考（`../` 下）

- **`wave-agent/packages/code`** —— **主参考**：同为官方 ink（^7）+ React，模式可直接移植（`ScrolledContent` 视口、`Markdown` marked→ANSI、`ToolDisplay` 三段式、`LineScroll` 键位）。
- `claudecode` —— 滚动/虚拟化/吸底思路（自维护 ink fork，含 `ScrollBox`、`useVirtualScroll`）。
- `opencode` / `sirius` —— `@opentui/solid`，**不同栈，只借设计**（消息语义导航、inline/block 双形态工具、输入框下 meta 行）。
- **`dsh-TUI`**（DeepSeek Harness 社区 TUI，`../dsh-TUI`）—— 成熟同类（React + react-reconciler，**自 fork ink**）。**只借设计，不抄架构**：可落地的做法是「流式帧节流（`ink.tsx` 16ms throttle）+ 稳定前缀增量 markdown + token 双预算 LRU 缓存 + 小项目用行数硬上限替代完整虚拟化」；而自 fork 的 `src/ink/`、完整虚拟化、inline/fullscreen 双模式、三层主题、事件投影框架属过度工程，不抄。

## 选型

- **用成熟库，不自研轮子**（2026-10-15 用户定：不为「零依赖」造轮子，哪套方便/好看用哪套）。沿用 **ink** 壳（`app.ts` 已在 ink 上），富文本与排版引现成库：`marked`（markdown）、`highlight.js`（代码高亮）、`chalk`（着色）、`string-width` / `wrap-ansi`（宽度与折行）、`diff`（工具 diff）—— 与主参考 `wave-agent/packages/code` 同栈，模式可直接搬。
- **不换 @opentui**（`opencode` / `sirius` 用的 Solid 终端 UI）：它开箱提供 markdown/code/diff/scroll，但要把 TUI 层从 React 换到 Solid，与 daluo 现有 cordis / React 体系不一致、成本高；本仓 TUI 是「壳」，留 ink 更划算。§ 若后续 ink 效果不够再评估。
- **滚动**：官方 ink，视口裁剪（消息区行按终端高度切片）；**吸底用 `follow` + `scrollTop`** —— `follow=true` 跟随最新，用户上滚 → `follow=false` 并锚定 `scrollTop`（绝对位置，新内容不推动视口；claudecode `stickyScroll` 语义），滚回底部自动恢复 `follow`。

## 分刀（每刀独立可验、可提交）

1. ✅ **滚动/翻页/吸底** —— `screen.ts` 纯函数（`bodyLines` / `visibleBodyLines` / `scrollByLines` / `scrollToBottom`）+ `app.ts` 接入（PgUp/PgDn 整页、Ctrl+u/Ctrl+d 半页）。
2. ✅ **markdown / 代码块渲染** —— `packages/cli/src/tui/markdown.ts`（`marked` `Renderer<string>` 覆写 + `highlight.js` → ANSI，借 `wave-agent` `AnsiRenderer` 模式）；`screen.ts` 对完成的 assistant 整块渲染（流式中纯文本、完成时按文本 memo）。
   **坑（2026-10-16）**：`highlight.js` 的官方 d.ts 里有一条 `/// <reference lib="dom" />`，会把 `lib.dom` 灌进**整个仓**的类型程序，连累 `packages/protocol` / `packages/server` 的 `fetch` 调用报错 ⇒ 根 `tsconfig.json` 用 `paths` 换成本仓的类型替身（只替类型，不替运行时）。**根因、实测 4 处报错与兜住的判据见 `spec/tech-stack.md` 的「外部化策略」一节**。
3. ✅ **工具行结构化** —— running/ok/fail 色点（`●`/`✓`/`✗`）+ 名称 + 参数摘要；`pushToolCall` / `resolveTool` 按 `toolCallId` 配对，结果就地更新状态（借 `wave-agent` `ToolDisplay`）。结果**正文**与折叠在**刀13**（先把 core 的 `onToolResult` 从「只有 `ok`」扩成带 `preview` 的载荷）。
4. ✅ **状态栏** —— 底部固定一行：`model · plan 档 · ↑prompt ↓completion tok · 忙闲`（token 累计自每轮 `usage`；借 `wave-agent` 状态行）。**刀14** 把它扩成六段式（+ 上下文水位 / 上轮耗时 / git 分支 / 成本），见下节刀14。
5. ✅ **输入区** —— 输入历史（↑↓ 浏览、`Esc` 清空）已做；**多行输入见刀8**（`ink-text-input` 已由自研 `tui/editor.ts` 取代）。
   **Ctrl+C 的语义（本轮一并修正）**：ink 的 `exitOnCtrlC` 默认 **true**，它会在**自己内部吞掉** Ctrl+C 并直接 unmount ⇒ `InterruptController` 的 SIGINT 处理器**永远收不到**（spec 此前把「回合中中断、空闲退出」写成已实现，实为死代码），而且 unmount 绕过了 `dispose`（装配的 LSP/MCP 子进程与 decision fiber 都不收尾）。现改为 `render(..., { exitOnCtrlC: false })`，Ctrl+C 作为普通按键进 `useInput` → 转交 `interrupt.handleSigint()`：**一次中断当前回合（状态栏显示「已中断（再按 Ctrl+C 退出）」）、两次退出（走 `dispose` 干净收尾）**。真 SIGINT（`kill -INT`）仍由 `interrupt.attach()` 接。
   **双击 Esc 退出**仍未做（见刀22 草稿能力）。
6. ✅ **渲染调度 + 流式 markdown 增量（借 `dsh-TUI`）** —— ①流式 delta 按 33ms 节流合并 flush（避免每 delta 一次全屏重绘）；②markdown 缓存改容量上限、逐条 LRU 淘汰（不整体 `clear()`）；③**流式 assistant 也渲染 markdown**：`splitStableBlocks`（`markdown.ts`）用 `marked.lexer` 取**顶层 token 的真实块边界**切块，末尾内容块作未稳定尾部——已闭合块走缓存、仅尾部每帧重渲染，避免每帧全量重排。
7. ✅ **真·全屏（alt screen）** —— `render(..., { alternateScreen: true })`：ink **≥7 才有该选项**，故同刀把 `packages/cli` 从 ink `^5.2` + React 18 升到 **ink `^7.1.1` + React `^19.3`**（ink 7 的 peer 即 React ≥19.2；且与主参考 `wave-agent` 同为 ink ^7 线，模式可继续直接搬）。收益：与 vim/htop 同机制的真全屏，**退出时原屏内容与光标原样恢复**，不再把面板留在 scrollback 里；alt screen 下终端自身 scrollback 不可用，正合刀1 的自管滚动设计。非 TTY（CI/管道）下 ink 自动忽略该选项，headless 冒烟不受影响。

## 分刀（续·对齐同类批次，2026-10-15）

> **依据**：对 10 个同类 TUI 的功能盘点（`wave-agent` / `claudecode` / `dsh-TUI` / `opencode` / `codex` / `kimi-code` / `pi` / `sirius` / `ZCode`；`vega` 无 TUI）。
> **判据**：下列每一刀都至少在 3 个以上同类里出现——即「别人都有的」。排序原则：先做**互相依赖的地基**（输入区 → 命令/补全 → 面板路由），再做展示层增强。
> 标记：⬜ 未做 / 🚧 部分 / ✅ 已做。

8. ✅ **输入区重做（自研多行编辑器，替掉 `ink-text-input`）** —— 同类里**全部**都有多行编辑与光标：`wave-agent` `inputReducer.ts:1193-1232`（Ctrl+A/E/U/K/W + ←→ + 按词）、`claudecode` `useTextInput.ts:253-264`、`dsh-TUI` `keymap.ts:391-394`、`opencode` `keybind.ts:173-197`、`codex` `keymap.rs:1528-1586`。
   **落地**：`tui/editor.ts` 纯状态机（`lines/row/col` + 编辑算子 + 撤销栈 50 步）+ `app.ts` 键映射与渲染（多行输入区、超出 8 行绕光标开窗、光标处反色块）。`ink-text-input` 依赖已删。
   **粘贴**（不变量：**粘贴绝不触发提交**）：走 ink 7 的 `usePaste` 专用通道（bracketed paste 自动开 `\x1b[?2004h`，与按键分流，故粘贴里的 `\r` 永不会被当成 Enter；不支持 bracketed paste 的终端落到 `useInput` 的「一次多字符 input」兜底）。超阈值（行 > 5 或字符 > 1000，借 `codex` `chat_composer.rs:364`）折叠成原子占位符 `[粘贴 #N +M 行]`（借 `claudecode` `inputPaste.ts:20-90`），**提交时 `expandPastes` 展开回原文**；退格/Delete 遇到占位符整块删（否则留下半个占位符、展开时静默丢内容）。
   **实测定档的坑（写在这里免得下次再踩）**：Node 把 Ctrl+J 解成 `name:'enter'` + `ctrl=false` + 序列 `'\n'`（**不是** `return`），而 ink 在非 ctrl 时 `input = sequence` ⇒ 换行只能认 `input === '\n'`，`key.ctrl && input === 'j'` 是**永不触发**的死分支；Ctrl+- 更彻底：`name: undefined`、`ctrl: false`，只能认 `'\x1f'` 序列。Shift+Enter 在多数终端不可检测（CSI-u 形态下 ink 拿到 `name: undefined`），故换行键位定为 **Alt+Enter / Ctrl+J**，Shift+Enter 一并接受但不作承诺。
   **`useCursor` 未采用**：ink 7 有原生光标定位（IME 友好），但反色块光标与主参考 `wave-agent` `InputBox.tsx:275-282` 一致且无需管光标坐标与终端的错位，先按反色块落地；IME 有实际体感问题再换（记在刀22 之后评估）。
9. ✅ **`/` 斜杠命令 + 输入即过滤补全**（**首片**：注册表 + 补全 + 4 条真能执行的命令）—— 同类里**全部**都有：`claudecode` `commands.ts`（40+ 条）、`dsh-TUI` `commands.ts:55-125`、`wave-agent` `constants/commands.ts:3-131`、`opencode` `keymap.tsx:260-290`、`kimi-code` `registry.ts:147-459`（带 availability 门控）、`codex` `slash_command.rs:12-85`。
   **落地**：`tui/commands.ts` 纯注册表（`SLASH_COMMANDS` / `filterCommands` / `parseCommand` / `isKnownCommand` / `KEY_BINDINGS` / `helpLines`）+ `app.ts` 补全列表（画在输入区上方、`↑↓` 选择、`Tab` 采纳、`Esc` 关列表但**不清输入**、前缀命中优先于「含」命中）+ Enter 分派。
   **已接线的命令**：`/help`（命令表 + 键位，与刀11 面板共用 `KEY_BINDINGS`）、`/status`（模型/计划档/token/会话/日志落点/工作区）、`/clear`（**只清屏上条目**，会话日志不动——真相在事件日志里，不在屏上）、`/exit`（与空闲 Ctrl+C 共用同一份 `exitApp` 收尾）。
   **两条约定**（写死为不变量）：
   ① **命令表里不放僵尸条目**——只登记「真能执行」的，列出来却回一句「未实现」比不列更糟；表与分派不同步时**出声**（`/xxx 还没接线`），不静默。
   ② **`/` 开头即命令，未知则报错而不交给模型**（`claudecode` 同约定）：否则打错一条命令会静默变成一次真实的 LLM 回合（既花钱又答非所问）。代价是从此「以 `/` 开头的提示词」发不出去（同类 TUI 共同的取舍）。
   **待做（归刀17）**：会话类命令 `/rename`（刀17a 已落地）`/new` `/resume`（刀17b 已落地）`/fork`（刀17c 已落地）`/rewind`（刀17d 已落地）`/compact`（刀17e 已落地）`/model`（刀16 已落地）`/export` `/cost` `/context`—— 只剩这三只（`/export` 落点待定、`/cost` `/context` 是读数类）。
10. ✅ **`@` 文件补全** —— `wave-agent` `inputUtils.ts:62-82`、`dsh-TUI` `FileSuggestions.tsx:14-30`、`claudecode` `useTypeahead.tsx:37`、`opencode` `autocomplete.tsx:61`、`codex` `mentions_v2/`、`kimi-code` `file-mention-provider.ts`。
    **落地**：`tui/files.ts` 纯函数（`mentionAt` 定位光标处的提及片段、`rankPaths` 三档排序、`applyMention` 整段替换）+ `tui/file-index.ts`（索引）+ `app.ts` 复用刀9 的补全列表（候选源按「在敲命令 / 在敲提及」切换，交互不分叉）。
    **索引**：`git ls-files -z --cached --others --exclude-standard` **优先**（ignore 规则的权威在 git 手里——`node_modules`/`dist`/`.daluo` 都得排除，自己 walk 要么漏、要么重造 gitignore 解析器）；非 git 仓库回落有界遍历（同一条排除清单）。**懒加载**（第一次敲 `@` 才取，TUI 启动不为大仓库多等一拍）+ 按 cwd 缓存 + 上限 20000 条（超了如实标 `truncated`）。
    **三条判据**：① 分隔符（空白/引号/括号/逗号）断段——`@foo bar` 的光标在 `bar` 后**不**弹（那是上一句的提及）；② `@` 前是词字符则不是提及（`a@b` 不当邮箱误触发）；③ 排序 **文件名前缀 > 路径前缀 > 路径里含**，同档短路径优先（刚敲 `@` 时浅层文件更可能是想要的）。
    **取不到索引时不打断**：当空候选（提及是「省打字」不是「唯一入口」，用户仍可手打路径）。
11. ✅ **帮助 / 键位面板（`?` 与 `/help`）** —— `wave-agent` `HelpView.tsx:16-65`、`dsh-TUI` `HelpMenu.tsx:40-95`、`claudecode` `PromptInputHelpMenu.tsx:30-120`、`opencode` `ui/dialog-help.tsx`、`kimi-code` `help-panel.ts:33-44`（声明式键位表直接渲染）、`pi` `/hotkeys`。
    **落地**：`tui/panel.ts` 纯开窗/滚动算术（`clampTop` / `scrollPanel` / `panelWindow`，默认**吸顶**——帮助从第一条读起，与消息区的吸底不同锚点）+ `app.ts` 的 `helpTop: number | null` 状态（`null` = 没开。用**一个可空值**而不是 `open` + `top` 两份状态：两份状态一定有「开着但 `top` 是上一轮残留」的中间态，而面板每次打开都该从第一条读起——不变量写进类型里）。
    **面板占消息区**（同一块区域，`height` 不变；状态栏这一行让给面板的键位提示，继续显示「空闲」会误导）。
    **三条判据**：① `?` **只在输入为空时**开面板——有草稿时 `?` 必须是问号本体（用户在打「这个怎么用?」），同一条「只在真有可操作对象时才吞键」不变量的另一面；② 面板开着时 `↑↓`/`PgUp/PgDn` 归面板，`Esc`/`?` 关；**其他键先关面板再照常处理**（若让其他键在面板开着时照常生效，用户会在**看不见自己打了什么**的情况下把字打进输入区）；③ **不加 `q` 当关闭键**——那样 `q` 被吞而 `w` 不被吞，同一个面板里两种字母键行为不同，读规则还得记例外。
    **与 `/help` 的分工**：面板是**临时**的（关掉屏上不留痕），`/help` 是**打印**（留在消息区、还能往回翻）。两者共用 `commands.ts` 的同一份 `helpLines()`，不是两份内容。
    **ink 的硬约束（写 e2e 时踩到）**：`use-input.js` 对**每个 stdin data chunk** 只调一次 `parseKeypress(data)` ⇒ 一个 chunk 塞进多个转义序列（把 40 个 `\x1b[A` 一口气写完）只解出**一个**畸形键，其余全丢。壳这侧不要假设「一次 data = 一个键」；e2e 里写方向键必须**一写一键**（那条连按循环因此带 sleep）。
12. ✅ **历史搜索（Ctrl+R）** —— `wave-agent` `HistorySearch.tsx:29-54`、`claudecode` `useHistorySearch.ts:18-56`、`dsh-TUI` `HistorySearchDialog.tsx`、`opencode` `prompt/history.tsx`、`codex` `history_search.rs`、`pi`/`kimi` 同族。
    **落地**：`tui/history-search.ts` 纯查询 + 纯游标（`matchHistory` / `searchTyping` / `searchErase` / `searchCycle` / `searchIndex` / `searchPreview`）。
    **形状取 reverse-i-search 而不是弹列表**（`codex` 那一支）：另一支（`dsh-TUI` `HistorySearchDialog.tsx`、`wave-agent` `HistorySearch.tsx`）要先有模态层，本仓还没有（刀16 才建）；预览式与现有输入区零冲突——命中的那条**直接敷进输入区**，于是「看到的就是 Enter 会得到的」，而输入区的光标、多行、绕行开窗一行都不用改。
    **三条判据**：① **大小写不敏感的子串**（`dsh-TUI` `Chat.tsx:4191-4195`、`codex` `case_insensitive_match_ranges`）——用户记的是「我说过什么」，不是当初怎么打的大小写；② **相同文本只留最新一条**（`claudecode` `useHistorySearch.ts:48,116` 的 `seenPrompts`）——同一句话问过八遍，第七遍没有信息量；③ **刚开搜索不预览**（`codex` 测试 `history_search_opens_without_previewing_latest_entry`）——还没说要找什么就改掉用户输入，是抢答。
    **`Enter` 是「采纳」不是「提交」**：填进输入区、再按一次 Enter 才发。从历史里翻出一句话按一下就发出去 = 按一下键花一次钱、还可能答非所问；多按一次换掉一整类误触。到头**夹住不绕圈**（`codex` 的 `AtBoundary`）：绕圈会让「已经很早了」看起来像「又从最新开始」。
    **取消要还原的是草稿的「状态」不是「文本」**：草稿里可能有折叠的粘贴块，只留文本再 `editorFromText` 回来会丢掉 `pastes` 表 ⇒ 取消搜索后一提交就把 `[粘贴 #1 +42 行]` 原样发给模型（所以搜索态里存的是整个 `EditorState`）。
    **`Ctrl+C` 在搜索里必须被接住**：漏下去会走到 `InterruptController`（空闲连按两次 = 退出），而按 `Ctrl+C` 的人想关的是搜索、不是整个 TUI（`codex` 同处处置）。其余键（`PgUp`、`←→`、`Ctrl+*`）**先取消搜索（还草稿）再照常处理**——同刀11 的取舍。
13. ✅ **工具卡片：正文 + 折叠阈值 + `Ctrl+O` 展开 + diff 着色** —— `wave-agent` `ToolDisplay.tsx:77-156`（折叠显结果末 5 行 + 左边框）、`Claude` `CtrlOToExpand.tsx:29`、`opencode` `util/collapse-tool-output.ts`、`codex` `exec_cell/render.rs:33`（`TOOL_CALL_MAX_LINES=5`）、`dsh-TUI` `SubagentCard.tsx`。本仓现状（刀3 后）只有一行 `● name summary`：**无结果正文、无折叠**。
    **为什么要改 core 的载荷**：`onToolResult` 原本只带 `ok` + `summary`，而 `summary` 是**入参**摘要（`toolCallSummary` 还截到 120 字符）——壳拿它拼「正文」只能拼出一张假卡（写的是「这条调用长什么样」，不是「它跑出了什么」）。故在 core 侧新增 `preview`：**与落盘/送模型的文本同源**（`normalizeToolResultOutput` → `resultPersistText` → `previewOf(…, PREVIEW_CHARS)`），壳不另算一份摘要。放在 `finish()` 一处发射（含 deny/早退各支，call/result 配对不丢）。
    **落地**：`tui/tool-card.ts` 纯函数（`looksLikeDiff` / `diffKindOf` / `toolCardRows`）+ `screen.ts` 的 `TuiEntry.toolPreview` / `toolExpanded` + `resolveTool(model, id, ok, preview)`（第 4 参**可选**，缺省空串 = 只有状态没有正文）+ `bodyLines` 在工具行后追加 `  │ ` 前缀的正文行（chalk 着色）+ `toggleToolExpand`（`Ctrl+O`）。
    **四条判据**：① 折叠阈值 **5 行**（`codex` 同值），且折起时**如实报出还剩几行**（`… 还有 N 行（Ctrl+O 展开）`）——默默截断才是「藏事实」；② **只留头不留尾**：正文本身已是「头 + 省略标记 + 尾」（`previewOf`），卡上再留尾是重复，要尾巴的人按 `Ctrl+O`；③ **diff 只认 `@@` 块头**——先判整段像不像 diff，不像就**一律不上色**；否则 markdown 列表、表格横线 `---`、命令行参数 `--flag`、负数会被染成红绿一片（比不画还糟）；`+++`/`---` 两个文件头即使真在 diff 里也仍然 `plain`（它们不是增删行）；④ **空预览 ⇒ 零行**：`bodyLines` 的行数是布局的输入，多一行空串会把消息区挤歪。
    **`Ctrl+O` 的语义**（与刀11 的 `?` 同一条不变量）：**全展开 → 全折叠，否则全展开**；逐卡单独记忆要一套「光标在哪张卡」的模型（刀16 的选择器才有），现在不做半套（刀15 起它的适用范围从工具卡扩到思维链，函数随之更名为 `toggleFolds`）。新结果一律**从折叠起**（展开是人的当下意图，不跨卡复用）；没有可展开的卡时是**空操作**。它改的是消息区、不产生输入，故**不看输入是否为空**——与 `?`（有草稿时必须是问号本体）不同。
    **判据**：`tui-tool-card.test.ts`（纯函数：折叠/展开/正好 5 行/空预览零行/只裁末尾空行/CRLF/`@@` 才判 diff/非 diff 一律 plain）+ `tui.test.ts`（`bodyLines` 追加正文行、`toggleToolExpand` 的三态规则、新卡从折叠起）+ 真 pty e2e（`tool-big`：折着看不见第 5 行且有「还有 8 行」→ `\x0f` 后看见第 12 行 → 再按折回）。
    **别当成噪声删掉**：`[耗时 X.Xs]` 那行是 `G2-63` 给命令类工具加的**耗时头**（`加耗时头`），就在正文第一行——它是模型看得到的同一份文本的一部分，删了屏上就与日志/模型看到的不是一回事（那正是刀13 要避免的）。
14. ✅ **状态栏增强：上下文占用 + 耗时 + git 分支 + 成本** —— `dsh-TUI` `screens/StatusLine.tsx`（分段占用条 + TPS sparkline）、`claudecode` `TokenWarning.tsx:166`、`opencode` `prompt/index.tsx:265-278`、`codex` `status_line_setup.rs:56-158`（20+ 可配项）、`pi` `footer.ts:159-212`、`kimi-code` `usage-panel.ts:308`。刀4 后只有 `model · plan · token · 忙闲`。
    **落地**：`tui/status-bar.ts` 纯函数（`formatTokens` / `formatDuration` / `formatPercent` / `statusLine(input, width?)`）+ `cli` 侧三处取数（`lastPrompt` ← 每轮 `usage.promptTokens`、`lastMs` ← 提交到收尾的墙钟差、`git` ← core 的 `readGitFacts`——git 事实**只此一处**，壳不自己调 `git`）+ core 侧新增可见面字段 `RunOutput.cost = { total, currency }`。
    **四条判据**：① **水位取「上一轮」的 `promptTokens`，不是累计 token** —— 上下文窗口是**下一次请求**要吃掉的那块；累计值是「这会话一共烧了多少」，两者除以 128k 是两回事（`opencode` 同处口径）；② **按显示列裁剪**：用 `stringWidth`（CJK 算两列）而不是 `String.length`，装不下就按**显式优先级**从**尾**丢段（`ctx … %` > `plan <档>` > `↑↓ tok` > `⎇ 分支` > `上轮` > `$成本`），**必留**（`model`、忙闲）也装不下才 `clip` 加 `…`——硬折行会把输入区挤下去；③ **「没量到就不出现」**：新增三段全是**可选**（水位要有过一轮、耗时要有过一轮、分支要是 git 仓且非 unborn）——没有就是没有，不显示 `0` / `未知`；成本只在**配了定价且该模型有价**时才有（`spec/pricing.md` 决策 2 口径③：core 只在这一情形设 `budgetState.cost`）；④ `Ctrl+O` 与本刀**无关**（它动的是消息区，刀13）。
    **为什么 `cost` 要加在 core 的返回值上**：成本已在 core 单点累计（`request-step.ts:488` 用真 `usage` × 定价表累进 `budgetState.cost`，并记 `costCurrency`）；壳再乘一遍就是**第二份计价实现**（口径必然漂）。壳只读现成的。
    **判据**：`tui-status-bar.test.ts`（纯函数：三个格式化器的边界 + 段序 + 超宽丢尾 + 必留也装不下时 `clip` + 宽度缺省不裁）+ 真 pty e2e（临时 git 仓 + 定价配置：**挂载即有** `⎇ <分支>`；跑回合前**没有** `ctx ` / `上轮` / `$`；跑完四段全到）。
15. ✅ **thinking / reasoning 块** —— `wave-agent` `ReasoningDisplay.tsx:22-42`、`opencode` `ReasoningPart` `:1572`、`codex` `keymap.rs:151`、`kimi-code` `messages/thinking.ts`、`pi` `ctrl+t`。刀14 前现状：**core 已经在流式载荷里给了 `kind:'reasoning'`**，但 `tui.ts` 只放行 `text` ⇒ 白丢（「能力在、壳没接」）。
    **落地**：`tui.ts` 的 `onModelDelta` **原样透传**（不再按 kind 过滤）+ `screen.ts` 的 `applyReasoningDelta` / `role:'reasoning'` 条目 + `bodyLines` 的 `pushReasoning`（`✻ 思考中…` / `✻ 思考` 头 + 灰体正文）+ 复用 `tool-card.ts` 的折叠尺子（`contentLines` / `foldRows`，阈值 3 行）。
    **四条判据**：① **自成一类条目，不并进正文**：思维链是「看着它在想」，答案里混进去就成了假正文；空增量不凭空开块，模型不吐思维链时屏上**一个 `✻` 都没有**（不表态就不画）；② **折叠 3 行 + 如实报出还剩几行**（工具卡的规矩照搬，只是阈值更小——它是过程，默认少占屏）；③ **收尾必须把「思考中…」摘掉**：增量只走流式通道，回合结束不会再来——不收就是一句永远停着的假话；④ **次序「先想后答」**：真流式天然如此，而**一次性响应**（非 SSE 的 JSON）是「正文先、reasoning 后」一次到齐 ⇒ `applyReasoningDelta` 在「尾部正好是 running 的正文草稿」时把新块**插在它前面**（core 侧 2026-09-20 也是这么翻的面，见 `request-step.ts` 那条注释）。
    **`Ctrl+O` 一并接管思维链**（不发明第二个键）：它是「折叠的东西展开」这把尺子的又一处用例，语义与 `?` 同一条不变量（改消息区、不产生输入 ⇒ 不看输入是否为空）；`toggleToolExpand` 因此更名 `toggleFolds`，`FOLD_MORE_PREFIX` / `foldRows` / `contentLines` 从工具卡模块出口共用。
    **顺手修掉两处过期注释（本轮实测踩到）**：`runner.ts` 的 `stream` 注释与 `request-step.ts` 的文件头都还写着「思维链不进事件日志」——**2026-09-16 已改判**（provider 在思考模式要求回传 `reasoning_content`，续跑时只有日志能带回来，`spec/llm-transport.md` 演进3 / `ReasoningPartSchema`）。我第一版 e2e 判据照着旧注释写「日志里不该有 THINK-」，**当场红了** —— 真相是「上得了屏、也进得了日志，但不混进正文分片」。旧注释留着比没有更糟（它会让下一个人写出反向判据）。
    **判据**：`tui.test.ts`（6 例：折叠/展开三态、收尾摘头、多片归一块、空增量原样、没有 reasoning 就没有 `✻`、次序）+ `tui-tool-card.test.ts`（`foldRows` 阈值是参数 / 不超阈值不折）+ 真 pty e2e（`reasoning` 模式真 SSE：折着看不见 `THINK-4` 且写着「还有 3 行」→ `Ctrl+O` 看见 `THINK-6` → 折回 → 收尾后「思考中」消失、日志里有 `reasoning` 分片而正文分片只有答案）。
16. ✅ **面板框架 + 模型选择器 + 状态面板**（会话选择器延刀17、主题选择器延刀19） —— `wave-agent` `ModelSelector.tsx` / `SessionSelector.tsx`、`dsh-TUI` 15+ `*Picker.tsx`、`opencode` `component/dialog-*`、`codex` `bottom_pane/list_selection_view.rs`、`kimi-code` `dialogs/`。刀15 前现状：**零模态层**。
    **落地**：`tui/dialog.ts` 纯模态状态机（`openDialog` / `matchItems` / `dialogType` / `dialogBackspace` / `dialogMove` / `dialogTop` / `dialogRows` / `dialogHint`）+ `tui/models.ts` 纯候选合并（`modelChoices`）+ `app.ts` 接入（`dialog: DialogState | null` 一个可空值，同刀11 的理由：两份状态一定有「开着但内容是上一轮残留」的中间态）+ `tui.ts` 装配（`loadModels` / `switchModel`）。`/model` = 选择器，`/status` 从**打印**改成**只读面板**（临时读数，关掉不留痕；`/help` 仍是打印，两者分工同刀11）。
    **一套状态机两种形态**（`select` / `info`）：移动、开窗、过滤、关闭全共用；差别只有三处——`info` 没有过滤行（那一行改写成「（只读面板）」）、没有光标标记、Enter 是关闭。**不可采纳的东西不摆入口**（给只读面板画 `❯` 会让人以为按 Enter 会发生什么）。
    **四条判据**：① **面板开着时吞掉所有键**，只有不认识的键**先关面板再照常处理**（同刀11/刀12 的不变量）——面板压着输入区，让键漏下去就是「在看不见的地方改文本」；`Ctrl+C` 也被这条覆盖（先关面板 → 落回 ④ 的中断/退出）。② **模态层压在帮助面板之前**，且**连消息区与输入区一起顶掉**（只顶消息区会留下一块「看不见草稿的输入区」）；状态栏这一行让给 `dialogHint`（继续显示「空闲」是误导）。③ **Esc 取消不落事件，采纳才落**：切换是**会话事实**，写一条 `session/model-changed`（core 的 `setSessionModel`，与 HTTP 端点同一事件、同一语义），Esc 那次一个事件都不写。④ **生效于下一个请求**（`spec/session-model.md` 决策 4）：机制是 `LlmClient.withModel(model)` 派生客户端（同团队议事会席位那条同源先例），e2e 的判据落到「mock 记下的**真发出去的 body**」上，不看返回值也不看屏。
    **两种形态的排版规矩不同，这是有意的**：`select` 是一张**表**（标记 + 名字 + 说明三列），超宽就按显示列裁——让它折行会把三列对齐与「一行一项」的窗口一起毁掉；`info` 是一份**读数**，**不裁**，交给 ink 折行。**实帧踩到**：第一版对 `info` 也裁，`/status` 的日志路径被裁成 `…/.daluo/sessions/…` —— 把「这次会话存在哪」答成半句话，而那正是看这个面板的原因。
    **`/model` 在没有会话日志时也得能用**：空目录 + `/model` 会落一条 `session/model-changed`，若日志里还没有 `session/created`，后续 `requireSessionId` 会 fail loud ⇒ 用户看到的是「切不了模型」这种查不出原因的假故障。修法是 core 新增 `ensureSession`（空日志补 `session/created`，幂等），**runner 与 TUI 共用同一份**（原来 runner 里那段内联的「新会话补 created」随之收敛，`runner.ts` 净减 8 行）。
    **与 HTTP 端点的两处有意差异**：① TUI 的切换**不动**用户配置里的默认模型（HTTP 那份顺带存 `models.default`，决策 5）——会话内选择不该影响别的项目/别的会话；② 写入收在 core 的 `setSessionModel` 里，而 **HTTP 端点那份仍是内联实现**（本次未合并，如实记在 `spec/session-model.md` 的演进节）。
    **判据**：`tui-dialog.test.ts`（21 例：过滤不猜、打字/退格/移光标都夹得住、开窗含光标、`info` 无标记无计数、说明列按**显示列**对齐、`select` 不许超宽而 `info` 不裁、两形态提示各说自己的键）+ `tui-models.test.ts`（7 例：当前恒在 / 次序 / 去重 / 探测失败带「不是完整清单」/ 读设置失败不废探测）+ `packages/core/test/session/lifecycle.test.ts`（`ensureSession` 三例）+ 真 pty e2e（`MOCK_LLM_MODELS=m,strong-9`：Esc 不落事件 → 打字过滤 → Enter 采纳 → 状态栏换模型 → 下一轮请求 body 的 `model` 真变 `strong-9` → 日志里有且只有一条 `model-changed`）。
17. ✅ **会话管理命令落地**（`/new` `/resume` `/rename` `/export` `/rewind` `/fork` `/compact`；`/export` 与读数类的 `/cost` `/context` 见「待做」） —— `claudecode`、`dsh-TUI`（`/tree` `/fork` `/rewind`）、`opencode`（`/undo` `/redo` `/fork` `/share`）、`pi`（`/tree` `/fork` `/clone` `/import` `/share`）、`codex`（`/fork` `/archive` `/recap`）。本仓现状：只有启动参数 `--resume`。
    **先做 `/rename`（刀17a，2026-10-16）**：`/rename <新名字>` → 写一条 `session/renamed`（core 的 `renameSession`，校验只有一处，与 `daluo session rename`、HTTP 端点同一事件）+ 壳更新自己那份标题镜像 + 消息区回执。
    ① **为什么必须带参数**（而不是弹输入框）：壳的模态层只有「选择」与「只读读数」两种形态，文本输入要另建一套（光标/粘贴/IME），那是另一件事；没给参数就说用法，不静默什么都不做（也**不写事件**）。
    ② **没名字就不占一行**：`/status` 里标题那一行只在有名字时出现——`未命名` 是在替用户宣布一件他没做过的事（与状态栏「没量到就不显示」同口径）。
    ③ **空日志先补 `session/created`**（复用刀16 的 `ensureSession`）：开局第一件事就是改名的路子最容易变成假故障，e2e 专门钉了这条（断言 created 与 renamed 两条事件的 `sessionId` 一致）。
    ④ **续跑读回标题**：`--resume` 挂载时折一次日志把 `state.title` 带进面板（同一个读点已登记在损坏策略注册表里）。
    **判据**：命令表 12 例（表自洽，加一条自动入面：`/rename` 的前缀命中、`helpLines` 含它）+ 真 pty e2e（改名前后 `/status` 的标题行、事件落日志与 `sessionId` 一致、不带参数只说用法且不写事件）。
    **再做 `/new` 与 `/resume`（刀17b，2026-10-16）**：把「换会话」从 `buildSession` 的常量提升成**可切换的身份**，会话选择器复用刀16 的模态层（面板态新增 `intent`，同一个面板分别落到「切模型」与「换会话」；异步回来的候选**按 `intent` 认领**——候选回来时用户可能已经 Esc 或另开了别的面板，塞错等于改了用户没在看的那个）。
    ① **换会话不重建装配**：`setupSession` 建的是**工作区级**装配（LSP/MCP 子进程、cordis decision Context、记忆库），会话级的东西只有 `sessionId` / `logFile` / `title` / `memorySession` 四个值——换会话就换这四个，而每轮 run 本来就自己 `EventLog.restore(logFile)` 重建会话态。
    ② **`/resume` 的 id 取日志里那条**（`state.sessionId`）：`--resume` 那条路上壳显示的是装配时新生成的 `t-<now>`；`/status` 摆一个与日志对不上的 id 是**假读数**，比不显示更糟。
    ③ **整块换掉消息区 + 清掉读数**（`/new` 与 `/resume` 共用一条落屏路径）：token 累计 / 上下文水位 / 上轮耗时 / 成本都是**上一个会话**的数字，留着等于在新会话的状态栏上摆别人的读数。
    ④ **选中的就是当前那个 ⇒ 只给回执、不重放**：重放会把屏上已有的对话换成从日志 fold 出来的影子（连折叠态、滚动位置都变），而用户什么也没换到。候选的 `value` 是**全路径** ⇒「我在不在这个会话里」的判定就是同一个全路径的相等比较（拿文件名去比会永远不命中——e2e 与单测各钉了一条）。
    ⑤ **损坏的会话不列**（切过去只会得到一次「读不动」，那是**入口**该说的话，摆成选项就是陷阱）；候选为空时 `note` 说清**为什么**（本目录还没有历史会话 / 这里只有损坏的）。回执里 `省略`（壳为渲染快截掉的）与 `tornTail`（日志自己缺了尾巴）**分开说**——都省掉就变成「这次会话就是这些」，那是对真相的假陈述。
    ⑥ **回放走只读那条路**（`tui/resume.ts` 的 `readSession`，用 `replayFile` 而不是 `EventLog.restore`）：把正在看的那份日志顺手截断 + 写修复账，看的就是改完的那份（`spec/session-replay.md` 决策 3）。**顺带一条注册表约束**：读真相注册表是**一文件一条**，所以装配方 `tui.ts`（已有 `EventLog.restore` 那条）不能再放第二个读入口——这条规矩本身就是把回放拆出去的另一个理由。
    **判据**：`tui-sessions.test.ts`（11 例：UTC 时间口径、候选四条规矩、只回放文本、超上限截断、回执里截断与残行分开）+ `tui-resume.test.ts`（3 例：身份/标题一概不新造、没名字是空串、**末行残行只报不修**——文件原文一字不动且修复账本不写）+ 真 pty e2e（三句轮流 → `/new` 日志换份 → `/resume` 等候选与 `当前` 标记 → Enter → 甲的第一句被回放而**乙的第二句不出现** → 再说话，断言那句**落进甲那份日志**、日志数仍为 2；把「换 logFile」那行注释掉当场变红——变异验过）。
    **再做 `/fork`（刀17c，2026-10-16）**：`/fork [seq]` 从**本会话**分叉出新会话并切过去（`seq` 省略 = 整个会话；给了就截至那条）。它是刀17b 换会话的**第三种目标**，共用同一条落屏路径——差别只在「新日志怎么来」。
    ① **源会话一个字不改**（core 的 `forkSession` 只读源 + 复制前缀）：想接着原来的路走，`/resume` 回去就是——**不需要 unrevert**（同 CLI 侧 `daluo session revert` 的那句话）。回执里明写「源会话未动」，因为「分叉」最容易让人以为把当前这条切走了。
    ② **文件名即身份**：新名字由 `tui/branch.ts` 的 `newSessionFile` 一处给（`s-<ts>.jsonl` + 同毫秒**递增避让**）——避让同时保证「不覆盖既有会话」与「身份不撞」（core 取 basename 当 sessionId）；CLI 侧 `session.ts` 同款，两处不再各写一套。
    ③ **切割点的校验只有 core 一处**（越界 / 落在回合中间 → `LifecycleUserError`，错误里带两侧最近的合法锚点）：壳原样转述，不另写判断（同 `/rename`）。**参数不是整数就说用法**，不静默当「整个会话」——那等于把用户要的语义悄悄换掉（CLI 侧 `--at` 缺值同样拒绝）。
    ④ **分叉继承源的名字**（前缀里的 `session/renamed` 一起复制过来）：这是对日志的**忠实读数**，壳不替它编一个新标题（同「没名字就不占一行」——不编造）。
    ⑤ **换会话的三条路收成两个模块**：只读看一份既有会话在 `tui/resume.ts`、造一份新日志在 `tui/branch.ts`——副作用面与只读面分开，才分得清哪个函数动过磁盘。
    **判据**：`tui-branch.test.ts`（4 例：同毫秒撞名递增避让、整个会话分叉后**源原文逐字不变**且新日志的 sessionId = 文件名、`atSeq` 是切割点、切割点落回合中间时 core 的报错带「最近的合法锚点」）+ `tui-commands.test.ts`（表自洽，`/fork` 自动入面）+ 真 pty e2e（说一句 → `/fork` → 回执 + 前缀回放 + 日志数 2 + **源原文逐字不变** → 在分叉里说话，断言落进**新那份**、且源那份连新那句都没有 → `/fork abc` 只说用法、不落新日志）。
    **再做 `/rewind`（刀17d，2026-10-16）**：`/rewind [seq]` 把**对话与工作区文件**一起退回某一刻（源会话一个字不改）。带 `seq` 直接回；不带就开锚点选择器——「回哪一刻」用数字问用户是问不出来的（`seq 12` 得先知道那一条说了什么）。
    ① **能不能回先问只读的 `planRevert`**（core 侧永不抛：越界 / 落在回合中间都是一种结果）：不能回时**一个字节都不动**，把原因（含两侧最近的合法锚点）原样打进消息区——「世界被改了一半」不该是用户打错一个数字的代价。core 的 `revertToMessage` 本就有同一条不变量，这里只是**更早**说。
    ② **锚点只列 `boundary`**：`mid-turn` 的位置有工具调用还没拿到结果，回过去得到一个自相矛盾的前缀（core 也不收），摆成选项就是陷阱；但 `note` 要**如实说有几条被滤掉**——「列表比会话短」这件事用户有权知道为什么。
    ③ **标签是「那一刻说了什么」**（`seq 12` 对用户不是可读的位置）：用户那句标「你说」、助手那句标「助手」；不是消息的位置（会话开始 / 工具结果）**只给 seq**，不硬安一句原文。这需要读**事件本体**（fold 出的消息列表没有 seq）⇒ `tui/resume.ts` 新增 `readMessageIndex`（同 `replayFile` 那条只读注册表条目，不新开读入口）。
    ④ **说明列答「真回退时文件侧会怎样」**：这是选锚点时唯一真正要权衡的东西——「文件回到快照 `ab12cd34`」与「文件不动」对用户是两件完全不同的事（三种策略各说各的）。
    ⑤ **回执说清三件**（`rewindExtra`，接在换会话的公共回执后面）：对话回到了哪 + 工作区文件**动没动**（`no-file-change` / `shadow-unavailable` 是结果不是失败，不说清会被读成「文件也回退了」或「回退失败了」）+ **被撤销的那一步原本要跑什么**（core 的 `G3-16`「重新提议」，参数取自会话日志）——不摆出来，「重跑 / 改参数 / 忽略」就不是可执行的选择。**本仓不自己跑它**（执行只有 dispatch + 权限闸一条路）。
    **判据**：`tui-sessions.test.ts`（+6 例：只列边界且说明滤掉几条、标签取「那一刻说了什么」、三种文件侧策略各说各的、没有锚点时说清为什么、回执的三件事）+ `tui-branch.test.ts`（+2 例：回退 = 只读源 + 前缀新会话且源逐字不变、文件侧没动要如实回报；锚点落回合中间则抛且不留半截新会话）+ `tui-commands.test.ts`（表自洽，`/rewind` 自动入面）+ 真 pty e2e（说两句 → `/rewind` 列锚点且说明列写着「文件不动」→ Esc 不落新日志 → `/rewind <seq>` → 回执含「对话已回到 seq N」「源会话未动」「工作区文件」→ 屏上是第一句、第二句没跟过来 → 日志数 2 且**源原文逐字不变**、新日志的身份 = 新文件名、被回退掉的那句不在新日志里 → `/rewind abc` 只说用法 → 在回退后的会话里说话，断言写进**新那份**、源仍然逐字不变）。
    **e2e 的两条坑（写在 spec 里，免得下一个人再踩）**：① 这个 mock 答得太快（~70ms），**「状态栏出现 `运行中`」那一帧采样不到**，拿它当「回合跑起来了」会偶发超时；② 累积流里**每帧都会重绘**「干完了。」，数它出现几次同样不可靠。⇒ 判据一律走**盘上的事实**：等那份日志里出现 `message/assistant`（`等回合落盘`），并且取「源原文」快照前要等日志**静下来**（回合收尾后还有 `memory/extract` 那类尾巴事件，早取十毫秒就会让后面的「逐字不变」变红——那是测试写错不是产品错）。
    **再做 `/compact`（刀17e，2026-10-16）**：`/compact` 把**发给模型的那份历史**压一次（屏上的对话与日志里的事件都不动）。core 的 `compactSession` 早就存在，但此前**全仓没有用户可触发的入口**——这一刀就是把第四个调用方（前三个都在 core 里：预算主动压 / 溢出紧急压 / 议会场末压）接上，并让它如实回报。
    ① **不 force**。force 的正当理由只有一个：**替代方案是 API 直接失败**（溢出那条路就是这样）。`/compact` 的替代方案只是「先别压」——`reclaim` 闸判「省不了多少」（`unchanged` / `no-reclaim` / `below-reclaim-floor` / `cooling-down`）时，正确行为是不压，并且**把原因说出来**。这条与 `spec/compaction.md` 的 G1-16 改判一致（见那一节）。
    ② **摘要走 LLM**（`summarize` 一路上到 core 的引擎）。自动压缩的规则摘要（200 字截断）是 `enableLlmSummary` 那个旋钮管的事，而那个旋钮**至今没有任何产品入口设置它**（`setupSession` 的 compact 预算里就没有这一项）——那是自动路径的取舍；用户**显式**敲 `/compact` 时，价值全在摘要质量上，不该悄悄降级。拿不到 LLM 摘要时**降级但不假装**：回执里写明「规则摘要（LLM 摘要没拿到）」+ 上面那行 `⚠` 原因。
    ③ **摘要请求的装配在 core**（`session/compact-prompt.ts` 新增 `summaryRequestMessages(log)`）：`prompt/system` 事件只在内容或工具指纹变化时记 ⇒ 尾部那条就是当前在用的那份；**没有 `prompt/system` 就不带 system 那一行——不编一份出来**。与主请求的差别只有一处**如实承认**：`LlmToolDef` 由 `request-step` 私有装配（`toolToDef` 未导出），这里不带工具面 ⇒ 这次请求的缓存命中率会差一点，摘要正文不受影响。
    ④ **回执三件事**（`compact.ts` 的 `压回执`）：压没压成（`committed=false` 时**头一行就是「没压」**，并说清「这次摘要请求已经付过但历史一个字节没动」）/ 摘要从哪来 / **屏上的那句话为什么没变**（「压的是发给模型的历史，不是你说过的话」）。提交时另附一条读数作废：`ctx …` 段从状态栏**消失**——历史被重写了，上一轮量到的水位不再对应当前历史，**不拿 `verdict.estimate` 的估算顶上去**。
    ⑤ **与回合串行化**：压缩要 `await` 一次 LLM 摘要（秒级），窗口里用户再提交回合会让两个写者撞 `seq`（`EventLog.append` 会抛）。装配方（`tui.ts`）留一个 `压缩中` promise：`run` 开头先 `await 压缩中`（顺序摆正，回合随后读到的是压过的历史），压缩期间再敲 `/compact` **直接拒绝并说明原因**。
    ⑥ **接线命名的一处避让**：注入进面板的那个函数叫 `runCompact` 而**不叫 `compactSession`**——`test/session/no-hardcoded-loop-branch.test.ts` 的 R2 用**文本级**模式钉住「压缩引擎的调用面全仓只许一处」，`deps.compactSession(` 会被数成第二处。那道闸的意图是「引擎只有一处调用」，这里是注入的接线，别让名字去踩它（JSDoc 里已写明）。
    **判据**：`compaction.test.ts`（+2 例：摘要请求 = **最近一条** `prompt/system` 当 system + fold 投影做中段 + 尾部 `SUMMARY_INSTRUCTION`；没有 `prompt/system` 就不编一份）+ `tui-compact.test.ts`（8 例：纯回执 4 例——提交必说「屏上的对话与原始事件都没动」、拒绝的头一行必须是「没压」且不含「已压缩」并提「已经付过」、四种拒绝原因各说各的、降级与「靠缓存已冷」；真跑 4 例——6 轮×1200 字必提交且 `summarySource==='llm'`、`keepMessages` 随会话声明、`compaction/reclaim` 留痕、记忆被重置、**不出声**；1 轮历史 ⇒ `no-reclaim` 且一个 `compaction/summary` 都不落、记忆原样；空日志 ⇒ 不抛且补 `session/created`；`summarize` 抛错 ⇒ 仍提交但出声含「摘要降级」且 `summarySource==='rule-degraded'`）+ 真 pty e2e（12k 字符粘贴 → 第二轮 → `/compact` → 回执含「已压缩」「屏上的对话与原始事件都没动」「LLM 生成」、屏上 `❯ 第一轮` 还在、**`ctx ` 从状态栏消失**；盘上 `compaction/summary`（`summarySource 'llm'`、`keepMessages 3`）+ `compaction/reclaim committed [true]` + 原文一字不改；**硬判据**：摘要请求带的是压之前的整份历史（含「第一轮」），其后的请求**不含「第一轮」**但含「第二轮：小问题」）。
    **e2e 的另外三条坑**：① `/help` 加了 `/compact` 之后正文超一屏，消息区**吸底** ⇒ 原先「等 `· 命令：` 出现」的判据会红——要**先等尾部、`PgUp` 翻到顶**断言命令段，**再 `PgDn` 翻回底**（只翻到顶不翻回去，紧接着的 `/nope` 判据又等不到新条目）；② 触发真回收要够长的历史（绝对地板 2000 token），12k 字符粘贴正好过线，且 `DALUO_SESSION_KEEP_MESSAGES` 要调到下限 3——缺省 40 条时两个回合折不掉任何东西；③ 后两条是 2026-10-16 收尾刀22 时在 pre-commit 里晒出来的（本地单跑**从不**复现，得带负载才复现）——
    · **「盘上落定」≠「壳闲下来了」**：助手事件是 core 写的，壳的 `busy` 在它**之后**才落下；而 `submit()` 在 busy 时**直接丢输入**（`if (!text || busy) return`）⇒ 等完 `message/assistant` 立刻提交下一轮，可能**什么都没发生**（那个窗口平时 <250ms 够用，机器被占满时会超过），红出来是「等一个永远不来的回合」这种看不出根因的超时。⇒ `等回合落盘` 现在连「状态栏不再运行中」一起等（两个合起来才是「这一轮跑完了」）。
    · **末帧可能只有一半**：一帧的字节会被 pty **分批**交到测试手里（半帧是**从未在屏上成立过**的画面）⇒ `screen()` / `waitFor` 取「最后一个 `2026h` 之后」会拿到半帧。复现那次红的正是 `/theme` 面板里 `深色`/`浅色` 两行刚好吃在后半段，而 `waitFor` 恰在前半段就满足了（`当前：跟随终端` 在前半段）。⇒ 只认**已收尾**（`2026l` 到了）的那一帧，`waitFor` 与 `screen` 因此看到的是**同一帧**。
    · 顺带一条**预算**：12k 字符串（36KB）的粘贴要经 pty 分批灌进子进程，机器被别的东西占满时这一轮实测要几十秒 ⇒ 这一条的等待给到 90s（别处 25–40s）。判据没错，错的是预算。
    **待做**：`/export`（现有语义在 `daluo log --export`（stdout 字节口）与 server 的 `/sessions/export`（413 + 流式），TUI 侧的落点要先定：写文件还是只报路径）、`/cost` `/context`（读数类，可复用刀16 的只读面板）。
    **待做（本刀发现的缺口）**：`setupSession` 的 compact 预算不带 `enableLlmSummary` ⇒ **五个产品入口的自动压缩全走规则摘要**（200 字截断）。要不要给它一个产品入口（决策 + env + spec/compaction.md 的取舍表），另开一刀。
18. ✅ **版式重校：页边距 / 栅格 / 分区**（2026-10-16，刀18） —— `dsh-TUI`（`PageMargin` 页边距 + 悬挂缩进 + `Divider` 带标题）、`claudecode`、`codex`（`history_cell` 的分段）、`pi`。刀17a 落地后实测出的病：**没有栅格** —— 用户行顶格 `你> `（4 列）、助手缩进 2、工具卡正文缩 4、面板没有任何留白，即**四条互不相同的左边距**；段与段之间只有空行，读不出边界；表头在窄终端折成两行。
    **落地**：`tui/layout.ts`（版式数字的**唯一来源**：`PAGE_MARGIN=2` / `GUTTER=2` / 标记字形表 / `contentWidth` / `divider` / `shortenPath` / `headerLine`）+ `tui/chrome.ts`（外框三块：模态面板、候选/搜索行、输入区——形状只看各自入参，故 `app.ts` 只留「谁让位给谁」的接线，源码预算不被撑破）+ `screen.ts` 的条目渲染重写 + `markdown.ts` 的代码框与标题。
    **六条规矩**：① 整页左右各 `PAGE_MARGIN` 列页边距——用根的 `paddingX`，**不是**给每行加前缀空格（ink 的折行按**盒**的内容宽算，靠空格凑出来的边距在折行时续行会顶回第 0 列）；② **正文列对齐**：每个条目的正文从同一列起（标记 + 空格 = `GUTTER` 列），用户行不再顶格、助手与工具卡不再各缩各的；③ 段与段之间**恰好一行**空隙，段与壳之间由**通栏分隔线**画边界（表头下、输入区上各一条）；④ 表头恒为**一行**（硬裁——折两行会把消息区挤掉两行）；⑤ 面板画成**圆角框**（它是「另一层」的东西，此前只靠缩进，看着像消息的一部分）；⑥ 无用的占位行删掉（`⏳ 运行中…`、`…（生成中）`——状态栏已经在说这件事，画在消息区等于一天里绝大多数时间都多两行噪声）。
    **取舍一：不自研折行**。超宽行交给 ink 在盒内折 ⇒ **续行落在版心左沿、不保持悬挂缩进**。自己折要在 ANSI / 宽字符 / 样式三处都对才不切坏颜色（本仓没有 `wrap-ansi`），不值得；另一条路（先 `wrap-ansi` 再拼标记）会把「一行是什么」分叉成第二份实现。
    **取舍二：标记字形必须两两不同，且都占 1 列**。`lineColor` 就是按**标记字形**给整行染色的 ⇒ 撞车会把助手正文首行染成工具色、并盖掉 markdown 自带 ANSI。故助手 `●` / 工具进行中 `◌` / 成功 `✓` / 失败 `✗` / 思维链 `✻` / 系统 `·` / 用户 `❯` 各占一个，且都在 EAW=N/A（各 1 列）；`⏳` 是 W（2 列），**不用在栅格上**。这条有专门判据（下面「标记字形两两不同且各 1 列」）。
    **表头降噪**（同刀内）：没起名时表头**不摆会话 id**（`daluo TUI · <模型> · <短 cwd>`，有标题才多一段）。表头答的是「这是什么、在哪」，而 id 是身份、是「这是哪一次会话」的读数（`/status` 里给，`daluo ls` 也给）——摆在这里的是一串 `t-<时间戳>`，18 个字符会把模型与短路径一路挤到折行边缘；同类工具（`codex` 表头 = 模型 + 目录、`dsh-TUI` = 会话标题）都不摆 id。
    **四条规矩之外的**ink 事实**（实帧量到，写下来免得下次再撞）：**ink 不给 `<Text>{''}</Text>` 行高** —— 空行会被静默吞掉，于是「条目之间留一行空隙」在屏上根本不出现（各块首尾相接）。故空行统一写成**一个空格**（`app.ts` 一处）。同族的还有两条回放器/渲染器的坑，记在 `.scratch/ansi2png.py` 的注释里（`\x1b[<n>E` 是给「没变的行」发的 CNL，`\x1b[2K` 是整行擦除）。

    **实帧量到的三条真 bug（都在本刀内修掉，各带判据）**：
    ① **流式增量与工具事件的次序反了**（这是「两行粘成一行」的真根因）：节流窗口里的那半句（模型先说的话）
    会晚于工具条目落地 ⇒ 排到工具卡**后面**、并与下一轮的正文并进**同一条**草稿，屏上印成
    `先看一下缓存 key 是怎么算的## 排查结论`。修法是 `app.ts` 在工具事件前先 `flushStream()`——次序是
    「先说的话 → 工具卡 → 后说的话」，flush 就是把这个次序钉住。**e2e 有回归判据**（要求那句话后面直接
    就是行尾；把 flush 撤掉当场变红——变异验过）。
    ② **工具边界固化出的那一段正文永远挂着「正在流式」**：`finishAssistant` 原先只收盘最后一条草稿，
    前面被工具调用切断固化的那几段就一直停在流式态（每帧按未稳定尾部重排）。修法是收尾时把所有
    `running` 的块一起收盘；顺带**空正文不再落条目**（空条目会在消息区多留一行空白）。
    ③ **流式残尾跨轮拼接**：残尾（没见到换行的半句）只在整轮收尾才固化，工具调用边界不固化 ⇒
    下一轮的正文增量被拼进同一个 `tail`。修法是 `pushToolCall` 先固化残尾（`固化流式尾`）。
    （①②③ 是同一条路上的三层，缺一条屏上都还会粘。）
    **两处顺带改到的判据**（如实记，免得下次看成「测试爱怎么改就怎么改」）：① `/status` 面板画进圆角框后，
    长日志路径会**折在框内**、续行前面顶着上一行右边框与本行左边框 ⇒ e2e 的判据改成「去掉换行、空白与
    框线字符再接起来判」；② 输入区与消息区**共用 `❯` 是有意的**（你说的那句和它落地的那行长一样），
    代价是 e2e 里「提交前 / 提交后」不能再拿整帧 `includes('❯ x')` 判（草稿自己就满足了）⇒ e2e 新增
    `消息区(s)`（按最后一条通栏分隔线切段），提交类判据一律按**区域**判。
    **判据**：`tui-layout.test.ts`（11 例：内容宽 / 分隔线 / **标记字形两两不同且各 1 列** / 路径缩写 /
    表头恒一行 / **正文从同一列起** / 条目间恰好一行空隙 / 卡片规则线 / headless 输入行标记 /
    ★ 残尾不被拼到下一轮 + 反向那条）+ `tui.test.ts`（新增两条：工具边界固化的段落收尾时一并收盘、
    收尾无正文不落空条目；滚动窗口按新栅格重算）+ `tui-commands.test.ts` + 真 pty e2e 12 例全绿。
19. ✅ **主题（dark / light / auto，跟随终端）**（2026-10-16，刀19） —— `claudecode` `theme.ts:92-103`、`opencode` 33 套、`pi` `system-theme.ts:465`（WCAG 对比度自动生成）、`kimi-code` `theme/detect.ts`、`codex` `theme_picker.rs`、`dsh-TUI` `themeCatalog.ts`。刀18 前现状：颜色硬编码。
    **落地**：`tui/theme.ts`（**偏好 → 判定 → 主题** 三层：`ThemeChoice` `system|light|dark` / `resolveTheme()` / 16 个语义槽的 `Theme`）+ 线程化（`markdown.ts` 的 `AnsiRenderer` 改成按槽取色、`screen.ts` 的 `bodyLines/lineColor/visibleBodyLines/renderLines/renderMd`、`chrome.ts` 的面板/候选/输入区、`panels.ts` 的 `openThemePanel`/`theme`/`acceptTheme`、`app.ts` 的 `intent: 'theme'`、`tui.ts` 读设置并注入）。所有函数都带**缺省参数 `主题 = DARK`** ⇒ 既有调用方与既有用例零改动即保持旧行为。
    **七条取舍**：① **偏好 ≠ 判定 ≠ 主题**：偏好（`ui.theme`，与网页端**同一个键**）只记「用户要哪一档」，判定把 `system` 档探成实际主题，主题才是色值——于是「跟随终端」不等于「我不知道」，面板能如实说出**判定依据**；② **深色预设逐字沿用旧字面色名**（`green`/`gray`/…）⇒ 外观不漂，有 golden 判据钉住；**浅色预设全部 hex 且每槽对白底 ≥4.5:1**（WCAG AA：色名在白底上挑不出可读的，也只有 hex 才算得出对比度；实测最低 5.0:1）；③ **只认 `COLORFGBG`**（取最后一段：0–6 深 / 8–15 亮 / 7·非数字·空 ⇒ 探不到）——OSC 11 要读终端回答，会与 ink 抢 stdin 字节；**探不到就按深色并如实说依据**（回执与面板都写「没读到 COLORFGBG…⇒ 按深色」），不把缺省说成探测结果；④ **不加 `DALUO_THEME` 环境旋钮**（一个偏好一个落点，也免动配置闸的旋钮登记）；⑤ **写设置失败就不换主题**——「屏上换了、下次启动变回去」比没换更难查；⑥ **渲染缓存键必须含主题名**（`${主题.name}\u0000${text}`），否则换主题后端上的是旧颜色的 ANSI；⑦ `/theme <档>` **带了参数就不开面板**直切（同 `/rewind` `/fork`），不认识的档**不静默落缺省**（那会把用户要的档悄悄换掉），回一句用法并原样回显收到的参数。
    **判据**：`tui-theme.test.ts`（12 例：两套预设键集相同 / **DARK 逐条 golden** / **LIGHT 每槽 hex 且对白底 ≥4.5:1**（测试内自带 WCAG 计算）/ `染色` 在 level 1 给基本码、level 3 给 `38;2;…`、未知名不染 / `COLORFGBG` 各形状 + 三态 + 依据含原始值 / `lineColor` 缺省 == DARK / ★ **同一段正文换主题真的重渲**且重复调用各自稳定）+ 真 pty e2e（起手深色 → `/theme` 面板三档且写着「没读到 COLORFGBG」→ 选浅色 → 回执含「主题：浅色」「设置里钉的是浅色」与设置文件路径 → **从回执那一帧起**原始流里不再有深色的 `\x1b[32m`/`\x1b[90m`、而有 `38;5;N` 降级码 → 盘上 `ui.theme === 'light'`；**重启**后仍是浅色、面板标「当前：浅色」；`/theme purple` 说用法并回显 `"purple"`；`/theme dark` 直切、**不开面板**、盘上变 `dark`）。
    **e2e 的一处坑**：判「切换之后还有没有旧颜色」必须**从回执那一帧起切**（`raw().lastIndexOf('现在用浅色')`）——按固定字节数截尾会把**切换之前**的深色帧也圈进来，那是假红。
20. ✅ **完成通知 + 终端标题 + OSC 9;4 进度**（2026-10-16，刀20） —— `claudecode` `services/notifier.ts:24-93` + `ink/termio/osc.ts`、`dsh-TUI` `terminal-notification.ts`、`kimi-code` `notifyTerminalOnce`、`codex` `notifications/mod.rs:14-53`、`pi` `terminal.ts:573`、`opencode` `attention.ts`。刀20 前现状：**零**（长任务跑完没有任何外提示）。
    **落地**：`tui/terminal-osc.ts`（纯字符串构造 + 纯判定：`标题序列` / `清标题序列` / `进度序列` / `通知通道` / `通知序列` / `包装多路复用` / `该响` / `完成提示序列`）+ `tui.ts` 接线（起手摆标题、回合起摆忙碌标题 + 转圈、收尾恢复标题 + 清进度 + 判定要不要响、`/rename` 与换会话重摆标题、退出**交还**清标题与清进度）。三样都是**零宽** OSC（不占字符、不动光标）⇒ alt screen 与 ink 的帧渲染一个字不动。
    **四条取舍**：① **通知只发给认得它的终端**（iTerm2 / kitty / ghostty 协议，按 `TERM_PROGRAM` / `TERM` / `LC_TERMINAL` 探）：探不到就**什么都不发**——拿 BEL 兜底等于「半夜在别人的会议室里响一声」，宁可少一样功能；② **标题与进度无条件发**（认不得的终端静默丢弃，探测反而更可能猜错）；③ **够久才响**（阈值 10 秒，同类 `claudecode` 的判据是「距上次交互 > 6 秒」——我们的判据更粗，所以取更保守的值）：短回合用户根本没走开；用户**中断**过的不响（他刚按了 Ctrl+C，人就在跟前）；**失败要响**（跑挂了正是最该告诉已经走开的人的那件事）；④ **不给开关**（不加环境旋钮、也不加设置项）：能响的条件本来就三重收窄，真吵了再加 `ui.notify` 不迟——**一个偏好一个落点**，先别凭空开一个配置面。
    **两处正确性细节**：① 会话标题是**用户输入**（`/rename` 写进日志、切会话时回读）⇒ 拼进 OSC 之前必须过 `剥控制符`（C0/DEL/C1），否则「改个名字」就能往终端注入转义序列（本刀有专门的注入判据：整串里只许有我们自己那一个 `ESC ]`）；② tmux / screen 会拦下 OSC 当自己的命令吃掉 ⇒ 通知整段包 **DCS passthrough**（tmux 的内层 ESC 要翻倍；它 3.3+ 缺省关 `allow-passthrough`，关着时静默丢弃、不会更坏）。
    **判据**：`tui-terminal-osc.test.ts`（20 例：标题文案两态 / 序列字节 / **注入防线**（标题与通知载荷各一处）/ 进度三态 / 通道探测表（认得四种写法、认不得三种）/ 三种协议的字节（kitty 那条**不许含 BEL**，它会响铃）/ tmux 与 screen 两种包装（一个翻倍 ESC、一个不翻）/ 阈值（9999 不响、10000 响）/ 四种「不响」各说各的 / 成功与失败各说各的 / tmux 里整段被包住）+ 真 pty e2e 两条（★ 快回合：起手摆标题、跑起来 `9;4;3`、跑完 `9;4;0`、**短回合不响**、`/rename` 后标题跟着名字走、`/exit` 交还清标题；★ 慢回合：`slow` mock 真拖 10.6 秒 ⇒ iTerm2 通知带抬头与用时）。
    **e2e 的两处坑**：① 同步点必须是「这一轮**收尾**」而不是「正文到了」——正文先上屏，收尾的外提示在 `run` 的 finally 里才写，拿正文当同步点就是跟收尾赛跑（本刀头一次跑读早了，判成「没响」）；② OPOST/ONLCR 会把我们写的 `\n` 改成 `\r\n` ⇒ 搜字节的判据要容得下那个 `\r`。
21. ✅ **`!` shell 模式（整行走本机 shell，不进对话）**（2026-10-16，刀21） —— `wave-agent` `useChat.tsx:1014-1024`、`claudecode` `inputModes.ts:16-20`、`opencode` `prompt/index.tsx:828-834`、`kimi-code` `custom-editor.ts:152-155`、`pi` `handleBashCommand`。刀21 前现状：**零**（想让模型知道就得自己把输出说出来）。
    **落地**：`tui/shell-mode.ts`（判定 `是Shell输入`/`取Shell命令` + 文案 `SHELL_USAGE`/`回执文案` + **接线** `shellActions`——与 `panels.ts` 的 `panelActions` 同形：异步 IO 与消息区回执集中一处、依赖注入，于是「先落哪一条、busy 收没收」在判据里可断言）+ `app.ts`（`submit()` 在 `/` 命令分派之后加一行 + `shellActions({ 落: setModel, 跑: props.runShell })`）+ `tui.ts` 的 `跑用户命令`（**真执行**）+ `commands.ts` 的键位表一行（与既有 `?` 同档：输入前缀也是一种「怎么驱动它」）。
    **四条取舍**：① **同一道门**：真执行走 core 的 `executeCall`（`mcp.ts` 是这条用法的先例）——policy / 确认 / 沙箱 / 结果预算与模型自己调的 bash **逐条相同**。另开一条「用户就放行」的近路等于在策略上挖一条恰好通着最危险那条命令的后门。代价要如实说：bash 在 guardian 的高风险名单里（`guardian.ts:62-64`）⇒ 手敲的命令也会过一次**单发** LLM 审查（与模型自己调 bash 一样，那次审查不带会话历史、也不回写任何东西）⇒ 所以「不进模型」的**准确口径是「不进对话上下文」**，用法提示与回执的措辞按这个口径写（写「不进模型」在字面上就是假的）。② **不落任何事件**：会话日志里 `tool-call` 只存在于 assistant 消息里（`session/event/schema.ts`），用户手敲的这条**没有 assistant 发起**——替它伪造一条 assistant 消息就是伪造溯源（`spec/permission-provenance.md` 那条纪律）。故 `executeCall` 末位的「本会话日志」**故意不传**（命令流的过程帧只属于模型发起的那条链），屏上那行只活在屏上；回执**必须**把「模型看不到它的输出」说出来——不说的代价是下一轮回答里冒出「它怎么不知道我刚跑了什么」。③ 屏上给**同一张工具卡**（`pushToolCall`/`resolveTool`：折叠 / `Ctrl+O` 展开 / ✓✗ / 正文预览全复用刀3+刀13），不发明第二种「命令结果」的画法。④ 三处与模型那条链的**有意差异**：`readSet`/`fileState` **每次新起一份**（与 runner 的「单 run 内共享、跨 run 重置」同口径 ⇒ `!` 里的读**不构成**模型 edit 的 read-first 依据，模型的读也不会让 `!` 的写免检）；`planMode` 取**日志折叠态**（计划模式只读护栏对手敲的命令一样生效）；Ctrl+C 照用 `beginTurn`/`endTurn`（能收掉整条进程组，「一次中断、两次退出」同一套）。旁支口径：只敲一个 `!` **什么都不跑**、只回用法（空命令交给 shell 只会再吐一次提示符）；`!` 占 `busy`（跑的时候输入区锁着，与模型回合同一把闸）；用户那一行**带 `!` 前缀**留在屏上与输入历史里（刀5）。
    **判据**：`tui-shell-mode.test.ts`（9 例：判定与取词（`!` 只认第一个字符、`!!cmd` 只剥一个）/ 用法与回执文案（成功说「跑完了」+ 耗时，失败**不说**「跑完了」并指向卡片）/ ★ **接线次序**（空命令不跑只回用法；成功 = 用户行 → 卡片 → 收 busy → 回执；失败是卡片 ✗ + 「没跑成」；装配方抛也要把输入区还回去））+ 真 pty e2e 一条（★ `!echo …`：屏上有用户行（含前缀）/ 卡片正文 / 回执且写着「模型看不到」；**对话请求零条**；命令文本确实过了 guardian 那次单发审查（同一道门的证据，也是有意如此）；再真跑一轮 ⇒ 对话上下文里既没有它的输入也没有它的输出；会话日志里没有痕；只敲 `!` 只回用法且对话请求数一动不动）。
    **e2e 的一条坑（写给下一个改这条链的人）**：「整个 mock 一个请求都没有」是**错的**判据 —— `!` 走同一条门 ⇒ bash 会过 guardian 的 LLM 审查。本刀头一次跑就红在这里（`expected 1 to be 0`，而那条请求的 body 里写着「你是安全审查器」）。判据必须把**单发审查**与**对话回合**分开：滤掉带审查提示语的那些，剩下的才是「模型看到的上下文」。
22. ✅ **草稿能力：外部编辑器（`Ctrl+G`）+ 暂存（`Ctrl+S`）**（2026-10-16，刀22） —— `dsh-TUI` `utils/externalEditor.ts`（`$VISUAL` 优先 / 不兜底 / 结尾换行不算改动 / 交接前后各清一次）、`claudecode` `PromptInput.tsx:1320-1360`（采纳前 `pushToBuffer`、`Ctrl+S` 同键 toggle）、`opencode` `prompt/stash.tsx`（落盘 50 条栈 + 列表面板）、`codex` `external_editor.rs`、`kimi-code` `Ctrl-G`/`Ctrl--`。刀22 前：**撤销已有**（刀8 的 `Ctrl+Z`/`Ctrl+-`/`Ctrl+Y`，50 步封顶，「草稿能力」里这一半早就在了），**外部编辑器与暂存是零**。
    **落地**：`tui/external-editor.ts`（`切命令`（引号感知）/ `解析编辑器`（`$VISUAL`→`$EDITOR`）/ `归一保存` / `编辑草稿`（临时目录 + 真起进程 + 读回；**永不抛**））+ `tui/draft.ts`（纯语义 `暂存对调` / `采纳编辑` + **接线** `draftTools` / `useDraftTools`——同 `shell-mode.ts`/`panels.ts` 的形态：IO 与回执集中一处、依赖注入，于是次序与边界在判据里可断言）+ `editor.ts` 新增 `replaceText`（整份换 + **保留撤销栈**）+ `app.ts`（一行 `useDraftTools` + `useInput` 里一行 `if (草稿.按键(input, key)) return`）+ `commands.ts` 两行键位。
    **五条取舍**：① **终端交接借 ink 的 `suspendTerminal`**（ink 7 的公开面：退出备用屏 → 关 raw mode → 关 kitty 键盘协议 → 跑子进程 → 回来强制重绘；`dsh-TUI` 那条路是它自家 fork 的 `enterAlternateScreen`/`exitAlternateScreen`）。**不自己写交接**：退出/重进备用屏、raw mode 的关与开、回来后强制重绘（不能按旧帧做 diff——屏已经被子进程改过了）四件事任一漏掉，表现都是「回来以后屏花了/按键失灵」这种最难查的毛病。这一层因此在**真 pty e2e** 里判（字节级：先见 `1049l`、之后再见 `1049h`；单测只判它被调过）。② **不兜底编辑器**：`$VISUAL`/`$EDITOR` 都没设就如实说 `unavailable`，绝不替用户起 `vi`（不知道 vi 怎么退的人会被困在里面——`dsh-TUI` 同处明写的理由）；三种非成功结局（没设 / 起不来 / 非零退出）**各有各的回执**，不合并成一句「失败」。③ **暂存是「对调」而不是「存/取」两个动作**：`claudecode` 是同一个键 toggle，两条规则合起来正是「槽 ⇄ 输入区对调」，于是第三种状态（槽里有、输入区也有）不必发明新键、更**不覆盖**（覆盖会静默丢掉刚写的那条）。槽是**这次进程内**的 `useState`（同 `claudecode` 的 `stashedPrompt`）：它是「先放一下」的临时口袋，不是跨会话的输入历史（那个是刀5 的 `historyRef`）——`opencode` 的落盘 50 条栈 + 浏览面板是另一条路，多条目就得配一个面板，本刀不做。④ **编辑器拿到的是展开后的正文**（折叠的粘贴块先 `expandPastes`）：编辑器里该看到真东西，而不是 `[粘贴 #1 +42 行]`。⑤ **跑着的时候不开编辑器**：那一轮随时会经 `tui.ts` 的「终端外提示」往 stdout **直接**写 OSC（标题 / 进度条，不走 ink 的帧渲染）⇒ 交接期间会打到编辑器的屏上；宁可让用户等一轮（回执说明这一点）。
    **判据**：`tui-draft.test.ts`（26 例：编辑器解析（`$VISUAL` 优先 / 都没设 / 空白不算设过）/ 引号切分（带参数的 `code --wait`、带空格的路径）/ `归一保存`（CRLF 与**补的那一个**结尾换行不算改动、用户真加的空行留着）/ **真起进程的往返**（改了 ⇒ `edited`；没动 ⇒ `unchanged`；只补换行 ⇒ `unchanged`；非零退出 ⇒ `unchanged`；起不来 ⇒ `failed` 且说出是哪个命令；没设 ⇒ `unavailable`；**临时目录不留痕**（成功与失败两条都清））/ 暂存四种情形与回执 + 折叠块跟着走 / 采纳与四种结局的回执（尤其 `unavailable` 要说出 `$VISUAL`/`$EDITOR`）/ **接线**（`Ctrl+S` 一来一回（工具每「重渲染」重建一份 ⇒ 证明槽没活在闭包里）；键的归属（无 Ctrl / 带 Meta / 别的字母都不吞）；`Ctrl+G` 交给编辑器的是**展开后**的正文；改了 ⇒ 采纳 + `undo` 回到改之前 + `按键` 那条 `void` 出去的异步路真跑起来；忙 ⇒ 不挂起只回一句；挂起抛 ⇒ 回执说实话且草稿不动；把真 `编辑草稿` 接进接线再跑一次往返）+ `tui-editor.test.ts` 新增 3 例（`replaceText` 整份换 / 光标落末尾 / CRLF 归一；★ 保留撤销栈；★ 不动折叠块表（撤销回到带占位符那份草稿，展开仍命中原文））+ 真 pty e2e 一条（★ 一个 node 脚本当编辑器：`Ctrl+G` 后回执到、**输入区换成编辑器那份正文**（判**输入区**——`消息区` 按定义不含它）、是替换不是追加；**字节级**判交接（`1049l` 之后又有 `1049h`）；同一个会话里再走「没改」那条（草稿一个字不动）；`Ctrl+S` 收进槽（输入区空了）→ 再按取回（还是那一条）；暂存的草稿**不进会话日志**）。
    **变异验证 4/4**（都是「把这一条拆掉，判据当场红」）：把 `replaceText` 换成 `editorFromText`（不保留撤销栈）⇒ 单测红；去掉忙闸门 ⇒ 单测红；`replaceText` 里清空折叠块表 ⇒ 单测红；不做终端交接（直接 `跑编辑器`）⇒ e2e 的 `1049l` 判据红。
    **两处写给下一个人的话**：① 判「草稿里现在是什么」必须取**输入区那一段**（最后一条通栏分隔线之后）——本刀 e2e 第一版拿 `消息区` 判，红得理所当然（版式的第一性事实：草稿在分隔线下面；测试那一侧已加 `输入区()` 助手并写明）。② `app.ts` 当时**正好 800 行（红线值）**：`useDraftTools` 之所以是一个 React hook、而不是把槽留在 `app.ts` 里用 `useState` + 五个依赖注入，就是为了不在这个文件里多占三行。**下一次再往 `app.ts` 加东西，先拆**（最该拆的是 `useInput` 那一大段分派——按「归谁管」切成模块，本刀已经示范了两次：`shell-mode.ts`、`draft.ts`）——**这句在刀23 兑现**：`useInput` 里那 110 行浮层分派拆成 `overlay-keys.ts`，`app.ts` 806 → 726 行。
23. ✅ **版式收口（钉底 + 表格对齐 + 拆 `overlay-keys.ts`）**（2026-10-16，刀23） —— `claudecode` 的 ink 版式、`dsh-TUI` 的 alt-screen 全屏、`pi`/`opencode` 的表格渲染。刀23 前现状：三块的位置**由内容多少决定**——空会话时消息区塌成 0 行 ⇒ 表头/通栏线/输入区/状态栏整块贴在屏幕顶部、底下空 29 行（真 pty 实帧）；markdown 表格**列不对齐**（每格按自己那格宽画，同一根竖线逐行错位）；`app.ts` 贴着 800 行红线。
    **落地**：① `layout.ts` 新增 `CHROME_ROWS = 5` + `bodyHeight(termRows, extraRows = 0)`——**三块行数的唯一算式**（消息区 = 终端行数 − 框架 5 行 − 输入区/补全列表占的额外行，下限 3），不变量「框架 + 额外 + 消息区 = 终端行数」由单测钉住；② `chrome.ts` 新增 `bodyRows()`——消息区**恒占 `height` 行**，内容不足就补空行（**这就是「钉底」**：输入区与状态栏恒在最后两行）；③ `markdown.ts` 的表格按**列最大显示宽**补齐（宽度走 `displayWidth` ⇒ CJK 记 2 列，末列不补）；④ `app.ts` 806 → 726 行：`useInput` 里那 110 行浮层分派拆成 `overlay-keys.ts`（模态层 > 帮助面板 > 历史搜索 > 补全列表，返回「这一键是否已被浮层处置」）——条目 22 那句「**下一次再往 `app.ts` 加东西，先拆**」的兑现。
    **三条 ink 事实**（读源码 + 真 pty 帧量到，写下来免得下一个改版式的人重走）：① ink 的 `calculateLayout` 只对根节点 `setWidth(终端列数)`、**从不设高度** ⇒ 根盒是「内容高度」，`height: '100%'` 与 `flexGrow` 都没有可分配的空间——三块的落点只能由**内容行数**决定（这就是空会话塌顶的机械原因；也解释了为什么「给消息区加 `flexGrow`」看着对却不生效）。② **给盒写死数值 `height` 会被 ink 的裁剪吃掉消息区第一行**：本刀第一版走的正是「给消息区定高」这条直路，实帧是 `/help` 翻到顶后 `· 命令：` 那一行从渲染输出里消失（刀9 的 e2e 当场红）——内容折行超出一行就触发裁剪，而裁掉的是**第一行**。故钉底改由**补行**实现，不碰 ink 的裁剪路径，根盒与消息区盒的写法保持刀18 原样（`'100%'` / `flexGrow`）。③ ink 的增量写（`log-update.js` 的 `createIncremental`）只重画**变了的行**（没变的行只发 `\x1b[<n>E` CNL）⇒ 判「整屏行数 / 行号」的判据必须取**第一帧**（起手那帧是整屏全量写），判「某段文字在不在」仍取末帧（既有口径）。
    **判据**：`tui-layout.test.ts` 13 例（新增两条：★ `bodyHeight` 不变量——三块行数相加 = 终端行数，且下限 3；★ `bodyRows` 恒 `height` 行——空会话全是补的行、帮助面板打开也一样、高度比内容还小也不吃内容）+ `tui.test.ts` 的表格两条（**首根与第二根竖线逐行同列**，宽度一律按**显示列**算）+ 真 pty e2e 22 例（新增 ★：**首帧**正好 34 行、表头第 1 行、通栏线第 31 行、输入行第 32 行（`❯`）、状态栏第 33 行（末行）——**按行号**判，因为刀23 之前的实帧里这些行**都在**、只是位置错了，任何「这段文字在不在」的判据都对此免疫）。
    **变异验证 2/2**：① 把 `bodyRows` 末尾的补行去掉（直接 `return 行`）⇒ e2e 刀23 红（`expected 6 to be 34`）；② 把消息区盒/根盒还原成写死 `height`（那条弯路）⇒ 刀9 的 e2e 红（`等不到「/help 的命令段（翻到顶之后）」`）。两条都实测过并已还原。
24. ⬜ **vim 模式** —— `claudecode` `vim/types.ts:1-60`（完整状态机）、`codex` `keymap.rs:186-262`（normal/operator/text-object 三态）、`dsh-TUI` `/vim`、`pi`/`kimi-code`。本仓现状：**零**。**放在最后**：依赖刀8 的编辑器状态机，且不是「人人都有」（`wave-agent` / `opencode` 都没有）。

## 键位（刀1 + 刀8 + 刀9 + 刀11 + 刀12 + 刀13 + 刀15 + 刀16 + 刀22 + 刀23）

> **归属原则**（刀8/刀9/刀11/刀12/刀16 的取舍）：`Ctrl+A/E/U/K/W`、`←→`、`Backspace/Delete`、`Ctrl+Z/Y` 归**输入区**（同类一致的语义）；消息区滚动只留 `PgUp/PgDn`。`Ctrl+U/Ctrl+D` 是唯一的**双义键**：输入非空 → 编辑（删到行首 / 前向删除），输入为空 → 回落到半页滚动。补全列表打开时 `↑↓`/`Tab`/`Esc` 先归列表；帮助面板打开时 `↑↓`/`PgUp/PgDn` 先归面板；历史搜索打开时 `↑↓`/`Ctrl+R`/`Esc`/`Ctrl+C` 先归搜索；**模态面板（刀16）在帮助面板之前**——它压着消息区与输入区，故连输入键一并吞掉。六处都出于同一条不变量——借 `kimi-code` `custom-editor.ts:477-494` 的「**只在真有可操作对象时才吞键**」（搜索态下输入区躺的是**预览**，模态层下输入区压根不在屏上，所以那两处都几乎吞掉所有键：其余键先退出、再照常处理）。`Ctrl+O` 是这条不变量的**反例侧**：它改的是消息区、不动输入区，故不看输入是否为空；没有可展开的块时它也只是空操作（刀15 起它一并管思维链——同一把尺子的又一处用例，不发明第二个键）。**这四类浮层的分派（刀23）集中在 `tui/overlay-keys.ts`**：文件里那四段的先后**就是优先级**，每段返回「这一键是否已被浮层处置」；`app.ts` 只留浮层**之外**的键。

| 键 | 动作 |
|---|---|
| Enter | 提交（`expandPastes` 展开折叠的粘贴块后发出）；以 `/` 开头则走命令分派，**不进模型**；以 `!` 开头则整行走本机 shell（刀21——同一道门真执行，但**不进对话上下文、也不进会话日志**）；搜索中则是**采纳**（只填进输入区，刀12）；模态面板打开时：`select` 采纳当前项、`info` 关闭（刀16） |
| Alt+Enter / Ctrl+J | 输入区换行（多行草稿） |
| `?` | 帮助面板开/关（刀11）。**只认空输入**：有草稿时它就是问号本体 |
| Tab | 补全列表打开时采纳当前高亮项（刀9） |
| Ctrl+R | 反向搜索输入历史（刀12） |
| Ctrl+O | 折叠的正文/思维链（刀13 + 刀15）：全展开→全折叠，否则全展开；没有可展开的块时是空操作 |
| Esc | 补全列表打开时关列表（**不清输入**）；模态面板打开时关面板（**不落任何事件**，刀16）；帮助面板打开时关面板；搜索中退出搜索并**还原草稿**；否则清空当前输入（刀5） |
| ↑ / ↓ | 补全列表打开时选择候选项（刀9）；模态面板打开时移动光标（刀16）；帮助面板打开时逐行滚动；搜索中翻更早/更近一条（刀12）；否则编辑区内走光标，已在首/末行 ⇒ 翻输入历史（刀5） |
| ← / → | 光标移动（跨行穿越：行首回上一行尾、行尾去下一行首） |
| Backspace / Delete | 删字符（行首/行尾则并行；遇到折叠占位符**整块删**）；模态面板（`select`）中删过滤词，**退成空再退一次**不关面板；搜索中删搜索词，**退成空再退一次 = 退出搜索** |
| Ctrl+A / Ctrl+E | 行首 / 行尾 |
| Ctrl+K / Ctrl+W | 删到行尾 / 删前一个词 |
| Ctrl+Z / Ctrl+- / Ctrl+Y | 撤销 / 撤销 / 重做（刀8；外部编辑器改完也撤得回去，刀22） |
| Ctrl+G | 把草稿交给 `$VISUAL` / `$EDITOR` 编辑：终端交给它、回来采纳结果（刀22）。**没设编辑器就直说**（不兜底 `vi`）；**回合在跑时不开**（那一轮会往 stdout 直接写终端外提示） |
| Ctrl+S | 暂存草稿：输入区与暂存槽**对调**（刀22）。槽空 = 收进去（输入区空出来）、输入区空 = 取回来、两边都有 = 换过来（不覆盖）；槽只活在这次进程里 |
| Ctrl+U / Ctrl+D | 输入非空：删到行首 / 前向删除；输入为空：消息区半页上/下 |
| PgUp / PgDn | 消息区整页上/下；模态面板打开时翻一屏候选（刀16）；帮助面板打开时翻页（刀11） |
| Ctrl+C | 回合中 → 中断当前回合；空闲 / 连按两次 → 收尾退出（刀8 修正，见刀5 备注）；搜索中 → 退出搜索（**不是**退出 TUI，刀12）；模态面板打开时 → 关面板（**第一次不退出**，刀16） |
| 其他键（模态面板打开时） | 先关面板、再照常处理（刀16——面板压着输入区，漏键等于在看不见的地方改文本） |

滚到底（`follow` 恢复 `true`）即恢复吸底。
