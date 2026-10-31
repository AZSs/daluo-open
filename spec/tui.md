# TUI（终端面板）

> 状态：**accepted**（2026-10-15 起，随 TUI 增强分批落地）。B2 交付的 TUI 从「最小维持」长成「能用」。
> 进度：刀1–刀93 已落地（刀1 滚动/吸底、刀2 markdown、刀3 工具行、刀4 状态栏、刀5 输入历史、刀6 渲染调度、刀7 真·全屏、刀8 多行输入区、刀9 `/` 命令与补全、刀10 `@` 文件提及、刀11 帮助面板、刀12 `Ctrl+R` 历史搜索、刀13 工具卡正文/折叠/`Ctrl+O`、刀14 状态栏增强、刀15 思维链块、刀16 模态层/`/model`/`/status`、刀18 版式重校、刀19 主题、刀20 完成通知/终端标题/OSC 9;4、刀21 `!` 本机命令、刀22 外部编辑器/暂存、刀23 版式收口、刀24 vim 模式、刀25 `/cost` `/context` 读数面板、刀26 `/export` 转写落盘、刀27 空会话首屏/下沿对齐、刀28 自动压缩摘要来源的产品入口、刀29 窄终端折行收口、刀30 消息区按宽折行 + 输入区横向开窗、刀31 markdown 按宽折行、刀32 代码框补右边框、刀33 表格按列宽折行（超宽时列对齐不散）、刀34 表格分隔线与列对齐、刀35 正文避头尾（行首不出现标点）、刀36 块级前缀先在折行里扣掉（引用/列表不再折出残行）、刀37 块级元素视觉分层（标题三档/分隔线画满/任务项一个记号）、刀38 链接只印一次、图片不再印 `![…](…)` 记号、刀39 断点只避开 ASCII 词（中文不再退到很早的空白、白扔几十列）、刀40 劈开词时退到词头（整词挪下一行，行用满列、词不被切成两半）、刀41 打印版 `/help` 在来源处折行（续行缩进到条目下一格）、刀42 只读面板在来源处折行（续行缩进到值列）+ 比一行还长的词按软分隔断（路径断在 `/` 之后）、刀43 状态栏丢掉的读数在 `/status` 面板里都找得回来（同一份素材、同一份文案）、刀44 起手提示按宽收档（窄终端换短文案，不再折出 `行）` 残行）、刀45 帮助面板提示行按宽收档（不再折出第二行把整帧撑高）、刀46 模态面板提示行同样按宽收档、刀47 短的模态面板也钉底（整帧不再只剩一截、下半屏不留重影）、刀48 空会话首屏换成横幅 + 三条入口并居中偏上、输入区字形与历史分开（`›` / `❯`）、刀49 鼠标/触控板滚轮能滚消息区与面板（`1000h`+`1006h` 上报，一格 3 行）、刀50 状态栏 `ctx` 改成「最后一次请求的实测 prompt」（不再把一轮里所有请求相加，249% 那种读数）、刀51 斜杠命令认唯一前缀（`/res` = `/resume`）、歧义时点名候选（`/r` 不再被当成「没有这条命令」）、刀52 鼠标点击/拖动/松开的事件不再被打进输入区（`› [<0;21;33M` 那种残片）、刀53 `/model` 跨提供方切模型（面板标供应商、请求真换端点、窗口与状态栏分母跟着换）、刀54 空会话首屏换成贴顶的入口卡片（带边框、两栏、示例句，三档收档）、刀55 首屏加品牌图形「层天」+ 落款（模型 · 路径 · 版本），品牌形象定为意象而非吉祥物、刀56 补全候选表**开窗滚动**（摆不下就滚，不再截断成「…还有更多」）、刀57 危险模式 `DALUO_DANGER=1`（不挂 Guardian + 档位拉平，详见 `spec/permission-response.md`）、刀58 屏上真能等人：Guardian `review` 弹确认条（`y`/`n`/`Esc`）、模型 `ask_user_question` 弹提问块（候选 + 「自己回答」），两条共用同一个提问层、刀59 会话装配从 `tui.ts` 搬到 `tui/session.ts`（`tui.ts` 触到 800 行预算，装配与面板接线分开）、刀60 回合跑着时按回车**排队**（屏上一条读数、本轮结束依次发出，参考 claudecode 的队列）+ 跨根的「读」从硬拒改成问一句（详见 `spec/policy.md` 演进节）、刀61 确认条的问句改成**先事实后疑虑**（`要执行：<命令>` / `要写文件：<路径>`，`npm run X` 还会按项目的 `package.json` 印出脚本正文，模型的理由退到末行——详见 `spec/permission-response.md` 演进节）、刀62 危险模式**能在 TUI 里开关**（`/danger`：开要确认、关不问、只影响本会话；状态栏 `⚠ 危险` 进必留，`/status` 多一行——详见 `spec/permission-response.md` 演进节）、刀63 同一个调用连续第 3 次就**问人一句**（核心层 listener，走的是同一条确认通道——详见 `spec/repeat-reminder.md` 演进节）、刀64 `/allow-dir` 显式加只读根（工作目录之外要多读一个目录，不用再重启改 env；`--save` 写设置 `permission.readRoots`——详见 `spec/permission-response.md` 演进节）、刀65 补全游标跟着输入归零（`menuIdx` 是下标，表一重过滤就落到另一条上——`Tab` 曾采纳成 `/theme` 而不是 `/help`）、刀67 权限确认条摆出**选项表**（`本会话总是允许` 在 TUI 上成了真按钮：选中即写会话账本，同一个工具的**下一次调用不再问**；按键改成按选项 id 取义——详见 `spec/permission-response.md` 演进节。刀66 是 core 侧的规则表，没有 TUI 面，故本条编号跳过 66）、刀68 确认条多出**第四档「总是允许（写进设置）」**（点一下把这条命令写成 `permission.rules` 里的一条：本会话立刻不问，重启后也不问；写盘失败**不放行**并印出理由——详见 `spec/permission-response.md` 演进节。刀66 是 core 侧的规则表、刀67b 是 core 侧的写侧，TUI 上只是这一档的呈现面）、刀69 `/permissions` **看/删生效的权限规则**（规则表 + 本会话授予分组列出；`rm <序号>` 删一条——内存与设置文件一起删，删 `deny` 的回执会明说「放宽」；`revoke <工具>` 撤本会话授予——详见 `spec/permission-response.md` 演进节）、刀70 消息区渲染缓存（滚动与流式的行不再每次全量重折行——两级缓存 + `entries` 不可变；滚 20 格 353ms → 0.0ms、流式 10.3ms/帧 → 0.2ms/帧）、刀71 `/allow-dir rm <序号>` 撤可读根（清单标出来源——技能根/env、设置、本会话；删技能根那份会明说「改 env 才彻底」，因为下次启动它还会回来——详见 `spec/permission-response.md` 演进节）、刀72 **粘贴图片**（`Ctrl+V` 读系统剪贴板位图（也可当普通粘贴） + 粘贴进来的图片路径都当附件；输入区落 `[图片 #N 尺寸 类型 体积]` 原子 token，提交时随 `message/user.images` 进事件、请求里就地变成 `[text, image_url…]`；终端内不画图——纯文字 token + 尺寸体积确认）、刀73 子代理/验证者/成员的工具行标出**归属**（`↳ 子代理 log-forensics · read_file …`），且**后台子代理不再往主屏冒行**（此前回合结束后还会冒出父日志里不存在的事件）、刀74 后台子代理的**常驻读数**（状态栏 `↳ log-forensics`／`↳3 后台`、`/status` 一条一行带 id；500ms 轮询且只在 id 批次变了才重渲染——「这轮结束了但还有 N 个在烧钱」这一句话终于有了地方说）、刀75 `/lessons` 从会话日志里挖**反复踩的硬坑**（跨会话按归一化签名归并，每条带 cue/lesson/证据文件名+seq；**只读面板**，一个字都不写盘——写回 `AGENTS.md` 是下一刀）、刀76 `/copy` **按内容复制到系统剪贴板**（最后一条回复 / 倒数第几条 / 代码块 / 整份转写；屏上拖选只够这一屏——alt screen 没 scrollback、鼠标上报还抢拖动）、刀77 `/lessons` **回车采纳**（写进本仓规范的生成块：`<!-- daluo:lessons:start/end -->` 之间，块外一字节不动、删掉整段即回滚；落点是 `CLAUDE.md`——本仓 `AGENTS.md` 是 codemap 生成块且注入顺序里 CLAUDE.md 更靠后）、刀78 首屏卡片**不再被系统回执赶走**（旧判据「entries 为空才算空会话」⇒ `/theme` 的回执一来，卡片消失、一行字被下沿对齐推到底、顶上三十多行空白，用户实机截图圈的就是这片）、刀79 **终端尺寸变了版式跟着走**（尺寸进 state + 订阅 `resize`；此前每帧现读 `stdout.rows` 而 resize 不触发重渲染 ⇒ 帧比终端高一行、终端向上滚掉**表头**，且确认条挂着时不会自愈）、刀80 **消息区滚到哪儿了，屏上说得出来**（alt screen 没 scrollback ⇒ 滚过之后界面一个字都不说位置；不在底部时状态栏最前一格 `↕ 12–33/128`——三个数都是**渲染行**、且在底部整段消失）、刀81 **提问块的「自己回答」那一行有光标了**（此前只能末尾追加/退格、`←→` 什么都不做 ⇒ 长句中间打错一个字只能全删重打；现在 `←→`/`Ctrl+A/E/U/K/W`/`Delete` 与输入区同义，`▏` 画在光标处）、刀82 **`Ctrl+F` 在消息区里搜一句话**（alt screen 没 scrollback、刀80 只答「在第几屏」；现在搜到就跳过去、`↑↓` 翻命中、`Enter` 留下、`Esc` 回原位——命中数从内容算得出）、刀83 **命中处那一小段反色**（刀82 把视口跳到了「这行有那个词」，可那行一百多列，没人告诉你哪个词——现在每行第一处命中上反色，ANSI-aware：区间内的重置后补回、按码点定位不吃 emoji；判据钉的是纯函数 `bodyRows` 的接线）、刀84 **翻着历史时新内容到了，屏上说一句「新 N 行」**（`follow=false` 时视口不推动是对的，可模型在下面一直说话屏上一个字不说——现在 `↕ 12–33/128 · 新 9 行`，锚点是「离开底部那一刻」不是每次滚动那一刻；窄屏先摘这段再丢整段，行号必须留住）、刀85 **运行中的工具报「跑了多久」**（工具执行期间屏上完全静止：正文不流、字形是静态 `◌`——「跑了两分钟」与「已经卡死」看起来一样；现在状态栏 `⏱ bash 3.4s`，500ms 一跳；读数进状态栏是为了不每秒让刀70 的渲染缓存失效。顺带把根布局搬进 `frame.ts`，`app.ts` 781 行）、刀86 **忙起来时屏上有个东西在动**（这个仓没有 spinner，而「首 token 之前 / 工具跑完等下一轮 / core 内部重试」这三段屏上一动不动——现在状态栏是 `运行中 12.0s`，500ms 一跳、进**必留段**（可选段会被丢，而它必须一直在）；与「上轮 3.4s」同源同口径，中断态让位给「再按一次退出」）、刀87 **`Ctrl+F` 搜得到折叠起来的正文**（刀82 的取舍是「搜渲染行」，于是藏起来的工具卡正文/思维链一个字都搜不到——恰恰「刚才那个报错」最常在卡里；现在搜索期间先 `expandFolds` 再搜、搜完原样折回，命中行号与渲染必须用**同一份模型**（否则报「跳过去了」却在别处））、刀88 **段内的软换行不再被当成「一行」再折一次**（模型输出几乎每段都带软换行，而 `breaks: true` 把它变成 `\n`；旧代码把含 `\n` 的**整段**交给「折一行」的函数 ⇒ 折点错位：100 列实帧里第二句只用 30 列就断、白扔六十多列，窄一点还会凭空多出空行）、刀89 **并行工具在状态栏报个数**（core 的工具当前全并行 ⇒「三个一起跑」是常态；旧读数只印一个名字，屏上分不出「1 个跑 9 秒」与「3 个在跑」，且每完成一个就换人报、读数从 `3.0s` 直接跳到 `9.0s`（像时间倒流）——现在数全部、报**最久**的那个，多个时印 `⏱ 3 个 · bash 12.0s`、刀90 **补全表与消息区之间留一行呼吸**（118×37 真帧里候选表第一条紧贴正文最后一行、两处缩进又都是 4 列 ⇒ 补全表读起来像正文续行，而正文自己也可能以 `/` 开头；现在候选中恒多画一行空白，且「画几行」与「算几行」同源——`menuRows` 的算式从 `app.ts` 搬进 `chrome.ts` 的 `menuBlockRows`）、刀91 **工具卡折叠时头尾都留**（core 的 `previewOf` 特意留尾，理由写在注释里：「工具的结论与报错几乎总在输出末尾」——而壳的折叠只留头 5 行，那句话根本到不了屏上，118×37 真帧里 `npm test` 失败卡的折叠态是 `RUN v3.2.7 / 1 / 2 / 3 / … 还有 22 行`；现在头 ⌊n/2⌋ + 一行读数 + 尾 ⌈n/2⌉，折叠态总行数不变，思维链顺带有了「尾巴在动」的心搏）；刀92 `/context` 摆出**压缩阈值与摘要来源**（旋钮进设置面之后，光有「窗口/保留条数」已经不够：「我把 `reserveOutputTokens` 调小了，阈值挪到哪了」没有别的地方能回答；阈值比窗口本身更接近手感。顺带把壳里那份手挑的 `{messages,tokens}` 副本换成**整份** `SessionCompactBudget`——手挑的副本加了字段没人跟着改，这已经是第三次漂。详见 `spec/compaction.md` 的演进节）、刀93 `/feedback` 人工批阅落进会话日志（log-only 元数据事件，不进模型历史；`+`/`-` 给最后一条回复评级、其余话记在本会话上——详见 `spec/message-feedback.md` 演进节）。**刀17 已完成**（`/rename` `/new` `/resume` `/fork` `/rewind` `/compact` 六条会话类命令全部落地）。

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
   **Ctrl+C 的语义（本轮一并修正）**：ink 的 `exitOnCtrlC` 默认 **true**，它会在**自己内部吞掉** Ctrl+C 并直接 unmount ⇒ `InterruptController` 的 SIGINT 处理器**永远收不到**（spec 此前把「回合中中断、空闲退出」写成已实现，实为死代码），而且 unmount 绕过了 `dispose`（装配的 LSP/MCP 子进程与 decision fiber 都不收尾）。现改为 `render(..., { exitOnCtrlC: false })`，Ctrl+C 作为普通按键进 `useInput` → 转交 `interrupt.handleSigint()`：**一次中断当前回合（状态栏显示「已中断（再按 Ctrl+C 退出）」，收尾之后退成「已中断」并**留到下一轮**——刀62 顺带：只写在收尾那几帧里几乎看不见）、两次退出（走 `dispose` 干净收尾）**。真 SIGINT（`kill -INT`）仍由 `interrupt.attach()` 接。
   **双击 `Esc` 退出：已决不做**（刀82 复核）。它原本记作待办，但 `Ctrl+C` 已经有完整的
   「忙时中断、空闲退出」两击口径，再给 `Esc` 开一个退出口等于**多一个误触面**——而 `Esc` 现在的
   语义是「清空输入」，这是个高频动作，「连按两下确认清空」每天都在发生，那两下会把整场会话退掉。
   `Ctrl+C` 退出是终端里的通行约定（readline/vim 同源），`Esc` 不是。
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
   **待做（归刀17）**：会话类命令 `/rename`（刀17a 已落地）`/new` `/resume`（刀17b 已落地）`/fork`（刀17c 已落地）`/rewind`（刀17d 已落地）`/compact`（刀17e 已落地）`/model`（刀16 已落地）`/cost` `/context`（刀25 已落地）`/export`—— 只剩 `/export` 这一只（落点待定）。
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
    **为什么 `cost` 要加在 core 的返回值上**：成本已在 core 单点累计（`request-step.ts:567-571` 用真 `usage` × 定价表累进 `budgetState.cost`，并记 `costCurrency`）；壳再乘一遍就是**第二份计价实现**（口径必然漂）。壳只读现成的。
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
17. ✅ **会话管理命令落地**（`/new` `/resume` `/rename` `/export` `/rewind` `/fork` `/compact`） —— `claudecode`、`dsh-TUI`（`/tree` `/fork` `/rewind`）、`opencode`（`/undo` `/redo` `/fork` `/share`）、`pi`（`/tree` `/fork` `/clone` `/import` `/share`）、`codex`（`/fork` `/archive` `/recap`）。本仓现状：只有启动参数 `--resume`。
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
    **再补一条：异步尾巴会让「逐字不变」偶发红（2026-10-23 修）**：「等静下来」只保证**取快照那一刻**没有在途尾巴，而 `ignorable: true` 的派生事件（`context/report` / `memory/extract`）是**异步尾巴**——实测比助手那条晚 10ms 级，pre-commit 全量负载下更晚，于是 17c/17d 在断言那一刻读到的源日志比快照多一行（当晚连续四次提交各红在不同用例，第五次抓到这条的真证据）。**这不是产品错**：`ignorable` 的语义本来就是「读方可以跳过」。改判据：断言两边都用 `去掉派生()` 滤掉含 `"ignorable":true` 的行，快照也改成 `等日志静下来` 之后取。**没放水**——过滤只认这一个布尔位：多一条 `message/*` / `tool/*`、seq 变了、内容改了都照样红（变异：在 `/fork` 与 `/rewind` 的换会话分支里各往源会话 append 一条 `message/system`，17c / 17d 分别真红；恢复源码后 2/2 绿）。
    **第三条：全量并发下「写文本 + 固定 sleep + 回车」会丢回车（2026-10-23 修）**：`tui.write('/model')` → `sleep(250)` → `tui.write('\r')` 这个三步法单跑恒绿，但在 `npm run check`（492 个测试文件并行、CPU 打满）下偶发红——**同一天连红两次，一次刀53、一次刀16**，末帧都是同一个形态：输入区停在 `› /model`（字进去了、命令没提交）。**不是产品缺陷**：React 的 state 提交可能晚于那个固定等待，回车到达 handler 时读到的还是**上一帧**的输入值 ⇒ 空提交被忽略。修法：新增 `Tui.发命令(text)`——先等**真帧**上输入区出现 `› <text>` 再发回车（帧上有字 = 那次 `setState` 已对屏可见）。**判据没放水**：把 `发命令` 里的 `term.write('\r')` 去掉，刀16 真红（30.7s 超时在「首轮收尾」，因为第一句也没提交）；恢复后整文件 67/67 绿。**全仓 131 处回车只换了刀16 / 刀53 / 刀11 这 6 处**（刀11 是第三次真踩到：全量 5902 条时红的末帧同样是输入区停在 `› 占位消息`）——别处暂未踩到，再红照此手法换；不要一次性全换：有些用例靠「固定等待 + 负向判据」的时序，机械替换会改掉它们的语义。
    **第四条：`按键` 也用同一套「等真帧」写（2026-10-23 修）**：**一写一键 + 每步固定 sleep** 在满载下同样不准——ink 对**每个 stdin chunk 只解一次按键**（`use-input.js`），pty 缓冲会把多次写合并成一个 chunk ⇒ 键被静默吞掉，而帧也滞后 ⇒「固定次数 + 固定等待」两头都不准。症状与丢回车不同：**不是提交不了，是走到一半停下**。全量 5906 条时刀9 真红过一次，末帧是候选列表光标停在 `/export`（离字母序最后一条 `/vim` 还差十行），单跑恒绿；而它原来的写法还有第二个坑——**按固定次数会越过目标**（候选列表滚到底会绕回开头）。修法：`Tui.按键到(key, 到达, label, 上限=60)`——每次发键后等**真帧变了**再生效（被吞的键下一轮补），**一到目标就停**。这次只换了三处（刀9 的上下各一条、刀11 的逐行回顶）；**判据没放水**：变异 A「只发一次键」⇒ 刀9 红；变异 B「不看到达条件（到点也不停）」⇒ 刀9 红（滚过头绕回开头）。鼠标滚轮那几处（SGR 1006）暂不动——它们走的是另一条输入通道，且没踩到过。
    **再做 `/compact`（刀17e，2026-10-16）**：`/compact` 把**发给模型的那份历史**压一次（屏上的对话与日志里的事件都不动）。core 的 `compactSession` 早就存在，但此前**全仓没有用户可触发的入口**——这一刀就是把第四个调用方（前三个都在 core 里：预算主动压 / 溢出紧急压 / 议会场末压）接上，并让它如实回报。
    ① **不 force**。force 的正当理由只有一个：**替代方案是 API 直接失败**（溢出那条路就是这样）。`/compact` 的替代方案只是「先别压」——`reclaim` 闸判「省不了多少」（`unchanged` / `no-reclaim` / `below-reclaim-floor` / `cooling-down`）时，正确行为是不压，并且**把原因说出来**。这条与 `spec/compaction.md` 的 G1-16 改判一致（见那一节）。
    ② **摘要走 LLM**（`summarize` 一路上到 core 的引擎）。自动压缩的规则摘要（200 字截断）由 `DALUO_SESSION_LLM_SUMMARY` 那个旋钮管（**刀28**给了它产品入口，缺省仍是规则摘要——自动路径可能每轮都触发、且那次调用是用户看不见的额外请求，取舍见 spec/compaction.md）；用户**显式**敲 `/compact` 时，价值全在摘要质量上，不该悄悄降级——所以**手动这条永远走 LLM，不看那个旋钮**。拿不到 LLM 摘要时**降级但不假装**：回执里写明「规则摘要（LLM 摘要没拿到）」+ 上面那行 `⚠` 原因。
    ③ **摘要请求的装配在 core**（`session/compact-prompt.ts` 新增 `summaryRequestMessages(log)`）：`prompt/system` 事件只在内容或工具指纹变化时记 ⇒ 尾部那条就是当前在用的那份；**没有 `prompt/system` 就不带 system 那一行——不编一份出来**。与主请求的差别只有一处**如实承认**：`LlmToolDef` 由 `request-step` 私有装配（`toolToDef` 未导出），这里不带工具面 ⇒ 这次请求的缓存命中率会差一点，摘要正文不受影响。
    ④ **回执三件事**（`compact.ts` 的 `压回执`）：压没压成（`committed=false` 时**头一行就是「没压」**，并说清「这次摘要请求已经付过但历史一个字节没动」）/ 摘要从哪来 / **屏上的那句话为什么没变**（「压的是发给模型的历史，不是你说过的话」）。提交时另附一条读数作废：`ctx …` 段从状态栏**消失**——历史被重写了，上一轮量到的水位不再对应当前历史，**不拿 `verdict.estimate` 的估算顶上去**。
    ⑤ **与回合串行化**：压缩要 `await` 一次 LLM 摘要（秒级），窗口里用户再提交回合会让两个写者撞 `seq`（`EventLog.append` 会抛）。装配方（`tui.ts`）留一个 `压缩中` promise：`run` 开头先 `await 压缩中`（顺序摆正，回合随后读到的是压过的历史），压缩期间再敲 `/compact` **直接拒绝并说明原因**。
    ⑥ **接线命名的一处避让**：注入进面板的那个函数叫 `runCompact` 而**不叫 `compactSession`**——`test/session/no-hardcoded-loop-branch.test.ts` 的 R2 用**文本级**模式钉住「压缩引擎的调用面全仓只许一处」，`deps.compactSession(` 会被数成第二处。那道闸的意图是「引擎只有一处调用」，这里是注入的接线，别让名字去踩它（JSDoc 里已写明）。
    **判据**：`compaction.test.ts`（+2 例：摘要请求 = **最近一条** `prompt/system` 当 system + fold 投影做中段 + 尾部 `SUMMARY_INSTRUCTION`；没有 `prompt/system` 就不编一份）+ `tui-compact.test.ts`（8 例：纯回执 4 例——提交必说「屏上的对话与原始事件都没动」、拒绝的头一行必须是「没压」且不含「已压缩」并提「已经付过」、四种拒绝原因各说各的、降级与「靠缓存已冷」；真跑 4 例——6 轮×1200 字必提交且 `summarySource==='llm'`、`keepMessages` 随会话声明、`compaction/reclaim` 留痕、记忆被重置、**不出声**；1 轮历史 ⇒ `no-reclaim` 且一个 `compaction/summary` 都不落、记忆原样；空日志 ⇒ 不抛且补 `session/created`；`summarize` 抛错 ⇒ 仍提交但出声含「摘要降级」且 `summarySource==='rule-degraded'`）+ 真 pty e2e（12k 字符粘贴 → 第二轮 → `/compact` → 回执含「已压缩」「屏上的对话与原始事件都没动」「LLM 生成」、屏上 `❯ 第一轮` 还在、**`ctx ` 从状态栏消失**；盘上 `compaction/summary`（`summarySource 'llm'`、`keepMessages 3`）+ `compaction/reclaim committed [true]` + 原文一字不改；**硬判据**：摘要请求带的是压之前的整份历史（含「第一轮」），其后的请求**不含「第一轮」**但含「第二轮：小问题」）。
    **e2e 的另外三条坑**：① `/help` 加了 `/compact` 之后正文超一屏，消息区**吸底** ⇒ 原先「等 `· 命令：` 出现」的判据会红——要**先等尾部、`PgUp` 翻到顶**断言命令段，**再 `PgDn` 翻回底**（只翻到顶不翻回去，紧接着的 `/nope` 判据又等不到新条目）；② 触发真回收要够长的历史（绝对地板 2000 token），12k 字符粘贴正好过线，且 `DALUO_SESSION_KEEP_MESSAGES` 要调到下限 3——缺省 40 条时两个回合折不掉任何东西；③ 后面这几条是 2026-10-16 收尾刀22、以及刀24 期间在 pre-commit / 满载下晒出来的（本地单跑**从不**复现，得带负载才复现）——
    · **「盘上落定」≠「壳闲下来了」**：助手事件是 core 写的，壳的 `busy` 在它**之后**才落下；而 `submit()` 在 busy 时**直接丢输入**（`if (!text || busy) return`）⇒ 等完 `message/assistant` 立刻提交下一轮，可能**什么都没发生**（那个窗口平时 <250ms 够用，机器被占满时会超过），红出来是「等一个永远不来的回合」这种看不出根因的超时。⇒ `等回合落盘` 现在连「状态栏不再运行中」一起等（两个合起来才是「这一轮跑完了」）。
    · **末帧可能只有一半**：一帧的字节会被 pty **分批**交到测试手里（半帧是**从未在屏上成立过**的画面）⇒ `screen()` / `waitFor` 取「最后一个 `2026h` 之后」会拿到半帧。复现那次红的正是 `/theme` 面板里 `深色`/`浅色` 两行刚好吃在后半段，而 `waitFor` 恰在前半段就满足了（`当前：跟随终端` 在前半段）。⇒ 只认**已收尾**（`2026l` 到了）的那一帧，`waitFor` 与 `screen` 因此看到的是**同一帧**。
    · **往 pty 写长数据要等「终端真进了 raw 模式」**（刀24 期间查清，此前被误诊成「机器慢/预算不够」——`sleep(500)` 与 90s 超时都不是解药）：ink 是**先写首帧、再跑 effect 里的 `setRawMode(true)`**，于是「banner 上屏」与「能收整段粘贴」之间有一个窗口；在那个窗口里一次写 36KB，终端还停在 canonical 模式，**每个「行」超过 `MAX_CANON`(1024) 的部分被静默丢弃**（连 bracketed paste 的终止符 `\x1b[201~` 一起丢 ⇒ ink 的输入解析器把这段永远挂在 `pending` 里，**后面那个 Enter 也被吞掉**）。12 核满载实测 3/3 红、把 `sleep(500)` 换成「等 `\x1b[?2004h`」后 4/4 绿（`?2004h` 与 raw 在同一个 effect 里、`setRawMode` 之后，故它是「能收整段粘贴了」的诚实判据）；提交前的同步点同时由「等折叠占位符上屏」承担。**这条不只影响 12k 粘贴那一条判据**：任何「写进去的字节可能被静默截断」的地方都得先等模式就绪。
    · 顺带一条**预算**：12k 字符串（36KB）的粘贴要经 pty 分批灌进子进程，机器被别的东西占满时这一轮实测要几十秒 ⇒ 这一条的等待给到 90s（别处 25–40s）。判据没错，错的是预算。
    **待做**：`/export`（现有语义在 `daluo log --export`（stdout 字节口）与 server 的 `/sessions/export`（413 + 流式），TUI 侧的落点要先定：写文件还是只报路径）——**刀26 已落地**（写了文件、回执说清它不是备份）；`/cost` `/context`（读数类，可复用刀16 的只读面板）——**刀25 已落地**。**条目 17 的待做到此清零。**
    **待做（本刀发现的缺口）**：`setupSession` 的 compact 预算不带 `enableLlmSummary` ⇒ **五个产品入口的自动压缩全走规则摘要**（200 字截断）。——**刀28 已落地**（`DALUO_SESSION_LLM_SUMMARY` 成为它的产品入口，缺省仍是规则摘要：理由见 spec/compaction.md 的 `G1-15` 与旋钮清单）。
18. ✅ **版式重校：页边距 / 栅格 / 分区**（2026-10-16，刀18） —— `dsh-TUI`（`PageMargin` 页边距 + 悬挂缩进 + `Divider` 带标题）、`claudecode`、`codex`（`history_cell` 的分段）、`pi`。刀17a 落地后实测出的病：**没有栅格** —— 用户行顶格 `你> `（4 列）、助手缩进 2、工具卡正文缩 4、面板没有任何留白，即**四条互不相同的左边距**；段与段之间只有空行，读不出边界；表头在窄终端折成两行。
    **落地**：`tui/layout.ts`（版式数字的**唯一来源**：`PAGE_MARGIN=2` / `GUTTER=2` / 标记字形表 / `contentWidth` / `divider` / `shortenPath` / `headerLine`）+ `tui/chrome.ts`（外框三块：模态面板、候选/搜索行、输入区——形状只看各自入参，故 `app.ts` 只留「谁让位给谁」的接线，源码预算不被撑破）+ `screen.ts` 的条目渲染重写 + `markdown.ts` 的代码框与标题。
    **六条规矩**：① 整页左右各 `PAGE_MARGIN` 列页边距——用根的 `paddingX`，**不是**给每行加前缀空格（ink 的折行按**盒**的内容宽算，靠空格凑出来的边距在折行时续行会顶回第 0 列）；② **正文列对齐**：每个条目的正文从同一列起（标记 + 空格 = `GUTTER` 列），用户行不再顶格、助手与工具卡不再各缩各的；③ 段与段之间**恰好一行**空隙，段与壳之间由**通栏分隔线**画边界（表头下、输入区上各一条）；④ 表头恒为**一行**（硬裁——折两行会把消息区挤掉两行）；⑤ 面板画成**圆角框**（它是「另一层」的东西，此前只靠缩进，看着像消息的一部分）；⑥ 无用的占位行删掉（`⏳ 运行中…`、`…（生成中）`——状态栏已经在说这件事，画在消息区等于一天里绝大多数时间都多两行噪声）。
    **取舍一：不自研折行**。超宽行交给 ink 在盒内折 ⇒ **续行落在版心左沿**（更准确地说：ink 会重写盒的 padding、但**不重写正文自己的缩进**，于是续行落在版心左沿的**上一层**——条目缩进 4 列、续行只有 2 列）。自己折要在 ANSI / 宽字符 / 样式三处都对才不切坏颜色（本仓没有 `wrap-ansi`），不值得；另一条路（先 `wrap-ansi` 再拼标记）会把「一行是什么」分叉成第二份实现。
    **刀29 起本条收窄为「带 ANSI 的正文照旧交给 ink」**，**刀30 起再收窄为「只剩 markdown / 代码块这类自带版式的 ANSI 交给 ink」**，**刀31 起这条对本仓彻底作废**：markdown 的那些行确实自带样式序列与**版式**（代码框竖线、表格列宽都是按整行算出来的），但 80 列实帧证明交给 ink 就是**折坏**（续行丢掉 `│ ` 边框、段落续行掉回版心左沿、长链接被劈开）——于是自研了 `ansi-wrap.ts`（折点处收色、续行重放样式、可挂悬挂前缀），markdown 现在也在渲染器里按宽折（详见条目 31）；现在**没有一处**正文再交给 ink 折。原先那段「风险与收益不成比例」的判断错在**低估了折坏的可见程度**：那时以为只有样式会被劈开（补重置即可），没想到版式前缀会整段丢（那正是用户一眼看得见的地方）；而**纯文本、样式是整行一个色的那些行**（用户/系统/工具行/卡片正文/思维链/残尾/起手提示）现在由 `wrapToWidth` 折、**折完再各自上色**——它们正是「续行外凸 / 续行落到第 0 列」读起来最像 bug 的地方；补全候选表行与帮助正文早在刀29 改由 `wrapToWidth` 折（详见条目 29、30）。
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
24. ✅ **vim 模式（两态 + 排他端点 + 一次插入 = 一次 `u`）**（2026-10-16，刀24） —— `claudecode` `vim/types.ts:1-60`（完整状态机）、`codex` `keymap.rs:186-262`（normal/operator/text-object 三态）、`dsh-TUI` `/vim`、`pi`/`kimi-code`。刀24 前本仓现状：**零**。
    **落地**：① `tui/vim.ts`（769 行，引擎——**贴着 800 行红线**：下一次再往这个文件加东西，先按「动作 / 算子 / 文本对象 / 接线」切开）：`VimState`（mode / 挂起的 `command` / `register` / `lastFind` / `lastChange` / 这一轮插入打进的字）+ **显式联合**的 `CommandState`（`idle` | `count` | `operator` | `operatorCount` | `operatorFind` | `operatorTextObj` | `find` | `g` | `operatorG` | `replace`）+ `vimKey(v, e, input, key) → { vim, editor, consumed }`（纯函数、不碰 React）。② `tui/editor.ts` 新增两个公开口子：`applyEdit`（把整份文本 + 落点交给编辑器，**走它的撤销栈**）与 `squashUndo(s, since)`（把一轮插入压成一帧）。③ `tui/status-bar.ts` 的模式段（`vim模式字样`，进**必留**）。④ `commands.ts` 登记 `/vim` 与键位一行。⑤ `app.ts`/`tui.ts` 接线（`vimOn` + `vim` 两个 state、`useInput` 里排在浮层之后的一段分派、状态栏素材里 `vim: vim.mode`）。⑥ core 新增设置 `ui.vim`（`normalizeVim` 当尺子 + schema 登记 + 生成物）。
    **六条取舍**：① **两态而不是完整 vim**：只做「普通/插入」两个模式 + 一套**够用**的命令面（hjkl/wbe/0^$/gg/G/fFtT/;/,/x/r/~/J/p/P/u/./dd/yy/cc/D/C/dw 一类 + `iw`/`aw`/`i"` 一类文本对象）。`claudecode` 那份 `vim/types.ts` 是完整实现（宏、marks、`:命令`），照抄进来的成本远超收益——它不是「人人都有」的东西（`wave-agent`/`opencode` 都没有）。**缺省关**（`normalizeVim` 只认字面 `'on'`）：不替所有人换掉输入习惯。② **动作返回的是「排他端点列」，落光标时才夹**（本刀最值钱的一条不变量）：`w`/`b`/`e` 给的是**文本坐标**（可以等于行长），而 `EditorState.col` 是**合法光标列**（≤ 行长 − 1）；把「夹」混进动作里，`dw` 在词尾就会少删一格、`$` 之后的 `x` 会删错字符。故 `一步()` 系列只算坐标，`落点()` 才做「含端动作（`e`/`E`）−1、再夹进合法范围」——两件事分开，所有动作与所有算子就都只用一条规矩。③ **跨行只做行级**（`dj`/`dk`/`dG`/`dgg`/`2dd`）：用「行区间」而不是「双向移动」，因为输入区是**多行草稿**，`j`/`k` 的语义本来就该是行（同 `codex`）。`dgg`/`dG` 记成 `operator`（不是 `lineOp`）——`. `重放时「吃到哪儿」才是对的。④ **文本对象只在当前行**（`iw`/`aw`/引号/括号，括号**数嵌套**）：输入区的每一行就是一段自然语言/一条命令，跨行文本对象在这里没有真实用例，而实现它要引入「段落」概念。⑤ **`Ctrl+R` 不抢重做**（刀12 的反向历史搜索仍是它）：`u` 撤销、`Ctrl+Z`/`Ctrl+-`/`Ctrl+Y` 照旧（它们是**同一份**撤销栈的另一个入口，见 ②）；`/` 与 `@` 在普通态**交回壳**并顺手切回插入态（它们是壳的入口；vim 的 `/` 是文字搜索，本刀不做），四方向键、`PgUp/PgDn`、多字符（粘贴）同理交回。⑥ **提交之后回插入态**：普通态下草稿被清空后接着敲字会是「命令」，屏上什么都没发生——那正是最难查的一种「坏了」；同理 `/vim` 开起来先落在插入态。
    **判据**：`tui-vim.test.ts` 45 例（Esc 落点/取消/不清草稿、`i a I A o O`、★**一次插入 = 一次 `u`**（含 `o` + 打字）、hjkl 不跨行、`0`/`^`、`w b e` 与 `W B E`、计数、`gg`/`G`/`2G`/`gj`、`x`/`3x`/`p`/`P`、`dw de d$ d0 db`（**不跨行**）、`D`/`C`、`dd`/`yy`/`p`/`P`、`2dd`/`dj`/`dk`/`dG`/`dgg`、`cc`/`2cc`/`cw`、`r`/`2r`/`r`+退格取消、`~`、`J`、空寄存器、`f t F T` 与 `;`/`,`、`df-`/`dt-`、`iw`/`aw`（★含光标在词中间）、`iW`、引号/括号文本对象（数嵌套）、`ciw`/`yiw`、`.` 重复（`x`/`dw`/插入）+ **重放期间不覆盖 `lastChange`**、`u`、交回规则（Ctrl / 换行 / 翻页 / 箭头 / `/` / `@` / 多字符）、模式字样、`/vim` 接线（切换 / 写失败**不换屏** / 坏参数原样回显 / 已开着不动设置））+ `tui-status-bar.test.ts` 新增一条 ★（模式段在最前、进必留、窄终端也不丢、关着不多一段）+ `tui-commands.test.ts`（命令表与键位表各多一行）+ 真 pty e2e 一条（★ `/vim on` 回执 + **状态栏出现 `-- 插入 --`** + 盘上 `ui.vim === 'on'`；Esc 后变 `-- 普通 --`；普通态 `?` 仍开帮助面板；`i` 打字 → Esc → `0` `dw` **真把草稿改成 `world`**，提交后 mock 收到的原文**正好是 `world`**（普通态的命令字没混进草稿）；重启后状态栏仍是 `-- 插入 --`）。
    **变异验证 2/2**（都是「把这一条拆掉，判据当场红」）：① 把 `app.ts` 里那段 vim 分派关掉（`if (false && vimOn)`）⇒ e2e 在「Esc 回普通态」红（模式永远停在插入态）；② 把状态栏素材写死成 `vim: 'insert'` ⇒ 同一条判据红。两条都实测过并已还原。
    **重启那条判据改成轮询（2026-10-23）**：原来是「等标题 `daluo TUI ·` 上屏 ⇒ 立刻断言输入区含 `-- 插入 --`」，pre-commit 满载下红（标题先上屏、输入区那一层还在下一帧；单跑从不复现）。要判的是「偏好存档生效」而不是「它在第几帧生效」⇒ 换成 `waitFor` 轮询**同一句断言**。**变异**：把 `起手键位` 的判据改成永不命中（`=== '变异验证-永不命中'`）⇒ 该判据 20 秒超时真红，而前一条（`/vim` 当场切档）仍绿——分辨力正好落在「重启读设置」这一点上，不在「vim 能不能开」。
    **顺带收口的一处假红**（跑门禁时晒出来的，与 vim 无关）：刀17e 的 e2e 在满载下 3/3 红，真根因是「往 pty 一次写 36KB 时终端还没进 raw 模式，canonical 模式按 `MAX_CANON`(1024) 静默丢掉溢出部分」——不是机器慢，加长超时治不了（细节见上面刀17e 那节的第三条坑）。判据已改成「先等 `\x1b[?2004h`（终端能收整段粘贴了）+ 再等折叠占位符上屏」。
    **一处如实记下**：普通态里**折叠粘贴块不再是原子单位**——删除/算子作用的是折叠表之外的**正文**（`editor.ts` 的折叠表按「整块占位符」工作，而 vim 的行内动作是逐字符的）。目前表现是「删除会落在展开后的正文上」，本刀不改：折叠与 vim 要真正合上，得先把折叠表变成「区间 + 映射」，那是另一刀的规模。
