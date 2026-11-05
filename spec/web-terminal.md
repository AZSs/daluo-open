# web-terminal：右栏终端面板（行式 shell）

> 状态：**accepted（已实现，2026-09-18）**。用户口径：「对齐 dsh，他有啥咱就有啥，**包括但不限于终端**」——
> 这句话同时解除了 `spec/web-ui.md` 决策 24 那个「不做 dock 引擎」的触发条件（有第二个面板）。
> 参考实现：dsh `packages/terminal/{terminal,terminal-bash,tool-terminal}`（**服务 + 后端 + 模型工具**三层）。

## Problem Statement

右栏只有「看」的能力（文件树 / 文本预览），没有「跑」的能力：想在工作区里敲一条命令，得切到系统终端
（还得自己 `cd`）。dsh 的终端是宿主服务（持久 PTY 会话）+ 模型工具（`terminal_open/send/read`）两层；
用户点名要终端 ⇒ 本片落**服务层 + 用户面板**，模型那一层当时单独排（见文末「仍未做」）—— **那一层后来落了**（`agent/tools/terminal.ts` 的 `terminal` 工具，六个动作；见文末那条的更新）。

## 关键决策

1. **行式契约，不做终端仿真**（上游原话：*Full terminal emulation is deliberately deferred; ordinary
   line output and the private prompt marker are the supported contract*）。我们存的是**行**：净化后的文本
   进有界回滚，`read` 给行页。TUI 程序（vim/htop）、光标寻址、鼠标都不在契约里。
2. **不要 PTY**（**实测定的**，不是省事）：先按上游思路用 `script(1)` 借一个 PTY，但 macOS 的 BSD
   `script` 在 `stdio: pipe` 下当场退出 —— `script: tcgetattr/ioctl: Operation not supported on socket`
   （它要把自己 stdin 的终端属性复制到新 pty，而我们的 stdin 是管道）。同一次实测里
   `bash --noprofile --norc -i` **直连管道是通的**：命令输出、提示符（交互式 bash 把 PS1 打给 stderr）、
   提示符标记一个不少 ⇒ 形态定为管道直连。代价如实记：**没有行回显**（tty 驱动才有；bash 自己会回显它
   读到的整行，所以正文里照样看得到命令）、**没有 TUI**、`rows/cols` 只能当 `COLUMNS/LINES` 导出
   （advisory）。
3. **净化器逐字移植** dsh `terminal-bash/src/sanitize.ts`：CSI/OSC/双字节转义摘掉、**跨块承接**（一个
   序列可能横跨两个数据块）、CR/CRLF 归一、超界丢弃、退出时 flush。`PROMPT_MARKER_PREFIX = '133;D;'`
   与 `CONTROLLED_PROMPT = 'daluo> '` 同源（iTerm2 的 prompt-end 标记，bash 的 `PROMPT_COMMAND` 每次
   提示符前吐它）。
4. **启动头一条命令 `set +m; exec 2>&1`**（两件都有实测依据）：
   - `set +m` 关掉 job control —— 交互式 bash 即使没有 tty 也会给前台命令**另开进程组**
     （`ps` 里 `sleep 30` 的 PGID 就是它自己），于是 `kill(-shellPid, SIGINT)` 够不着它（探针里 sleep
     照样跑满 30s）；关掉之后前台命令留在 shell 的组里，组信号一击即中、shell 自己还活着。代价：没有
     fg/bg 作业控制（中断是必需项，作业控制不是）。
   - `exec 2>&1` 把两个通道并成一个 —— 提示符/标记走 stderr、命令输出走 stdout，那是**两条管道**，
     到达顺序无保证（实测 6 次里红 1 次：标记先到、`line-10` 还没到 ⇒ 就绪判定提前结）。真终端本来
     也只有一条流，合并之后顺序由内核那条管道保证。
5. **就绪判定认「哨兵」，不认提示符**：交互式 bash 会把我们写进去的那一行**回显在提示符那一行里**
   （`daluo> echo hi`），所以「看见提示符」在文本上分不出「上一条命令的提示符」还是「这一条的」——
   上一条的提示符会把这一次 send 提前判成就绪（实测：viewports 里下一半输出还没到）。于是
   `send()` 送完用户的字之后再送一条只打印 `ESC ] 133;S; BEL` 的命令：**它跑完 = 用户的命令跑完**。
   边界如实记：送 stdin 型交互程序（`cat` 之类）时这行会被那个程序当输入吃掉——行式契约里不含交互程序。
