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
5. **就绪判定认「哨兵」，不认提示符**：交互式 bash 会回显输入（`daluo> echo hi`），提示符无法区分上一条/本条，
   会让 send 提前结。于是 send 后送只打印 `ESC ] 133;S; BEL` 的哨兵：
   **它跑完 = 用户的命令跑完**；哨兵带不可猜随机 token，只结算匹配 send；提示符不结哨兵等待。
   在途 send 仅一，第二次即拒；`cancel()` 只对自己在飞 send 生效并显式 `cancelled`；等哨兵不用 idle。
   关闭后 send/waitForPrompt 立即 `session_exit`。
   边界：送 stdin 型交互程序（`cat` 等）时该行被当作输入——行式契约不含交互程序。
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

> 这一节已迁出（2026-11）：正文见 `web-terminal-history.md`（同名小节）。

## 演进：真 PTY + 屏幕仿真（2026-09-18，用户口径「那就做真的」）

> 这一节已迁出（2026-11）：正文见 `web-terminal-history.md`（同名小节）。

## 演进：输入面按模式编码（DECCKM / 括号粘贴 / 鼠标上报，2026-09-18）

> 这一节已迁出（2026-11）：正文见 `web-terminal-history.md`（同名小节）。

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

> 这一节已迁出（2026-11）：正文见 `web-terminal-history.md`（同名小节）。

## 演进：面板上下分屏（模块 10 P2，2026-11-04）

> 这一节已迁出（2026-11）：正文见 `web-terminal-history.md`（同名小节）。


## 演进：terminal 拆成能力包（2026-11-05，内核边界收敛第 3 刀）

> 这一节已迁出（2026-11）：正文见 `web-terminal-history.md`（同名小节）。