25. ✅ **读数面板：`/cost` 与 `/context`（三个口径摆在一起，缺数据不编造）**（2026-10-16，刀25） —— `kimi-code` `usage-panel.ts:308`、`claudecode` `/cost` + `TokenWarning.tsx:166`、`dsh-TUI` `screens/StatusLine.tsx`（分段占用条）、`opencode` `prompt/index.tsx:265-278`。刀25 前现状：**读数散在三个地方**——状态栏有水位/耗时/金额（刀14）、`daluo usage` 有账（`spec/pricing.md`）、`/status` 面板有本会话 token；但没有一处回答「**我这一会话**花了多少、钱是怎么摊到各模型上的、窗口现在占了多少」（条目 9 待做里的最后两只读数类命令）。
    **落地**：① `tui/usage-panel.ts`（新建，纯函数）：`UsageFacts`（累计 / 费用? / 压力? / 残尾 / 定价已配）+ `costItems` / `contextItems` —— 只把事实摆成 `DialogItem[]` + note，不碰 IO、不碰 React。② `tui/panels.ts` 新增 `loadUsage`（注入的 IO 口子）+ `openUsagePanel(kind, 上下文)`：**先把面板开出来**（写「正在读本会话的账…」）、异步结果回来再按 `title` 认领填行（沿用刀16 的两条老规矩：异步按 intent 认领、失败如实进消息区）。③ `app.ts` 把 `case 'cost'` / `case 'context'` 都接到它，并把「窗口 / 压缩保留窗口」由 `meta` 带进去。④ `tui.ts` 的 `读用量`：**一律问会话日志**（`usageForLog(当前.logFile, undefined, s.pricing)`），不看壳里那份状态。⑤ `commands.ts` 登记两条（按字母序）。**`app.ts` 这一刀之后是 799/800**（贴着预算红线）——下一次再往它加东西，先按刀23 那条路子拆出去，别指望还能塞。
    **三条口径**（本刀最值钱的一条，写在这里免得下次又混起来）：① **累计**（`sumUsage`）＝本会话所有轮相加，含缓存命中与思维链——「到现在为止一共用了多少」；② **当前压力**（`measureSessionTokens`，`spec/token-meter.md`）＝窗口现在占了多少，**含静态 system 与工具定义**，与压缩阈值同口径——「下一轮要发出去多少」；③ **上一轮实测**＝上一次请求返回的 `promptTokens`（也就是状态栏 `ctx N/…` 那一格）——「真发出去之后对方报了多少」。三者**不是同一个数**，且都可能各自缺席，故面板把它们**分行摆、各写清是什么**，note 里再明说「不一样」并指向 `spec/token-meter.md`。
    **一处口径修正**（本刀在写面板时揪出来的旧账）：core 的 `res.cost` 是**每轮**金额，不是会话累计——`budgetState` 在 `runner.ts:1058` 是**每次 `run()` 新建**的，`res.cost`（`runner.ts:1285`）自然只含这一轮。刀14 的状态栏把它当累计显示（单轮时看不出来，多轮就会少报）。刀25 起**金额一律由会话日志派生**（状态栏与 `/cost` 面板同问 `usageForLog`）——「一处读数、两处显示」，两处对不上就是一个 bug。
    **四条诚实条款**（判据钉的就是这几条，而不是「有输出」）：① **没配定价表**（`pricing.models`）⇒ **不出现金额行**，note 说清「只报 token，不报金额」（缺账不当 0）；② 配了定价但**还没有可计价的账** ⇒ 金额行还是不出现，理由换成「还没有可计价的账」；③ **压力/上一轮实测读不到就不给那一行**（不写 0——0 是个能读的数，读不到不是一个数）；④ `withUsage < requests`（有轮没带 usage）与日志**残尾**都必须写出来，否则合计看着像个完整的账。
    **判据**：`tui-usage-panel.test.ts` 12 例（没配定价 / 配了没账 / `formatCost` 明细与「未定价 N 轮」脚注 / 累计行含缓存命中与思维链 / 缓存全缺不算 0% / 缺账要写出来 / 压力没有不给行 / 残尾要标 / 口径 note / `/context` 三个口径 / 没跑过轮不给「上一轮实测」/ note 指向 spec）+ `tui-commands.test.ts`（命令表多两条）+ 真 pty e2e 一条（★ 配定价跑**两轮** → 先取状态栏 `$…` 与 `ctx N/`（面板一开状态栏就让位）→ `/cost` 面板里的金额 == 状态栏那个金额（**这条就是「一处读数两处显示」的交叉断言**）→ Esc 后消息区不留痕 → `/context` 的「上一轮实测」 == 状态栏 `ctx N/`）。
    **变异验证 1/1**：把 `tui.ts` 里状态栏金额改回 `r.cost`（每轮）⇒ e2e 当场红（`expected '10' to be '20'`：状态栏 $10 vs 面板 $20），已还原。
    **2026-10-23 补条款③ 的漏点：累计行也印过 0**。条款③ 说的是「压力/上一轮实测读不到就不给那一行」，但**累计行**在一轮都没带回 `usage` 时印的是 `↑0 ↓0 = 0` ——空集合求和冒充「没花 token」，而**紧下一行**的「轮次」正说着「N 轮没带 usage」，一屏之内自相矛盾。现在：`withUsage === 0 && requests > 0` ⇒ 累计行只说 `无 token 账`（哪几轮没账交给下一行，不在同一屏解释两遍）；真 0（一轮都没跑）照旧印 `↑0 ↓0 = 0`。判据 `tui-usage-panel.test.ts` 新增 1 条（含阳性对照），变异（守卫恒假）⇒ 1 红。同一纪律在 CLI 侧的四处落点见 `spec/session-event.md` 演进「缺账不当 0」。
    **顺带收口的一处假绿**：e2e 初版等 `压缩保留窗口` 上屏——**命中的是补全菜单那一行的 `describe`**（命令表里也写着一模一样的话），不是面板行；改成等面板行本身的正则（`/最近 \d+ 条 \/ [\d.]+k token/`、`/↑\d+ ↓\d+ = \d+/`）。**又一处要跟着改的**：命令表长到 15 条之后，刀9 的 e2e「第一屏含 `/help` `/model`」不再成立（`MAX_MENU_ROWS` 6 把这两条挤去了第二屏）——判据改成按**屏上确实有**的那几条写 + 补一句「挤下去的确实不在」（命令表的字母序一变，第一屏就换人，这是判据该跟着动的地方，不是命令表错了）。
26. ✅ **`/export`：把这场对话转写成 Markdown 落盘**（2026-10-16，刀26） —— `claudecode` 的 `/export`、`opencode` 的 `/share`、`pi` 的 `/export`、`dsh-TUI` 的导出。本仓刀26 前现状：**TUI 侧零导出**；CLI 侧有两条别的语义（`daluo log --export` 是**字节原样**的 stdout 口，server 的 `/sessions/export` 是 413 + 流式的 HTTP 口）。
    **落地前的第一件事是搬文件**（不是新功能）：`app.ts` 那一刀之后是 **799/800**，而它里面 153 行是「接口长什么样」⇒ 抽出 `tui/app-types.ts`（props / 结果 / 壳内部小结构**只有类型与文档**，依赖只往别的模块的**类型**上引，不 import `app.ts`，是个汇点不是环路）。搬完 `app.ts` 645 行、`app-types.ts` 174 行（`tui.ts` 与 `app.ts` 各自从新文件取类型）。这与刀23 拆 `overlay-keys.ts`、刀17 拆 `panels.ts` 是同一种搬法：**一个文件只留一件事**。
    **落地**：① `tui/export.ts`（新建，纯转写 + 一处 IO）：`导出素材` / `转写会话(素材, now)` / `导出文件名(日志, now)` / `落导出(素材, { now, 路径? })`——时钟是**入参**（文件名里的时间戳因此在单测里可复现）。② `tui/resume.ts` 新增 `readExportSource`（整份事件 + 标题 / id / 分叉来源 / 残尾）——**同一条只读读法**（`replayFile` 的「三不」），注册表是一文件一条，故它排在这里而不是装配方。③ `panels.ts` 新增 `导出(args)`（回执行/失败原因都进消息区）+ 两个新依赖（`exportSession`、`usageContext`——顺手把 `/context` 的素材从 `app.ts` 收回 `panels.ts`，`app.ts` 那 8 行 case 变 1 行）。④ `tui.ts` 的 `导出会话`（只读重放 → 落盘，`new Date()` 由这里给）——**读素材这一步是 fail loud 的**（`replayFile` 的损坏策略：日志写坏了就抛），所以装配方在这里把它兜成 `{ ok: false, error }`：面板那句是 `void … .then(…)`，异常逃出去就变成「按了没反应」（本仓禁止的失败静默）。⑤ `commands.ts` 登记 `/export`——**命令表从此没有待做的了**。
    **六条取舍**：① **两种导出不是一件事**：`daluo log --export` = 字节原样（可重放的备份）、`/export` = 给人看的 Markdown 转写。所以 TUI 这条**只写文件、绝不往 stdout 吐**（alternate screen 正占着屏，往 stdout 写会撕屏），回执里**明写**这句话——不然用户会把它当备份用，那是这条命令唯一能造成的真损失。② **转写的来源是事件日志本身**（不是屏上条目，也不是 fold 出的「发给模型的历史」）：壳的条目为终端裁过（工具卡折 5 行、思维链折 3 行、历史超 200 条截断、流式增量合并），fold 的历史被**压缩**改写过 ⇒ 前者导出的是「为了塞进终端而修剪过的影子」，后者会让用户以为「早期对话本来就这些」。逐事件读，答的是「这场对话里到底说了什么」。③ **缺省落点 `.daluo/exports/<日志名>-<UTC>.md`**（不往用户的仓库里扔文件；`.daluo/` 已经是这场会话的状态目录），带参数则**相对 cwd** 解析（用户给路径时的直觉）；父目录一律 `mkdir -p`（缺省落点第一次导出时还不存在）。④ **绝不覆盖**（`flag: 'wx'`）：导出是复制真相，覆盖别人的文件不可逆——已存在就拒绝、给绝对路径、告诉用户 `/export <别的路径>`。文件名带导出时刻（UTC，秒级）⇒ **再导一次不会撞名**（会话还在长，重导是正常操作）。⑤ **折叠要如实**：工具正文（参数与结果）超 20 行就截断并写「… 还有 N 行（完整内容见会话日志）」——静默截断与屏上的静默截断一样坏，而导出这边没有 `Ctrl+O` 可展开。⑥ **没内容不写文件**（连目录都不建）：一条对话都没有时回执说清楚——写个空壳文件会被读成「导出成功」，那是假陈述。
    **转写的形状**（同一份事实的三种处境都写出来了）：头部四行线索（会话 / 日志 / 导出时间 / 事件数，+ 残尾与分叉来源）；正文按**到达顺序**摆 `## 你说` / `## 助手` / `> 思维链`（引用块，从属这一轮，不与正文抢标题）/ `### ⚙ 工具 <名>`（参数 + 结果同格）；末尾 `## 本会话里发生过的事` 收会话级事实（改名 / 换模型 / 压缩 / 外部导入）——它解释了「为什么后半段风格不一样」「早期对话为什么在模型那边不全」。**相邻同类内容块要合并**（内容块是按 delta 逐片落的，不合并会印出几十个 `## 助手` 标题）。
    **判据**：`tui-export.test.ts` 17 例（头部四行与「不是备份」那句 / 起过名用名字当标题、没名用会话 id 当标题 / 正文逐字 / ★ 相邻分片合成一段 / ★ 思维链是引用块且不混正文 / ★ 工具参数与结果同格且第 21 行起不印、「… 还有 10 行」/ 调用在结果不在 / 结果在调用不在（**手搓事件**喂纯函数——写事件的闸拒收孤儿 result，读的那一头没有这道闸）/ ★ 事实段三行 / 没事实就不摆那段 / 残尾要标 / 分叉来源 / 时间戳文件名 / ★ 缺省落点写进 `.daluo/exports/` 且内容 == 转写全文 / ★ 绝不覆盖且原文件一字不改 / 相对路径按 cwd 解析 / ★ 一句对话都没有就一个文件都不写）+ `tui-commands.test.ts`（表自洽，`/export` 自动入面）+ 真 pty e2e 一条（说一句 → 跑一轮 → `/export 导出.md` → 回执给绝对路径且文件里有 `## 你说` 与那句原话 → **同一条再来一次被拒且文件内容一字不改** → `/export` 省略路径落到 `.daluo/exports/` 且那份也是这场对话 → ★ **把日志写坏**（在**中间**插一行非 JSON——末行残行是容忍态，不算）再来一次：消息区要说「日志读不动」**且一个文件都不落**）。
    **变异验证 2/2**：① 把 `落导出` 的 `flag: 'wx'` 去掉（即允许覆盖）⇒ e2e 在「重复导出被拒」红、单测在「没覆盖」红；② 把 `tui.ts` 那一处 catch 换成 `throw error`（即不兜住读侧的 fail loud）⇒ e2e 在「损坏日志要出声」红（屏上什么都没有 = 按了没反应）。都已还原。
    **e2e 的一处假绿（第二次踩同一个坑，写下来）**：`/export` 省略路径那条判据初版等 `.daluo/exports/` 上屏——**命中的是补全菜单里那行 describe**（命令表里就写着这个落点），于是「命令刚敲到一半」那一帧就满足了。改成等**第二条回执**（`已导出本会话` 出现两次）。凡在**命令表里出现过的字样**，都不能拿来当「这条命令跑完了」的同步点。

27. ✅ **空会话首屏 + 消息区下沿对齐**（2026-10-16，刀27） —— `claudecode` 的 startup tips、`codex` 的 `>` 提示。本仓刀27 前现状：`daluo tui` 起手那是一屏**真空白**（alt screen 进去只有表头与输入行，中间 28 行什么都没有；`chrome.ts` 里那句「空会话时消息区只有欢迎那两三行」是**过期注释**——欢迎那几行早就不在了），而短会话的内容又吊在表头底下、离输入区二十几行远。
    **两处落地**：① `screen.ts` 新增 `起手提示()`，`bodyLines` 在**一个条目、一截残尾都没有**时返回它（两行系统色点）；② `chrome.ts` 的 `bodyRows` 把补白方向**按这一块是什么**分开：消息区是**对话** ⇒ 空行补在**上面**（下沿对齐），帮助面板是**文档** ⇒ 补在**下面**（吸顶，原样）。两处合起来才是「第一句从输入区上方长起来」。
    **四条取舍**：① **提示不进 `entries`**（也不落日志）：它不是会话内容，塞成一条 system 条目会让 fold / `daluo log` / `/resume` 回放 / `/clear` 的语义全都多带一段「假消息」，而它只是**这一屏的兜底画法**——所以它是 `bodyLines` 的一个分支（`entries` 空 ⇒ 画它），`/clear` 之后天然回来。② **每一条都是真入口**（Enter 提交 / `Ctrl+J` 换行 / `?` 帮助 / `@` 提文件 / `!` 跑本机命令 / `/model` 换模型，键位表与命令表里都查得到）：摆一个点不动的东西是假入口，这条判据按**入口清单逐个**查。③ **与刀18 删掉的占位行不是一类**：`⏳ 运行中…` 那类说的是状态栏**已经在说**的事（重复 = 噪声），提示说的是表头与状态栏都**没说**的「你能做什么」，而且只在空会话出现一屏（说过一句就再没有这个空位）。④ **下沿对齐只归消息区**：这一块地方平时是对话（视线该停在输入区附近）、`/help` 时是文档（要从第一行读起、翻页时行号不跳）——同一块地方两种语义，方向故写在 `bodyRows` 的返回值里，而不是让调用方各判一次。
    **判据**：`tui-layout.test.ts`（+2 例、改 1 例：★ 下沿对齐——补的空行在**上面**、最后一行是内容，且短帮助面板仍吸顶；★ 起手提示——两行都是系统标记、六个入口逐个在文里、空会话/有草稿都是它、有内容与有残尾都不是它；原「钉底」那条改成「除提示那两行外都是补的行」）+ `tui-commands.test.ts`（`clearMessages` 之后 = 空会话 ⇒ 画回提示，不再断言「屏上什么都没有」）+ 真 pty e2e 一条（空会话：提示占住消息区**最后两行**、上面一行留白、消息区**首行**是空的、整帧照旧 34 行 → 说一句：最新那句仍在消息区**末行**、它上面留一行空隙、再上面是你说的话、提示已被顶掉 → `?`：面板第一行就在消息区顶端（吸顶）→ `/clear`：提示**回来**且仍贴着输入区）。
    **e2e 的一处口径（写下来）**：这条要判「说过一句之后」的位置，所以**不能**像刀23 那条一样用**第一帧**（那时屏上还不是这些东西）；改用**末帧**就得接受 ink 只重画**变了的行**（末帧不保证 34 行全在）⇒ 位置一律**相对锚点**算：拿「输入区那条分隔线往上数两行」当消息区末行、「表头那条分隔线往下一行」当首行，不写死绝对行号。
    **变异验证 2/2**：① 把 `bodyRows` 的方向改回「一律补在下面」⇒ 单测「下沿对齐」红 + e2e 刀27 红；② 去掉 `bodyLines` 里那个空会话分支 ⇒ 单测「起手提示」红、`clearMessages` 那条红、e2e 刀27 红。都已还原。

28. ✅ **自动压缩的摘要来源有了产品入口**（2026-10-16，刀28） —— 本条不是新的 TUI 面，而是**清掉条目 17 那一行缺口**（见上方 144 行）：`enableLlmSummary` 在 core 里早就有（`request-step` 认它、`childCompactBudget` 也特意保留它），但**全仓没有一个产品入口设置它** ⇒ 五个入口的自动压缩全走规则摘要，而这个旋钮谁都打不开。
    **一处落地**：`sessionCompactBudget` 多读 `DALUO_SESSION_LLM_SUMMARY`（只认 `'1'`/`'0'`，非法 fail loud，同 `KEEP_*` 口径）并随那份四字段预算一起返回；`cli-shared` / `tui` / `serve` 的类型面同步（`keepTokens` 当年就是这么「函数返回了、类型看不见」被漏掉的）。顺手修同族缺陷：`compactBudgetForModel` 在「客户声明了窗口」这条正常路径上新造两字段对象，会把 `keepTokens` / `enableLlmSummary` 洗掉（web 入口等于没接）——改成只覆盖窗口与条数。
    **缺省仍是规则摘要**（不把默认打开）：自动压缩可能**每轮**都触发，而摘要那次 LLM 调用是**用户看不见的额外请求**（2026-10-31 起它的 usage 已记账进旁路口径，见 `spec/session-event.md` 演进节；缺省仍关的理由是「看不见的调用 + 延迟」，不只是钱）——缺省不该悄悄多打一次。想要「压过之后模型仍读得懂」的部署显式 `=1`。**手动 `/compact` 与本旋钮无关**（它一律走 LLM，理由见条目 17 的 ②）。
    **判据 / 取舍 / 变异**：全记在 `spec/compaction.md`（旋钮清单 + `G1-15` 那一条），这里只留指针——同一件事不写两份。

29. ✅ **窄终端折行收口（列表一行一条、文档悬挂缩进、行数先说清）**（2026-10-16，刀29） —— `claudecode` 的 `CommandMenu` 一行一条、`dialog.ts` 自己的成文先例（`select` 按宽裁 / `info` 只读面板不裁）、`dsh-TUI` 的悬挂缩进。刀29 前现状：刀1–刀28 的实帧全是在 **110–140 列**下量的，而 **80 列是最常见的终端宽度**——把 60/80/110/140 列 × 九个场景的真帧 dump 下来当文本读，三处毛病一读就现：① 候选表的说明**折了行**，6 条候选占 13 行、续行比条目还浅（看着像凭空多出几条命令），而 `app.ts` 的 `height` 按「一项一行」算 ⇒ 多出来的行把消息区顶出屏幕；② 帮助面板的续行同样外凸，还把 `rewind` 从词中间劈成 `/re` + `wind`；③ `/model` 面板里的失败说明印成「列模型失败：列模型失败：HTTP 404」（`llm/client.ts` 抛的已经带前缀，`models.ts` 又补了一层）。
    **三处落地**：① `text-width.ts` 新增 `wrapToWidth(text, width, indent)`（纯函数：优先在空白处断、没空白才按列硬断、续行缩进、宽字符按 `displayWidth` 不切半格；`clipToWidth` 与它成对——**裁给列表、折给文档**）；② `commands.ts` 的 `helpLines(内容宽?)` 在给定宽度时折行（续行缩进 `GUTTER*2`；不给宽度 = 原样，`/help` 落进消息区那条路不变）、`chrome.ts` 抽出 `menuRow(it, 宽, 选中)` 让候选行**恒一行一条**（超出的说明/名字在 `…` 处收尾）、`models.ts` 的失败前缀改成**幂等**；③ 三处接线：`app.ts` 的 `helpLines(内容宽)` 与 `menuView({…, 宽: 内容宽})`、`overlay-keys.ts` 的滚动上限改读**同一份折行后的行数**（`OverlayKeyDeps` 因此多一个 `内容宽`；折行提到渲染层之前，这里不跟着给宽度就会**滚不到末尾**）。
    **四条取舍**：① **折行在进窗口之前做**：`panelWindow` 的「上面/下面还有几行」按**行数**算，留给渲染层去折就会出现「状态栏说还有 3 行、屏上却不是那 3 行」——所以 `helpLines` 收宽度、`overlay-keys` 也收宽度，**同一个数**两处消费。② **列表裁、文档折**：候选表是「一眼扫过去挑一条」的东西，一行一条最省读，多出来的说明宁可截断（同一份取舍 `dialog.ts` 早已写下）；帮助是文档，裁掉尾巴等于把一句操作说明答成半句话。③ **只有纯文本这两处自研折**：markdown / 代码块 / 工具卡正文自带 ANSI，折行要在样式跨行处补重置与重开——那才是刀18 取舍一说「不值得」的那个对象，本刀不动它们（取舍一已按此收窄）。④ **失败说明的前缀幂等**，不是「把 `client.ts` 那句前缀删掉」：`tui-models` 那条路也有自己的来源（探不到时给的是第三方库/超时这类**不带前缀**的错），前缀该由**知道上下文的那一层**负责补，补之前先看有没有。
    **判据**：`tui-text-width.test.ts` 12 例 NEW（`wrapToWidth`：装得下原样 / `width<=0` 不装知道 / ★优先在空白处断（不劈词）/ ★无空白按列硬断且宽字符不切半格 / ★续行缩进且首行不带 / 断点空白不带到行首 / ★拼回去 == 原话 / ★极小宽度不打转；`helpLines(宽)`：★每行不超宽（20/40/76）/ ★续行是「页边距 + 4 列」这一档且缩进档位只许 0/2/4 / 不给宽度与「宽到没有可折」逐字相同 / 内容还是那一份）+ `tui-layout.test.ts` +5 例（`menuRow`：三段拼装 / ★说明超宽裁到 `…` / ★名字自己超宽也裁（一行一条是硬约束）/ 宽字与 emoji 按显示列且只留一个 `…` / 极窄宽不炸）+ `tui-models.test.ts` +1 例（★前缀幂等：按**出现次数**判，不按 `not.toContain`）+ 真 pty e2e 一条（**80 列**：候选块按「屏幕下沿往上数」定位 ⇒ 6 条候选**每条都以 `/` 起头**（折出来的续行当场红）、收窄成 3 条时行数跟着变；帮助面板里 `/context` 的**续行缩进 == 6**（页边距 2 + 4）而首行 == 4、面板正文缩进档位只许 2/4/6；PgDn 到底后状态栏**不再说「下面还有」**（旧行为：行数按未折的算 ⇒ 永远差几行）；`/model` 面板里 `列模型失败：` **只出现一次**）。
    **e2e 顺手补的一件工具**（写下来给下一个按行判的人）：`Tui.整屏()`——ink 每帧只写**变了的行**（刀23/刀27 因此分别用「第一帧」与「相对锚点」绕开），本刀按行号判就必须拿到**整屏**：手法是把终端尺寸 `resize(cols, rows-1)` 再 `resize(cols, rows)` ⇒ ink 认为整屏要重画（临时脚手架里量出来的）。`startTui` 同时多了 `cols` 形参（缺省仍是 110，既有那批按位置钉的判据不受影响）。
    **变异验证 3/3**（都是「把这一条拆掉，判据当场红」，每条都实跑过并已还原）：① `menuRow` 不裁（原样返回 label / describe）⇒ 折出来的行把消息区顶出去，**整帧从 34 行涨到 37 行**（先撞上「照旧占满 34 行」那条）；单把长度那条放行，「每条以 `/` 起头」当场红，报文正是那行续行——`"  压缩保留窗口（只读面板，读会话日志）"`。② `helpLines` 忽略宽度（不折）⇒ 帮助面板那一帧 **43 行**；放行长度后「续行缩进 == 6」红（拿到 **2**，正是 ink 折行的样子：续行与版心齐平、看着像多出一条命令）。③ `overlay-keys` 的 `行数` 改回 `helpLines().length`（不折）⇒ PgDn 翻到底之后状态栏仍写着「**下面还有 18 行**」（未折的 38 行 vs 折后的 56 行，差的就是够不着的那几行）。
    **顺带记一条**：这三处变异最先绊倒的判据都是「整帧照旧占满 34 行」——**折行会撑破一屏**，而「一屏几行」是刀23 那条钉底判据的分母，故「窄终端下帧长不变」本身就是一条覆盖很广的兜底判据（想省事时可以只钉它，但别只钉它：它答不了「哪儿折错了」）。

30. ✅ **消息区按宽折行 + 输入区横向开窗（续行回到栅格上、长草稿不再撑破一屏）**（2026-10-16，刀30） —— 刀29 把「折行」这件事在**列表与帮助**这两处收了口，但**消息区的正文**与**输入区**还整段交给 ink；用 80 列 × 34 行的真帧（临时脚手架逐场景 dump 当文本读）量到三处：① 长用户句的**续行落到第 2 列**（与 `❯` 同列 ⇒ 看着像新起一条没有标记的条目）；② 工具卡正文的**续行落到第 0 列**（`  │ ` 那 4 列栅格与左右页边距一起被吃掉）；③ 长草稿（输入区）折出来的第二行**把根盒撑到 39 行** ⇒ 钉在最后两行的输入区与状态栏被顶出屏幕（刀23 的钉底当场失效）。三处的同一个根因：**ink 折超宽行时只重写盒的 padding，不补正文自己的缩进**（条目 18 的取舍一早就记过这条事实，只是那两处的后果一直没人量）。
    **三处落地**：① `screen.ts` 新增两个纯助手 `折行(text, 可用)`（不折的情形**原样一行** ⇒ 不给宽度就是老行为）与 `挂标(首, 续, 正文, 宽)`（首行挂标记、续行挂 `CONTINUATION`，两者同宽 ⇒ 续行与正文列对齐），`toolPreviewLines` / `reasoningLines` / `toolLines` / `plainLines` / `起手提示` / 流式残尾六处收宽度并走它；`bodyLines(model, 主题?, 宽?)` 与 `visibleBodyLines(…, 宽?)` 把宽度传下去，`chrome.ts` 的 `bodyRows` 与 `app.ts` 的两处调用点（渲染、`PgUp/PgDn` 的滚动上限）跟着给 `内容宽`。② **输入区横向开窗**：`text-width.ts` 新增 `sliceColumns(text, 起, 宽)`（按**显示列**取一窗、宽字符不切半格），`chrome.ts` 新增 `inputWindow(line, col, 文宽)`（左沿按「光标顶到右沿就跟着挪」算，光标下那个字占两列时也算进预算），`inputView` 收 `内容宽`、每行**恒占一行**。③ **assistant 的 markdown 行不折**（明确写进注释与判据）：它的 ANSI 里带着版式（代码框竖线、表格列宽），折行要跨行补样式重置、还得重画代码框——那仍交给 ink（**这条边界刀31 已推翻**，见条目 31：ink 折出来的实况是「丢边框、续行掉回版心左沿」，不是「保住了版式」）。
    **四条取舍**：① **先折后上色**：样式包住整行时，折行的断点会把 ANSI 序列劈开（收尾在断点之后）⇒ 顺序只能是「按宽折出**纯文本**行 → 每行各自上色」，每行的 ANSI 自洽，不必引入 ANSI-aware 折行库（本仓没有 `wrap-ansi`，也不该为这一处加一个直接依赖）。② **折行必须在进窗口之前**：`visibleBodyLines` 的上下裁剪与 `scrollByLines` 的滚动上限都按**行数**算，折行留在渲染层就会出现「状态栏读数与屏上对不上、滚不到末尾」——刀29 已在 `overlay-keys` 栽过一次，这一刀把 `bodyRows` 与滚动上限两处一起改成**同一个数**。③ **输入区只能开窗、不能折**：它的行数是根盒高度的一部分（钉底的分母），折出来的第二行等于把状态栏顶出屏幕；横向开窗（`readline`/`bash`/`claude` 的提示行行为）才是这层该干的事，顺带把「草稿比屏还宽」这件事从一个布局 bug 变成一个正常功能。④ **`折行` 对「不给宽度」保持原样**：`bodyLines(m)` 的老调用方（headless 渲染、绝大多数既有单测）一个字都不变——宽度是**多加的一个入参**，不是新语义。
    **判据**：`tui-text-width.test.ts` +3 例（`sliceColumns`：从中间取 / ★宽字符跨越边界不切半格 / 窗口在文本之外给空串）+ `tui-layout.test.ts` +11 例（`消息区按宽折行` 9 例：不给宽度一行不折且逐字与旧行为相同 / ★用户长句续行以 `CONTINUATION` 起头且拼回原文一字不差 / ★工具卡正文每行都以 `CARD_RULE` 起头 / ★工具行头折完的行数与 `bodyRows` 的视口一致 / ★思维链正文每行从 `│` 起且行内 ANSI 自洽（临时把 `chalk.level` 拨到 16 色）/ ★assistant 的长代码行**不折**（**刀31 已改成折**，判据也随之改成「折了、每行仍带 `│ `」，见条目 31）/ ★残尾折行且 `▊` 留在末尾 / ★起手提示折行不把条目数折多 / 极窄宽不折也不打转；`输入区横向开窗` 5 例：短草稿左沿不动 / ★一窗正好装进可用宽 / ★光标恒在窗内 / ★宽字符光标也算进预算 / 列超出整行不炸）+ 真 pty e2e 一条（**80 列**：长用户句的续行缩进 == 4 且不挂标记、卡片正文**每一行**缩进 == 4 且拼回 `X`×200 一字不差、长草稿之后**整帧仍 34 行**且状态栏仍在最后一行、输入区窗口跟着光标挪（草稿的头让位、尾可见）、`Ctrl+U` 之后输入行只剩标记）。
    **变异验证 3/3**（每条都实跑过并已还原）：① `screen.ts` 的 `折行` 直接返回原样（消息区不折）⇒ 单测 6 条红（用户句续行、卡片每行 `CARD_RULE`、视口行数、思维链、残尾、起手提示），e2e 刀30 红在**「整帧照旧占满 34 行」拿到 36**（长句被 ink 折、帧被撑高）。② `inputView` 的 `文宽` 改成 `Infinity`（不横向开窗）⇒ e2e 红在**「长草稿不再把根盒撑高」拿到 37 行**。③ `bodyRows` 不把宽度交给 `visibleBodyLines`（视口按未折的行数算）⇒ 单测红在「折完的行数 = 屏上行数」那条（`expected 2 to be 5`：视口里只剩未折的两行内容，补出来的空行把折后的那几行挤掉了）。
    **顺带修的两处既有判据**（写下来以免下次再撞）：① 刀17e 那条「`/compact` 不是 `/clear`」原先断言屏上能找到 `❯ 第一轮`——刀30 之前那条 12000 字的巨长消息在模型里只算**一行**（靠 ink 折完再被盒裁，头部刚好贴着盒顶可见），折行之后它**真占 115 行** ⇒ 吸底（刀1）把它的头部滚出视口（这正是滚动该有的样子）。判据改成「最近那轮还在 + 巨长那条还在屏上 + 没有回到起手提示」，三条都与「压的是发给模型的历史、不是你说过的话」这个本意对齐。② 刀8 那条粘贴用例原先拿**整帧**判 `not.toContain('P2')`——临时目录的随机后缀出现过 `…-Q4RqP2`，于是它偶发红（与判据要问的事无关）；改成判**输入区**那一段（草稿本来就在那儿）。

31. ✅ **assistant markdown 按宽折行（ANSI-aware：折点收色、续行重放样式）**（2026-10-16，刀31） —— 刀30 把纯文本那几档折了，markdown 明说「交给 ink」（条目 18 取舍一 / 条目 30 落地 ③）。**80 列实帧（34 行）量出 5 处超宽，全是折坏的**：① 长段落续行**掉回版心左沿**（比条目缩进还浅，像新起一段没有标记的话）；② 列表项续行同样掉回左沿（`• ` 不在续行上）；③ **代码框的 `│ ` 在续行上消失**（框破了个口）、④ **引用的 `│ ` 同病**；⑤ 长链接被从中间劈开（`(https://…` 换行处断成一个裸 URL 尾巴）。根因还是那条（条目 18 取舍一记过的同一件事）：**ink 折超宽行时只重写盒的 padding，不补正文自己的缩进/前缀**——只是这一刀之前没人拿 markdown 的真帧量过，误以为「有版式的行折起来还是那副版式」。
    **做法**：新模块 `ansi-wrap.ts`（自研，约 150 行）：① 把一行切成**原子**（一条转义序列 = 零宽；一个字符按其 `displayWidth`，代理对按码点取、不切半格）；② 按显示列折（**优先在最后一个装得下的空白处断**，与 `wrapToWidth` 同规则）；③ 每条折出来的行**自己收色**（`\x1b[0m`）、续行**行首重放**折点处仍开着的样式（认的是 chalk + highlight.js 会产出的那几族 SGR：粗体/暗/斜体/下划线/反色/删除线 + 前景/背景，含 256 与真彩；认不出的序列原样吞吐）。`宽` 之外还有一个 `悬挂` 入参 = 续行要重复的前缀（代码框/引用的 `│ `、列表的空间缩进），它**计入可用宽**。
    **markdown 侧**（`markdown.ts`）：`AnsiRenderer` 收可选的 `宽`，**折在各块自己知道前缀的地方**——`code` 逐行折、续行挂 `│ `；`blockquote` 先渲再逐行 `折(边框 + l, 边框)`；`list` 在**拼上前缀之后**折（悬挂 = 前缀宽的缩进，`10. ` 是 4 列不是 2 列）；`paragraph` / `heading` / `hr` / `table` 折到宽（无悬挂）；`renderMarkdownToAnsi(content, 主题?, 宽?)`。`screen.ts` 的 `assistantLines(e, 主题, 宽?)` 把 `宽 - displayWidth(CONTINUATION)` 交给 markdown（切行时每行会补 `● `/`CONTINUATION` 两列——折行必须发生在拼标记**之前**，同刀30 那条），`renderMd` 的 memo 键加上宽（同一段文本在 80 列与 100 列下是**两份不同的 ANSI**，不进键就会把上一档宽的折行结果端到别处）。
    **四条取舍**：① **自研而不是引入 `wrap-ansi`**：本仓没有它，也不为这一处加直接依赖；而且这里要的两件事它没有——**悬挂前缀**（续行自己补齐 `│ `）与**首行前缀不算断点**（`• ` 后面一长串没空格的正文，要是把前缀里那个空格当断点，首行会只剩一个孤零零的 `•`）。② **折在渲染器里，而不是折渲染完的 ANSI 串**：折行要知道「这一行有没有前缀、前缀多宽」，只有 `code` / `blockquote` / `list` 自己知道；在整段 ANSI 上折就得从文本里反推版式。③ **`宽` 一律是可选入参、缺省 = 不折**：`renderMarkdownToAnsi(text)` / `bodyLines(m)` 的老调用方（headless 渲染、绝大多数既有单测）**逐字不变**。④ **删掉「临时收窄再渲染」那一层**（`AnsiRenderer#宽` 一度做成渲染期可变的收窄栈，为的是让叶子层（`paragraph`）先按「扣掉块级前缀」的宽折一次）：变异验证时发现把它改成 no-op **一条判据都不红**——因为块级折行对「按同一可用宽切」是**幂等/规范化**的（先按 74 切再按 72 切 == 直接按 72 切），内层那一遍不可观察 ⇒ 按「不被观察的机制不该存在」删掉，`#宽` 回到 `readonly`。
    **判据**：`tui-ansi-wrap.test.ts`（新文件，8 例）——装得下就原样一行（含 `宽 = 0`）/ **不带 ANSI 时与 `wrapToWidth` 逐字相同**（`宽 = 4/7/13`）/ ★折点在染色中间：首行自己收色、续行重放当前色 / ★悬挂前缀计入宽且**前缀里的空格不算断点** / ★宽字符不切半格、256 色与真彩不会记错族 / ★嵌套样式（粗体里套色）续行重放的是折点处**还开着的那一套** / 极小宽（连一个字符都放不下）与悬挂前缀自己就装不下 ⇒ 不折。`tui.test.ts` +6 例（新 describe `TUI markdown 按宽折行`）：不给宽一行不折 / ★代码框续行每行补 `│ ` 且拼回一字不差 / ★引用同理 / ★列表续行缩进 == 前缀的显示宽（`• ` 两列、`10. ` 四列）/ ★长段落与长链接也折 / ★折行不劈样式（临时 `chalk.level = 1`：每行的边框都带着它自己的色、序列**成对**）。`tui-layout.test.ts` 把刀30 那条「assistant 长行不折」的边界判据改成「**折了**、每行仍以 `│ ` 起、拼回 `x`×200 一字不差」。真 pty e2e 一条（**80 列**，mock 新增 `md` mode：长段落 + 150 个 X 的代码行）：段落续行缩进 == 4（首行 `●` 缩进 2）、代码框**每一行**都以 `  │ ` 起、拼回去掉空白后与原文相同、**整帧仍 34 行**（折行不许把钉底的输入区顶出屏幕）。
    **变异验证 3/3 + 1 条「未杀 ⇒ 删掉那层」**（每条都实跑过并已还原）：① 去掉续行的样式重放（`行.push(前 + 重放(开) + …)` → 去掉 `重放(开)`）⇒ 单测 2 条红（折点在染色中间 / 真彩重放）。② 断点判断回到「任何空格都算」（去掉 `!首行 || 宽用 > 前缀宽`）⇒ 单测 2 条红（★前缀里的空格不算断点 / markdown 列表续行缩进）。③ `code` 的折行不传悬挂（续行不补 `│ `）⇒ 单测 2 条红（新 describe 的代码框 / `tui-layout` 的边界判据）。④ `收窄` 改成 no-op ⇒ **全绿**（见取舍 ④：那层不可观察）⇒ 删掉，并重跑全量确认删除后判据一条不少地绿。
    **顺带记三条**（首版实现里踩的，全部由单测当场现形）：① `切点` 的语义必须与 `wrapToWidth` 对齐——它是「最后一个**装得下**的空白**之后**」，不是「能吃多少吃多少」（写错过一次：`aaa bbb ccc` 宽 7 折出 `aaa bbb` 而不是 `aaa`）；② 样式表**只能有一套口径**（首版一边在扫描时 `作用`、一边在断点处用 `slice` 重算，两套打架 ⇒ 悬挂用例里正文被**重复输出**）；③ 「宽比最窄的字符还小」要有前置判断（否则走进「硬吃一个」分支、`'中文'` 宽 1 会折成一行一个字）。