6. **中断之后要先等它回到提示符**（`waitForPrompt()`）：实测 bash 收到 SIGINT 会**丢掉已经缓冲的输入行**
   （真终端里 Ctrl-C 就是丢掉半截命令），不等就写下去，那一条可能被一起丢掉。面板/工具的用法是
   中断 → 等回到提示符 → 再写。
6.5 **首屏要干净**（用户把首屏那几行贴回来过）：**一个等着输入的提示符**，没有别的。
   两处来源分别处理——①macOS bash 3.2 的弃用提示（`BASH_SILENCE_DEPRECATION_WARNING=1`，实测关得掉）；
   ②**重复的提示符是我们自己的管道造成的**（启动注入那条命令也会带一个提示符）：收成一个，
   且判定只在「末尾确实连着两个提示符」时成立（注入命令若吐错误，错误行挡在中间，一个字都不吃）。
   提示符正文（PS1）与标记（`PROMPT_COMMAND` 的 printf）是**两次写**，所以要**先等一拍**再判——
   第一版不等，实测 3 次里 2 次没收到（判据连开 3 次就是钉这个）。
6.6 **「输出停了」（`inferred_idle`）要成立，前提是本次等待期内真的来过输出**（2026-09-21 修）：
   这一档是哨兵没来时的兜底，但**一个字节都还没来过**时的安静分不出「还没起来」和「跑完了」
   ——shell 冷启动 / 加载 rc 慢于 `idleSilenceMs`（并发全量跑时真 bash 启动常慢过 300ms）就被判成
   「就绪」⇒ 首屏 `motd` 是**空串**（面板一片空白；现场表现是 session.test.ts 那条首屏判据
   **全量跑红、单跑绿**）。现在这一档只认「**本次等待期内的**输出」（`waitForReadiness` 开头清零），
   没输出 ⇒ 继续等标记，到绝对上限（或进程退出）为止。**边界如实记**：哨兵被程序吃掉、且全程无输出的
   那条路，现在等到 `timeoutMs` 而不是 `idleSilenceMs`——那是「宁可慢也不谎报就绪」的取舍。

7. **面板这一层**（`spec/web-ui.md` 决策 55 的第三类面板）：
   - 开：`POST /terminal`（cwd 走 `/files` **同一道五层路径门**：只收工作区内的相对路径）；
   - 增量：`GET /terminal/events`（SSE，与 `/events` `/live` 同族）——**首帧是整段回滚快照**，
     于是「重连/重开这页」幂等（正文**只由这一份给**：POST 回的 motd 不再画，两处都画会画两遍——
     活体踩到过）；
   - 写：`POST /terminal/send`（面板**不等就绪**：用户敲键不该被等）；读回滚：`GET /terminal/read`；
   - 信号：`POST /terminal/signal`（只认 `SIGINT|SIGTERM|SIGKILL|SIGTSTP|SIGHUP`，别的一律 400）；
     关：`POST /terminal/close`；表：`GET /terminals`。
   - 页面四条纪律：**退出立刻画出来**（状态帧到就禁用输入、给重启钮，不让人对着死终端敲空气）｜
     **清屏只清这一页**（服务端回滚是真相，重开这页读得回来）｜**关这枚标签 = 收掉那个 shell**
     （长驻进程不留孤儿）｜**退出的会话顺手从表里清掉**（进程没了，只剩一份不会再长的回滚）。
8. **安全边界（如实记）**：这条面上的命令是**用户自己敲的**（等于他自己的 shell），所以**不走**模型那侧的
   policy/沙箱；服务仍钉在 loopback + cookie 围栏内。让模型也能驱动终端是**另一片**的事，且**必须先解决
   policy 门**（模型侧终端必须与 `bash` 工具同一道门，否则就是「换个工具绕过 profile 档位」——那类缺口
   `spec/policy.md` 已经记过一次）。
9. **收尾**：`TerminalRegistry`（core）管 id 与生命周期；服务 `close()` 时 `closeAll()`——
   **判据用真 pid 探活**（`process.kill(pid, 0)` 必须 ESRCH）：只看注册表看不见孤儿 shell。
10. **上游没移植的两个旋钮**：`exactProbeAfterMs`（精确探屏）与 `handoffGraceMs`（浮窗交接）——
    我们没有屏也没有浮窗，照搬就是没有消费者的死配置。

## 契约影响

