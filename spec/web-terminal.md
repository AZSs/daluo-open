# web-terminal：右栏终端面板（行式 shell）

> 状态：**accepted（已实现，2026-09-18）**。用户口径：「对齐 dsh，他有啥咱就有啥，**包括但不限于终端**」——
> 这句话同时解除了 `spec/web-ui.md` 决策 24 那个「不做 dock 引擎」的触发条件（有第二个面板）。
> 参考实现：dsh `packages/terminal/{terminal,terminal-bash,tool-terminal}`（**服务 + 后端 + 模型工具**三层）。

## Problem Statement

右栏只有「看」的能力（文件树 / 文本预览），没有「跑」的能力：想在工作区里敲一条命令，得切到系统终端
（还得自己 `cd`）。dsh 的终端是宿主服务（持久 PTY 会话）+ 模型工具（`terminal_open/send/read`）两层；
用户点名要终端 ⇒ 本片落**服务层 + 用户面板**，模型那一层单独排（见文末「仍未做」）。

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
- `packages/core/test/terminal/session.test.ts` 10 条（真进程）：启动规格（**不借 PTY**）、受控环境
  （PS1/`PROMPT_COMMAND`/`TERM=dumb`/`COLUMNS`）、缺省值与上游同值、就绪=标记（`stdin_read`）、
  **静默命令也由哨兵判就绪**（idle 设 5s 也不等它）、**上一条命令的提示符不会把这次 send 提前结掉**
  （竞态回归样本）、用户那条路 `write`+`onOutput`（含退订）、SIGINT 打得到前台命令、回滚分页、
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

## 仍未做（**②排低，不是不做**）

1. **模型侧的终端工具**（对齐 dsh `tool-terminal`：`open/send/read` 三个操作 + 就绪等待）：
   core 的 `TerminalSession.send()` 已经把就绪判定（哨兵 / inferred_idle / timeout / session_exit）
   和 `readOutput()` 增量做完了，接工具是**薄薄一层**；卡点不在实现而在**门**——模型侧终端必须与 `bash`
   工具同一道 policy/沙箱门（否则「换个工具绕过 profile 档位」）。**触发条件：轮到模型面那一片时**，
   且先定「终端在那个档位下算不算命令执行」。
2. **真 PTY**（TUI / 行编辑 / `isatty` 类程序的颜色 / Ctrl-C 当按键）：要就得引原生依赖（node-pty）
   或换平台可用的借道方式。**触发条件：有 TUI 类需求**（现在「真终端」那一片已经把颜色、提示符、
   光标、行内重画都落地了，缺的只是「把自己当成 tty」这一层）。
3. **换用用户自己的 `$SHELL`（zsh）**：实测可行（`zsh -f -i` + `precmd(){ printf '\033]133;D;\007' }`
   + PS1 一样出标记、也一样认得出就绪），但要多一套方言（zsh 的 `prompt_sp`/`prompt_cr` 会额外吐
   `%`+CR 之类的装饰，得 `unsetopt` 掉）⇒ 现在是**单方言 bash**（与 dsh 的受控 shell 同选型）。
   **触发条件：用户点名要自己的 shell**。macOS bash 那条弃用提示已经关掉
   （`BASH_SILENCE_DEPRECATION_WARNING=1`，实测关得掉），所以留在 bash 不再有观感代价。
3. **面板侧的窗口尺寸协商**（`SIGWINCH` / 改 PTY 行列）：没有 PTY，无从谈起；随第 2 条一起。