32. ✅ **代码框补右边框（四边闭合、框宽按块内最长行）**（2026-10-16，刀32） —— 刀18 起代码块画的是**左边**框（`┌ ts` / `│ 代码` / `└─`），当时的理由写在注释里：**右边缘要在渲染时才知道内容宽**，而那个模块是纯函数 + 按文本 memo 的（宽度进不了缓存键），硬画一条固定长度的右边框反而会在窄终端里折行。**刀31 把宽度变成了渲染器的已知入参、也进了 memo 键，这条理由不再成立**；实帧里半个框读起来像引文——`│ ` 一路下来没有收口，代码块与引文/列表的长相分不开（同一个 `│ ` 字形三处都在用，只有闭合的框能把「这是一整块代码」圈出来）。
    **落地**（`markdown.ts` 的 `code`）：给了宽就四边闭合——**折行先给右边框留 2 列**（`│ ` 与 ` │` 各 2 列 ⇒ 正文可用宽 `宽 - 4`），`内宽 = max(2, min(宽 - 2, 本块最长折后行))`；上边 `┌ <语言> ` + 补 `─` + `┐`、下边 `└` + `─` × `内宽` + `┘`、体行补空格到 `内宽` 再接 ` │`。头部/尾部的补齐量走 `displayWidth`（`┌ ts ` 是 5 列、`┌` 是 1 列、语言名带中文也不歪）。
    **四条取舍**：① **框宽按本块最长行、不拉满终端**：短代码块拖一条到屏幕右沿的长尾巴很难看；而且「框只由块内决定」这件事让同一段代码在宽终端下的长相保持稳定（只有真超宽时才拉到可用宽）。② **不给宽 ⇒ 老外观（只有左边框、不折）**：右边框的宽度要**按可用宽裁**，只有终端那一侧知道可用宽；纯函数调用方（单测、无终端上下文的渲染）继续逐字不变——这条「可选入参、缺省老行为」的边界在刀31 已经救过一次，这里继续守。③ **折行与右框的账要先算**：先折到 `宽` 再补右框就会超出 2 列（这条由变异 ③ 当场钉住）。④ **不用 `len` 而用 `displayWidth`**：头部补齐量、框宽、补空格三处都按显示列算，否则中文代码行的右边缘会歪（判据 ③ 钉住）。
    **判据**：`tui.test.ts` 新 describe `TUI markdown 代码框补右边框` 4 例——★四边闭合（上下边补 `─`、体行以 ` │` 结尾、**框的每一行一样宽**、且框宽按最长体行而不是可用宽 60）/ ★长行折行后拉到可用宽且短行补空格（每行都 40 列）/ ★宽度记账走显示列（`中文` ⇒ 框宽 8 而不是 6；空行也在框里）/ 不给宽 ⇒ 老外观逐字不变（`toBe('┌ ts\n│ const a = 1\n│ let bb = 22\n└─')`）。两处既有判据跟着改（都是「拼回原文」那条现在要先剥掉右框）：`tui-layout.test.ts` 的刀30 边界判据与 e2e 刀31 的拼回；e2e 刀31 另加两条真帧断言（**每一行都以 ` │` 结尾**、**框行等宽**）。
    **变异验证 3/3**（每条都实跑过并已还原）：① 体行不拼右边框 ⇒ 单测 5 条红（刀32 三条 + 刀31 的代码框 + `tui-layout` 的边界判据）。② `内宽` 忘了封顶、直接对全部行宽取 `min`（首版真写错的形态：框宽变成**最短**行宽 ⇒ 长行捅出框外、各行不等宽）⇒ 单测 2 条红。③ 折行不留那 2 列（`宽 - 2` → `宽`）⇒ 单测 3 条红（长行折满宽 + 右框 ⇒ 超出可用宽）。

33. ✅ **表格按列宽折行（超宽时列对齐不许散）**（2026-10-16，刀33） —— 首版把整行交给 `折`（刀31 的 ANSI-aware 折行、无悬挂）。**真帧与单测 dump 量到的是同一件事：一折就散架**——`│ 状态` 被单独折到下一行、行与行之间错位，一张三列表读起来像几行散句。表格靠**列对齐**扫读，列一散就不成表；而「表格超宽」在日常输出里很常见（说明列一长就超）。
    **落地**（`markdown.ts` 的 `table`）：① 算每列的**理想宽**（该列所有单元格与表头的最大显示宽）；② 装得下就按理想宽排（刀23 的规矩不变）；③ 装不下就 `分列宽(理想, 可用)` 给每列分宽、**在单元格内折**（复用刀31 的 `wrapAnsiToWidth` ⇒ 单元格里的行内代码/粗体不会被劈开）；④ 行内多行**按列补齐后逐行输出**——每行都还是完整的 `a │ b │ c`，竖线逐行对齐；⑤ 末列这一行没内容时**连它前面那条分隔符一起省掉**（否则行尾悬空一根 `│`，像表格被截断）。
    **三条取舍**：① **折，不裁**：刀29 定的是「列表裁、文档折」，表格属于「一行一条地扫」那一族，但**单元格不是条目**——裁掉的是文件路径/说明，用户看不到就真没了；折行只是把这一行变高。② **分宽用水填法**（从最窄的列开始：装得下就按需给，装不下按「剩余宽 ÷ 剩余列数」均分），不用等比缩放（会把本来就装得下的窄列也削掉），也不用平均水位（`可用 ÷ 列数` 会把窄列省下的空间白扔——实测 100 列 3 列表只用到 59/94 列；水填给到 `24 │ 66 │ 4`，满行正好 100）。③ **列多到每列连 3 列都给不出 ⇒ 退回整行折**：那种表缩出来只是一列列竖排的碎字，不如保住原样的整行折（`最窄列宽 = 3`）。
    **判据**：`tui.test.ts` 新 describe `TUI 表格按列宽折行` 7 例——装得下 ⇒ 不折不缩（每行段宽 `[24, 72, 4]`）/ ★超宽 ⇒ 每行不超宽、每行仍是完整的行、同列等宽、末列为空的续行**不许留悬空竖线** / ★折行不丢字（按列拼回原文，折点吃掉的空格除外）/ ★窄列省下的空间要还回去（满行 ≥ 可用宽 − 列数）/ 列多到缩不动 ⇒ 退回整行折（第一列的竖线位置 > 3，没被压成 1~2 列）/ 不给宽 ⇒ 与「装得下」逐字一致 / ★单元格里的行内代码（带色）也按列对齐、折行不劈样式。真 pty e2e 一条（**80 列**，mock 新增 `table` mode）：表行缩进 4（首行 `●` 缩进 2）、每行不超版心、**竖线逐行落在同一列**、按列拼回 `名称甲乙` / `说明MARK33…` / `状态待办完成` 一字不丢、整帧仍 34 行。
    **变异验证 5/5**（每条都实跑并已还原）：① 永不缩列（`分 = 理想`）⇒ 单测 3 条红。② 分宽退回平均水位的那版实现 ⇒ 单测 2 条红（★空间不浪费 + 超宽用例的同列等宽）。③ 单元格不折（`折过 = [c]`）⇒ 单测 3 条红。④ 末列空时照旧拼分隔符（悬空 `│`）⇒ 单测 2 条红。⑤ 去掉 `最窄列宽` 守卫 ⇒ 单测 1 条红（第一列被压到 2 列宽）。
    **顺带记两条**：① 变异 ⑤ 第一版**没杀掉**——当时用 6 列 × 宽 20 的用例，删守卫后每列分到 0 宽 ⇒ 单元格不折、整行被外层 `折` 兜住，与「退回」的结果**看起来一样**；换成「10 列 × 每列 6 列宽 × 宽 40」才把两者分开（硬缩会把 `abcdef` 压成竖排碎字 ⇒ 第一列竖线位置从 7 掉到 2）。**判据要挑「两种行为结果不同」的输入**，不然变异白跑。② 既有的 `table` 单测（「列宽只由本表决定」）不用改：它不传宽 ⇒ 走理想宽那条路，逐字未变。

34. ✅ **表格分隔线与列对齐（`:---:` / `---:`）**（2026-10-16，刀34） —— 刀33 把超宽表格的列对齐保住了，但表格还缺两样：① **表头与数据行之间没有任何横线**（只有表头加粗），行一多就看不出表头到哪儿结束；② markdown 的列对齐标记（`---:` / `:---:`）**完全被忽略**——数字列该靠右、状态列该居中，却一律左对齐。
    **落地**（`markdown.ts` 的 `table`）：① 表头下面插一条 `─┼─` 分隔线（横线按列宽重复、`┼` 正对 `│`，两者都占 3 列 ⇒ 天然对齐），缩得动与退回整行折两条路径都插；② 新增 `补(文, 列, 宽, 末)`：`null`/`left` 补右、`right` 补左、`center` 两边分（多出来的那一格给右边）；**末列不补**（行尾空格看不见却要多字节），除非它声明了 `right`/`center`——表格没有右边框，末列不补就永远看不出「靠右」。
    **两条取舍**：① **分隔线用 `─┼─` 而不是一圈外框**（`├───┼───┤`）：本仓表格一直是无竖框风格（` │ ` 连列），加外框会与代码框（`┌ ┐ └ ┘`）撞脸——代码是「一块被圈起来的东西」，表格是「一行一条地对齐」，两者的边界感本来就该不同。② **末列的 `right`/`center` 补尾空格**：这与「末列不补」看似打架，但补的是**声明了对齐**的那列，补它只为让内容位置正确；`renderMarkdownToAnsi` 最后的 `.trim()` 吃的是**整个输出串**的尾部，所以表格最后一行会短几列（内容位置仍对），判据据此不判「末行等宽」。
    **判据**：`tui.test.ts` 新 describe `TUI 表格分隔线与列对齐` 5 例——★表头下一条分隔线且 `┼` 与 `│` **同列**、整块一样宽 / ★`---:` 顶到段尾（补齐在左）、`:---:` 两边空格差 ≤ 1 / ★末列声明 `---:` 也补齐（每行一样宽、内容顶到段尾）/ 不给宽也画线（与「装得下」逐字一致）/ 超宽折行时分隔线跟着缩、不超可用宽。刀33 的既有判据两处适配（表头下多了一行 ⇒ 「四行」；量列宽的循环跳过含 `┼` 的行）；e2e 刀33 那条跟着改（收集表行时跳过分隔线，另加两条真帧断言：**分隔线存在**、`┼` 的列位置 == 表头 `│` 的列位置）。
    **变异验证 4/4**（每条都实跑并已还原）：① 不画分隔线 ⇒ 单测 2 条红。② 忽略 `token.align`（一律左对齐）⇒ 单测 2 条红。③ 末列一律不补 ⇒ 单测 1 条红。④ 分隔线用 `┼` 直接连接（少了两侧各 1 列横线）⇒ 单测 2 条红（`┼` 与 `│` 不在同一列）。

35. ✅ **正文避头尾（行首不出现标点、行尾不挂开括号）**（2026-10-16，刀35） —— 量刀34 的实况时撞见的：一段中文在 40 列下折成 `│ 引用一句话，看看引文和代码框会不会撞脸` + `│ 。`——**句号独占一行**。`wrapToWidth` / `wrapAnsiToWidth` 都只按列硬断，而中文没有空白可断 ⇒ 断点**正好落在标点上**：行首冒出 `，`/`。`，行尾孤零零挂一个 `（`。每一行都不超宽，但整段读起来就是「机器折的」。
    **落地**：`text-width.ts` 新增两张表（`避头点` = 行首禁则：`、。，：；？！）］｝』」…%` 一族；`避尾点` = 行尾禁则：`（［｛『「` 一族）与纯函数 `退回禁则(字, 断, 下界)`；`wrapToWidth` 与 `wrapAnsiToWidth` **都**过它——两条实现必须同规则，否则刀31 那条「同一段文本两边结果逐字相同」的判据立刻会响。ANSI 那条要先把「原子下标」换算成「可见序号」（转义序列不占列、也不当断点），退完再换回原子下标。
    **两条取舍**：① **往回退（追い出し）而不是把标点硬塞进上一行（追い込み）**：塞进去就是超宽，终端会自己再折一次、把整行版式打乱（刀29/31 的教训）；往回退只让上一行少一个字、下一行多一个字，两边都还在宽里。② **`下界 + 1` 硬守卫**：一行至少留一个字——退到空就是原地打转（变异实测：去掉这条守卫，`'。。'` 宽 3 直接死循环）。
    **判据**：`tui-text-width.test.ts` 新 describe `避头尾` 4 例——★断点落在逗号上退回一个字（旧实况是下一行以 `，` 开头）、★行尾不挂 `（`、★连续标点连着退（`」` / `……`）且退无可退时宁可让标点当行首也不打转、★标点密集的中文在 5 个宽度下仍每行不超宽、拼回原话、续行不以标点开头；`tui-ansi-wrap.test.ts` +1 例（带色 + `│ ` 悬挂下退一个字、每行自己闭色、拼回一字不差）；`tui.test.ts` 新 describe `TUI markdown 避头尾` 2 例（段落 / 列表在版式层也成立，续行仍从正文列起）。
    **变异验证 4/5 红 + 1 死循环**（每条都实跑并已还原）：① `wrapToWidth` 不调 `退回禁则` ⇒ 4 条红。② 只留避头点、删避尾点 ⇒ 1 条红。③ 循环条件改成 `i > 下界`（允许退到空）⇒ **死循环**（vitest 超时；守卫因此不可删，写在这里当证据）。④ ANSI 那条不调 `退回禁则` ⇒ 2 条红（含 markdown 层那条）。⑤ `避头点` 里去掉 `」` ⇒ 1 条红（连续标点那条）。
    **顺带发现（下一刀的入口）**：`blockquote` 是**折两次**——内层 `paragraph` 先按全宽折一次，外层再加 `│ ` 折第二次，于是引用块折出一串残行（12 列下实测 `│ 话，` / `│ 不` / `│ 会撞脸吧。`）。`折` 的注释原本写着「先折后折结果一样（幂等）」——**只有宽度不变时才幂等**，中间插进了 2 列前缀就不成立了。列表因为 tight list 的 item 走 `text` 而不是 `paragraph`，侥幸没暴露（loose list 同样会中招）。

36. ✅ **块级前缀先在折行里扣掉（引用块 / loose list 不再折出残行）**（2026-10-16，刀36） —— 刀35 量避头尾时撞见的：引用块在 12 列下折成 `│ 话，` / `│ 不` / `│ 会撞脸吧。`——**每行都只剩两三个字**。根因是**折两次**：`blockquote` 先让内层 `paragraph` 按**全宽**折一遍，外层再加 `│ ` 折第二遍；内层的行已经吃满全宽，加 2 列前缀就超，外层只能把每行再断一次。`折` 的旧注释写着「折行对按 X 列切是幂等的，先折后折结果一样」——**只有宽度不变时才幂等**，中间插进 2 列前缀就不成立（这条旧结论还据此删过一层「临时收窄再渲染」的机制，本轮一并更正）。
    **落地**：`markdown.ts` 新增私有方法 `#窄渲(tokens, 前缀)`——用 `new Parser({ renderer: new AnsiRenderer(主题, 宽 - 前缀宽) })` 渲那一段块级 token，于是**内层折行时前缀那几列就已经不在可用宽里**。三处接上：`blockquote`（前缀 `│ `）、`list` 的每个 item（前缀 `• ` / `10. `，有序列表按 `启动号 + i` 逐项算宽）、以及它们嵌套时自动级联（引用里的列表拿到的是「宽 − 2 − 2」）。原 `listitem` override 随之删除——它只被我们自己的 `list` 调过，而 `list` 现在走 `#窄渲`（tight list 的 item 是 `text` token、本来不折，这条改动对它们逐字无影响）。
    **两条取舍**：① **不改 `#宽`、也不搞「临时收窄 → 还原」**：`#宽` 是构造时定死的一份渲染配置（也是 memo 键的一部分），中途改它就是给纯函数塞可变状态；另起一个窄渲染器更直白。② **外层的 `折` 保留当兜底**：内层仍有折不动的东西（比可用宽还长的不可断 token），交给外层那道断；折得动时它已经是空操作。
    **判据**：`tui.test.ts` 新 describe `TUI 引用块与列表：块级前缀先扣宽` 4 例——★引用块四行、每行都是满的（旧实况六行残行；并逐行量「除末行外不得比「宽 − 前缀宽」窄」）、★引用块里的嵌套列表也扣宽（`│ • 甲乙丙丁` / `│   戊己庚辛`）、★loose list 的 item 正文按「14 − 2」折、★不给宽 ⇒ 引用/列表逐字不变。刀31 的既有引用/列表判据一条没改就全绿（说明新路径对「装得下的行」逐字一致）。
    **变异验证 3/3**（每条都实跑并已还原）：① `blockquote` 退回 `this.parser.parse(tokens)` ⇒ 2 条红（引用 + 嵌套）。② `list` 退回 `this.parser.parse(item.tokens)` ⇒ 1 条红（loose list）。③ 不给宽时也硬扣（`?? 20`）⇒ 1 条红（「逐字不变」）。

37. ✅ **块级元素的视觉分层（标题三档 / 分隔线画满 / 任务项一个记号）**（2026-10-16，刀37） —— 把一份两级的真实回答渲出来扫了一眼，三处「不影响能读、但看着像半成品」的地方：① `#` 与 `##` **长得一模一样**（都是「粗体 + 下划线」），两级标题视觉同权等于没有层级；② `---` 是**固定 20 个 `─`**——76 列的版心里短得像打错了一个字，而且与「按内容宽算」的表格分隔线、代码框成了三种口径；③ 任务项顶着 **`• [x] 甲`** 两个记号，像笔误。
    **落地**（都在 `markdown.ts`）：① `heading` 按 `depth` 分三档——`#` = 强调色 + 粗体 + 下划线、`##` = 强调色 + 粗体、`###` 及更深 = 次要色 + 粗体；② `hr` 按**可用宽**画满（不知道宽的纯函数调用方仍维持 20，逐字不变）；③ `list` 认出 `item.task` 后**不再挂 `• `**，记号交给 `checkbox` 的 `[x] `/`[ ] `，续行缩进按它的 4 列对齐。
    **两条取舍**：① **不发明新记号**（不给标题加 `▍`、不给任务项换成 `☑`）：终端字体对 `☑`/`▍` 的宽度与字重不统一，而「颜色 + 粗体 + 下划线」这三样是 chalk 已经保证过的，改这三样不引入新的跨终端风险。② **`hr` 画满而不是按内容**：分隔线是**分节**的信号（不是某段的装饰），画满才对得上「分节」这件事；表格分隔线与代码框是「包住一段内容」的，按内容宽才对——三种口径各自有理由，不是不统一。
    **判据**：`tui.test.ts` 新 describe `TUI 块级元素的视觉分层` 4 例——★分隔线在 40/76 列下与可用宽等长（不给宽仍 20）、★任务项只有 `[x]`/`[ ]` 一个记号（普通项仍是 `• `）、★任务项续行缩进 4 列且不超宽、★三级标题三种外观（一级含下划线 `\u001b[4m`、二级不含、三级的序列与二级不同 ⇒ 换了色系而不是只少一条下划线）。
    **变异验证 3/3**（每条都实跑并已还原）：① `hr` 退回固定 20 ⇒ 1 条红。② `item.task` 一律当非任务（挂回 `• `）⇒ 2 条红。③ 标题退回「`depth <= 2` 都加下划线」⇒ 1 条红。

38. ✅ **链接只印一次、图片不再印记号**（2026-10-16，刀38） —— 两处记号处理：① 「文本就是地址」的链接（autolink `<https://…>`、`[url](url)`、`[src/x.ts](src/x.ts)`）把同一串 URL **印两遍**，第二遍还常把段落挤出一行孤零零的 `(https://…)`；② 图片原样印 `![alt](url)`——`#`、``` ``` ``、`|` 那些记号都不印（刀2 的老规矩），图片不该例外。
    **落地**（`markdown.ts` 的 `link` / `image`）：① `link` 里当 `文本 === href`（或 `=== unescapeHtml(href)`，marked 会对地址做转义）时**只画文本**，样式照旧（链接色 + 下划线）；② `image` 画成 `[图] alt (地址)`（没有 alt 就 `[图] (地址)`，不留双空格）。
    **两条取舍**：① **地址不裁不省**——终端里链接不可点，唯一的用处是复制，掐尾等于把可复制的东西弄坏；超长地址靠折行硬断（断点无损），「为了折行好看去截 URL」是拿信息换观感。② **`[图]` 而不是 `🖼`/`☑`**：BMP 里的方块字比 emoji 稳（emoji 的宽度在 string-width 与终端里不一定一致，见刀29 的账），而 `[图]` 与 `[x]` 同一套方括号语言。
    **判据**：`tui.test.ts` 新 describe `TUI 链接与图片` 5 例——★autolink 与 `[url](url)` 两种写法都只出现一次地址、且仍带下划线（临时拨 `chalk.level`）、★相对路径同文链接只印一次（实帧里最常见的形态）、★文本与地址不同仍补 ` (地址)`（信息不丢）、★超长地址折行后**一字不少**、★图片画成 `[图] alt (地址)`、无 alt 时不出现双空格。
    **变异验证 3/3**（每条都实跑并已还原）：① 去掉「文本即地址」那条判断 ⇒ 2 条红。② 图片退回 `![alt](url)` ⇒ 1 条红。③ 地址超 40 列就截断加 `…` ⇒ 1 条红（「一字不少」那条）。

39. ✅ **断点只避开 ASCII 词**（2026-10-16，刀39） —— 真帧取证（打印版 `/help` 落进消息区那一段）看到同一段文字的续行**参差到没法解释**：`12 "    ↑ / ↓  —"` 后面跟着 `76 "      编辑区内走光标；…"`。根因在断点规则本身：旧规则「退到**最后一个装得下的空白**」是英文排版的做法，而中文句子里夹的那一两个空格往往在第 8–12 列，按列能折到第 74 列——退回去等于**白扔 62 列**，剩下的列全被挤成参差的续行。中文任意字间都能断（禁则另有一层，刀35），真正不能拆的只有 **ASCII 词**（`rewind`、`Ctrl+A`）。
    **落地**：`text-width.ts` 新增导出 `是词字(ch)`（`' ' < ch <= '~'`）；`wrapToWidth` 的软断条件从「这一行有空白」改成 `切点 > 0 && 劈开词 && …`，`劈开词 = 是词字(字[j]) && 是词字(字[j-1])`（按列断的那个缝两边都是词字 ⇒ 会劈开一个词）；`ansi-wrap.ts` 的 `候选` 同一条规则（`到尾 ? 末尾 : 切点 > 0 && 劈开词 ? 切点 : j`），两处逐字同源。
    **三条取舍**：① **不问「有没有空白」，问「会不会劈开词」**：中文里那个空格是**排版噪声**（`↑ / ↓  —  编辑区内…` 的 `—` 后面那两个空格），把它当断点等于把英文规则套到中文上。② **该退时仍退到最后一个装得下的空白**（有可能退很远：`Ctrl+A` 跨在断点上、而最近的空白在第 34 列）——「宁可这行短、也不把词拆开」这条老规则**没动**，它现在只在真会劈词时起作用。③ **判词看 ASCII，不看「宽度 1 列」**：`—`、`↑`、`·` 在 `string-width` 里也是 1 列，但它们不是词——中文正文里夹一个 `—` 时若按「窄字符=词」处理，断点又会退到很早的空白上。
    **判据**：`tui-text-width.test.ts` 新 describe `断点只避开 ASCII 词` 4 例——★中文长串 40 列首行**用满**（旧实况 `[↑ / ↓  —](8 列)` + `[编辑区内…不要停](36 列)`）、★中文夹一个空格按列断到 12 列（旧实况首行只有 `甲乙`）、★ASCII 词照旧不许劈开（`缓存靠 hash 算`@8 ⇒ `hash` 整词下来；`aaabbb ccc`@4 退无可退才硬断）、★两段混合文本 × 4 个宽度都不超宽、不丢字；`tui-ansi-wrap.test.ts` 另加 ★同一段中文的 ANSI 版与纯文本版**逐行相同**（引用块/代码框走的是这一层，规则漂开就会「正文折 40 列、引用里折 8 列」）。原 `★ 折点落在染色中间` 的期望按新规则更新（`aaa bbb` + `ccc`：断点正好落在空格上不算劈词，退回去白扔 4 列）。
    **变异验证 3/3**（每条都实跑并已还原）：① 把 `劈开词` 从软断条件里去掉（退回旧规则）⇒ 2 条红。② `是词字` 恒 `false` ⇒ 2 条红（含刀29 那条 `rewind` 不许拆）。③ 只改 `wrapToWidth`、把 `ansi-wrap` 留在旧规则 ⇒ 3 条红（含「同一份规则」「逐行相同」两条同源判据）。
    **这刀没动的**：打印版 `/help` 的**双重折行**（`helpLines(76)` 先折一次、`plainLines` 再按 74 折一次，续行缩进因此比条目浅 2 列）是另一件事，单独一刀。

40. ✅ **劈开词时退到「词头」，不是退到上一个空白**（2026-10-16，刀40） —— 刀39 把「有没有空白」换成了「会不会劈开 ASCII 词」，但**退到哪里**还是老规矩：本行最后一个装得下的空白。中文句子里那个空白可能远在几十列之前，于是同一条实帧变成 `[↑ / ↓  —](14 列)` + `[…/stat](72 列)` + `[us）里移动候选]`——白扔 60 列，**还把 `/status` 切成 `/stat` + `us`**（刀39 只保证「缝两边都是词字才算劈词」，而这一刀恰好断在词中间）。
    **落地**：两处的断点都改成「退到这个**词的头**」。`wrapToWidth` 从断点往回扫 `是词字` 到词头（`词头 > i` 才用，否则按列硬断）；`wrapAnsiToWidth` 在**可见字**上扫同一条规则、再经 `可见下标` 映射回原子下标（转义序列不参与断点）。顺带把两处的 `切点`（最后一个空白的下标）整个删了——规则只剩一条，少一个可以漂开的口径。
    **三条取舍**：① **词头恒在上一个空白之后** ⇒ 新断点只会让行**更满**，不会更空（这条保证了这一刀不会在任何输入上回退）；② **退无可退就按列硬断**（词头正好在本行开头、整行就是一个长词）——必须有进展，否则死循环；③ **仍然不许拆词**（URL / 路径 / 标识符）：那是刀29 立的老规矩，这一刀只换「退到哪」，不换「退不退」。
    **判据**：`tui-text-width.test.ts` 新 describe `劈开词时退到词头` 3 例——★实帧那条在 74 列下首行 **≥70 列**且 `/theme` 整词下来（旧实况 14 列 + `/stat`/`us`）、★40 列下三行逐字对齐（两处断点都是整词边界）、★整行一个长词（`'a'×20`@6）按列硬断且有进展；`tui-ansi-wrap.test.ts` 另加 ★同一条实帧带 `│ ` 悬挂时逐行（首行 73 列、`/status` 不被切）。
    **变异验证 3/3**（每条都实跑并已还原）：① 断点退到词头**前一个字**（多退一格）⇒ 2 条红。② 去掉词头回退（按列硬断）⇒ 4 条红（含刀29 `rewind`、刀39 ASCII 词两条）。③ 只改 `wrapToWidth`、`ansi-wrap` 留在旧断点 ⇒ 1 条红。

41. ✅ **打印版 `/help` 在来源处折行（续行缩进到条目下一格）**（2026-10-16，刀41） —— 真帧取证：`/help` 落进消息区后，条目行缩进 6 列、**续行只有 4 列**——比条目还浅，读起来像凭空多出来几条命令。根因是宽度给了两遍、第二遍不知道第一遍做过什么：`app.ts` 里 `pushSystem(m, helpLines().join('\n'))` **不带宽**（`helpLines` 于是原样吐整行），消息区 `plainLines` 再按「内容宽 - 标记宽」折一次，续行只挂 `CONTINUATION`（2 列）——而 `?` 面板那条路早在来源处按 `GUTTER * 2` 折过（刀29）。
    **落地**：`app.ts` 的 `case 'help'` 改成 `helpLines(内容宽 - displayWidth(mark(GLYPH.system)))`——把消息区那道折行**提前到来源处**、并按条目规矩挂 4 列悬挂缩进；宽度精确到「内容宽 - 标记宽」，所以渲染层那道折行成了空操作（不再有第二次断点决策）。顺带把 `helpLines` 的文档注释改准（两条路都带宽，只是宽度不同）。
    **两条取舍**：① **宽度算准，而不是让渲染层「别再折」**：渲染层不知道这一行来自哪里，给它一个宽度准确、已折好的文本，比加一个「这行已经折过了」的例外开关更省事，也不会在 resize 后失配。② **不改 `plainLines` 的折行**：它对用户长句、粘贴的多行原文都是对的（刀30 的判据在那儿），错的是**调用方给了一段没折过的文档**。
    **判据**：`tui-interactive-e2e.test.ts` 新用例（真 pty，30×76）——★`/help` 落屏后条目行缩进 6、**续行 8**（旧实况 4）、★整屏没有「比条目浅又比版心深」的正文行（4 列只留给 `命令：`/`键位：` 段标题）。用 `整屏()` 逐行读，不用 `screen()`：末帧只重画变过的行，缩进会被前一次绘制的残留带偏。
    **变异验证 3/3**（每条都实跑并已还原）：① 退回 `helpLines()`（不带宽）⇒ 1 条红（续行实测 4，断言要 8）。② 宽度不扣标记宽（`helpLines(内容宽)`）⇒ 1 条红（74 + `· ` 又被折一次，续行位置变了）。③ 悬挂缩进从 `GUTTER * 2` 退回 `GUTTER` ⇒ 1 条红（续行 6、与条目平齐）。

42. ✅ **只读面板在来源处折行（续行缩进到值列）+ 比一行还长的词按「软分隔」断**（2026-10-16，刀42） —— 真帧取证（80×24，`/status`）：`日志` 那条 100 列路径的续行落到框的最左边（`│ daluo-tui-e2e-…`），与上面那行 `日志  /private/…` 完全对不上，看着像框里多了一条无主的路。根因是刀16 的取舍「`info` 面板不裁也不折、交给 ink」（裁掉尾巴等于把路径答成半句话）——ink 按**盒宽**折、续行只重写盒的 padding，不补正文缩进（同刀29 在消息区踩过的那个坑）。同一刀顺手坐实第二件事：刀40 的「整词挪下一行」对**长过一整行**的词（路径、URL、hash）会把首行扔到只剩 `日志`、末行剩一个字符——保词的代价比劈词还难看。
    **落地**：① `dialog.ts` 的 `dialogRows` 抽一个 `落(文本, 悬挂)` 助手——`info` 走 `wrapToWidth(文本, 宽, 悬挂)`（候选条目悬挂到**值列** `2 + 列宽`），`select` 仍 `clipToWidth`（折行会把「一行一项 + 三列对齐」一起毁掉）；② `text-width.ts` 新增 `退到软分隔(字, 断, 下界, 可用)`：词长过一行时从断点往回找**最后一个软分隔之后**，分两级——先找**路径段边界**（`/` `\`），没有再退而求其次（`-_.?&=~#:+,`）；③ `wrapToWidth` 的断点改成「**词宽 ≤ 可用**才整块挪，否则退软分隔」，`wrapAnsiToWidth` 在**可见字**上逐字同源实现（转义序列不参与断点）。
    **三条取舍**：① **两级软分隔，`/` 优先是有意的**：只找 `-_.?&=~#:+,` 时同一条真帧断成 `…4834.` + `jsonl`（末行五个字符，比硬断还难看）；先找 `/` 得到 `…/sessions/` + `s-….jsonl`，两截各自都是完整的东西。② **软分隔带两条守卫**：退到「本行连一半都用不上」的位置就当没找到（为一个分隔符扔半行不值）、退不过下界（一行至少留一个字，否则原地打转）。③ **软分隔是「有意挑的」断点，不再交给避头尾推翻**（这一刀改出来的真 bug）：路径里 `/` 后面紧跟 `.` 很常见，`避头点` 里正好有 `.`，于是刚挑好的段边界又被 `退回禁则` 退了一格、断回 `/` 前面——`…daluo-tui-e2e-x` + `/.daluo/…`。所以软分隔生效时**跳过**禁则（`软断` 标记）；中文正文那条路照旧走禁则。
    **判据**：`tui-text-width.test.ts` 新 describe `长词的断点：软分隔` 4 例（★路径断在 `/` 之后、末行不是孤零零的 `jsonl`；★24/30/40/56 四个宽度都不超宽、且断点后每行用量 > 宽/2；★词装得下就整块挪（`说明见 src/tui/text-width.ts`@24 ⇒ `说明见` + 整条路径）；★纯长串 `'x'×60`@20 ⇒ 三行 20，没分隔也得有进展）+ `tui-dialog.test.ts` 3 例（★info 按宽折、续行缩进到值列、拼回一字不差；★info 折行也不许劈词；★select 仍裁）；`tui-ansi-wrap.test.ts` 另加 ★同一条长路径带 `│ ` 悬挂时逐行（`…/sessions/` + `s-….jsonl`）。
    **变异验证 4/4**（每条都实跑并已还原）：① `info` 面板退回「不折、交给 ink」⇒ 2 条红。② `退到软分隔` 只留一级（去掉 `/` 优先）⇒ 2 条红（ansi 与纯文本各一，末行变成 `jsonl`）。③ 去掉「词宽 ≤ 可用」守卫（词装不下也整块挪）⇒ 1 条红。④ `ansi-wrap` 不同步（删掉软分隔分支）⇒ 1 条红。

43. ✅ **状态栏装不下而丢掉的读数，在 `/status` 面板里都找得回来（同一份素材、同一份文案）**（2026-10-16，刀43） —— 真帧取证（46×24）：状态栏只剩 `m · 空闲 · ctx 5/128k (0%) · plan auto`——**上轮耗时、分支、成本静默消失**，而 `/status` 面板也只有「模型 / 计划档 / token / 会话 / 标题 / 日志 / 工作区」。两边一凑，那几项在窄终端里**没有任何地方能看到**（`/cost` 只给账、`/context` 只给水位、分支压根没有第二条路）。刀14 的取舍「装不下从最低优先级丢」本身没错（一行读数丢了比折行毁掉布局好），错的是**丢完就没了**：丢掉与「没量到」在屏上长得一模一样，读的人无从分辨。
    **落地**：① `status-bar.ts` 把三段的文案口径提成 `状态段文案 = { context, cost, branch }`（`ctx` / `⎇` 这种小前缀留在 `statusLine` 那一侧——面板每行已经有 label，再带一个记号是噪声）；② `sessions.ts` 的 `statusItems` 改吃**`StatusInput` 素材**（原来吃 `模型/计划档/tokens` 三个散值），按同一优先级把「上下文（上一轮）/ 本会话 token / 上轮耗时 / 分支 / 成本」一起列出，`undefined` 的段照旧不占一行；③ `app.ts` 把素材装配抽成 `状态素材()`，状态栏与面板**共用**（此前散在 `statusView` 的调用点上）。
    **三条取舍**：① **不改「从尾部丢」这套规则**：优先级表是刀14 的结论，本刀只补「丢了还能在哪看到」——反过来调优先级会让「模型/忙闲必留」这条不变量跟着漂。② **面板不写「未知/未量到」**：缺的段不占一行（同刀14 的口径）；面板与状态栏因此读的是**同一份素材**——两处各采一份迟早漂成两种说法（同一个成本一边 `$0.0123` 一边 `$0.012`）。③ **面板不带小前缀**（`ctx 12k/128k` → `12k/128k`）：两列布局里 label 已经把「这是什么」说完了；口径在数字上统一，不在前缀上。
    **判据**：`tui-sessions.test.ts` 3 例（★状态栏会丢的那几段在面板里一条不少、且与 `statusLine` **逐字同源**——同一份素材两边算出来的数字段一模一样；★没量到的段不占一行；★原有「会话镜像 + 没名字不占一行」用例改成新签名）；真 pty e2e 一条（★46×24：状态栏含 `ctx` 但**不含**「上轮」（真丢了，不是没量到）⇒ `/status` 面板里有「上轮耗时」这一行且**有值**）。
    **变异验证 3/3**（每条都实跑并已还原）：① 面板不补那几段（退回旧三行）⇒ 2 条红（单测 + e2e）。② 面板另算一份成本口径（`toFixed(3)`，与状态栏的 6 位截尾不一致）⇒ 1 条红。③ `app.ts` 两处各采一份素材（面板那份漏 `lastMs`）⇒ 1 条红（e2e）。