- **core 公开面 +16**（`TerminalRegistry` / `TerminalSession` / `terminalLaunchSpec` / `controlledTerminalEnv`
  / `TERMINAL_DEFAULTS` / `TERMINAL_SHELL_ARGS` + 类型）——宿主能力面，服务与将来的模型工具共用；
  `internal.ts` 同步登记（策展面 ⊆ 内部面的结构门）。
- 会话事件 schema / fold **不动**（终端不是会话真相的一部分：它没有事件）。

## Testing 判据

- `packages/core/test/terminal/sanitize.test.ts` 7 条：CSI 摘除、**跨块承接**（半截序列不吐成文本）、
  OSC 两种终止符、提示符标记（吃掉标记 + `promptTail`）、行归一（CRLF/裸 CR/BEL）、超界有界、flush。
- `packages/core/test/terminal/session.test.ts` 14 条（真进程）：启动规格（**不借 PTY**）、受控环境
  （PS1/`PROMPT_COMMAND`/`TERM=dumb`/`COLUMNS`）、缺省值与上游同值、就绪=标记（`stdin_read`）、
  **静默命令也由哨兵判就绪**（idle 设 5s 也不等它）、**上一条命令的提示符不会把这次 send 提前结掉**
  （竞态回归样本）、**首屏不被「空闲档」提前结掉**（造一个睡 0.8s 再 exec 真 bash 的 shell：
  启动慢于 `idleSilenceMs` 也得等到他的提示符，不许拿空 `motd` 当就绪——根因见 6.6）、
  用户那条路 `write`+`onOutput`（含退订）、SIGINT 打得到前台命令、回滚分页、
  dispose 关进程组。**连续跑 10 次全绿**（此前 flake 1/6→1/3，根因两处：prologue 写了两遍、提示符文本
  被当成命令输出）。
- `packages/server/test/terminal.test.ts` 5 条（端点）：真 shell 读回输出、增量多帧 + 退出 status 帧、
  信号清单与真中断、边界（cwd 越界 / 未知 id / 缺 text / 写太大）、**收尾不留孤儿**（真 pid 探活）。
- `packages/server/test/ui-dsh-metrics.test.ts` 5 条（面板）：终端面 token（圆角 12 / 行高 22 /
  markdown-code-block / 代码字体 / 输入行焦点走边框）、两条呈现规则跑真输入（钉底 8px、页面侧上限）、
  接线（注册表一条就把门/＋菜单/页模板接上、SSE 首帧快照覆盖、清屏只清页面、关标签收会话）+ 变异 2 条。
- `ui.test.ts` 结构门加一条：**UI_JS 模板体里不许有单反斜杠转义**（`'\n'` 会被模板煮成真换行 ⇒
  页面脚本字符串截断、整页静默失效；与反引号同族坑，2026-09-18 又栽一次），带阳性对照（一个反斜杠必须报、
  两个不报）。

## 活体验收（2026-09-18，隔离工作区 + 真页面）

引导页两道门（工作区文件 / 终端）→ 点「终端」门（占引导那一格开）→ 状态行 `会话 term-1 · pid 60194` →
敲 `git status --short | head -3; echo 完成` → 真输出（`fatal: not a git repository` + `完成`）→
`sleep 30` 后点中断 → 下一条命令照常出输出 → `exit` ⇒ 状态画成「已退出（exit 0）」+ 输入禁用 + 重启钮 →
重启 ⇒ 新会话（新 pid）→ 清屏只清页面（服务端回滚仍在）→ 关这枚标签 ⇒ `/terminals` 里那条消失。
度量实测：圆角 12px、行高 22px、底色 `rgb(27,27,28)`（暗档 markdown-code-block）、代码字体。截图 `shots/53`。

## 演进：真终端（2026-09-18，用户口径「终端要这种真实的哦」）

用户拿 ZCode 的终端面板当对照（截图里是他的 zsh：`➜  <目录>` + 光标块），把三件事一起点到了：
**你自己的 shell 与提示符**、**颜色**、**光标**。这一片逐条落地：

1. **用你自己的 shell**（`$SHELL`，认 zsh/bash；没有就回退 `/bin/bash`）：`--noprofile --norc` + 自己设 PS1
   那套全部撤掉——那是「我们的提示符」，用户要的是他的。**提示符/别名/主题都是他的**（活体首屏就是
   oh-my-zsh 的 `➜  daluo-git-ws`，绿箭头 + 青目录）。