44. ✅ **空会话起手提示按宽收档（窄终端换短文案，不再折出 `行）` 这种残行）**（2026-10-16，刀44） —— 真帧取证（46×24）：`· 说一句话就开始（Enter 提交，Ctrl+J 换` + 续行 `行）`——末行只剩两个字孤悬；第二条同理（`· ? 键位与命令 · @ 提文件 · ! 跑本机命令 ·` + `/model 换模型`）。折行本身没错（中文任意字间都能断，刀39 的规矩），错在**让一句话在窄屏上说全**：提示是「选讲」的东西，讲得下就讲全，讲不下就该换短句，而不是把长句拆成一条两字尾巴。
    **落地**：`screen.ts` 里 `起手提示(宽?)` 给两档文案（`提示长` / `提示短`），挑档的判据是**每句的 `displayWidth` 是否 ≤ 正文可用列**（`宽 - 标记宽`），不是拍一个列数阈值——文案一改阈值就漂。两档都装不下（极窄）才交给 `挂标` 折行兜底。短档去掉 `Ctrl+J` 与 `!` 两条：它们的去处是 `?` 帮助面板（同一份键位表 + 命令表），不是凭空消失；`Enter` / `?` / `@` / `/model` 留着。
    **三条取舍**：① **判「装得下」而不是「猜一个窄宽」**：长档 54 列 / 短档 33 列（正文），阈值取 56 与 35 两个点都行，但任何一个数字都会在文案改动后变成谎话——问宽度最省心。② **不缩字号式地砍字**（`说一句话就开始` 是这句话的意义所在）：砍的是**次要入口**，且砍完仍是完整句子。③ **`宽` 缺省时照旧给长档**（纯数据调用方——测试、`bodyLines` 不带宽的老路径——看到的是全量文案，行为不变）。
    **判据**：`tui-layout.test.ts` 改写 1 例（★36 列 ⇒ 短档两条各占一行、仍含 `@ 提文件`、不含 `Ctrl+J`；★100 列 ⇒ 长档含 `Ctrl+J`；★**40 列边界**：短档放得下、长档放不下 ⇒ 必须短档——这一条专治「拍一个魔数当开关」；★24 列两档都放不下 ⇒ 折行兜底且仍是「一条一个色点首行」）+ 真 pty e2e 一条（★46×24：屏上是短档原句、**没有** `行）` 孤行、色点开头的正文行恰好两行）。
    **变异验证 3/3**（每条都实跑并已还原）：① 永远长档（砍掉收档）⇒ 2 条红（单测 + e2e）。② 永远短档 ⇒ 2 条红（`刀27` 那条「`Ctrl+J` 是入口」+ 本刀的宽度档）。③ 改用拍死的列数阈值（`宽 < 40 ⇒ 短`）⇒ 2 条红（单测的 40 列边界例 + e2e 的 46 列）。
45. ✅ **帮助面板那行提示按宽收档（不再折出第二行把整帧撑高）**（2026-10-16，刀45） —— 真帧取证（46×24，草稿里塞满 70 行再按 `?`）：`键位与命令 · ↑↓ 逐行 · PgUp/PgDn 翻页 · Esc/? 关闭 · 下面还有 ……` 折成两行，**整帧量出 25 行**（终端只有 24 行）⇒ 首行被顶出滚动区，`PgUp` 的读数与屏上对不上。刀4/14/16 起常驻状态那一段一直是「按宽丢段」的（`statusLine` 有判据），唯独帮助这一段是**硬拼字符串**——同一行上的两套规矩，靠叠不过的时候才露馅。
    **落地**：`chrome.ts` 里抽出导出纯函数 `helpHint(o, 宽)`，与 `dialogHint` 并排（三段互斥的一支）。**三档基座**（从宽到窄，装得下就用最宽的那档）：`[键位与命令, ↑↓ 逐行, PgUp/PgDn 翻页, Esc/? 关闭]` → `[↑↓/PgUp/PgDn 翻页, Esc/? 关闭]` → `[Esc/? 关闭]`；读数**两种写法**（长 `下面还有 N 行` / 短 `↓N 行`），逐段试装、装得下才 push。最后 `clipToWidth` 兜底（极窄到连 `Esc/? 关闭` 都装不下时裁，绝不再折）。
    **三条取舍**：① **键位可以合并成一句，`Esc/? 关闭` 不许丢**：合并 `↑↓/PgUp/PgDn 翻页` 只是把三档键写成一行，读者仍知道按什么；但「怎么退出去」丢了就是把人关在面板里。② **读数先「下面」后「上面」**：打开面板是从第一行读起的，下面剩多少决定要不要继续读——上面剩多少是回头看的次要信息，宽度不够时先牺牲它。③ **判据问 `displayWidth`，不问列数阈值**：与刀44 同一条理由，文案一改阈值就漂。
    **判据**：`tui-layout.test.ts` 新增 describe 5 例（★78 列宽裕 ⇒ 四段基座 + `下面还有 69 行`；★46 列 ⇒ 折中档 + `↓69 行`；★26/18 列极窄 ⇒ 只剩退出口、**绝不超宽**；★**宽度不变量扫描** `[0,1,8,18,26,30,44,50,66,78,120]` 每档都 `displayWidth ≤ 宽`——这一条专治「某个宽度上又折了」；★无可滚行时不出读数）+ 真 pty e2e 一条（★46×24 打开 `?`：整帧**正好 24 行**、提示行是单行且含 `Esc/? 关闭`）。
    **变异验证 3/3**（每条都实跑并已还原）：① 不收基座档（只留最长那档，靠 `clipToWidth` 裁）⇒ 2 单测红 + 1 e2e 红（`expected 25 to be 24`）。② 退回硬拼字符串（本刀之前的原样）⇒ e2e 红（`expected 25 to be 24`）。③ 读数不换记号（长写法装不下就整段丢）⇒ 3 单测红（46 / 26 / 扫描三处）。
46. ✅ **模态面板那行提示按宽收档（`/status` `/model` 不再是同一行上的例外）**（2026-10-16，刀46） —— 刀45 只收了帮助那一段，`dialogHint` 仍是硬拼：真帧（46×24，`/status`）末两行是 `会话状态 · ↑↓/PgUp/PgDn 翻行 · Esc/Enter ` + `关闭`——**45 列 > 内容宽 42**，折出来的第二行把整帧撑到 25 行。三段（状态 / 帮助 / 面板）本来就共用状态栏那一行，收法也该共用一套。
    **落地**：`dialogHint(state, 宽?)` 按 `kind` 各给一组**档位**（select 从 `[标题, ↑↓ 选择, 打字过滤, Enter 采纳, Esc 取消]` 逐档收到 `[Esc 取消]`；info 从 `[标题, ↑↓/PgUp/PgDn 翻行, Esc/Enter 关闭]` 收到 `[Esc 关闭]`），`find` 第一个装得下的档，逐档不拼接字符串、最后 `clipToWidth` 兜底。`chrome.ts` 的 `statusView` 把 `o.宽` 透给它——三段都吃同一个宽度。
    **三条取舍**：① **收档只丢「怎么用」，不丢「怎么退」**：`Esc` 那一句是每组的最后一段，任何宽度下都留（丢了就是把人关在面板里）。② **`info` 与 `select` 各一套档**，不共用一个「通用收档器」：两者的键本来就不一样（只读面板没有「采纳」这回事），共用一个泛化器只会把两套语义掺成一套。③ **`宽` 缺省 ⇒ 全档、不裁**（纯数据调用方看到的是全量文案，行为不变——同刀44/45）。
    **判据**：`tui-dialog.test.ts` 新增 describe 4 例（★宽裕全档；★**真帧那一档** 42 列 ⇒ info 收成 `会话状态 · PgUp/PgDn 翻行 · Esc 关闭`、select 不超宽且丢了「打字过滤」；★**宽度不变量扫描** `[0,1,8,18,26,30,42,50,66,78,120]`×两形态：都不超宽、且宽度够时必含 `Esc`；★不给宽 ⇒ 老文案原样）+ 真 pty e2e 一条（★46×24 `/status`：整帧 24 行、**末行**就是提示行且含 `Esc`）。
    **变异验证 4/4**（每条都实跑并已还原）：① 不收档（恒取最宽那档，靠 `clipToWidth` 裁）⇒ 2 单测红（真帧档 + 扫描）——e2e 仍绿，因为裁到 42 列还是单行（这条是**判据分工**的证据：收档语义归单测，整帧行数归 e2e）。② `statusView` 不把宽传下去 ⇒ e2e 红（`expected 25 to be 24`）。③ 最低档也丢掉退出方式 ⇒ 单测「怎么退」红。④ 首版 e2e 判据（`行.filter(l => l.includes('Esc')).length === 1`）在变异①下**假绿**：折行时末行只剩 `关闭`、不含 `Esc`，过滤后仍是一条——已改成判**最后一行**，这条洞写在这里备查。
47. ✅ **短的模态面板也把消息区占满（`/model` 不再留下上一帧的重影）**（2026-10-16，刀47） —— 刀46 的 e2e 顺手量出：同一终端（46×24）里 `/status` 整帧 24 行、`/model` 只有 **12 行**（面板 5 行 + 表头 2 + 分隔线 + 提示）。ink 只写它算出来那么多行，**屏幕下半截留着上一帧的像素**。根因是 `bodyView` 的面板分支直接 `return [modalPanel(...)]`，**绕过了** `bodyRows` 的钉底——「消息区恒占 `height` 行」这条不变量（刀23）此前只在对话/帮助两条路上落了地。
    **落地**：抽出两个纯函数 `dialogPanelHeight(dialog, 内容宽, 高度)`（整块占几行，含上下边框）与 `dialogPadRows(...)`（下面补几行，恒 `高度 - 面板`），`bodyView` 用它算补几个空行（空行写成 `' '`——刀18 那个坑），`modalPanel` 用它夹正文——两处**同一个数**。补在**下面**：面板与帮助面板同属「文档」（从第一行读起），吸底会让翻页时行号跳。
    **三条取舍**：① **补空行而不是给盒子写死 `height`**：ink 给具体行数后，内容折行超出的那一行会被裁掉**第一行**（刀18 的实帧教训），补行不动 ink 的裁剪路径。② **面板与补行都问同一个函数**：各算一次迟早对不上，而「对不上」的表现正好就是重影。③ **不把 `/model` 的候选表撑满**：面板只需**顶上**对齐，行数按内容走（长表另有 `DIALOG_ROWS` 与可用高度两道夹）。
    **判据**：`tui-layout.test.ts` 新增 describe 3 例（★短面板 `面板 5 行 + 补 15 行 = 消息区 20 行`；★50 项的长面板先被 `DIALOG_ROWS` 夹、再被可用高度夹，剩余照样补；★**不变量**：高度 `[3,5,12,20,34]` × 条数 `[1,5,50]` 全部「面板 + 补行 === 高度」）+ 真 pty e2e 一条（★46×24：`/model` 与 `/status` 两支整帧都 24 行、表头仍在第一行）。
    **变异验证 2/2**（每条都实跑并已还原）：① `dialogPadRows` 恒 0（不补）⇒ 2 单测红 + e2e 红（`/model` `expected 12 to be 24`）。② `dialogPanelHeight` 漏算上下边框（`+ 2` 去掉）⇒ 2 单测红（面板行数 + 长面板夹取）。

48. ✅ **空会话首屏换成一屏「引导」（横幅 + 三条入口 + 居中偏上），并把输入区字形从历史的 `❯` 里摘出来**（2026-10-16，刀48） —— 用户实机反馈三条，两条落在这刀：① 「中间没内容，应该有填充，可以参考其他项目」；② 「我第一轮输入『你好』，但是输入框没有清空」。都复现了，但**都不是加功能能解决的**：
    **第①条**：空会话（刀27）把两行提示**贴在下沿**（下沿对齐，为的是有对话时视线不离输入区）⇒ 34 行终端里**上面 26 行纯空白**。同类工具的首屏在**顶部**都有东西（`claudecode` 的 logo + 版本 + 模型 + cwd、`codex` 的 welcome），下面留白读成呼吸，上面空一片读成「没加载出来」。所以这刀做两件事，缺一不可：**位置挪上去**（只挪，屏上还是那两行）、**内容加一行标识与入口**（只加，仍挤在最底下）。
    **第②条**：真 pty 取证（`/tmp` 用例逐行 `JSON.stringify`）证明**输入框确实清空了**——提交后 `› ` 后面只剩一个光标空格。误读的成因是字形：刀18 起输入区首行用的是**历史同一个 `❯ `**、同一个颜色，于是提交后的空输入框与历史里那条 `❯ 你好` 上下紧邻、同形同色，读成「内容还在输入框里」。解法只能是**字形分离**（`❯` 只属于历史，输入区换 `›`），因为主题判据不允许再引入一个「背景色」槽（`tui-theme.test.ts`：DARK 槽 `toEqual` 精确钉死、LIGHT 每槽必须对白底 ≥4.5:1）。
    **落地**：① `layout.ts` 的 `GLYPH` 加 `prompt: '›'`（与 `user` 并存，字形表「两两不同」那条判据自动覆盖它）；`chrome.ts` 的 `inputView` 首行改 `mark(GLYPH.prompt)`。② `screen.ts` 抽出导出 `空会话(model)`（`entries` 为空且无 `streamTail`）——`bodyLines` 与 `bodyRows` 两处问同一件事，口径只能有一份；`起手提示(宽?)` 前面加一行横幅 `◆ 大罗 daluo —— 终端里的 coding agent`（窄屏收成 `◆ 大罗 daluo`）、末档多一条 `滚轮 / PgUp 翻页 · Ctrl+O 折叠 · Ctrl+C 退出`（刀49 起把翻页指引改成滚轮优先——笔记本键盘没有 `PgUp` 键），横幅走新的 `lineColor` 第一条分支（强调色）。③ `chrome.ts` 的 `bodyRows` 三分支：帮助面板补下面（文档，吸顶）、**空会话居中偏上**（上 40% / 下 60%）、对话补上面（下沿对齐，刀27 老规矩不动）。
    **三条取舍**：① **为什么是「居中偏上」而不是贴顶**：贴顶在 34 行里只差 6 行，但视觉上整块被表头压住、像工具栏的一部分；贴底就是刀27 的老毛病。40/60 是照 `claudecode` 的 logo 位置给的——视线上方比下方更稳（屏幕重心略高于几何中心）。② **横幅里不写模型与 cwd**：表头那行 `daluo TUI · m · …/daluo` 已经在说，同一屏说两遍是噪音；横幅只说表头没说的两件事——**这个名字是什么**、**这一屏能干什么**。③ **新增 `prompt` 字形而不是给输入区换色/加背景**：主题判据（DARK 精确 `toEqual`、LIGHT 每槽 ≥4.5:1）不许加「背景色」槽，而字形是零成本的通道——`❯` / `›` 在等宽字体里一眼可分，且各自都只占 1 列（`layout.ts` 的宽度判据管着）。
    **判据**：`tui-layout.test.ts` 改写 2 例 + 新增 1 例——★钉底那条：空会话下**上方补 `floor(缺*0.4)` 行**、下方补剩下的六成（两个方向都精确钉死；见下「变异②」为什么不能只写 `首 > 0`）、非空行数 = `起手提示()` 的非空行数；★起手横幅与入口清单：横幅**恰好一行**、其余非空行都必须以系统色点开头、`Enter/Ctrl+J/?/@/!/model` 六个入口都在、`bodyLines(emptyTui()) === 提示`、有草稿时仍是它、**一有内容（哪怕只有残尾）横幅就消失**；★按宽收档：36/40/100 列都是「横幅 + 三条各占一行」（`非空.length === 4`）、窄屏含 `◆ 大罗 daluo`、宽屏含 `coding agent`、极窄 24 列横幅被折但仍是**正文行都挂色点**。真 pty e2e 三条改写——刀27 用例①（空会话横幅是消息区第一条内容、`引导` 含 `/model` 与 `说一句话就开始`、**上留白 > 2 且下留白 ≥ 上留白**）、刀27 用例④（`/clear` 之后横幅回来）、刀44（46 列窄屏横幅走短档 `◆ 大罗 daluo`、提示行 2 → 3）。另修 5 条因字形分离而失效的老判据（刀11/12/23/29/30 里的 `❯ ` 改 `› `）——其中**刀29 那条是真失效**：`Esc 关掉面板` 原先判 `not.toContain('PgUp/PgDn 翻页')`，而刀48 起起手提示第三条**就是**这句（空会话这一屏也要教翻页），面板一关它从「必然没有」变成「必然有」，改用只有面板才印的命令表条目 `/context`。
    **变异验证 4/4**（每条都实跑并已还原）：① 提示不收档（恒取长档）⇒ 1 单测红（`36 列… expected 7 to be 4`）。② 空会话补行改成「上 0」（贴顶/下沿对齐）⇒ 1 单测红（`上方补四成空行 expected 1 to be 6`）——**这一变也顺手修了本刀第一版判据的假绿**：原先的 `末` 写成 `空.map(...).at(-1)`，末行是补出来的空行时恒为 `-1`，「下方留白」算出来永远是 `height`，看着绿什么都没判；已改成 `reduce` 取最后一个非空行，并把「上/下各补几行」都改成精确值。③ `GLYPH.prompt` 退回 `❯` ⇒ `tui-layout` 字形两两不同那条红（`expected 7 to be 8`）+ e2e 刀11 红（`expected … to contain '› x'`）。④ `空会话` 恒 `false` ⇒ 2 单测红（横幅不出现、钉底的非空行数变 0）。

49. ✅ **鼠标/触控板滚轮能滚消息区（一格 3 行），面板里滚面板**（2026-10-16，刀49） —— 用户实机反馈「tui 里的内容无法滚动，只能展示部分」。取证分成两半，两半都成立：
    **① 「滚不动」是真的没有任何交互**：alt screen 没有 scrollback，而**滚轮事件只有程序主动上报才收得到**——不写 `?1000h`，终端把滚轮整个吞掉，按下去什么都没有。当时的滚动只有 `PgUp/PgDn`，而笔记本键盘根本没有这两个键（要 `Fn+↑`），于是「内容超出这一屏」这件事在实机上等于无解。取证手法：真 pty 里先量到「`!seq 1 200` + `Ctrl+O` 展开」后屏上是 176–200，发一次 `PgUp` 退 26 行（功能在），再发 `\x1b[<64;10;5M` **屏不动、输入区也不动**（序列被 ink 当成畸形键静默丢掉）。
    **② 「只能展示一部分」的另一半是折叠**：工具卡默认折成 3 行 + `… 还有 196 行（Ctrl+O 展开）`，思维链折成 3 行。这不是 bug（刀13/15 的取舍），但它与 ① 叠在一起就是「看不见、也滚不动」——所以本刀顺手把两处「怎么滚」的说法一起改了：`?` 帮助面板的键位表加一行滚轮（含「拖选复制请按住 Shift」这笔代价），**起手提示的第三条也从 `PgUp/PgDn 翻页` 改成 `滚轮 / PgUp 翻页`**——那是用户第一眼看到的一行，而笔记本上 `PgUp` 要按 `Fn+↑`，写了等于没写。
    **落地**：① 新模块 `mouse.ts`——`开鼠标`/`关鼠标` 控制序列（`1000h`+`1006h` / 反序关）、`滚轮步长 = 3`、`滚轮行数(input)` 纯函数；② `app.ts` 挂载时写开、卸载时写关（`stdout.isTTY` 才写，管道里一个字都不加），`useInput` 最前面（**在四类浮层之前**）认滚轮：模态层开着 → `dialogMove`、帮助面板开着 → `scrollPanel`、否则 `scrollByLines`；③ `draft.ts` 的 `useDraftTools` 加一个交接钩子（`{前, 后}`），`Ctrl+G` 让位外部编辑器前后摘掉/装回上报。
    **三条取舍**：① **只认 SGR（`1006`），不认老式 X10**：X10 的 `ESC [ M` + 三字节实测在 ink 里**裂成两个 input**（`'[M'` 与三个裸字节各成一次 data chunk；`use-input.js` 对每个 chunk 只 `parseKeypress` 一次），三个字节会被当成粘贴文本插进输入区。现代终端（iTerm2 / Terminal.app / kitty / WezTerm / ghostty / Windows Terminal）都支持 1006。② **上报的代价如实写进帮助**：开了上报，终端的「按住拖选复制」就交给程序了（逃生口是按住 `Shift` 再拖）——键位表那一行写明「要拖选复制请按住 Shift」，不藏这笔账。③ **一格 3 行而不是整页**：整页是 `PgUp` 的语义，滚轮在同类工具里都是小步（vim `scroll=3` 的手感、`less` 同样），一屏 28 行 ⇒ 九格一屏。另外**符号在三处不同号**（`滚轮行数`/`scrollByLines` 正 = 看更早；`scrollPanel`/`dialogMove` 正 = 往下看更晚），在 `app.ts` 那一处取反并写了注释——不去改任何一个既有函数的语义（会连带 `PgUp`/`↑` 与面板单测）。
    **判据**：`tui-mouse.test.ts` 新 describe 6 例——★上下滚的正负与 `scrollByLines` 同号、★**修饰键叠位**（`68/72/80/81`：`Shift`/`Alt`/`Ctrl` + 滚轮照样认）、★非滚轮一律不动（点击/右键/拖动/横向滚/普通打字/半截序列）、★一个 chunk 挤好几格时累加且一上一下净 0、★释放事件（小写 `m`）也认、★开关序列成对且 `1000h`+`1006h` 都在。真 pty e2e 两条：★新用例（34×110）——字节流里真有 `?1000h`/`?1006h`；`!seq 1 200` + `Ctrl+O` 展开后吸底看得见 `200`；滚一格**窗口顶部行号退 3**、再五格退 15、下滚十格回到底（吸底恢复、又是 `200`）；`?` 面板里滚两格 ⇒ 面板自己动（`上面还有` 出现）且整帧仍是 34 行。★刀22 加两条：交接**前**写过 `?1006l`（`Ctrl+G` 起来时终端已经干净）、回来后（`1049h` 之后）又见 `?1006h`（否则滚轮从此失效）。
    **变异验证 6/6**（每条都实跑并已还原）：① `滚轮行数` 不认上滚（`向 === 9`）⇒ e2e 红（`expected +0 to be 3`）。② `开鼠标` 置空（不上报）⇒ e2e 红（第一条断言 `?1000h` 就倒，825ms 败）。③ 步长改 1 ⇒ e2e 红（`expected 1 to be 3`）。④ 消息区符号取反（`scroll(-轮)`）⇒ e2e 红（`expected +0 to be 3`）。⑤ 去掉交接钩子（`undefined`）⇒ 刀22 红（`?1006l` 找不到，`expected -1 to be greater than -1`）。⑥ `向 = 钮`（不剥修饰位）⇒ 2 单测红（普通滚与 `Shift+滚轮` 各一）。
    **本刀没做的**：`↑`/`↓` 仍是输入历史与光标（不接管滚动，同 `claudecode`）；滚动时状态栏不显示「已滚到第几行」（帮助面板与 `PgUp` 也都没有，读数不在这刀的范围）。

50. ✅ **状态栏的 `ctx` 改成「最后一次请求实测的 prompt」，不再把一轮里所有请求相加**（2026-10-19，刀50） —— 用户实机截图：`deepseek-flash · 空闲 · ctx 318k/128k (249%) · plan auto · ↑397k ↓5.6k tok`。**占比读出 249% 是不可能值**，问题先被当成「窗口 128k 配错了」，取证后不是：
    **根因在分子**：`RunOutput.usage` 是 `runUsage(log, runStartSeq)` → `sumUsage`，即**本 run 里所有请求的 `promptTokens` 累加**。而一轮里只要调过工具就有多次请求，每次都把整份上下文重发一遍 ⇒ **N 步工具调用 = N 份上下文相加**。318k 对 128k 窗口，正是「好几步、每步几十 k」的形状；`↑397k` 本身**是对的**（那一格本来就是累加，跨轮也累加），错的是拿同一份累加当水位。
    **落地**：① core 的 `RunOutput` 加 `contextTokens?: number` = `contextAnchorTokens(log.snapshot())`（**整份日志**扫：锚点可能落在上一轮，压缩边界可能更早）——口径与 core 自己的压缩阈值判定**同源**，不另写第二份「上下文有多大」的算法；② `RunResult`/`tui.ts` 透传；③ `app.ts` 的 `setLastPrompt` 改吃 `res.contextTokens`，且**独立于 `u` 判**（`contextTokens` 是日志里的锚点，本轮没回 usage 也照样有值）；④ profile 侧 `mock-llm.mjs` 加 `MOCK_LLM_USAGE_STEP`（`prompt_tokens = n × messages 条数`）——固定回 5 的话「最后一步」与「全部相加」是巧合性的接近值，判据分不开。
    **三条取舍**：① **不改 `usage` 的语义**：`↑/↓` 那两格要的就是「这一轮花了多少」，累加是正确口径；把 `usage` 改成「最后一次」会顺手毁掉账户。两个问题两个字段，同名同义才是漂移的源头。② **用水位（实测锚点）而不是字符估算**：估算在 provider 不回 usage 时才该上场，而状态栏这一格宁可**不显示**也不显示估计值（`/context` 面板里另有分级来源的读数）。③ **没量到就不设**（`undefined` ⇒ 状态栏不出 `ctx` 那一格）：与刀14 的「没量到的不编造」同一条规矩——`ctx 0/128k` 比没有更糟，它读起来像「上下文是空的」。
    **判据**：`packages/core/test/agent/context-tokens.test.ts` 新 describe 3 例——★**一轮两步**（先 `tool_calls` 再收尾）：`usage.promptTokens === 4000`（1000+3000，累加）而 `contextTokens === 3000`（最后一次），并显式钉 `两者不相等`（回退成累加时这句立刻红）；★跨两轮：第二轮 `contextTokens` 只认第二轮的 9000，不把上一轮加进来；★provider 一次 usage 都不回 ⇒ 两个字段都 `undefined`。真 pty e2e 一条（`tool-then-text` + `MOCK_LLM_USAGE_STEP=1000`）：从 `MOCK_LLM_RECORD` 里**读出**最后一次带工具结果的请求的 `messages.length`，断言状态栏是 `ctx <1000×它>/128k`、且**不含**累加值那一格；再断言 `↑` 那个数**大于**水位（两笔账各走各的；不回钉累加值——每轮之后还有一次异步记忆提取会进 record）。
    **变异验证 3/3**（每条都实跑并已还原）：① `app.ts` 退回 `setLastPrompt(u.promptTokens)` ⇒ e2e 红（屏上 `ctx 8.0k/128k (6%)`，期望 `ctx 5.0k`——与实机 249% 同形）。② core 返回 `contextTokens: usage?.promptTokens` ⇒ core 单测红（`expected 4000 to be 3000`）。③ 去掉 `contextAnchorTokens` 的压缩边界 ⇒ 既有单测红（`压缩前的 120k 不许再拿来判`，`expected 120000 to be undefined`）——这条钉的是「水位必须是压缩之后的」，本刀复用而没有重造。
    **顺带**：`runner.ts` 因本刀新增两处声明顶破了源码预算 ceiling（1307 > 1289），按闸的治本提示把 `RunOutput` / `RunStopReason` 两块**纯声明**搬到 `agent/run-output.ts` 并在 `runner.ts` re-export（既有导入面零改动），`runner.ts` 1289 → 1260，ceiling 用 `--tighten` 收到 1260。
    **本刀没做的**：`/cost` `/context` `/status` 不用改——它们读的都是同一个 `lastPrompt`（刀43 的「一处读数、三处显示」），水位一改这三处一起正了；窗口分母（`DALUO_LLM_CONTEXT_WINDOW_TOKENS` / provider 声明的 `contextWindowTokens` / 缺省 128k）不在本刀范围，用户的模型真实窗口若不是 128k 由配置决定。

51. ✅ **斜杠命令认唯一前缀，歧义时点名候选（`/r` 不再被当成「没有这条命令」）**（2026-10-19，刀51） —— 用户实机反馈「使用 resume 命令，没有出现之前的 session」，附截图：输入区上方一行 `· 没有 /r 这条命令——用 /help 看全部`。**功能没坏，是入口没通**：`/resume` 好好地在命令表里（实测该仓库 `.daluo/sessions` 有 **55 份**日志，面板候选也是 55 条），他敲的是三个字母里的第一个。
    **取证**：`/r` 在补全列表里**是**有候选的（`rename` / `resume` / `rewind` 三条前缀命中）——但列表只在**输入时**显示，回车那一刻它已经关了；于是「其实有 `/resume`」这件事，在回车之后一个字都不剩。旧文案还把这句写成「没有这条命令」，读起来像**功能不存在**，而不是「你没打完」。
    **落地**：① `commands.ts` 加纯函数 `lookupCommand(name)` → `exact` / `prefix`（唯一）/ `ambiguous`（点名候选）/ `none` 四态；② `app.ts` 的 `runCommand` 改吃它：唯一前缀**直接当那条命令执行**（`/res` ⇒ `/resume`），歧义列出全部候选并提示「再打几个字，或者 Tab」，`none` 才保持原文案；③ `/help` 命令表末尾加一行通则，写明前缀规则（否则这个便捷**只有撞上才知道**）。
    **三条取舍**：① **歧义绝不猜**：`/re` 同时前缀命中 `rename`/`resume`/`rewind`，猜 `resume` 会把「想 rename 的人」直接送去换会话——那比报错更糟（静默做错事）。只有**唯一**前缀才当它就是那条。② **不改补全列表的 Enter 语义**：Enter 仍是「提交我打的字」（列表开着时 `↑↓`/`Tab` 归列表，见刀23 的不变量），所以 `/r` + Enter 落到「点名候选」而不是「悄悄采纳第一项」。③ **精确命中永远优先**：将来真有一条命令叫 `r`，它不会被前缀规则抢走（判据里对整张表逐条钉了这点）。
    **判据**：`tui-commands.test.ts` 新增 5 例（★精确优先；★唯一前缀 `/res`⇒resume、`/cos`⇒cost、大小写不敏感；★歧义只点名 `/r`、`/re` 各三条；★表外与空名 ⇒ `none`；★**与命令表不脱节**：每条命令的完整名字都必须 `exact` 命中）+ 真 pty e2e 一条（★`/r` + Enter ⇒ 屏上同时出现 `/rename` `/resume` `/rewind`、**没有**「没有 /r 这条命令」、且有「再打几个字 / Tab」的指引；★`/res` + Enter ⇒ 真的打开「切换会话」面板、空目录时面板说明「还没有历史会话」、不再落一条报错）。
    **变异验证 3/3**（每条都实跑并已还原）：① 歧义分支退成「没有这条命令」⇒ e2e 红（等不到「不是一条完整命令」，`expected … to contain`）。② 前缀命名成「候选非空就取第一个」（猜）⇒ 单测红（`/r` 与 `/re` 两条 `ambiguous` 断言）。③ 前缀规则整条失效（`length === 0` 才进 prefix 分支）⇒ 3 条单测红 + e2e 红（`/res` 打不开面板）。
    **本刀没做的**：不做 `/r` 的「智能猜」（歧义时按使用频次排序再静默执行）——猜错的代价高于多打两个字；也不把 `/resume` 的候选**跨目录**列（列的是当前工作目录的 `.daluo/sessions`，换个目录启动就看不到——这是 `daluo ls` 的既有口径，改它属另一件事）。

52. ✅ **鼠标点击 / 拖动 / 松开不再被打进输入区（输入区里长出 `› [<0;21;33M` 那种残片）**（2026-10-19，刀52） —— 用户实机反馈「点击 tui 里的东西，会多出一些奇怪的内容」，截图输入区：`› [<0;21;33M[<0;21;33M`（光标停在后面）。**每点一次多一串**，看起来像终端坏了。
    **根因**：刀49 开了 `1000h` 上报，终端从此把**所有**鼠标事件都发过来（按下 / 拖动 / 松开 / 滚轮）。`app.ts` 只认了滚轮那一路（`滚轮行数(input) !== 0`），而 `滚轮行数` 对点击返回 0 —— `0` 在那段代码里的语义是「**不是滚轮，继续往下走**」。于是点击序列落进打字分支：`use-input.js` 不认 `\x1b[<…M`，把 `keypress.sequence` 原样交上来（切掉开头 ESC 后是 `'[<0;21;33M'`），被当作可打印文本 `insertText` 进编辑器。两段是按下与松开各一条。
    **落地**：① `mouse.ts` 加纯函数 `是鼠标序列(input)`：整段去掉所有 SGR 鼠标序列后**一个字符不剩**才算（连缀多段也认；粘贴含 `[<` 的真实文本不会误吞）；② `app.ts` 在滚轮分支**紧后面**（同一处：先于所有浮层）`if (是鼠标序列(input)) return`——什么都不做就是正确行为，本刀不引入点击语义（点消息区不跳转、不选中）；③ 位置放在浮层之前是必须的：面板开着时点击否则会变成面板的过滤词。
    **三条取舍**：① **「整段都是」而不是「包含」**：`includes` 会把 `你好[<0;1;1M` 这种混合块整块吞掉（用户真的在打字/粘贴）；② **吞掉而不是「转成某个按键」**：点击该做什么（选中？跳转？复制？）是一个产品决定，没有决定之前**什么都不做**比猜一个安全；③ **滚轮路径一个字不动**：刀49 的解析与分发照旧，本刀只补它旁边那个「剩下的」分支——两件事共用一个正则表，避免第二份协议知识。
    **判据**：`tui-mouse.test.ts` 新增 2 例——★点击/松开/拖动/滚轮/按下+松开同 chunk/ESC 未切掉 六种形态都 `true`；★误吞防护：空串、`a`、`[<0;1;1M你好`、`x[<0;1;1M`、半截 `[<64;10;5`、方向键 `[A` 全部 `false`。真 pty e2e 一条：草稿里先打一个「甲」⇒ 发按下 + 松开 ⇒ **屏上没有 `[<0;`** 且草稿不变；连点三次仍然干净；再发一次滚轮 ⇒ 输入区同样没有 `[<64;` 且字节流里 `?1000h` 仍在（刀49 的能力没被这刀吞掉）。
    **变异验证 3/3**（每条都实跑并已还原）：① 去掉 `if (是鼠标序列(input)) return` ⇒ e2e 红（`expected '[2K…  › 甲[<0;10;5M…' to not contain '[<0;'`，即实机那个形态）。② `是鼠标序列` 恒 `true` ⇒ 单测红（粘贴/混合块那两条）。③ 正则只认大写 `M`（漏掉松开）⇒ 单测红 + e2e 红（松开那条留下 `[<0;10;5m`）。
    **本刀没做的**：点击/拖动的**语义**（点在消息区第几行、要不要选中/复制）；`1002h`/`1003h`（拖动与移动上报）也不开——没有点击语义之前，多上报只是多一堆要被吞掉的序列。

53. ✅ **`/model` 能跨提供方切模型（面板标出供应商，请求真的换到另一家端点）**（2026-10-19，刀53） —— 用户实机截图问「为什么没有写供应商呢」：`/model` 面板只有光秃秃两个模型名（`deepseek-flash` / `deepseek-v4-pro`）。取证分两层：
    **① 那次截图看到的是旧提供方**：`api.deepseek.com/v1/models` 恰好只回这两个名字，说明那一刻跑的还是旧 provider（切到新网关后实测 `/models` 回 **153** 条）。但这只是解释「为什么只有两条」，不解释「为什么一个字都不提从哪来的」。
    **② 结构上它**说不出**供应商**：`ModelChoices` 是 `readonly string[]`，`DialogItem.value` 只有一个字符串字段——候选的身份就是模型名本身。于是两件事同时不成立：屏上分不清同名模型属于哪家；就算看清了，采纳后也只是 `withModel(name)`，**连接的 baseUrl/apiKey 一点没变**（换家是假动作）。
    **落地**：① 契约加一个**可选**字段：`session/model-changed` 的 `provider`（提供方 id，**只存 id，不存 baseUrl/密钥**——会话日志可被分享/导入，连接信息不该跟着走；字段可选 ⇒ 老日志原样可读，缺省 = 沿用当前提供方）。`SessionState.provider` 与 `model` 同生同灭。② `lifecycle.setSessionModel(log, model, provider?)` 追加事件时带上它；空串是用户错误（fail loud，不静默当没给）。③ `LlmClient.withLlmConfig(config)`：**整份换配置**而不是只换连接三件套。④ `user-config.resolveLlmEnv` 认 `providerId` / `model` 覆盖（找指定家、指定模型），`判`不到就按原来的 `activeProvider` 回落。⑤ TUI：`/model` 候选变成 `ModelChoice`（`providerId` + `providerName` + `model`，`DialogItem.value` 用一个控制字符 `\u001f` 复合编码），次序 = 当前 → **当前家**声明的 → **当前家**探测的 → 别家声明的；状态栏与表头显示 `家/模型`；切家时 `resolveLlmEnv(providerId, model)` → `loadLlmConfig` → `withLlmConfig` → 落日志；`/resume` 恢复会话时按日志里的 `provider` **跟着换**（解析失败只警告，不阻断换会话）。⑥ **壳侧那格读数也跟着换**：切换成功后 `switchModel` 把新的窗口与保留预算交回壳（`setLlmBudget`），状态栏 `ctx` 的分母与 `/context` 面板同源更新——否则「连接换了、窗口没换」，占比与压缩阈值都按旧家算（真机实帧：切到 128k 那家后仍读 `ctx 17k/1.0M`）。
    **三条取舍**：① **为什么 `withConfig` 不够**：`vision` / `visionByModel` / `charsPerToken` / `contextWindowTokens` 是**提供方属性**，只换 baseUrl/apiKey/model 会把 A 家的视觉能力位带到 B 家（模型以为自己看得见图，请求里却没有图），窗口停在旧家则压缩阈值算错。所以跨家走 `withLlmConfig(整份)`，同家仍走 `withModel`（零字节改动，既有行为不回归）。② **别家不探测**：探测只对**当前家**做（`/models` 是拿当前连接的密钥去问的），别家只列**已声明**的模型，没声明就在 `note` 里点名「X 没有声明模型」——「只探到这些」与「就是这些」对用户是两件事。③ **日志里只存 provider id**：会话日志是会被分享/导入的，把 baseUrl 甚至密钥写进去就是把凭据散出去；恢复时用 id 去当前用户配置里再查一次，查不到就明说（日志与配置各自演进，不能假设永远对得上）。
    **判据**：`tui-models.test.ts` 重写（14 例）——★当前恒在、★次序（当前 → 当前家声明 → 当前家探测 → 别家声明）、★**两家同名不去重**（合成掉就切不到另一家）、★每条带 `providerName`、★别家只列声明且 `note` 点名、「不是甲乙的完整清单」、★探测失败不是错误（前缀幂等）、★**读配置失败也照样探测**（当前家的身份在启动时就定了，纯 env 环境没有 config.json）、★编解码往返 / 空 providerId 合法（纯 env 场景）/ 坏值 ⇒ `undefined` / `sameTarget` 只比 `(provider, model)`。真 pty e2e 一条（刀53）：两家 mock + 两个 provider 的 config.json ⇒ 状态栏先 `甲家/m` → 首轮打甲家 → 面板里 `❯ m  甲家 · 当前` 与 `strong-9  乙家` 并列 → 过滤采纳 → 状态栏 `乙家/strong-9` → **第二轮请求落到乙家的 record**（`model === 'strong-9'`）→ 甲家的条数**停在切家那一刻** → ★**状态栏分母跟着换**（甲家声明 1M ⇒ `ctx …/1.0M`；乙家声明 128k ⇒ `ctx …/128k`）→ 日志含 `"provider":"p2"` 且**不含**乙家的端口与密钥。
    **变异验证 4/4**（每条都实跑并已还原）：① `跨家` 恒 `false`（只 `withModel`）⇒ e2e 红（`第二轮打到乙家… expected undefined to be 'strong-9'`——请求还打在旧家）。② 真换但不把 `provider` 写进日志（本刀之前的老行为）⇒ e2e 红（日志找不到 `"provider":"p2"`）。③ `解模型值` 把 `providerId` 丢掉 ⇒ 3 条单测红（往返 / 带冒号斜杠 / 坏值）。④ `switchModel` 成功后不推新预算（`setLlmBudget` 去掉）⇒ e2e 红（`乙家声明的是 128k ⇒ 状态栏分母跟着换` 等不到 `/128k`）。
    **本刀没做的**：别家的**探测**（要另拿别家的密钥逐家去问，本刀只做「已声明即可切」）；`/status` 面板显示 provider（状态栏已显示 `家/模型`，面板那边属另一件事）；GUI/HTTP 页面那条切换入口的供应商维度。

54. ✅ **空会话首屏换成一张贴顶的入口卡片（带边框、两栏、示例句），不再是三行字浮在空屏上**（2026-10-19，刀54） —— 用户实机截图：屏中一条横幅 + 三行提示，**上下各圈出一大片空白**，一句「太空了」，附两张参考（claude code 的边框盒子、dsh-TUI 的居中块）。
    **为什么刀48 没解决**：刀48 只做了「内容挪到顶部 + 加一行横幅」，可 34 行终端里那仍是**几条字浮在空屏上**——文字没有边界，读起来就是「没画完」。参考图的共同点不是「有 logo」，而是**一屏有边界的块**：块本身就是「这一屏是完整的」的声明。
    **落地**：① 新模块 `welcome.ts`——`welcomeLines(宽)` 画一张卡片：顶边嵌 `◆ 大罗 daluo · 终端里的 coding agent`，盒内六段入口（开始 / 文件 / 模型 / 会话 / 浏览 / 其它）分两栏、右栏贴右边框，末尾两行「试试」示例；② 三档收档：**两栏**（内宽装得下两栏 + 8 列富余，盒子撑满可用宽）→ **单栏**（六段顺序排，盒子按内容自然宽）→ **三行提示**（< 40 列，老文案兜底，不画盒）；③ `chrome.ts` 的空会话补行从「上 40%」改成**贴顶**（表头下留一行），其余全补在下面；④ `lineColor` 认卡片：顶/底边与空白行用 `次要`（压暗），带内容的行用 `系统`；⑤ 顺手把 `折行`/`挂标` 从 `screen.ts` 搬进 `layout.ts`——`welcome.ts` 要用同一套折行规则，两份实现迟早一处改了另一处没改。
    **三条取舍**：① **不画 ASCII 大 logo / 像素画**：参考图里那两样要么得美术资源（dsh 的像素画），要么得字符画逐行调宽度（claude 的小机器人）——画不好反而廉价，而这一版先用**边框 + 分栏 + 示例句**把「空」填掉，真要 logo 是另一刀的事。② **贴顶而不是居中**：刀48 的「居中偏上」是为三行字准备的；卡片撑满宽之后，上留白反过来读成「上面空一片」（用户圈的就是那块）。贴顶之后「上半屏是卡片、下面留白」正是 claude code 的观感。③ **盒子宽度与栏数按内容算，不拍列数阈值**：`两栏 = 左宽 + 栏隔 + 右宽 <= 内宽`、`撑满 = 两栏 && 富余 >= 8`——文案一改阈值就漂（同刀44/45 的判据写法）。另：**「试试」收两档**（长句带 `·` 后半句 / 窄屏只留主干），因为示例句是整段中文，46 列里长句必然折。
    **判据**：`tui-layout.test.ts` —— ★ 钉底那条改成「首 = 1（贴顶）」；★ 入口卡片：顶边 `╭─ ◆ 大罗 daluo`、底边、10 行、每行都是卡片的一部分、六段都在、`试试` 在；★ 三档收档：24 列不画盒（三条短句）、46 列单栏 13 行、100 列两栏 10 行且同一行里左右两组都在、**宽度不变量扫描** `[10…160]` 每档都不超宽、★ **120 列盒宽 120**（撑满）且右栏那行顶到右边框。真 pty e2e —— 刀27 改写（卡片顶边是消息区第一条、有底边、六段与示例都在、**上方 ≤ 1 行留白**、下方仍 > 4、`/clear` 之后完整卡片回来、说过话之后 `╭─ ◆ 大罗` 消失）；刀44 改写（46 列单栏：短标题、六段各一行、示例走短档、不许有 `行）` 孤行、**所有边框行等宽**——按 `displayWidth` 比，中文两列）。
    **变异验证 3/3**（每条都实跑并已还原）：① `chrome.ts` 的空会话补行退回 `Math.floor(缺 * 0.4)`（刀48 的居中）⇒ e2e 刀27 红（`贴顶：上方只留一口气: expected 7 to be less than or equal to 1`）。② `撑满` 恒 `false` ⇒ 单测红（`120 列 ⇒ 盒宽 120: expected 84 to be 120`）。③ 极窄阈值从 40 改成 10（什么都画盒）⇒ 单测红（`太窄就不画盒`）。
    **本刀没做的**：卡片里的**版本号**与「模型 · 路径」底行（要新建一条壳 → `TuiModel` 的传参通道，且表头已经在说同一件事）；ASCII logo / 像素画；`/clear` 之后要不要播一个入场动画。
55. ✅ **首屏加品牌图形「层天」+ 落款（模型 · 路径 · 版本），并把品牌形象定下来**（2026-10-19，刀55） —— 用户接刀54 说「都加吧，logo 记得给我看看，deepseek 是大肥鱼，我们是什么需要考虑考虑」：刀54 留着没做的三条（版本号、模型/路径底行、ASCII logo）一起要，外加一个**品牌形象**的问题。
    **品牌取舍（为什么不是动物）**：DeepSeek 的鲸鱼对的是「**深海**求索」——一条鱼说得出「往深处走」。大罗（道教三十六天**最上一重**「大罗天」）对的是「**天际线**」，要表达的是「最高那一层」。具象动物说不出「最高」：鹤（唯一贴道家的）在 6 行以内画不出可辨认的形，鱼/鸟都会被读成「另一个 DeepSeek」。故本刀的形象是**意象而非吉祥物**——图形「层天」= 三层逐级收窄的「天」叠起来，顶上一颗星；中间那个 `◆` 与顶边标题、刀48 的横幅**同一字形**，全屏只有这一个标识。真要吉祥物另立一刀（那是周边/官网的事，不该由首屏的 ASCII 画承担）。
    **落地**：① `welcome.ts` 新增 `图形` 常量（6 行，全 `displayWidth == 1` 字符）与第 4 档版式**大字版**（图形 + 六段）：宽够并两栏就并（右栏贴右边框），不够就单列——档位仍**按内容算**（`图形区 + 图隔 + 最宽一段 + 2 <= 满宽`），不拍列数阈值；② `welcomeLines(宽, 身份)` 加第二个参数：底行落款 `<家>/<模型> · <短路径> · v<版本>`，装不下**从尾部丢段**（先丢版本、再丢路径；模型永远留着），且**丢整段**不截半句；③ 传参通道：`TuiModel` 加可选 `身份?`（**不是会话事实**，不进日志、不进 `/status`），`app.ts` 每帧用与表头同源的素材拼（同一个 `模型` 镜像 / `shortenPath(cwd, home)` / `meta.version`）后注入 `bodyView`；④ 版本号单一来源：新建 `version.ts` 的 `cliVersion()`（`daluo mcp` 的 `serverInfo.version` 也改用它，删掉 `mcp.ts` 里那份私有实现），经 `TuiMeta.version` 进壳；⑤ `lineColor` 认图形里的星点（行内含 `✦`/`◆` 的盒行 → `强调`）：整块同色时那几行只是几根灰线。
    **三条取舍**：① **图形只画在宽屏**（内宽 ≥ 68）：窄屏上它会把六段挤成两段一行，不如不画——收档顺序是「大字两栏 → 大字单列 → 两栏 → 单栏 → 三行提示」，丢掉的东西都在 `?` 面板里。② **落款与表头重复是**有意的：表头是**读数行**（一行、会随会话变化、超宽硬裁），落款是**卡片的落款**（只在空会话、靠底边、带版本）；用户要的就是「坐下时知道自己在哪、用谁」。③ **渐变不逐字上色**：图形只用一套「星点亮、线条暗」的规则，不做每个字符一个色——那需要行内 ANSI，而 `displayWidth`/裁剪/折行都会因此算错（刀29 的教训）。
    **终端档（web 与 TUI 两套标记的关系）**：品牌标记在 web 侧是描摹出来的祥云（`packages/server/src/brand.ts` 的单一几何来源，侧栏 20px / hero 48px / favicon 16px 三处逐字同源，7 条判据钉住）；本刀的「层天」**刻意不复用那份 path**，依据是实测而非图省事：把 32 格 viewBox 栅格化到终端，盲文点阵 24 列 × 8 行（48×32 点）只得到半调噪点——卷云头的曲率半径只有 2–3 个点，比像素还小；三条路都不成（① 超采样 6×6 取覆盖率 + 去孤立点；② 程序化重画双螺线 + 圆珠 + 云尾，被读成两只眼睛；③ block 半格 `▀▄█`，线宽与螺旋间距都只有 1 像素，糊成一团）。放大到能读的程度（同一份 path 栅格化到 32 列 × 10 行）会让卡片涨到 19 行，超出 24 行终端的 18 行正文区；用户拿实机截图对比后判定**不如层天好看**。故两档**共享品牌故事「九霄云外有神仙」（`◆` = 明珠、`✦` = 星，与顶边标题、状态栏、`?` 面板同一套字形），不共享几何**；登记在 `.scratch/brand-mark/brief.md` 第六节（含「新增第三处媒介先问有没有 32px 空间」的分派规矩）。
    **判据**：`tui-layout.test.ts` —— 卡片行数按档更新（80 列大字单列 13 行、46 列单栏 15 行含落款）；★ 新增「宽屏画图形、窄屏不画；落款从尾部丢段」：120 列有 `╭───────╮`、有 `✦`、三段齐全且**落款是底边之上最后一条内容行**、46 列图形不在且版本整段丢掉、40 列（画盒下限）模型+路径正好、**不给身份就没有落款**；★ 终端档的字符族：卡片里**不出现盲文点阵（U+2800–U+28FF）与块字符（U+2580–U+259F）**——换成那两族就是把 web 的 path 位图化，字形同源断掉、视觉变脏。真 pty e2e 新增刀55 一条（110 列）：图形在、六段在、落款带模型名/路径/`v<semver>`、**星点那行真带强调色**（`\x1b[36m`）、所有边框行等宽、卡片与通栏分隔线同宽（撑满）。
    **变异验证 3/3**（每条都实跑并已还原）：① 不画图形（`图形[i] → ''`）⇒ 单测红（`expected '…' to contain '╭───────╮'`）。② 落款不判宽度 ⇒ 单测 2 条红（`超宽 … expected 49 to be ≤ 46`、`装不下的段整段丢`）。③ 删掉 `lineColor` 的星点分支 ⇒ e2e 红（`★ 星点那行走强调色: expected '  \u001b[90m│           ✦ …' to match /\u001b\[36m/`）。
    **本刀没做的**：~~版本号~~、~~模型/路径底行~~、~~ASCII logo~~ 三条本刀做完了；剩下的：吉祥物（另立一刀，见上面的品牌取舍）、`/clear` 之后的入场动画、图形随主题换字形（浅色主题下 `✦` 的对比度没有单独判据）。

56. ✅ **补全候选表开窗滚动：摆不下就滚，不再截断成「…还有更多」**（2026-10-19，刀56） —— 用户贴实机帧：敲 `/` 后列表停在 `/export`，下面被红框圈住的一行是 `…还有更多（继续打字收窄）`，他说「这里应该是滚动加载出，或者全部展示」。
    **为什么那行字不只是不美观**：硬截断把**游标能到达的范围**一起截掉了 —— `/vim` 这种排在字母序末尾的命令**根本选不到**，唯一的办法是继续打字把它收窄出来，而收窄的前提是**你已经知道它叫什么**。一个「列候选」的界面要求你先知道候选，等于这个界面没起作用。
    **落地**：① `app.ts` 的候选源改成**给全量**（命令表整份；文件提及走 `rankPaths(…, MAX_SAFE_INTEGER)` —— 排序本来就是全量算的，只是不再 `slice`）；② `chrome.ts` 新增纯函数 `menuWindow(总, 游标, 上限)`：可见条数 = `min(总, 上限)`、窗口**贴底滚动**（`cur - 可见 + 1` 才滚）、末尾那一段被 `总 - 可见` 夹住（到最后几条时窗口不抖）、`上限` 为 0 时归零（否则会报出「上面还有 1 条」而屏上一条都没有）；③ **上限按终端高度算**：`clamp(⌊行/2⌋ - 3, 4, 12)`（24 行终端 → 9 条、34 行以上 → 12 条），不再拍死 6；④ 上下各一行读数 `↑ 上面还有 N 条` / `↓ 下面还有 N 条`（只在该方向真有时画，且按 `clipToWidth` 裁）；⑤ `menuRows` 与 `menuView` 用**同一个** `menuWindow` 算 —— 画出来的行数与算出来的不一致会把消息区顶出屏幕（刀29 的旧账）。
    **三条取舍**：① **上限跟着终端高度**而不是「越大越好」：候选表是**提示**，它吃掉消息区就是把屏上唯一的上下文挤走；24 行给 9 条、34 行给 12 条，既不再藏命令也不至于压塌首屏。② **仍然是开窗，不是全量铺开**：命令表会继续长（现在 16 条），全量铺在 24 行终端上必然溢出，而「全部展示」真正的诉求是「**全都能选到**」—— 窗口 + 滚动满足它，且行数可预期（这是 `height` 算式的一项）。③ **读数留在列表里**而不是塞进状态栏：位置一变，读的人就得去别处找；`↑/↓ 还有 N 条` 就在它描述的那一侧。
    **判据**：`tui-layout.test.ts` 新增 `menuWindow` 四条 —— 比一屏少 ⇒ 全展示且上下无读数；游标在前几行 ⇒ 贴顶且**不出「上面还有 0 条」**；游标到底 ⇒ 窗口贴住末尾，且**游标一定落在窗口内**（「以前选不到」那个 bug 的正向判据）；上限 0 / 超过总数 / 游标越界 ⇒ 不炸，且 `上 + 可见 + 下` 恒等于总数。e2e 刀9 改写：首屏那几条仍在且**有一行「↓ 下面还有 N 条」**、第一屏不该有「↑ 上面还有」；★ 新增**滚到底**（按到 `▸ /vim` 出现为止）与**回顶**（再按回 `▸ /clear`）—— 判的是「以前做不到的事现在做到了」。口令那两处**不按固定次数**：浮层的 `↑↓` 在末尾绕回开头，按 16 次正好回到第 1 条。
    **变异验证 2/2**（每条实跑并已还原）：① `menuWindow` 的 `start` 恒 0（不滚）⇒ 单测红（`到底：窗口贴住末尾: expected 9 to be 16`）；② 命令候选改回 `slice(0, 6)` ⇒ e2e 红（`摆不下的要有读数：下面还有几条` —— 列表被截回 6 条后连读数行都没有了）。
    **真帧**：100×30 下 12 条候选 + `↓ 下面还有 4 条`，分隔线/输入区/状态栏都在；滚到底时 `▸ /vim` 在屏、上方 `↑ 上面还有 4 条`；100×24 下 9 条候选 + `↓ 下面还有 7 条`（首屏卡片被压到尾部，这是「列表打开时本来就不看卡片」的取舍）。
    **本刀没做的**：候选表的**增量加载**（文件索引本来就全量在内存，`rankPaths` 一次排完；真要「边搜边加载」得先把索引换成流式）；`PgUp/PgDn` 整页翻候选（`↑↓` 已够，且 `PgUp` 归消息区是既有分层）。

57. ✅ **危险模式 `DALUO_DANGER=1`**（2026-10-19，刀57）—— 见 `spec/permission-response.md` 同名演进节（不挂 Guardian + 权限档拉平到 `danger-full` + 开启时出声一次）。

58. ✅ **屏上真能等人：Guardian `review` 弹确认条、模型 `ask_user_question` 弹提问块**（2026-10-19，刀58） —— 用户接刀57 的话头：「实现吧，ui做的合理一点。我突然想到，如果他调用的是ask question工具，他会让我确认吗，我目前暂时没看到让我确认的问题」，并补一句「可以参考其他项目的」（= 先看兄弟项目的同类设计再动手）。
    **三处「等待态没人接」同时在场**：① Guardian 的 `review` 态实现成回一条 error（**没有人被问过**，见 `spec/permission-response.md` 上一节）；② TUI 的权限确认走 `createConfirmChannel` 的 readline，被 ink 的整帧重绘盖掉（用户只看到卡住）；③ `ask_user_question` 在 TUI **未注册**（`spec/ask-user-question.md` 决策 2 的 v1 Out of Scope），模型想澄清只能猜。三者共同点是「屏幕上有没有东西在等你按键」，所以**一处实现**。
    **落地**：新增 `tui/prompt.ts`（416 行，纯函数层）——`PromptBridge`（`confirm` / `ask` / `current` / `subscribe` / `settle`，FIFO 队列 + `useSyncExternalStore` 桥接 React 之外的等待）、`promptKey`（键位与优先级）、`promptRows` / `promptHeight`（**画几行与算几行同源**，刀29 的旧账）、`promptHint`（按宽收档，最窄档仍留 `Esc`）；`chrome.ts` 加 `promptView`（圆角框、`paddingX: 1`、宽 = 内容宽、正文可用宽 `内容宽 - 4`）与 `statusView` 的最优先提示行；`app.ts` 把提问块插在消息区与输入区之间，**输入区与候选表让位**（提问期间它们既看不见也不该接键）；`tui.ts` 在 `buildSession` **之前**建桥并同时接 `confirm`（权限）与 `askQuestion`（提问）；`guardian.ts` 的 `review` 走 `confirm`，`builtins` / `assembly` / `cli-shared` 三层透传。
    **四条取舍**：① **提问块占输入区的位置，不顶掉消息区**——决定放不放行时要能看见模型刚说了什么、要跑的是什么；② **权限只有「允许这一次 / 拒绝」**，不给 `allow-session`：TUI 还没有 grants 账本，按了不生效的按钮比不给更糟（`PermissionRequest` 的 `allow-session` / `modifiedInput` 仍是 `spec/permission-response.md` 那条通道的账）；③ **fail-closed 两条**：初始焦点在**「拒绝」**、`Esc` / `Ctrl+C` = 拒绝；④ 键位照抄 `dsh-TUI` 的 `docs/interaction.md` 与 `claudecode` 的 AskUserQuestion（`↑↓` / `Space` / `Tab` 自己回答 / `Enter` / `1…9` / 权限 `y` `n`），**权限与提问共用同一份**——交互面一样，拆两套就是两份会漂的「等待态」。
    **判据**：`tui-prompt.test.ts` 23 条（默认焦点、`Esc`/`Ctrl+C`、`y`/`n`/`1`/`2`、`↑` 到允许再 `Enter`、权限没有「自己回答」行、单选/多选/自由回答、空勾选与空文本不提交、选项行直接打字、每行 `displayWidth ≤ 宽`、正文截断留 `…`、`promptHeight = rows + 2`、`promptHint` 每档不超宽、桥的 FIFO/只认队首/不可用语义/订阅）；`guardian-loop.test.ts` +3 条（允许真写 / 拒绝未写且文案对 / 无通道时**没有人被问**）；真 pty e2e +2 条（确认条 → `y` → **输出行 `│ GUARD-OK` 真出现**；提问块 → 按键 → **模型真收到答案**，事实取自 mock 记录的请求体）。
    **变异验证 3/3**（实跑并已还原）：初始焦点改「允许」⇒ 3 条红；`Esc` 不提交 ⇒ 2 条红；`cli-shared` 不传 `guardianConfirm` ⇒ e2e 红（等不到确认条）。
    **一次假绿现场**：e2e 第一版等不到确认条，诊断显示审查请求**确实发出**、mock 也回 `review`，却一路放行——真因是 `mock-llm.mjs` 里更早的一条通用兜底（`body.includes('approve|deny|review')` ⇒ 恒答 `approve`）把 `guardian-review` mode 应答掉了。它长得完全像「Guardian 没挂上」。现在兜底显式排除该 mode，陷阱写在注释里；判据里「跑了没跑」也改用**输出行前缀** `│ GUARD-OK` 而不是裸 `GUARD-OK`（工具行的命令文本里有那串字）。
    **真帧**（110×32）：确认条是带边框的块，标题 `需要你确认`，第二行 `要执行：<命令>`（刀61 起是**对象**，先前这里是工具名），末行才是 `Guardian 的疑虑：…`，两档 `1. 允许这一次` / `❯ 2. 拒绝`，提示行 `↑↓ 选择 · Enter 确认 · y 允许 · n 拒绝 · Esc 拒绝`；按 `y` 后工具行由 `◌` 变 `✓` 并出现 `│ GUARD-OK`。提问块标题 `模型在问你`，候选带灰说明，末行 `自己回答…`，提示行 `↑↓ 选择 · Tab 自己回答 · Enter 确认 · Esc 取消`。
    **本刀没做的**：`allow-session` / `modifiedInput` / `riskLevel` 上确认条（`spec/permission-response.md` 决策 1–4 的接线）；`run`/`server` 的 `guardianConfirm`（headless 没有人可问，刻意不接）；一屏多问题（`questions[]` 批量）。

59. ✅ **会话装配从 `tui.ts` 搬到 `tui/session.ts`**（2026-10-19，刀59） —— 刀58 加完 `tui.ts` 变成 **809 行**，撞上源码预算（800 行红线，`check-source-budget` 当场报 `[new-boulder]`）。
    **为什么是拆而不是入账**：账本是给「确实只能这么大」的文件留的口子，而 `tui.ts` 里这段（`Session` 类型 + `buildSession` + `runOpts`，128 行）是**唯一能整块搬走且不增加耦合**的部分——它讲的是「这次会话由哪些零件组成」（装配、通道、预算、压缩、计划档），与剩下的「面板接线、命令分派、回合生命周期」不是一件事。搬完 `tui.ts` 682 行。
    **两处结构门跟着改（这是拆文件的真代价，也是它们该做的事）**：① `entry-wiring.test.ts` 的入口清单从「一个文件」改成「**入口的文件集合**」——门要看的是「这个入口接上了没有」，不是「接线写在哪个文件里」；把符号搬到没人读的新文件里照样红（已变异验证：把 `session.ts` 从 tui 的集合里去掉 ⇒ `onInterruptedTurn`/`onIgnored` 两条红）。② `corruption-policy.ts` 的 `TRUTH_READ_PATHS` 新增 `tui/session.ts`（续跑时回读标题是一个**新的读点**；拆文件不等于拆掉登记），计数 23 → 24。

60. ✅ **回合跑着的时候按回车 = 排队**（2026-10-19，刀60） —— 用户在同一段对话里问的第二件事：「而且当前tui没有支持队列机制」。
    **现场**：`app.ts` 的 `submit` 第一句是 `if (!text || busy) return` —— 一轮跑起来之后，用户在输入区打了下一句、按回车，**屏上什么都没发生**。这比拒绝更糟：没有回执，用户只会再打一遍（然后这一遍也丢掉）。参考 `claudecode`：跑着时回车入队、本轮结束依次发出（**出处**：`claudecode` 的 `src/utils/handlePromptSubmit.ts:318-345` 在 `queryGuard.isActive` 时 `enqueue({value: finalInput.trim(), mode, …})` 并 `onInputChange('')`；`src/utils/messageQueueManager.ts` 是模块级统一队列 + `useSyncExternalStore` 快照；`src/utils/queueProcessor.ts` 在两轮之间排空。**与它不同的三处，见本条目末尾「与参考实现的差异」**）。
    **落地**：新增 `tui/queue.ts`（纯函数：`enqueue` / `dequeue` / `queueLine` / `MAX_QUEUE = 20`）；`app.ts` 把「提交」拆成 `submit`（判 `busy`）与 `发出`（不判 `busy`，是**一个回合的起点**，用户提交与队列发车共用），再加 `跑完一条`（在 `props.run(...).then` 的**成功与失败**两条路上都调——失败也发下一条：排着的是用户的下一步，不是这一轮的补偿）。队列用 `useState` 画、用 `useRef` 存**同步副本**（`.then` 里跑的是上一轮 render 的闭包，读 state 只会拿到旧值 ⇒ 连排两条时第二条永久卡住）。
    **四条取舍**：① **命令（`/xxx`）与 `!` 也入队**——语义单一（「跑着时回车 = 排队」没有例外），而它们不占 `busy`，所以 `发出` 里发完要**立刻**看队列的下一条（否则排着的第二条命令要等一个不存在的「下一轮」）；② **排队那句等真发出时才进输入历史**（否则 `Ctrl+R` 里会出现一句从来没发过的话）；③ **入队时清空输入区**（留着会让用户以为没生效）；④ **上限 20 条且满了不丢老的**——拒新的、并回一条系统消息说清「没排上」，因为「排上了」是已经答应过用户的事。
    **读数**：输入区上方一行 `⏸ 排队 1 条 · 本轮跑完依次发出 · 下一条：…`，队空时**一个字符都不画**（高度算式也是照 `null` 算的）；窄终端**按宽收档**到 `⏸ 排队 N 条`（40 列仍然要知道有没有排队），连短档都放不下才不画。裁切按**显示宽**（`text-width.ts`）——按 `length` 裁会让中文摘要实际占 1.5~2 倍列数 ⇒ ink 折行 ⇒ 多占一行而这行高度只算了 1 行 ⇒ 消息区被顶出屏幕（刀29 那类账）。
    **判据**：`tui-queue.test.ts` 11 条（FIFO 且不改原对象、队空无下一条、空白句不入队、满了如实 `full` 且老的一条不丢、名次从 1 起、队空不画、三件事说清、按显示宽不超宽、窄终端收档、太窄不画、多行压成一行）；真 pty e2e 一条：第一轮真拖 3s（`slow` mode）→ 期间再打一句回车 → 屏上出现队列条 → 本轮结束后第二句**作为用户条目上屏**且**真到模型**（mock 记录的请求体里，含第二句的那次请求**已经带着第一轮的回答**——这同时证明它是「本轮之后」发的，不是并发塞进去的）。
    **变异验证 3/3**（实跑并已还原）：① 忙时改回 `return` ⇒ e2e 红（等不到队列条，21s 超时）；② `.then` 里删掉 `跑完一条()` ⇒ e2e 红（第二句永不发出，41s 超时）；③ 队列条改回按 `length` 裁 ⇒ 单测 2 条红（显示宽超了）。
    **真帧**（110×32）：跑着时 `❯ 把权限相关的测试跑一遍` 下面紧跟一行 `⏸ 排队 1 条 · 本轮跑完依次发出 · 下一条：跑完顺手把失败的用例列出来`，状态栏 `运行中`；本轮结束后同一屏变成两条用户消息 + 两条 `● 干完了。`，状态栏回 `空闲`。
    **与参考实现的差异（三处，读了源码之后记的）**：① **没有优先级档**——`claudecode` 的队列是 `now > next > later`（`later` 留给任务通知/子代理消息，避免用户输入被系统消息饿死），我们只收用户输入，一种来源就一个档，纯 FIFO；② **一条一轮，不批量排空**——`claudecode` 的 `queueProcessor` 会把**同 mode** 的多条一次交给 `executeInput`（每条各成一条用户消息），我们每次只发一条：一轮 = 一次 `run`，合并会改变上下文形状；③ **不落盘**——`claudecode` 每条入队/出队都 `logOperation` 进 sessionStorage（`queue-operation` 事件），我们的队列是内存态。另外 `MAX_QUEUE = 20` 这个上限是**我们自己的取舍**（参考实现里没找到上限）。
    **本刀没做的**：队列**落盘**（进程退出即散——没有跨会话的草稿队列这回事）；一次进多条（`Ctrl+Enter` 之类）；队列里单条的编辑/删除（要删就打断本轮，队列是「已经说过的话」）。


61. ✅ **确认条的问句要有对象**（2026-10-19，刀61） —— 用户贴了一张确认条截图（只有一行 `执行项目自定义 npm 脚本可能运行任意代码或产生副作用，需确认这些脚本的具体内容。`），配的原话是「这种东西是根据项目，根据场景展示问题，你不能写死，客户都不知道什么问题」。
    **先把事实说清**：那句话**不是仓里的常量**（全仓 grep 不到），是审查模型现生成的 `reasoning`——同一条 `node ./check.mjs` 在自审日志里被 review 了两次、给了两句话，这就是它不是写死的证据。**但用户的感受指向一个真缺陷**：问句的主体是模型的一整句自然语言，里面**没有核对对象**（哪条命令、哪个文件、它会跑什么），用户只能闭眼按 y。
    **落地**（`guardian.ts`）：问句改成两段——第一段从**调用入参**取事实（`动作要点`：`要执行：<命令>` / `要写文件：<路径>` / `要改文件：<路径>（N 处）`），第二段是审查模型那句疑虑（`Guardian 的疑虑：…`，**退到末行**）。命令压平（换行会把一条命令读成两条）、超长截断留 `…`。
    **「根据项目」那半句**：`npm run build` 这四个字对用户没有信息量，真正的动作写在项目的 `package.json` 里 ⇒ `npmScriptBody` 按 `<cwd>/package.json` 的 `scripts` 现查，印成 `脚本「build」在 package.json 里是：rm -rf dist && tsc`。认 `npm|pnpm|bun run X`、`npm test|start|stop|restart`、`yarn X`/`yarn run X`；前置 `FOO=1` 与带路径的程序名都忍。读不到/没这脚本/JSON 坏 ⇒ **只印一行**（宁可少一行，不可编一行）。它**不判安全**，只负责说清「是什么」。
    **同类缺口一并补**：`policy.ts` 两处「目录目标无法静态判定，需确认」原来不写是哪条命令（用户同样不知道在问什么），现在都带 `bash 命令「<command>」`。
    **判据**：新增 `guardian-action-facts.test.ts` 24 条（识别十种命令形状 / 五种不像的 / 查得到与查不到 / 没 cwd / JSON 坏 / 空白体 / 两行事实 / 多行压平 / 超长截断 / 写·改·多处 / 入参缺 command 也照实说）；`guardian-loop.test.ts` 那条从「含工具名 `write_file`」改成「第一行**逐字**等于 `要写文件：<TARGET>`」；真 pty e2e 从 `工具 bash 需要你拍板` 改成 `要执行：echo GUARD-OK` + `Guardian 的疑虑`。
    **变异验证 2/2**（实跑并已还原）：`动作要点` 不查 `package.json` ⇒ 2 条红；问句退回工具名 ⇒ e2e 红。
    **真帧**（110×32，真 pty）：块里三行 —— `需要你确认` / `要执行：echo GUARD-OK` / `Guardian 的疑虑：会读 .env 的元数据`，下面是 `1. 允许这一次` 与 `❯ 2. 拒绝`。
    **本刀没做的**：`edit`/`multiedit` 不印 diff（正文上限 4 行，塞 diff 会把对象挤掉——要看内容走工具卡）；`make`/`just`/`sh build.sh` 这类间接动作不追（各有各的文件格式）；没把策略侧十几个 ask 分支统一改成「从入参装配问句」（那要改 `AskRound` 的形状）。


62. ✅ **危险模式能在 TUI 里开关**（2026-10-19，刀62） —— 用户的原话就一句：「可以在tui里改吗」。
    **现场**：刀57 的危险模式是**启动期装配决定**（`DALUO_DANGER=1` ⇒ 不挂 Guardian + 档位钉 `danger-full`）。想关掉审查只能退出重开；而「这一轮我信它，让它自己跑」是个**运行中**的判断——现在它被一个环境变量卡在进程启动那一刻。
    **关键约束**：装配期挂上去的 listener **摘不掉**（`ctx.on` 只加不减）。所以运行中开关**不是**「假装没挂」：给 `createGuardianListener` 加 `enabled?: () => boolean`，每个高风险动作现问一次；关着就 `next()` 直接放行。**看得见真相**比「报告里少一行」更接近事实——插件汇报仍显示 `guardian 已装载`，`/status` 说明「本会话被绕过」。
    **档位**：`cli-shared.ts` 里 `profile` 是常量、`esc` 是可变的，于是加 `getProfile()`（危险模式 ⇒ `danger-full`，否则现读 `esc`）并把它交给 `assembleDecisionContext`；`setDanger` 只改一个进程内布尔 ⇒ 下一个动作立刻生效，不用重装配。
    **三条纪律**：① **开要问人**——改的是安全面，一个命令把审查关掉不该无声发生；② **关不问**——往安全那边走的一步不该还要人点头；③ **两条都出声**，且说清「还留着什么」（`policy 硬墙与工具校验仍在`），否则用户会以为整个会话不设防。
    **确认条的选项文案跟着场景走**（刀61 那笔账的延续）：这条路**不是**工具调用，缺省那两句（`允许这一次` / `执行这次调用`）摆在一条**开关**的确认条上是答非所问 ⇒ `confirm(question, 确认选项?)` 只换文案、**位置语义不动**（`[0]` 允许 / `[1]` 拒绝），焦点仍落在「保持现状」。
    **看得见**：状态栏**必留**段最前面 `⚠ 危险`（窄终端也只丢可选段，这记号丢不掉）；`/status` 多一行 `危险模式 开（本会话）：…`。关回来记号消失——「关掉了」不该只体现在一条回执里。
    **判据**：`guardian.test.ts` 2 条（`enabled` 恒 false ⇒ **请求数为 0**，用自建计数 `fetchMock` 断言——「没调 LLM」只能靠请求次数证明；可变开关先关后开 ⇒ 先 success 后 error）；`guardian-loop.test.ts` 1 条（真装配 + 真 runner：`guardianEnabled: () => false` ⇒ 审查 0 次且文件真写）；`session-setup.test.ts` 1 条（`read-only` → `setDanger(true)` → `danger-full` → `setDanger(false)` → `read-only`）；`tui-prompt.test.ts` 1 条（选项可覆盖 + 不覆盖时缺省两句一个字不动）；`tui-status-bar.test.ts` 1 条（进必留、摆在最前、窄终端仍在、关着不占字）+ `tui-sessions.test.ts` 1 条（面板那一行有值就说清范围）；真 pty e2e 1 条（确认条三件事 + 选项文案 + `y` → 状态栏记号 → `/status` 行 → `/danger` 关回来 → 记号消失）。
    **变异验证 4/4**（实跑并已还原）：① `enabled` 忽略 ⇒ 3 条红；② 开不弹确认（`Promise.resolve(true)` 顶掉 `deps.确认`）⇒ e2e 红（`等不到「确认条上屏」`，20.8s）；③ 选项文案不覆盖 ⇒ e2e 红（`expected … to contain '本会话内绕过 Guardian 审查'`）；④ `⚠ 危险` 挪进可选段 ⇒ 状态栏判据红（窄终端被裁掉、次序也不对）。
    **真帧**（110×34，真 pty）：
    ```
    ╭────────────────────────────────────────────────────────────────────────────────────────────╮
    │ 需要你确认                                                                                 │
    │ 开启危险模式：Guardian 审查被绕过、权限档固定 danger-full？                                │
    │ 只影响本会话（退出即恢复）；policy 硬墙与工具校验仍在                                      │
    │                                                                                            │
    │   1. 开启危险模式  本会话内绕过 Guardian 审查，档位固定 danger-full                        │
    │ ❯ 2. 保持现状  不开，审查与档位都不动                                                      │
    ╰────────────────────────────────────────────────────────────────────────────────────────────╯
    ```
    按 `y` 后消息区一条 `⚠ 危险模式已开启（本会话）：…`，状态栏变成 `⚠ 危险 · m · 空闲 · plan auto · ↑0 ↓0 tok`；再打 `/danger` ⇒ `危险模式已关闭：Guardian 恢复审查，权限档回到环境里那份（DALUO_PROFILE）`，状态栏回到 `m · 空闲 · plan auto · …`。
    **本刀没做的**：**不写设置**（退出即恢复 `DALUO_DANGER` 那份——「永久关掉」该是一次显式的启动决定，不该被某个命令悄悄做进配置）；不加 `allow-session` 之类的中档（档位仍只有 `danger-full` 一档，粒度的活归 `spec/policy.md`）；headless 没有确认通道 ⇒ 开不起来（`confirm` 恒 false，fail-safe）。


63. ✅ **同一个调用连续第 3 次 ⇒ 问人一句**（2026-10-19，刀63） —— 这一刀的**界面**只有一句确认条，落点在 core
    （`spec/repeat-reminder.md` 演进节有完整口径）。写在这里是因为它回答了 TUI 的一条既有缺口：**用户对死循环零知情**——
    `[3,5,8]` 的提醒只发给模型、熔断要到 12，中间那段「模型在被提醒、账单在涨」的时间里屏上什么都没有。
    确认条沿用刀58 那一条通道（同一个 `confirm`），所以**没有新的 UI 代码**：问到的是「哪个工具 + 哪份入参摘要 + 世界没有变」，
    选项仍是「允许这一次 / 拒绝」。批准后记住指纹（本次连续重复不再问），拒绝后后续同指纹直接回 error（不反复弹同一张条）。
    **判据**：10 条单测 + 3 条真装配闭环在前述 spec；TUI 侧只由 `tui-interactive-e2e` 的既有确认条判据覆盖（同一条通道）。

64. ✅ **`/allow-dir` 显式加只读根**（2026-10-19，刀64） —— 现场是模型读兄弟仓的绝对路径，屏上回一句「仍被拒（路径在允许工作目录之外）」，
    而用户就坐在同一个终端里，却没有一条命令能当场把那个目录加进来（此前只有重启改 `DALUO_SKILL_ROOTS`）。
    上游两家都有：claudecode 的 `/add-dir`、opencode 的 `external_directory`。
    **命令面**（`panels.ts` 的 `allowDir`）：无参**列现状**（空态也给用法，不留一片白）；带路径就加；
    `--save` 写进设置 `permission.readRoots` 并把**文件名**回执出来。三种坏输入（相对路径 / 不存在 / 不是目录）分别如实报，失败不留半个条目。
    **三条纪律**：① 回执必须说「**只加读**」（`write`/`edit` 仍只认工作目录）——否则用户以为加了目录就能改那儿；
    ② **不问确认**（与 `/danger` 相反：路径是用户自己打的，命令本身就是授权动作，再问一遍只是摩擦）；
    ③ `--save` 的落点要如实说（跨项目永久 + 怎么撤回）。
    **腾地方**（顺手的一笔）：`app.ts` 顶在 800 行红线上，加这条命令前先把「状态栏/`/status` 同一份素材」那段纯装配搬去
    `tui/status-facts.ts`（`状态素材` 变成一次薄调用），腾出的行数正好装下这条命令的接线——**不靠把红线调高**。
    **判据**：真 pty e2e 一条（空态含用法 → 不存在 → 相对路径 → 加成功（含「只加读」「重启即消失」）→ 再列看得见 → `--save` 回执含 `permission.readRoots` 且盘上有值）；
    真值层面（加完读真放行 / 写仍旧拒 / 跨会话持久 / 根与技能根合并）四条在 `session-setup.test.ts`。