2. **rc 拼装**（`terminal/rc.ts`）：临时的 `--rcfile`（bash）/`ZDOTDIR`（zsh）里 ①先 source 他自己的 rc，
   ②挂就绪标记（bash 走 `PROMPT_COMMAND`、zsh 走 `precmd_functions`），③`exec 2>&1`。
   **一条命令都不注入**——注入命令会多一个提示符（用户把首屏那两行贴回来过）。
   如实记的副作用：`ZDOTDIR` 也决定 `.zshenv` 的查找位置，所以他的 `.zshenv` 这一版不会被加载。
3. **job control 要在每轮提示符前关一次**：只在 rc 里 `set +m` 不够——交互式 shell 会在提示符周期里把
   monitor 弄回来，前台命令于是自己开进程组、`kill -<组>` 打不到它（实测 `sleep 30` 照样跑满，
   中断之后没有任何提示符）。现在 bash 是 `PROMPT_COMMAND="set +m; <标记>; …"`、zsh 是钩子函数里
   `unsetopt monitor`——实测组信号一击即中。
4. **颜色：净化器不再摘 SGR**（只摘 OSC/光标寻址/双字节转义），`terminal/ansi.ts` 逐行重放成**带样式的段**：
   SGR **状态机**（不是累积序列）、属性闭合码真闭合、基础 8/16 色映射到本页语义 token（dsh 的表逐条：
   黑/白→主墨、亮黑→三级墨、红→error、绿→success、黄→warn、蓝→business；品红/青照 dsh 落字面 rgb）、
   256 色按 xterm 标准算、真彩色字面。
5. **`\r` / 退格 / `ESC[K` 是行内光标语义**（净化器不再把裸 CR 当换行）：进度条靠 `\r` 原地重画，
   页面为此把「还没换行的那一行」做成**活行**（每次来料只重画它），已完结的行才落成一行。
   活体：`1/3\r2/3\r3/3 完成` 只剩 `3/3 完成` ✓。
6. **光标块**：不在跑命令时，在活行末尾画一个半角方块 + 闪烁（`prefers-reduced-motion` 下不闪）。
7. **`TERM` 透传宿主**（之前写死 `dumb`，那会让提示符与程序都不上色），缺省兜 `xterm-256color`；
   macOS bash 那三行弃用提示仍用 `BASH_SILENCE_DEPRECATION_WARNING=1` 关掉。
8. **单一来源 + 生成区段**：ANSI 渲染的源在 core（有判据拿真字节跑），页面用**生成区段**
   （`.scratch/dsh-style-port/port-ansi.mjs` 把 core 源剥类型后按模板转义内联）。两条判据钉住：
   ①生成区段与 core 源一致（改 core 忘了重跑生成器 ⇒ 必红）；②**同一批真输入两边同解**。

**判据**：core `ansi.test.ts` 10 条（真字节：chalk 的闭合码、`\r` 重画、`ESC[K`、256 色/真彩色、宽字符列算术、
反显、git 彩色输出与 npm 进度）；`session.test.ts` 的 rc 拼装与受控环境 3 条（改前是「我们设 PS1」那套）；
页面 3 条（生成区段一致 / 两边同解 / 接线：按段上色、活行、光标、减少动效）；净化器 4 条翻面
（颜色与擦行留下、裸 CR 留下）。

**活体**（本机 zsh + 真页面）：首屏 `➜  daluo-git-ws`（绿箭头/青目录）→ 光标块在 → 跑
`printf` 彩色 + 进度条 + `git status` ⇒ 红/绿按 token 上色、进度只剩最后一帧、`M README.md` 等按行成行。

**仍然做不到的（要真 PTY，原生依赖）**：TUI（vim/htop）、行编辑（方向键/历史由页面代劳）、
`isatty` 类程序自己关掉颜色（活体里 `git status --short` 不带色就是这条）、Ctrl-C 作为按键。

## 演进：真 PTY + 屏幕仿真（2026-09-18，用户口径「那就做真的」）

上一片把「你自己的 shell + 颜色 + 光标」落了，但留了三件做不到（`isatty` 类程序自己关色、行编辑、
TUI）。用户点名「那就做真的」⇒ 这一片把它们全落掉，代价是**两个依赖**与**一层屏幕仿真**：