65. ✅ **补全游标跟着输入归零**（2026-10-19，刀65） —— 发现方式：刀64 加了一条命令（`/allow-dir`，字母序第一），
    `tui-interactive-e2e` 的刀9 那条判据随后红了：`/e` 里游标停在 `/export`（第 2 条），退格回 `/` 再打 `he`，
    Tab 采纳成了同一位置的 `/theme`，`/help` 从手边滑走。**这是真 bug，不是判据里的隐含假设**：`menuIdx` 是个**下标**，
    而它指的那张候选表每敲一个字就重过滤一遍——下标不动、表变了，它就落在另一条身上。刀64 之前不显形，
    只是因为当时「第 2 条」在两张表里恰好是同一支候选（游标错位一直存在，只是没被观测到）。
    **修法**：文本变了就 `setMenuIdx(0)`（`app.ts` 一行 effect）。`↑↓`/翻页**不动文本** ⇒ 游标照旧，刀56 的开窗滚动不受影响。
    **判据**：刀9 那条 e2e 的 Tab 一步**原文没改**（它本来判的就是「按下去落在 `/help` 上」），是产品被修正；
    同一条里原来「谁带 `▸`」的断言换成**排序契约**（前缀命中的 `/exit` 在前、只是含 `e` 的 `/clear` 在后）——
    游标落点是 UI 的偶然，加一条命令就换人，把它钉进测试等于每次加命令都要改判据。


67. ✅ **权限确认条摆出选项表**（2026-10-19，刀67） —— 补齐的是**早被登记**的缺口（`spec/policy.md` 那句
    「TUI 只给两档，所以 `可会话记忆: true` 读不出效果」）：`allow-session`、会话账本（`SessionGrants`）、
    dispatch 的读门三样早就做完了，但结构化通道**只在 `daluo serve` 有呈现面**，CLI/TUI 走的是 legacy 布尔
    `askUser` ⇒「本会话总是允许」在交互式入口是一句空承诺。
    **改动的四处**：① `cli-shared` 在装配层建一份 `sessionGrants`（两处各建一份 ⇒ 批了写进一份、判定看另一份）；
    ② `tui/session.ts` 在 `buildSession` 包一层 `askPermission`（选中 `allow-session` ⇒ 记账），`runOpts` 同时递
    读门；③ `prompt.ts` 新增 `askPermission` 桥（请求方的选项**原样摆出**，只丢 `modify`——确认条没有编辑输入的位置）；
    ④ `PromptReply` 改成 `{ kind:'permission'; optionId }`，**按 id 取义**。
    **顺手修掉一个真实误触面**：改前确认条按**位置**取义（`[0]` 允许 / `[1]` 拒绝），多出第三档之后
    位置不再承载语义——`2`（第二项）= 一次会话授予，而 `n` 会**放行并记下「本会话总是允许」**。
    现在 `y`/`n` 按 id `findIndex`、初始游标落**末位**（拒绝恒在末位）、没有 id 的候选当拒绝收。
    **判据**：真 pty e2e 一条（`read-only` 档 + `mock-llm.mjs` 新增的 `tool-twice`）——三档都在、默认焦点在「拒绝」、
    `modify` 没摆上来；按 `2` 之后第一条真跑（`PERM-1-DONE`）、**第二条不再问**直接跑（`PERM-2-DONE`），
    全程只按一次键。键位契约（`y`/`n`/数字/末位游标/空表/未知 id）另在 `tui-prompt.test.ts` 里钉了 8 条。
    **变异 3/3**：摘掉 `askPermission` / 断开读门 / 游标改回第一项，各自红在对应的那一条断言上。


68. ✅ **确认条第四档「总是允许（写进设置）」**（2026-10-20，刀68） —— 刀67 把选项表接上之后，屏上的三档是
    「允许一次 / 本会话总是允许 / 拒绝」：**重启就忘**，于是「这条命令以后别再问我」只能每次都点一遍。
    这一档把它变成一次点击：规则**由请求方预置在选项的 `effect` 里**（`policy` 算——它才知道 bash 的命令前缀、
    跨根读的目录），桥层只把 `effect.rule` 原样交出去，`tui/session.ts` 的 `落实持久应答` 负责**先落盘、成功了才
    按放行收尾**。落点是用户设置 `permission.rules`（与刀66 读的、刀64 `/allow-dir --save` 写的是同一处），
    并且**先 push 进 policy 那份同一个数组**——否则用户刚点完「以后不问了」，本会话下一次还得再问。
    **`app.ts` 一行没动**（792 行，贴 800 红线，也确实不需要改：这一档不引入新的呈现结构）。
    **失败不静默降级**：写不进设置 ⇒ 回 `deny` + 一句带错误原文与两档备选的人话，经 dispatch 落进**工具结果**
    （消息区与模型都看得见）。按钮上写的是「总是允许」，做不到就如实说——降级成一次性会让用户以为下次不问。
    **判据**：真 pty e2e（`read-only` + `mock-llm.mjs` 新增的 `tool-same-twice`，**同一条**命令跑两次）——
    第三档在屏、说明含 `permission.rules` 与「撤销」、按 `3` 后整屏 `PERM-DONE` 计数 = 2、盘上那条规则**逐字相等**。
    *为什么不是 `tool-twice`*：会话授予按**工具**记、持久规则按**命令前缀**记；两条不同命令第二次本来就该问。
    失败分支在 `tui-permission-answer.test.ts` 单测（`落实持久应答` 抽成导出函数就是为了这个）。
    **变异 3/3**：不声明 `可持久化规则` / 只写盘不 push 内存 / 失败静默 `allow`。


69. ✅ **`/permissions`：看/删生效的权限规则**（2026-10-20，刀69） —— 刀67b 让规则**写得进去**了，但终端里
    **看不见、删不掉**：手滑点错一次（比如批了一条过宽的命令）此后一直不问，补救只能退出去开编辑器。
    这一刀把副作用那一半补上：不带参数列出两组——设置里的规则（`permission.rules`，跨会话）与本会话的
    授予（刀67 的账本，重启即消失）；`rm <序号>` 删设置里第 n 条（内存 `splice` + 盘上**按内容**过滤），
    `revoke <工具>` 撤本会话授予。
    **两个方向必须说清**：删 `allow` 是收紧（以后重新问），删 `deny` 是**放宽**（以前被拦的会走到确认）——
    同一句「已删掉」在两种方向下后果相反，所以回执分两句、放宽那句带 `⚠`。
    **不问确认**：撤权本身就是往收紧走（与 `/danger` 相反），再问一遍只是摩擦。
    **`app.ts` 只多了两行**（一条 `case` + 一行 deps 接线，它已在 799/800 行）：命令面在 `panels.ts`
    （`permissions` + 纯函数 `权限总览`），装配面在 `cli-shared.ts`（`permissionRules` / `removePermissionRule`）。
    **判据**：壳 11 条（两组与寿命、空态给下一步、1-based→下标、两个方向的回执、越界不动装配层、
    删失败要明说「仍在生效」）、装配层 3 条（删一条 ⇒ 同会话重新问且另一条仍不问 / 盘上被手改过按内容删 /
    越界一个不动）、真 pty 一条（列出 → `rm 2` 说「放宽」→ 盘上只剩一条 → `/clear` 后再列也确实少了）。
    **`P1-04` 起每行还附规则自证**（`自证 2/2` / `自证失败：反例「…」被命中` / `无自证（原因）`），
    只给写了 `examples` 的规则附注（判定在 core，壳只排版；`spec/policy.md` 的「规则自带自证」演进节）。
    **变异 3/3**：只删盘不删内存 / 盘上按下标删 / 回执方向判反。


70. ✅ **消息区渲染缓存：AI 输出时滚动不再卡**（2026-10-20，刀70） —— 现场（用户实机）：
    「在 AI 输出内容的场景下滚动，会卡」。量出来是两个原因叠在一起（200 条消息 / 5257 行 / 108 列）：
    **① 滚动路径把 `bodyLines` 调了两遍**（一遍算滚动上限、一遍渲染视口），每遍都是全量重折行 +
    全量 markdown 拼装 ⇒ 滚一格 **17.7ms**、滚 20 格 **353ms**；触控板一次手势连发十几格，于是拖一下就掉帧。
    **② 流式每帧同样全量** ⇒ 每帧 **10.3ms**，30fps 节流下每帧预算 33ms 被吃掉三分之一，与滚动叠加更明显。
    **修法：两级缓存 + `entries` 不可变。**
    - **条目级**（`WeakMap<TuiEntry, …>`）：一条内容没变就复用它的行；
    - **整块级**（`WeakMap<readonly TuiEntry[], …>`）：滚动只改 `scrollTop`/`follow`，`entries` 引用不变
      ⇒ 整段行一次命中，`bodyLines` 在滚动路径上退化成 O(1)；
    - 键里必带 **`主题.name` + `宽`**：只按引用会跨主题/跨宽端出旧 ANSI（刀19/刀31 各踩过一次）；
    - **残尾 `streamTail` 不进缓存**：那一截每帧都在长，进缓存就等于每帧让整块失效（正是修改前的样子）。
    **前提是 `entries` 必须不可变**——这条不是顺手做的美化，是缓存的正确性条件：缓存按**引用**认
    「内容变没变」，原地改会让引用不变而内容变了 ⇒ 端出上一帧，且屏上查不出原因。改之前本文件确实
    **不是**不可变的（`next.entries.push` 浅拷贝后原地推、`last.text += delta` 原地拼）。这一刀把八处
    （`submitUser` / `applyStreamDelta` / `applyReasoningDelta` / `finishAssistant` / `pushSystem` /
    `固化流式尾` / `pushToolCall` / `resolveTool`）一并改成「换新数组 + 换新对象，前缀引用不动」——
    只有尾部那一条换对象，正是条目级缓存能只失效一条的原因。顺带也是 React 纪律下该有的样子
    （`setModel` 前后同引用会让消费方漏掉更新）。
    **实测（同一脚本、同一夹具，只切缓存开关）**：滚动 20 格 **353.4ms → 0.0ms**、流式 **10.3ms/帧 → 0.2ms/帧**；
    新增一条消息后的整块重建 **0.23ms**（410 条 / 5819 行，条目级全命中，只剩拼接）。
    **诚实的边界**：①「一条回答本身写到 393 行」时流式仍是 **0.6ms/帧**（缓存帮不上——那一块每帧都在变，
    但这个量级在 30fps 下可以接受，故不做虚拟化）；② 首帧（或换宽/换主题后的第一帧）仍是全量 **约 190ms**，
    那是躲不掉的一次成本。
    **判据**（`test/tui-body-cache.test.ts`，9 条）：滚动后 `bodyLines` 返回**同一数组引用**、滚动路径连调
    20 次零重算、流式一帧只让尾部一条失效（条目命中 60 / 未命中 1，**精确值**）、主题与宽都进键、残尾不进缓存；
    外加 `entries` 不可变的 4 条（`submitUser` / `applyStreamDelta` / 四个变更函数连调后原 model 一字不变 /
    工具结果换对象且别的条目引用不变）。
    **变异 4/4**：去掉整块缓存（滚动两条红）/ 去掉条目级缓存（流式那条红）/ `submitUser` 改回原地 push（红）/
    `finishAssistant` 改回原地改 `running`（红）。观测口是 `屏幕缓存统计`（`命中`/`未命中`/`条目命中`/`条目未命中`，
    只给测试判「缓存到底有没有生效」，不进任何面板）。
    **为什么不引虚拟化**：参考里 `dsh-TUI` 的做法是「小项目用行数硬上限替代完整虚拟化」——本仓量级下
    缓存已把滚动做到 0.0ms，虚拟化要额外维护「哪些行在窗口里」的模型（行高随折行变），收益不抵复杂度。
    **连带**：两张缓存表 + 统计计数器都是模块级可变状态，按 `CLAUDE.md:34` 当场登记进
    `IN_PROCESS_STATE`（`spec/in-process-state.md` 的演进节记了这一刀）——这道闸两次实战命中都是
    「新加模块级可变状态 ⇒ `npm test` 立刻红」。登记时还量到检测器的**一次漏报**：`屏幕缓存统计`
    （`const X = { … }` + `X.字段 += 1`）不在 R1–R3 射程内，故同一 commit 补了 **R4** 口径（含正负例）。


71. ✅ **`/allow-dir rm <序号>`：可读根也能撤，且来源要说清**（2026-10-20，刀71） —— 刀64 只能加：
    加错一个目录（或加了整棵 `~`）之后只能退出去改设置/改 env 再重启。这一刀补「撤」。
    **上游没有可比对象**（`wave-agent`/`claudecode` 的 `/add-dir` 都只加，列表是裸路径）——
    正因为没有，「删了到底算不算删掉」得我们自己说清，而这正是难点所在。
    **同一份清单里的目录来自三个寿命不同的地方**：技能根（`DALUO_SKILL_ROOTS`，env）、设置
    （`permission.readRoots`）、本会话（`/allow-dir` 加的）。于是「删掉第 2 条」的后果按来源分三种，
    其中**技能根那份删得掉、下次启动原样回来**——不说清就等于骗人（问题在下一次启动无声复现）。
    落地：装配层记 `根来源`（与 `可读根` 同序同集）、`readRootsWithSource()` 交明细、
    `removeReadRoot(序号)` 内存 `splice` + （来自设置的）盘上**按内容**删；文案抽在
    `cli/src/read-roots.ts`（`可读根总览` / `可读根删除回执`，纯函数，同 `权限总览` 的手法）。
    顺带修掉刀64 留下的一处同类缺陷：`--save` 原先拿**装配时的旧快照**写盘，用户中途手改设置会被覆盖。
    **判据**：壳 + 文案 12 条（三种来源三句后果 / 盘上没找到要如实说「未改动」/ env 与设置重叠两句都要 /
    `rm` 的 1-based→下标 / 坏参数不动装配层 / 删失败明说「可读根没动」/ 目录名恰好叫 `rm` 仍是「加」）、
    装配层 +4（删完**同会话读那里重新问人** + 盘上少了 + 新会话不再带；来源分得清且技能根删了下次还回来；
    越界一个不动；手改过盘按内容删）、真 pty 一条（加两条 → 列出带来源 → `rm 1` → 盘上只剩一条 →
    `/clear` 后再列确实少了 → `rm 9` 说「没删成」）。
    **变异 5/5**：只删内存不删盘 / 盘上按下标删 / 来源标错 / 回执删掉 env 那句 / `rm` 不真删。
    **新坑（假绿的又一形态）**：e2e 里连加两条时 `waitFor(includes('已写进设置'))` 在**第一条**的回执上
    就满足（同期状态还没变就通过）——同步点必须带本轮标识。
    详情（含上游对照与五条取舍）见 `spec/permission-response.md` 演进「刀71」。

72. ✅ **粘贴图片：`Ctrl+V` 贴剪贴板（没图就粘文本）、粘路径也当图**（2026-10-20，刀72） —— 现场是「`dsh-TUI` 支持粘贴图片」
    （实读：`dsh-TUI` 的 `src/utils/clipboard.ts` 三平台读剪贴板、`pastedImagePath.ts` 认路径、
    `composerImageTokens.ts` 的 `[Image #N]` 原子 token），而我们在终端里**没有任何一条路**把图交给模型——
    用户只能先存文件再 `/allow-dir` + `read_file`，那太绕。
    **终端的粘贴是文本通道**：`Cmd+V` 由终端应用自己处理，剪贴板是位图时它粘不出东西（VS Code / iTerm2 都一样）。
    所以位图只能由壳自己去问系统要——这就是本刀的核心约束，不是实现细节。
    **两条通道**（都汇到同一个 `[图片 #N …]` token）：
    ① `Ctrl+V` → 读系统剪贴板位图（mac `osascript` 导 `«class PNGf»`、Linux `wl-paste`/`xclip`）。
    raw mode 下 `Ctrl+V` 产生 `\x16`、键**到得了程序**，所以它是**唯一**的键（`Alt+V` 别名按用户裁定删掉，
    理由与代价见下）；同一键在剪贴板没有图时退化成普通粘贴（刀72c）。
    ② 粘贴的文本**恰好是一个图片文件绝对路径**（Finder 复制文件后 `Cmd+V`，多数终端粘的就是路径）→ 当图收下；
    以及「终端发来一次**空粘贴**」也去问剪贴板——那是终端自己啃掉位图后的残迹，若它连空 paste 都不发就没了。
    **`Cmd+V` 本身在 macOS 上永远到不了程序**（它是终端/编辑器的快捷键；VS Code 内置终端里那是编辑器的 `paste`
    命令，一个字节都不往 pty 写）⇒ 它能贡献的只有「粘出来的东西」：路径文本（通道②）或空粘贴（通道②的后半条）。
    这才是本刀真正的边界：**位图必须由壳自己去问系统要**，`Cmd+V` 顶多递个线索过来。
    **`Cmd+V` 为什么连空粘贴都发不出来**（刀72c，读 VS Code 产物确认，不是推测）：
    `TerminalInstance.paste()` 是 `readText()` → 空则退回 `readResources()`（只认复制的**文件**）→
    两者都空就 `_paste(undefined)`，而 xterm 的 `paste('')` 不往 pty 写任何字节。所以「截图 + `Cmd+V`」
    在 VS Code 内置终端里**没有任何信号**能到达程序——不是我们没接，是它没发。
    **想继续用 `Cmd+V` 的唯一路**：让它发 `\x16`（= `Ctrl+V`）。这不是野路子——**VS Code 自己就这么干**：
    `workbench.action.terminal.pastePwsh` 在「剪贴板既没文本也没资源」时执行 `sendSequence {text:"\x16"}`。
    于是本刀把 `Ctrl+V` 做成**双工**：有图贴图、没图就**读剪贴板文本插进来**（mac `pbpaste`、
    Linux `wl-paste`/`xclip`/`xsel`、Windows `Get-Clipboard`）——否则一旦把 `Cmd+V` 绑成 `\u0016`，
    「粘文字」这个习惯当场断掉。要绑就加这一条（`keybindings.json`）：
    `{ "key": "cmd+v", "command": "workbench.action.terminal.sendSequence", "args": { "text": "\u0016" }, "when": "terminalFocus" }`
    ——**代价写清**：`when` 只能判「终端聚焦」，判不出「此刻跑的是 daluo」，所以在同一个终端面板里跑 shell 时
    `Cmd+V` 也会变成 `^V`。因此**默认键就是 `Ctrl+V`**（现在它能粘文本），改键只给坚持 Cmd+V 的人。
    **`Alt+V` 不设**（2026-10-20 用户裁定删掉）：一个键能办完的事不留第二个——多一个别名只会让「按了没反应」
    多出第二种可能（是不是按错键了）。代价如实记账：若某个终端真的把 `Ctrl+V` 也吞掉（Windows 上默认就绑了
    paste），那就只能用「终端原生粘贴」粘文本（图仍走通道②的**文件路径**，或照上面改键让终端发别的字节）。
    落地：`cli/src/tui/paste-image.ts`（读剪贴板 / 认类型 / 读尺寸 / 落盘 / 两条通道的准入，全在纯函数层）、
    `editor.ts` 加 `images` 表 + `insertImage` / `取图片`（token 原子：退格/Delete 整块吞）、
    契约 `message/user.images`（**只记引用**：路径/mime/字节/宽高，字节落 `.daluo/tool-results/user-images/`）、
    投影 `planUserImages` + `to-llm` 的 `用户消息投影`（有图 → `[text, image_url…]` 就地分片，
    **没图的消息保持纯字符串**——老形态一字不改）。
    **五条取舍**：
    ① **终端内不画图**（不做 kitty/sixel）：用户日常是 VS Code 内置终端，两种协议都不支持；而「贴进来能不能发给模型」
    与「屏上画不画得出图」是**两件独立的事**（`dsh-TUI` 也是这么分的）。确认贴对没贴对，靠 token 里的**尺寸 + 体积**。
    ② **不缩图**（同 `read-file.ts`）：超单张上限就拒绝并给出 `sips`/`convert` 一行；偷偷改像素比拒绝更坏。
    ③ **用户图与工具图两个独立预算**（各自 `TOOL_IMAGE_MAX_*`）：用户主动贴的图不该被这一轮工具截的图挤掉，反之亦然。
    ④ **排队（busy 时回车）不收带图的句子**：队列项是字符串，硬排会把图丢掉。不排、不发，草稿留在输入区并说清原因。
    ⑤ **历史回填的 `[图片 #N]` 没有绑定**（`editorFromText` 只还原文本）⇒ 提交时**如实警告**「这一句不会带图」，
    而不是让它看起来像带了。
    **判据**：core 8 条（就地分片 / 无图仍是纯字符串 / 没声明视觉一张不读只说明 / 部分附上说明也在 /
    读不到文件如实说 / 预算先给最近的 / 真文件按字节读 / 事件透传且老日志不建键）、
    `paste-image` 23 条（四种图按字节头认类型与尺寸、认不出的明确 undefined、头截断不编尺寸、
    `file://` 也认、扩展名说谎按头认、不是图片路径的一律不认、落盘不重名、
    剪贴板空 ⇒ 安静 / 不可用 ⇒ 能看懂的话 / 超大 ⇒ 给缩图办法 / 通道二**复制**到 artifact 目录 /
    **只认 `Ctrl+V`（`Alt+V`/裸 `v`/`Ctrl+X` 都不归它，也不白读剪贴板）**、**空粘贴去读剪贴板且不留文本**、普通文本粘贴不白读剪贴板、**无图时退化成文本粘贴**、没图没文本⇒安静）、
    编辑器 9 条（token 上屏 + 绑定、编号递增、取回按出现顺序、无图最安静、回填/手打算遗留、退格与 Delete 整块吞）、
    真 pty 一条（bracketed paste 一段图片绝对路径 → 输入区 `[图片 #1 1×1 PNG …]` → 回车 → **mock 的请求记录**里
    那条 user 消息就地是 `[text, image_url(data:image/png;base64,…)]`）。
    **变异 10/10**：投影吞掉说明（3 条红）/ 去掉「新→旧」反序 / fold 不透传 / 未绑定的 token 也算附件 /
    退格只认粘贴块 / JPEG 宽高偏移读错 / 投影不传用户图（e2e 红）/ **把 `Alt+V` 放回来** /
    **去掉空粘贴兜底** / **去掉「没图就粘文本」的退路**。
    **e2e 的观察点**：不能在**末笔**请求上断言——收尾后自动标题/记忆提取也打同一个 baseUrl，它们不带图（第一次就这么红了）。
    真正的观察量是「所有请求里那条带图的 user 消息」。另：`等请求` 的 helper 原来在记录文件还没创建时抛 ENOENT
    （等待窗内正常现象），一并改成「继续等」。
    上游对照（`dsh-TUI`）：它比我们多两样——`ImagePreviewOverlay` 的 peek 预览与 kitty/sixel 终端内绘制；
    少一样——它的列表/删除那一套我们没有（可读根另有 `/allow-dir rm`）。**借设计不抄架构**：它的 `src/ink/` 自 fork
    与图像协议栈我们不做（VS Code 终端里全用不上）。

73. ✅ **子代理/验证者/成员的工具行要标出「谁在跑」，后台的不许抢主屏**（2026-10-20，刀73）——
    现场：问「TUI 会展示子代理吗」时去实测（假 LLM 跑一次真 subagent），两条都当场现形：
    ① **前台**子代理的工具事件被原样转发进父通道（`runner.ts` 的「父级显示也不断」），于是屏上是
    「主代理莫名其妙调了一堆 `read_file`」——它自己的正文与思考却不转发，只有工具行；
    ② **后台**子代理更糟：父 run 已返回（回合结束、状态栏回到空闲）之后，它的事件还在往父通道推
    （实测主 run +77ms 返回、+238ms 仍收到 `read_file`）。而那些 `toolCallId` 在**父会话日志里根本不存在**
    （它们在子会话的 jsonl 里）⇒ 屏上有行、日志里没有，重开会话就消失。
    **修法（归属随事件走 + 后台静默）**：
    ① `onToolCall`/`onToolResult` 的载荷加可选 `agent: { kind: 'subagent'|'workflow-node'|'teammate'|'verify'; id; label? }`
    ——`undefined` 就是「主代理自己」。`kind` 与 `AskOrigin.kind` 同族（同一套「谁在问」的身份概念），
    多一个 `verify`（验证者不发起提问，但它的工具同样跑十几分钟）；`label` 取 `origin.agentType`（角色名）
    否则 `origin.description`（派活那句话）——**id 是 `sub-<uuid>`，对人没有信息量，不给用户看**。
    ② 三处转发各自打标：子代理 / 验证者 / 团队成员（此前三处都是裸的 `onToolCall: input.onToolCall`，
    等于把三种来源混成一条流）。
    ③ **后台子代理传 `静默: true`**：它的 `onToolCall` 只喂自己的看门狗，**不**外发给父。后台的进度该由
    `task_list` 查（`async-agent.ts` 头注原本就写着「没有人看得见」），而不是混进主消息流。
    渲染：子执行体那一行换字形 `↳` 并在正文前标「子代理 log-forensics ·」，**主代理那一行一个字都不变**。
    `label` 裁到 20 列——一行里先说「谁」、再说「做什么」，谁的部分不该把做什么挤掉。
    **判据**：core 2 条（前台事件带 kind/id/label，且主代理自己的不带；后台子代理**一条都不进**父通道——
    主 run 返回后再等 900ms 断言）/ cli 5 条（子代理行换字形带标签、主代理行不退化、验证者与成员各有叫法、
    长 label 会裁、没 label 退回中文名且不印 id）。
    **变异 4/4**：去掉子代理转发的 `agent` ⇒ 前台那条红；去掉 `静默` 闸 ⇒ 后台那条红；
    去掉渲染里的「谁」前缀 ⇒ 5 条里 4 条红（只剩「主代理那行不退化」那条仍绿，它本来就是反例侧）。
    **诚实的边界**：这些行**不在主会话日志里**（子会话有自己的 jsonl）——它们是「当下进度」不是「历史记录」，
    所以重开会话/回滚到历史就看不到，这是对的（否则屏上就有一条日志里没有的行）。
    后台子代理的**常驻读数**（还剩几个在跑）本刀没做，仍是 `task_list` 一条路（刀73b 补上）。

74. ✅ **后台子代理要有常驻读数：屏上得说「这一轮结束了，但还有 N 个在跑」**（2026-10-20，刀73b）——
    现场是刀73 的尾巴：后台子代理**不再往主屏冒行**了（那条修得对），于是屏上变成了另一种假话——
    回合收尾、状态栏读「空闲」，而三四个子代理还在烧钱，**`Ctrl+C` 也打不断它们**（那是别的会话）；
    想知道「还剩几个」只有一条路：让模型去调 `task_list`（或者自己去翻 `~/.tmp/daluo-subagents/`）。
    **修法**：
    ① core 开一个**只读面** `runningBackgroundSubagents()`：只给 `{ id, label? }`，只数 `running`。
    为什么不让 UI 直接摸 `asyncAgentRegistry()`：那只手上有 `stop`/`send`/`spawn`——只想画一个数字的地方
    不该顺手能停掉任务；而「跑完的也算进去」更是另一种假话（数字不降 = 用户以为卡住了）。
    ② 名字：`AsyncAgentTask.label` + `spawn(run, agentId, label)`。`subagent` 工具传 `agentType ?? task`
    （**有角色用角色名，没角色用派活那句话**）——`sub-1a2b` 这种 id 对人没有信息量。
    ③ cli 侧 `background-agents.ts`：`采后台读数()`（可注入数据源）+ `use后台读数()`（**500ms 轮询**，
    **只在 id 批次变了才 setState**——不比较的话每 500ms 重渲染整个 app，那是看得见的卡顿）。
    为什么是轮询而不是订阅：registry 是**进程内运行态**（`spec/async-subagent.md` 的豁免语义），
    给它加订阅等于给运行态加一套生命周期（谁注册、何时退订、泄漏怎么办），而这里要的只是半个数字。
    ④ 状态栏一格（**可选段的第一位**，紧跟忙闲）：一个时印名字 `↳ log-forensics`（裁 16 列），
    多个时只报数 `↳3 后台`，**没有就一个字都不多**（不印 `0`——那和 `ctx 0k/128k` 是同一种假话）。
    ⑤ `/status` 面板：**一条一行**，label 位置放的是 **id**（`后台 sub-a`）——那是 `task_list
    task=subagent:<id>` 与 `subagent_stop` 的入参，而这一段恰恰是「我想叫停其中一个」时会来看的地方。
    **判据**：core 3 条（跑着的算/停掉的不算、失败与跑完不算、subagent 工具真把名字交给读数）/
    cli 12 条（没有就一个字不多、一个时报名字、多个只报数、没名字不编也不印 id、裁 16 列且不折行、
    窄宽度时它最先留下、`/status` 一条一行、装配这**一跳**真透传、缺省真走 core 的只读面、
    数据源可注入、抛错吞掉不崩、同批读数按 id 判）。
    **变异 4/4 全红**：不画后台段 ⇒ 5 条红；不筛 `running` ⇒ 2 条红；工具不传 label ⇒ 1 条红；
    装配处不透传 ⇒ 1 条红（这一条是专门补的——上面那些判据都是把 `background` 直接塞进 `StatusInput`，
    绕过了装配那一步，于是「忘了透传」原本一条都红不了：屏上永远不亮，而测试全绿）。
    **顺带腾预算**：这一刀让 `app.ts` 到 804 行（红线 800），按纪律**拆文件**而不是入账——
    把搜索提示行那段纯拼字搬进 `history-search.ts` 的 `searchHint()`（`app.ts` 回 800 以内）。

75. ✅ **`/lessons`：从自己的会话日志里挖「反复踩的坑」（只读提案面板）**（2026-10-20，刀75；
    **刀77 起可采纳**，见第 77 条）——
    现场：用户点破「**我们就在用 daluo 改 daluo**」——`.daluo/sessions/` 里躺着 76 份会话、8.6MB 工具调用
    现场记录，而这一整轮反复踩的坑（改文件前没 `read_file`、没建 `goal` 就动手、本机没装 ripgrep……）
    **每一次都是靠人重新踩一遍才发现的**。同一条纪律既写在这轮的记忆里、也写进 spec 的「诚实边界」，
    仍然是会忘的 ⇒ 「靠人维护的教训回路」是有损的。参考 Harness²（`google-research/harness2`）的
    「按域经验库」：它的每条经验强制三段 `cue` / `lesson` / `evidence`（`has_experience()` 要求全非空）。
    **修法（第一刀只做到「挖得准不准」，一个字都不写盘）**：
    ① core 新 `session/lessons.ts`：`mineLessons(dir)` 扫目录里的 `*.jsonl`（按 mtime 取最近 200 份，
    容忍 torn tail），**只认硬失败**（`tool/result.output` 是 `{error}`；`exitSemantics`/`falseGreen`
    是另一类事实，不混进来），按归一化签名归并，`minCount` 默认 2（出现一次的是偶然，不该写进规范）。
    ② **归一化是归并的前提**：`失败签名()` 把绝对路径/十六进制/数字换成占位——实测「`edit 需先 read_file：<路径>`」
    在本仓出现过**两种不同路径**，不归一化就是两条各 1 次的孤例，「这是一类坑」永远浮不出来。
    ③ 归类只做**五类**（`order` 先立目标/先读再改、`env` 缺工具、`permission` 越界路径、`size` 整读大文件、
    `other` 兜底），每类给一句**可执行动作**（「先 `read_file` 再 edit」），不是「请注意」。
    ④ cli `tui/lessons.ts`（纯映射）+ `panels.ts` 的 `lessons()`：**先开面板再扫**（读几十份 JSONL 不能让
    面板空着等），回填**按标题认领**（`info` 面板没有 `intent` 可认，同 `/cost` `/context` 那条先例）；
    扫的是 `dirname(当前日志)`——日志本来就躺在 `sessionsDirOf(cwd)` 里（`project-paths.ts`），
    教训要**跨会话**才成立，只扫当前这一份就只剩孤例。
    **判据**：core 18 条（跨会话归并、归一化后同签名、出现 1 次不提案、`minCount`/`limit`/`maxEvidence`/`maxFiles`、
    只认 `{error}` 四种反例、工具名取自 tool-call、排序与五类措辞、目录不存在/残尾/未来格式版本/非 `.jsonl`）/
    cli 12 条（三段在屏上、五类记号互不相同、空态两句不同的话、抬头计数、真读盘的两份会话、`--no-log`、
    **扫的是日志所在目录**（别处再放一份更显眼的坑当干扰项）、先开面板再扫、Esc 掉不重弹、
    另开面板不覆盖——note 与条目数都不同才算数）/ e2e 1 条（真 pty：`/lessons` 后屏上有 cue、`s-a.jsonl#3`
    证据、「2 次 / 2 会话」，且被挖的两份日志**一个字节不变**、没多出 `AGENTS.md`）。
    **变异 6/6 全红**：`minCount` 默认改 1 ⇒ 1 条；签名不归一化 ⇒ 7 条；候选不带证据 ⇒ 单测 2 条 + e2e 1 条；
    回填去掉标题认领 ⇒ 1 条；目录取上一层 ⇒ 1 条。
    第一次做「回填去掉标题认领」这个变异时**没红**——那条用例里两个面板的条目数都恰好是 1，
    判据被「别处兜住」了（假绿第六形态）；改成「note 与条目数都不同」才照出来。
    **自审抓到的第二个洞**：证据一开始放在 `DialogItem.value` 里，而只读面板的渲染（`dialogRows`）
    **只画 `label` 与 `describe`**——`value` 是 `select` 采纳时用的 ⇒ 整条证据链一个字都不会上屏，
    单测断言 `value` 全绿，真帧里什么都没有。改成折进 `describe`（并在单测里钉 `value === ''`）。
    **诚实的边界（这一刀最要紧的一句）**：**只挖得到「工具用法/环境」类的硬坑，挖不到软纪律。**
    实测 76 份会话：`npm test` 6 次**全成功**（「`npm test` 不够严格」这条没有失败信号）、同命令「先败后成」0 次、
    `.scratch`/提交范围无失败信号——本轮真正挖出来的是 `goal: 尚未设定目标`（4 次 / 4 会话）、
    `edit 需先 read_file`（3 次）、`ripgrep 未安装`（2 次）、`文件过大`（2 次）、`权限拒绝：逃逸工作目录`（2 次）、
    `exit code: null | killed (timeout)`（3 次）。所以「怎样算验证够了」这类教训，得先有另一种信号
    （判分/变异验证的失败）才谈得上自动挖——**调分组规则得不到它**。
    写回（`AGENTS.md` 的独立小节、走 git diff 给人审）是下一刀，本刀一个字都不写盘（e2e 里钉了这条）。

76. ✅ **`/copy`：按内容复制到系统剪贴板**（2026-10-20，刀76）——
    现场：用户实测提出「TUI 支持复制内容吗，目前看起来不支持」。取证结论是**半支持**，而且缺的那半正好是最常用的：
    程序自己开了鼠标上报（`mouse.ts`，`1000h`+`1006h`，为的是滚轮能滚），于是终端自己的拖选被当成鼠标事件
    ——逃生口是按住 `Shift` 再拖（帮助面板里就写着这笔账）；而 **alternate screen 没有 scrollback**，
    所以就算按 Shift，也只能复制**当前这一屏**。长回复里那段代码滚上去就再也拿不到。
    **修法（三件，各管一段）**：
    ① `tui/clipboard.ts` 的 `写剪贴板文本()`：平台候选与读那边同序（macOS `pbcopy`、Windows `clip`、
    Linux Wayland 先 `wl-copy` 否则先 `xclip`/`xsel`），**stdin 喂文本**（不落临时文件——那会在 `/tmp`
    留一份用户想复制的东西），第一个失败就换下一个；**空文本一律不写**（按了复制却把剪贴板清空，比没复制更坏）；
    执行者**可注入**（判据不许去动用户手上那份剪贴板）。
    ② `tui/copy.ts` 的取文本（纯函数，与 `/export` 同源：事件日志，不是屏上那个修剪过的影子）：
    `/copy` 最后一条助手**正文**（相邻 `text` 块合并、**不含**思维链与工具输出——那是过程不是答案）、
    `/copy <n>` 倒数第 n 条、`/copy code` 那条回复里的代码块（**去掉围栏**；未闭合围栏不算，给出半段代码
    比说「没有」更骗人）、`/copy all` 整份 Markdown 转写（与 `/export` 共用 `导出素材()` 那一份事实，
    免得两处拼法漂成两种说法）。参数不认识**报用法不猜**，越界/没有回复/没有代码块都如实说。
    ③ 分派搬出：`app.ts` 已贴着 800 行红线（`source-budget.json`），`/copy` 要加一条分派 ⇒ 按纪律**拆文件**
    而不是入账，把整个「命令名 → 动作」的 `switch` 搬进 `tui/dispatch.ts`（不碰 state，只调给进来的函数；
    刀51 的「精确 > 唯一前缀 > 歧义点名」与「登记了没接线要出声」两条不变量原样带走）；`app.ts` 800 → 762。
    **判据**：cli 24 条（参数解析四种 + 三个反例、正文合并/丢过程、围栏与未闭合、四种范围的文本与回执、
    越界/空会话/无代码块三句错话、`pbcopy` 收到原文、Linux 候选顺序、换下一个、全失败带工具名与错误、
    空文本不动剪贴板、平台未实现、接线三条）/ e2e 1 条（**假 `pbcopy` 摆在 `PATH` 前面**，判据读它写下的文件：
    `/copy` 落原文含围栏、`/copy code` 只落代码且不含正文与围栏、回执带「几行几字」与工具名）。
    **变异 6/6 全红**：`code` 不去围栏 ⇒ 3 条；空文本也写 ⇒ 1 条；失败不换下一个 ⇒ 2 条；
    装配忽略请求（总复制正文）⇒ e2e 1 条；参数不认识仍往下走 ⇒ 1 条；**回执说了但没真写剪贴板** ⇒ e2e 1 条
    （这一条是本刀最要紧的负控：屏上有「已复制」什么都不能证明）。
    **诚实的边界**：① 复制的是**会话日志里的原文**，不是屏上那份渲染（想复制「看着的那段」仍需 Shift+拖选）；
    ② 图片附件只复制它所在那条消息的文字（图本身不进剪贴板）；③ 剪贴板工具一个都没装时如实报
    「写剪贴板失败：… 都不可用」，不退回临时文件兜底。

77. ✅ **`/lessons` 回车采纳：写进本仓规范的生成块**（2026-10-20，刀77）——
    现场：刀75 只做到「看得懂挖掘质量」，候选摆在屏上就断了——人看完还得自己抄进 `CLAUDE.md`，
    而抄这件事正是这条回路要消灭的手工活（这一整轮反复踩的坑，每次都是靠人重新踩一遍才发现的）。
    **落点先纠错**：原计划写 `AGENTS.md`，取证后不成立——本仓 `AGENTS.md` **整份是 codemap 生成块**
    （`<!-- codemap:start/end -->`，别的工具会重写）；且 daluo 的注入顺序是「用户级 → 项目 AGENTS.md →
    项目 CLAUDE.md，冲突以后者为准」（`core/src/agent/system-prompt.ts` 的 `renderProjectDocsSection`）
    ⇒ 要管行为就得写进 `CLAUDE.md`。次序落成常量 `规范文件候选 = ['CLAUDE.md','AGENTS.md']`：
    有前者写前者，只有后者写后者，**两个都没有就报错**——不擅自新建（凭空造一份 `CLAUDE.md`
    等于让 daluo 从此按自己编的规范干活）。
    **修法（三件）**：
    ① `tui/lessons-doc.ts` 的 `写入教训()`（纯函数）：一条 bullet 带齐 cue / lesson / 次数+会话 / 证据
    （`文件名#seq`，与面板同一形状）；没有块就在文件末尾新建（**标题在标记之间**，不是外面），有块就插在
    `块尾` 之前；**同一条按 `cue` 认、不重复写**（按整条认的话「4 次 → 5 次」会被当成新条目）；
    坏块（只有一头、或尾在首之前）**报错不猜位置**；单条 400 字上限（超了报字数，不替人截断——
    这个文件每轮整份注入 system，越长越容易顶到 `MAX_PROJECT_DOC_CHARS` 的静默截断线）。
    ② `tui/lessons-accept.ts` 的 `采纳教训(签名)`：**按签名重挖一遍**再写（面板上的行是一次扫描的快照，
    传快照会有「证据过期」「光标指错行」两种错法）；写盘走临时文件 + `rename`（整份注入的文件写一半崩掉
    就是半截规范）；**任何一步失败都不动文件**，回执带路径、行号与「怎么回滚」。
    ③ 面板从 `info` 换成 **`select` + `intent: 'lesson'`**：有「回车采纳哪一条」这个动作就必须有可移动的
    光标（`info` 面板不画光标，摆一个点不动的入口等于假按钮）。`value` 放**签名**，不放序号。
    **顺带修掉一个我自己的回归**：`select` 面板的说明列是**裁**不是折，教训条目一长正好把证据切掉
    ——而证据是唯一能让人回去核对的信息（刀75 的判据）。所以 `dialogRows` 给 `intent==='lesson'` 开了
    折行例外，同时把「折行」与「只读」两个口径拆开（合用一个会让它把过滤行换成「（只读面板）」，
    那是个假口径——它明明能采纳）。
    **判据**：cli 41 条（块算法 13：标记/回滚/幂等/坏块/上限/行号；编排 12：CLAUDE.md 优先、只有 AGENTS、
    两个都没有不写盘、幂等不写盘、重挖失败/读不动/写不进/块坏了各自「不动文件」、两次采纳只有一个块；
    面板 16：`select`+`intent`、回车交签名并关面板、失败带原因、空态项不是入口；dialog 29 含折行例外两条）
    / e2e 1 条（**读的是 `CLAUDE.md` 本身**：块标记、那条 bullet、证据 `s-a.jsonl#3`、块外原文一字未动；
    再采纳一次 **文件字节不变**、且文件里只有一个块）。
    **变异 10/10 全红**：标题写在标记外 ⇒ 3 条；幂等键改成整条 bullet ⇒ 1 条；坏块检查删掉 ⇒ 3 条；
    bullet 不带证据 ⇒ 3 条；已在时仍写盘 ⇒ 1 条；写死 AGENTS.md ⇒ 2 条；教训面板去掉折行 ⇒ 1 条；
    空态项不拦 ⇒ 1 条；**写盘是空操作、回执照说** ⇒ e2e 1 条（最要紧的负控：屏上出现「已采纳」什么都不能
    证明）；`overlay-keys` 漏 `lesson` 分支（回车落到切模型上）⇒ e2e 1 条。
    **诚实的边界**：① 采纳只写 bullet，**不删**旧条（计数更新要人手动删那一行再采纳——自动改写已有行是
    另一件风险更高的事）；② 只认 `CLAUDE.md`/`AGENTS.md` 两个文件名，`.claude/rules/*.md` 不在范围；
    ③ 签名只在本仓会话日志里能对上：换机器/清日志后 `/lessons` 挖不到证据，采纳会如实报「不在列表里了」。

78. ✅ **首屏卡片不被系统回执赶走**（2026-10-20，刀78）——
    现场（用户实机截图）：「设置 theme 之后，顶上就没内容了」——37 行终端里，红框圈出的是从顶到中部的
    一大片空白，一行字贴在输入区上方。取证：`空会话()` 的判据是 `entries.length === 0 && !streamTail`，
    `/theme`、`/status`、`/copy` 这些命令的**系统回执**一进消息区，`entries` 就不再为空 ⇒
    ① `bodyLines` 走对话画法（首屏卡片整个不画，只剩那一行回执）；② `bodyRows` 走对话语义（空行补在
    **上面**、下沿对齐）⇒ 一行字被推到最底下，上面三十多行空白。判据错在**把「屏上有东西」当成
    「说过话」**。
    **修法（两处，各管一半）**：
    ① `screen.ts` 的 `空会话()` 改名 `空对话()`，口径按**角色**取：`entries` 里出现任何
    `role !== 'system'` 的条目（或残尾非空）才算开过口。将来多出别的旁白角色也不必再改这里。
    ② 首屏画法改成**卡片 + 旁白**（不是二选一）：`体行 = 起手提示().concat(旁白行(model))`，
    旁白沿用同一套 `条目行`（每条前空一行——卡片是这一屏的标题，旁白是它下面的话）。
    `chrome.ts` 的 `bodyRows` 分支跟着改叫 `空对话`，旁白也走「贴顶、余量补下面」这一支。
    **判据**：cli 单测 4 条（只有回执仍算空对话；卡片与回执都在且卡片在前；零回执时形状与刀54/55
    逐行一致；有回执仍贴顶而非下沿）+ e2e 1 条（真 118×37 pty：`/theme light` 之后卡片与回执都在、
    **第一个非空行在前 6 行内**、卡片在回执之上）。
    **变异 4/4 全红**：恢复旧判据 ⇒ 4 条；旁白行返回空（回执消失）⇒ 2 条；旁白画在卡片前面 ⇒ 2 条；
    `bodyRows` 仍按对话补上面（下沿对齐）⇒ 1 条。
    **诚实的边界**：① 这条只改「首屏还在时」的形状——一旦真说过话，`/theme` 的回执仍按对话语义
    下沿对齐（那时它是对的：对话在长，最新一行该挨着输入区）；② 浅色主题的配色是给**浅底终端**的
    （`theme.ts` 的 `LIGHT` 一整组深色前景），在黑底终端上切浅色会偏暗——那是配色档位的事，
    与「内容消失」不是一个缺陷，本条只修后者。

79. ✅ **终端尺寸变了，版式跟着走（表头不再被挤出屏幕）**（2026-10-20，刀79）——
    现场（用户实机截图，107×32）：确认条挂着时红框圈住的**屏幕最顶部是空白、只剩一条分隔线**——
    表头 `daluo TUI · exampleai/deepseek-flash · …` 那一行不见了；同一个终端正常情况下它是有的。
    **取证**（真 pty，不是猜）：34 行起、`guardian-review` mock 弹确认条，再把终端缩到 32 行 ⇒
    写出来的帧仍是 **34 行**（`screen()` 的末帧逐行数）；33/34 行进 32 行终端 ⇒ 终端向上滚
    ⇒ **被滚掉的是第一行（表头）**，其余部分看起来都对。而且**不会自愈**：确认条挂着静置 1.2s，
    pty 收到 **0 字节**（等待人按键时一次重渲染都不发生），所以这一屏会一直错下去。
    **根因不在版式算式里，在「尺寸从哪儿读」**：`app.ts` 每帧现读 `stdout.rows/columns`——
    现读只在「别的事恰好让 React 重渲染」时才生效；ink 那一侧也不救（`calculateLayout` 只
    `setWidth`，`resized` 干的是把**上一份内容**重画一遍）。于是「终端变小」这件事从来没传到
    `bodyHeight` 与 `contentWidth` 里。
    **修法（一处）**：尺寸进 state —— `const [终端, set终端] = useState({rows, cols})` +
    `stdout.on('resize', 同步)`（卸载时 `off`；挂载后先同步一次，窗口正好在起 TUI 时被拖动也不漏；
    值没变就返回同一个对象，免得 resize 连发时空转）。`termRows` / `内容宽` 一律从它派生，
    版式怎么折仍由 `bodyHeight` 一处算（这一层只管「现在是几」）。
    **判据**：真 pty e2e 1 条，四格——确认条挂着时缩矮（110×34 → 110×32）、再缩（→ 110×30）、
    拉高（→ 110×36）、收窄（80 列）：**整帧行数恒等于终端行数**、**第一行恒是表头**、
    状态栏仍在该在的末行、确认条本身没被缩没；收窄那格顺带判分隔线宽
    `= 列数 - 2×页边距`（宽度停在旧值 ⇒ 超宽行被 ink 折一行 ⇒ 又吃掉表头，这一格就是为它设的）。
    `startTui` 为此补了 `resize()`（`整屏()` 那套「顶出一格再顶回」会复位尺寸，判不了这件事）。
    **变异 3/3 全红**：去掉 `resize` 订阅（回到现读）⇒ ①（帧 34 行 @ 32 行终端）；
    只跟行、不跟列 ⇒ ④（帧 38 行：超宽行真折出来了）；只处理缩、不处理长 ⇒ ③（帧冻在 30 行，
    resize 后 **0 字节**）。
    **诚实的边界**：① 这条保证的是「尺寸变了之后那一帧是对的」，不保证 resize 的那一瞬不闪——
    ink 自己会先把上一份内容重画一遍（那一笔比终端高一行时终端已经滚过），我们的重画紧随其后
    覆盖它；要做到「一笔都不闪」得接管 ink 的 `log`，那是另一件更重的事。② 非 TTY（管道/CI）
    下没有 `resize` 事件，尺寸就取启动那一次（那时也没人在看屏）。③ 只订阅事件、不轮询：
    SIGWINCH 是终端尺寸变化的唯一事实源。

80. ✅ **消息区滚到哪儿了，屏上说得出来**（2026-10-20，刀80）——
    **缺口**：alt screen 没有 scrollback（刀7 的取舍：退出后终端里的历史是干净的），所以翻历史
    全靠自管的滚动模型（`model.scrollTop` / `follow`）。可屏上**没有任何一处说「你现在在第几行、
    下面还有多少」**：按了三下 `PgUp`，只能凭记住刚才那一屏猜自己落在哪，`PgDn` 要按几下才回底
    也得靠试。这一屏的信息缺口与「读数口径」是两件事，本条只补前者。
    **口径（三个数，都是渲染行不是消息条数）**：`top` = 窗口顶那一行（**1 基**，给人看的）、
    `height` = 当前可见行数、`total` = 消息区总行数（`bodyLines` 出来的那一份，即折叠/折行之后的
    真实行数——报「条数」的话折叠一块就全错了）。渲染成 `↕ 12–33/128`：一个字形说「这是位置」，
    中间那对区间说「看的是哪一段」，斜杠后说「一共多少」。
    **什么时候有**：**只在不在底部时**。吸底是常态，常态下多一个字都是噪音；而且「底部」这件事在
    屏上已经由内容本身说了（最后一行就在眼前）。反过来 `follow` 一恢复（`Ctrl+D`/`PgDn` 到底、
    滚轮到底、发消息、`/clear`），整段立刻消失——不消失就等于留一个冻住的假读数。
    **放在哪**：可选段**最前**（`必留` 之后第一个）。同一时刻其它读数（`ctx` / `plan` / token /
    `⎇ 分支` / 上轮耗时 / 成本）一个字没变，而「往下还有多少」正是这一刻最该回答的问题；窄屏上
    把它们挤掉换这一格是划算的——也正是因此它必须排在 `ctx` 之前（排在末尾的验尸结果：
    80 列下 `↕ …` 被 `while` 丢掉了，用户按了 `PgUp` 却什么都没多出来）。
    **夹一次**：`scrollTop` 是「上一次算出来的」值，内容一删（`/clear`、自动压缩）它就落在界外，
    所以先 `min(max(0, scrollTop), total - height)` 再报（否则会印出 `↕ 300–327/12`）。
    **落点**：读数在 `screen.ts` 的 `scrollReadout`（与 `visibleBodyLines` 同一份 `bodyLines`），
    拼句子在 `status-bar.ts` 的 `scrollSegment`，`app.ts` 只留一行调用——`app.ts` 加了这段会到
    807 行（红线 800），而它本来就跟视口窗口是同一对数（原来写在 `app.ts` 里那段被搬出来了）。
    **判据**：① 纯函数 6 条：`tui.test.ts` 2 条（吸底/不满一屏/高度 0 都不报、滚过之后
    `{top, height, total}` 按渲染行、`scrollTop` 越界（`/clear`/压缩之后的残值）夹回 `total - height`）；
    `tui-status-bar.test.ts` 4 条：`↕ 1–29/128` / `↕ 12–33/128` 两例、
    底部时整段不出现且段序在 `ctx` 之前（一整行精确串）、窄屏（只放得下必留段 + 这一格）下
    保住读数、`ctx` 让位。② 真 pty e2e 1 条（34×110 + `long` mock）：三个数**各有独立来源**——
    可见 28 = 版式契约（34 − `CHROME_ROWS`5 − 输入区 1）、总 44 = 这一屏真有的行（用户 1 + 空 1 +
    `●` 1 + 空 1 + 40 个列表项）、窗口顶跟着**内容**走（到顶那一帧屏上必须有 `LONG-1`、且没有
    `LONG-40`）；按一次 `PgDn` 回底后整段消失且 `LONG-40` 回来。
    **变异 3/3 全红**：`app.ts` 不把 `scroll` 交进状态栏 ⇒ e2e 红（`↕` 根本不出现）；`top` 不 `+1`
    （0 基没转 1 基）⇒ 单测 3 条 + e2e 红（到顶时报 `0`）；段挪到可选段末尾 ⇒ 单测 2 条红
    （窄屏先把读数丢了，`ctx` 反而留着）。
    **诚实的边界**：① 读的是**渲染行**不是消息条数——折叠一块、改一次宽度，同一个位置的两个数都会变，
    这是对的（屏上就是这么多数行）；② 不进 `/status` 面板（刀43 的「同一份素材」）：那一屏是
    「这一轮花了多少」的静态账，而滚动位置是**此刻**的、`/status` 面板开着时又不能滚消息区
    （面板自己吃 `PgUp/PgDn`）——放进去等于报一个面板打开那一刻的化石数字；③ 不画进度条：
    28 行里的一格 = 3.5%，比 `12–33/128` 的三段数字更含糊。

81. ✅ **提问块的「自己回答」那一行有光标了**（2026-10-20，刀81）——
    **现场**：这一格是「屏上正等你开口」时**唯一**要打字的地方（模型给的候选不合意就自己写一句）。
    而它此前是**只能末尾追加、末尾退格**：`prompt.ts` 的 ⑧ 段只认 `input >= ' '` 就
    `s.text + input`、`Backspace` 就 `字.pop()`，`←→` 根本不处理——注释里当时还写着「单行文本
    用不到左右移动」。于是打错中间一个字只能把后面**全删掉重打**；而旧渲染 `裁首(s.text, 宽)`
    只留尾巴（因为光标恒在末尾），句长过一行时前半句根本看不见，等于**盲打**。
    **状态**：`PromptState` 多一个 `caret`（**码点**索引）。它**缺省 = 末尾**——理由不是省事：
    `text` 被外部直接改掉的地方（判据里手写 state、将来的回填）不必同步第二个字段，语义也与
    刀81 之前一致（那时只会在末尾追加）。读到它时一律先夹进 `[0, 长度]`（`光位`），
    否则「`text` 变短、`caret` 留在后面」会让插入与退格一起错位。
    **键位与输入区同义**（不发明第二套）：`←→` 移一格、`Ctrl+A/E` 行首/行尾、`Ctrl+U/K` 删到
    行首/行尾、`Ctrl+W` 删前一个词、`Backspace` 删光标前、`Delete` 删光标处（此前两键同义都删末尾
    ——那是「没有光标」的必然结果，不是取舍）。`↑↓` 仍归「选项 ↔ 自己回答」那一层，不抢。
    **渲染**：`▏` 从「恒在末尾」改成**画在光标处**，横向开窗以光标为锚（新函数 `自由行窗口`）：
    放得下就整句显示、一个字都不裁；超宽时**光标靠右**（左侧多给，右侧最多留 1/4 好让「后面还有字」
    看得出来）——与输入区（`chrome.ts` 的 `inputWindow`）同一个取舍。**不复用 `inputWindow`**：
    它按 UTF-16 下标 `charAt` 取光标处那一个字，emoji 会被切掉半个代理对；这里全程用码点数组。
    **判据**：单测 8 条（`tui-prompt.test.ts`）——★ 插在光标处而不是末尾 / ★ 两个删除键在光标处
    不同义 / 行首行尾与三种删除 / 行首 `Backspace` 与行尾 `Delete` 是空操作 / ★ 中文与 emoji
    按码点移动不劈半个 / 提交拿到改过的整句 / ★ 缺省末尾（老构造点行为逐字不变）/ 渲染：`▏`
    跟着光标走且长文本整行不超宽。真 pty e2e 1 条：提问块里打 `my-own-answr`（少一个 `e`）⇒
    `←` 后屏上必须是 `answ▏r`（光标把词劈开，这是「插在中间」的硬证据）⇒ 打 `e` ⇒ 提交后
    **模型收到 `my-own-answer`**。
    **变异 3/3 全红**：不处理 `←→` ⇒ 单测 + e2e 红（光标不动，`answ▏r` 等不到）；插入恒追加到
    末尾 ⇒ **5 条**红；渲染退回 `裁首`（光标又恒在末尾）⇒ 单测 + e2e 红
    （实帧 `❯ ▏my-own-answr`——`▏` 跑到句子前面去了）。
    **诚实的边界**：① 仍是**单行**——`Alt+Enter`/`Ctrl+J` 在自由行里不换行（提问的答案是一句话，
    不是草稿；多行答案请用输入区那一套，它本来就有）；② 开窗**不加省略标记**（与输入区一致：
    光标靠右时左侧被裁的部分没有 `…` 提示，靠 `▏` 的位置自己判断）；③ 粘贴到自由行走的是同一个
    `input >= ' '` 通道（一次 chunk 整段插入到光标处），**不做折叠块**——这一格不会长到需要折叠。

82. ✅ **`Ctrl+F` 在消息区里搜一句话**（2026-10-20，刀82）——
    **缺口**：alt screen 没有 scrollback（刀7 的取舍），找东西只能 `PgUp` 一页一页翻。刀80 的
    `↕ 12–33/128` 告诉了你「在哪一屏、共多少行」，但它答不了「**你要找的那句在第几行**」。已有的
    两条「找」都不管这里：`Ctrl+R` 找的是**输入历史**、`/resume` 找的是**会话**——屏上那些字一个
    都搜不了。一场真跑动辄几十条工具卡加长回答，几百行里找一句「刚才那个报错怎么写的」只能盲翻。
    **三处取舍**：① **搜的是渲染行、不是原文**（`bodyLines` 的产物）——屏上有什么就能搜什么
    （折行的续行、工具卡摘要、markdown 渲染后的样子）；搜原文会出现「模型说了这句话、屏上却搜
    不到」（代码框折行、表格按列重排都会改掉原文的字面）。代价如实记：**搜不到没画出来的行**
    （思维链默认折叠、工具卡正文收起），要搜它得先 `Ctrl+O` 展开（**刀87 已补**：搜索期间自动全展开）。② **从最新往旧找**：刚看过的
    那句在近处，翻的第一下就该落在它身上。③ **关键词只追加、只退格**（不做词内光标）——与
    `Ctrl+R` 同一条理由：`Ctrl+F` 里没人是来改中间那个字的，为它再养一套光标只会多一处不一致。
    **交互**：`Ctrl+F` 打开（输入区上方多一行 `/ 关键词▏ · 命中 3/11 · ↑↓ 翻 · Enter 留下 · Esc 取消`）→
    输入即跳（关键词一变就跳到**最新那条命中**并居中，不然「打了字屏上却没动」看起来像坏了）→
    `↑` 更早一条 / `↓` 更近一条（两端循环）→ `Enter` **留下**（位置不回原位）→ `Esc` **回原位**
    （回到你按 `Ctrl+F` 那一刻）→ 退格退成空也回原位。搜索是模态：它占着提示行，漏下去的键会在
    看不见的地方改草稿，所以 `分派` 排在所有浮层之前；搜索期间**候选表先让给提示行**（两处——
    算行数/画——必须同一个条件，否则消息区被顶掉一行）。
    **落点**：`tui/body-search.ts`（`matchBody` / `centerOn` / `bodySearchKey` / `bodySearchHint` +
    `useBodySearch` 一个 hook），`app.ts` 只接三个点（打开、分派、提示行）。提示行本身也**按宽
    收档**（刀44/45 的纪律）：宽裕全档、中档去 `↑↓ 翻`、极窄只剩「几条 + Esc」；连最短档都放不下
    就 `clipToWidth` 硬裁——这一行**必须是单行**，折了会吃掉消息区一行。
    `useBodySearch` 收的是 `高: () => number`（getter）而不是数：可见行数本身要减掉「提示行占的
    那一行」，而提示行有没有又取决于本 hook ⇒ 直接要数会绕成循环依赖。
    **判据**：① 单测 15 条（`tui-body-search.test.ts`）——空查询不拽视口 / ★带 ANSI 的行也搜得到
    且命中文本去色（`chalk.level` 在测试里默认 0，不打开造不出带色行，那这条是空的）/ 大小写不敏感 /
    ★新→旧顺序 / 行号与 `bodyLines` 同一套坐标 / `centerOn` 居中与夹边界且**不重开吸底** /
    `currentHit` 夹一次 / `Esc`·`Ctrl+C` 取消、`Enter` 留下 / 退格退空回原位 / `↑↓` 两端循环 /
    其它键全吞 / 提示行三档 + 宽度不变量（8…120 列每档都不超宽，20 列起退出口还在）。
    ② 真 pty e2e 1 条（34×110 + `long` mock）：`Ctrl+F` ⇒ 提示行上屏；打 `LONG-5` ⇒ `命中 1/1`
    且**屏上真滚到顶**（看得见 `LONG-1`、看不见 `LONG-40`）、状态栏出现 `↕`（刀80 的读数在这里
    当了第二道证据）；`Esc` ⇒ 回底（`LONG-40` 回来、`↕` 消失）；再搜 `LONG-2` ⇒ `命中 1/11`
    （11 = `LONG-2` + `LONG-20..29`，**从 mock 内容算得出**，不是从实现里抄的）；`↑` ⇒ `2/11`；
    再搜 `LONG-9` ⇒ `Enter` 留下（屏上仍看不见 `LONG-40`、`↕` 仍挂着）。
    **变异 4/4 全红**：关键词变了不自动跳 ⇒ e2e 红（「读数说找到了，眼睛却还在原地」）；
    `Esc` 不落 `origin` ⇒ e2e 红（取消之后没回底部）；命中文本不去色 ⇒ 单测红（转义序列进了
    提示行/判据）；`↑↓` 方向反了 ⇒ 单测红（循环那一格）。
    **踩到的假绿**：首版同步点写 `s.includes('命中 1/1')`——而 `命中 1/1` 是 `命中 1/11` 的**前缀**，
    于是在「11 条」那一步 `waitFor` 立刻返回，后面的 `Enter` 落在错误的命中集上、判据红在了别处。
    同步点必须带尾随分隔符（`命中 1/1 ·`）。同一条坑在 `LONG-3` 上再犯一次：它连 `LONG-30..39`
    一起命中，取「唯一命中」的例子必须挑真唯一的（`LONG-9`）。
    **诚实的边界**：① **不做行内高亮**——只把命中那行滚到窗口中间；给子串上色要 ANSI-aware 的
    区间染色（在样式跨段处补重置与重开），那是刀30/刀31 同一类活，本刀不做（**刀83 已补上**）。
    ② 搜的是**当前这一屏的消息区**，不是会话日志全文（`/lessons` 那条读盘的路子另说）；
    ③ 不记历史：`Ctrl+F` 每次从空开始，上一次搜的词不留（`Ctrl+R` 也不记，同一取舍）。

83. ✅ **命中处那一小段反色**（2026-10-20，刀83）——
    **缺口**：刀82 把视口跳到了「有一行含关键词」的位置并把那行摆在窗口正中，可那一行往往有
    一百多列（工具卡摘要、长句、折行的代码），**没人告诉你哪个词是你要找的那个**。`命中 3/11`
    说的是「第几条命中」，不是「哪几个字」。翻页找东西时这一眼很关键：跳过去还得自己用眼睛再扫
    一遍，等于白跳。
    **落点**：`tui/highlight-match.ts`（`highlightMatch(line, 词)` 纯函数，约 60 行）+
    `text-width.ts` 新增 `去Sgr`（原本 `body-search.ts` 与它各有一份私有正则——**同源**，改成
    一处导出、两处导入）。接线点只有一处：`bodyRows` 多一个 `关键词?: string`，拿到行之后
    `map(highlightMatch)`。
    **三处取舍**：① **高亮放在 `bodyRows`，不放在 `bodyView` 的 `h(Text)` 里**。`bodyRows` 是
    「要画的行」的唯一纯函数出口，折行与裁剪**都在它之前**算完 ⇒ 插进去的零宽序列一个列都不占
    （判据钉着 `displayWidth` 不变）；更要紧的是**它是纯函数、测得到接线**——`bodyView` 返回的是
    React 元素，判据碰不到里面的文本，`app.ts` 哪天忘了传 `关键词`，整刀就静默空转。
    ② **每行只标第一处**：同一行里同一个词出现三次就三条反色带，屏上像故障；要找的永远是「那行
    有这个词」，不是「这行有三处」。③ **用反色（`\u001b[7m` / `\u001b[27m`）而不是换色**：正文
    里本来就有颜色（markdown 的粗体/代码/链接、工具卡的绿/黄），换一个前景色就会与它打架；反色
    是**叠加**的，且不改变字宽。
    **ANSI-aware 的那半**是这一刀真正要写对的地方：行是带样式的（`lineColor` + markdown 的行内
    SGR），区间里插一个重置（`\u001b[0m`）会把反色一起清掉 ⇒ 遇到重置要**补回** `\u001b[7m`；
    找位置也不能按 UTF-16 走（`String.indexOf` 给的是 UTF-16 下标，而遍历按码点计数——`中🙂MARK文`
    里 `🙂` 占两个单元，混用就把反色插在 `M` 后面，实测错位两格）。
    **判据**：① 单测 7 条（`tui-body-search.test.ts`）——★可见文本与显示宽逐个不变 / 命中处包
    反色 / ★原样式保留（区间外的 SGR 一个不少、区间内的 `<粗>` 还在）/ ★区间内 `\u001b[0m` 后补
    回反色 / 大小写不敏感且空词原样返回 / 只标第一处 / 中文与 emoji 按码点。② **接线单测 3 条**
    （`tui-layout.test.ts`）——★传了 `关键词`，含关键词的行才带反色、不含的一处都没有 / ★缺省与
    全空白关键词时逐字不变（高亮不许顺带改动任何一行，`toEqual` 对整份行数组）/ ★空白补行不染
    且版式契约没被改掉（还是 20 行）。③ e2e 那条刀82 用例照旧全绿（搜索行为没被动过）。
    **变异 3/3 全红**：`bodyRows` 不转 `关键词`（直接返回原行）⇒ 接线单测红（`expected
    '❯ 找一下 MARK 这个词' to contain '\u001b[7m'`）；区间内遇到 `\u001b[0m` 不补回反色 ⇒
    单测红（`expected 'K\u001b[27m\u001b[39m 结尾'`）；按 UTF-16 下标定位 ⇒ emoji 那条红
    （`expected '中🙂M\u001b[7mARK文\u001b[27m' to be '中🙂\u001b[7mMARK\u001b[27m文'`）。
    **踩到的假绿**：第一版想在 e2e 里做「搜索前后 raw 流有没有 `\u001b[7m`」的前后对照——
    **不成立**，ink/chalk 自己就在用 `\x1b[7m`，搜索之前 raw 里本来就有，断言当场红。这正是
    「期望值要有独立来源」的反面教材：拿一个全局共享的序列当开关。高亮下沉到 `bodyRows` 之后，
    判据改成对纯函数判「哪一行有色」，才有真正的对照。
    **诚实的边界**：① 只标**第一处**（见取舍②），要一处不漏等下一刀；② 只在 `Ctrl+F` 期间生效
    ——`Esc` 之后关键词清空，屏上不留任何反色（不然「我刚才搜的那个词」会一直亮着）；③ 搜索搜的是
    渲染行（刀82 的取舍没变；**折叠起来的正文现在也搜得到**——刀87 在搜索期间全展开再搜，
    所以那一类词一样会被标出来）。

84. ✅ **翻着历史时新内容到了，屏上说一句「新 N 行」**（2026-10-20，刀84）——
    **缺口**：`follow=false` 时新内容**不推动视口**（刀1 的绝对锚定，这条是对的），于是用户翻在
    几十行前读旧内容的时候，模型在下面一直说话，**屏上一个字都不说**。刀80 的 `↕ 12–33/128` 只答
    「你在第几屏、共多少行」——分母在涨，可没人盯着数字变；回到底部还得自己想「我是翻下来还是按
    PgDn」。一句话：**「我走开的这段时间，下面又长了多少」这个数没人报。**
    **落点**：`screen.ts` 的 `TuiModel.detachedTotal`（离开底部那一刻的**总行数**）+ `scrollReadout()`
    多返一个 `新`，`status-bar.ts` 的 `scrollSegment` 拼成 `↕ 12–33/128 · 新 9 行`。记账只在一处：
    `scrollByLines`（PgUp/PgDn、`Ctrl+U/D` 半页、滚轮**全部**从它过）。
    **四处取舍**：① **锚点是「离开底部那一刻」，不是每次滚动那一刻**。每次滚动都刷新锚点的话，
    「新来多少」永远是 0（翻一页锚点就跟着走）——这是本刀唯一容易写错的地方，单测专门钉着
    （「离开着的时候再滚，锚点不动」）。② 数的是**渲染行**（与 `bodyLines` 同一套坐标），不是消息
    条数：报条数的话折一次行、折叠一块就全错，与刀80 同一条口径。③ **内容变短**（压缩、`/clear`
    的残值）时夹到 0 ⇒ 不说「新 -3 行」；`新 === 0` 时字段**不出现**（这一格不是常驻读数）。
    ④ **窄屏先摘「新 N 行」再丢整段**：宽度刚好等于「必留 + 三个行号」时，多出来的几个字会让
    整段（连行号一起）被丢掉，而刀80 的纪律是「窄屏先丢别的段、留下这一格」。实测就是这么红的，
    所以在 `statusLine` 的丢弃循环里给滚动段留了一次降档。
    **判据**：① 单测 3 条（`tui.test.ts`）——走开时记锚点 / 刚走开不给 `新`（不是给 0）/
    ★再翻一页锚点不动 / 回底锚点跟 `follow` 一起清 / ★内容变短夹 0 / `scrollToBottom` 连锚点一起
    清。② 状态栏 3 条（`tui-status-bar.test.ts`）——有新行才缀单位 / `新: 0` 与不传一字不差 /
    ★窄屏 `↕` 三个数留住、`新` 先丢。③ e2e 1 条（真 pty，**新增 `stream-long` mock**：真 SSE
    逐项吐 40 个列表项，步长 80ms）+ 刀80 那条加一句反面判据：滚上去时**流还在继续** ⇒ 读数出现
    `新 N 行`（正数）且视口**没被拽回底部**（屏上仍不见 `LONG-40`）；回合结束（状态栏回 `空闲`）后
    PgDn 到底 ⇒ 整段消失、`LONG-40` 真在屏上。刀80 那条（`long`，一次性回复、上滚后内容静止）加
    的对照是 `not.toContain('新')`——**静止时不许说**，两边合起来才是完整的前后。
    **变异 4/4 全红**：锚点每次滚动都刷新（`model.detachedTotal ?? total` → `total`）⇒ 单测红
    （`expected 23 to be 19`）；`新` 算成「窗口下面还有多少行」（`总 - height - top`）⇒ 2 单测红
    （`expected 3 to be undefined`，静止时也报）；`scrollToBottom` 不清锚点 ⇒ 单测红（幽灵
    「新 N 行」）；状态栏不收档 ⇒ 窄屏单测红（`expected 'm · 空闲' to be 'm · 空闲 · ↕ 12–33/128'`）。
    **踩到的假绿**：第一版 e2e 断言「刚上滚那一瞬还没有新行数」——**流式期间那一瞬根本抓不住**，
    `waitFor` 一返回就已经过了几帧，当场红（`expected 5 to be null`）。也想过等 `LONG-40` 上屏当
    「流跑完」的同步点：同样不行，视口被上滚锁着、消息区不重画，`waitFor` 的增量帧里永远等不到
    （这恰好是本刀要解决的问题本身）。同步点改成状态栏的 `空闲`。
    **诚实的边界**：① 只在**不在底部**时才有这一格（在底部就是常态，常驻是噪声——与刀80 同一条）；
    ② 报的是**行数**，不区分「新来的是模型的正文、工具卡还是系统回执」；③ **不自动回底**——本刀
    只把事实说出来，回不回由用户按 PgDn（自动回底会打断正在读的东西，这正是刀1 绝对锚定的初衷）；
    ④ 流式期间这个数每帧都在变，`↕` 那一格会跟着跳——它本来就是「一直在长」的读数。

85. ✅ **运行中的工具在状态栏报「跑了多久」**（2026-10-20，刀85）——
    **缺口**：工具执行期间屏上是**完全静止**的——正文不再流（模型在等结果）、工具行的字形是静态
    的 `◌`（不是动画）、`运行中` 三个字只说「在跑」不说「跑了多久」。于是「一个跑了两分钟的
    `npm test`」和「一个已经卡死的调用」在屏上一模一样，用户的唯一出路是按 `Ctrl+C` 赌一把。
    工具**结束之后**的耗时其实是有的（core 的 `previewOf` 会带一行 `│ [耗时 4.1s]`）——缺的恰好是
    「还不知道要等多久」的那一段。
    **落点**：`tui/running-tool.ts`（新文件，`runningToolReadout` 纯函数 + `useRunningTool` hook）+
    `screen.ts` 的 `TuiEntry.toolStartedAt` + `status-bar.ts` 的 `runningToolSegment`。记账只有一处：
    `app.ts` 工具开始那个回调里 `const at = Date.now()`。
    **四处取舍**：① **读数进状态栏，不进消息区**。放进工具行会每秒改一次 `bodyLines` 的输出 ⇒
    刀70 的渲染缓存（键是 `entries` 引用 + 宽 + 主题）每秒全失效、长会话每秒全量重折行（刀70
    量过的老路是 353ms/次）；状态栏每帧都重算、不缓存，代价为零。② **取最后一条 running**：
    并行工具调用时用户关心的是最近起的那个（也是屏上最靠下的那行），报最老的会让人以为卡在了
    早就不动的那一步。③ **500ms 滴一次**而不是 1s：读数用 `formatDuration` 印到 0.1 秒，
    1 秒滴一次屏上会是 `3.0s → 4.0s`（看起来像一次就走了 1 秒）。④ **没量到就不显示**：
    没有 running 工具、工具行没有 `toolStartedAt`（旧数据/别的宿主）、时间戳在未来（时钟回拨）
    都给 `undefined`——宁可不说，也不给一个停在 `0ms` 的数字（它比不给更像卡死）。
    `frame.ts`（新文件）顺带把根布局从 `app.ts` 搬出来：本刀要往那里接线，而它顶着 800 行红线
    （搬完 781 行；那段 doc 注释跟着搬，刀80 搬 `scrollReadout` 是同一条纪律）。
    **判据**：① 单测 6 条（`tui-running-tool.test.ts`）——名字 + 毫秒按 `now - 开始` 算 /
    ★多条并行取最后一条 / ★工具结束（ok **与** fail）读数消失 / ★没有开始时间不给 /
    ★时间戳在未来不给（不印负数）/ 空会话不给。② 状态栏 3 条——文案与印法（`340ms`/`3.4s`/`1m15s`，
    与「上轮 3.4s」同一个 `formatDuration`）/ 长工具名裁 16 列 / ★排在 `↕` 之后、后台之前，
    且窄屏时比 ctx/plan/token 更晚被丢。③ **透传单测 2 条**（`tui-status-facts.test.ts`，新文件）。
    ④ 真 pty e2e 1 条（**新增 `tool-slow` mock**：`bash sleep 4`）——工具开始跑 ⇒ 状态栏出现
    `⏱ bash`；**等到 2.x 秒**（证明数字每秒都在重算，冻结的数字等于没报）；工具行仍是 running；
    跑完 ⇒ 整段消失、回合继续收尾。
    **变异 4/4 全红**：`状态素材` 不透传 `running` ⇒ 透传单测红；取**第一条** running ⇒ 单测红
    （`expected { name: 'bash', ms: 2000 } to deeply equal { name: 'read_file', ms: 1500 }`）；
    去掉那个 `setInterval` ⇒ e2e 红（等不到 2.x 秒）；`app.ts` 不传 `at` ⇒ e2e 红（等不到 `⏱ bash`）。
    **踩到的假绿（本仓第二次）**：`状态素材` 的返回是**逐个挑出来的对象**，装配方多传的键会被
    静默丢掉，而 `...(cond ? { running } : {})` 这种 spread 写法**绕过 TypeScript 的多余属性检查**
    ⇒ `typecheck` 绿、6 条单测绿、屏上什么都没有（真 pty e2e 才红）。刀73b 的 `background` 是同一个
    坑。所以这刀新增了 `tui-status-facts.test.ts` 专门盯「赋值链路」，不靠类型。
    **诚实的边界**：① 只报**一个**工具（最后起的那条），并行三个时看不到另外两个；
    ② 不区分「在等模型」与「在跑工具」——等模型时（`busy` 但没有 running 工具行）这一格不出现，
    那时屏上靠正文在流；
    ③ 没有累计与历史（`/status` 里也不补，它不是会话事实）；④ 这个定时器只在有 running 工具时
    存在——空闲的会话里一个定时器都没有（判据在 hook 里，`有` 为假直接不订阅）。