1. **真 PTY**（`node-pty`，原生但要预编译即可）：`terminal/pty.ts` 是**可选依赖的接缝**——
   装不上/平台没预编译/被 npm 脚本审批拦掉（实测：那会漏掉给 `spawn-helper` 补 +x 的一步，
   症状是 `posix_spawnp failed`）⇒ 自己补一次执行位，仍不行就**返回 null 降级回管道**
   （能力如实少三项，不假装）。PTY 档：`isatty` 类程序自己上色（实测 `git status --short` 带 `[31m`）、
   shell 的 readline 做行编辑/历史/Tab、job control 是真的（Ctrl-C 打前台作业、`fg`/`bg` 可用）、
   行列是真的（实测 `stty size` = 我给的 100×24）。
2. **rc 分档**：PTY 档**不要**那两套 hack——不 `exec 2>&1`（pty 只有一条流）、不 `set +m`
   （真 tty 上 job control 正是要的）；管道档两件都留（那是没办法的办法）。
3. **屏幕仿真**（`@xterm/headless`，纯 JS）：`terminal/screen.ts` 把 PTY 字节喂成**一屏格子**
   （行列 + 光标 + 每格样式），面板按格子渲染。
   **为什么行式渲染不够**（活体实测）：交互式行编辑器**局部重画**（光标回退 + 只重画改动的那几格），
   按行重放只能看到最后那一小段——敲 `git status --short` 显示成 `-short`；TUI 更是一整套光标寻址 +
   备用屏。判据按真行为钉：`ESC[3;5H` 落对位置、**备用屏进得去出得来**（vim 就这样接管再还回来）、
   样式落到格上、局部重画后屏上仍是完整一行。
   **惰性加载**：实测只 `import` 它就会在本进程留下活动句柄（`PipeWrap`/`Timeout`），而服务端有一条
   子进程判据要求「SSE 取消后事件循环清空」⇒ 真开 PTY 会话时才 import。**CJS 互操作**：
   `await import()` 只保证给 `default`（实测服务端那侧拿到 `{ default: { Terminal } }`）——
   只看命名导出会静默拿到 undefined、面板一直显示「管道档」（活体踩到过）。