86. ✅ **忙起来的时候，屏上得有个东西在动**（2026-10-20，刀86）——
    **缺口**：这个仓**没有 spinner**（`grep` 一遍：状态栏忙时只有静态三个字 `运行中`）。而一次请求
    里屏上真正在动的只有「正文在流」那几秒——**模型首 token 之前**、**工具跑完等下一轮模型**、
    **core 内部重试**，这三段都是 `busy` 但没有 running 工具行（刀85 那一格不出现），屏上一动不动。
    用户此时唯一能问的就是「它还在跑吗」，而界面答不出来：一次 20 秒的首 token 等待，和一条挂死
    的连接，看起来完全一样。
    **落点**：`tui/live-readout.ts`（刀85 那个文件改名，现在管**两个心搏**：`runningToolReadout`
    与新增的 `liveReadout` 纯函数 + `useLiveReadout` hook）+ `status-bar.ts` 里「忙闲」那一段 + `app.ts`
    的 `轮起` state（提交那一刻，与刀14 的 `lastMs` 同源）。
    **五处取舍**：① **进必留段**（拼在「运行中」后面：`运行中 12.0s`），**不是可选段**——可选段
    装不下就从尾部丢，而这一格的全部意义就是「一直都在」。② **与「上轮 3.4s」同源同口径**：都是
    「用户等了多久」（含工具与重试），一个在跑的时候报、一个跑完报，印法都是 `formatDuration`
    （本仓刀43 的老账：同一个量不许有第二种印法）。③ **闲下来就不报**（交给「上轮」），
    不让屏上同时挂两个耗时。④ **中断态优先**：那时该说的是「再按一次退出」，不是「跑了 42 秒」。
    ⑤ 时钟回拨（`now < 起`）夹掉、不给负数。
    **为什么不进消息区**：同刀85（每秒改 `bodyLines` ⇒ 刀70 的渲染缓存每秒全失效、长会话全量重折行）。
    为什么不做 spinner：一个转动的符号只能答「进程还活着」，答不了「已经等了 20 秒是不是不正常」；
    数字两个都答，且不用为它引入一个每帧变的内容源。
    **判据**：① 单测 3 条（`tui-live-readout.test.ts`）——忙 + 有起点报差额 / ★闲或没起点不给字段 /
    ★与 running 可以并存（工具在跑时两个数都有）/ ★时钟回拨不给。② 状态栏 4 条——`运行中 12.0s`
    的确切文案 / 没给就不多一个字 / ★中断态不挂耗时 / ★**窄到只剩「模型 + 忙闲」时这个数仍在**
    （这条钉的正是「进必留段」这个决定）。③ 透传 1 条（`tui-status-facts.test.ts`：装配那一段
    静默丢字段是本仓的老坑，刀85 已经踩过一次）。④ 真 pty e2e 1 条（**复用 `hang` mock**：收下请求
    永不响应 = 「等模型」最纯的一段静默）——忙时读数上屏 / ★走到 2.x 秒（证明每半秒都在重算）/
    ★此刻屏上**没有** `●`（正文确实没流，这一条判的就是「只有数字在动」）/ Ctrl+C 后变成「已中断」
    且不再挂耗时。
    **变异 5/5 全红**：状态栏不拼 elapsed ⇒ 2 单测红；`liveReadout` 不看 `busy` ⇒ 单测红（闲时也报）;
    `要跳` 只看「有工具」不看 `busy` ⇒ e2e 红（数字不跳，等不到 2.x 秒）；`app.ts` 不 `set轮起`
    ⇒ e2e 红（等不到读数上屏）；`状态素材` 不透传 `elapsed` ⇒ 透传单测红。
    **诚实的边界**：① **不报「预计还要多久」**——那是猜的，本仓的口径是「没量到就不显示」；
    ② **不区分阶段**（等模型 / 工具排队 / 重试 / 压缩摘要，全都是同一个数），要看细分得等 core
    把这些阶段报上来；③ 数字的精度是 0.1 秒、节拍 500ms（`3.0s → 3.5s → 4.0s`），不是秒表；
    ④ 工具在跑时屏上有**两个**时间（`运行中 12.0s` 是本轮、`⏱ bash 3.4s` 是这个工具），
    它们答的不是同一个问题，故都在。

87. ✅ **`Ctrl+F` 搜得到折叠起来的正文**（2026-10-20，刀87）——
    **缺口**：刀82 把「搜哪一份文本」定成了**渲染行**（屏上有什么就能搜什么），代价如实记在
    spec 里：思维链默认折叠、工具卡正文只画前 4 行，**那里面即便有那个词也搜不到**。而
    「刚才那条命令的报错怎么写的」恰恰最常在卡里——用户只能先 `Ctrl+O` 全局展开（十几张卡
    一起铺开、几百行），再搜。这等于把「找一句话」变成了「先把屏塞满」。
    **做法**：搜索期间用 `expandFolds(model)` 的**副本**去渲染与匹配，搜完丢掉副本——折叠状态
    是人的当下意图，不该被一次搜索改掉（`expandFolds` 返回新模型，`entries` 里只重建需要展开的
    那些条目，其余保持同一引用；已经全展开时返回**同一引用**）。
    **一处必须做对的地方**：命中行号、`centerOn` 的居中、`bodyLines` 的折行、`visibleBodyLines`
    的切片**必须是同一份模型**。所以 `BodySearchApi` 多交出一个 `模型`（搜索期间 = 全展开副本），
    壳那边**下游一律用它**——`滚动读数` 与 `bodyView` 都换。只换 `bodyView` 的话，`scrollTop` 是
    在展开坐标系里算的、画却在折叠坐标系里 ⇒「读数说跳过去了，屏上是另一处」。这个错只有
    「展开后高过一屏」时才显形（内容不满一屏时视口把全部行都画出来，滚到哪儿都一样）。
    代价可控：工具卡正文是 core 裁过的预览（`PREVIEW_CHARS = 2000`），全展开也就几十行。
    **判据**：① 单测 2 条（`tui-body-search.test.ts`）——★**两份模型的对照**：同一句话折叠态
    搜不到、展开态恰好一条，且命中行号在展开坐标系里切出来就是那一行 / ★展开后总行数真的变大
    （所以壳必须换模型）。② `expandFolds` 单测 1 条（`tui.test.ts`）——工具卡与思维链都展开 /
    ★**原模型一个字节不动** / 已全展开与没有可折的都返回**同一引用**。③ 真 pty e2e 1 条
    （**新增 `tool-huge` mock**：一次 bash 输出 60 行，折叠只画 4 行）——折叠时 `BIG-60` 不在
    消息区 / `Ctrl+F` 搜它 ⇒ `命中 1/1` / ★屏上**真有那一行**（`│ BIG-60`）/ `Esc` ⇒ 折回去、
    `BIG-60` 又不见了。
    **变异 4/4 全红**：`useBodySearch` 不 `expandFolds` ⇒ e2e 红（等不到 `命中 1/1`）；
    ★`显示模型 = model`（只换匹配不换渲染）⇒ e2e 红（搜到了但屏上看不见——坐标系错位）；
    `expandFolds` 不展开工具卡 ⇒ 单测红；`expandFolds` **原地改**（直接改 `entries` 里的对象）
    ⇒ 单测红（原模型被动过）。
    **踩到的两次假绿**：① 判据写成「整屏里有 `BIG-60`」——搜索框里的关键词**自己**就是
    `BIG-60`，于是「搜到了看不见」这种错也能绿；改成认工具卡正文的前缀 `│ BIG-60`。
    ② 带上前缀之后又假红：命中处被刀83 上了反色（`│ \u001b[7mBIG-60`），`│ BIG-60` 不连续——
    判据必须**先去色**（`去Sgr`）。另一处：第一版用 12 行的 `tool-big` 做场景，展开后不满一屏，
    「渲染与匹配不是同一份模型」这个错**根本显不出来**（变异是绿的）——换成 60 行的 `tool-huge`
    之后才有分辨力。
    **诚实的边界**：① 搜索期间屏上是**全展开**的样子（用户看到的是「我在搜全文」这件事的代价：
    行号也按展开后算），`Esc`/`Enter` 之后原样折回；② 「`Enter` 留下」留下的是**展开坐标系**里
    的位置，折回去之后视口会夹一次（可能不是你刚才看的那一行——此时按 `Ctrl+O` 展开就还在）；
    ③ 展开的是**壳里已有的正文预览**（core 裁到 2000 字符），更长的部分本来就既没上屏也不在
    日志预览里；④ 一次会话如果有几十张大卡，全展开后每敲一个字符要重折几百行——`bodyLines`
    有缓存（刀70），但首次展开那一下是实打实的开销。

88. ✅ **段内的软换行不再被当成「一行」再折一次**（2026-10-20，刀88）——
    **缺口（真帧取证）**：100 列终端里跑一轮普通回答，段落第二句
    `于是同一句话在不同目录下算出两个 key。`（40 列）被折成两行，
    第一行只用了 30 列就把剩下六十多列白扔；把宽度调窄还会在中间**多出一行纯空白**。
    这是「排版说不出哪里不对、但一眼觉得松垮」的典型——用户在意的正是这个层面。
    **根因是一句注释和它的实现不一致**：`renderMarkdownToAnsi` 用 `breaks: true`（有意——模型
    输出里的单换行要忠实兑现成换行），于是段内每个 `\n` 都走 `br()` 返回 `'\n'`；而
    `paragraph` 那句注释写着「⇒ **按行折**」，代码却是
    `this.折(this.parser.parseInline(tokens))` —— 把**含 `\n` 的整段**交给一个只折**一行**的函数。
    `\n` 既不被当行界、又留在参与 `displayWidth` 累加的字符串里 ⇒ 折点按一个错的总宽算，
    落点自然飘；宽度再窄一点时断点正好压在 `\n` 上，就折出一个只有换行的空行。
    **做法**：`parseInline(...).split('\n').flatMap((l) => this.折(l))` —— 先按 `\n` 拆、各折各的。
    这是 `markdown.ts` 里**唯一**漏拆的一处：`blockquote`（第 248 行）、`list`（302 行）、
    表格行（357/376 行）本来就在循环里逐行折，所以只有普通段落有这个毛病。
    **判据**：`tui.test.ts` 新增 describe「段内软换行」3 条——★宽 96 时**两句话就是两行**、
    第二句整句留着（旧行为在这里被折成 `…算出` + `两个 key。`）/ ★宽 68 时**结果里没有一个
    空串行**（旧行为多一行纯空白）/ ★宽 20 时**仍然按宽折**且每行不超宽（这一条防的是
    「干脆不折」那种修法：只删 `折` 能骗过前两条）。
    **变异 2/2 全红**：① 回退成「整段一次折」⇒ 前两条红（失败信息逐字复现真帧的折点）；
    ② 拆了行但把 `折` 换成 `[l]` ⇒ 第三条红（超宽）。
    **诚实的边界**：`breaks: true` **没有动**——它是「模型换的行就换行」这条产品判断，本刀只修
    「换行之后折得对不对」；软换行在 CommonMark 里本该是空格，本仓选择忠实兑现成换行，
    因此段落里两句话在终端上永远是两行（不会像浏览器那样合并重排）。

89. ✅ **并行工具在状态栏报个数，耗时改成「最久的那个」**（2026-10-20，刀89）——
    **缺口（纯函数取证）**：core 的工具**当前全并行**（`Tool.isConcurrencySafe` 那一栏在本基
    「不接线，工具当前全并行」），所以「一次三个工具一起跑」是常态而不是边角。而刀85 的读数
    只印**一个**名字，于是两件事同时不成立：① 屏上分不出「一个跑了 9 秒」与「三个在跑」；
    ② 它取的是**最后一条**，每完成一个就换人报——实测（A 起于 1s、B 3s、C 9s，now=12s）
    三个都在时是 `⏱ grep 3.0s`，C 一完成就变成 `⏱ read_file 9.0s`：**数字变大 = 看起来像时间
    倒流**，而刀85/86 放这个读数的全部意义就是「它在单调地走」。
    **做法**：`runningToolReadout` 扫全部 entry（不再从尾往前找到第一个就返回），交回
    `{ name, ms, count }`——`count` 是同时在跑的条数，`name`/`ms` 取**最早起的那个**（最久的）。
    状态栏 `runningToolSegment`：`count > 1` ⇒ `⏱ 3 个 · bash 12.0s`，`count === 1` ⇒ 保持
    老文案 `⏱ bash 3.4s`（最常见的情形不为「只有一个」多印两个字）。
    **为什么报最久的**：它的数字一直单调；换人只发生在「那个完成了」时，且方向是**变小**
    （语义清楚：最久的结束了，现在最久的是这个）。刀85 原注释担心「报最老的那个会让人以为
    卡在早就不动的那一步」——那条担心不成立：它还在 `running`，就没完成。
    **一处必须对齐的口径**：`count` 与耗时必须覆盖**同一批行**。缺 `toolStartedAt` 的 running 行
    （旧数据/别的宿主）**既不当「最久的」、也不计入 `count`**——否则屏上会报一个数不出来的数。
    **判据**：① `tui-live-readout.test.ts` 改 1 条 + 新增 3 条：★多条并行时报最久的那个且交出
    个数（3 条，`bash`/`read_file`/`grep` 起于不同时刻）/ ★最久的那个完成后换到次久的、读数
    **变小**（`9000 → 8500`，钉住「不是 3s 跳到 9s 那种倒退」）/ ★缺时间戳那条既不算数也不算个数。
    ② `tui-status-bar.test.ts` 新增 1 条：`⏱ 3 个 · bash 12.0s` / `⏱ 2 个 · bash 900ms` /
    `count === 1` 时不加「1 个」（老文案逐字不变）。③ 真 pty e2e 1 条（**新增 `tool-parallel`
    mock**：一次回两个 tool_calls，`sleep 3` + `sleep 5`）——状态栏出现 `⏱ 2 个 · bash N` /
    **先起的那条跑完后个数回到不说「2 个」的老文案**（计数是现算的，写死成 2 就永远等不到）/
    两条都跑完 ⇒ 读数整段消失。
    **变异 2/2 全红**：① 回到「取最后一条」⇒ 单测 2 条红；② `count` 写死成 1 ⇒ 单测 2 条红 +
    e2e 红（等不到 `⏱ 2 个`，40 秒超时后打末帧）。
    **诚实的边界**：① 换人那一刻读数仍会跳一次（`11.0s → 9.0s`），只是方向是变小——「最久的那个
    已经完成了」比「时间倒流」好读，但两次采样之间本来就可能跳；② 报的是**最久的那个**，不是
    最慢的（跑完才知道谁慢）；③ 个数与耗时都在**可选段**里，窄终端上整段会被丢（刀43 的老规矩：
    丢了也不是无声的，`/status` 里没有对应读数——它不是常驻或然事实，是「此刻」的）。

90. ✅ **候选表与上方的消息区之间留一行呼吸**（2026-10-20，刀90）——
    **缺口（真帧）**：118×37、`/` 刚敲下去那一帧里，消息区最后一行是 `改完记得跑一次 npm test。`，
    紧贴着的下一行就是 `▸ /allow-dir [路径] [--save] | rm <序号>  加/撤一个只读根目录…`——
    中间**一行空都没有**，而两处的缩进又都是 4 列，于是补全表读起来像正文的**续行**。正文自己
    也可能以 `/` 开头（贴一段命令行输出、贴一条绝对路径），那就彻底分不出哪儿是对话、哪儿是候选。
    **做法**：`menuView` 候选中时先画一行空白。空行写成 `' '` 而不是 `''`——刀18 的老坑：
    空串那一行会被 ink 裁掉，等于没留。这个行数**只有一个来源**：新函数 `menuTopPad(候选中)`，
    画的地方（`menuView`）与算高度的地方（`app.ts` 的 `menuRows`）都读它。
    **顺带收口**：「这一块占几行」的三段算式原来手抄在 `app.ts` 里（刀29 数错过一次把消息区顶出
    屏幕；刀56 开窗加两行读数、刀90 加呼吸，每回都得记着「另一边也要加」）。现在整条算式搬进
    `chrome.ts` 的 `menuBlockRows`，与 `menuView` 同源；`app.ts` 因此少了 2 行（798 行，仍在
    800 以内——它已经贴着源码预算红线）。
    **判据**：① `tui-layout.test.ts` 新增 describe 4 条：★候选中恒多占一行 / 不候选一行都不占；
    ★**首行真是一行空白**（等于 `' '`；判空串会绿，故这条必须比字符串）；★**画的行数 == 算的行数**
    （6 组：0 条 / 3 条 / 16 条游标贴顶 / 16 条游标居中 / 16 条游标到底 / 上限为 0 的退化）；
    ★让位（面板/提问）⇒ 两处都是 0，索引中 / 搜索行各占一行且不带呼吸。② 真 pty e2e（并进
    `刀29` 那条 80 列版式判据，3 行断言）：候选块首行是选中项、**它上面那一行是空行**、再往上
    必须是内容（只判前一半会恒绿——消息区本来就可能全是补的空行）。③ 真帧 118×37：候选表上方
    出现空行，总行数仍是 37（消息区 18 → 17 行）。
    **变异 3/3 全红，且三条判据正交**：① `menuTopPad` 恒 0 ⇒「恒多占一行」与「首行是空白」红
    （**「画=算」那条仍然绿**——同源之后它抓不到「两边一起少一行」，所以那两条实值判据必须留着），
    真 pty 那条也红（报出旧行为：`╰────…` 卡片底边紧贴候选）；② `menuBlockRows` 里漏掉
    `menuTopPad(true)` ⇒「画=算」红（`expected 1 to be +0`）。
    **诚实的边界**：① 那一行是从**消息区**借的（`候选上限` 没跟着减一）：118×37 下消息区 18 → 17 行，
    内容正好超一行的会话顶部会少显示一行——终端的每一行都是抢来的，这笔账总得记在某一处；
    ② 它只解决「分层」，不解决「正文与候选长得像」的根问题：`▸` 标记与青色仍是唯一的分辨手段。

91. ✅ **工具卡折叠时头尾都留（结论在末尾）**（2026-10-20，刀91）——
    **缺口（两处取证）**：
    ① **代码里的自相矛盾**：core 的 `previewOf` / `truncateMiddle` 特意裁成「头 + 省略 + 尾」，
       理由写在注释里——「工具的**结论与报错几乎总在输出末尾**：stack trace 的最后一行、`FAIL`/`error:`
       汇总行、`N passed / M failed`……只留头等于把最有用的部分丢掉」。而壳这一层 `foldRows`
       **只留头**，注释给的理由是「正文本身已经是头+省略+尾，卡片这层再留尾就重复了」——
       那条推理只在**展开**时成立：折叠态只画头 5 行，`previewOf` 留下的尾巴一个字都看不见。
    ② **118×37 真帧**：造一条结论在末尾的输出（`RUN v3.2.7` + 20 行噪声 + `FAIL …` /
       `AssertionError: expected 2 to be 1` / `Tests 1 failed | 120 passed`），折叠态是
       `│ RUN v3.2.7 / │ 1 / │ 2 / │ 3 / │ … 还有 22 行（Ctrl+O 展开）`——**最该看的两行恰好在
       被折掉的那 22 行里**，而展开要按 `Ctrl+O`，那是**全局**展开（长会话里一次把所有卡摊开）。
    **做法**：`foldRows` 折成**头 ⌊foldLines/2⌋ 行 + 一行读数 + 尾 ⌈foldLines/2⌉ 行**（头少尾多，
    与 core 留尾同一条理由）。折叠态总行数仍是 `foldLines + 1` —— 消息区的高度算式一行都不变
    （刀29 的老账：这里多一行就把消息区顶出屏幕）。工具卡 5 行 ⇒ 2 + 读数 + 3；
    思维链 3 行 ⇒ 1 + 读数 + 2，顺带得到一个副作用：**流式时折叠态的尾巴一直在动**，
    等于刀85/86 想要的那个「它还活着」的心搏，不用再为它加任何定时器。
    **判据**：① `tui-tool-card.test.ts`：老判据改成精确数组（`LINE-1`,`LINE-2`,读数,`LINE-10`..`12`，
    且提示行 `kind === 'more'` 且在中间）+ 新增「折叠态总行数仍是 `n + 1`」；
    ② `tui.test.ts` 三条老判据按新形状重写（工具卡 / 两张卡对照 / 思维链）——「两张卡对照」那条
    原来拿 `LINE-12` 区分展开与折叠，现在尾行两张都有，改用**中段** `LINE-5` 区分（并**反过来**
    钉住「尾行两张都有」）；③ 真 pty e2e 两条（刀13 / 刀15）同样改成「中段不可见 + 尾行可见」；
    ④ `tui-body-search.test.ts`：刀87 的样本从末行换成中段（末行现在折叠态就搜得到），
    并**新增一条反向判据**「折叠态尾行本来就看得见 ⇒ 它也搜得到」——两句话都钉住，否则
    「折叠态搜不到」会被误当成通用结论。
    **变异 2/2 全红**：① 回到只留头 ⇒ 单测 6 条红 + e2e 红（等不到 `LINE-12`，60 秒超时后打末帧）；
    ② 头尾分配取反（`Math.ceil`）⇒ 单测 2 条红（尾部少了 `LINE-10`）。
    **诚实的边界**：① `[耗时 …]`（`G2-63` 的模型可见耗时头）是正文第一行，占了折叠预算里的一行
    ——折叠 5 行里实际只有 4 行是工具输出，头部只够 `[耗时]` + 第 1 行（要更多头部信息得展开）；
    ② 尾部严格按**行**取三行，末尾若是空行就占了预算（不跳空行——跳了会让折叠高度不定，
    而高度进 `bodyHeight` 算式）；③ 行的取舍与 core 的 `truncateMiddle`（按**字符** 2000 裁）是
    两道独立的闸：一道在 2000 字符处切头尾，一道在 5 行处再切，极端长行下两者都可能成为短板。

93. ✅ **`/feedback`：终端里也能批阅一条回复**（2026-10-23，刀93）—— 补齐 `TODO.md`「结构化人工反馈事件」
    的最后一块（事件 / fold / HTTP 端点 / Web UI 按钮都在，**只有终端里没法批**，而本仓主界面是终端）。
    **形态**：`/feedback <+|-|备注…>`；`+`/`-` 给**最后一条有正文的助手回复**记好评/差评（后面可跟备注），
    其余话当会话级备注。**三条判断**：① 目标由壳挑（TUI 没有选中通道，让用户敲 seq 等于逼他翻日志），
    所以回执**必须点名 `seq N`**；② 首 token 必须**恰是** `+`/`-` 才算评级（`+1` 是备注）——记错的
    元数据比没有更糟；③ 拒绝时一个字节不落（空参数说用法、没有可指的回复就明说）。**解析、挑目标、回执
    文案全在 `tui/feedback.ts`**（纯函数 + `recordFeedbackIn`），壳只接线（`panels.ts` 的 `feedback` 一行）。
    **判据**：`test/tui-feedback.test.ts` 9 条 + 真 pty e2e 1 条（装配层：回执含 `seq N`、盘上
    `feedback/recorded` 的 `messageSeq` 指最后那条、空参数不落新事件）+ `变异 3/3 真红`（目标 `- 2` ⇒ e2e 红；
    评级分支失效 ⇒ e2e 红；首**字符**判 `startsWith` ⇒ 纯函数红）。
    **边界**：撤回仍只有 Web UI 一个入口；命令面首版不记 `category`、不做 `--at <seq>`（重估条件见
    `spec/message-feedback.md` 的演进节）。

## 键位（刀1 + 刀8 + 刀9 + 刀11 + 刀12 + 刀13 + 刀15 + 刀16 + 刀22 + 刀23 + 刀24 + 刀49 + 刀52 + 刀58 + 刀60）

> **归属原则**（刀8/刀9/刀11/刀12/刀16 的取舍）：`Ctrl+A/E/U/K/W`、`←→`、`Backspace/Delete`、`Ctrl+Z/Y` 归**输入区**（同类一致的语义）；消息区滚动只留 `PgUp/PgDn`。`Ctrl+U/Ctrl+D` 是唯一的**双义键**：输入非空 → 编辑（删到行首 / 前向删除），输入为空 → 回落到半页滚动。补全列表打开时 `↑↓`/`Tab`/`Esc` 先归列表；帮助面板打开时 `↑↓`/`PgUp/PgDn` 先归面板；历史搜索打开时 `↑↓`/`Ctrl+R`/`Esc`/`Ctrl+C` 先归搜索；**模态面板（刀16）在帮助面板之前**——它压着消息区与输入区，故连输入键一并吞掉。六处都出于同一条不变量——借 `kimi-code` `custom-editor.ts:477-494` 的「**只在真有可操作对象时才吞键**」（搜索态下输入区躺的是**预览**，模态层下输入区压根不在屏上，所以那两处都几乎吞掉所有键：其余键先退出、再照常处理）。`Ctrl+O` 是这条不变量的**反例侧**：它改的是消息区、不动输入区，故不看输入是否为空；没有可展开的块时它也只是空操作（刀15 起它一并管思维链——同一把尺子的又一处用例，不发明第二个键）。**确认条 / 提问块（刀58）排在这四类之前**：它压着输入区，且屏上等的就是**那一个答案**（漏一个键等于答错一件），所以 `app.ts` 在分派浮层之前先把它整块交给 `promptKey`（`overlay-keys.ts` 管不到它）。**这四类浮层的分派（刀23）集中在 `tui/overlay-keys.ts`**：文件里那四段的先后**就是优先级**，每段返回「这一键是否已被浮层处置」；`app.ts` 只留浮层**之外**的键。**vim 模式（刀24）排在这四类之后**：浮层是**模态**（它占着屏，那一屏的按键就不该进输入区），vim 是输入区自己的模式——浮层关掉才轮到它；且 `vimKey` 交回（`consumed: false`）的键照常往下走（编辑键、历史、补全、`/` `@` 入口都不受影响）。

| 键 | 动作 |
|---|---|
| Enter | 提交（`expandPastes` 展开折叠的粘贴块后发出）；**回合在跑时不是丢弃也不是打断，而是入队**（刀60，见下一行）；以 `/` 开头则走命令分派，**不进模型**；以 `!` 开头则整行走本机 shell（刀21——同一道门真执行，但**不进对话上下文、也不进会话日志**）；搜索中则是**采纳**（只填进输入区，刀12）；模态面板打开时：`select` 采纳当前项、`info` 关闭（刀16） |
| **回合跑着时 Enter（刀60）** | 把输入区那句话**排进队**（上限 20，满了拒新的并回一条系统消息说清）→ 清空输入区 → 输入区上方出现 `⏸ 排队 N 条 · 本轮跑完依次发出 · 下一条：…`；本轮结束（成功或失败都算）自动发下一条。`/` 命令与 `!` 也照此排队（它们不占「运行中」，发完立刻看下一条）。**粘贴在忙时仍被丢弃**（`usePaste` 的闸门没跟着改——一段粘贴不该悄悄排成一条待发消息） |
| Alt+Enter / Ctrl+J | 输入区换行（多行草稿） |
| **Ctrl+V** | **粘贴**（刀72/72c）：剪贴板里是图 ⇒ 输入区落一个 `[图片 #N 尺寸 类型 体积]` 原子 token（提交时随消息发给模型）；**不是图 ⇒ 当普通粘贴**（把剪贴板文本插进来，含折叠）。**唯一的粘贴键**（`Alt+V` 已删）；**`Cmd+V` 到这个程序的距离比想象远**（详见刀72 条：VS Code 里它连字节都不发，想用只得把它绑成 `\u0016`） |
| `?` | 帮助面板开/关（刀11）。**只认空输入**：有草稿时它就是问号本体 |
| Tab | 补全列表打开时采纳当前高亮项（刀9） |
| Ctrl+R | 反向搜索输入历史（刀12） |
| Ctrl+F | **在消息区里搜一句话**（刀82）：输入区上方出现 `/ 关键词▏ · 命中 3/11`，输入即跳到最新命中并居中；`↑` 更早一条 / `↓` 更近一条（两端循环）；`Enter` 留下（位置不回原位）、`Esc` 回原位。搜的是**已经画出来的行**——但搜索期间会**先把所有折叠的卡与思维链展开再搜**（刀87），搜完原样折回去，所以藏在卡里的报错也搜得到；命中那一行里**第一处**命中上反色（刀83） |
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
| 滚轮 / 触控板 | 消息区一格 3 行（刀49）；帮助面板与模态面板打开时滚它们自己。**开了鼠标上报**（`1000h`+`1006h`）的代价：终端自己的拖选复制要按住 `Shift` |
| Ctrl+C | 回合中 → 中断当前回合；空闲 / 连按两次 → 收尾退出（刀8 修正，见刀5 备注）；搜索中 → 退出搜索（**不是**退出 TUI，刀12）；模态面板打开时 → 关面板（**第一次不退出**，刀16） |
| 其他键（模态面板打开时） | 先关面板、再照常处理（刀16——面板压着输入区，漏键等于在看不见的地方改文本） |
| **确认条 / 提问块打开时（刀58）** | 这一层是**模态且吞掉所有键**（漏下去的键会在看不见的地方改输入区，同模态层那条理由）。`↑↓` 移动（含末行「自己回答」，循环）、`Space` 多选勾选、`Tab` 切「选项 ↔ 自己回答」、`Enter` 提交（自由行为空 / 一个都没勾 ⇒ **不提交**）、`1…9` 直选、权限另认 `y` 允许一次 / `n` 拒绝（**按选项 id 取义，与第几项无关**——刀67 起确认条摆的是选项表（三到四档，刀68 加了「总是允许（写进设置）」），`n` 不再等于「第二项」）、`Esc` 与 `Ctrl+C` = 取消（**权限 = 拒绝**，fail-closed；提问 = 空回答）。在选项行直接打字等于「切到自由行并带上这个字」；**自由行里有光标**（刀81）：`←→` 移一格、`Ctrl+A/E` 行首/行尾、`Ctrl+U/K/W` 删到行首/行尾/前一个词、`Backspace` 删光标前、`Delete` 删光标处（两键在光标处**不同义**） |
| `vim` 模式（`/vim`） | 刀24：`Esc` 回普通态、`i/a/I/A/o/O` 回插入态；普通态里 `hjkl`/`wbe`/`0^$`/`gg G` 移动，`dw/cw/yy/dd/x/r/~/J/p/P/u/.` 编辑，`f t ; ,` 查找，`iw/aw`、引号/括号文本对象；当前档写在状态栏最左边。**普通态空闲时 `?` 仍归壳**（帮助面板）；`/` `@`、方向键、`PgUp/PgDn`、多字符粘贴、`Ctrl+X` 一律交回，其余照旧。缺省**关** |

滚到底（`follow` 恢复 `true`）即恢复吸底。

---

## 演进：产品面清单的**现状核对**（`P1-72`，2026-10-21，只读裁定 + 不做论证）

条目（二手研究）说「视口硬编码 40 行、无回溯无鼠标」。**这两条都已过时**，逐项核对：

| 条目里的那一项 | 现状（证据） |
|---|---|
| 视口硬编码 40 行 | **不成立**：`app.ts` 的终端尺寸是 `stdout.rows ?? 24`，且**订阅 resize**（刀79）；消息区行数由 `win.rows.length` 决定 |
| 无回溯 / 无分页 | **已有**：消息区滚动 / 整页 / 半页 / 吸底恢复（刀1），键位见上表 |
| 无鼠标 | **已有**：`mouse.ts` 是滚轮协议解析的唯一一处（`1000h`+`1006h`，SGR）；一个 chunk 里挤多格也认得（刀49，`tui-mouse.test.ts` 钉纯函数） |
| 无 theme | **已有**：`/theme` 三档 + 偏好落 `ui.theme`（刀19），与网页端同一个键 |
| 无 keybind 档 | **部分**：`vim` 两档（刀24，偏好落 `ui.vim`）；固定键位表见上表 |

**剩两项，取证后不做**：

- **插件化 sidebar**：没有「谁来写这个插件」的消费方 —— 本仓的等价物是 `/` 面板与 `@` 文件补全，两者都
  **自带数据源**（会话内命令表 / 文件索引），把它们做成「可插件化的侧栏」只会多一层装配与一套生命周期，
  而收益（换布局）在纯终端里看不到。**重估**：出现「第三方要在侧栏放自己的面板」的真甲方。
- **可配 keybind**：现有键位是按平台/终端习惯取的（先例：粘贴走 `Cmd+V`），且**没有键位冲突现场**
  （用户没报过「这个键被输入法/终端抢了」）。暴露一张可配表 = 把「键位冲突」的解释成本转给用户，
  还要为每个可配键写「配错时怎么办」。**重估**：用户报出具体的键位冲突（那时按那一个键做，不开整张表）。

### 同族第 4 例：`刀53` 的「切家基线」取早了（2026-10-23，pre-commit 全量红）

`刀53`（`/model` 跨提供方）最后一条判据是「切走之后甲家不该再收到任何请求」，做法是**取基线**
`切家前 = (await 收到(rec1)).length` 再比对。基线取在 `干完了。` 那一刻 —— 而**收尾的派生请求**
（记忆提取）是收尾之后才发的 ⇒ 它稍后落到甲家，计数 1 → 2，判成「切走后又漏了一条」。单跑恒绿、
满载红。修法：把基线挪到**真收尾**那条同步点（状态栏 `ctx …/1.0M` 出现）之后，判据不动。
**教训**：凡「取基线再比增量」的判据，基线的同步点必须是**这一轮真的结束**（不是正文上屏），
否则异步尾巴一律会被算成增量 — 与「`去掉派生()`」是同一条纪律的两种写法。

## 演进：异步尾巴也会落在**请求记录**里（2026-10-23，刀21 全量红）

**症状**：`npm run check` 全量（5906 条）时 `刀21`（`!` 整行走本机 shell）红在最后一条判据
「空命令同样不进对话（对话请求一动不动）」；单跑恒绿。

**两处根因，都是老朋友的第五次现身**：

1. **丢回车**（第三族）：`tui.write('!echo …') + sleep(200) + write('\r')` —— 满载时那 200ms 不够
   输入区挂载/消化，回车落空。修法同刀11：`await tui.发命令('!…')`（等输入区真出现 `› <text>` 再回车）。
   本条里三处（`!echo` / `干活` / `!`）全换。
2. **异步尾巴落在「请求记录」里**（新形态，但同 `去掉派生()` 那条纪律）：判据 `对话请求()` 读的是 mock
   的 `rec.jsonl`，只滤掉 guardian 的「安全审查器」那一发；而**记忆提取**（`auto-memory.ts` 的
   「你是记忆提取器」）是**回合收尾之后才发**的异步尾巴 ⇒ 它落在「快照前」还是「快照后」决定判据红不红。
   本文件 826 行那条注释早已记过同一件事的另一面（「同一份代码快照拿到 3、收尾变 4」）。
   修法：`对话请求()` 同时滤掉这两类**不是对话回合**的单发请求。

**判据（新增 2 条，都是确定的）**：本场景请求数 ≥ 3（guardian 审查 + 一轮对话 + 记忆提取，
实测探针得 3 发）、且 `对话请求()` **不含**「你是记忆提取器」。**变异 1/1 真红**：只留审查器那道过滤
⇒ 这两条红。

**如实记**：丢回车那一步**没有**做变异 —— 它的红只在 CPU 满载时出现，单跑下「不等输入区」照样能过，
所以这里是**同类替换**（与刀11/刀9 同一手法），证据是三次真实现场而不是一次变异。
同文件里还有 106 处「写 + 固定 sleep + 回车」的老写法，**没有**顺手全换（不是这一刀的范围，
也避免一次改动上百处把真判据埋掉）—— 下次再撞同类红，就地换那一处。

**第三次全量又撞三处**（`刀13`「等不到工具卡尾行」：末帧停在 `› 跑一条长输出`；`刀20`「等不到慢回合正文」：
末帧停在 `› 慢慢想`；`刀76`「等不到复制回执」：末帧停在 `› /copy` —— 三条的状态栏都还是「空闲」，
命令压根没提交）⇒ 按上一条纪律就地换 7 处（`刀13`、`刀91` 区那条、`刀8`、`刀20`、`刀76` 的三发
`给我一段 markdown` / `/copy` / `/copy code`；形状完全相同）。按「`tui.write('…')` 之后紧跟 `sleep` 再
`write('\r')`」这个**形状**现在数得 **90** 处（上面记的 106 是更宽的计数口径，两次口径不同、不互相减）。
累计现场 **12 处**已被真帧换掉：刀11 / 刀9(按键) / 刀21 / 刀43 / 刀50 / 刀13 / 刀91 区 / 刀8 / 刀20 / 刀76×3。

**同一次全量还红了一条非 TUI 的同类**：`subagent-isolation.test.ts` 的「后台 + 有改动 ⇒ 保留」用
`setTimeout(200)` 等后台 worktree 写完（固定等待当同步点，满载下不够）⇒ 换成**轮询**（250×20ms），判据没动。
三次全量共红 5 条（刀13 / 刀20 / 刀76 / 刀53 / subagent-isolation），**全部是时序**，每次单跑各条皆绿。
这是一条值得记住的读数：**满载时同一形状的假红会轮着出现** —— 一次全量绿不代表这一族清完了
（第三次 pre-commit 又撞 `刀25` `› 你好`、`刀20` `› 干活` 两条，与前面几条同一个形状）。

**第四次：把这一族批量结清（2026-10-23）**。「改一次只换真红过的那几处」在**每轮全量都会再撞 1–2 条**时
不再划算（每轮 3 分钟 + 一次提交失败），于是把同形状的发送点**机械替换**成 `发命令`：正则只认
`tui.write('<字面量>') + await sleep(N) + tui.write('\r')` 这三行的紧邻序列，共换 **86 处**。
**三处刻意保留**老写法 —— 它们的「写」不是发给输入区（`发命令` 会等 `› <text>`，在那里永远等不到）：
反向搜索框里打 `缓存`、设置面板与提问块里按 `↓` 再回车（`'\u001b[B'`）。这三处是**人工核**出来的
（按「前几行有没有另一个 `tui.write`」扫一遍，`\x`/`\u001b` 字面量全部过目）。
改完把整个 e2e 文件 67 条真跑一遍：全绿（59.7s）。至此这一族的**形状**只剩那 3 处（都是有理由的）。
**纪律更新**：这类「固定等待当同步点」的假红，一旦在本机满载下**连续两轮**都出现，就该批量结清，
而不是一条条等它现行 —— 但批量替换必须**逐个核目标是不是输入区**（机械替换会顺手改坏 3 处
非输入区的按键序列，这是本轮实测）。

**同日第二次全量又撞了两条**（`刀50`「等不到回合收尾」、`刀43`「等不到这一轮落屏」，两条都是
`write + sleep(200~250) + '\r'` 发送的）⇒ 就地换 `发命令` 三处（刀50 一处、刀43 两处）。
**这两条同样没有变异证据**：它们的红同样只在满载时出现。如实记下累计现场：刀11 / 刀9(按键) /
刀21 / 刀43 / 刀50 —— 同一个「用固定等待当同步点」的错，共 5 处已被真帧换掉。

### 同族第 5 例：批量替换漏了「换过名的接收者」与「不是发送点、是单帧读数」（2026-10-23）

第四次批量替换用的正则锚在 `tui.`，可 `刀19` 的第二、三段用的是**重启后的那个 TUI 实例**
（`二号.write('/theme')` + `sleep(250)` + `'\r'`，3 处）⇒ 同形状但没被扫到，全量 check 又红一次
（末帧就是 `› /theme` 停在输入区）。补法同前：`await 二号.发命令('/theme' | '/theme purple' | '/theme dark')`。
**教训**：批量替换的正则要锚在**方法名**上（`.write('…')`），不是锚在某个变量名上 —— 一个测试里
常有 `二号`/`三号` 这类重启实例；扫尾时按「`.write('字面量')` 且其后几行有 `.write('\r')`」重扫一遍，
本次重扫命中 8 处，其中 5 处是**面板/搜索框**的按键（已 waitFor 同步过，保留）。

**同一次全量还红了一条读数判据（`刀25`）**：`状态栏金额` 与 `/cost` 面板合计比的是**同一帧**
（`expect(状态栏金额).toBe(面板金额)`），而状态栏那笔是**问日志要**的 —— 第二轮收尾之后它可能还停在
前一轮的数上（真红现场：面板 20 / 状态栏 10）。**不是产品缺陷**：单跑恒绿、满载才红。
修法把判据改成**收敛式**：先在面板里读合计（面板刚查过日志，是最新真相），Esc 关面板后用
`waitFor` 等状态栏金额**收敛到**那个数（15s），再断言一次。
**判据没放水**：把 `tui.ts` 的状态栏金额退回「这一轮的 `r.cost`」（刀25 修之前的形状）⇒ 这条
**17.8s 超时真红**，报的就是「等不到状态栏金额收敛到面板合计」；恢复后整文件 67/67 绿（51s）。
**这一族的第三种形状**（前两种是「固定等待当同步点」与「按固定字节截尾」）：**两次读数在同一帧上比**。
它们该比的是**最终一致**，不是「谁先算完」——凡是「两处显示同一个数」的判据，先问清哪一处是**现查的真相**、
哪一处是**可能滞后的缓存**，然后对后者用 `waitFor`。