4. **按键转发**（页面）：PTY 档**一个键一个字节**送过去（可见字符/回车/退格/方向键/Home/End/Delete/
   Tab/翻页/**Ctrl 字母**；`Ctrl-C` = ETX，行规程翻成前台作业的 SIGINT），回显由 PTY 给（页面不再自己画）；
   粘贴整段原样写。**Cmd（meta）一概不接管**（macOS 上它是应用修饰键：Cmd-C 是复制——判据当场抓到
   我把它映射成了 ETX）。**小批量合并（12ms 一批）**：一个键一个 POST 会被连接池并行发出去、
   **字符交错**（活体实测敲 `echo hi` 出来 `hiecho hi`）；合并之后顺序天然保持、请求少一个数量级。
5. **屏幕快照的取法**：`GET /terminal/screen` 轮询（120ms，本地）——快照**幂等**，丢一帧下一帧补上，
   不需要增量/回滚那一套协议；管道档返回 501，页面退回行式渲染。尺寸用 `POST /terminal/resize` 协商
   （页面量正文区的行列报过去，TUI 据此重排）。

**判据**：core 新增 `screen.test.ts` 7 条（光标寻址 / 样式落格 / 备用屏往返 / 局部重画 / 尺寸 / text() /
xterm 惰性加载与 CJS 互操作）+ `session.test.ts` 3 条（真 PTY：`isatty=yes`、`stty size` 与参数一致、
rc 分档、`loadPty` 不抛）+ 页面 2 条（按键映射 20 例含 Cmd 不接管、接线含批量合并）+ 变异 1 条。
**判据自身踩的两个坑**（都记档）：①哨兵出现在**回显**里 ⇒ 等待在命令跑之前就返回（`echo 尺寸"完"` 拆开写）；
②只 `import` xterm 就留句柄 ⇒ 惰性加载。

**活体**（本机 zsh + 真页面）：`git status --short` **自己带色**；`Ctrl-A` 回行首插字后屏幕显示
`Xecho ABC`（行式渲染只会剩尾巴）；**`vim README.md` 全屏渲染**（文件内容 + `~` + 状态行 `"README.md" 2L, 28B`）
→ 里面 `i` 插一行 → `:wq` ⇒ **磁盘上的 README.md 真的变了**。

**仍然做不到的**：鼠标（选区/点击/滚轮）、图片协议（iTerm/sixel）、IME 候选窗（中文靠输入框那层）、
真超链接（OSC 8）。前两件要真终端的前端（xterm.js 那一套），已记 ②。

## 演进：输入面按模式编码（DECCKM / 括号粘贴 / 鼠标上报，2026-09-18）

有了真 PTY 与屏幕模型之后，剩下的是「**按键与鼠标怎么发**」——真终端靠**应用声明的模式**决定编码，
不靠猜。这一片把三条约定落掉（模式位由屏幕模型给出，跟格子一起进快照 ⇒ 页面一次轮询拿全）：

1. **DECCKM（应用光标键）**：`?1h` 之后方向键/Home/End 要发 `ESC O A` 而不是 `ESC [ A`
   （vim/htop 认这个方言）；普通字符不受影响。
2. **括号粘贴**：`?2004h` 之后粘贴要用 `ESC[200~ … ESC[201~` 包起来——否则应用把粘贴里的换行
   当成「提交」（多行粘贴会变成多条命令）。
3. **鼠标上报（SGR 编码）**：应用开 `?1000/?1002/?1003` + `?1006` 时，把点击/拖动/滚轮编成
   `ESC[<b;x;yM`（按下）/`m`（松开）；**没开就什么都不做**，交给浏览器做选区与滚动（真终端也是这个分工）。
   坐标是**格坐标**（按正文区的等宽格算，与尺寸协商同一套估算）。档位收窄照规矩：x10 只按下、
   vt200 按下+松开、drag 加「按下时的移动」、any 连没按的移动也发；**移动且没按着时按钮码是 3**
   （「没有键」，不是 0——判据当场抓到我把 0 当成了没有键）。修饰位 shift 4 / alt 8 / ctrl 16。

4. **输入法（中文）**：真机打中文时 `keydown` 是 `Process`/229（**组合中**）——转发出去会变成拼音字母；
   而提交后的文本只从 `compositionend` 出来 ⇒ **不听它就一个字都进不去**（终端此前正是这样，对中国用户
   等于「中文打不进去」）。现在：组合中的键**一个字节都不发、也不 preventDefault**（候选窗归输入法），
   `compositionend` 把提交文本原样转发（与按键同一条批量通道）。守卫抽成 `isComposingKey`，**composer 与
   终端共用同一份**（三重判据：`isComposing` / `keyCode === 229` / `compositionend` 后 10ms 窗口）。

**判据**：页面 3 条（20 例真输入：两种方向键方言、粘贴两档、鼠标五种档位与修饰位、**没开上报必须返回 null**；
输入法守卫 5 例 + `compositionend` 接线的四件）+ 变异 2 条（忽略 DECCKM / 守卫恒假 ⇒ 红）。
**顺带修**：判据 12（composer 的输入法）那条的**变异锚点**因为守卫被抽成共用函数而失配 ⇒ 判据自己报了
「变异没真的改到源码」（那条断言按设计工作），锚点已挪到新位置。

**活体**：起一个明确开上报的程序（`printf '\033[?1002h\033[?1006h…'; cat -v`）⇒ 服务端快照里的
`modes.mouseTracking` 变成 `drag`（模式位真的从程序传到了页面）；在正文区**真点一下** ⇒ `cat -v` 打出
`^[[<0;9;2M^[[<0;9;2m`（左键按下/松开，第 9 列第 2 行）✓。
**如实记**：滚轮那条只有判据与接线（活体的 `cuaScroll` 在本环境 30s 超时），没有活体证据；
**输入法组合那条也没有活体**（本环境没有可驱动的真实中文 IME）——活体验到的是「CJK 字符能进 PTY」
（用真键盘按字符送，屏幕回显 `echo 中文可以打` 那种）；组合路径由判据 + 接线覆盖。

## 仍未做（**②排低，不是不做**）

1. ~~**模型侧的终端工具**~~ —— **已落（`G2-29`，2026-10-14 收口）**：`agent/tools/terminal.ts` 的 `terminal`
   工具（**六个**动作：`open`/`send`/`read`/`signal`/`close`/`list`，比当初设想的三个多出信号、关与列表），
   装配在 `assembleTools`（`assembly.ts:114`），判据在 `packages/core/test/agent/terminal-tool.test.ts`（9 条）。
   当初记的那个**卡点（门）也是这么解的**，逐条对上：
   - **与 `bash` 同一道门**：工具声明 `interactiveShell: true`，policy 有两处专支（`policy.ts:302/413`），
     并有一条**逐组合对账**判据（同 profile × plan × 后端可用性下，终端与 bash 的判定必须一致）；
   - **沙箱同一条缝隙**：`sandboxLaunch` 的 `inner` 形态 + 结构门「沙箱只有一处缝隙，不许长出第二条 spawn 路径」；
     本平台没有后端时**如实报 `none`**（不静默当有）；
   - **会话钉档**：`open` 时把 `shellTier` 钉住，之后每次 `send`/`signal` 都比一次 —— 窄了就拒
     （对齐 dsh「开在宽档下的终端不能在一次降档后继续活着」），要换档就 `close` 再 `open`；
   - **归属是构造性的**：工具持**私有 registry**，`list` 只看得到自己开的会话 ——
     够不到用户在网页面板里开的那个（判据专钉）。
2. **鼠标 / 图片协议 / IME 候选窗 / OSC 8 超链接**：前端已换成 xterm.js（模块 10 P0），但鼠标上报需要
   显式打开 DEC 鼠标模式并送 SGR 坐标、图片协议要前端插件——都与「有真需求」绑定，暂不开；
   IME 与浏览器输入法有关（xterm 的 composition 支持没接）。**触发条件：有真需求**。
3. **换用用户自己的 `$SHELL`（zsh）**：实测可行（`zsh -f -i` + `precmd(){ printf '\033]133;D;\007' }`
   + PS1 一样出标记、也一样认得出就绪），但要多一套方言（zsh 的 `prompt_sp`/`prompt_cr` 会额外吐
   `%`+CR 之类的装饰，得 `unsetopt` 掉）⇒ 现在是**单方言 bash**（与 dsh 的受控 shell 同选型）。
   **触发条件：用户点名要自己的 shell**。macOS bash 那条弃用提示已经关掉
   （`BASH_SILENCE_DEPRECATION_WARNING=1`，实测关得掉），所以留在 bash 不再有观感代价。
3. **面板侧的窗口尺寸协商**（`SIGWINCH` / 改 PTY 行列）：没有 PTY，无从谈起；随第 2 条一起。

## 演进：面板换 xterm.js + 原始字节流（模块 10 P0，2026-11-04）

用户拍板「允许上 xterm」后，网页面板从「服务端屏幕仿真 → 页面按格子渲染」换成**浏览器里的 xterm.js 6**，
理由是职责归位：终端解释器本来就该在**看的人**这一侧，服务端只提供字节。

1. **两条流，互不污染**：
   - 既有 `GET /terminal/events`（缺省）＝**净化后的行式文本**：剥 OSC/光标寻址/双字节转义、裸 `\r` 当行内光标、
     首帧整段回滚快照 + `prompt` 字段。**`/terminal/read` 与模型工具继续用它**，契约与判据一字不动。
   - 新增 `GET /terminal/events?raw=1`＝**原始 PTY 字节**：首帧 `session.rawSnapshot()`（缺省 **512KiB**，
     `rawSnapshotMaxBytes` 可配；超限从前丢、切在下一个 `\n`），之后 `onRawOutput` 分块。
     面板自己解释清屏/光标寻址/备用屏/局部重画——和真终端对得上。
2. **快照幂等**：页面收到 `snapshot` 帧先 `term.reset()` 再写 ⇒ EventSource 自动重连后不会叠两遍启动输出。
3. **写路径不变**：`POST /terminal/send {raw:true}` 一个字节都不加/不改；页面把 `onData` 的字节**合并 12ms 一批**
   （与 `sendSubmitted` 批处理同款理由：并行 POST 会让字符交错）。
4. **尺寸**：xterm `FitAddon` 量出 cols/rows 后 `POST /terminal/resize`（250ms 防抖）；内核 `session.resize` 走 SIGWINCH。
5. **不在页面维护「历史/行编辑」**：↑↓、Tab、Ctrl-C、vim 全是 PTY 与 shell 自己的行为；页面只转发字节
   （这也顺带把上一版「面板代劳行编辑」的临时实现删掉）。
6. **降级**：内核没 PTY（管道档）时原始流仍可读（字节就是 shell 子进程的 stdout），但按键无意义 ⇒ 面板
   如实显示空态/管道行为，不假装有 TUI。

**判据**：core `session.test.ts` +1（原始流保住 `\u001b[2J`/SGR；净化 `read()` 里没有 `\u001b[2J`；`rawSnapshot()` 两者都有）；
server `terminal.test.ts` +1（`raw=1` 的 SSE 快照带清屏序列，`/terminal/read` 不带）；页面 `dock.test.ts` 的
`终端状态文本` 与 `m10-term-history` 活体（↑ 召回上一条命令）。
**活体**：真 zsh 提示符带色渲染、`echo hi` 回车出真实回显、↑ 召回、Ctrl-L 清屏、关终端后 `/terminals` 里消失。

**边界**：①滚动回看上限 5000 行（xterm `scrollback`），超出丢最旧；②鼠标上报/OSC 8 超链接/图片协议仍未开
（触发条件同下）；③面板字号/字体没接设置项。

## 演进：面板上下分屏（模块 10 P2，2026-11-04）

原型 `packages/web/prototype/module10-p2.html` 03 卡定稿后落地：终端 tab 里可以**上下分屏**看两个终端。

1. **两块 = 两条会话**：上屏是当前主屏，下屏自动挑「另一个还在跑」的 `/terminals` 会话；没有就
   `POST /terminal` 真开一个（不是把同一个 PTY 画两遍）。两块各有一个 `TerminalView`（各自 xterm 实例、
   各自 `?raw=1` 流、各自 cols/rows 与 `resize`）。
2. **比例可拖**：5px 分隔条改上下份额，夹 **25%–75%**、双击复位 50%，比例记
   `localStorage['daluo.term.split.ratio']`；开关记 `['daluo.term.split']`，刷新后恢复（终端会话本身由服务端持有，
   换页/刷新不丢；进程退出则如实显示退出码）。
3. **单块可关**：只关下屏（回单栏），PTY 本身留着；关整个终端仍走既有的 `close`。主屏切 tab 不影响下屏。
4. **尺寸协商不变**：两个 xterm 各自 `FitAddon` → 250ms 防抖 `POST /terminal/resize`；分屏拖动时用
   `ResizeObserver` 自然触发，不手写第二套。

**判据**：web `dock.test.ts` 的「终端分屏开关与比例记忆」2 条；**活体**（CDP + 真 serve）：两个 PTY
（`term-1`/`term-2`）分屏后 `.term-split .tp`=2、两个 `.xterm` 都出真 zsh 提示符；拖分隔条比例落 0.71（上屏 540px），
刷新后分屏与 0.71 都恢复。

**边界**：只支持上下两块、不能再嵌套；比例夹在 25%–75%；不记忆「下屏是哪个 terminal id」（每轮会话 id 本来就变）。


## 演进：terminal 拆成能力包（2026-11-05，内核边界收敛第 3 刀）

`packages/core/src/terminal/`（七文件，1985 行——ansi/pty/rc/registry/sanitize/screen/session）与
模型侧工具 `agent/tools/terminal.ts`（231 行）整体迁至独立包 **`@daluo/terminal`**。判据：
「删掉它，agent 还能不能跑完一轮」——terminal 删了照跑（`bash` 记不住 `cd`，但一轮照样能完）。
形态是**能力包**而非 plugin：server 的网页面板直接消费 `TerminalRegistry`（HTTP 载体，不走
plugin 机制），模型侧工具与面板侧会话共用同一份会话机制。

**契约跟着搬**（用户拍板）：core 公开面的终端导出（TerminalRegistry / TerminalSession / ansi
四件 / rc 四件与全部终端类型，共 26 个符号）迁至 `@daluo/terminal` 导出面，core 不留垫片——
快照 diff 见 `api-surface.json`（401→375）。唯一 SDK 消费者 `server.ts` 同 commit 改 import。
core 对本包的反向依赖收敛为 `@daluo/core/internal` 两条显名导出（`defaultShell` /
`删目录并核实`）；node-pty 的 optional 声明跟包走（`spec/tech-stack.md` 可选依赖节）。

**判据迁移**：六份测试随包走（ansi/sanitize/screen/session/terminal-clip/terminal-tool）；
`terminal-tool.test.ts` 原有的**全仓**结构门（「沙箱只有一处缝隙」）移入 core 的
`sandbox-cloud.test.ts` 并扩射程到全部第一方包 src（仓级判据留在 core），包内另立包内版
（session.ts 是包里唯一 sandboxLaunch 消费者）。三载体接线同第 2 刀：cli `setupSession` /
cli `mcp`（暴露面同源）/ server `buildTools`——agent 面常驻 terminal，MCP 面同有。
