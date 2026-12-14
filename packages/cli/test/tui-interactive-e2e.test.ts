import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'
import { 设置项们 } from '@daluo/core/internal'
import { displayWidth, 去Sgr } from '../src/tui/text-width.ts'
import { formatTokens } from '../src/tui/status-bar.ts'

/**
 * **交互层的真闭环**（spec/tui.md 刀8–刀22）。
 *
 * 为什么必须真起 pty：`tui-editor.test.ts` / `tui-commands.test.ts` / `tui-files.test.ts` 测的都是
 * **纯状态机**——它们答的是「按这个键状态机怎么变」。而「按下去的键**到底有没有**变成那个状态」
 * 是另一条路：中间还夹着 Node 的 keypress 解码、ink 的归一化（`ctrl`/`sequence`/`name` 三条分支）、
 * bracketed paste 的开与分流、alternate screen 的进出。**这一段没有任何单测能覆盖**——
 * 本轮就是在这段里先踩了三个坑（见下），全靠真 pty 才量出来。
 *
 * 本片钉住的十条：
 * ① 多行输入：`Ctrl+J` 换行**不提交**，Enter 提交的是同一段多行原文；
 * ② 粘贴：bracketed paste 折成原子占位符、不触发提交，提交时展开回原文；
 * ③ `/` 命令：`/` 即弹补全、`Tab` 采纳、命令**不进模型**（用 mock 侧收到的请求数当判据）；
 * ④ `@` 提及：首次敲 `@` 才索引、`.daluo` 下文件不进候选、`Tab` 采纳整段替换；
 * ⑤ `?` 帮助面板：顶掉消息区、可滚动、**有草稿时 `?` 是问号本体**；
 * ⑥ `Ctrl+R` 反向搜历史：预览命中那条、`↑`/`Ctrl+R` 换更早、Esc 还草稿、**Enter 只采纳不提交**；
 * ⑦ 工具卡正文：默认折到 5 行且**写明还剩几行**、`Ctrl+O` 展开看全、再按折回；
 * ⑧ 状态栏：上下文水位 / 上轮耗时 / git 分支 / 成本——**每一段都「没量到就不出现」**（挂载时先证明它们不在，
 *    跑完一轮再证明它们都在）；
 * ⑨ 思维链块：默认折到 3 行且**写明还剩几行**、`Ctrl+O` 展开、**上得了屏也进得了日志**；
 * ⑩ `/model` 模态层：顶掉消息区**与输入区**、Esc 取消不落事件、采纳后**下一轮请求真打到新模型**；
 * ⑪ `/rename`：**还没说过话**时也能用（空日志先补 `session/created`）、事件落日志、`/status` 多一行标题。
 *
 * **本轮在此量出来的三个坑（写给下一个改交互层的人）**：
 * · `Ctrl+J` 到达时是 `input === '\n'` 且 `key.ctrl === false`（Node 把 `\n` 命名为 `enter`，
 *   不是 `return`）⇒ `key.ctrl && input === 'j'` 是**永不触发**的死分支；
 * · `Ctrl+-` 更彻底：`name: undefined`、`ctrl: false`，只能认 `'\x1f'` 序列本身；
 * · ink 的 `exitOnCtrlC` 默认 **true**，会在**自己内部**吞掉 Ctrl+C 并直接 unmount ⇒
 *   `InterruptController` 的「回合中中断」根本收不到（而且 unmount 绕过 `dispose`）；
 * · 还有一条不在键解码上而在**分片**上：`use-input.js` 对每个 stdin data chunk 只
 *   `parseKeypress` 一次 ⇒ 一口气写多个转义序列只会解出一个畸形键（所以下面的方向键是**一写一键**）；
 *   也意味着**一个 chunk 可能不止一个字符**（中文一次来两三个字），处理时别假设「一次一个键」。
 * · **往 pty 写长数据要等「终端真进了 raw 模式」**（刀17e 在 pre-commit 里偶发红过几次的真根因，
 *   不是「机器慢」）：ink 先写首帧、再跑 effect 里的 `setRawMode(true)`，于是「banner 上屏」与
 *   「能收整段粘贴」之间有一个窗口；在那个窗口里一次写 36KB，终端还停在 canonical 模式，
 *   超过 `MAX_CANON`(1024) 的部分被**静默丢掉**（连 bracketed paste 的终止符一起丢 ⇒ ink 的输入
 *   解析器永远挂在 `pending`、后面那个 Enter 也被吞掉，屏上一直空白）。判据见 `等原始流`：
 *   `\x1b[?2004h` 与 raw 在同一个 effect 里（`setRawMode` 之后）——见到它就说明能收整段粘贴了。
 *
 * **确定性**：全程只碰本机回环与临时目录（HOME 与 XDG 都隔离，判据不读用户真实配置）。
 * `node-pty` 是**可选依赖**（同 `packages/core/src/terminal/pty.ts` 的处置）：拿不到就整片 skip——
 * 交互层判据不该让「没装原生依赖」的机器变红。
 */

const require = createRequire(import.meta.url)
/** 拿不到 node-pty（没装/平台没预编译/postinstall 被拦）返回 null。 */
function loadPty(): { spawn: (file: string, args: string[], opts: Record<string, unknown>) => PtyLike } | null {
  try {
    return require('node-pty') as { spawn: (file: string, args: string[], opts: Record<string, unknown>) => PtyLike }
  } catch {
    return null
  }
}
interface PtyLike {
  onData: (cb: (d: string) => void) => void
  onExit: (cb: (e: { exitCode: number }) => void) => void
  write: (d: string) => void
  /** 改终端尺寸（`Tui.整屏` 用「顶出去一格再顶回来」逼 ink 整屏重画）。 */
  resize: (cols: number, rows: number) => void
  kill: () => void
}

/**
 * Windows 上的 node-pty 走 ConPTY：**没有附着的控制台**时（后台作业 / 无 TTY 的 CI）它的
 * `conpty_console_list_agent` 会 `AttachConsole failed` 崩掉子进程、并把 vitest worker 拖死
 * （实测：单跑本文件 10 分钟无输出，全量跑里表现为 `Channel closed` / 整片挂住）。
 * 判据：win32 要求 stdout 是 TTY；POSIX 不看这条（行为不变）。
 */
const 有控制台 = process.platform === 'win32' ? process.stdout.isTTY === true : true
const pty = 有控制台 ? loadPty() : null
const ROOT = resolve(import.meta.dirname, '..', '..', '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })

const dirs: string[] = []
/** 建一个临时目录，**全文件收尾时统一清**。
 *
 * 为什么不是 `onTestFinished` 逐用例清（那是更漂亮的做法，但在这文件里会炸）：本文件的
 * `describe` 都是 `concurrent`，而 vitest 的 `onTestFinished` 靠 `getCurrentTest()` 找「当前用例」——
 * 并发时它给的是**最近启动的那个**，不是真正调用它的那个。实测后果：A 用例的清理挂到 B 上，
 * B 收尾时把 A 还在用的临时目录删了，A 读自己的记录文件报 `ENOENT`（刀16 真撞到，单跑恒绿）。
 * 同理 `afterEach` 也不行（谁先结束谁就清全场）。放 `afterAll` 才没有归属问题：一个文件一个数组，
 * 只在文件跑完时清一次。
 *
 * 代价是临时目录在文件执行期间累积（65 个用例 × 2–3 个目录，单个几十 KB），文件结束即删。 */
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-tui-e2e-'))
  dirs.push(d)
  return d
}

afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起 mock LLM（**独立进程**：见 `exit-code-e2e.test.ts` 顶部那段坑）。`record` 非空则逐请求记 body。
 *  `models` 非空则 `GET /models` 回这份清单（刀16 的 `/model` 面板候选；不给就 404 = 探不到）。
 *  `extraEnv` 给 mock **自己**的旋钮（如刀20 `slow` 的 `MOCK_LLM_DELAY_MS`）——注意它与 `startTui`
 *  的 `extraEnv` 是两个进程的环境，写在一边不会传到另一边的进程里。 */
async function startMock(mode: string, record?: string, models?: string, extraEnv: Record<string, string> = {}): Promise<{ port: number; close: () => void }> {
  const script = join(ROOT, 'packages', 'cli', 'test', 'fixtures', 'mock-llm.mjs')
  const child: ChildProcess = spawn(process.execPath, [script, mode], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      ...(record ? { MOCK_LLM_RECORD: record } : {}),
      ...(models ? { MOCK_LLM_MODELS: models } : {}),
      ...extraEnv,
    },
  })
  const port = await new Promise<number>((res, rej) => {
    let buf = ''
    const t = setTimeout(() => rej(new Error(`mock-llm(${mode}) 没在 10s 内就绪：${buf}`)), 10_000)
    child.stdout!.on('data', (c: Buffer) => {
      buf += c.toString()
      const m = /127\.0\.0\.1:(\d+)/.exec(buf)
      if (m) { clearTimeout(t); res(Number(m[1])) }
    })
    child.on('exit', (code) => rej(new Error(`mock-llm(${mode}) 提前退出：code=${code}`)))
  })
  return { port, close: () => { child.kill() } }
}

interface Tui {
  write: (d: string) => void
  /** 累积的原始字节流（含全部历史帧）。 */
  raw: () => string
  /** **末帧**：alt screen 每帧以 `\x1b[?2026h` 起、`\x1b[?2026l` 止，取最后一个**已收尾**的帧的内容
   *  （收尾标记没到的**半帧**不作数，见 `startTui` 里的注释）。拿累积流直接 `includes` 等于
   *  「历史上出现过」，会把已经不在屏上的东西算成还在——本轮踩过。 */
  screen: () => string
  /**
   * **整屏**（一帧里 34 行全在）——按行号/行数判的用例必须用它，不能拿 `screen()` 顶。
   *
   * 为什么：ink 每帧只写**变了的那些行**（`screen()` 拿到的就是这些），于是「第 23 行是什么」
   * 这类判据在增量帧上根本无从谈起（`行.length` 都不是 34）。手法是把终端尺寸**顶出去一格再顶回来**
   * ⇒ ink 认为整屏要重画（刀29 的临时脚手架量出来的；`resize` 后尺寸回原样，版式不受影响）。
   */
  整屏: () => Promise<string>
  /** 改终端尺寸（刀79：判「尺寸变了版式跟不跟」——`整屏` 那套顶出再顶回会复位尺寸，判不了这个）。 */
  resize: (cols: number, rows: number) => void
  exitCode: () => number | null
  waitFor: (pred: (s: string) => boolean, ms: number, label: string) => Promise<void>
  /**
   * 发一句话 / 一条命令：等**真帧**上输入区真出现这串字，再按回车。
   *
   * 为什么不用 `write(text)` + `sleep(250)` + `write('\r')`：全量 `npm run check` 会把 CPU 打满，
   * React 的 state 提交可能晚于那个固定等待 ⇒ 回车到达 handler 时读到**上一帧**的输入值，命令就不提交、
   * 屏上永远停在 `› /model`（2026-10-23 全量 check 连红两次：一次刀53、一次刀16，都是这一帧；单跑恒绿）。
   * 帧上有字 = 那次 setState 已经可见 ⇒ 回车不会再丢。判据落在输入区的字形 `› `（U+203A）上，
   * 与消息区已提交条目的 `❯ `（U+276F）不同字，不会被「上一轮已经有这行」假绿。
   */
  发命令: (text: string) => Promise<void>
  /**
   * 按住同一个键**直到**屏上出现目标：每次发键之后都等**真帧**确认它生效，再发下一次。
   *
   * 为什么不能用「写 N 次 + 每步固定 sleep」：ink 对**每个 stdin chunk 只解一次按键**
   * （`use-input.js`），CPU 满载时多次写会被 pty 缓冲合并成一个 chunk ⇒ 键被吞；帧也会滞后，
   * 于是「固定次数 + 固定等待」两头都不准 —— 2026-10-23 全量 5906 条时刀9 真红：30 次下键
   * 只走到 `/export`（光标离 `/vim` 还差十行），单跑恒绿。这里改成「上一次真的生效了才发下一次」，
   * 被吞掉的键由下一轮补上，且**一到目标就停**（候选列表滚到底会绕回开头，多按一下就越过 `/vim`）。
   */
  按键到: (key: string, 到达: (s: string) => boolean, label: string, 上限?: number) => Promise<void>
  kill: () => void
}

/**
 * 真起一次 `daluo tui`（真 pty + 真 CLI 进程 + 隔离 HOME）。`rows` 显式给：屏幕高度决定
 * 「一屏装得下多少」，不给就跟着宿主的终端大小飘。
 *
 * `cols` 同样必须显式给（缺省 110）：**宽度不是「好看的参数」而是判据的一部分**——刀29 的三处缺陷
 * （候选表折行、帮助续行外凸、状态栏行数对不上）只在**窄终端**下出现，而 80×24 是最常见的终端尺寸。
 * 缺省保持 110：既有那批按行号/按位置判的判据（刀23 的钉底、刀27 的下沿对齐）都是在 110 列下钉的。
 */
function startTui(
  cwd: string,
  home: string,
  port: number,
  extraEnv: Record<string, string> = {},
  rows = 34,
  cols = 110,
  /** 子命令面（判据可换成裸命令：**不带 `tui`** 也要起面板）。
   *
   *  **显式走全屏**（刀95 起）：本文件每一条判据量的是 alt screen 的那套版式（末帧 = 整屏、
   *  钉底、自管滚动、屏内搜索、拖选）。默认已改成内联模式（普通屏、历史进 scrollback），
   *  那套判据在内联下没有对象（历史不在帧里）——内联有自己的 `tui-inline-e2e.test.ts`。
   *  这不是迁就测试：`--fullscreen` 是**保留的产品能力**，这一整片继续为它守门。 */
  argv: string[] = ['tui', '--trust', '--fullscreen'],
): Tui {
  const term = pty!.spawn(process.execPath, [CLI, ...argv], {
    name: 'xterm-256color', cols, rows, cwd,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TERM: 'xterm-256color',
      // 颜色断言（刀19）要真 ANSI：CI 环境里可能设了 NO_COLOR/无 TTY 判定，显式要求着色。
      FORCE_COLOR: '1',
      XDG_CONFIG_HOME: join(home, '.config'),
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
      ...extraEnv,
    },
  })
  let out = ''
  let code: number | null = null
  term.onData((d) => { out += d })
  term.onExit(({ exitCode }) => { code = exitCode })
  const 去色 = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, '')
  /**
   * **末帧**：只认**已经收尾**的那一帧——`\x1b[?2026l` 到了才算数。
   *
   * 为什么（刀19 在 pre-commit 重载下红过一次，本地加负载复现）：一帧的字节会被 pty **分批**
   * 交到测试手里（一帧几百到几 KB，pty 缓冲满了就分两次吐），于是「取最后一个 `2026h` 之后
   * 的内容」拿到的可能是**半帧**。半帧是**从未在屏上成立过**的画面：复现那次红的是 `/theme`
   * 面板里 `深色`/`浅色` 那两行刚好吃在后半段，而 `waitFor` 恰好在半帧上就满足了它的条件
   * （`当前：跟随终端` 在前半段）⇒ 紧随其后的断言看到的是同一个半帧，报「面板里没有『深色』」。
   * 半帧不作数 ⇒ `waitFor` 与 `screen` 看到的是**同一帧**，不会再各看一半。
   * 找不到任何收尾标记（终端不支持同步输出那种情形）就退回旧行为：从最后一个起点取到末尾。
   */
  const 末帧 = (): string => {
    const 止 = out.lastIndexOf('\x1b[?2026l')
    if (止 < 0) return out
    const 起 = out.lastIndexOf('\x1b[?2026h', 止)
    return 起 < 0 ? out : out.slice(起, 止)
  }
  const waitFor = async (pred: (s: string) => boolean, ms: number, label: string): Promise<void> => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      if (pred(去色(末帧()))) return
      await sleep(50)
    }
    throw new Error(
      // 失败诊断只给**末帧**（尾部 2000 字符）+ `h`/`l` 计数。原来的 `out.slice(-800)` 是 pty **字节流**的
      // 尾巴：一帧常被拆成几批交过来，那个切片会把两帧的碎片拼成一个**从未在屏上成立过**的画面
      // （2026-10-23 照它把「状态栏空闲 + 草稿还在」误读成「回车丢了」，白查一轮）。计数还直接看出
      // 末帧收没收尾：`h > l` ⇒ 最后一批还没到。
      `等不到「${label}」；末帧（h${(out.match(/\u001b\[\?2026h/g) ?? []).length}/l${(out.match(/\u001b\[\?2026l/g) ?? []).length}，共 ${out.length} 字节）：\n${JSON.stringify(去色(末帧()).slice(-2000))}`,
    )
  }
  /** 顶出去一格再顶回来 ⇒ ink 整屏重画（见 `Tui.整屏` 的注释）。回来的那一帧连同尺寸一起复位。 */
  const 整屏 = async (): Promise<string> => {
    if (rows > 1) {
      term.resize(cols, rows - 1)
      await sleep(150)
    }
    term.resize(cols, rows)
    await sleep(250)
    return 末帧()
  }
  const 发命令 = async (text: string): Promise<void> => {
    term.write(text)
    await waitFor((s) => 输入区(s).includes('› ' + text), 5_000, `输入区里出现「${text}」`)
    term.write('\r')
  }
  /**
   * 见 `Tui.按键到` 的注释。每次一条：发键 → 等真帧确认「屏上确实变了」→ 下一轮再看目标。
   * 那一下没生效（被合并掉）时**不抛**：下一轮会把丢掉的那个键补上。
   */
  const 按键到 = async (key: string, 到达: (s: string) => boolean, label: string, 上限 = 60): Promise<void> => {
    for (let i = 0; i < 上限; i++) {
      const 前 = 去色(末帧())
      if (到达(前)) return
      term.write(key)
      try {
        await waitFor((s) => s !== 前, 800, '按键生效')
      } catch { /* 这一下被吞了：下一轮补 */ }
    }
    await waitFor(到达, 2_000, label) // 走完上限还没到：给一条带末帧的错误
  }
  return {
    write: (d) => { term.write(d) },
    发命令,
    按键到,
    raw: () => out,
    screen: () => 去色(末帧()),
    整屏,
    resize: (cols, rows) => { term.resize(cols, rows) },
    exitCode: () => code,
    waitFor,
    kill: () => { try { term.kill() } catch { /* 已死 */ } },
  }
}

/**
 * 末帧里的**消息区**那一段（版心 + 其下那条通栏分隔线之前的全部内容）。
 *
 * 为什么不能拿 `❯ ` 直接判「消息区里有没有出现 user 条目」：刀18–刀47 时输入区首行用**同一个字形**
 * ——这是有意的（你说的那句和它落地的那行长一样），代价是草稿还躺在输入区时屏上也有一行
 * `❯ 第一行`。于是「提交前不该有 / 提交后该有」这类判据必须按**区域**判，不能整帧 `includes`。
 * 边界是版式自己画的线（`layout.ts` 的 `divider`，长度 = 内容宽）；探针取 30 连字符——
 * markdown 的 `hr` 恰好是 20 个（`markdown.ts`），不会撞上。
 */
function 消息区(s: string): string {
  const 线 = s.lastIndexOf('─'.repeat(30))
  return 线 < 0 ? s : s.slice(0, 线)
}

/**
 * 末帧里的**输入区**（最后一条通栏分隔线之后的全部内容——包括它下面那行状态栏）。
 * 判「草稿里现在是什么」必须看这一段：`消息区` 按定义**不含**它（刀22 的 e2e 第一版把输入区
 * 当消息区判，断言当场红——而那正是版式的第一性事实：草稿在分隔线下面）。
 */
function 输入区(s: string): string {
  const 线 = s.lastIndexOf('─'.repeat(30))
  return 线 < 0 ? s : s.slice(线)
}

/**
 * 等**原始流**里出现某段字节。与 `waitFor`（看末帧）分开：模式转义（`\x1b[?2004h` 一类）与零宽 OSC
 * **不在帧里**，`screen()` 按定义看不到它们。
 *
 * 存在的理由（刀17e 在 12 核满载下 3/3 红的根因，见用例内注释）：光等「banner 上屏」**不等于**
 * 「终端能收输入了」——ink 是「先写首帧、再跑 effect 里的 `setRawMode(true)`」。中间那个窗口里
 * 往 pty 写长数据会被 canonical 模式按 `MAX_CANON`(1024) **静默截断**。
 */
async function 等原始流(tui: Tui, pred: (s: string) => boolean, ms: number, label: string): Promise<void> {
  const t0 = Date.now()
  while (!pred(tui.raw())) {
    if (Date.now() - t0 > ms) throw new Error(`等不到「${label}」（原始流里没有这段字节）`)
    await sleep(50)
  }
}

/** 会话目录（`.daluo/sessions`）下的全部日志（文件名 → 全文）：判「写没写、写进哪一份」用**盘上的事实**，不看屏。 */
async function 读会话目录(cwd: string): Promise<Map<string, string>> {
  const dir = join(cwd, '.daluo', 'sessions')
  if (!existsSync(dir)) return new Map()
  const 名 = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
  return new Map(await Promise.all(名.map(async (f) => [f, await readFile(join(dir, f), 'utf8')] as const)))
}

/**
 * 等某条文本出现在**任意一份**会话日志里，回来时连全部日志一起给出（判「落进哪一份」）。
 *
 * 为什么不能拿屏上的助手回答当同步点：换会话之后**回放上来的历史里本来就有它**，等那个词等于没等
 * （刀17b 第一版就这么写错：读盘时新那句还没跑）。日志里的 user 事件在回合**刚开始**就 append，
 * 所以它是「这句到底写进了哪一份」的可靠同步点——然后断言**是哪一份**。
 */
async function 等落盘(cwd: string, needle: string, ms: number): Promise<Map<string, string>> {
  const t0 = Date.now()
  for (;;) {
    const 们 = await 读会话目录(cwd)
    if ([...们.values()].some((文) => 文.includes(needle))) return 们
    if (Date.now() - t0 > ms) throw new Error(`等不到「${needle}」落进任何一份会话日志；现有：${[...们.keys()].join(' / ')}`)
    await sleep(100)
  }
}

/**
 * 等某个 needle 所在的那份日志**这一回合也落了**（`message/assistant` 出现）——
 * 「用户事件在回合一开始就写、助手事件在收尾才写」，所以 `等落盘` 只证明「发出了」，
 * 要证明「跑完了」得看助手那条。
 *
 * 为什么判据只能走盘（刀17d 实测的两条）：这个 mock 答得太快（~70ms），屏上「运行中」那一帧
 * 根本采样不到；而累积流里每帧都会重绘「干完了。」，数它出现几次同样不可靠。
 * **但它不是「可以提交下一轮了」的同步点**——见函数体的注释。
 */
async function 等回合落盘(cwd: string, needle: string, ms: number, tui: Tui): Promise<Map<string, string>> {
  const t0 = Date.now()
  for (;;) {
    const 们 = await 读会话目录(cwd)
    for (const 文 of 们.values()) {
      if (!文.includes(needle)) continue
      if (!解析事件(文).some((e) => e.type === 'message/assistant')) continue
      // ★ **光看盘不够**（刀17e 在 pre-commit 重载下连踩两次）：助手事件是 core 写的，
      //   壳的 `busy` 在它**之后**才落下；而 `submit()` 在 busy 时直接返回（`if (!text || busy) return`）
      //   —— 「盘上落定了、屏上还在运行中」的窗口里提交下一轮 = 什么都没发生（那 250ms 的
      //   `sleep` 平时够、重载下不够，超时在 40s 后才发作，红得看不出根因）。
      //   两个合起来才是「这一轮跑完了」的诚实定义：盘上有助手事件 **且** 壳闲下来了。
      if (!tui.screen().includes('运行中')) return 们
    }
    if (Date.now() - t0 > ms) throw new Error(`等不到「${needle}」这一轮跑完；现有：${[...们.keys()].join(' / ')}`)
    await sleep(100)
  }
}

/**
 * 等 mock 的**请求记录**里出现某一笔（`rec` 是 `mock-llm.mjs` 逐行追加的 JSONL），
 * 回来时给全部请求体（逐行解析，跳过读不懂的行——同一个原因见 `解析事件`）。
 *
 * 为什么判**请求体**的用例必须拿它当同步点（刀17e 记下的坑）：`等回合落盘` 的判据是
 * 「这份日志里有 needle **且**有助手事件」——可日志里**早就**有前几轮的助手事件，
 * 于是「这一轮的用户事件刚落、助手还没来」的时候它就已经满足了。轻载下看不出毛病
 * （mock 把记录写在应答**之前**，快得像同一个瞬间），pre-commit 里全量跑（重载）时就会
 * 读到「这一轮还没打到 mock」的那一刻 ⇒ 断言红得莫名其妙，而且本地单跑永远复现不了。
 */
async function 等请求(
  rec: string,
  needle: string,
  ms: number,
): Promise<{ body: { messages: { role: string; content: unknown }[] } }[]> {
  const t0 = Date.now()
  for (;;) {
    // 记录文件可能**还不存在**（第一个请求还没打到 mock）：那不是失败，是「继续等」——
    // 这里抛 ENOENT 会把一个正常的时间窗变成红（刀72 的用例第一次就撞上了）。
    let 文 = ''
    try { 文 = await readFile(rec, 'utf8') } catch { /* 还没有记录 */ }
    const 全部 = 文.trim().split('\n').filter(Boolean).flatMap((l) => {
      try { return [JSON.parse(l) as { body: { messages: { role: string; content: unknown }[] } }] } catch { return [] }
    })
    if (全部.some((b) => JSON.stringify(b.body.messages).includes(needle))) return 全部
    if (Date.now() - t0 > ms) throw new Error(`等不到「${needle}」打到 mock；记录里现有 ${全部.length} 笔`)
    await sleep(100)
  }
}

/** 逐行解析（**跳过读不懂的行**：我们是在另一个进程往同一个文件写的同时读它，可能读到半行）。 */
function 解析事件(文: string): { seq?: number; type?: string; sessionId?: string; content?: unknown }[] {
  return 文.split('\n').filter(Boolean).flatMap((l) => {
    try { return [JSON.parse(l) as { seq?: number; type?: string; sessionId?: string; content?: unknown }] } catch { return [] }
  })
}

/**
 * 等那份日志**静下来**（连续 `静默ms` 没变），回来时给它的全文。
 *
 * 为什么不能「一落盘就取快照」：回合收尾后还有尾巴事件（`memory/extract` 那类自动提取，实测
 * 比助手那条晚 ~10ms 落），拿早了之后的「源会话一个字不改」会因为这个尾巴而红——那是**测试**
 * 写错，不是产品错（本轮踩过）。
 */
async function 等日志静下来(cwd: string, 文件名: string, 静默ms = 400): Promise<string> {
  const t0 = Date.now()
  let 上次 = ''
  for (;;) {
    const 文 = (await 读会话目录(cwd)).get(文件名) ?? ''
    if (文 !== '' && 文 === 上次) return 文
    上次 = 文
    if (Date.now() - t0 > 10_000) throw new Error(`日志 ${文件名} 一直没静下来`)
    await sleep(静默ms)
  }
}

/**
 * 日志全文去掉**后台派生事件**（`ignorable: true`：`context/report` / `memory/extract` 这类）。
 *
 * 为什么比「整份全字相等」更对：这些事件的落盘是**异步尾巴**（实测比助手那条晚 10ms 级，pre-commit
 * 负载下更晚——2026-10-23 五次提交尝试里四次各红在不同用例，第五次抓到的真证据就是它），断言那一刻
 * 它在不在是**时序**，不是「命令改了源会话」。而 `ignorable` 的语义本来就是「读方可以跳过」⇒ 按这一位
 * 过滤；真正的事实仍然钉着——多一条 `message/*` / `tool/*`、seq 变了、内容改了都照样红（只认这一个布尔位）。
 */
function 去掉派生(文: string): string {
  return 文.split('\n').filter((l) => l !== '' && !l.includes('"ignorable":true')).join('\n')
}

// `skipIf` 必须留在**调用形态**上（不能换成 `{ skip: ... }` 选项）：`scripts/check-blind-spots.ts`
// 是 AST 抽 `skipIf(...)` 来登记条件跳过点的，选项式它扫不到 ⇒ 这条跳过点变成「闸看不见的黑洞」，
// 而且登记表里那条认领会立刻报 stale-entry（本次实测被 G10-19 拦下）。
describe.skipIf(pty === null).concurrent('TUI 交互真闭环（真 pty，spec/tui.md 刀8–刀22）', () => {
  /** 每个用例的公共前半段：真装配 + 面板起来。`cols` 见 `startTui`（缺省 110）。 */
  async function 起面板(extraEnv: Record<string, string> = {}, record?: string, rows = 34, cols = 110) {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text', record)
    const tui = startTui(cwd, home, mock.port, extraEnv, rows, cols)
    await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
    return { cwd, home, mock, tui }
  }

  /**
   * 起一个 46×24 的面板、打开某个模态面板、量整帧。
   * **每次都要新会话**：`整屏()` 是靠「顶出一格再顶回来」逼 ink 整屏重画的，而 ink 只重画变过的行——
   * 从 `/status` 直接切到 `/model` 时两屏的行大半相同，量出来的帧只有十来行（实测 12）。
   */
  async function 量模态帧(命令: string, 标题: string): Promise<string[]> {
    const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 24, 46)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await sleep(600)
      tui.write(命令)
      await sleep(300)
      tui.write('\r')
      await tui.waitFor((s) => s.includes(标题), 10_000, `${命令} 面板`)
      await sleep(700)
      return 剥(await tui.整屏()).split('\n')
    } finally {
      tui.kill()
      mock.close()
    }
  }

  /**
   * 2026-11-25 用户现场：在终端里敲 `daluo`（**不带任何子命令**）只打了一屏用法 + `未知命令 undefined`；
   * 期望是直接进面板（对齐 claude / codex 的裸命令语义，用户原话「预期通过 daluo 命令唤醒 tui」）。
   *
   * 判据走**真 pty 的裸命令**：先过信任门（这里按 y），再必须看到面板表头。
   * 另一条边（**非 TTY** 的裸命令仍是用法错 42）在 `exit-code-e2e.test.ts` 钉住——
   * 没有终端就起不了面板，那时把「忘了给子命令」静默变成挂起等输入才是更糟的失败。
   */
  it('★ 裸命令 `daluo`（无子命令）= 进 TUI，不是「未知命令 undefined」', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110, [])
    try {
      await tui.waitFor((s) => s.includes('信任此目录？'), 30_000, '信任确认')
      tui.write('y\r')
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * 刀46：模态面板那行提示也**按宽收档**。
   *
   * 旧实况（46×24 真帧，`/status`）：`会话状态 · ↑↓/PgUp/PgDn 翻行 · Esc/Enter ` + 续行 `关闭`——
   * 折出来的第二行把整帧撑到 25 行（终端 24 行），版式当场歪一格。
   */
  it('★ 刀46：46 列下模态面板的提示行不折行（整帧仍是 24 行）', async () => {
    const 行 = await 量模态帧('/status', '会话状态')
    expect(行.length, '★ 整帧行数 === 终端行数（折一行就是 25 行）').toBe(24)
    // 判据落**最后一行**：折行时末行只剩「关闭」两个字（前一行收在 `Esc/Enter `），
    // 而「屏上有一行含 Esc」对折行也成立——这就是第一版判据的洞（变异验证时抓到的）。
    const 提示 = 行.filter((l) => l.trim() !== '').pop() ?? ''
    expect(提示, '提示在**一行**里说完：末行就是它、且含退出方式（折了末行只剩「关闭」）').toContain('Esc')
    expect(提示.trimEnd().length, '这一行不许超宽').toBeLessThanOrEqual(46)
  }, 120_000)

  /**
   * 刀47：模态面板**钉底**——面板只占它内容那么高时，缺的行要补空行，否则终端下半屏留着上一帧的像素。
   *
   * 真帧（46×24，`/model`）：整帧只有 **12 行**内容（面板 5 行 + 表头 2 + 分隔线 + 提示），
   * 而同一终端里 `/status` 是 24 行——差的那 12 行没有任何东西去擦。判据是刀23 那条不变量：
   * 整帧行数 === 终端行数（`/model` 与 `/status` 两支都要成立，它们走同一个面板分支）。
   */
  it('★ 刀47：短的面板也把消息区占满（整帧仍是 24 行，不留上一帧的重影）', async () => {
    for (const [命令, 标题] of [['/model', '选择模型'], ['/status', '会话状态']] as const) {
      const 行 = await 量模态帧(命令, 标题)
      expect(行.length, `★ ${命令}：整帧行数 === 终端行数`).toBe(24)
      expect(行[0], `${命令}：表头仍在第一行（没被重影盖掉）`).toContain('daluo TUI ·')
      expect(行.join('\n'), `${命令}：面板自己的提示还在`).toContain('Esc')
    }
  }, 120_000)

  /**
   * 刀45：帮助面板那行提示**绝不折行**——46×24 真帧里它折成两行，整帧变成 **25 行**（终端 24 行），
   * 多出来那行把版式顶上去了。判据就是刀23 那条不变量本身：整帧行数 === 终端行数。
   */
  it('★ 刀45：46 列下 `?` 面板的提示行不折行（整帧仍是 24 行）', async () => {
    const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 24, 46)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await sleep(500)
      tui.write('?')
      await tui.waitFor((s) => s.includes('命令：'), 10_000, '帮助面板')
      await sleep(500)
      const 行 = 剥(await tui.整屏()).split('\n')
      expect(行.length, '★ 整帧行数 === 终端行数（折一行就是 25 行，版式当场被顶）').toBe(24)
      const 提示 = 行.filter((l) => l.includes('Esc/? 关闭'))
      expect(提示.length, '提示在一行里说完（含退出方式）').toBe(1)
      expect(提示[0], '窄档省标题、读数换记号').toContain('↓')
      expect(提示[0]!.trimEnd().length, '这一行不许超宽').toBeLessThanOrEqual(46)
      tui.write('\u001b')
      await sleep(300)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀8：Ctrl+J 换行不提交；Enter 提交的是**同一段多行原文**', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    const { mock, tui } = await 起面板({}, rec)
    try {
      tui.write('第一行')
      await sleep(150)
      tui.write('\n') // Ctrl+J：换行（不是提交）
      await sleep(150)
      tui.write('第二行')
      await sleep(250)
      // 「还没提交」的判据：消息区里不该出现 user 行
      expect(消息区(tui.screen()), 'Ctrl+J 不该提交').not.toContain('❯ 第一行')

      tui.write('\r') // Enter：提交
      // 判据只认首行：多行 user 条目的续行是**缩进无标记**的（`  第二行`），
      // 等 `❯ 第二行` 永远等不到——这是测试写错，不是产品错。
      await tui.waitFor((s) => 消息区(s).includes('❯ 第一行'), 15_000, '提交后的 user 行')
      expect(消息区(tui.screen())).toContain('❯ 第一行') // 多行各自成行落地

      // ★ 硬判据：mock 侧收到的原文只可能是「真提交了什么」，与屏上重绘无关
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '回合收尾')
      const bodies = (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { body: { messages: { role: string; content: string }[] } })
      const 提交原文 = bodies
        .flatMap((b) => b.body.messages)
        .find((m) => m.role === 'user' && m.content.includes('第一行'))?.content
      expect(提交原文, '换行必须保住（是同一段多行 prompt，不是两次提交）').toBe('第一行\n第二行')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀8：bracketed paste 折成原子占位符、不提交；提交时展开回原文', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    const { mock, tui } = await 起面板({}, rec)
    try {
      const 大段 = Array.from({ length: 12 }, (_, i) => `P${i + 1}`).join('\n')
      tui.write(`\x1b[200~${大段}\x1b[201~`) // 真 bracketed paste 序列
      await tui.waitFor((s) => s.includes('[粘贴 #1 +12 行]'), 10_000, '折叠占位符')
      expect(消息区(tui.screen()), '粘贴本身绝不触发提交').not.toContain('❯ P1')
      // 没铺开：**输入区**里不该出现粘贴里的第 2 行（判**整帧**会被表头里的临时目录名撞上——随机后缀
      // 出现过 `…-Q4RqP2`，于是 `not.toContain('P2')` 偶发红；这里判的是草稿，就该看输入区那一段）
      expect(输入区(tui.screen())).not.toContain('P2')

      tui.write('\r')
      await sleep(1500)
      const bodies = (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { body: { messages: { role: string; content: string }[] } })
      const 提交原文 = bodies
        .flatMap((b) => b.body.messages)
        .find((m) => m.role === 'user' && m.content.includes('P1'))?.content
      expect(提交原文, '折叠块必须在提交时展开回原文（否则静默丢内容）').toBe(大段)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀9：`/` 即弹补全、Tab 采纳、命令**不进模型**、未知命令出声', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    const { cwd, mock, tui } = await 起面板({}, rec)
    const 请求数 = async (): Promise<number> => (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).length
    try {
      tui.write('/')
      // 敲 `/` 就弹列表。命令表长过一屏，一屏摆几行由**终端高度**算（刀56：`⌊行/2⌋-3`，夹在 4–12），
      // 摆不下的**滚出来**，不再截断成「…还有更多（继续打字收窄）」——那条提示的问题是 `/vim`
      // 这类排在字母序末尾的命令**根本选不到**，而收窄的前提是你已经知道要打什么。
      // 第一屏是哪几条由 `commands.ts` 的字母序定，**加一条命令就会换人**：刀25 加了 `/context`
      // `/cost` 之后，原先「第一屏里有 `/help` `/model`」的期望就不成立了（被挤去了第二屏）。
      // 判据改成按**屏上确实有**的那几条写，另外补一句「挤下去的确实不在」。
      await tui.waitFor((s) => s.includes('/clear') && s.includes('/compact') && s.includes('/context'), 5_000, '补全列表')
      expect(tui.screen()).toContain('/cost')
      expect(tui.screen(), '第一屏装不下的（字母序在后）不该在屏上').not.toMatch(/\/vim\s/)
      expect(tui.screen(), '★ 摆不下的要有读数：下面还有几条').toMatch(/↓ 下面还有 \d+ 条/)
      expect(tui.screen(), '★ 第一屏不该有「上面还有」（游标在最上面）').not.toMatch(/↑ 上面还有/)

      // ★ 刀56 的另一半：**滚到底能选到最后一条**。以前这条路是不存在的（被 slice 掉的候选
      // 连游标都走不到），所以这一条判的是「以前做不到的事现在做到了」。
      // 走 `按键到`：每一下都等真帧确认再生效，**一到 `/vim` 就停**——列表在末尾绕回开头，
      // 按固定次数会正好越过它（这正是 2026-10-23 全量下刀9 红的形态）。
      await tui.按键到('\x1b[B', (s) => /▸ \/vim/.test(s), '滚到底：字母序最后一条 `/vim` 选得到')
      expect(tui.screen(), '★ 滚到底：字母序最后一条 `/vim` 现在选得到').toMatch(/▸ \/vim/)
      expect(tui.screen(), '★ 滚起来之后上面也有读数').toMatch(/↑ 上面还有 \d+ 条/)
      await tui.按键到('\x1b[A', (s) => /▸ \/clear/.test(s), '回到顶：第一屏那几条又回来了')
      expect(tui.screen(), '回到顶：第一屏那几条又回来了').toMatch(/▸ \/clear/)

      // 过滤 + 前缀命中优先（`/e` 想要 exit 而不是只是「含 e」的 clear）
      tui.write('st')
      await sleep(300)
      expect(tui.screen(), '收窄到 status').toContain('/status')
      expect(tui.screen(), 'clear 已被过滤掉').not.toContain('/clear')
      tui.write('\x7f\x7f') // 退两格回 '/'
      await sleep(200)
      tui.write('e')
      await sleep(300)
      // 刀64 又加了一条命令（`/allow-dir`，字母序第一）⇒ 候选表整体位移，**游标落点**是 UI 的偶然
      //（此前钉的是「谁带 ▸」，加一条命令就换人）。这条要钉的是刀51 的**排序契约**：
      // 前缀命中的（`/exit` `/export`）必须排在只是「含 e」的（`/clear` `/context` …）前面。
      const 前缀帧 = tui.screen()
      expect(前缀帧, '前缀命中在后，不是前缀的靠后').toMatch(/\/exit[\s\S]*\/clear/)

      // Tab 采纳 → Enter 提交 → `/help` 落屏，且**一个请求都没发**
      // 这一步也是刀65 的判据：`/e` 那张表里游标停在第 2 条（`/export`），退格再打 `he` 之后表变了，
      // 游标若还按**下标**留在第 2 条，Tab 采纳的就是 `/theme`（本轮实测过）。归零之后才是 `/help`。
      tui.write('\x7f') // 当前是 `/e`，回退一格即 `/`
      await sleep(200)
      tui.write('he')
      await sleep(250)
      tui.write('\x09') // Tab
      await sleep(400)
      expect(tui.screen(), 'Tab 采纳成 /help').toContain('/help')
      tui.write('\r')
      // `/help` 的正文比一屏长（命令 + 键位，长行还会折），而消息区**吸底** ⇒ 落屏先看到的是尾部。
      // 于是分两步判：① 它**落屏了**（尾部那几行在）；② PgUp 翻到顶，命令那一段也在（都在才是完整的 help）。
      // （刀17e 加 `/compact` 时这里红过一次：原来的判据隐含假设「/help 一屏装得下」。）
      await tui.waitFor((s) => s.includes('键位：'), 8_000, '/help 输出')
      expect(tui.screen()).toMatch(/Ctrl\+C/) // 键位表也在
      tui.write('\x1b[5~') // PgUp：翻到顶（一写一键——ink 每个 data chunk 只解一个键）
      await sleep(250)
      tui.write('\x1b[5~')
      await tui.waitFor((s) => s.includes('· 命令：'), 5_000, '/help 的命令段（翻到顶之后）')
      expect(tui.screen(), '命令表里新登记的那条也在（刀17e `/compact`）').toContain('/compact')
      // **翻回底**再往下走：后面几条判据等的是「新落的那条在屏上」，而吸底（偏移 0）才是那个前提
      // ——停在顶上时新条目落在视野之外（本轮实测：`/nope` 的报错明明落了，判据却等不到）。
      tui.write('\x1b[6~') // PgDn
      await sleep(250)
      tui.write('\x1b[6~')
      await sleep(250)
      expect(await 请求数(), '命令绝不该走 LLM（打错一条命令不许变成一次真回合）').toBe(0)
      expect(消息区(tui.screen()), '斜杠文本没被当成 prompt').not.toContain('❯ /help')

      // 未知命令：出声，且仍不发请求
      await tui.发命令('/nope')
      await tui.waitFor((s) => s.includes('没有 /nope 这条命令'), 5_000, '未知命令报错')
      expect(await 请求数()).toBe(0)

      // `/status` 在刀16 起是**只读面板**（临时读数，关掉不留痕）：会话与事件日志落点都在里面。
      // 等的是**面板标题**（`会话状态`）而不是 `（只读面板）`：后者也出现在补全面板那一行里
      // ——拿它当条件会在按 Enter **之前**就满足（本轮实测踩到）。
      await tui.发命令('/status')
      await tui.waitFor((s) => s.includes('会话状态') && s.includes('日志'), 5_000, '/status 面板')
      // 面板现在画在**框**里（刀18），框宽受限 ⇒ 长日志路径会在框内折行，续行前面顶着上一行右边框、
      // 本行左边框与补位空格（实测折出来是 `.daluo/se││ssions/s-…`）。所以判据要把**换行、所有空白、
      // 框线字符**一起去掉，才能把被折断的那条路径接回一整串。
      const 平 = tui.screen().replace(/[\s│─╭╮╰╯]+/g, '')
      for (const k of ['模型', '计划档', '本会话token', '会话', '日志', '工作区']) expect(平).toContain(k)
      expect(平).toMatch(/\.daluo\/sessions\/s-/)
      expect(平, '模态层开着时状态栏让给面板').toContain('会话状态')
      tui.write('\x1b') // Esc 关面板：后面的 `/clear` 判据不该踩在面板上
      await sleep(400)
      expect(tui.screen(), '关掉后面板不在屏上').not.toContain('会话状态')

      // `/clear` 只清屏上条目——会话日志（真相）仍在盘上
      await tui.发命令('/clear')
      await sleep(600)
      expect(tui.screen(), '清屏后旧条目不在屏上').not.toContain('命令：')
      expect(await 请求数()).toBe(0)
      // ★ `/clear` 只清屏上条目：会话事件日志（真相）仍在盘上
      expect(existsSync(join(cwd, '.daluo', 'sessions'))).toBe(true)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀10：`@` 懒索引 → 候选 → Tab 采纳整段替换；隐藏文件不进候选', async () => {
    const { cwd, mock, tui } = await 起面板()
    try {
      // 造几个文件：含 `.daluo`（应被排除）
      await writeFile(join(cwd, 'alpha.ts'), 'a', 'utf8')
      await mkdir(join(cwd, 'src', 'tui'), { recursive: true })
      await writeFile(join(cwd, 'src', 'tui', 'app.ts'), 'a', 'utf8')
      await mkdir(join(cwd, '.daluo', 'sessions'), { recursive: true })
      await writeFile(join(cwd, '.daluo', 'sessions', 'hidden.jsonl'), 'a', 'utf8')
      // 索引是**懒**加载的：敲 @ 之前屏上不该有候选
      expect(tui.screen()).not.toContain('@alpha.ts')

      tui.write('看下 @')
      await tui.waitFor((s) => s.includes('@alpha.ts'), 20_000, '@ 候选')
      expect(tui.screen()).toContain('@src/tui/app.ts')
      expect(tui.screen(), '被排除的目录不许进候选').not.toContain('hidden.jsonl')

      tui.write('app') // basename 前缀命中
      await sleep(400)
      expect(tui.screen()).toContain('@src/tui/app.ts')
      expect(tui.screen(), 'alpha.ts 已被过滤').not.toContain('@alpha.ts')

      tui.write('\x09') // Tab：整段替换成 @src/tui/app.ts 并留光标在后
      await sleep(400)
      expect(tui.screen()).toMatch(/看下 @src\/tui\/app\.ts/)
      expect(tui.screen(), '采纳后列表收起').not.toContain('▸ @')

      // Esc 关列表但**不**清输入
      tui.write(' 尾巴')
      await sleep(250)
      tui.write('@a')
      await tui.waitFor((s) => s.includes('@alpha.ts'), 5_000, '再弹候选')
      tui.write('\x1b')
      await sleep(300)
      expect(tui.screen(), 'Esc 关列表但保留输入').toContain('@a')
      expect(tui.screen(), '列表确实收了').not.toContain('▸ @')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀11：`?` 开帮助面板、可滚动、Esc/`?` 关；**有草稿时 `?` 就是个问号**', async () => {
    // 故意把终端**压矮**（16 行）：帮助正文 20 行装不下一屏，「滚动」才有东西可验。
    // 不显式给 rows 的话，这块得跟着宿主的终端大小飘——同一份用例在不同人机器上结论不同。
    const { mock, tui } = await 起面板({}, undefined, 16)
    try {
      // 先放一条消息当「消息区本来有什么」的对照。走 `发命令`：等输入区真出现这串字再回车——
      // 「写文本 + 固定 sleep + 回车」在 CPU 打满时回车会丢（全量并发下真红过，见 spec/tui.md）。
      await tui.发命令('占位消息')
      await tui.waitFor((s) => 消息区(s).includes('❯ 占位消息'), 15_000, '提交占位消息')
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '回合收尾')

      // `?`（输入为空）→ 面板顶掉消息区；正文与 /help 同源
      tui.write('?')
      await tui.waitFor((s) => s.includes('键位与命令') && s.includes('命令：'), 5_000, '帮助面板')
      expect(消息区(tui.screen()), '面板顶掉消息区').not.toContain('❯ 占位消息')
      expect(tui.screen(), '面板给了滚动提示').toContain('PgUp/PgDn 翻页')
      expect(tui.screen(), '吸顶：下面还有').toContain('下面还有')
      expect(tui.screen(), '还没滚，上面没有').not.toContain('上面还有')

      // PgDn 整页 ↓：首条滚走，状态栏改报「上面还有」
      tui.write('\x1b[6~') // PgDn
      await sleep(500)
      expect(tui.screen(), 'PgDn 之后状态栏报上面还有内容').toContain('上面还有')
      expect(tui.screen(), '确实翻走了').not.toContain('命令：')

      // ↑ 逐行回顶：提示消失、第一条回来。
      // 走 `按键到`（每下等真帧确认再生效、到顶就停）：固定 12 次 + 固定 sleep 在满载下会被 ink
      // 的「一个 chunk 只解一次按键」吞掉几十个百分点（见 `Tui.按键到`）。
      await tui.按键到('\x1b[A', (s) => !s.includes('上面还有') && s.includes('命令：'), '回到顶端：上面没了')
      expect(tui.screen(), '回到顶端：上面没了').not.toContain('上面还有')
      expect(tui.screen()).toContain('命令：')

      // Esc 关面板：消息区回来、输入没被清（本来也是空的）
      tui.write('\x1b')
      await sleep(400)
      expect(tui.screen(), '面板关了').not.toContain('键位与命令')
      expect(消息区(tui.screen()), '消息区回来了').toContain('❯ 占位消息')
      expect(消息区(tui.screen())).not.toContain('❯ /help')

      // ★ 有草稿时 `?` 必须是问号本体（否则用户打不出「这个怎么用?」）
      tui.write('怎么用?')
      await sleep(400)
      expect(tui.screen(), '有草稿时 `?` 是文本，不是面板').toContain('怎么用?')
      expect(tui.screen()).not.toContain('键位与命令')

      // ★ 面板开着时敲字母：**先关面板**（不把字打进看不见的输入区），再照常插入
      tui.write('\x15') // Ctrl+U 清掉草稿
      await sleep(300)
      tui.write('?')
      await tui.waitFor((s) => s.includes('键位与命令'), 5_000, '再开面板')
      tui.write('x')
      await sleep(400)
      expect(tui.screen(), '字母键先关面板').not.toContain('键位与命令')
      expect(tui.screen(), '而且这个字母照常落进输入区').toContain('› x')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀12：`Ctrl+R` 反向搜历史——预览命中那条、`↑`/`Ctrl+R` 换更早、Esc 还草稿、**Enter 只采纳不提交**', async () => {
    const { mock, tui } = await 起面板()
    try {
      // 攒两条历史（都含「缓存」，才有「更早一条」可翻）
      for (const 句 of ['第一条：查缓存', '第二条：查缓存']) {
        tui.write(句)
        await sleep(250)
        tui.write('\r')
        await tui.waitFor((s) => 消息区(s).includes(`❯ ${句}`), 15_000, `提交「${句}」`)
        await tui.waitFor((s) => s.includes('干完了。'), 25_000, '回合收尾')
      }
      // 再 `/clear` 把消息区清空（历史是内存里的，**不受影响**）：于是「历史里有两句、屏上一句都没有」，
      // 后面「Enter 是采纳还是提交」才有一个不被自家历史污染的判据——若按**请求数**判，
      // 会混进每轮之后那次**异步**的记忆提取调用（它在回合收尾后才落地，本用例第一次就是这么飘的：
      // 同一份代码快照拿到 3、收尾变 4）。看屏比看请求数稳，也不需要再读 mock 的记录。
      await tui.发命令('/clear')
      await sleep(800)
      // 判「屏上一条 user 条目都没有」，不能拿输入区那个标记当条件——它**恒在**
      // （刀48 起输入区首行是 `› `，历史行是 `❯ `），那样判永远为真。按**那两句的文本**判才有区分度。
      expect(tui.screen(), '清屏没生效的话，下面那条「不该冒出 user 行」就是白判').not.toContain('❯ 第一条')
      expect(tui.screen(), '第二条也一起走了').not.toContain('❯ 第二条')

      // 有草稿时开搜索：**草稿被带走**（刚开搜索不该把它换成历史最后一条）
      tui.write('草稿留一手')
      await sleep(250)
      tui.write('\x12') // Ctrl+R
      await tui.waitFor((s) => s.includes('反向搜索'), 5_000, '搜索行')
      expect(tui.screen(), '刚开搜索不预览任何东西，草稿还在输入区').toMatch(/(?:^|[\r\n]) *› 草稿留一手/)

      tui.write('缓存')
      await tui.waitFor((s) => s.includes('第 1/2 条'), 5_000, '命中计数')
      expect(tui.screen(), '预览的是**最新**那条').toMatch(/(?:^|[\r\n]) *› 第二条：查缓存/)

      tui.write('\x12') // 再按 Ctrl+R = 更早一条
      await tui.waitFor((s) => s.includes('第 2/2 条'), 5_000, '更早一条')
      expect(tui.screen()).toMatch(/(?:^|[\r\n]) *› 第一条：查缓存/)
      tui.write('\x12') // 再往更早：到头**夹住**，不绕回最新那条
      await sleep(400)
      expect(tui.screen(), '到头夹住，不绕圈').toContain('第 2/2 条')
      expect(tui.screen()).toMatch(/(?:^|[\r\n]) *› 第一条：查缓存/)

      // ↓ / ↑ 同一件事（方向键这时不该去动光标——输入区躺的是预览）
      tui.write('\x1b[B') // ↓
      await sleep(500)
      expect(tui.screen(), '↓ 回更近那条').toContain('第 1/2 条')
      tui.write('\x1b[A') // ↑
      await sleep(500)
      expect(tui.screen(), '↑ 又往更早').toContain('第 2/2 条')

      // Esc：取消 → 草稿原样回来（不是预览、也不是空的）
      tui.write('\x1b')
      await sleep(500)
      expect(tui.screen(), '搜索行收掉').not.toContain('反向搜索')
      expect(tui.screen(), '草稿原样还回来').toMatch(/(?:^|[\r\n]) *› 草稿留一手/)

      // Enter 是**采纳**：历史那句填进输入区、搜索行收掉，但**不提交**（消息区里不冒 user 行）。
      // 这条判据靠前面那次 `/clear`：屏上本来一句 user 都没有，冒出来的话只可能是「真提交了」。
      tui.write('\x12')
      await sleep(250)
      tui.write('缓存')
      await sleep(500)
      tui.write('\r')
      await sleep(800)
      expect(tui.screen(), '采纳后搜索行收掉').not.toContain('反向搜索')
      expect(tui.screen(), '采纳：命中那条进了输入区').toMatch(/(?:^|[\r\n]) *› 第二条：查缓存/)
      // 「只采纳不提交」也要按**那串文本出现的次数**判：输入区一次；真提交的话消息区会再来一次。
      // （输入区那行恒有标记（刀48 起是 `› `），拿标记本身判永远为真——那样这条就白写了。）
      expect(
        tui.screen().split('› 第二条：查缓存').length - 1,
        'Enter 只采纳不提交（历史里的一句不能按一下就变成真回合）',
      ).toBe(1)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀13：工具卡正文默认折到 5 行（并写明还剩几行）、`Ctrl+O` 展开看全、再按折回', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `tool-big`：让模型真跑一条打 12 行的命令（折叠阈值是 5，12 行才分得开「折着」与「摊开」）
    const mock = await startMock('tool-big')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('跑一条长输出')

      // 折着：**头 2 行 + 尾 3 行**（刀91）。正文第 1 行是 `[耗时 …]`（G2-63 的耗时头，与日志同一份
      // 文本）⇒ 头 = 耗时行 + LINE-1，尾 = LINE-10..12，中段 LINE-2..9 折成一行读数。
      // **判据必须落在中段上**：拿末行当「折掉了」的样本，刀91 之后它本来就看得见（那样会假绿）。
      await tui.waitFor((s) => s.includes('LINE-12'), 60_000, '工具卡尾行（折叠态就画出来）')
      expect(tui.screen(), '★ 折着也留尾：结论与报错几乎总在输出末尾（刀91）').toContain('LINE-12')
      expect(tui.screen(), '折着：中段不该在屏上').not.toContain('LINE-5')
      expect(tui.screen(), '折起时要**如实报出**还剩几行（不是默默截掉）').toContain('… 还有 8 行')
      expect(tui.screen(), '在哪展开要写在折叠提示里').toContain('Ctrl+O 展开')

      tui.write('\x0f') // Ctrl+O
      await tui.waitFor((s) => s.includes('LINE-5'), 5_000, '展开后的中段行')
      expect(tui.screen(), '展开后不再有折叠提示').not.toContain('还有 8 行')

      tui.write('\x0f') // 再按一次：折回
      await tui.waitFor((s) => !s.includes('LINE-5'), 5_000, '折回')
      expect(tui.screen(), '折回后中段又看不见了').not.toContain('LINE-5')
      expect(tui.screen(), '折回后尾巴仍在').toContain('LINE-12')
      expect(tui.screen()).toContain('… 还有 8 行')

      // ★ 回归（刀18 的实帧量到）：模型在**工具调用之前**先说的那半句，必须自成一个助手条目，
      // 且**不与下一轮的正文粘成一行**。粘法很隐蔽：节流窗口里的增量若晚于工具条目落地，它会排到
      // 工具卡后面并与下一轮正文并进同一条草稿（实帧印成 `先看一下缓存 key 是怎么算的## 排查结论`）。
      // 判据要求这句话后面**直接就是行尾**：粘上了的话后面跟着 `干完了。`，正则不成立。
      expect(消息区(tui.screen()), '工具调用前那句话要自成一个助手条目').toMatch(/● 先跑一条长输出看看\s*(?:\n|$)/)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀14：状态栏给出上下文水位 / 上轮耗时 / 分支 / 成本——**没量到的不编造**', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // 真仓库 + 真分支：分支段**只在仓库里**出现（非仓库时整段不显示，这里要的是一个会出现的环境）；
    // `git init` 的空仓库 `rev-parse --abbrev-ref HEAD` 会失败（unborn branch）⇒ 必须先有一次提交。
    execFileSync('git', ['init', '-q', '.'], { cwd })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init', '--allow-empty'], { cwd })
    execFileSync('git', ['checkout', '-q', '-b', 'e2e-status'], { cwd })
    /**
     * **显式造一个未提交产物**（`D-04`）：这条判据考的是「状态栏的改动数」，原来靠的却是
     * **TUI 启动顺手在 cwd 留下 `.daluo/`** 这个副作用 —— 而 `收孤儿` 在「账本没变化」时
     * 已经不再写盘（`orphan-reaper.ts`），于是 `±N` 消失、判据变红。
     * 判据不该依赖产品有没有顺手写盘：这里直接写一个未跟踪文件，断言才指向它声称在测的东西。
     */
    await writeFile(join(cwd, 'scratch.txt'), 'x\n', 'utf8')
    // 定价表（`~/.config/daluo/settings.json`，spec/pricing.md）：成本段**只在配了价时**出现。
    // 每百万 1e6 ⇒ 「5 prompt + 5 completion」刚好 $10（好认；断言只认「有金额且不是 0」，
    // 因为每轮之后那次**异步**记忆提取也是一次同价请求，金额会随时间自己涨）。
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(
      join(home, '.config', 'daluo', 'settings.json'),
      // 顺带钉 `P1-29` 第二批的设置面（刀92）：`compaction.reserveOutputTokens` 从 20k 抬到 30k，
      // 阈值就该从 95k 掉到 85k（128k − 30k − 13k，手算）。这一条走的是**真 TUI 全链路**：
      // 设置文件 → setupSession → meta → 壳的预算镜像 → `/context` 面板。
      JSON.stringify({
        values: {
          'pricing.models': { m: { promptPerMillion: 1_000_000, completionPerMillion: 1_000_000 } },
          'compaction.reserveOutputTokens': 30_000,
        },
      }),
      'utf8',
    )
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      // 挂载时就该有分支（`useEffect` 那一拍）；此刻**还没跑过任何一轮** ⇒ 水位与耗时两个段不出现
      await tui.waitFor((s) => s.includes('⎇ e2e-status'), 10_000, '分支段')
      expect(tui.screen(), '还没跑过一轮：上下文水位不出现（不是 0/128k）').not.toContain('ctx ')
      expect(tui.screen(), '还没跑过一轮：上轮耗时不出现').not.toContain('上轮')
      expect(tui.screen(), '没跑过就没花钱，成本段也不该凭空是 $0').not.toMatch(/\$\d/)

      await tui.发命令('你好')
      await tui.waitFor((s) => s.includes('干完了。'), 30_000, '回合收尾')
      // 水位 = **最后一次请求**实测的 prompt（mock 固定 5；这一轮只有一次请求 ⇒ 两种口径同值）/
      // 声明的窗口（缺省 128k）。**「累加」与「水位」是不是一个数，靠下面刀50 那条分**——这条只钉
      // 「有请求、有窗口 ⇒ 状态栏出这一格」。
      await tui.waitFor((s) => s.includes('ctx 5/128k'), 10_000, '上下文水位')
      expect(tui.screen(), '累计 token 与水位是两笔账（这里两轮之前都只有这一轮）').toContain('↑5 ↓5 tok')
      expect(tui.screen(), '上一轮耗时').toMatch(/上轮 \d/)
      expect(tui.screen(), '配了定价 ⇒ 出现金额（不是 $0）').toMatch(/\$\d/)
      expect(tui.screen(), '工作区有未提交产物 ⇒ 分支段带改动数').toMatch(/⎇ e2e-status ±\d+/)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀50：状态栏的 `ctx` 是**最后一次请求**的 prompt，不是这一轮所有请求相加', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // **真事故**（2026-10-19 实机截图）：`ctx 318k/128k (249%)`——占比读出 249%。根因不是状态栏画错，
    // 是喂给它的数：`RunOutput.usage` 是**本 run 所有请求的累加**（`sumUsage`），而一轮里只要调过工具
    // 就有多次请求，每次都把整份上下文重发一遍 ⇒ 十步工具调用 = 十份上下文相加。
    //
    // 判据的构造（`MOCK_LLM_USAGE_STEP=1000`）：让 mock 把 `prompt_tokens` 记成 `1000 × messages 条数`。
    // 上下文只追加 ⇒ 第二步请求的 messages 比第一步多（`assistant(tool_calls)` + `tool` 两条），
    // 「最后一次请求」与「全部相加」于是是两个**可算出来的、不同的**数——固定回 5 的 mock 分不开
    // （5×2 = 10 与「最后一步 5」是巧合性接近，判据会假绿）。
    const record = join(await tempDir(), 'req.jsonl')
    const mock = await startMock('tool-then-text', record, undefined, { MOCK_LLM_USAGE_STEP: '1000' })
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('先跑一条再答')
      await tui.waitFor((s) => s.includes('干完了。'), 60_000, '回合收尾')

      // 从 mock 侧拿事实（不信屏幕上重绘出来的字）：两条以上请求 ⇒ 这个场景真有「多步」。
      const 请求 = (await readFile(record, 'utf8'))
        .split('\n')
        .filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l) as { body?: { messages?: { role?: string }[] } })
        .map((x) => x.body?.messages)
        .filter((m): m is { role?: string }[] => Array.isArray(m))
      expect(请求.length, '一轮里至少两次请求（先要工具、再答）').toBeGreaterThanOrEqual(2)
      const 带工具结果 = 请求.filter((m) => m.some((x) => x.role === 'tool'))
      expect(带工具结果.length, '★ 只有一次请求带着工具结果（多步工具调用的话这条判据要改）').toBe(1)
      const 末次 = 带工具结果[0]!.length
      const 全部 = 请求.reduce((a, m) => a + m.length, 0)
      expect(末次, '两步的 messages 条数必须不同，否则这条判据什么也没判').not.toBe(全部)

      // 水位 = 1000 × 最后一次请求的 messages 条数；**累加** = 1000 × 所有请求条数之和（即错的那个数）
      const 水位 = formatTokens(1000 * 末次)
      const 累加 = formatTokens(1000 * 全部)
      expect(水位, '两个候选读数必须长得不一样，否则反证那句是空的').not.toBe(累加)
      await tui.waitFor((s) => s.includes(`ctx ${水位}/128k`), 10_000, `上下文水位 ${水位}`)
      expect(tui.screen(), '★ 不能把这一轮所有请求的 prompt 相加当水位（就是 249% 那个 bug）').not.toContain(`ctx ${累加}/`)
      // ↑（累计 token）**是**累加，两笔账各走各的：这一步里水位是「最后一次」那个数，
      // 而 ↑ 比它大（这一轮有两次请求）。**不拿 `全部` 去钉 ↑**：每轮之后还有一次**异步**记忆提取，
      // 它也会被 mock 记进 record，请求条数随时间自己变——钉死它就成了偶发红。
      const 屏 = tui.screen()
      const 累计 = /↑(\d+(?:\.\d+)?)(k?)/.exec(屏)
      expect(累计, '状态栏要有累计 token 段').not.toBeNull()
      const 累计值 = Number(累计![1]) * (累计![2] === 'k' ? 1_000 : 1)
      expect(累计值, '★ 累计 `↑` 必须**大于**水位（一轮里两次请求）——相等说明有人拿同一个数冒充两笔账')
        .toBeGreaterThan(1000 * 末次)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀15：思维链自成一类条目（默认折到 3 行、写明还剩几行）、`Ctrl+O` 展开、**答案里不混思维链**', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `reasoning`：真 SSE，先 6 片 `THINK-<n>\n` 再吐正文（折叠阈值 3，6 行才分得开折与摊）
    const mock = await startMock('reasoning')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('想一下')

      // 折着：**头 1 行 + 尾 2 行**（刀91 的头少尾多），中段 THINK-2..4 折成一行读数；
      // 且**如实报出还剩 3 行**。判据落在中段上（末行刀91 之后折叠态就看得见）。
      await tui.waitFor((s) => s.includes('THINK-6'), 40_000, '思维链尾行（折叠态就画出来）')
      expect(tui.screen(), '★ 折着也留尾（思考的落点也在末尾）').toContain('THINK-6')
      expect(tui.screen(), '折着：中段不该在屏上').not.toContain('THINK-4')
      expect(tui.screen(), '折起时要如实报出还剩几行').toContain('… 还有 3 行')
      expect(tui.screen(), '思维链有自己的标头（不与正文混在一起）').toContain('✻')

      tui.write('\x0f') // Ctrl+O
      await tui.waitFor((s) => s.includes('THINK-4'), 5_000, '展开后的中段行')
      expect(tui.screen(), '展开后不再有折叠提示').not.toContain('还有 3 行')

      tui.write('\x0f') // 再按一次：折回
      await tui.waitFor((s) => !s.includes('THINK-4'), 5_000, '折回')
      expect(tui.screen(), '折回后中段又看不见了').not.toContain('THINK-4')

      // 收尾后标头不再说「思考中…」（那是句假话）；正文照旧
      await tui.waitFor((s) => s.includes('想完了，答案是 42。'), 30_000, '回合收尾')
      await tui.waitFor((s) => !s.includes('思考中'), 5_000, '标头回到「思考」')
      // ★ 思维链**上得了屏、也进得了日志**（2026-09-16 决策改判：provider 在思考模式要求回传
      //   `reasoning_content`，续跑时只有日志能把它带回来——`spec/llm-transport.md` 演进3），
      //   但它**不混进正文**分片。壳这边只负责屏上那一块，日志形状由 core 的判据钉着
      //   （`runner.test.ts` / `thinking-roundtrip.test.ts`）；这里只顺带核一遍两者确实并存。
      const 日志们 = (await readdir(join(cwd, '.daluo'), { recursive: true })).filter((f) => f.endsWith('.jsonl'))
      expect(日志们.length, '这一轮该真写了会话日志').toBeGreaterThan(0)
      const 全部日志 = (await Promise.all(日志们.map((f) => readFile(join(cwd, '.daluo', f), 'utf8')))).join('\n')
      expect(全部日志, '思维链落日志（改判后的契约）').toContain('"type":"reasoning"')
      expect(全部日志, '正文分片只有答案本身，思维链没混进来').toContain('"text":"想完了，答案是 42。"')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀16：`/model` 模态层——Esc 取消**不落事件**、采纳后**下一轮请求真打到新模型**', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    // `MOCK_LLM_MODELS=m,strong-9`：`GET /models` 回两份候选（含当前在用的 `m`）
    const mock = await startMock('text', rec, 'm,strong-9')
    const tui = startTui(cwd, home, mock.port)
    /** 会话日志全文（判「写没写事件」用盘上的事实，不看屏）。 */
    const 读日志 = async (): Promise<string> => {
      const base = join(cwd, '.daluo')
      if (!existsSync(base)) return ''
      const 们 = (await readdir(base, { recursive: true })).filter((f) => f.endsWith('.jsonl'))
      return (await Promise.all(们.map((f) => readFile(join(base, f), 'utf8')))).join('\n')
    }
    /** mock 侧收到的请求 body 们（「真发出去什么」的唯一事实来源）。 */
    const 请求们 = async (): Promise<{ messages: { role: string; content: string }[]; model?: string }[]> =>
      (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { body: { model?: string; messages: { role: string; content: string }[] } }).body)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      // 先跑一轮：① 会话身份落地 ② 拿到「切换**之前**请求打的是配置里那个模型」这条对照
      await tui.发命令('先来一轮')
      await tui.waitFor((s) => s.includes('干完了。'), 30_000, '首轮收尾')
      expect((await 请求们()).at(-1)?.model, '缺省用配置里的模型').toBe('m')

      // `/model` → 面板开：候选 = 当前 + 探到的；状态栏让给面板
      await tui.发命令('/model')
      await tui.waitFor((s) => s.includes('选择模型') && s.includes('strong-9'), 8_000, '模型面板')
      expect(tui.screen(), '候选里一定有当前那个，且标着「当前」').toMatch(/❯ m\s+当前/)
      expect(tui.screen(), '状态栏让给面板（不是继续显示「空闲」）').toContain('Enter 采纳')
      expect(tui.screen(), '★ 模态层连输入区一起顶掉').not.toContain('> ')
      expect(消息区(tui.screen()), '★ 也顶掉消息区').not.toContain('❯ 先来一轮')

      // Esc：取消 → 面板关、**一个 model-changed 都不写**
      tui.write('\x1b')
      await sleep(400)
      expect(tui.screen(), 'Esc 关掉面板').not.toContain('选择模型')
      expect(消息区(tui.screen()), '消息区回来了').toContain('❯ 先来一轮')
      expect(await 读日志(), 'Esc 取消不该落事件').not.toContain('"type":"session/model-changed"')

      // 再开：打字过滤（只剩强模型那条）→ Enter 采纳
      await tui.发命令('/model')
      await tui.waitFor((s) => s.includes('选择模型'), 8_000, '再开面板')
      tui.write('strong')
      await tui.waitFor((s) => s.includes('过滤：strong▏'), 5_000, '过滤行')
      expect(tui.screen(), '过滤后当前那个不在候选里了（但过滤行留着它）').not.toMatch(/❯ m\s/)
      expect(tui.screen()).toMatch(/❯ strong-9/)
      tui.write('\r')
      await tui.waitFor((s) => !s.includes('选择模型'), 5_000, '采纳后面板收掉')
      // 状态栏（不是消息区）报出新模型——它是「本会话当前模型」的读数
      await tui.waitFor((s) => s.includes('strong-9') && s.includes('空闲'), 5_000, '状态栏换模型')

      // ★ 硬判据一：下一轮请求**真的**打到新模型（看真发出去的 body，不看返回值、不看屏）
      await tui.发命令('再问一句')
      await tui.waitFor((s) => (s.match(/干完了。/g) ?? []).length >= 2, 30_000, '第二轮收尾')
      await sleep(800)
      const 请求 = await 请求们()
      expect(请求.some((r) => r.model === 'strong-9'), '切换必须对下一个请求生效（决策 4）').toBe(true)
      expect(请求.at(-1)?.model, '此后每一条（含收尾后的记忆提取）都该用新模型').toBe('strong-9')

      // ★ 硬判据二：切换**落进会话日志**（真相在日志，不在壳的状态里），且只写了一条
      const 日志 = await 读日志()
      expect(日志, '切换是会话事实，必须落进日志').toContain('"type":"session/model-changed","model":"strong-9"')
      expect(日志.match(/"type":"session\/model-changed"/g), 'Esc 那次没写、真切换只写一条').toHaveLength(1)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀53：`/model` 跨提供方——列表标出供应商、切过去之后请求**真的换到另一家端点**', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const rec1 = join(await tempDir(), 'a.jsonl')
    const rec2 = join(await tempDir(), 'b.jsonl')
    await writeFile(rec1, '', 'utf8')
    await writeFile(rec2, '', 'utf8')
    // 甲家：当前在用（探测它会回 `m`）；乙家：只靠声明，**不该被探**（判据在 tui-models 里，这里看请求打没打过去）
    const mock1 = await startMock('text', rec1, 'm')
    const mock2 = await startMock('text', rec2)
    // 两家提供方写进隔离 HOME 的用户配置（`XDG_CONFIG_HOME` 由 `startTui` 指到 `<home>/.config`）
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(join(home, '.config', 'daluo', 'config.json'), JSON.stringify({
      providers: [
        // 两家的**窗口不同**：跨家之后状态栏那一格的分母必须跟着换（`ctx …/1.0M` → `ctx …/128k`），
        // 否则压缩阈值与占比读数都按旧家算——「整份换配置」最容易漏的就是这一格。
        { id: 'p1', name: '甲家', baseUrl: `http://127.0.0.1:${mock1.port}/v1`, apiKey: 'k1', model: 'm', contextWindowTokens: '1000000', models: [{ name: 'm', contextWindowTokens: '1000000' }] },
        { id: 'p2', name: '乙家', baseUrl: `http://127.0.0.1:${mock2.port}/v1`, apiKey: 'k2', model: 'strong-9', contextWindowTokens: '128000', models: [{ name: 'strong-9', contextWindowTokens: '128000' }] },
      ],
      activeProviderId: 'p1',
    }), 'utf8')
    const tui = startTui(cwd, home, mock1.port)
    const 收到 = async (rec: string): Promise<{ model?: string }[]> =>
      (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { body: { model?: string } }).body)
    const 读日志 = async (): Promise<string> => {
      const base = join(cwd, '.daluo')
      if (!existsSync(base)) return ''
      const 们 = (await readdir(base, { recursive: true })).filter((f) => f.endsWith('.jsonl'))
      return (await Promise.all(们.map((f) => readFile(join(base, f), 'utf8')))).join('\n')
    }
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.waitFor((s) => s.includes('甲家/m'), 8_000, '★ 状态栏写明「哪家/哪个模型」')
      await tui.发命令('先来一轮')
      await tui.waitFor((s) => s.includes('干完了。'), 30_000, '首轮收尾')
      // **不能拿 `干完了。` 当状态栏的同步点**：那是正文流出来的那一刻，回合还没收尾，`ctx` 要等收尾才落到状态栏。
      // 第一版是直接 `tui.screen()` 快照断言，单跑永远绿、全量跑的负载下红过（读到 `运行中`、`↑0 ↓0 tok`）。
      await tui.waitFor((s) => /ctx [\d.]+k?\/1\.0M/.test(s), 10_000, '★ 状态栏分母是甲家声明的 1M')
      expect(await 收到(rec2), '别家一条都还没收到').toHaveLength(0)
      // 首轮本身是**两条**请求（主循环那条带 tools，收尾时 autoExtract 那条不带）——
      // 所以这里量的是「切家之后有没有新请求漏打到旧家」，不是「旧家总共只许有一条」。
      // **基线必须在「首轮真收尾」之后取**（= 上面 ctx 那条同步点）：派生请求是收尾之后才发的，
      // 在 `干完了。` 那一刻取基线，它稍后落到甲家就会被判成「切走后又漏了一条」（满载下真红过一次）。
      const 切家前 = (await 收到(rec1)).length
      expect(切家前, '首轮主循环 + 收尾的派生请求，至少一条').toBeGreaterThan(0)
      expect((await 收到(rec1)).at(-1)?.model, '首轮打的是甲家').toBe('m')

      // 开面板：两条候选各自**带着供应商名**（同名不同家靠它分辨）
      await tui.发命令('/model')
      await tui.waitFor((s) => s.includes('选择模型') && s.includes('strong-9'), 8_000, '模型面板')
      expect(tui.screen(), '当前的标着自家名与「当前」').toMatch(/❯ m\s+甲家 · 当前/)
      expect(tui.screen(), '★ 别家的模型也列出来了，且标着乙家').toMatch(/strong-9\s+乙家/)
      expect(tui.screen(), '别家没被探（note 只在真探不到时才出现）').not.toContain('列模型失败')

      tui.write('strong')
      await tui.waitFor((s) => s.includes('过滤：strong▏'), 5_000, '过滤行')
      tui.write('\r')
      await tui.waitFor((s) => !s.includes('选择模型'), 5_000, '采纳后面板收掉')
      await tui.waitFor((s) => s.includes('乙家/strong-9'), 5_000, '★ 状态栏换成另一家')

      // ★ 硬判据：下一轮请求**真的**发到乙家的端点（看两家各自收到的 body，不看返回值、不看屏）
      await tui.发命令('再问一句')
      await tui.waitFor((s) => (s.match(/干完了。/g) ?? []).length >= 2, 30_000, '第二轮收尾')
      await sleep(800)
      expect((await 收到(rec2)).at(-1)?.model, '第二轮打到乙家、用的是乙家的模型').toBe('strong-9')
      expect(await 收到(rec1), '切走之后甲家不该再收到任何请求（条数停在切家那一刻）').toHaveLength(切家前)

      // ★ 分母也跟着换了家：`ctx` 那一格的窗口是**当前那家**声明的（刀53 的「整份换配置」里最易漏的一格）
      expect(tui.screen(), '乙家声明的是 128k ⇒ 状态栏分母跟着换').toMatch(/ctx [\d.]+k?\/128k/)

      // 日志里只存 provider **id**（baseUrl/密钥不进会话日志）
      const 日志 = await 读日志()
      expect(日志, '跨家切换落进会话日志').toContain('"type":"session/model-changed","model":"strong-9","provider":"p2"')
      expect(日志, 'baseUrl 不进日志').not.toContain(String(mock2.port))
      expect(日志, '密钥不进日志').not.toContain('k2')
    } finally {
      tui.kill()
      mock1.close()
      mock2.close()
    }
  }, 180_000)

  it('★ 刀17：`/rename` 在**还没说过话**时也能用（先补 created）——事件落日志、`/status` 多一行标题', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    /** 会话日志全文（判「写没写事件」用盘上的事实，不看屏）。 */
    const 读日志 = async (): Promise<string> => {
      const base = join(cwd, '.daluo')
      if (!existsSync(base)) return ''
      const 们 = (await readdir(base, { recursive: true })).filter((f) => f.endsWith('.jsonl'))
      return (await Promise.all(们.map((f) => readFile(join(base, f), 'utf8')))).join('\n')
    }
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')

      // 先证明「没名字就不占一行」：这一拍日志还不存在，面板里不该有「标题」
      await tui.发命令('/status')
      await tui.waitFor((s) => s.includes('会话状态'), 5_000, '/status 面板')
      expect(tui.screen(), '还没起名 ⇒ 不画「标题」这一行（也不写「未命名」）').not.toContain('标题')
      tui.write('\x1b') // 关面板
      await sleep(400)

      // 空日志直接改名：**这是最容易假故障的一条路**（没有会话身份就写不下事件）
      await tui.发命令('/rename 修好了缓存失效')
      await tui.waitFor((s) => s.includes('已把本会话命名为'), 10_000, '改名回执')
      expect(tui.screen(), '回执里带新名字').toContain('修好了缓存失效')

      // ★ 硬判据：事件落进会话日志，且空日志**先补了一条 created**（否则 sessionId 是空的）
      const 日志 = await 读日志()
      expect(日志, '改名是会话事实，必须落进日志').toContain('"type":"session/renamed","title":"修好了缓存失效"')
      expect(日志, '空日志先补 session/created（否则 event 的 sessionId 没有来处）').toContain('"type":"session/created"')
      const created = JSON.parse(日志.split('\n').find((l) => l.includes('"type":"session/created"'))!) as { sessionId: string }
      expect(JSON.parse(日志.split('\n').find((l) => l.includes('"type":"session/renamed"'))!) as { sessionId: string })
        .toMatchObject({ sessionId: created.sessionId })

      // 改完之后 `/status` 多一行「标题」，值就是刚起的那个
      await tui.发命令('/status')
      await tui.waitFor((s) => s.includes('标题'), 5_000, '标题行')
      expect(tui.screen()).toContain('修好了缓存失效')
      tui.write('\x1b')
      await sleep(300)

      // 不带参数 ⇒ 说用法（不静默、也不写事件）
      const 之前 = await 读日志()
      await tui.发命令('/rename')
      await tui.waitFor((s) => s.includes('用法：/rename'), 5_000, '用法提示')
      expect(await 读日志(), '没带名字就不该写事件').toBe(之前)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * `/feedback`（`spec/message-feedback.md` 的命令面）：批阅产物落进会话真相，**不进模型历史**。
   *
   * 判据走盘（屏上回执只是顺带）：一条 `feedback/recorded` 事件、`messageSeq` 指向**最后**那条助手回复、
   * 评级与备注原样；空参数说用法且**一个字节不落**。这是装配层唯一能证明「整条链真接上了」的地方
   * （`tui/feedback.ts` 的纯函数判据在 `tui-feedback.test.ts`，那边测不到 deps→panels→dispatch）。
   */
  it('★ `/feedback`：给最后一条回复记差评 → 事件落日志（评级 + seq + 备注），空参数不落盘', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('随便说一句')
      await 等回合落盘(cwd, '随便说一句', 40_000, tui)

      const 源 = await 读会话目录(cwd)
      const 文 = [...源.values()][0]!
      const 助手seq们 = 解析事件(文).filter((e) => e.type === 'message/assistant').map((e) => e.seq!)
      expect(助手seq们.length).toBeGreaterThan(0)
      const 末条 = 助手seq们.at(-1)!

      await tui.发命令('/feedback - 答得不准')
      await tui.waitFor((s) => s.includes('已记下差评'), 10_000, '反馈回执')
      // 回执必须点名批的是哪一条：目标是壳替用户挑的，不写 seq 就无法确认
      expect(tui.screen(), '回执点名 seq').toContain(`seq ${末条}`)

      const 两份 = await 读会话目录(cwd)
      const 全 = [...两份.values()].join('\n')
      const 反馈 = 解析事件(全).filter((e) => e.type === 'feedback/recorded')
      expect(反馈).toHaveLength(1)
      expect(反馈[0]).toMatchObject({ rating: 'negative', messageSeq: 末条, note: '答得不准' })
      // ★ 元数据语义：它不进模型历史（`buildMessages` 看不见）——除那条 feedback 事件外，
      //   没有任何 `message/*` 事件带上这句备注（备注原样只活在反馈事件里）
      expect(解析事件(全).filter((e) => (e.type === 'message/user' || e.type === 'message/assistant')
        && JSON.stringify(e.content ?? '').includes('答得不准'))).toHaveLength(0)

      // 空参数 ⇒ 用法，且不落事件
      const 之前 = 解析事件([...(await 读会话目录(cwd)).values()].join('\n')).length
      await tui.发命令('/feedback')
      await tui.waitFor((s) => s.includes('用法：/feedback'), 5_000, '用法提示')
      expect(解析事件([...(await 读会话目录(cwd)).values()].join('\n')).length, '空参数不写事件').toBe(之前)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * 刀43：状态栏是「装不下就从尾部丢」的一行读数（`status-bar.ts` 文件头③）。46 列下
   * **上轮耗时/分支/成本** 会静默消失——如果 `/status` 里也没有，那几项等于这条命令不存在。
   * 判据落在两处：状态栏真的丢了（不是没量到），面板真的补回来了（且是同一个数）。
   */
  it('★ 刀43：窄终端下状态栏丢掉的读数，`/status` 面板里找得回来（同一个数）', async () => {
    const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 24, 46)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('你好')
      // 等这一轮真落地（助手那条上屏）——状态栏的上轮耗时是收尾时写的
      await tui.waitFor((s) => 消息区(s).includes('你好') && s.includes('空闲'), 30_000, '这一轮落屏')
      await sleep(1200)

      const 屏1 = 剥(await tui.整屏())
      const 状态行 = 屏1.split('\n').filter((l) => l.includes('ctx')).pop() ?? ''
      expect(状态行, '46 列下水位还在（它是高优先级那几段）').toContain('ctx')
      expect(状态行, '46 列下「上轮」被丢了——这正是要补回来的那一段').not.toContain('上轮')

      await tui.发命令('/status')
      await tui.waitFor((s) => s.includes('会话状态'), 5_000, '/status 面板')
      const 面板 = 剥(await tui.整屏())
      expect(面板, '面板把状态栏丢掉的那一段补回来').toContain('上轮耗时')
      const 值行 = 面板.split('\n').find((l) => l.includes('上轮耗时')) ?? ''
      expect(值行, '有值（不是写了一行光秃秃的 label）').toMatch(/上轮耗时\s+[\d.]+m?s/)
      tui.write('\x1b')
      await sleep(300)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀17b：`/new` 换日志、`/resume` 把历史铺回屏上、切换后的输入**落进那份**日志', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')

      // ── 第一段会话（甲）────────────────────────────────────────────────
      await tui.发命令('第一句：会话甲')
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '甲的回答')
      expect((await 读会话目录(cwd)).size, '开局只有一份日志').toBe(1)

      // ── `/new`：身份换掉、屏上那些条目属于另一个会话 ⇒ 整块换掉 ────────
      await tui.发命令('/new')
      await tui.waitFor((s) => s.includes('已开新会话'), 10_000, '/new 回执')
      expect(消息区(tui.screen()), '★ 换会话要把上一个会话的条目从屏上拿掉（混在一起就分不清哪句是哪个会话里说的）')
        .not.toContain('第一句：会话甲')

      // 新会话说一句：**日志要另起一份**（这是「真的换了会话」而不是「清了屏」的硬判据）
      await tui.发命令('第二句：会话乙')
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '乙的回答')
      const 两份 = await 读会话目录(cwd)
      expect(两份.size, '★ `/new` 之后是新的一份日志').toBe(2)
      const 乙 = [...两份.entries()].find(([, 文]) => 文.includes('第二句：会话乙'))
      expect(乙, '第二句落在新那份日志里').toBeDefined()

      // ── `/resume`：候选表里**当前会话标着「当前」**，往下走一项才到甲 ────
      await tui.发命令('/resume')
      // 候选是**异步**列出来的（要 fold 每个日志）⇒ 必须等**列表填好**再判内容：只等面板标题会在
      // 「正在列会话…」那一帧上就过（本轮第一版就是这么写错的，帧里只有一句「（无匹配）」）。
      // 排序是 lastActive desc ⇒ 第一项就是刚在用的乙（标着「当前」），第二项才是甲。
      await tui.waitFor((s) => s.includes('当前 · '), 15_000, '会话候选（当前会话标着「当前」）')
      tui.write('\x1b[B') // ↓：走到甲（一写一键——ink 每个 data chunk 只解一个键）
      await sleep(250)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('已切到会话'), 10_000, '切换回执')
      expect(消息区(tui.screen()), '★ 甲的历史要铺回屏上（用户那句）').toContain('❯ 第一句：会话甲')
      expect(消息区(tui.screen()), '★ 助手那条也回来').toContain('干完了。')
      expect(消息区(tui.screen()), '别的会话说的话不在这份历史里').not.toContain('第二句：会话乙')

      // ── 切回去之后，输入**写进甲那份日志**（「切会话」生效与否的硬判据）────
      await tui.发命令('第三句：还在会话甲')
      const 收尾 = await 等落盘(cwd, '第三句：还在会话甲', 25_000)
      expect(收尾.size, '切回去不该新开第三份日志').toBe(2)
      const 甲 = [...收尾.entries()].find(([, 文]) => 文.includes('第一句：会话甲'))
      expect(甲, '甲那份日志还在').toBeDefined()
      expect(甲?.[1], '★ 切回甲之后这句必须写进甲那份日志（不是新开一份、也不是写进乙）').toContain('第三句：还在会话甲')
      expect(甲?.[1], '甲里不该有乙的话').not.toContain('第二句：会话乙')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀51：`/r` 不唯一 ⇒ 点名候选（不再说「没有这条命令」）；`/res` 唯一前缀 ⇒ 真的当 `/resume` 走', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')

      // 实机原样：用户想 resume，敲了 `/r` 就回车（输入时的补全列表在回车那一刻已经关了，
      // 所以「其实有三条以 r 开头的命令」这件事只能由**回车之后**的那句话说出来）。
      await tui.发命令('/r')
      // 等**提交之后**那句话，别等 `/rename`：补全列表里本来就有 `/rename`，
      // 在列表还开着的那一帧上断言等于什么都没判（本刀第一版就这么假绿过）。
      await tui.waitFor((s) => s.includes('不是一条完整命令'), 10_000, '歧义提示')
      const 屏 = 消息区(tui.screen())
      expect(屏, '★ 歧义时三条候选都要点名（旧版只回一句「没有 /r 这条命令」）')
        .toContain('/resume')
      expect(屏).toContain('/rename')
      expect(屏).toContain('/rewind')
      expect(屏, '★ 这是「没打完整」而不是「不存在」——那句话会让人以为 resume 功能没有')
        .not.toContain('没有 /r 这条命令')
      expect(屏, '要告诉人怎么往下走（再打几个字 / Tab）').toMatch(/再打几个字|Tab/)

      // 唯一前缀：`/res` 只可能指向 `/resume` ⇒ 直接当它就是 resume（不是再报一次错）
      await tui.发命令('/res')
      await tui.waitFor((s) => s.includes('切换会话'), 15_000, '前缀解析到 /resume 面板')
      // 临时目录里没有历史会话 ⇒ 面板必须解释「为什么空」（空面板等于「按了没反应」）
      await tui.waitFor((s) => s.includes('还没有历史会话'), 15_000, '空面板的说明')
      expect(消息区(tui.screen()), '前缀解析成功时不该再落一条报错').not.toContain('不是一条完整命令')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀17c：`/fork` 分叉出新会话并切过去——源会话一个字不改、新话落进新那份', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')

      // 源会话（甲）：说一句，留下历史
      await tui.发命令('第一句：分叉源')
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '甲的回答')
      const 源 = await 读会话目录(cwd)
      expect(源.size, '开局只有一份日志').toBe(1)
      const 源名 = [...源.keys()][0]!
      // 等静下来再取：回合收尾后的尾巴事件（`memory/extract` 那类）比助手那条晚落，拿早了下面必然红
      const 源原文 = await 等日志静下来(cwd, 源名)

      // ── `/fork`：新日志 + 切过去 + 把前缀铺回屏上 ─────────────────────
      await tui.发命令('/fork')
      await tui.waitFor((s) => s.includes('已从上一个会话分叉出'), 15_000, '/fork 回执')
      expect(消息区(tui.screen()), '★ 分叉出来的会话要把源的历史铺回屏上（它本来就是那份前缀）')
        .toContain('❯ 第一句：分叉源')
      expect(tui.screen(), '回执要说清源会话没动').toContain('源会话未动')

      const 两份 = await 读会话目录(cwd)
      expect(两份.size, '★ `/fork` 造出新的一份日志').toBe(2)
      expect(去掉派生(两份.get(源名) ?? ''), '★ 分叉是只读源：源会话一个字不改（后台派生事件除外）').toBe(去掉派生(源原文))

      // 在分叉出来的会话里说话：**落进新那份**（这是「真换了身份」而不是「重放了屏」的硬判据）
      await tui.发命令('第二句：分叉后')
      const 收尾 = await 等落盘(cwd, '第二句：分叉后', 25_000)
      expect(收尾.size, '分叉不会每轮再造一份').toBe(2)
      const 新 = [...收尾.entries()].find(([f]) => f !== 源名)
      expect(新?.[1], '★ 分叉之后这句写进新那份日志').toContain('第二句：分叉后')
      expect(新?.[1], '新那份带着源的前缀（分叉 = 前缀的忠实复制）').toContain('第一句：分叉源')
      expect(收尾.get(源名), '★ 源会话仍然一个字不改（连新那句都不该进去）').toBe(源原文)

      // 参数不是整数 ⇒ 说用法、不静默当「整个会话」（否则悄悄把用户要的语义换掉）
      await tui.发命令('/fork abc')
      await tui.waitFor((s) => s.includes('用法：/fork'), 5_000, '/fork 参数提示')
      expect((await 读会话目录(cwd)).size, '说用法时不该落任何新日志').toBe(2)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀17d：`/rewind` 把对话退回某一刻——源会话一个字不改、回执说清文件侧发生了什么', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')

      // 源会话：说两句话。每轮都等**盘上**落定再往下走——回合中 `submit` 直接返回，写命令等于没写
      // （判据为什么不能走屏，见 `等回合落盘` 的注释：本轮在「运行中那一帧采样不到」上踩了两次）。
      await tui.发命令('第一句：回退源')
      await 等回合落盘(cwd, '第一句：回退源', 25_000, tui)
      await tui.发命令('第二句：回退源')
      const 源 = await 等回合落盘(cwd, '第二句：回退源', 25_000, tui)
      expect(源.size, '开局只有一份日志').toBe(1)
      const 源名 = [...源.keys()][0]!
      const 源原文 = await 等日志静下来(cwd, 源名)
      // 锚点是**按 seq 指的**（面板上的 label 只是给眼睛看的）——目标 seq 从盘上的日志读，不猜
      const 一句 = 解析事件(源原文).find((e) => e.type === 'message/user' && e.content === '第一句：回退源')
      expect(一句, '日志里有第一句').toBeDefined()
      const 目标 = 一句!.seq!

      // ── 不带参数：开锚点选择器（「回哪一刻」用数字问不出来，得把「那一刻说了什么」摆出来）──
      await tui.发命令('/rewind')
      await tui.waitFor((s) => s.includes('回退到哪一刻') && s.includes('你说：第一句：回退源'), 20_000, '/rewind 锚点列表')
      expect(tui.screen(), '说明列答「真回退时文件侧会怎样」——这是选锚点时唯一要权衡的').toContain('文件不动')
      tui.write('\x1b') // Esc：关面板，什么都不落
      await sleep(400)
      expect((await 读会话目录(cwd)).size, '只是看一眼不该落新日志').toBe(1)

      // ── 带 seq：真回退（对话 + 文件一起去那一刻）──────────────────────────
      tui.write(`/rewind ${目标}`)
      await sleep(250)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('已回退到新会话'), 20_000, '/rewind 回执')
      expect(tui.screen(), '回退不是不可逆的：源还在').toContain('源会话未动')
      expect(tui.screen(), '★ 回执要说清回到了哪一条').toContain(`对话已回到 seq ${目标}`)
      expect(tui.screen(), '★ 文件侧的结果也是回执的一部分（「文件未动」不能被读成「回退失败」）').toContain('工作区文件')
      expect(消息区(tui.screen()), '前缀铺回屏上：第一句还在').toContain('❯ 第一句：回退源')
      expect(消息区(tui.screen()), '★ 被回退掉的那句没跟过来').not.toContain('第二句：回退源')

      const 两份 = await 读会话目录(cwd)
      expect(两份.size, '★ 回退造出一份新日志（不是原地截断源会话）').toBe(2)
      expect(去掉派生(两份.get(源名) ?? ''), '★ 回退是只读源：源会话一个字不改（后台派生事件除外）').toBe(去掉派生(源原文))
      const 新名 = [...两份.keys()].find((f) => f !== 源名)!
      const 新文 = 两份.get(新名)!
      expect(新文, '新日志带着被保留的前缀').toContain('第一句：回退源')
      expect(新文, '★ 被回退掉的那句不在新日志里').not.toContain('第二句：回退源')
      // 首行是格式头（`$daluoFormat`），身份在 `session/created` 那条上
      const 出生 = 解析事件(新文).find((e) => e.type === 'session/created')
      expect(出生?.sessionId, '新会话的身份 = 新文件名（不撞源）').toBe(新名.replace(/\.jsonl$/, ''))

      // 参数不是整数 ⇒ 说用法、不静默当「回退到某处」（猜一个 seq 会退到用户没要的地方）
      await tui.发命令('/rewind abc')
      await tui.waitFor((s) => s.includes('用法：/rewind'), 8_000, '/rewind 参数提示')
      expect((await 读会话目录(cwd)).size, '说用法时不该落任何新日志').toBe(2)

      // 回退之后这句写进**新那份**日志（这是「真换了会话」而不是「重放了屏」的硬判据）
      await tui.发命令('第三句：回退后')
      const 收尾 = await 等回合落盘(cwd, '第三句：回退后', 25_000, tui)
      expect(收尾.size, '回退不会每轮再造一份').toBe(2)
      expect(收尾.get(新名), '★ 回退之后的话写进新那份日志').toContain('第三句：回退后')
      expect(收尾.get(源名), '★ 源会话仍然一个字不改').toBe(源原文)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀17e：`/compact` 压的是「发给模型的历史」——请求体里那一段真没了，屏上与日志里都还在', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text', rec)
    // 保留窗口调小：缺省 40 条时两个回合根本折不掉任何东西（`DALUO_SESSION_KEEP_MESSAGES` 下限是 3）
    const tui = startTui(cwd, home, mock.port, { DALUO_SESSION_KEEP_MESSAGES: '3' })
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')

      // 第一轮：一段**巨长**的正文（12k 字符 ≈ 3k token ⇒ 折掉它就过得了绝对地板 2000）
      // 走真 bracketed paste（>1000 字符会折成占位符，提交时展开回原文）——逐字符打 12k 太慢。
      //
      // ★ **写这 36KB 之前必须等终端真进了 raw 模式**（本片唯一一处「加长等待治不了」的坑）：
      // ink 是「先写首帧、再跑 effect 里的 `setRawMode(true)`/`setBracketedPasteMode(true)`」，
      // 于是「banner 上屏」与「终端能收粘贴」之间**有一个窗口**；在这个窗口里往 pty 一次写 36KB，
      // 终端还停在 canonical 模式，**每个「行」超过 MAX_CANON(1024) 的部分被静默丢掉**——连
      // `\x1b[201~` 终止符一起丢，ink 的输入解析器就把这段永远挂在 `pending` 里 ⇒ 紧接着那个 Enter
      // 也被吞掉，屏上永远空白。12 核满载实测 3/3 红、空载 3/3 绿，差异全在「写的时候 raw 开没开」。
      // （原先这里是一条 `sleep(500)`：它赌的是「500ms 够子进程跑完 effect」，赌注在负载下不成立。）
      // `?2004h` 是 ink 打开 bracketed paste 的转义（与 raw 同一个 effect 里、`setRawMode` 之后），
      // 故「原始流里见到它」= 终端已经能收整段粘贴了。
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 20_000, '终端进 raw / bracketed paste 模式')
      tui.write(`\x1b[200~第一轮：${'甲'.repeat(12_000)}\x1b[201~`)
      // 提交前的同步点同样不赌时间：等折叠占位符真的上屏（同刀8 粘贴那条），再按 Enter。
      await tui.waitFor((s) => s.includes('[粘贴 #1 +1 行]'), 30_000, '折叠占位符')
      tui.write('\r')
      await 等回合落盘(cwd, '第一轮', 90_000, tui)
      // 第二轮：紧接着的一句话（让「保留最近 3 条」之外真的存在一条可折的巨长消息）
      await tui.发命令('第二轮：小问题')
      const 一份 = await 等回合落盘(cwd, '第二轮：小问题', 90_000, tui)
      expect(一份.size, '开局只有一份日志').toBe(1)
      const 名 = [...一份.keys()][0]!
      expect(tui.screen(), '跑过两轮 ⇒ 状态栏有上下文水位（这一段的读数待会儿要被作废）').toContain('ctx ')
      await 等日志静下来(cwd, 名)

      // ── `/compact` ────────────────────────────────────────────────────
      await tui.发命令('/compact')
      await tui.waitFor((s) => s.includes('正在压缩会话历史'), 10_000, '/compact 起手（要发一次摘要请求）')
      await tui.waitFor((s) => s.includes('已压缩'), 30_000, '/compact 回执')
      expect(tui.screen(), '★ 必须说清压的是「发给模型的历史」，不是你说过的话').toContain('屏上的对话与原始事件都没动')
      // ★ 屏上的对话不动（`/compact` 不是 `/clear`）。判据写「**最近那几轮**还在 + 巨长那条还在屏上」，
      // 不写「屏上能找到 `❯ 第一轮`」：刀30 起巨长行在模型里也**真占** 115 行（此前只算一行、靠 ink
      // 折完再被盒裁），吸底（刀1）于是把它的**头部**顶出了视口——那正是滚动该有的样子。
      const 压后屏 = 消息区(tui.screen())
      expect(压后屏, '★ 最近那轮还在（`/compact` 不是 `/clear`）').toContain('❯ 第二轮：小问题')
      expect(压后屏, '★ 巨长那条也还在屏上（只是随吸底滚上去了）').toContain('甲甲甲甲')
      expect(压后屏, '`/clear` 才会回到空会话的首屏卡片').not.toContain('╭─ ◆ 大罗')
      expect(tui.screen(), '摘要来自 LLM（手动压缩的价值就在这份摘要上）').toContain('LLM 生成')
      expect(tui.screen(), '★ 历史被重写了 ⇒ 上一轮量到的水位不再对应当前历史：作废它（不是拿估算顶上去）').not.toContain('ctx ')

      // ── 盘上的事实：提交了就得留痕，且**原始事件一条不动** ──────────────
      const 压后 = await 等日志静下来(cwd, 名)
      const 事件 = 解析事件(压后)
      const 摘要事件 = 事件.find((e) => e.type === 'compaction/summary') as
        { summarySource?: string; keepMessages?: number } | undefined
      expect(摘要事件, '★ 提交了就必须落 compaction/summary').toBeDefined()
      expect(摘要事件?.summarySource).toBe('llm')
      expect(摘要事件?.keepMessages, '保留窗口按会话声明（DALUO_SESSION_KEEP_MESSAGES=3）').toBe(3)
      expect(
        事件.filter((e) => e.type === 'compaction/reclaim').map((e) => (e as { committed?: boolean }).committed),
        '裁决留痕：压成没压成、为什么，都查得到',
      ).toEqual([true])
      expect(压后, '★ 压缩是 append-only 的：原始事件一条不改（改的是投影）').toContain('第二轮：小问题')

      // ── ★ 硬判据：下一轮真发出去的请求里，那 12k 字符**没了** ────────────
      // 三处各有各的事实：屏上（对话不动）、日志里（事件不动）、**请求体里**（真变了）。
      await tui.发命令('第三轮：压完了')
      await 等回合落盘(cwd, '第三轮：压完了', 90_000, tui)
      // 「这一轮落了盘」≠「这一轮的请求已到 mock」：要判请求体就得等请求体真到（见 `等请求` 的注释）。
      const 请求体 = await 等请求(rec, '第三轮：压完了', 20_000)
      const 摘要处 = 请求体.findIndex((b) => JSON.stringify(b.body.messages).includes('以上是本次会话的完整记录'))
      expect(摘要处, '★ 压缩真发了一次摘要请求（尾部那条指令；这一笔就是它花的钱）').toBeGreaterThanOrEqual(0)
      expect(JSON.stringify(请求体[摘要处]?.body.messages), '摘要请求带的是压之前的**整份**历史（摘要读的是全貌）')
        .toContain('第一轮')
      const 第三轮请求 = 请求体.slice(摘要处 + 1).find((b) => JSON.stringify(b.body.messages).includes('第三轮：压完了'))
      expect(第三轮请求, '摘要之后那一轮真发出去了').toBeDefined()
      expect(JSON.stringify(第三轮请求?.body.messages), '★ 压完之后，巨长那句不再进请求（压缩改的正是这一份）')
        .not.toContain('第一轮')
      expect(JSON.stringify(第三轮请求?.body.messages), '保留窗口里的近况还在').toContain('第二轮：小问题')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀19：`/theme` 三档面板 → 采纳写进设置 + **铺面上真的换了色** → 重启仍是那一档', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text', rec)
    const 设置 = join(home, '.config', 'daluo', 'settings.json')
    // 帧里的 ANSI 断言（`screen()` 是去过色的，故这两条走 `raw()`）：
    // 深色主题的用户标记是 green ⇒ 256 色终端下 `\x1b[32m`；浅色主题每槽都是 hex ⇒ chalk 降级成 `\x1b[38;5;N`。
    const 用户绿 = /\u001b\[32m/u
    const 分隔灰 = /\u001b\[90m/u
    const 降级色 = /\u001b\[38;5;\d+m/u
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      // 首帧会被 pty 分批交过来：等到颜色码真的进了 raw 流再断言（macOS CI 实测过取样过早）。
      await 等原始流(tui, (s) => 用户绿.test(s), 10_000, '首帧用户标记颜色')
      expect(tui.raw(), '起手是深色（没探到终端底色 ⇒ 按深色）').toMatch(用户绿)
      expect(tui.raw()).toMatch(分隔灰)

      // ── 面板三档 + 判定依据（依据要能让人自己复核，不是一句「按终端」）──────────
      await tui.发命令('/theme')
      await tui.waitFor((s) => s.includes('当前：跟随终端'), 15_000, '/theme 面板')
      for (const 名 of ['跟随终端', '深色', '浅色']) expect(tui.screen()).toContain(名)
      expect(tui.screen(), '探不到就要说出来（不假装那是「跟随终端」的结果）').toContain('没读到 COLORFGBG')

      // ── 选「浅色」（↓ 两次：ink 每个 data chunk 只解一个键，必须一写一键）────────
      tui.write('\u001b[B')
      await sleep(250)
      tui.write('\u001b[B')
      await sleep(250)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('已写进'), 20_000, '换主题回执')
      expect(消息区(tui.screen())).toContain('主题：浅色')
      expect(消息区(tui.screen())).toContain('设置里钉的是浅色')
      expect(消息区(tui.screen()), '回执要说清写去了哪个文件').toContain('.config/daluo/settings.json')

      // ★ 立即生效：**从回执那一帧起**看原始流（截长窗口会把切换前的深色帧也圈进来，
      // 而那是切换**之前**的帧——按固定字节数截尾判「还有没有绿」就是这么假红过的）
      await sleep(300)
      const 切点 = tui.raw().lastIndexOf('现在用浅色')
      expect(切点, '回执要在原始流里').toBeGreaterThan(0)
      const 末帧 = tui.raw().slice(切点)
      expect(末帧, '浅色主题下不许再出现深色的 green').not.toMatch(用户绿)
      expect(末帧, '浅色主题下不许再出现深色的 gray').not.toMatch(分隔灰)
      expect(末帧, '浅色主题每槽都是 hex ⇒ 应该是 256 色降级码').toMatch(降级色)

      // ── 盘上：偏好落在设置里（与网页端同一个键）────────────────────────────
      const 盘上 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(盘上.values?.['ui.theme'], '★ /theme 写的是设置里的 ui.theme').toBe('light')
    } finally {
      tui.kill()
      mock.close()
    }

    // ── 重启：从盘上读回来（这才是「写进设置」的意义）────────────────────────
    const 二号 = startTui(cwd, home, mock.port)
    try {
      await 二号.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '第二面板起来')
      expect(二号.raw(), '★ 重启后仍是浅色（偏好来自设置，不是进程内状态）').not.toMatch(用户绿)
      expect(二号.raw()).toMatch(降级色)
      await 二号.发命令('/theme')
      await 二号.waitFor((s) => s.includes('当前：浅色'), 15_000, '/theme 面板标出当前档')
      expect(二号.screen()).toContain('设置里钉的是浅色')

      // ── 带参数的两条路（同 `/rewind`/`/fork`：带了就不开面板）──────────────────
      二号.write('\u001b') // Esc 关面板
      await sleep(250)
      await 二号.发命令('/theme purple')
      await 二号.waitFor((s) => s.includes('用法：/theme'), 15_000, '不认识的档要说用法')
      expect(消息区(二号.screen()), '不静默落到缺省（那会把用户要的档悄悄换掉）').toContain('收到 "purple"')
      await 二号.发命令('/theme dark')
      await 二号.waitFor((s) => s.includes('主题：深色 ⇒'), 20_000, '/theme dark 直切')
      expect(消息区(二号.screen()), '带参数时**不开面板**（我就要这个，别让人再按一次 Enter）').not.toContain('过滤：')
      const 改后 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(改后.values?.['ui.theme']).toBe('dark')
    } finally {
      二号.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀24：`/vim` 两态——切档写设置、普通态真改草稿、重启仍开着', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    const { cwd, home, mock, tui } = await 起面板({}, rec)
    const 设置 = join(home, '.config', 'daluo', 'settings.json')
    try {
      // 负控：没开 vim 时状态栏里**没有**模式字样（否则下面那条「开了就在」是空判据）
      expect(输入区(tui.screen()), '起手没开 vim ⇒ 状态栏不该有模式字样').not.toContain('-- 插入 --')

      // ── 开：先写设置再换屏（两条都要验：屏上是「现在」，盘上是「下次启动」）─────────
      await tui.发命令('/vim on')
      await tui.waitFor((s) => s.includes('vim 模式：开'), 15_000, '/vim 回执')
      expect(消息区(tui.screen()), '回执要说清写去了哪个文件').toContain('.config/daluo/settings.json')
      expect(输入区(tui.screen()), '★ 开了就在状态栏看得见当前档').toContain('-- 插入 --')
      const 盘 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(盘.values?.['ui.vim'], '★ /vim 写的是设置里的 ui.vim').toBe('on')

      // ── Esc 回普通态：状态栏跟着变（「两态」在屏上的第一性事实）─────────────────
      tui.write('\x1b')
      await tui.waitFor((s) => 输入区(s).includes('-- 普通 --'), 10_000, 'Esc 回普通态')
      expect(输入区(tui.screen())).not.toContain('-- 插入 --')

      // ── 普通态空闲时 `?` 仍归壳：vim 收的是「普通态的字符命令」，这一键是壳的入口 ──
      tui.write('?')
      await tui.waitFor((s) => s.includes('键位与命令'), 10_000, '普通态 `?` 开帮助面板')
      tui.write('\x1b') // 关面板（浮层吃掉这一键 ⇒ 不该顺带退回普通态以外的东西）
      await sleep(300)
      expect(输入区(tui.screen()), 'Esc 只关面板，模式不动').toContain('-- 普通 --')

      // ── 普通态真改草稿：`i` 进插入态打字 → Esc → `0` `dw` 删掉第一个词 ────────────
      // 一写一键：use-input 对每个 data chunk 只解一次键，一口气写会解成多字符（粘贴）。
      for (const 键 of ['i', 'h', 'e', 'l', 'l', 'o', ' ', 'w', 'o', 'r', 'l', 'd']) {
        tui.write(键)
        await sleep(60)
      }
      await tui.waitFor((s) => 输入区(s).includes('hello world'), 10_000, '插入态打进去的字落到草稿')
      tui.write('\x1b')
      await tui.waitFor((s) => 输入区(s).includes('-- 普通 --'), 10_000, 'Esc 回普通态')
      tui.write('0')
      await sleep(120)
      tui.write('d')
      await sleep(120)
      tui.write('w')
      await tui.waitFor((s) => 输入区(s).includes('world') && !输入区(s).includes('hello'), 10_000, '★ 普通态 `dw` 删掉一个词')

      // ★ 硬判据：真提交出去的那份 prompt——普通态的命令字**没有**混进草稿（`dw` 不是 'world' 前面多两个字符）
      tui.write('\r')
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '普通态 Enter 也能提交')
      const bodies = (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean)
        .map((l) => JSON.parse(l) as { body: { messages: { role: string; content: string }[] } })
      const 提交原文 = bodies.flatMap((b) => b.body.messages)
        .find((m) => m.role === 'user' && m.content.includes('world'))?.content
      expect(提交原文, '★ 提交的正是 vim 编辑后的草稿').toBe('world')
    } finally {
      tui.kill()
      mock.close()
    }

    // ── 重启：模式档来自设置（不是进程内状态）──────────────────────────────
    const 二号 = startTui(cwd, home, mock.port)
    try {
      await 二号.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '第二面板起来')
      // 「标题出现」只说明壳起来了；输入区那一层可能还在下一帧（并发负载下差十几毫秒，2026-10-23
      // pre-commit 里红在这条）。要判的是「偏好生效」而不是「它在第几帧生效」⇒ 轮询，不打单帧快照。
      await 二号.waitFor((s) => 输入区(s).includes('-- 插入 --'), 20_000, '重启后输入区进入 vim 插入态（偏好来自设置）')
    } finally {
      二号.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀25：`/cost` 与 `/context` 两条读数——数与状态栏**同源**（都问会话日志），面板不留痕', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // 定价表（同刀14 那条）：金额那一行才会出现；每百万 1e6 ⇒ 「5 prompt + 5 completion」正好 $10
    // 刀92 又借这份文件当「设置穿到壳里」的证据：`compaction.reserveOutputTokens` 抬到 30k
    // ⇒ 压缩阈值必须从缺省的 95k 变成 85k（128k − 30k − 13k）。**同一份 settings.json**：定价表若生效
    // 而阈值不动，那就只能是壳里另算了一份预算（本刀要防的第二种情形）。
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(
      join(home, '.config', 'daluo', 'settings.json'),
      JSON.stringify({
        values: {
          'pricing.models': { m: { promptPerMillion: 1_000_000, completionPerMillion: 1_000_000 } },
          'compaction.reserveOutputTokens': 30_000,
        },
      }),
      'utf8',
    )
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')

      // 跑**两轮**：这样「状态栏金额」与「面板合计」才分得开——状态栏若还按老口径拿 core 那一份
      // **每一轮**的 `BudgetState.cost`，两轮之后它只会显示最后一轮的钱，与面板的会话合计对不上。
      for (const 话 of ['你好', '再来一句']) {
        tui.write(话)
        await sleep(250)
        tui.write('\r')
        await tui.waitFor((s) => s.includes('干完了。'), 30_000, `回合收尾（${话}）`)
        await sleep(400) // 等那一轮的外提示与读数都落下来（状态栏的金额段是最后写上的）
      }

      // 面板打开时状态栏让给面板提示（`status-bar.ts` 的三段互斥）⇒ 水位得**先**取下来（后面 /context 要跟它比）。
      // 金额不在这里定案：它是「问日志要」的读数，可能还停在前一轮的数上 ⇒ 见下面那条**收敛式**判据。
      const 状态栏水位 = /ctx (\d+)\//.exec(输入区(tui.screen()))?.[1]
      expect(状态栏水位, '两轮跑完，状态栏要有上下文水位段').toBeDefined()
      expect(/\$([\d.]+)/.exec(输入区(tui.screen()))?.[1], '两轮跑完，状态栏要有金额段').toBeDefined()

      // ── `/cost`：费用（按模型拆）+ 累计 token + 轮次 ──────────────────────────
      await tui.发命令('/cost')
      // 同步点必须取**面板那一行本身**：补全列表里那行 describe（「本会话花销：…」）也含这些字，
      // 光等一个词会在「菜单刚弹出、命令还没跑」的那一帧就满足（刀25 第一版就是这么假绿的）。
      await tui.waitFor((s) => /↑\d+ ↓\d+ = \d+/.test(s), 15_000, '/cost 面板填上账')
      expect(tui.screen(), '面板标题').toContain('本会话花销')
      expect(tui.screen(), '金额行（按模型明细）').toMatch(/费用 [\d.]+ USD（m [\d.]+）/)
      expect(tui.screen(), '累计 token 行').toMatch(/↑\d+ ↓\d+ = \d+/)
      expect(tui.screen(), '轮次行（有账/没账都说出来）').toMatch(/\d+ 轮/)

      // ★ 硬判据一：面板的会话合计与状态栏那个数是**同一个数**（刀25 把状态栏也改成问日志要，
      //   此前它是 core 每轮的 `BudgetState.cost` ⇒ 两轮之后两个数会不一样，是「同一个词两个值」）
      const 面板金额 = /费用 ([\d.]+) USD/.exec(tui.screen())?.[1]
      expect(面板金额, '面板要有金额').toBeDefined()

      tui.write('\x1b') // Esc 关掉（只读面板）
      await sleep(300)
      expect(消息区(tui.screen()), '只读面板**不留痕**：关掉之后消息区里没有它').not.toContain('本会话费用')

      // ★ 判据**收敛式**（2026-10-23 改写）：状态栏那笔是问日志要的，第二轮收尾之后它可能还停在前一轮的数上
      //   ——全量 check 满载时真红过（面板 20 / 状态栏 10，单跑恒绿）。单帧断言在这里比的是「谁先算完」，
      //   而「一处读数、两处显示」要的是**最终一致**：等状态栏收敛到面板合计。
      //   旧实现（状态栏只拿每轮的 `BudgetState.cost`）收敛不到 ⇒ 这条照样超时必红（变异已验证）。
      const 金额取 = (s: string): string | undefined => /\$([\d.]+)/.exec(输入区(s))?.[1]
      await tui.waitFor((s) => 金额取(s) === 面板金额, 15_000, '★ 状态栏金额收敛到面板合计（一处读数、两处显示）')
      expect(金额取(tui.screen()), '★ 状态栏的金额与面板合计一致').toBe(面板金额)

      // ── `/context`：窗口 / 上一轮实测 / 压缩保留窗口 ──────────────────────────
      await tui.发命令('/context')
      await tui.waitFor((s) => /最近 \d+ 条 \/ [\d.]+k token/.test(s), 15_000, '/context 面板填上读数')
      expect(tui.screen()).toContain('窗口')
      expect(tui.screen(), '窗口来自配置声明（缺省 128k）').toContain('128k')
      expect(tui.screen(), '压缩保留窗口与自动压缩同一份数字').toMatch(/最近 \d+ 条 \/ [\d.]+k token/)
      // 刀92：阈值与摘要来源。阈值**手算**：128k − 30k（设置里抬过的输出预留）− 13k（buffer）= 85k。
      // 这里若还印 95k，说明设置没穿到壳里（或壳自己另算了一份）——两个都是本刀要防的。
      expect(tui.screen(), '压缩阈值跟着设置里的 reserveOutputTokens 走（85k = 128k − 30k − 13k）').toContain('85k token（窗口 − 输出预留 − buffer')
      expect(tui.screen(), '摘要来源如实（没设 = LLM 摘要，P0-3）').toContain('LLM 摘要')
      // 这句话的全部用处就是「让用户去改」，所以它点名的键必须**真存在**、且一个不漏。
      // 旧版断言的是 `compaction.*`（通配）：它能过，但抄不进 `settings.json`，而且当时那句话写的是
      // 「上面四项」——实际五个键（阈值那两笔扣减是两个键）。现在拿注册表当尺子。
      const 压缩键 = 设置项们.map((x) => x.键).filter((k) => k.startsWith('compaction.'))
      expect(压缩键.length, '注册表里 compaction.* 至少这几条（判据不空转）').toBeGreaterThanOrEqual(5)
      for (const 键 of 压缩键) expect(tui.screen(), `note 要点名 ${键}`).toContain(键)
      expect(tui.screen(), '数量与注册表同源（不手写「四项」）').toContain(`那 ${压缩键.length} 个键`)

      // 静态开销的**分项**（`P1-34` 的「先量」那一步）：这条只有跑过真请求才成立——`toolsChars` 是
      // 写侧（`request-step.ts`）在真发出去的那套工具面上量的。写侧不记 ⇒ 屏上会读成「工具定义未记录」。
      expect(tui.screen(), '工具定义那块从真日志读出来了（写侧记了 toolsChars）').not.toContain('工具定义未记录')
      const 分项行 = /静态开销\s+(\d+) tok（= 压力 − 表层）· system ([\d.]+k?) 字符 \/ 工具定义 ([\d.]+k?) 字符/.exec(tui.screen())
      expect(分项行, '静态开销行的形状（tok 原数 + 两半字符数）').not.toBeNull()
      // ★ 硬判据三：分项那行的 tok 数 = 压力行的 (总量 − 表层)。两个数**分别从两行取**——两行是同一份账
      //   的两个投影，把「开销」改成另算一遍，屏上立刻对不上。
      //   **e2e 分辨不出「账上取」与「按缺省密度 4 再估一遍」**（缺省密度正好是 4，两条路径数值相同，
      //   2026-10-22 变异实测：把面板改成自估，这条 e2e 照样绿）。真正分辨那条判据在
      //   `tui-usage-panel.test.ts`——那里用不成 4 倍关系的数构造，改成自估即红。
      const 压力数 = /(\d+) tok（表层 (\d+)/.exec(tui.screen())
      expect(压力数, '压力行要先有').not.toBeNull()
      expect(Number(分项行![1]), '★ 静态开销 = 当前压力 − 表层').toBe(Number(压力数![1]) - Number(压力数![2]))
      // 工具面是这套装配里最大的一块静态开销：它的字符数不能是个摆设
      const 还原 = (s: string): number => (s.endsWith('k') ? Number(s.slice(0, -1)) * 1000 : Number(s))
      expect(还原(分项行![3]!), '工具定义字符数（真装配下有十几万字符量级）').toBeGreaterThan(1_000)

      // ★ 硬判据二：「上一轮实测」与状态栏 `ctx N/128k` 里的 N 是同一个读数（都是上一次请求返回的
      //   promptTokens）——两处口径一致，才不会让人以为屏上有两个上下文水位
      const 实测 = /上一轮实测[^\n]*?(\d+) token/.exec(tui.screen())?.[1]
      expect(实测, '面板要给「上一轮实测」').toBeDefined()
      expect(状态栏水位, '★ 面板的「上一轮实测」= 状态栏的水位分子').toBe(实测)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀26：`/export` 把这场对话转写成 Markdown 落盘——回执给路径、**绝不覆盖**既有文件', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('导出用的一句话')
      await tui.waitFor((s) => s.includes('干完了。'), 30_000, '回合收尾')
      // 收尾之后还有 `memory/extract` 那类尾巴事件会往日志里再补几条 ⇒ 等它静下来再导出，
      // 否则「文件内容 == 那一刻的日志」这条断言会随机器快慢飘（同刀17e 的教训）
      await sleep(800)

      // 相对路径按 cwd 解析（用户给路径时的直觉）；文件名由测试给，避免跟时间戳较劲
      await tui.发命令('/export 导出.md')
      await tui.waitFor((s) => s.includes('已导出本会话'), 15_000, '/export 回执')
      const 路径 = join(cwd, '导出.md')
      expect(tui.screen(), '回执里要给**绝对路径**（不然用户不知道去哪找）').toContain(路径)
      // 那一行比一屏宽 ⇒ 会折行（可能正好折在命令中间），所以判据按**词**判，不拿整串去比
      expect(tui.screen(), '回执里要说明它不是备份（字节备份走 CLI 那条）').toContain('daluo log')
      expect(tui.screen()).toContain('--export')

      // ★ 硬判据：盘上那份是**这场对话**（说过的原话 + 助手那句），不是空壳
      const 首次 = await readFile(路径, 'utf8')
      expect(首次, '你说过的原话在里面').toContain('## 你说\n\n导出用的一句话')
      expect(首次, '助手那轮也在').toContain('## 助手')
      expect(首次, '头部有会话事实（日志落点）').toContain('- 日志：`')

      // ★ 硬判据：同一条命令再来一次 ⇒ **拒绝 + 那个文件一字不改**（覆盖别人的文件不可逆）
      await tui.发命令('/export 导出.md')
      await tui.waitFor((s) => s.includes('已经存在'), 15_000, '重复导出被拒')
      expect(await readFile(路径, 'utf8'), '★ 没覆盖').toBe(首次)

      // 省略路径 ⇒ 缺省落点 `.daluo/exports/`（不往用户的仓库根目录扔文件）
      await tui.发命令('/export')
      // 同步点**不能**等 `.daluo/exports/` 这几个字：命令表那一行的 describe 里就有它，
      // 补全列表一弹出来就满足（刀25 在那儿踩过一次假绿）。等**第二条回执**（第一条在上一轮里）。
      await tui.waitFor((s) => (s.match(/已导出本会话/g) ?? []).length >= 2, 15_000, '缺省落点那条回执')
      const 导出目录 = join(cwd, '.daluo', 'exports')
      expect(existsSync(导出目录), '缺省落点是 .daluo/exports/').toBe(true)
      const 缺省文件 = (await readdir(导出目录)).filter((f) => f.endsWith('.md'))
      expect(缺省文件.length, '缺省落点里那份也在').toBe(1)
      expect(await readFile(join(导出目录, 缺省文件[0]!), 'utf8'), '一样是这场对话').toContain('导出用的一句话')

      // ★ 硬判据：**日志读不动时也要出声**（放在最后：这一步故意把日志弄坏）
      // 读侧是 fail loud（`replayFile` 的损坏策略，见 `corruption-policy.ts`）——异常得被装配方兜住
      // 并说一句原因，否则面板那句 `void … .then(…)` 就把它吞了 = 「按了没反应」（本仓禁止的失败静默）。
      // **坏行不能落在末行**：末行残行是**容忍态**（当残尾如实报告、照样导出，那是另一条路）；
      // 只有「中间坏了」才是 fail loud 那一态，所以坏行后面再补一条完整行。
      const 日志们 = [...(await 读会话目录(cwd)).keys()]
      expect(日志们.length, '这一场就一份会话日志').toBe(1)
      const 坏日志 = join(cwd, '.daluo', 'sessions', 日志们[0]!)
      await writeFile(坏日志, `${await readFile(坏日志, 'utf8')}这一行不是 JSON\n{"seq":99999,"type":"session/created"}\n`, 'utf8')
      await tui.发命令('/export 坏.md')
      await tui.waitFor((s) => s.includes('日志读不动'), 15_000, '损坏日志要出声')
      expect(existsSync(join(cwd, '坏.md')), '★ 读不动就不许落半份文件').toBe(false)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  it('★ 刀8：Ctrl+C 语义——回合中第一次**不退出**（中断），第二次退出', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `hang`：接了连接永不应答 ⇒ 回合被钉在「运行中」，量到的就是中断本身
    const mock = await startMock('hang')
    const tui = startTui(cwd, home, mock.port, { DALUO_LLM_TIMEOUT_MS: '600000' })
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('慢慢想')
      await tui.waitFor((s) => s.includes('运行中'), 10_000, '进入运行中')

      tui.write('\x03')
      // 「已中断」现在**留到下一轮**（刀62 顺带）：只写在收尾那几帧里等于看不见——中断到回合收尾常只隔
      // 几毫秒，React 一合并就再也画不出来（全量负载下这条真红过两次）。★ 判别式放在等之后：
      // **还活着**才说明控制器交回来了。
      await tui.waitFor((s) => s.includes('已中断'), 15_000, '状态栏出现已中断')
      expect(tui.exitCode(), '回合中第一次 Ctrl+C 应当中断而不是退出').toBe(null)

      tui.write('\x03')
      await tui.waitFor(() => tui.exitCode() !== null, 10_000, '第二次 Ctrl+C 退出')
      expect(tui.exitCode()).toBe(0)
      expect(tui.raw(), 'alt screen 要干净恢复').toContain('\x1b[?1049l')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀20：终端标题 / OSC 9;4 进度——起手摆标题、跑起来转圈、跑完清掉、退出交还；**短回合不响**', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    // `TERM_PROGRAM=iTerm.app`：这一条终端**认得**通知协议——于是「短回合不响」才是有意义的负控
    // （不认得的那种终端本来就永远不响，测不出阈值这条闸）。
    const { mock, tui } = await 起面板({ TERM_PROGRAM: 'iTerm.app' }, rec)
    // 外提示都是零宽 OSC，`screen()` 去色去不掉它们，只有累积原始流里能看到「写没写出去」
    const 设标题 = (名: string): string => `\x1b]0;${名}\x07`
    const 转圈中 = '\x1b]9;4;3;\x07'
    const 进度清 = '\x1b]9;4;0;\x07'
    try {
      expect(tui.raw(), '起手就把标题摆上（tab 上看得见开的是 daluo）').toContain(设标题('daluo'))

      await tui.发命令('干活')
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '回合收尾')
      // 收尾的外提示是在 `run` 的 finally 里写的，而正文**先**上屏 ⇒ 再等一拍「状态栏回空闲」，
      // 否则拿正文当同步点就是在跟收尾赛跑（同下面慢回合那条判据的坑）
      await tui.waitFor((s) => !s.includes('运行中'), 15_000, '收尾（状态栏回空闲）')

      // 进度：跑起来是不确定态（我们不知道还剩几轮，画假进度条不如转圈），跑完是**清除**
      expect(tui.raw(), '回合中要让 tab 转起来').toContain(转圈中)
      expect(tui.raw(), '跑完要把那格清掉（tab 该回到常态）').toContain(进度清)
      expect(tui.raw(), '★ 短回合（<10s）不响：用户根本没走开').not.toContain('\x1b]9;\n\n')

      // 起名之后标题跟着名字走（不然 tab 上一直挂着旧名字）
      await tui.发命令('/rename 修登录')
      await tui.waitFor((s) => s.includes('已把本会话命名为'), 15_000, '改名回执')
      expect(tui.raw()).toContain(设标题('daluo · 修登录'))

      // 退出要把外提示**交还**（清标题 + 清进度）——不该把 `daluo` 留在别人的标签页上
      await tui.发命令('/exit')
      await tui.waitFor(() => tui.exitCode() !== null, 15_000, '退出')
      expect(tui.raw(), '退出清标题').toContain('\x1b]0;\x07')
      expect(tui.raw(), '退出清进度').toContain(进度清)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀20：慢回合（真拖过阈值）跑完**真的响**——iTerm2 通知带抬头与用时', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    // `slow`：整段回答按住 10.6s 再发 ⇒ 这一轮越过 10s 阈值（阈值是产品里的常量，不给旋钮）
    const mock = await startMock('slow', rec, undefined, { MOCK_LLM_DELAY_MS: '10600' })
    const cwd = await tempDir()
    const home = await tempDir()
    const tui = startTui(cwd, home, mock.port, {
      TERM_PROGRAM: 'iTerm.app', DALUO_LLM_TIMEOUT_MS: '600000',
    })
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await tui.发命令('慢慢想')
      await tui.waitFor((s) => s.includes('干完了。'), 60_000, '慢回合的正文到了')
      // ★ 同步点必须是「这一轮**收尾**」而不是「正文到了」：正文先上屏，收尾的外提示在 `run` 的
      // finally 里才写——拿正文当同步点就是在跟收尾赛跑（本刀头一次跑就是这么读早了，判成「没响」）。
      await tui.waitFor((s) => !s.includes('运行中'), 30_000, '收尾（状态栏回空闲）')
      // pty（与真终端）的 OPOST/ONLCR 会把我们写出去的 `\n` 变成 `\r\n` ⇒ 判据要容得下那个 `\r`，
      // 拿裸 `\x1b]9;\n\n` 去 `lastIndexOf` 在真终端里同样找不到（那是**测试**写错，不是产品没响）
      const 起 = tui.raw().search(/\x1b\]9;\r?\n\r?\n/u)
      expect(起, 'iTerm2 那条通知（`OSC 9 ;` + 换行抬头）').toBeGreaterThan(-1)
      const 通知 = tui.raw().slice(起)
      expect(通知, '抬头是本会话的名字').toContain('daluo')
      expect(通知, '正文说清「跑完了」与用时').toMatch(/这一轮跑完了（用了 1\d 秒）/)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀21：`!` 整行走本机 shell——屏上有输出与回执，但**不进对话上下文**、日志里也没它的痕', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    const { cwd, mock, tui } = await 起面板({}, rec)
    /**
     * 记录里的**对话请求**正文（拼在一起比对）。
     *
     * 为什么不能数「全部请求」：`!` 走的是**同一道门**，而 bash 是 guardian 的高风险工具
     * （`guardian.ts` 的 edit/write/bash/multiedit 名单）⇒ 它一定会过一次**单发** LLM 审查
     * （与模型自己调 bash 一模一样）。那次审查看不见会话历史、也不回写任何东西，它**不是**对话回合。
     * 于是判据把两者分开：审查那几次挑出去，剩下的才是「模型看到的上下文」。
     */
    const 对话请求 = async (): Promise<string> => {
      const 行 = (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean)
      return 行
        .map((l) => JSON.stringify((JSON.parse(l) as { body: unknown }).body))
        // 两类**不是对话回合**的单发请求要挑出去：① guardian 的安全审查（`!` 走同一道门，必然过一次）；
        // ② 后台**记忆提取**（`memory/extract` 是异步尾巴，会在「一轮结束后」随时落进来——
        //    2026-10-23 全量时这条判据就是被它顶红的：snapshot 之后尾巴才到，`toBe` 当场不等）。
        .filter((b) => !b.includes('你是安全审查器') && !b.includes('你是记忆提取器'))
        .join('\n')
    }
    const 请求数 = async (): Promise<number> => (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).length
    try {
      await tui.发命令('!echo SHELLOK777')
      // 同步点：回执（`finishAssistant` 之后才落）——它出现即「这条命令跑完了」
      await tui.waitFor((s) => 消息区(s).includes('本机命令跑完了'), 20_000, '`!` 的回执')
      const 帧 = tui.screen()
      expect(消息区(帧), '用户敲的那一行留在屏上（含 `!` 前缀）').toContain('❯ !echo SHELLOK777')
      expect(消息区(帧), '命令输出在工具卡正文里').toContain('SHELLOK777')
      expect(消息区(帧), '★ 回执必须说清「模型看不到」——这是本刀的诚实底线').toContain('模型看不到')
      expect(await 对话请求(), '`!` 本身**一个对话回合都不该发**').toBe('')
      // 「同一道门」的证据（也是有意如此）：命令文本过了 guardian 那次单发审查
      expect(await 请求数(), '★ bash 是 guardian 的高风险工具 ⇒ `!` 与模型自己调 bash 走同一条审查').toBeGreaterThan(0)

      // ★ 硬判据：再真跑一轮，看**发给模型的上下文**里有没有上一轮 `!` 的输入与输出。
      // （屏上有、模型看不到，正是这一刀最容易搞错的地方——所以判据直接盯请求体，不盯屏。）
      // `P1-f` 起自动记忆提取**先判有没有学习证据**（没有就不发提取调用）⇒ 这里用「记住：」给一条
      // 纠错/偏好线索，让本场景仍覆盖「派生的记忆提取请求不许混进对话上下文」这条过滤判据。
      await tui.发命令('记住：干活')
      await tui.waitFor((s) => s.includes('干完了。'), 25_000, '一轮回复')
      const 对话 = await 对话请求()
      expect(对话.length, '这一轮才该有对话请求').toBeGreaterThan(0)
      expect(对话, '`!` 的输入与输出都不许进对话上下文').not.toContain('SHELLOK777')
      const 日志 = [...(await 读会话目录(cwd)).values()].join('\n')
      expect(日志, '会话日志里没有这条命令的痕（`tool-call` 只存在于 assistant 消息里）').not.toContain('SHELLOK777')

      // 只敲 `!`：只回用法，**什么都不跑**（空命令交给 shell 只会再吐一次提示符）
      const 一轮之后 = await 对话请求()
      await tui.发命令('!')
      await tui.waitFor((s) => 消息区(s).includes('用法：`!<命令>`'), 10_000, '空命令的用法提示')
      // 判据前先证「这条过滤是**有效**的」：本场景里记忆提取（异步尾巴）确实发过，
      // 而 `对话请求()` 里不许有它 —— 否则下面那条 `toBe` 会看运气的脸色
      // （2026-10-23 全量时就是这么飘的：尾巴落在快照前还是后，决定它红不红）。
      expect(await 请求数(), '本场景至少有三发：guardian 审查 + 一轮对话 + 记忆提取（有学习证据才发）').toBeGreaterThanOrEqual(3)
      expect(await 对话请求(), '派生请求（记忆提取）不许混进「对话上下文」这条判据').not.toContain('你是记忆提取器')
      expect(await 对话请求(), '空命令同样不进对话（对话请求一动不动）').toBe(一轮之后)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀22：`Ctrl+G` 真起编辑器改草稿（交接完屏还回得来）、`Ctrl+S` 与暂存槽对调', async () => {
    /**
     * 「编辑器」= 一个 node 脚本（**真起进程、真走临时文件**）：草稿以 `不改` 开头就不动，否则盖成一句固定正文。
     * 为什么不真起 vim：本用例要判的是「**交接之后还回得来**」与端到端接线，不是 vim 本身；
     * 一份行为确定的脚本才能把「改了 / 没改」两条路都判到（终端交接那一半是 ink `suspendTerminal` 的事）。
     */
    const 家 = await tempDir()
    const 编辑器 = join(家, 'ed.mjs')
    await writeFile(
      编辑器,
      [
        "import { readFileSync, writeFileSync } from 'node:fs'",
        'const 文件 = process.argv[2]',
        'const 原文 = readFileSync(文件, \'utf8\')',
        "writeFileSync(文件, 原文.startsWith('不改') ? 原文 : '外部编辑器写的草稿')",
      ].join('\n'),
      'utf8',
    )
    const { cwd, mock, tui } = await 起面板({ EDITOR: `"${process.execPath}" "${编辑器}"` })
    try {
      tui.write('编辑器前的草稿')
      await sleep(200)
      tui.write('\x07') // Ctrl+G（0x07：老终端里是 BEL，raw mode 下就是一个普通控制字符）
      await tui.waitFor((s) => 消息区(s).includes('外部编辑器改写完了'), 30_000, 'Ctrl+G 的回执')
      const 首帧 = 输入区(tui.screen())
      expect(首帧, '输入区换成编辑器里那份正文').toContain('外部编辑器写的草稿')
      expect(首帧, '是**替换**不是追加：原来那份不在输入区了').not.toContain('编辑器前的草稿')
      expect(消息区(tui.screen()), '回执点明还能撤回去').toContain('Ctrl+Z')
      // ★ 交接的证据（字节级）：先**退出**备用屏把终端让给子进程，随后又**回来**（起手那次早于这一对）
      const 流 = tui.raw()
      expect(流, '真的退出过备用屏（`1049l`）').toContain('\x1b[?1049l')
      expect(
        流.slice(流.lastIndexOf('\x1b[?1049l')).includes('\x1b[?1049h'),
        '★ 交接完又回到备用屏——不能把用户扔在主屏上（坐标/滚动全乱）',
      ).toBe(true)
      // ★ 刀49：让位期间**鼠标上报要摘掉**。开着它进编辑器，那边的点击/拖选全变成转义序列打进缓冲区
      //（用户看到的是「vim 里一按鼠标就蹦出 `[<0;12;5M`」）。交接前后各写一次，判「退出之后的那一段里又开了」。
      // 判「顺序」而不是「某一段里有没有」：关上报发生在**退出备用屏之前**（那时编辑器还没起来），
      // 子进程跑的整段时间里终端是干净的；回来（`1049h`）之后再开一次。
      const 关 = 流.lastIndexOf('\x1b[?1006l')
      const 回 = 流.lastIndexOf('\x1b[?1049h')
      expect(关, '★ 交接时摘掉了鼠标上报（否则编辑器里一按鼠标就蹦出 `[<0;12;5M`）').toBeGreaterThan(-1)
      expect(关 < 回, '摘掉发生在**退出备用屏之前**（编辑器起来时终端已经干净）').toBe(true)
      expect(流.slice(回), '★ 回来后重新打开（否则滚轮从此失效）').toContain('\x1b[?1006h')

      // 编辑器里没改那份：一条命令一个回执，草稿一个字不动
      tui.write('\x15') // Ctrl+U：清掉输入区
      await sleep(150)
      tui.write('不改这个')
      await sleep(200)
      tui.write('\x07')
      await tui.waitFor((s) => 消息区(s).includes('编辑器里没改动'), 30_000, '「没改动」的回执')
      expect(输入区(tui.screen()), '没改 ⇒ 草稿一个字不动').toContain('不改这个')

      // Ctrl+S：收进暂存槽（输入区空出来）→ 再按一次取回
      tui.write('\x13') // Ctrl+S（0x13）
      await tui.waitFor((s) => 消息区(s).includes('草稿已暂存'), 15_000, '暂存的回执')
      expect(输入区(tui.screen()), '暂存之后输入区该空出来（那条草稿搬进槽里了）').not.toContain('不改这个')
      tui.write('\x13')
      await tui.waitFor((s) => 消息区(s).includes('取回暂存的草稿'), 15_000, '取回的回执')
      expect(输入区(tui.screen()), '取回来还是它').toContain('不改这个')
      // 暂存是**这次进程内**的事（不落盘、不进会话日志）：会话目录里不该有它的痕
      const 日志 = [...(await 读会话目录(cwd)).values()].join('\n')
      expect(日志, '暂存的草稿不进会话日志').not.toContain('不改这个')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * 刀23 的**钉底**判据（版式收口）。
   *
   * 为什么这条要在真 pty 里判、且要**按行号**判（而不是像别处那样 contains 一段文字）：刀23 之前
   * 的实帧是「空会话时整块塌到屏幕顶部」——表头 / 通栏线 / 输入区 / 状态栏**都还在**，只是**位置**错
   * 了。任何「这一行文字在不在」的判据都对此免疫，只有行号能判。终端是 34 行（`startTui` 的缺省），
   * 于是三条位置断言：①整帧正好 34 行；②输入行在倒数第二行、状态栏在最后一行；
   * ③输入区上面那两行是「空行 + 通栏分隔线」（第 31、32 行）。
   */
  it('★ 刀23：整页行数 = 终端行数，输入区与状态栏钉在最后两行（空会话也不塌）', async () => {
    const { mock, tui } = await 起面板({})
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await sleep(400)
      // 逐行看要**剥掉所有 CSI**（不止 SGR）：ink 的帧里混着光标定位（`\x1b[3;1H` 之类）与
      // 备用屏开关（`\x1b[?1049h`），只剥 SGR 会把这些字节当成正文留在行里。
      const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
      // 取**第一帧**（不是末帧）：ink 的增量写只会重画**变了的行**，只有「起手那一帧」是整屏 34 行
      // 全量写下来的（帧边界 = ink 的 `\x1b[?2026h` … `\x1b[?2026l`，同 `末帧` 的口径）。
      const 全 = tui.raw()
      const 首 = 全.indexOf('\x1b[?2026h')
      const 止 = 全.indexOf('\x1b[?2026l', 首)
      expect(首, '找得到起手那一帧的收尾标记（找不到就说明帧口径变了）').toBeGreaterThanOrEqual(0)
      const 行 = 剥(全.slice(首, 止)).split('\n').map((l) => l.replace(/\r$/, ''))
      // pty 会把 `\n` 变成 `\r\n`；ink 每帧写完不留尾换行 ⇒ 末尾那个空元素不算一行
      while (行.length > 0 && (行[行.length - 1] ?? '') === '') 行.pop()
      expect(行.length, '★ 整帧正好占满终端（34 行）——多一行会把表头挤出屏幕，少一行则底部留白').toBe(34)
      expect(行[33], '状态栏在最末一行').toContain('空闲')
      expect(行[32], '输入行在倒数第二行（刀48 起输入区用 `›`，历史才用 `❯`）').toContain('›')
      expect(行[31], '输入区上方那条通栏分隔线').toMatch(/^\s*─{20,}\s*$/)
      expect(行[30], '分隔线上方留一行空（输入区不贴着消息区）').toMatch(/^\s*$/) // 行里还带着页边距那两格
      expect(行[0], '表头仍在第一行（钉底不该把上面的东西顶掉）').toContain('daluo TUI ·')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * 刀27 的判据：**空会话首屏要有内容，且内容贴着输入区**（下沿对齐）。
   *
   * 与刀23 那条一样必须按行号判：「提示在不在屏上」这句话 contains 就能答，而这一刀修的是**位置**——
   * 34 行终端里消息区是 `行[2..29]`（表头 + 分隔线在上面，空行 + 输入区分隔线 + 输入行 + 状态栏在下面），
   * 于是「提示占住最后两行、上面留白」这件事只有行号说得清。三处：
   * ① 空会话：起手提示在 `行[28] 行[29]`（消息区**下沿**），`行[27]` 是空的；
   * ② 说过一句之后：最新那句仍在 `行[29]`（内容从下沿往上长），而提示已经被顶掉；
   * ③ `/help` 面板是**文档**：吸顶（第一行就在 `行[2]`，空白补在下面）——与消息区方向相反是有意的。
   */
  it('★ 刀27：空会话摆起手提示、消息区内容下沿对齐（`/help` 仍吸顶）', async () => {
    const { mock, tui } = await 起面板({})
    try {
      await sleep(400)
      const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
      /**
       * 末帧逐行（已收尾的那一帧）。
       *
       * 与刀23 那条**故意用第一帧**不同：这条要判「说过一句之后」的位置，那时第一帧早就不是屏上的东西了。
       * 代价是 ink 只重画**变了的行**⇒ 不保证 34 行全在，所以位置一律**相对分隔线**算，不写死绝对行号。
       */
      const 帧 = (): string[] => {
        const 全 = tui.raw()
        const 止 = 全.lastIndexOf('\x1b[?2026l')
        const 首 = 止 < 0 ? -1 : 全.lastIndexOf('\x1b[?2026h', 止)
        return 剥(首 < 0 ? 全 : 全.slice(首, 止)).split('\n').map((l) => l.replace(/\r$/, ''))
      }
      const 分隔线 = (l: string | undefined): boolean => /^\s*─{20,}\s*$/.test(l ?? '')
      /** 消息区**末行**的**下标**（输入区那条分隔线往上数两行，中间那行是留白）——相对锚点，不写死行号。 */
      const 末行下标 = (行: string[]): number => {
        for (let i = 行.length - 1; i >= 0; i--) if (分隔线(行[i])) return i - 2
        return -1
      }
      /** 消息区**首行**（表头那条分隔线往下一行）。 */
      const 首行 = (行: string[]): string => {
        for (let i = 0; i < 行.length; i++) if (分隔线(行[i])) return 行[i + 1] ?? ''
        return ''
      }

      // ── ① 空会话：横幅 + 入口清单**居中偏上**（刀48；刀27 时它贴在消息区下沿）──────────
      const 首屏 = 帧()
      expect(首屏.length, '整帧照旧占满 34 行').toBe(34)
      const 区首 = 首屏.findIndex(分隔线) + 1
      const 区末 = 末行下标(首屏)
      const 区 = 首屏.slice(区首, 区末 + 1)
      const 有字 = 区.map((l, i) => (l.trim() === '' ? -1 : i)).filter((i) => i >= 0)
      const 首字 = 有字[0]!
      const 末字 = 有字[有字.length - 1]!
      // 刀54：空会话是一张**贴顶的入口卡片**，不是刀48 那三行浮在空屏上的字
      expect(区[首字], '★ 卡片顶边是消息区第一条内容（`╭─ ◆ 大罗 daluo …`）').toMatch(/^\s*╭─ ◆ 大罗 daluo/)
      const 引导 = 区.slice(首字, 末字 + 1).join('\n')
      expect(引导, '入口清单在卡片里').toContain('/model')
      expect(引导, '★ 卡片有底边（一屏「完整的块」，不是几条字浮着）').toMatch(/╰─+╯/)
      expect(引导, '六段入口都在').toMatch(/开始[\s\S]*文件[\s\S]*模型/u)
      expect(引导, '「试试」那两行示例').toContain('解释这个仓库的架构')
      // 刀54 的取舍：**贴顶**（表头下留一行）。刀48 是「居中偏上」，卡片撑满宽之后
      // 上留白反而读成「上面空一片」——用户实机截图圈的就是那两块（spec/tui.md 刀54）。
      expect(首字, '★ 贴顶：上方只留一口气').toBeLessThanOrEqual(1)
      const 下留白 = 区.length - 1 - 末字
      expect(下留白, '★ 也不贴底（下面留呼吸，不是把内容钉在输入区上）').toBeGreaterThan(4)
      expect(引导, '入口清单是真入口').toContain('@')
      expect(引导, '键位也在').toContain('Ctrl+J')

      // ── ② 说过一句之后：提示让位、新内容仍在下沿 ────────────────────────────
      await tui.发命令('第一句')
      await tui.waitFor((s) => s.includes('干完了。'), 30_000, '回合收尾')
      await sleep(400)
      const 一轮 = 帧()
      const 尾2 = 末行下标(一轮)
      expect(一轮[尾2], '★ 最新那句在消息区最后一行（内容从下沿往上长）').toContain('干完了')
      expect(一轮[尾2 - 1], '再往上留一行空隙').toMatch(/^\s*$/)
      expect(一轮[尾2 - 2], '你说的那句就在它上面').toContain('第一句')
      expect(消息区(tui.screen()), '卡片已经被顶掉了（它不是占位层，是空会话的内容）').not.toContain('╭─ ◆ 大罗')

      // ── ③ `/help` 面板仍吸顶（与消息区方向相反） ───────────────────────────
      tui.write('?')
      await tui.waitFor((s) => s.includes('键位'), 15_000, '帮助面板')
      await sleep(300)
      const 帮助 = 帧()
      expect(首行(帮助), '面板第一行就在消息区顶端（吸顶；下沿对齐那条只归消息区）').not.toMatch(/^\s*$|─{20,}/)
      expect(帮助.join('\n'), '面板是读文档：头几行就是键位表开头，不是被顶到底下去').toContain('键位')
      // 面板「空白补在下面」那条**不在这里判**：键位表比消息区长（缺 = 0，没有补白可看），
      // 方向由单测钉（`tui-layout.test.ts` 的「下沿对齐」里那两行 `甲`/`乙` 的短面板）。
      tui.write('\x1b')
      await sleep(300)

      // ── ④ `/clear` 之后回到空会话：横幅与提示**回来**（不是首屏一次性画上去的） ──────
      await tui.发命令('/clear')
      await tui.waitFor((s) => 消息区(s).includes('╭─ ◆ 大罗'), 15_000, '清屏后卡片回来')
      const 清后 = 帧()
      const 清区 = 清后.slice(清后.findIndex(分隔线) + 1, 末行下标(清后) + 1)
      expect(清区.join('\n'), '回来之后是**完整一张卡片**（顶边 + 底边）').toMatch(/╭─ ◆ 大罗[\s\S]*╰─+╯/)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * 刀44：46 列下起手提示**换短档**，而不是把长句折出一条两字残行。
   *
   * 旧实况（真帧）：`· 说一句话就开始（Enter 提交，Ctrl+J 换` + `行）`——末行只剩两个字孤悬，
   * 而且下一句同理会折成 `· ? 键位与命令 · @ 提文件 · ! 跑本机命令 ·` + `/model 换模型`。
   * 判据落在「屏上不许出现 `行）` 孤行」与「短档那两句各占一整行」两处。
   */
  /**
   * ★ 刀55：110 列下首屏是**大字卡片**——左边品牌图形、右边六段两栏，底下落款。
   *
   * 为什么这条必须真起 pty（单测已经判过 `welcomeLines` 的拼装）：这里判的是**接线**——
   * 图形/落款要真出现在 ink 画出来那一帧里，于是「壳有没有把 `<模型> · <路径> · v<版本>`
   * 传进 `bodyLines`」「`lineColor` 有没有把星点那两行染成强调色」才被验到。单测把 `身份` 直接
   * 喂给 `welcomeLines`，永远绿——哪怕 `app.ts` 一个字都没传。
   */
  it('★ 刀55：110 列首屏有大字图形与落款（模型 · 路径 · 版本），边框逐行对齐', async () => {
    const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await sleep(600)
      const 原始 = await tui.整屏()
      const 行 = 剥(原始).split('\n').map((l) => l.trimEnd())
      const 文 = 行.join('\n')
      expect(文, '★ 图形画出来了（层天三层 + 顶上一点星）').toContain('╭───────╮')
      // 六段**逐段**判（两栏是把两组并到同一行：屏上的文本顺序是 开始/会话、文件/浏览、模型/其它，
      // 写成一个 `开始[\s\S]*模型[\s\S]*会话` 的式子会假红——刀54 那一批踩过一次）
      for (const 段 of ['开始', '文件', '模型', '会话', '浏览', '其它']) expect(文, `六段都在：${段}`).toContain(段)
      // 落款 = 底边之上最后一条内容行：模型（env 里的 `m`）+ 短路径 + 版本号
      const 框行 = 行.filter((l) => /^\s*[╭│╰]/.test(l))
      // 落款 = **`│` 行里**最后一条有内容的（上下边框不是内容行）
      const 内容行 = 行.filter((l) => /^\s*│/.test(l) && l.replaceAll('│', '').trim() !== '')
      const 落款 = 内容行.at(-1)!
      expect(落款, '★ 落款带模型名').toMatch(/\bm\b/)
      expect(落款, '★ 落款带短路径（`…/<尾两段>` 或原路径）').toContain('/')
      expect(落款, '★ 落款带版本号（`version.ts` 读的是本包 package.json）').toMatch(/· v\d+\.\d+\.\d+/)
      // 图形那 6 行里有星点 ⇒ `lineColor` 把整行染成强调色（深色主题的「强调」是 `cyan` ⇒ `\x1b[36m`）。
      // 不染色时整块只是几根灰线（判据与刀19 的「用户绿」同一手法：看原始字节，不看剥色后的文本）
      const 星行 = 原始.split('\n').find((l) => l.includes('✦'))!
      expect(星行, '★ 星点那行走强调色').toMatch(/\u001b\[36m/u)
      // 边框逐行等宽（图形是半角画的，中文正文两列——只要有一格错位这里就红）
      const 宽度们 = new Set(框行.map((l) => displayWidth(l.trimEnd())))
      expect([...宽度们], `卡片每行同宽，实际 ${[...宽度们].join(',')}`).toHaveLength(1)
      // 撑满：卡片顶边与**通栏分隔线**同宽（分隔线就是 `divider(内容宽)`，不写魔数）
      const 分隔 = 行.find((l) => /^\s*─{20,}$/u.test(l))!
      expect(displayWidth(框行[0]!), '★ 卡片撑满内容宽（与通栏分隔线同宽）').toBe(displayWidth(分隔))
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀44/54：46 列下首屏是单栏卡片（六段各一行、边框对齐、不折出残行）', async () => {
    const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 24, 46)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await sleep(600)
      const 行 = 剥(await tui.整屏()).split('\n').map((l) => l.trimEnd())
      const 文 = 行.join('\n')
      // 刀54：46 列走**单栏卡片**（两栏要约 86 列才摆得开）——六段各一行，示例换成短档
      expect(文, '★ 卡片顶边在（窄档用短标题）').toContain('╭─ ◆ 大罗 daluo ')
      expect(文, '短标题不写「终端里的 coding agent」（会折）').not.toContain('终端里的 coding agent')
      for (const 段 of ['开始', '文件', '模型', '会话', '浏览', '其它']) expect(文, `六段都在：${段}`).toContain(段)
      expect(文, '★ 示例句收成短档（长句放不下就不放，不折）').toContain('解释这个仓库的架构')
      expect(行.some((l) => l.trim().endsWith('行）')), '★ 不许再有「行）」孤悬一行').toBe(false)
      // 边框必须对齐：所有以 `╭`/`│`/`╰` 开头的行等宽（宽度按 `displayWidth` 拼，中文两列）
      const 框行 = 行.filter((l) => /^\s*[╭│╰]/.test(l))
      const 宽度们 = new Set(框行.map((l) => displayWidth(l.trimEnd())))
      expect(框行.length, '卡片确实画出来了（顶点至少十行）').toBeGreaterThan(8)
      expect([...宽度们], `边框行宽度要一致，实际 ${[...宽度们].join(',')}`).toHaveLength(1)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * 刀29 的判据：**窄终端（80 列）下版式依然成立**。
   *
   * 为什么单开一条：刀1–刀28 的实帧全是在 110–140 列下量的，而 80 列才是最常见的终端宽度——
   * 三处缺陷都只在窄下去之后才出现（本轮用临时脚手架 dump 60/80/110/140 列的真帧读出来的）：
   * ① 补全候选表的说明折了行，**续行比条目还浅**（条目缩进 2、续行回到 0）⇒ 6 条候选占 13 行、
   *    看着像凭空多出来几条命令，而 `app.ts` 的 `height` 按「一项一行」算 ⇒ 消息区被顶出屏幕；
   * ② 帮助面板的续行同样外凸，还把 `rewind` 从词中间劈成 `/re` + `wind`；
   * ③ 状态栏那行「下面还有 N 行」按**行数**算，而折行发生在渲染层 ⇒ 数字与屏上对不上、滚不到末尾。
   * 判据一律**按行读**（不是 `contains`）：折行的毛病是「多出几行」「缩进浅了一格」，只有行号看得见。
   */
  it('★ 刀29：80 列下候选表一行一条、帮助续行不外凸、翻页行数与屏上一致', async () => {
    const { mock, tui } = await 起面板({}, undefined, 34, 80)
    try {
      await sleep(400)
      /** **整屏**逐行（34 行都在）：剥 CSI 后按 `\n` 切——判行号/行数必须用整帧，见 `Tui.整屏`。 */
      const 帧 = async (): Promise<string[]> => {
        const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
        const 行 = 剥(await tui.整屏()).split('\n').map((l) => l.replace(/\r$/, ''))
        while (行.length > 0 && (行[行.length - 1] ?? '') === '') 行.pop()
        return 行
      }
      const 分隔线 = (l: string | undefined): boolean => /^\s*─{20,}\s*$/.test(l ?? '')
      /** 版心左边那几格：页边距 2 列 + 这一行自己的缩进档位（0 / 2 / 4）——所以屏上的缩进是 2/4/6。 */
      const 缩进 = (l: string): number => l.length - l.trimStart().length
      /**
       * 候选表那几行（`[菜单首行, 菜单末行]`）：锚点从**屏幕下沿**往上数——状态栏 / 输入行 / 分隔线 / 空行
       * 四行是固定的（刀23 的钉底），再往上就是 `menuRows` 行菜单。**不写死绝对行号**：
       * 「菜单从哪里开始」正是这一刀要判的东西，写死就变成自证了。
       */
      const 候选块 = (行: string[], 条数: number): string[] => {
        const 末 = 行.length - 1
        expect(行[末], '状态栏在最末一行').toContain('空闲')
        expect(行[末 - 1], '输入行在倒数第二行（刀48 起输入区用 `›`）').toContain('›')
        expect(分隔线(行[末 - 2]), '输入区上方那条通栏线').toBe(true)
        expect(行[末 - 3], '分隔线上方留一行空').toMatch(/^\s*$/)
        return 行.slice(末 - 3 - 条数, 末 - 3)
      }
      /** 候选行必须**以 `/` 起头**（trim 后）：折行会插进一行不以 `/` 起头的续行——那正是本条的判据。 */
      const 每条独立 = (块: readonly string[]): void => {
        for (const l of 块) {
          expect(l.trimStart(), `这一行不是一条候选（是折出来的续行？）：${JSON.stringify(l)}`).toMatch(/^(▸ )?\//)
        }
      }

      // ── ① 补全表：12 条候选 + 一行「下面还有」，且每条都自成一行 ────────────────
      // 12 = 刀56 的上限算式 `clamp(⌊34/2⌋-3, 4, 12)`（34 行终端）。这一条判的是
      // 「每条自成一行」与「行数与 `menuRows` 对得上」——候选表是 `height` 算式的一项。
      tui.write('/')
      await tui.waitFor((s) => s.includes('/clear') && s.includes('/compact'), 5_000, '补全列表')
      const 行1 = await 帧()
      expect(行1.length, '整帧照旧占满 34 行（折出来的行会挤掉消息区）').toBe(34)
      const 块1 = 候选块(行1, 13)
      expect(块1.at(-1), '★ 摆不下的要有读数（刀56：滚，不再截断成「…还有更多」）').toContain('↓ 下面还有')
      每条独立(块1.slice(0, -1))
      // ── ①b 候选表与消息区之间留一行呼吸（刀90）────────────────────────────────
      // 旧行为：候选第一条紧贴消息区最后一行（这一帧里那一行正好是首屏卡片的底边），而两处缩进
      // 都是 4 列 ⇒ 补全表读起来像正文的续行。判据必须**两头都判**：上面那行是空，再往上必须是
      // 内容——消息区本来就可能是空的（底部对齐补空行），只判前一半的话这条会恒绿。
      const 块首 = 行1.length - 4 - 13
      expect(行1[块首], '候选块首行是选中项').toMatch(/^\s*▸ /)
      expect(行1[块首 - 1], '★ 候选表上方那一行是空行（刀90）').toMatch(/^\s*$/)
      expect(行1[块首 - 2], '再往上是消息区的内容（否则这条判据恒绿）').not.toMatch(/^\s*$/)
      // 收窄之后行数跟着变（`/co` 命中 compact/context/cost 三条）
      tui.write('co')
      await sleep(300)
      const 行2 = await 帧()
      每条独立(候选块(行2, 3))
      expect(行2.join('\n'), '收窄后只剩命中：clear 该没了').not.toContain('/clear')
      // 草稿清掉，列表收起来（后面几段都在空草稿上做）
      tui.write('\u0015') // Ctrl+U
      await sleep(300)

      // ── ② 帮助面板：长条目的续行缩进到下一格（旧实况：续行只缩到条目那一档，看着像多一条命令） ──
      tui.write('?')
      await tui.waitFor((s) => s.includes('键位与命令') && s.includes('命令：'), 5_000, '帮助面板')
      const 行3 = await 帧()
      expect(行3.length, '整帧照旧占满 34 行').toBe(34)
      const 起 = 行3.findIndex((l) => l.includes('/context'))
      expect(起, '命令表里 /context 在屏上').toBeGreaterThan(1)
      expect(行3[起]!.trimStart().startsWith('/context'), '首行照旧是缩进 2 列的条目').toBe(true)
      expect(缩进(行3[起]!), '条目那一档：页边距 2 + 2').toBe(4)
      expect(行3[起 + 1]!.trimStart().startsWith('/cost'), '（前提：80 列下 /context 这一条确实折了行）').toBe(false)
      expect(缩进(行3[起 + 1]!), '★ 续行缩进到条目下一格（页边距 2 + 4）——与条目平齐就分不清谁是谁了').toBe(6)
      // 折行的行都是**续行**：面板正文里不许出现「比条目浅、又比版心深」这种半吊子缩进
      // （空行是「补位空格 + 页边距」，不在这条规矩里；表头那一行在最上面，也不看）
      for (const l of 行3.slice(2)) {
        if (l.trim() === '') continue
        expect([2, 4, 6], `缩进档位乱了一行：${JSON.stringify(l)}`).toContain(缩进(l))
      }

      // ── ③ 翻到底：行数与屏上一致（帮助正文的行数按**折行后**算） ────────────────
      tui.write('\x1b[6~') // PgDn
      await sleep(300)
      tui.write('\x1b[6~')
      await sleep(400)
      expect(tui.screen(), '★ 到底之后不该再说「下面还有」——说到底是行数算少了（折过的行没算进去）').toContain('上面还有')
      expect(tui.screen(), '★ 到底之后不该再有没显示出来的行').not.toContain('下面还有')
      expect(tui.screen(), '最后一段（vim 那条的尾）真的看见了').toContain('vim 模式')
      tui.write('\x1b')
      await sleep(300)
      // 判「面板关了」不能用 `not.toContain('键位与命令')`：起手提示里那句 `· ? 键位与命令 · …`
      // 也含这四个字（刀29 第一版就这么红过）。看**面板自己的东西**在不在，以及消息区回没回来。
      // 刀48 起连 `PgUp/PgDn 翻页` 也不能用了：起手提示第三条就是它（空会话这一屏本来也要教翻页，
      // 面板没开也得有）⇒ 面板一关这句反而从「必然没有」变成「必然有」。改用命令表里的条目
      // `/context`：只有帮助面板才印，消息区里没有（此刻是空会话）。
      expect(tui.screen(), 'Esc 关掉面板（状态栏让回来）').not.toContain('/context')
      expect(消息区(tui.screen()), '面板顶掉的首屏卡片回来了').toContain('╭─ ◆ 大罗')

      // ── ④ `/model` 面板里的失败说明不许叠前缀（旧实况：「列模型失败：列模型失败：HTTP 404」） ──
      // mock 没给 `MOCK_LLM_MODELS` ⇒ `GET /models` 404 ⇒ 候选探不到，面板要把原因写出来
      await tui.发命令('/model')
      await tui.waitFor((s) => s.includes('选择模型') && s.includes('列模型失败'), 8_000, '模型面板（探不到清单）')
      const 平 = tui.screen().replace(/\s+/g, '')
      expect(平).toContain('列模型失败')
      expect(平, '前缀只许一层：`tui-models` 那侧会补，`llm/client.ts` 抛的已经带了').not.toContain('列模型失败：列模型失败：')
      tui.write('\x1b')
      await sleep(300)
      expect(tui.screen(), 'Esc 关掉面板、消息区回来').not.toContain('选择模型')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  /**
   * 刀41 的判据：**打印版 `/help` 的续行缩进到条目下一格**。
   *
   * 旧实况（80 列真帧量的）：`/help` 不带宽地交给消息区，`plainLines` 再按「内容宽 - 标记宽」折一次，
   * 续行只挂 `CONTINUATION`（2 列）——比条目自己的 `GUTTER`（2 列）还浅，读起来像凭空多出来几条命令。
   * 现在在**来源处**折（`helpLines(内容宽 - 标记宽)`，续行缩进 `GUTTER * 2`），消息区那一道折行成了空操作。
   *
   * 判据按行读（`contains` 看不见「浅了一格」）：条目 6 列（页边距 2 + `CONTINUATION` 2 + `GUTTER` 2，
   * 首行是 `· ` 字形不是空格）、续行 8 列；且不许出现「比条目浅」的正文行。
   */
  it('★ 刀41：打印版 `/help` 的续行缩进到条目下一格（旧实况：续行比条目浅，像多出几条命令）', async () => {
    const { mock, tui } = await 起面板({}, undefined, 30, 76)
    try {
      await sleep(400)
      await tui.发命令('/help')
      await tui.waitFor((s) => s.includes('vim 模式'), 8_000, '打印版 /help 落屏')
      const 剥 = (s: string): string => s
        .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
        .replace(/\u001b\][^\u0007]*\u0007/g, '')
      const 行 = 剥(await tui.整屏()).split('\n').map((l) => l.replace(/\r$/, ''))
      /** 行首空格数（页边距 2 列 + 这一行自己的缩进档位；`· ` 是字形，不算空格）。 */
      const 缩进 = (l: string): number => l.length - l.trimStart().length
      const 线 = 行.map((l, i) => (/^\s*─{20,}\s*$/.test(l) ? i : -1)).filter((i) => i >= 0)
      const 正文 = 行.slice(0, 线[线.length - 1] ?? 行.length).filter((l) => l.trim() !== '')
      expect(正文.length, '整屏得真装着 help 的正文').toBeGreaterThan(8)

      // ① 条目那一档：6 列。② 折出来的续行：8 列（**比条目深**，这才是「分得清谁是谁」）。
      const 起 = 正文.findIndex((l) => l.includes('Ctrl+S  —  暂存草稿'))
      expect(起, '键位表里 `Ctrl+S` 那条在屏上（吸底 ⇒ 尾部那段）').toBeGreaterThan(0)
      expect(缩进(正文[起]!), '条目那一档：页边距 2 + `CONTINUATION` 2 + `GUTTER` 2').toBe(6)
      expect(正文[起 + 1]!.trimStart().startsWith('取回来'), '（前提：76 列下这一条确实折了行）').toBe(true)
      expect(缩进(正文[起 + 1]!), '★ 续行缩进到条目下一格（旧实况是 4——比条目还浅）').toBe(8)

      // ③ 整个消息区不许出现「比条目浅、又比版心深」的正文行：4 列只留给段标题（`键位：` 一类）。
      for (const l of 正文) {
        const n = 缩进(l)
        if (n === 4) expect(l.trim(), `只许段标题落这一档：${JSON.stringify(l)}`).toMatch(/^(命令|键位)：$/)
        else expect([2, 6, 8], `缩进档位乱了一行：${JSON.stringify(l)}`).toContain(n)
      }
    } finally {
      tui.kill()
      mock.close()
    }
  }, 150_000)

  /**
   * 刀30 的判据：**长行在进渲染层之前就按宽收进版心**（80 列真帧量的三处）。
   *
   * 为什么不靠 ink 折（这三处都是 ink 折出来的实况）：ink 按**盒宽**折、续行只重写盒的 padding，
   * **不补正文自己的缩进**——① 用户长句的续行落到第 2 列（与 `❯` 同列，看着像新起一条没有标记的
   * 条目）、② 工具卡正文的续行落到**第 0 列**（`  │ ` 那 4 列栅格整段被吃掉）、
   * ③ 长草稿把整帧撑到 39 行（根盒是内容高度 ⇒ 钉在最后两行的输入区与状态栏被顶出屏幕）。
   * 判据一律**按行读**：折行的毛病是「多出几行」「缩进浅了一格」，`contains` 看不见。
   */
  it('★ 刀30：80 列下长句/卡片正文的续行都留在栅格上、长草稿不再把整帧撑高', async () => {
    const { mock, tui } = await 起面板({}, undefined, 34, 80)
    try {
      await sleep(400)
      /** **整屏**逐行（34 行都在）：判行号/行数必须用整帧，见 `Tui.整屏`。 */
      const 帧 = async (): Promise<string[]> => {
        const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
        const 行 = 剥(await tui.整屏()).split('\n').map((l) => l.replace(/\r$/, ''))
        while (行.length > 0 && (行[行.length - 1] ?? '') === '') 行.pop()
        return 行
      }
      /** 行首空格数（页边距 2 + 这一行自己的缩进；注意**标记字形不是空格**，故条目首行只有 2）。 */
      const 缩进 = (l: string): number => l.length - l.trimStart().length
      /** 去掉页边距那两格：判据看的是**版心内**的栅格（页边距由页面统一给）。 */
      const 版心 = (l: string): string => l.slice(2)

      // ── ① 长用户句：续行留在正文列（旧实况：只缩到 2 列，像一条没标记的新条目） ──────
      const 长句 = '这是一句很长的话'.repeat(14)
      tui.write(长句)
      await sleep(300)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('干完了。'), 30_000, '回合收尾')
      await sleep(400)
      const 行1 = await 帧()
      expect(行1.length, '整帧照旧占满 34 行（钉底：多出来的行会顶掉输入区与状态栏）').toBe(34)
      const 首 = 行1.findIndex((l) => l.includes('❯') && l.includes('这是一句'))
      expect(首, '你说的那句在消息区里').toBeGreaterThan(-1)
      expect(缩进(行1[首]!), '条目首行：页边距 2（`❯` 是字形不是空格）').toBe(2)
      expect(版心(行1[首]!).startsWith('❯ '), '正文从第 3 列起').toBe(true)
      let 续 = 0
      for (let i = 首 + 1; i < 行1.length && 行1[i]!.trim() !== ''; i++) {
        expect(缩进(行1[i]!), '★ 续行缩进到正文列（2 列空格 + 页边距 2 = 4）').toBe(4)
        expect(行1[i]!.trimStart().startsWith('❯'), '续行不许再挂一个标记（旧实况：与首行同一列，像新起一条）').toBe(false)
        续++
      }
      expect(续, '长句在 74 列里必须折成多行（112 个宽字 = 224 列）').toBeGreaterThan(1)

      // ── ② `!` 长输出：卡片正文的**每一行**都从 `  │ ` 起（旧实况：续行落到第 0 列） ────
      tui.write("!printf 'X%.0s' $(seq 1 200)")
      await sleep(300)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('本机命令跑完了'), 20_000, '本机命令跑完')
      await sleep(400)
      const 行2 = await 帧()
      expect(行2.length, '整帧照旧占满 34 行').toBe(34)
      // 只挑卡片正文那几行（你说的那句里也含 `X`——`!printf 'X%.0s'` 命令本身就带一个）
      const 卡 = 行2.filter((l) => l.includes('XXXX'))
      expect(卡.length, '200 个 X 在 72 列（版心 76 - 卡片 4）里必须折成多行').toBeGreaterThan(1)
      for (const l of 卡) {
        expect(缩进(l), `★ 卡片正文的每一行都在栅格上（0 列是刀30 的 bug）：${JSON.stringify(l)}`).toBe(4)
        expect(版心(l).startsWith('  │ '), '正文行从规则线（`CARD_RULE`，4 列）起').toBe(true)
      }
      expect(卡.map((l) => 版心(l).slice(4)).join(''), '折行不许吃字').toBe('X'.repeat(200))

      // ── ③ 长草稿（输入区）：整帧仍然 34 行、状态栏仍在最后一行 ─────────────────────
      // 草稿**开头**放一个只此一处的词：窗口跟着光标挪走之后，它必须看不见（后面那句是周期串，判不了）
      const 草稿 = '开头在这里' + '很长的草稿正文'.repeat(20)
      tui.write(草稿)
      await sleep(500)
      const 行3 = await 帧()
      expect(行3.length, '★ 长草稿不再把根盒撑高（旧实况：39 行）').toBe(34)
      expect(行3[行3.length - 1], '状态栏还在最后一行').toContain('空闲')
      expect(行3[行3.length - 2], '输入行还在倒数第二行（刀48 起输入区用 `›`）').toContain('›')
      // 草稿是**横向开窗**的：窗口不溢出 ⇒ ink 不会折出第二行；且窗口**跟着光标**走（光标在行尾）
      const 输入行 = 行3[行3.length - 2]!
      expect(输入行.length, `输入行不许超过版心：${JSON.stringify(输入行)}`).toBeLessThanOrEqual(78)
      expect(版心(输入行).startsWith('› '), '标记与正文列照旧').toBe(true)
      expect(输入行.trimEnd().endsWith('文'), '★ 窗口跟着光标：行尾（光标所在处）看得见').toBe(true)
      expect(输入行, '★ 窗口确实挪动了：草稿的头已经让位（290 列装不进 74 列）').not.toContain('开头在这里')
      tui.write('\u0015') // Ctrl+U：清掉草稿（别把长草稿带进 afterEach 的清理）
      await sleep(300)
      const 行4 = await 帧()
      expect(行4[行4.length - 2]!.trim(), '清掉之后输入行只剩标记').toBe('›')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * ★ 刀31：**assistant markdown 的按宽折行**（真帧）。刀30 把「纯文本、整行一个色」的那几档折了，
   * 剩下的 markdown 当时写着「交给 ink」——80 列实帧证明那是错的：ink 折超宽行时**不补正文自己的
   * 前缀**，于是段落/列表续行掉回版心左沿、**代码框与引用的 `│ ` 在续行上消失**（框破口）、长链接被
   * 从中间劈开。这刀自研了 ANSI-aware 折行（`ansi-wrap.ts`：折点处收色、续行重放样式），markdown
   * 在渲染器里按宽折。
   *
   * 判据按行读（`contains` 看不见「掉了一格」「丢了个边框」）：段落续行缩进 4（版心 2 + 正文列 2）、
   * 代码框每一行都以 `  │ ` 起、拼回原文不吃字、整帧仍 34 行（折行不许把钉底的输入区顶出屏幕）。
   */
  it('★ 刀31：80 列下 markdown 的段落与代码框都折，续行留在栅格上（框不破口）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('md')
    const tui = startTui(cwd, home, mock.port, {}, 34, 80)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await sleep(400)
      await tui.发命令('来一段 markdown')
      await tui.waitFor((s) => s.includes('MARK31'), 30_000, 'markdown 正文落地')
      await sleep(400)

      /** **整屏**逐行（34 行都在），剥掉 ANSI——判行号/行数必须用整帧，见 `Tui.整屏`。 */
      const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
      const 行 = 剥(await tui.整屏()).split('\n').map((l) => l.replace(/\r$/, ''))
      while (行.length > 0 && (行[行.length - 1] ?? '') === '') 行.pop()
      /** 行首空格数（页边距 2 + 这一行自己的缩进；标记字形不是空格，故条目首行只有 2）。 */
      const 缩进 = (l: string): number => l.length - l.trimStart().length
      /** 去掉页边距那两格（判据看的是版心内的栅格）。 */
      const 版心 = (l: string): string => l.slice(2)

      expect(行.length, '整帧照旧占满 34 行（折出来的行多了就会把钉底的输入区顶出屏幕）').toBe(34)

      // ── ① 长段落：首行挂 `●`、续行缩到正文列（旧实况：续行掉回版心左沿，像新起一段没有标记的话） ──
      const 首段 = 行.findIndex((l) => l.includes('M31段落'))
      expect(首段, '段落那一行在消息区里').toBeGreaterThan(-1)
      expect(缩进(行[首段]!), '条目首行：页边距 2（`●` 是字形不是空格）').toBe(2)
      expect(版心(行[首段]!).startsWith('● '), '正文从第 3 列起').toBe(true)
      let 段续 = 0
      for (let i = 首段 + 1; i < 行.length && 行[i]!.trim() !== ''; i++) {
        expect(缩进(行[i]!), `★ 段落续行的缩进：${JSON.stringify(行[i])}`).toBe(4)
        段续++
      }
      expect(段续, '12×7 个宽字（≈170 列）在 74 列里必须折成多行').toBeGreaterThan(1)

      // ── ② 长代码行：**每一行都带 `│ `**（旧实况：续行掉到版心左沿 ⇒ 代码框破口） ──────────
      const 首框 = 行.findIndex((l) => l.includes('MARK31'))
      expect(首框, '代码行在屏上').toBeGreaterThan(-1)
      const 框行: string[] = []
      for (let i = 首框; i < 行.length && 版心(行[i]!).startsWith('  │ '); i++) 框行.push(行[i]!)
      expect(框行.length, '150 个 X 在 72 列（版心 76 - 边框 4）里必须折成多行').toBeGreaterThan(1)
      for (const l of 框行) {
        expect(缩进(l), `★ 代码框的每一行都在栅格上：${JSON.stringify(l)}`).toBe(4)
        expect(版心(l).startsWith('  │ '), '每一行都从 `│ ` 起（续行不许丢边框）').toBe(true)
        expect(l.endsWith(' │'), '★ 刀32：右边框也在（四边闭合，不再是半个框）').toBe(true)
      }
      expect(new Set(框行.map((l) => l.length)).size, '★ 框的每一行一样宽（右边缘落在同一列）').toBe(1)
      const 代码原文 = `const MARK31 = '${'X'.repeat(150)}'`
      expect(
        // 先剥右边框（刀32 起框是四边闭合的）：`  │ ` 之后是正文，行尾那个 ` │` 不是内容
        框行.map((l) => 版心(l).slice(4).replace(/ │$/, '')).join('').replace(/\s+/g, ''),
        '折行不许吃字（断点那个空白是允许丢的）',
      ).toBe(代码原文.replace(/\s+/g, ''))
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * ★ 刀33：**表格超宽时按列折行**（真帧）。首版把整行交给 `折`——80 列实帧里列对齐全散：
   * `│ 状态` 被单独折到下一行、行与行之间错位，一张三列表读起来像几行散句。表格靠列对齐扫读，
   * 列一散就不成表。现在先给每列分宽、再在单元格内折：每行都还是完整的 `a │ b │ c`。
   *
   * 判据按行读：竖线**逐行落在同一列**、每行不超版心、折行不吃字、整帧仍 34 行。
   */
  it('★ 刀33：80 列下超宽表格按列折、竖线逐行对齐（旧实况：一折列全散）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('table')
    const tui = startTui(cwd, home, mock.port, {}, 34, 80)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await sleep(400)
      await tui.发命令('来一张表')
      await tui.waitFor((s) => s.includes('MARK33'), 30_000, '表格落地')
      await sleep(400)

      const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
      const 行 = 剥(await tui.整屏()).split('\n').map((l) => l.replace(/\r$/, ''))
      while (行.length > 0 && (行[行.length - 1] ?? '') === '') 行.pop()
      const 缩进 = (l: string): number => l.length - l.trimStart().length
      /** 去掉页边距那两格（判据看的是版心内的栅格）。 */
      const 版心 = (l: string): string => l.slice(2)

      expect(行.length, '整帧照旧占满 34 行').toBe(34)

      const 首 = 行.findIndex((l) => l.includes('名称') && l.includes('│'))
      expect(首, '表头在屏上').toBeGreaterThan(-1)
      const 表行: string[] = []
      let 分隔线 = ''
      for (let i = 首; i < 行.length; i++) {
        const l = 行[i]!
        if (l.includes('┼')) { 分隔线 = l; continue } // 刀34 的分隔线不是数据行
        if (!l.includes('│')) break
        表行.push(l)
      }
      expect(表行.length, '超宽 ⇒ 在**单元格内**折成多行（不是整行折）').toBeGreaterThan(3)
      expect(分隔线, '★ 刀34：表头下面有条分隔线').not.toBe('')
      /** 某个字符落在第几列（按显示列）。 */
      const 位置 = (l: string, ch: string): number[] => {
        const 出: number[] = []
        let 列 = 0
        for (const c of l) {
          if (c === ch) 出.push(列)
          列 += displayWidth(c)
        }
        return 出
      }
      expect(位置(分隔线, '┼'), '★ 分隔线的十字正对每根竖线').toEqual(位置(表行[0]!, '│'))
      for (const [i, l] of 表行.entries()) {
        if (i === 0) {
          // 条目首行挂 `● `（字形不是空格，2 列）⇒ 缩进只有页边距那 2 格
          expect(缩进(l), '表格第一行 = 条目首行').toBe(2)
          expect(版心(l).startsWith('● '), '正文从第 3 列起').toBe(true)
        } else {
          // 续行的第一列可能整格是空的（那一格的内容全在上一行）⇒ 行首是一串补齐空格，不能按 `trimStart` 判
          expect(缩进(l), `★ 表格续行不许掉到版心左沿：${JSON.stringify(l)}`).toBeGreaterThanOrEqual(4)
          expect(版心(l).slice(0, 2), '续行仍从正文列起（CONTINUATION 2 列）').toBe('  ')
        }
        expect(displayWidth(版心(l)), `版心内不许超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(76)
      }
      const 带竖线 = 表行.filter((l) => l.includes('│'))
      const 竖线列 = 带竖线.map((l) => displayWidth(版心(l).slice(0, 版心(l).indexOf('│'))))
      expect(new Set(竖线列).size, '★ 竖线逐行对齐（旧实况：一折列全散，竖线左右乱跳）').toBe(1)

      // 折行不许吃字：按列把各行的片段累加回原文（末列为空的行没有第三段）
      // 首行挂 `● `（2 列，与 CONTINUATION 同宽）——剥掉它才是表格自己的内容
      const 正文 = (l: string): string => (版心(l).startsWith('● ') ? 版心(l).slice(2) : 版心(l))
      const 列 = [0, 1, 2].map((i) => 表行.map((l) => 正文(l).split(' │ ')[i] ?? '').join('').replace(/\s+/g, ''))
      expect(列[0], '第一列拼回（表头 + 两行数据）').toBe('名称甲乙')
      expect(列[1], '★ 说明列一字不丢（含记号）').toBe(`说明MARK33${'很长的说明文字'.repeat(9)}短`)
      expect(列[2], '末列的内容只在它自己那一行').toBe('状态待办完成')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * ★ 刀49：**鼠标滚轮能滚**（用户实机反馈「内容无法滚动，只能展示一部分」）。
   *
   * 这一条的取证链是两级的，缺一不可：
   * ① 程序真的**开了上报**（`?1002h`/`?1006h` 出现在字节流里；`1000` 收不到拖动事件）——alt screen 没有 scrollback，
   *    不开上报时终端把滚轮吞掉，按下去什么都不会发生（这不是「实现得不好」，是**没有任何交互**）；
   * ② 上报上来的序列**真的让屏动了**，且动的幅度是「一格 = 3 行」而不是整页。
   *
   * 为什么用 `!seq 1 200`：它在一屏里造出确定的行号序列，且卡片默认**折叠**（`… 还有 196 行`）——
   * 于是用例先按 `Ctrl+O` 展开，再滚。这也顺手复现了用户看到的那一幕：**折叠起来时看起来
   * 「只有一部分」**（那一行提示写明 `Ctrl+O 展开`）。
   */
  it('★ 刀49：鼠标滚轮滚消息区（一格 3 行）、帮助面板里滚面板——且真的开了上报', async () => {
    const { mock, tui } = await 起面板()
    try {
      await sleep(300)
      const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '')
      const 行们 = async (): Promise<string[]> => {
        const 行 = 剥(await tui.整屏()).split('\n').map((l) => l.replace(/\r$/, ''))
        while (行.length > 0 && (行[行.length - 1] ?? '') === '') 行.pop()
        return 行
      }
      /** 卡片正文行里的行号（`| 176` 这种）——整数序列，能一眼看出窗口挪了多少。 */
      const 号们 = (行: readonly string[]): number[] =>
        行.map((l) => /│\s*(\d+)\s*$/.exec(l)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1]))

      // **`1002` 而不是 `1000`**（2026-11-26）：`1000` 收不到拖动中的移动事件 ⇒ 拖选恒零宽 ⇒ 屏上无高亮
      expect(tui.raw(), '★ ① 真开了鼠标上报（SGR：没有 1006 就是老式 X10，ink 会把三个裸字节当粘贴文本）').toContain('\u001b[?1002h')
      expect(tui.raw(), '★ ① 同上：SGR 编码').toContain('\u001b[?1006h')

      await tui.发命令('!seq 1 200')
      await tui.waitFor((s) => s.includes('本机命令跑完了'), 20_000, '本机命令跑完')
      await sleep(500)
      const 折叠 = await 行们()
      expect(折叠.join('\n'), '★ 折叠时写明还剩多少行（这就是「只能展示一部分」的正解：展开是 Ctrl+O）').toMatch(/还有 \d+ 行/)
      tui.write('\u000f') // Ctrl+O：全展开
      await sleep(700)
      const 展开 = await 行们()
      expect(展开.length, '整帧照旧占满 34 行').toBe(34)
      const 底 = 号们(展开)
      expect(底.length, '展开后卡片正文占满整屏').toBeGreaterThan(15)
      expect(Math.max(...底), '展开后吸底 ⇒ 屏上看得见 200').toBe(200)
      // 判「挪了几行」要读**窗口顶部**那个行号，不能读最大行号：卡片末尾（`200`）在吸底时贴着屏底，
      // 往上滚三行它还在窗内（后面还跟着回执与空行）⇒ 拿最大值判，滚了也是 200（这条第一版就栽在这里）。
      const 顶 = (号: readonly number[]): number => Math.min(...号)
      const 顶0 = 顶(底)

      // 一格 = 3 行：滚一格后窗口正好退 3 行（不多不少，这一条才判得出「步长」而不是「有没有动」）
      tui.write('\u001b[<64;10;5M')
      await sleep(500)
      const 顶1 = 顶(号们(await 行们()))
      expect(顶0 - 顶1, '★ ② 一格滚 3 行').toBe(3)

      // 连滚 5 格 = 15 行（滚轮可以一口气滚很远，不必一屏一页）
      for (let i = 0; i < 5; i++) { tui.write('\u001b[<64;10;5M'); await sleep(120) }
      await sleep(500)
      expect(顶1 - 顶(号们(await 行们())), '★ 再五格累计 15 行').toBe(15)

      // 往下滚回到底（滚轮下 = `65`）：滚到底之后**吸底**，窗口顶部回到原来的位置
      for (let i = 0; i < 10; i++) { tui.write('\u001b[<65;10;5M'); await sleep(120) }
      await sleep(600)
      const 回底 = 号们(await 行们())
      expect(顶(回底), '★ 下滚回到底').toBe(顶0)
      expect(Math.max(...回底), '底之后又是最新那句（吸底恢复）').toBe(200)

      // ── 帮助面板里滚轮滚的是**面板**，不是底下的消息区 ─────────────────────────────
      tui.write('?')
      await tui.waitFor((s) => s.includes('键位与命令') && s.includes('命令：'), 5_000, '帮助面板')
      await sleep(400)
      const 面板前 = await 行们()
      expect(面板前.join('\n'), '首屏是命令表').toContain('命令：')
      // 「滚轮」那行在键位表靠后——刀62 加了 `/danger` 之后它落到首屏之外。于是**往下翻到它再判**：
      // 判的仍是同一件事（帮助面板里如实写明滚轮与复制的关系），不再是「它恰好出现在第一屏」这种意外。
      const 翻到 = async (needle: string): Promise<string> => {
        for (let i = 0; i < 12; i++) {
          const 屏 = (await 行们()).join('\n')
          if (屏.includes(needle)) return 屏
          tui.write('\u001b[<65;10;5M')
          await sleep(150)
        }
        return (await 行们()).join('\n')
      }
      expect(await 翻到('滚轮'), '帮助面板里如实写明滚轮与复制的关系').toContain('滚轮')
      tui.write('\u001b[<65;10;5M')
      await sleep(500)
      const 面板后 = await 行们()
      expect(面板后.join('\n'), '面板往下滚之后行号读数跟着变（`上面还有`）').toContain('上面还有')
      // 面板开着时最后一行是**面板的提示行**（状态栏让位，刀45/刀46 的同一套收档），故判 `Esc`
      expect(面板后[面板后.length - 1], '整帧没被撑高：最后一行仍是提示行').toContain('Esc')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀52：点一下鼠标不会在输入区留下 `[<0;…M`（点击/松开也是 SGR 序列，ink 不认它们）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      // 草稿里先放一个字：点击之后它必须**一个字都不变**（不增不减）
      tui.write('甲')
      await tui.waitFor((s) => s.includes('甲'), 5_000, '草稿上屏')

      // 实机原样：点一下消息区 = 按下 + 松开两条序列（用户截图里输入区长出两段 `[<0;21;33M`）
      tui.write('\u001b[<0;10;5M')
      await sleep(150)
      tui.write('\u001b[<0;10;5m')
      await sleep(500)
      const 屏 = tui.screen()
      expect(屏, '★ 点击不该把转义序列的残片打进输入区（就是 `[<0;21;33M` 那个 bug）').not.toContain('[<0;')
      expect(屏, '草稿原样在（点击不改文本）').toContain('甲')

      // 再点几下也照样干净（每点一次多一串 = 用户看到的「越点越长」）
      for (let i = 0; i < 3; i++) { tui.write('\u001b[<0;12;7M'); await sleep(120); tui.write('\u001b[<0;12;7m'); await sleep(120) }
      await sleep(400)
      expect(tui.screen(), '连点多次仍然没有残片').not.toContain('[<0;')

      // 滚轮仍然工作：点击的修复不该把滚轮一起吞掉（刀49 的能力必须还在）
      tui.write('\u001b[<64;10;5M')
      await sleep(300)
      expect(tui.screen(), '滚轮序列同样不该在输入区留下残片').not.toContain('[<64;')
      expect(tui.raw(), '鼠标上报仍开着（刀49 的 `?1002h`，拖选需要拖动事件）').toContain('\u001b[?1002h')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * **刀58：待用户回答的那一层**（`spec/tui.md`）。
   *
   * 这两条钉的是「在真终端里它真的能用」——纯状态机的判据（`tui-prompt.test.ts`）答不了这一段：
   * 中间还夹着 ink 的键归一化、`busy` 期间的分派、`height` 算式（提问块占的行走没走进 `bodyHeight`）。
   * 更要紧的是**等待者**：`ask_user_question` 与 Guardian 的 `review` 都是**工具执行里 await** 着的，
   * 屏上没画出来 = 那个工具永远等下去（用户看到的正是「模型不动了」）。
   */
  it('★ 刀58：模型调 `ask_user_question` ⇒ 屏上出现提问块，按键后**模型真的收到**回答', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('ask')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('帮我选一个包管理器')

      // 提问块：标题、问题正文、两个候选、以及「自己回答」那一行
      await tui.waitFor((s) => s.includes('模型在问你') && s.includes('用哪个包管理器？'), 30_000, '提问块上屏')
      const 帧 = tui.screen()
      expect(帧, '候选与说明都在').toContain('pnpm')
      expect(帧, '说明也画（不是只有 label）').toContain('快、省磁盘')
      expect(帧, '候选之外的出路始终在（模型给的候选不全时不必被迫选一个错的）').toContain('自己回答')
      expect(帧, '★ 消息区仍可见——决定之前要能看见模型刚才说了什么').toContain('帮我选一个包管理器')
      expect(帧, '状态栏让给提问的键位').toContain('Esc 取消')

      // 选第二项（npm）并确认：`↓` 一次
      tui.write('\u001b[B')
      await sleep(150)
      tui.write('\r')

      // 模型收到回答（mock 的第二次回复把工具结果原样带出来）
      await tui.waitFor((s) => s.includes('用户选择：npm'), 30_000, '模型收到回答')
      await tui.waitFor((s) => !s.includes('模型在问你'), 10_000, '提问块收掉')

      // 日志里那次 `tool/result` 就是回答（零新事件：回答本来就在 tool/result 里）。
      // 屏上先出现回答、日志后落盘是一段竞态：轮询到落盘（最多 5s）再断言。
      let 日志 = ''
      const 线 = Date.now() + 5_000
      while (Date.now() < 线) {
        日志 = [...(await 读会话目录(cwd)).values()].join('\n')
        if (日志.includes('用户选择：npm')) break
        await sleep(50)
      }
      expect(日志, '回答进了会话日志（可重放）').toContain('用户选择：npm')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  it('★ 刀60：回合跑着时按回车 = **排队**（屏上有读数），本轮结束自动发出、真到模型', async () => {
    const record = await tempDir()
    const rec = join(record, 'rec.jsonl')
    await writeFile(rec, '', 'utf8')
    // `slow`：第一轮按住 3s（够在它跑着的时候再打一句）；后续请求不再拖（mock 的 `已拖过` 只拖第一个）
    const mock = await startMock('slow', rec, undefined, { MOCK_LLM_DELAY_MS: '3000' })
    const cwd = await tempDir()
    const home = await tempDir()
    const tui = startTui(cwd, home, mock.port, { DALUO_LLM_TIMEOUT_MS: '600000' })
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('第一句')
      await tui.waitFor((s) => s.includes('运行中'), 20_000, '第一轮真的在跑')

      /**
       * ★ 这一下就是本刀要修的现场：改前 `submit` 第一句是 `if (!text || busy) return`，
       * 跑到一半再打一句、回车，**屏上什么都没发生**（连"被拒"都没有）。
       */
      await tui.发命令('第二句也一起看')
      await tui.waitFor((s) => s.includes('排队 1 条'), 20_000, '队列条上屏')
      const 帧 = tui.screen()
      expect(帧, '说清"会不会真发"——那是用户按下回车后唯一想知道的').toContain('本轮跑完依次发出')
      expect(帧, '下一条的摘要（排了两条时要能确认顺序）').toContain('第二句也一起看')

      // 第一轮跑完 ⇒ 队列里的第二句**自动发出**：它会作为用户条目上屏，再进模型
      await tui.waitFor((s) => s.includes('❯ 第二句也一起看'), 40_000, '第二句自动发出并上屏')
      /**
       * 事实从 mock 侧取（不信屏上重绘的帧）：含第二句的那次请求里**已经带着第一轮的回答**
       * ——这同时证明了「它是本轮之后发的」，不是并发塞进去的第二条。
       *
       * **必须用 `等请求` 而不是直接读记录**：屏上出现 `❯ 第二句` 的时刻是「用户条目刚进模型」，
       * 请求未必已经打到 mock（第一版就是直接读的，全量跑的负载下红成 `expected 0 to be greater than 0`，
       * 单跑又永远绿——`等请求` 的注释里把这个坑写过一遍，这次踩的是同一处）。
       */
      const 请求 = await 等请求(rec, '第二句也一起看', 30_000)
      const 第二句请求 = 请求.filter((b) => JSON.stringify(b.body.messages).includes('第二句也一起看'))
      expect(第二句请求.length, '第二句真的发到了模型').toBeGreaterThan(0)
      expect(JSON.stringify(第二句请求[0]?.body.messages), '第二句排在第一轮之后（上下文里已有第一轮的回答）').toContain('干完了。')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * **危险模式能在 TUI 里开关**（刀62）。用户原话是「可以在tui里改吗」——此前只有 `DALUO_DANGER=1`
   * 这一条路（启动期装配决定），想关掉审查得退出重开。
   *
   * 两条纪律都在这条判据里：① 开 = **要确认**（改的是安全面，一个命令不该把审查关掉）；
   * ② 关 = 不问（往安全那边走的一步不该还要人点头）。真值层面（档位被拉平、Guardian 被绕过）
   * 由 `session-setup.test.ts` 与 `guardian-loop.test.ts` 钉，这条只管「命令面真接上了」。
   */
  it('★ 刀62：`/danger` 在 TUI 里开关危险模式（开要确认，关回来不问）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('/danger')
      await tui.waitFor((s) => s.includes('开启危险模式'), 20_000, '确认条上屏')
      const 帧 = tui.screen()
      expect(帧, '说清要放开的是哪道门').toContain('Guardian 审查被绕过')
      expect(帧, '★ 说清只影响本会话（否则用户会以为下次启动也这样）').toContain('只影响本会话')
      expect(帧, '★ 说清还留着什么，别让人以为「什么都不设防」').toContain('policy 硬墙')
      // 选项文案也要贴场景：这条路**不是**工具调用，缺省那两句（「执行这次调用」）是答非所问
      expect(帧, '★ 选项说的是这次要做的事').toContain('本会话内绕过 Guardian 审查')
      expect(帧, '缺省的「执行这次调用」不该出现在一条开关的确认条上').not.toContain('执行这次调用')

      tui.write('y')
      await tui.waitFor((s) => s.includes('⚠ 危险模式已开启'), 20_000, '回执：真的开了')
      // ★ 「改得动」不够，还得**看得见**：状态栏是必留段（`status-bar.ts`），窄终端也丢不掉它。
      //   审查被绕过这件事不摆在屏上，用户会以为接下来那几刀还在被审。
      await tui.waitFor((s) => /⚠ 危险 · /.test(s), 20_000, '状态栏上出现危险记号')

      // 关回来：**不弹确认条**，直接出声
      await tui.发命令('/danger')
      await tui.waitFor((s) => s.includes('危险模式已关闭'), 20_000, '回执：真的关了')
      expect(tui.screen(), '关回去要说清回到哪份档位').toContain('DALUO_PROFILE')
      // 记号跟着消失（「关掉了」不该只体现在回执里）
      await tui.waitFor((s) => !/⚠ 危险 · /.test(s), 20_000, '状态栏上的危险记号消失')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * **显式加只读根**（刀64 `/allow-dir`）：本仓此前只有「重启改 `DALUO_SKILL_ROOTS`」这一条路，
   * 而真实现场是模型读一个兄弟仓的绝对路径，回一句「仍被拒（路径在允许工作目录之外）」——
   * 用户明明就在同一个终端里，却没有一条命令能当场把那个目录加进来。
   *
   * 这条判据只管**命令面真接上了**（列 / 报错 / 加 / 落盘），真值层面（加完之后读真放行、写仍旧拒、
   * 跨会话持久）由 `session-setup.test.ts` 钉死。
   */
  it('★ 刀64：`/allow-dir` 显式加只读根（列现状 / 报错如实 / 加进去 / `--save` 落盘）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 外部 = await tempDir()
    const 另一处 = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    const 设置 = join(home, '.config', 'daluo', 'settings.json')
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      // ① 无参：空态要有边界（说清「只认工作目录」）**并给出用法**，不能只印一个空列表
      await tui.发命令('/allow-dir')
      await tui.waitFor((s) => s.includes('本会话只认工作目录'), 20_000, '空态回执')
      expect(消息区(tui.screen()), '空态也要给出下一步').toContain('/allow-dir <绝对路径>')

      // ② 报错如实：路径不存在 / 是相对路径，两种都要说清是哪一种
      tui.write(`/allow-dir ${join(外部, '不存在')}`)
      await sleep(200)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('/allow-dir 没加成'), 20_000, '错误回执')
      expect(tui.screen(), '错误要说清是哪一种').toContain('目录不存在')

      await tui.发命令('/allow-dir ../兄弟仓')
      await tui.waitFor((s) => s.includes('要绝对路径'), 20_000, '相对路径被拒')

      // ③ 真加：回执说清对象 + **只加读**（否则用户会以为「它能改那儿了」）+ 本会话可撤销的方式
      tui.write(`/allow-dir ${外部}`)
      await sleep(200)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('已加可读根'), 20_000, '加成功')
      const 加帧 = 消息区(tui.screen())
      expect(加帧).toContain(外部)
      expect(加帧, '★ 只加读这句话必须在回执里').toContain('只加读')
      expect(加帧, '★ 说清它只管本会话（以及怎么变持久）').toContain('重启即消失')

      // ④ 再列：加进去的看得见（「加了」不该只体现在那一条回执里）
      await tui.发命令('/allow-dir')
      await tui.waitFor((s) => s.includes('本会话的可读根'), 20_000, '列表有内容')
      expect(tui.screen()).toContain(外部)

      // ⑤ `--save`：写设置 + 回执给出**写到哪个文件**（同 `/theme`/`/vim` 的出口）
      tui.write(`/allow-dir ${另一处} --save`)
      await sleep(200)
      tui.write('\r')
      await tui.waitFor((s) => s.includes('已写进设置'), 20_000, '落盘回执')
      expect(消息区(tui.screen()), '★ 回执要给出落点').toContain('permission.readRoots')
      const 盘 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(盘.values?.['permission.readRoots'], '★ 盘上真的写进去了').toEqual([另一处])
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * **撤掉一个可读根**（刀71 `/allow-dir rm <序号>`）：刀64 只能加，加错一个目录（或加了整棵 `~`）
   * 之后只有「重启 + 改设置/改 env」这一条出路。
   *
   * 这条判据只管**命令面真接上了**（清单标来源 / `rm` 真删 / 盘上真少 / 再列真的少了）；
   * 真值层面（删完之后读那里重新问人、技能根删了下次启动还回来）由 `session-setup.test.ts` 钉死。
   *
   * **负控的手法同刀69**：`rm` 之后先 `/clear` 再 `/allow-dir`——否则整屏里那条删除回执自己就带着
   * 「已删掉第 1 个可读根：<路径>」与那句 `permission.readRoots`，断言「屏上没有它了」永远绿。
   */
  it('★ 刀71：`/allow-dir` 列表标来源；`rm <序号>` 从内存与设置里一起删掉', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 设置目录 = await tempDir()
    const 保留 = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    const 设置 = join(home, '.config', 'daluo', 'settings.json')
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      // 两条都写进设置（`--save`），这样「删一条、另一条还在」才量得出来。
      // 同步点必须带上**这一条路径**：`已写进设置` 在第一条的回执里就已经在了，
      // 只等这句话会在第二条还没跑完时就通过（累计状态恒真的假绿形态）
      for (const 路径 of [设置目录, 保留]) {
        tui.write(`/allow-dir ${路径} --save`)
        await sleep(200)
        tui.write('\r')
        await tui.waitFor((s) => s.includes('已写进设置') && s.includes(`已加可读根：${路径}`), 20_000, `落盘：${路径}`)
      }
      const 盘前 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(盘前.values?.['permission.readRoots'], '前提：两条都在盘上').toEqual([设置目录, 保留])

      // ① 清单：逐条编号 + **来源**（这两条都是「设置 + 本会话」）
      await tui.发命令('/clear')
      await sleep(200)
      await tui.发命令('/allow-dir')
      await tui.waitFor((s) => s.includes('本会话的可读根'), 20_000, '清单上屏')
      const 清单帧 = 消息区(tui.screen())
      expect(清单帧, '★ 序号是删的入口（表上就写用法）').toContain('/allow-dir rm <序号>')
      expect(清单帧, '★ 来源要标出来（这两条都来自设置）').toContain('设置')
      expect(清单帧, '本会话加的那一份也标出来').toContain('本会话')

      // ② 删第 1 条：回执说清删了哪个、设置里也删了
      await tui.发命令('/allow-dir rm 1')
      await tui.waitFor((s) => s.includes('已删掉第 1 个可读根'), 20_000, '删除回执')
      expect(tui.screen(), '★ 回执要点明删的是哪一个').toContain(设置目录)
      expect(消息区(tui.screen()), '★ 来自设置的要说清盘上也删了').toContain('重启后不再出现')

      // ③ 盘上真的少了它、另一条还在（「删一条」不是「清空」）
      const 盘后 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(盘后.values?.['permission.readRoots'], '★ 只删了那一条').toEqual([保留])

      // ④ 再列：确实少了（`/clear` 之后才有意义——见上面负控那条注释）
      await tui.发命令('/clear')
      await sleep(200)
      await tui.发命令('/allow-dir')
      await tui.waitFor((s) => s.includes('本会话的可读根'), 20_000, '删后清单')
      const 删后 = 消息区(tui.screen())
      expect(删后, '★ 删掉的那条不在清单里了').not.toContain(设置目录)
      expect(删后, '★ 另一条还在（不是清空）').toContain(保留)

      // ⑤ 越界：如实说「没删成」并给出范围，不是静默
      await tui.发命令('/allow-dir rm 9')
      await tui.waitFor((s) => s.includes('没删成'), 20_000, '越界回执')
      expect(tui.screen(), '★ 越界要说清现在有几条').toContain('现在共')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  it('★ 刀58：Guardian `review` ⇒ 屏上弹确认条；按 y 之后命令**真跑了**（此前是回一条 error 让人卡住）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('guardian-review')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('看看待办')

      await tui.waitFor((s) => s.includes('需要你确认') && s.includes('会读 .env 的元数据'), 40_000, '确认条上屏')
      const 帧 = tui.screen()
      /**
       * ★ **要批的那个动作本身在屏上**（刀61）：改前这里断言的是工具名（`工具 bash 需要你拍板`），
       * 可工具名不是对象——用户要批的是**这条命令**。现在第一行从调用入参取事实，审查模型那句
       * 自然语言退到末行（`Guardian 的疑虑：…`）。这条判据盯的就是「对象有没有出现在屏上」。
       */
      expect(帧, '第一行是那条命令本身').toContain('要执行：echo GUARD-OK')
      expect(帧, '审查模型那句排在后面（是补充，不是主体）').toContain('Guardian 的疑虑')
      expect(帧, '两个答案都在').toContain('允许这一次')
      expect(帧, '★ 默认焦点在「拒绝」上（弹出瞬间那一下 Enter 只能是拒绝）').toMatch(/❯ 2\. 拒绝/)
      /**
       * 「跑了没跑」的记号用**输出行的前缀** `│ GUARD-OK`，不能用裸 `GUARD-OK`：
       * 工具行本身写着命令文本（`◌ bash echo GUARD-OK`），裸断言在「还没跑」的帧上一样能匹配到
       * ——这条判据第一版就是这么红的（红得对：它把「命令文本还在屏上」当成「命令跑过了」）。
       */
      expect(帧, '命令还没跑（确认之前不许有输出）').not.toContain('│ GUARD-OK')

      // `y` 放行（readline 的老习惯；判定与「↑ 到允许 + Enter」是同一条）
      tui.write('y')
      await tui.waitFor((s) => s.includes('│ GUARD-OK'), 30_000, '命令真跑出来的输出')
      await tui.waitFor((s) => s.includes('工具跑完了'), 30_000, '模型收到工具结果')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)

  /**
   * **`本会话总是允许` 在 TUI 上是真按钮**（刀67）。此前 TUI 的确认只有两档（允许这一次 / 拒绝）：
   * `permissionOptionsFor` 早就投影出 `allow-session`，但那条结构化通道只在 `daluo serve` 有呈现面，
   * CLI/TUI 走的是 legacy 布尔 `askUser`——于是「会话授予」在交互式入口**是一句空承诺**
   * （`spec/policy.md` 里那句「TUI 只给两档，所以 `可会话记忆: true` 读不出效果」正是这个缺口）。
   *
   * 这条判据盯三件事，缺一件这一刀就没做成：
   * ① 确认条上**真摆出三档**（允许一次 / 本会话总是允许 / 拒绝），默认焦点仍落在末位「拒绝」；
   * ② 按 `2` 选中**第二项**（`allow-session`）而不是「拒绝」——这是本刀修的那个真实误触面：
   *    改前按键**按位置取义**（`[0]` 允许 / `[1]` 拒绝），多出第三档之后 `2` 会被按成拒绝；
   * ③ 第二次调用**同一个工具不再弹确认条**、直接跑（dispatch 的读门 `sessionGrants` 接上了）。
   *    判据全程只按了一次键：若第二次还问，`PERM-2-DONE` 永远等不到。
   *
   * 会话用 `read-only` 档起（这是**唯一**能确定弹得出确认条的档）：
   * `danger-full` 下 bash 一律自动放行；`workspace` 下「只读安全白名单之外的程序」是否自动放行取决于
   * **本机沙箱后端**（`enableBashSandbox && hasActiveSandbox()`，mac 的 seatbelt 探针是通的 ⇒ 这台机器上
   * 也自动放行，第一版判据就是这么红的：两条命令一声不响全跑了）。命令用 `awk` 而非 `echo`：`echo` 在
   * `SAFE_READONLY_PROGRAMS` 里，任何低档都自动放行。见 `mock-llm.mjs` 的 `tool-twice` 那段注释。
   */
  it('★ 刀67：确认条摆出「本会话总是允许」；按 2 之后**同一个工具第二次不再问**', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('tool-twice')
    const tui = startTui(cwd, home, mock.port, { DALUO_PROFILE: 'read-only' })
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('跑两条命令')

      await tui.waitFor((s) => s.includes('需要你确认') && s.includes('awk'), 40_000, '确认条上屏')
      const 帧 = tui.screen()
      /**
       * 先判**第二档**（本刀的存在理由）：退回布尔确认通道时它根本不在屏上——这条判据的变异验证
       * 就是这么红的（把 `askPermission` 摘掉 ⇒ 只剩「允许这一次 / 拒绝」两档）。
       */
      expect(帧, '★ 第二档：本会话总是允许（本刀的存在理由）').toContain('2. 本会话总是允许')
      expect(帧, '★ 第一档：放这一次').toContain('1. 允许一次')
      expect(帧, '★ 第三档：总是允许（写进设置，刀67b）').toContain('3. 总是允许（写进设置）')
      expect(帧, '★ 末档：拒绝（恒在末位）').toContain('4. 拒绝')
      // 「改后批准」没有呈现面（TUI 没地方编辑输入），请求方给了也不该摆上来
      expect(帧, 'modify 档被过滤掉了').not.toContain('改后批准')
      expect(帧, '★ 默认焦点在「拒绝」上（弹出瞬间那一下 Enter 只能是拒绝）').toMatch(/❯ 4\. 拒绝/)
      expect(帧, '第一条还没跑（确认之前不许有输出）').not.toContain('PERM-1-DONE')

      // 按 `2` = 第二档（`allow-session`）。改前这里会按成「拒绝」，于是 PERM-2 永远跑不出来。
      tui.write('2')
      await tui.waitFor((s) => s.includes('PERM-1-DONE'), 30_000, '第一条真跑了')
      // ★ 第二刀：**不再问**（判据全程只按过上面那一次键），且第二条真跑出了它自己的输出
      await tui.waitFor((s) => s.includes('PERM-2-DONE'), 30_000, '第二条不再问就跑了')
      await tui.waitFor((s) => s.includes('两条都跑完了'), 30_000, '本回合收尾')
      // ★ 第二次调用没留下第二条确认条：取**整屏**判（`screen()` 只有变了的行，负控在上面是空的）
      const 收尾帧 = await tui.整屏()
      expect(收尾帧, '第二刀没再弹确认条（连「本会话总是允许」那一档都不该在屏上）').not.toContain('本会话总是允许')
      expect(收尾帧, '两条输出都在（都在才说明第二刀真跑了）').toContain('PERM-2-DONE')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * **「总是允许（写进设置）」在 TUI 上是真按钮**（刀67b）：会话授予只活到进程结束，而真实的
   * 「同一件事每天问一遍」要的是**写进设置**（刀66 那张表的读侧早就在，缺的是写侧）。
   *
   * 这条判据盯三件事：
   * ① 确认条上摆出第三档，且**说明里写明落点**（`permission.rules`）——写设置这件事必须可追溯；
   * ② 按 `3` 之后这一次真跑，**同一条命令**的第二次调用不再问（规则已进 policy 那份活数组）；
   * ③ **盘上真有那条规则**，且它的范围就是用户看到的那条命令（`prefix` 是整条命令，
   *    不是首词 `awk`——按首词写等于顺手放开了整个解释器）。
   *
   * *为什么这条用 `tool-same-twice`（同一条命令）而刀67 那条用 `tool-twice`（两条不同命令）*：
   * 会话授予按**工具**记（换了命令也免问），持久规则按**命令前缀**记（换了命令照问）。判据若拿
   * 「两条不同命令」来测这一档，第二次**本来就该问**——第一版就是这么红的（红得对，是我的前提错了）。
   */
  it('★ 刀67b：第三档「总是允许（写进设置）」⇒ 规则落盘 + 同一条命令第二次不再问', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('tool-same-twice')
    const tui = startTui(cwd, home, mock.port, { DALUO_PROFILE: 'read-only' })
    const 设置 = join(home, '.config', 'daluo', 'settings.json')
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('跑两条命令')

      await tui.waitFor((s) => s.includes('需要你确认') && s.includes('awk'), 40_000, '确认条上屏')
      const 帧 = tui.screen()
      expect(帧, '★ 第三档在屏上').toContain('3. 总是允许（写进设置）')
      expect(帧, '★ 说明里写明落点（写设置这件事必须可追溯）').toContain('permission.rules')
      expect(帧, '★ 说明里写明怎么撤销').toContain('撤销')

      tui.write('3')
      await tui.waitFor((s) => s.includes('PERM-DONE'), 30_000, '第一条真跑了')
      await tui.waitFor((s) => s.includes('两条都跑完了'), 30_000, '本回合收尾')
      // ★ 「第二次没问」的判据是**跑了两遍**：命令文本里没有 `PERM-DONE`（mock 侧拼出来的），
      //   所以每出现一次就是真跑了一次。若第二次又弹了确认条，这屏就只有一次、并停在等按键上。
      const 收尾帧 = await tui.整屏()
      expect((收尾帧.match(/PERM-DONE/g) ?? []).length, '★ 同一条命令跑了两遍（第二次没问）').toBe(2)

      const 盘 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(盘.values?.['permission.rules'], '★ 盘上真有那条规则').toEqual([
        { action: 'allow', tool: 'bash', prefix: `awk 'BEGIN{print "PERM-" "DONE"}'` },
      ])
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * **`/permissions`：看现在什么不被问**（刀69，`spec/permission-response.md` 演进「刀69」）。
   *
   * 刀67b 让规则**写得进去**了（确认条上点一下「总是允许（写进设置）」），但在终端里**看不见、删不掉**
   * ——想反悔只能去开编辑器找设置文件。一个只能加不能减的权限表迟早会变成「上次点错了，现在一直不问」。
   *
   * 这条判据钉三件事：
   * ① 列出的是**生效的那份**（两条都在，编号与 `规则描述` 的形状一致，删的用法就写在组标题上）；
   * ② `rm 2` 的回执说清**方向**——删掉的是一条 `deny` 就是「放宽」（同一句「已删掉」在两种方向下
   *    后果相反，回执不说清等于让用户自己猜）；
   * ③ **盘上真的少了一条**，且再列时表里也确实没有它了（只改文件不改内存会是另一种谎：
   *    用户以为删了，本会话还在按旧规则免问）。
   */
  it('★ 刀69：`/permissions` 列出生效的规则；`rm <序号>` 从内存与设置里一起删掉', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 设置 = join(home, '.config', 'daluo', 'settings.json')
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(设置, JSON.stringify({
      version: 1,
      values: {
        'permission.rules': [
          { action: 'allow', tool: 'bash', prefix: 'npm test' },
          { action: 'deny', tool: 'bash', prefix: 'git push' },
        ],
      },
    }), 'utf8')
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('/permissions')
      await tui.waitFor((s) => s.includes('1. allow bash'), 20_000, '规则表上屏')
      const 首帧 = 消息区(tui.screen())
      expect(首帧, '★ 两条都在（编号 + 规则描述的形状）').toContain('2. deny bash ← git push')
      expect(首帧, '★ 删的用法就在这一组标题上').toContain('/permissions rm <序号>')
      expect(首帧, '★ 空的那一组要说清（一片空白看起来像没查到）').toContain('本会话：没有授予')
      expect(首帧, '标题里的计数与条目数一致').toContain('设置里 2 条规则')

      await tui.发命令('/permissions rm 2')
      await tui.waitFor((s) => s.includes('已删掉第 2 条'), 20_000, '删除回执')
      expect(消息区(tui.screen()), '★ 删掉一条 deny = 放宽，回执必须这么说').toContain('放宽')
      const 盘 = JSON.parse(await readFile(设置, 'utf8')) as { values?: Record<string, unknown> }
      expect(盘.values?.['permission.rules'], '★ 盘上真的只剩第一条')
        .toEqual([{ action: 'allow', tool: 'bash', prefix: 'npm test' }])

      // 再列：**生效的那份**里也少了（只改文件不改内存 ⇒ 本会话还在按旧规则免问）。
      // 先 `/clear`：上面那条删除回执自己就带着 `git push`（「已删掉第 2 条：deny bash ← git push」），
      // 不清屏的话**负控量到的是那条回执**，删得对不对它都会红/绿（假绿的一种）。
      await tui.发命令('/clear')
      await sleep(400)
      await tui.发命令('/permissions')
      await tui.waitFor((s) => s.includes('设置里 1 条规则'), 20_000, '删后再列')
      const 再帧 = 消息区(tui.screen())
      expect(再帧, '★ 剩下的那条还在').toContain('1. allow bash ← npm test')
      expect(再帧, '★ 内存那份也删了（否则表里还有第 2 条）').not.toContain('git push')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * **`/lessons`：把反复踩的坑摆出来**（刀75，`spec/tui.md` 第 75 条）。
   *
   * 为什么这条值得真起 pty：候选**是不是从这个 cwd 的会话目录里挖出来的**，只有让 TUI 自己去读那个目录
   * 才说得清（纯函数测试里目录是我给的，路径对不对它答不了）。所以这一条故意把两份「同一个坑」的会话
   * 放在 `<cwd>/.daluo/sessions/` 里，然后只用键盘要求它列出来。
   *
   * 四条判据：
   * ① 抬头**说清扫了几份**（漏扫时「没挖到」不等于「没有」）；
   * ② cue 是人话（「要 edit 一个没读过的文件」），不是我编的错原文；
   * ③ **证据带文件名与 seq** 上屏（只读面板只画 `label`/`describe`，塞进 `value` 就一个字都不显示）；
   * ④ 这一条**不采纳**：被挖的那两份日志一个字节不变，也没有凭空多出 `CLAUDE.md`/`AGENTS.md`
   *    （采纳动作是刀77 那一刀的事，判据在下面那条）。
   */
  it('★ 刀75：`/lessons` 跨会话归并同一处硬失败，证据指回文件与 seq（这一步不采纳）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 会话目录 = join(cwd, '.daluo', 'sessions')
    await mkdir(会话目录, { recursive: true })
    /** 造一份「改文件前没 read」的真会话（seq 单调、checksum 由 EventLog 写）。 */
    const 造会话 = async (名字: string): Promise<void> => {
      const log = await EventLog.create(join(会话目录, 名字))
      const ts = '2026-10-20T00:00:00.000Z'
      await log.append({ sessionId: 's1', seq: log.nextSeq(), ts, type: 'session/created' })
      await log.append({
        sessionId: 's1', seq: log.nextSeq(), ts, type: 'message/assistant',
        content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'edit_file', input: {} }],
      })
      await log.append({
        sessionId: 's1', seq: log.nextSeq(), ts, type: 'tool/result', toolCallId: 'c1',
        output: { error: `edit 需先 read：/p/${名字}.ts` },
      })
    }
    await 造会话('s-a.jsonl')
    await 造会话('s-b.jsonl')
    const 前A = await readFile(join(会话目录, 's-a.jsonl'), 'utf8')
    const 前B = await readFile(join(会话目录, 's-b.jsonl'), 'utf8')

    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('/lessons')
      await tui.waitFor((s) => s.includes('教训候选'), 20_000, '面板打开')
      await tui.waitFor((s) => s.includes('没读过的文件'), 20_000, '候选上屏')
      const 帧 = tui.screen()
      expect(帧, '★ 扫了几份要说出来（否则「没挖到」与「没扫到」分不清）').toMatch(/扫 \d+ 份会话/)
      expect(帧, '★ cue 是人话，不是错误原文').toContain('要 edit 一个没读过的文件')
      expect(帧, '★ 证据指回文件名（同目录的两份都被扫到了）').toContain('s-a.jsonl#3')
      expect(帧, '★ 跨会话归并：不是「当前这一份日志」里的孤例').toContain('2 次 / 2 会话')
      expect(帧, '刀77 起这句话要说清「回车会写进规范」——留着「只读」就是个假承诺').toContain('回车采纳一条')

      // Esc 关掉面板，回到输入区（模态层该让位）
      tui.write('\u001b')
      await sleep(300)

      expect(await readFile(join(会话目录, 's-a.jsonl'), 'utf8'), '★ 只读：被挖的日志一个字节不变').toBe(前A)
      expect(await readFile(join(会话目录, 's-b.jsonl'), 'utf8'), '★ 只读：被挖的日志一个字节不变').toBe(前B)
      expect(existsSync(join(cwd, 'AGENTS.md')), '★ 这一刀不落盘：写回是下一刀的事').toBe(false)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

/**
 * **复制到剪贴板（刀76）**：`/copy` 真把内容写进「系统剪贴板」。
 *
 * pty 里没有真剪贴板，也不该去动用户手上那份（测试冲掉用户剪贴板是副作用）——所以在 `PATH` 前面
 * 摆一个**假的 `pbcopy`**（`cat > $DALUO_TEST_CLIP`），让程序像在真机上一样调它。
 * 这样判据落在**那个文件的内容**上：屏上出现「已复制」只说明它在说话，**剪贴板里真有那段话**才算。
 *
 * 三条判据：
 * ① `/copy` 落的是**原文**（带 ``` 围栏——复制的是 markdown 源，不是渲染后的样子）；
 * ② `/copy code` 只落代码（围栏与正文都不带），且**换了内容**（不是把上一步的结果又写一遍）；
 * ③ 回执说清「复制了什么 · 几行几字」与用的哪个工具。
 */
describe.skipIf(pty === null).concurrent('复制到剪贴板：/copy 真的写进剪贴板（刀76）', () => {
  it('★ `/copy` 落最后一条回复的原文；`/copy code` 只落代码块', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 假bin = join(await tempDir(), 'bin')
    await mkdir(假bin, { recursive: true })
    const 剪贴板 = join(await tempDir(), 'clip.txt')
    const 假pbcopy = join(假bin, 'pbcopy')
    await writeFile(假pbcopy, '#!/bin/sh\ncat > "$DALUO_TEST_CLIP"\n', 'utf8')
    await chmod(假pbcopy, 0o755)

    const mock = await startMock('md')
    const tui = startTui(cwd, home, mock.port, {
      PATH: `${假bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      DALUO_TEST_CLIP: 剪贴板,
    })
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      // 先问一句，拿到一条**带代码块**的回复（mock 的 `md` 模式：一段长正文 + ```ts 里的 MARK31）
      await tui.发命令('给我一段 markdown')
      await tui.waitFor((s) => s.includes('M31段落'), 30_000, '回复上屏')

      await tui.发命令('/copy')
      await tui.waitFor((s) => s.includes('已复制最后一条回复的正文'), 20_000, '复制回执')
      const 原文 = await readFile(剪贴板, 'utf8')
      expect(原文, '★ 剪贴板里是那段正文').toContain('M31段落')
      expect(原文, '★ 原文含围栏（复制的是 markdown 源，不是渲染结果）').toContain('```ts')
      expect(原文, '★ 代码那行也在').toContain('const MARK31')
      expect(tui.screen(), '回执要说清复制了什么、多长').toMatch(/已复制最后一条回复的正文（\d+ 行 · \d+ 字）到剪贴板（pbcopy）/)

      await tui.发命令('/copy code')
      await tui.waitFor((s) => s.includes('已复制最后一条回复的代码块'), 20_000, '代码块回执')
      const 代码 = await readFile(剪贴板, 'utf8')
      expect(代码, '★ 只落代码').toContain('const MARK31')
      expect(代码, '★ 正文一个字都不带').not.toContain('M31段落')
      expect(代码, '★ 围栏也去掉').not.toContain('```')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

/**
 * **粘贴图片（刀72）**：终端里的图有两条路进来，这一条验的是**通道二**（通道一是 `Alt+V` 读系统剪贴板，
 * 它要真剪贴板内容才验得动，pty 里造不出来——那一条靠 `tui-paste-image.test.ts` 的注入面 + 用户实机）。
 *
 * 判据为什么这么切：**「输入区出现了 token」不等于「模型拿到了图」**——中间还有落盘、事件、
 * 投影三道门（`message/user.images` → `planUserImages` → `[text, image_url…]`）。所以真正的断言在
 * mock 的**请求记录**上：要看到 `image_url` 分片且是 data URL。只看屏上 token 是典型的假绿。
 */
describe.skipIf(pty === null).concurrent('粘贴图片：路径 → 输入区 token → 请求里真有 image_url（刀72）', () => {
  it('★ 粘一个图片路径：输入区落 `[图片 #1 1×1 PNG …]`，提交后请求带 `image_url`（data URL）', async () => {
    const cwd = await tempDir()
    const rec = join(await tempDir(), 'rec.jsonl')
    // 真 1×1 PNG（不是只造头：落盘、读回、尺寸解析都要过一遍真字节）
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    )
    const 图 = join(cwd, 'shot.png')
    await writeFile(图, png)
    const mock = await startMock('text', rec)
    const home = await tempDir()
    // 视觉能力位：不声明的话请求侧按 fail-closed 一张都不发（那正是 core 判据里钉住的行为）
    const tui = startTui(cwd, home, mock.port, { DALUO_LLM_VISION: '1' })
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      // bracketed paste 一段**恰好是图片绝对路径**的文本（Finder 复制文件后多数终端粘的就是这个形状）
      tui.write(`\u001b[200~${图}\u001b[201~`)
      await tui.waitFor((s) => s.includes('[图片 #1'), 20_000, '输入区出现图片 token')
      expect(tui.screen(), '★ token 里要带尺寸与体积（终端里没有缩略图，用户靠这一行确认贴的是哪张）').toContain('1×1 PNG')

      tui.write('\r')
      // 同步点打在本轮**独有**的事实上（token 文本）：这一轮之前记录是空的，所以它必然来自本轮
      const 记录 = await 等请求(rec, '[图片 #1', 40_000)
      // 不能在**末笔**记录上断言：这一轮收尾后还有别的请求也打同一个 baseUrl（自动标题 / 记忆提取），
      // 它们不带图 ⇒ 取末笔会随机红（本用例第一次就是这么红的，属于「判据选错了观察点」）。
      // 正确的观察量是**所有请求里那条带图的 user 消息**。
      const 带图 = 记录
        .flatMap((r) => r.body.messages)
        .filter((m) => m.role === 'user' && Array.isArray(m.content) && (m.content as { type?: string }[]).some((p) => p.type === 'image_url'))
      expect(带图.length, '★ 那条 user 消息**就地**变成内容块数组（不是另起一条）').toBeGreaterThan(0)
      const parts = 带图[0]!.content as { type: string; text?: string; image_url?: { url: string } }[]
      expect(parts[0]?.type).toBe('text')
      expect(parts[0]?.text, '用户那句话（这里就是 token 本身）原样在').toContain('[图片 #1')
      const 图分片 = parts.filter((p) => p.type === 'image_url')
      expect(图分片.length, '★ 真发出了一张图').toBe(1)
      expect(图分片[0]?.image_url?.url.startsWith('data:image/png;base64,'), 'data URL 形态（OpenAI 兼容端收这个）').toBe(true)
      // 字节是**落盘那一份**（复制到 artifact 目录），不是原路径：两条路径都解出来比对 base64
      expect(图分片[0]?.image_url?.url).toContain(png.toString('base64'))
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

})

/**
 * **采纳一条教训：真的写进规范文件的生成块**（刀77，`spec/tui.md` 第 77 条）。
 *
 * 判据为什么落在**文件**上：屏上出现「已采纳」什么都不能证明——回执是壳体自己打的字，它可以照样在
 * 「其实一个字节都没写」的时候出现在屏上（同 `/copy` 那条负控）。所以这里读的是 `CLAUDE.md` 本身：
 * 块标记在不在、那条 bullet 在不在、块外原有规范有没有被改、以及**同一段再采纳一次文件是否原封不动**。
 *
 * 为什么必须是真 pty：这一段跨了「面板光标 → 回车 → 装配方重挖 → 挑规范文件 → 原子写」五跳，
 * 单测里每一跳都是我注入的，路径对不对它答不了（刀75 那条注释里同一个理由）。
 */
describe.skipIf(pty === null).concurrent('采纳教训：/lessons 回车写进 CLAUDE.md 的生成块（刀77）', () => {
  it('★ 刀77：`/lessons` 回车 ⇒ 真写进 CLAUDE.md 的生成块；再采纳一次文件原封不动', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 会话目录 = join(cwd, '.daluo', 'sessions')
    await mkdir(会话目录, { recursive: true })
    const 原文 = '# 这个项目的规范\n\n## 三纪律\n\n1. 先读后改\n'
    await writeFile(join(cwd, 'CLAUDE.md'), 原文, 'utf8')
    /** 两份会话踩同一个坑（跨会话才叫「反复」，一份是孤例）。 */
    const 造会话 = async (名字: string): Promise<void> => {
      const log = await EventLog.create(join(会话目录, 名字))
      const ts = '2026-10-20T00:00:00.000Z'
      await log.append({ sessionId: 's1', seq: log.nextSeq(), ts, type: 'session/created' })
      await log.append({
        sessionId: 's1', seq: log.nextSeq(), ts, type: 'message/assistant',
        content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'edit_file', input: {} }],
      })
      await log.append({
        sessionId: 's1', seq: log.nextSeq(), ts, type: 'tool/result', toolCallId: 'c1',
        output: { error: `edit 需先 read：/p/${名字}.ts` },
      })
    }
    await 造会话('s-a.jsonl')
    await 造会话('s-b.jsonl')

    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      // 第一次采纳：光标默认在第 0 条上，直接回车
      await tui.发命令('/lessons')
      await tui.waitFor((s) => s.includes('没读过的文件'), 20_000, '候选上屏')
      tui.write('\r')
      await tui.waitFor((s) => s.includes('已采纳进 CLAUDE.md'), 20_000, '采纳回执')

      const 写完 = await readFile(join(cwd, 'CLAUDE.md'), 'utf8')
      expect(写完, '★ 回执说了但文件里没有块标记').toContain('<!-- daluo:lessons:start')
      expect(写完, '★ 缺结束标记：块就没法整段回滚').toContain('<!-- daluo:lessons:end -->')
      expect(写完, '★ 那个块少了标题，读文件的人不知道这段是生成的').toContain('## 本仓教训')
      expect(写完, '★ 采纳的内容不是挖出来的那条').toContain('- **要 edit 一个没读过的文件**')
      expect(写完, '★ 证据没进文件（被质疑时没人翻得回去）').toContain('s-a.jsonl#3')
      expect(写完.startsWith(原文), '★ 块外原有规范被改动了').toBe(true)

      // 第二次采纳同一条：文件必须**原封不动**（幂等），回执要说明「没重复写」
      await tui.发命令('/lessons')
      await tui.waitFor((s) => s.includes('没读过的文件'), 20_000, '候选再上屏')
      tui.write('\r')
      await tui.waitFor((s) => s.includes('没重复写'), 20_000, '幂等回执')
      expect(await readFile(join(cwd, 'CLAUDE.md'), 'utf8'), '★ 第二次采纳把文件写了第二遍').toBe(写完)
      // 只该有一个块（重复采纳不许另起一个块）
      expect(写完.match(/<!-- daluo:lessons:start/g), '★ 文件里出现了两个块').toHaveLength(1)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

/**
 * **首屏不该被一条系统回执赶走**（刀78，用户实机截图：「设置 theme 之后，顶上就没内容了」）。
 *
 * 判据为什么必须真起 pty：这一屏的形状是「卡片行数 + 旁白行数 + 补多少空行」三者算出来的，
 * 单测能钉住 `bodyLines`/`bodyRows` 各自的分支，但「37 行终端里第一行非空到底落在第几行」
 * 只有整帧才能量（旧实况：一行回执贴底、上面三十多行空白）。
 *
 * 三条判据：① 卡片仍在（含品牌行与「试试」）；② 回执也在（不是二选一）；③ **首屏是贴顶的**——
 * 第一个非空行在上部（下沿对齐时它会在三十多行之后，正是用户圈出来的那片空白）。
 */
describe.skipIf(pty === null).concurrent('首屏与系统回执：切主题后顶上仍有内容（刀78）', () => {
  it('★ 空会话里 `/theme light` ⇒ 卡片与回执都在，且仍是贴顶的首屏', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 37, 118)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')
      await tui.waitFor((s) => s.includes('◆ 大罗 daluo'), 20_000, '首屏卡片')

      await tui.发命令('/theme light')
      await tui.waitFor((s) => s.includes('现在用浅色'), 20_000, '切主题回执')

      const 帧 = tui.screen()
      expect(帧, '★ 首屏卡片被一条回执赶走了（用户实机看到的就是这一屏空）').toContain('◆ 大罗 daluo')
      expect(帧, '★ 「试试」那几行也要在（卡片是完整的一张，不是个空框）').toContain('试试')
      expect(帧, '★ 回执没了').toContain('现在用浅色')
      // 贴顶：第一个非空行落在上部。下沿对齐时它是「37 行里的最后几行」，与用户截图那片空白同形
      const 行们 = 帧.split('\n')
      const 首 = 行们.findIndex((l) => l.replace(/^\s*[│╭╰─]?\s*/u, '') !== '')
      expect(首, `★ 顶上三十多行空白（第一个非空行在第 ${首} 行）`).toBeLessThan(6)
      // 顺序：卡片在上、回执在下（反了就是「回执顶掉了卡片」的另一种写法）
      expect(帧.indexOf('◆ 大罗 daluo')).toBeLessThan(帧.indexOf('现在用浅色'))
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

/**
 * **终端尺寸变了，版式要跟着变**（刀79，用户实机截图：确认条挂着时「顶部没有东西」，
 * 顶上只剩一条分隔线——表头那一行不见了）。
 *
 * 根因不在版式算式里，而在**尺寸是从哪儿读的**：`app.ts` 每帧现读 `stdout.rows/columns`，
 * 而 resize 本身**不触发 React 重渲染**（实测：确认条挂着静置 1.2s，pty 收到 0 字节）；
 * ink 那一侧也不救（`calculateLayout` 只 `setWidth`，resize 时把上一份内容重画一遍）。
 * 于是「33 行终端缩到 32 行」之后，帧仍是 33 行 ⇒ 33 行进 32 行终端 ⇒ 终端向上滚一行
 * ⇒ **表头被挤出屏幕**，而屏上其余部分看起来都正常（这正是用户截到的样子）。
 *
 * 为什么非得真起 pty：`height`、`内容宽` 都是从 `stdout.rows/columns` 派生的一串数，
 * 单测里没有那两条流可以拉；「缩矮之后第一行还是不是表头」也只有整帧能量。
 *
 * 四条判据（缩矮 / 再缩 / 拉高 / 收窄各一条）：**整帧行数恒等于终端行数、第一行恒是表头**；
 * 宽度那一格顺带判分隔线宽（`内容宽` 跟着列数走，不是停在旧值）。
 */
describe.skipIf(pty === null).concurrent('终端尺寸变了，版式跟着走（刀79）', () => {
  it('★ 确认条挂着时缩矮/拉高/收窄 ⇒ 表头不被挤出屏幕、整帧行数跟着终端', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('guardian-review')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    /**
     * 帧内的可见行（去掉行尾空行）。**只对「整屏写」成立**：resize 之后 ink 写的是整帧
     * （`str !== previousOutput` 走 `eraseLines` + 全量），而增量写只发变过的行——判行数必须等整帧。
     */
    const 行们 = (s: string): string[] => {
      const 行 = s.split('\n').map((l) => l.replace(/\r$/, ''))
      while (行.length > 0 && (行[行.length - 1] ?? '').trim() === '') 行.pop()
      return 行
    }
    /** 改尺寸并等**整帧**落定：行数对上才算这一帧到了（半帧/增量帧一律不作数）。 */
    const 改尺寸 = async (cols: number, rows: number): Promise<string[]> => {
      tui.resize(cols, rows)
      let 末: string[] = []
      const t0 = Date.now()
      while (Date.now() - t0 < 10_000) {
        await sleep(100)
        const 帧 = 行们(tui.screen())
        if (帧.length === rows && (帧[0] ?? '').includes('daluo TUI ·')) { 末 = 帧; break }
        末 = 帧
      }
      return 末
    }
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('看看待办')
      await tui.waitFor((s) => s.includes('需要你确认'), 40_000, '确认条上屏')

      // ① 缩矮（用户那一屏：34 → 32）。表头被挤掉时这里第一行是分隔线
      const 矮 = await 改尺寸(110, 32)
      expect(矮.length, '★ 整帧行数没跟着终端走（帧比终端高一行 ⇒ 顶部被滚掉）').toBe(32)
      expect(矮[0], '★ 表头被挤出屏幕了——顶上只剩分隔线，正是用户截图那一屏').toContain('daluo TUI ·')
      expect(矮.at(-1), '状态栏仍在该在的最后一行（缩的是消息区）').toContain('↑↓ 选择')
      expect(矮.join('\n'), '确认条本身还在（缩矮不该把等你按键的那块弄丢）').toContain('需要你确认')

      // ② 再缩两格：行数继续跟着走（不是「修好了 32 这一格」）
      const 更矮 = await 改尺寸(110, 30)
      expect(更矮.length, '★ 再缩两格后整帧行数没跟上').toBe(30)
      expect(更矮[0], '★ 再缩两格后表头没了').toContain('daluo TUI ·')

      // ③ 拉高：也要长回来（只处理缩、不处理长，等于把下面的行空着）
      const 高 = await 改尺寸(110, 36)
      expect(高.length, '★ 拉高后整帧没长到 36 行').toBe(36)
      expect(高[0], '★ 拉高后表头没了').toContain('daluo TUI ·')

      // ④ 收窄：`内容宽` 也得跟着列数走（停在旧值 ⇒ 超宽行被 ink 折一行 ⇒ 又吃掉表头）
      const 窄 = await 改尺寸(80, 36)
      expect(窄.length, '★ 收窄后整帧行数变了（超宽行折出来了）').toBe(36)
      expect(窄[0], '★ 收窄后表头没了').toContain('daluo TUI ·')
      const 线宽 = (窄[1] ?? '').trim().length
      expect(线宽, `★ 分隔线还是旧宽度（${线宽} 列）——内容宽没跟着列数变`).toBe(80 - 2 * 2)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

/**
 * **滚过之后，屏上要说清「我在看第几行」**（刀80）。
 *
 * 缺口：alt screen 没有 scrollback（刀7 的取舍），所以「我滚到哪儿了、下面还有多少」在屏上
 * **一个字都没有**——按了两下 `PgUp` 只能凭记住刚才那一屏来找位置。
 *
 * 判据不能只判「屏上有 ↕ 这个字形」（那是空话：`↕ 0–0/0` 也满足）。三个数各有**独立来源**：
 * ① 可见行数 28 = 版式契约（34 行终端 − 表头/表头线/空行/输入区线/状态栏 5 行 − 输入区自己 1 行）；
 * ② 总行数 44 = 这一屏真有的行（用户 1 + 空 1 + `● 先看结果：` 1 + 空 1 + 40 个列表项）；
 * ③ 窗口顶跟着**内容**走：到顶那一帧屏上必须有 `LONG-1`、且**没有** `LONG-40`。
 *
 * 为什么内容判据要拿 `整屏()` 而不是 `screen()`：ink 每帧只写变了的行，增量帧里「某行不见了」
 * 根本判不了（它本来就不在帧里）。
 *
 * 另一条踩过的坑：`整屏()` 那套「顶出去一格再顶回来」在刀79 之后拿到的帧**未必是整屏**
 * （表头行内容没变就不重画），所以别拿它的行号去数「消息区有几行」——那会把残留的
 * 分隔线算成一行（实测多算 2 行，红在这里，而读数本身是对的）。
 */
describe.skipIf(pty === null).concurrent('消息区滚动位置读数（刀80）', () => {
  it('★ 滚过之后状态栏报「第几到第几行 / 共几行」，回底后整段消失', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('long')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    /**
     * 一屏消息区能画多少行：**版式契约**（`layout.ts` 的 `CHROME_ROWS` = 表头/表头线/空行/
     * 输入区线/状态栏 5 行，**不含输入区自己那一行**，它走 `bodyHeight` 的 `extra`）。
     * 写成算式而不是从帧里数：读数与实画要是都用帧来对，两边一起错的时候这条就绿了。
     */
    const 可见 = 34 - 5 - 1
    /** 状态栏那一行（整屏帧的最后一条非空行）里的滚动读数。 */
    const 读数 = (s: string): { 首: number; 末: number; 总: number } | null => {
      const 行 = s.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '')
      const m = /↕ (\d+)–(\d+)\/(\d+)/u.exec(行.at(-1) ?? '')
      return m === null ? null : { 首: Number(m[1]), 末: Number(m[2]), 总: Number(m[3]) }
    }
    /** 整屏帧（判「屏上有没有 X」必须用它，见上面那段坑）。 */
    const 帧 = async (): Promise<string> => await tui.整屏()
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('给我一屏长内容')
      await tui.waitFor((s) => s.includes('LONG-40'), 40_000, '长回答画完')

      // ① 吸底（刚跑完一轮＝在底部）：这一格不该出现，屏上最后一行内容在
      const 底 = await 帧()
      expect(底, '★ 在底部时不该有滚动读数（常态不该常驻一个 ↕）').not.toContain('↕')
      expect(底, '吸底时屏上该有最后一行内容').toContain('LONG-40')

      // ② 按一下 PgUp（整页）：读数出现，三个数各自对得上；窗口顶真的到了第 1 行
      tui.write('\x1b[5~')
      await tui.waitFor((s) => s.includes('↕'), 10_000, '滚动读数')
      // 读数会先带着旧的/中间的总行数出现一帧；等它稳定到 44 再取整屏
      // （macOS CI 实测：只等 `↕` 会读到 43，晚一帧才是 44）。
      await tui.waitFor((s) => /↕ \d+–\d+\/44/u.test(s), 10_000, '总行数稳定到 44')
      const 顶帧 = await 帧()
      const 滚过 = 读数(顶帧)
      expect(滚过, '读数没解析出来').not.toBeNull()
      expect(滚过!.首, '★ 44 行、一屏 28 行 ⇒ 一次 PgUp 就到底顶了，首行必须是 1').toBe(1)
      expect(滚过!.末, `★ 读数说看到第 ${滚过!.末} 行；一屏只有 ${可见} 行`).toBe(可见)
      expect(滚过!.总, '★ 总行数不是屏上真行数（用户 1 + 空 1 + ● 1 + 空 1 + 40 项 = 44）').toBe(44)
      expect(顶帧, '★ 内容静止时却报「新 N 行」——这一格不是给「你下面本来就有几十行」用的，只给新来的').not.toContain('新')
      expect(顶帧, '★ 滚到顶了屏上还画着 LONG-40——读数在说假话').not.toMatch(/LONG-40(?!\d)/u)
      expect(顶帧, '★ 滚到顶了屏上却没有 LONG-1——内容是假的').toMatch(/LONG-1(?!\d)/u)

      // ③ 按一下 PgDn（整页）：回到底 ⇒ 整段消失（`follow` 真回来了，不是留一个冻住的数）
      tui.write('\x1b[6~')
      await tui.waitFor((s) => !s.includes('↕'), 10_000, '回底后读数消失')
      const 回 = await 帧()
      expect(回, '★ 回到底部了读数还挂着').not.toContain('↕')
      expect(回, '回底之后最后一行内容该在（吸底语义没坏）').toContain('LONG-40')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

/**
 * **「自己回答」那一行能改中间的字**（刀81）。
 *
 * 为什么要真起 pty：纯状态机的判据已经证明「光标移动 + 插入落在光标处」，但进不到屏上的那一格——
 * 中间还隔着 ink 的键归一化（`\u001b[D` 得被认成 `leftArrow`）、`promptKey` 的全吞分派、
 * 以及 `自由行窗口` 的横向开窗。更要紧的是**用户当时看得见什么**：光标在中间而屏上还显示
 * 后半句，等于你改了哪儿自己都不知道。
 *
 * 缺口现场：此前这一格只能末尾追加 / 末尾退格（`←→` 什么都不做），打错中间一个字只能全删重打。
 */
describe.skipIf(pty === null).concurrent('提问块「自己回答」的光标（刀81）', () => {
  it('★ 打错中间一个字：`←` 移过去、插入落在光标处，模型收到的是改过的整句', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('ask')
    const tui = startTui(cwd, home, mock.port)
    /** 自由行那一行（`❯` 起头、含 `▏`）——增量帧里它每次按键都变，所以一定在。 */
    const 自由行 = (s: string): string =>
      s.split('\n').map((l) => l.replace(/\r$/, '')).find((l) => l.includes('▏') && l.includes('❯')) ?? ''
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('帮我选一个包管理器')
      await tui.waitFor((s) => s.includes('模型在问你'), 30_000, '提问块上屏')

      // Tab 进「自己回答」，打一句打错的（少了那个 `e`）
      tui.write('\t')
      await sleep(120)
      tui.write('my-own-answr')
      await tui.waitFor((s) => 自由行(s).includes('answr'), 10_000, '自由行收到整句')
      expect(自由行(tui.screen()), '打完之后光标在末尾').toMatch(/answr▏/u)

      // `←` 一格：光标退到 `r` 前面（屏上要真的看得出来）
      tui.write('\u001b[D')
      await tui.waitFor((s) => /answ▏r/u.test(自由行(s)), 10_000, '光标移到 r 之前')
      expect(自由行(tui.screen()), '★ 光标没动——那这一刀等于没做').toMatch(/answ▏r/u)

      // 插入 `e`：落在光标处 ⇒ `answe▏r`（光标把 `answer` 劈开，这正是「插在中间」的硬证据）
      tui.write('e')
      await tui.waitFor((s) => 自由行(s).includes('answe▏r'), 10_000, '插入落在光标处')
      expect(自由行(tui.screen()), '★ 插到了末尾（`answre▏`）——那不是光标编辑').toMatch(/answe▏r/u)

      // 提交：模型收到的是**这一整句**
      tui.write('\r')
      await tui.waitFor((s) => s.includes('my-own-answer') && s.includes('收到'), 30_000, '模型收到改过的整句')
      expect(tui.screen(), '会话日志与屏上同一份答案').toContain('my-own-answer')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)
})

/**
 * **`Ctrl+F` 在消息区里找一句话**（刀82）。
 *
 * 缺口现场：alt screen 没有 scrollback（刀7），找东西只能 `PgUp` 一页一页翻；刀80 的 `↕ 12–33/128`
 * 告诉了你「在哪一屏、共多少」，但它答不了「你要找的那句在第几行」。`Ctrl+R` 找的是**输入历史**、
 * `/resume` 找的是**会话**——屏上那些字一个都搜不了。
 *
 * 判据里那两个数是**独立来源**（不是从实现里抄的）：
 * `1/1`——`LONG-5` 在 mock 的 40 项里只有一条；`1/11`——`LONG-2` 命中 11 条
 * （`LONG-2` 自己 + `LONG-20..29`）。
 */
describe.skipIf(pty === null).concurrent('消息区搜索（刀82）', () => {
  it('★ `Ctrl+F` 搜到就跳过去、`↑` 翻命中、`Esc` 回原位、`Enter` 把位置留下', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const mock = await startMock('long')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    /** 整屏帧（判「某行在不在」必须用它：增量帧里「不在了」根本判不了）。 */
    const 帧 = async (): Promise<string> => await tui.整屏()
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')
      await tui.发命令('给我一屏长内容')
      await tui.waitFor((s) => s.includes('LONG-40'), 40_000, '长回答画完')

      // ① `Ctrl+F` 打开：输入区上方多出那一行，且明说「还没输入」
      tui.write('\u0006')
      await tui.waitFor((s) => s.includes('输入关键词'), 10_000, '搜索提示行上屏')
      expect(tui.screen(), '提示行要有查询框与退出口').toContain('/ ')
      expect(tui.screen()).toContain('Esc')

      // ② 打一条只有一处命中的词：视口**真的跳过去**（`LONG-5` 在靠顶的地方，跳过去之后
      //    屏上该看得见 `LONG-1`、看不见 `LONG-40`）
      tui.write('LONG-5')
      await tui.waitFor((s) => s.includes('命中 1/1 ·'), 10_000, '唯一命中')
      // 高亮（刀83）不在这里判：ink/chalk 自己就在用 `\u001b[7m`，raw 流的「有/没有」做不成对照
      //（上一版就是这里假红的）。它改在 `tui-chrome.test.ts` 里对**纯函数 `bodyRows`** 判接线。
      const 跳后 = await 帧()
      expect(跳后, '★ 屏上没滚过去——读数说「找到了」，眼睛却还在原地').toMatch(/LONG-1(?!\d)/u)
      expect(跳后, '★ 滚到顶了屏上还画着 LONG-40').not.toMatch(/LONG-40(?!\d)/u)
      expect(跳后, '不在底部 ⇒ 状态栏该有滚动读数（刀80）').toContain('↕')

      // ③ `Esc` 取消 = **回到打开前**（底部）
      tui.write('\u001b')
      await tui.waitFor((s) => !s.includes('输入关键词') && !s.includes('命中'), 10_000, '提示行收掉')
      const 取消后 = await 帧()
      expect(取消后, '★ 取消之后没回到底部').toMatch(/LONG-40(?!\d)/u)
      expect(取消后, '回到底部 ⇒ 滚动读数该消失').not.toContain('↕')

      // ④ 再搜一次：`LONG-2` 命中 11 条（`LONG-2` + `LONG-20..29`），`↑` 翻到更早一条
      tui.write('\u0006')
      await tui.waitFor((s) => s.includes('输入关键词'), 10_000, '第二次打开')
      tui.write('LONG-2')
      await tui.waitFor((s) => s.includes('命中 1/11 ·'), 10_000, '前缀命中 11 条')
      tui.write('\u001b[A')
      await tui.waitFor((s) => s.includes('命中 2/11 ·'), 10_000, '↑ 翻下一条')

      // ⑤ `Enter` 留下：提示行收掉，但**位置不回原位**（`LONG-3` 在靠顶处，留下之后顶上仍在）
      tui.write('\u001b') // 先 Esc 回原位，避开上面那 11 条的窗口
      await tui.waitFor((s) => !s.includes('命中'), 10_000, '第二次收掉')
      tui.write('\u0006')
      await tui.waitFor((s) => s.includes('输入关键词'), 10_000, '第三次打开')
      tui.write('LONG-9') // `LONG-3` 会连 `LONG-30..39` 一起命中，取一条真唯一的
      await tui.waitFor((s) => s.includes('命中 1/1 ·'), 10_000, '唯一命中')
      tui.write('\r')
      await tui.waitFor((s) => !s.includes('命中'), 10_000, 'Enter 后提示行收掉')
      const 留下 = await 帧()
      expect(留下, '★ Enter 之后视口弹回底部了——「留下」没生效').not.toMatch(/LONG-40(?!\d)/u)
      expect(留下, '停在原地时状态栏仍该说清位置').toContain('↕')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

describe.skipIf(pty === null).concurrent('翻着历史时新内容到了（刀84）', () => {
  it('★ 上滚之后模型还在输出 ⇒ 读数缀上「新 N 行」；回底整段消失、内容真的到了底', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // 真流式的长回答（每项 80ms，40 项 ≈ 3.2s）：判「翻到一半内容还在往里长」得有这件事，
    // 一次性回复做不到——回复落地时 `follow` 还是 true，视口早就吸底了。
    const mock = await startMock('stream-long', undefined, undefined, { MOCK_LLM_STEP_MS: '80' })
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    /** 状态栏（整屏帧最后一条非空行）里的「新 N 行」。 */
    const 新行数 = (s: string): number | null => {
      const 行 = s.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '')
      const m = /↕ (\d+)–(\d+)\/(\d+) · 新 (\d+) 行/u.exec(行.at(-1) ?? '')
      return m === null ? null : Number(m[4])
    }
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('慢慢说')
      // 先等流真跑起来、且内容已经**多到能滚**（34 行终端里消息区 28 行 ⇒ 要过 28 行才有得滚）
      await tui.waitFor((s) => s.includes('LONG-30'), 40_000, '流到 LONG-30（已高过一屏）')

      // ① 上滚（整页）：读数出现。
      // **这里不断言「还没有新行数」**——流式期间「刚上滚那一瞬」根本抓不住（每帧都在长，
      // `waitFor` 一返回就已经过了几帧，第一版就是这么假红的）。「静止时不许说」由刀80 那条
      // 用例的 `long`（一次性回复、上滚后内容不动）当对照，两边合起来才是一个完整的前后。
      tui.write('\x1b[5~')
      await tui.waitFor((s) => s.includes('↕'), 10_000, '滚动读数')

      // ② 流继续：读数缀上「新 N 行」（每一帧都会变，等到一个正数即可）
      await tui.waitFor((s) => { const n = 新行数(s); return n !== null && n > 0 }, 20_000, '★ 新行数出现')
      const 长着 = await tui.整屏()
      expect(新行数(长着), '★ 新行数必须是正数').toBeGreaterThan(0)
      expect(长着, '★ 报「新 N 行」的同时视口不许自己被拽回底部').not.toMatch(/LONG-40(?!\d)/u)

      // ③ 回合跑完之后回底（PgDn 一直按到底）：读数整段消失，且最后一行内容真的在屏上。
      // **不能等 `LONG-40` 上屏**：视口被上滚锁着，最后一行本来就不在窗口里（这正是本刀的意义），
      // 而 `waitFor` 看的是增量帧——消息区不重画，它就是等不到。等状态栏回到 `空闲` 才是「回合结束」。
      await tui.waitFor((s) => s.includes('空闲') && s.includes('↕'), 40_000, '回合跑完且视口没被拽回底部')
      for (let i = 0; i < 4; i++) { tui.write('\x1b[6~'); await sleep(150) }
      await tui.waitFor((s) => !s.includes('↕'), 10_000, '回底后读数消失')
      const 回 = await tui.整屏()
      expect(回, '★ 回到底了读数还挂着').not.toContain('↕')
      expect(回, '回底之后内容该在（吸底语义没坏）').toMatch(/LONG-40(?!\d)/u)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

describe.skipIf(pty === null).concurrent('运行中工具报耗时（刀85）', () => {
  it('★ 工具执行期间状态栏报 `⏱ bash 2.x s` 且**在跳**（静止的屏上唯一「它还活着」的证据）；跑完消失', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `bash sleep 4`：工具**真的跑四秒**，读数才有东西可数。
    const mock = await startMock('tool-slow', undefined, undefined, { MOCK_LLM_SLEEP_S: '4' })
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('跑个慢命令')

      // 这个 e2e 环境里 `bash` **不弹确认条**（护栏没拦 `sleep`，实测直接跑了），
      // 所以这里不等「需要你确认」——第一版就是照着刀58 写的，白等了 40 秒。
      // ① 工具开始跑 ⇒ 状态栏出现耗时读数
      await tui.waitFor((s) => s.includes('⏱ bash'), 30_000, '★ 耗时可读数上屏')
      // ② **数字在跳**：等到 2.x 秒。这一条是这刀的核心——冻结的数字等于没报
      await tui.waitFor((s) => /⏱ bash 2\.\d+s/u.test(s), 30_000, '★ 读数走到 2.x 秒（说明它每秒都在重算）')
      const 跑着 = await tui.整屏()
      expect(跑着, '★ 工具在跑，状态栏该有「⏱ bash」，而且数字已经过了两秒').toMatch(/⏱ bash \d+\.\d+s/u)
      expect(跑着, '工具行本身还是 running（这一格没跑完）').toContain('sleep 4')

      // ③ 跑完 ⇒ 读数整段消失（跑完还挂一个耗时，用户会以为它还在跑），回合继续走到收尾
      await tui.waitFor((s) => s.includes('工具跑完了') || s.includes('跑完了。'), 40_000, '回合收尾')
      await tui.waitFor((s) => !s.includes('⏱'), 10_000, '★ 工具跑完读数消失')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

describe.skipIf(pty === null).concurrent('忙时的心搏（刀86）', () => {
  it('★ 等模型（首 token 之前屏上没有任何别的动静）时状态栏报「运行中 N s」且**在跳**；中断后不再报', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `hang`：mock 收下请求但**永不响应** ⇒ 这就是「等模型」最纯的一段静默（正文没流、没有工具行）。
    const mock = await startMock('hang')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('问点东西')

      // ① 忙起来 ⇒ 状态栏从静态的「运行中」变成「运行中 N s」
      await tui.waitFor((s) => /运行中 \d+\.\d+s/u.test(s), 20_000, '★ 忙时读数上屏')
      // ② **数字在跳**：等到 2.x 秒。屏上这一段没有任何别的东西在动，这一条就是唯一的心搏
      await tui.waitFor((s) => /运行中 2\.\d+s/u.test(s), 30_000, '★ 读数走到 2.x 秒（说明它每半秒都在重算）')
      const 等着的 = await tui.整屏()
      expect(等着的, '★ 屏上这段本来就该是静止的（正文没流、没有工具行）').not.toContain('●')
      expect(等着的, '读数在屏上').toMatch(/运行中 \d+\.\d+s/u)

      // ③ Ctrl+C 中断 ⇒ 该说的是「再按一次退出」，不再挂着耗时
      tui.write('\x03')
      await tui.waitFor((s) => !/运行中 \d/u.test(s), 20_000, '★ 中断后不再报耗时')
      const 断后 = await tui.整屏()
      expect(断后).toContain('已中断')
      expect(断后, '中断时不该还挂着「运行中 42.0s」').not.toMatch(/运行中 \d/u)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

describe.skipIf(pty === null).concurrent('搜得到折叠起来的正文（刀87）', () => {
  it('★ 折叠的工具卡正文里那行：`Ctrl+F` 搜得到、跳过去屏上就看得见；`Esc` 之后折回去又看不见', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `tool-huge`：一次 bash 输出 **60 行** `BIG-<n>`；折叠只画头 1 行 + 尾 3 行（刀91）⇒ 中段
    // （`BIG-30`）默认**折在卡里**。
    // 为什么是 60 行而不是 12：展开后必须**高过一屏**（28 行），否则「渲染用的模型与命中用的模型
    // 不是同一份」这个错误根本显不出来——内容不满一屏时，视口把全部行都画出来，滚到哪儿都一样。
    const mock = await startMock('tool-huge')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    const 见 = (s: string, 词: string): boolean => new RegExp(`${词}(?!\\d)`, 'u').test(s)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('跑一条长输出')
      // 折叠后画的是**头 1 行 + 尾 3 行**（刀91：头 ⌊n/2⌋ + 读数 + 尾 ⌈n/2⌉），中段都看不见
      await tui.waitFor((s) => s.includes('还有 56 行'), 40_000, '工具卡上屏（折叠提示行）')

      // ① 前置：折叠着 —— 头一行在、**中段** `BIG-30` 不在（判据不是空跑的）。
      // 目标行必须取中段：刀91 之后尾行折叠态就画出来了，拿 `BIG-60` 当「看不见」的样本会假绿。
      const 折着 = await tui.整屏()
      expect(见(去Sgr(折着), '│ BIG-1'), '前置：折叠时看得到头一行').toBe(true)
      // 判据一律带**工具卡正文的前缀** `│ `：裸 `BIG-60` 会在搜索框里也出现（提示行写着关键词），
      // 第一版就是这么假绿的——「搜到了」判据撞上了「搜索框里那个词自己」。
      // 判据都要**先去色**：搜索期间命中会被刀83 上反色（`│ \u001b[7mBIG-60`），带着 SGR 判
      // `│ BIG-60` 连续不成立——上一版就是这么假红的（红得莫名其妙：明明画出来了）。
      expect(去Sgr(折着).includes('│ BIG-30'), '★ 前置：折叠时中段 `BIG-30` 确实看不见').toBe(false)

      // ② `Ctrl+F` 搜它 ⇒ 命中 1/1（刀82 那一版这里会是 0 条：搜索只看渲染行）
      tui.write('\u0006')
      await tui.waitFor((s) => s.includes('\u2318') || s.includes('按 Esc') || s.includes('关键词'), 10_000, '搜索提示行')
      tui.write('BIG-30')
      await tui.waitFor((s) => s.includes('命中 1/1 ·'), 20_000, '★ 折叠正文里的那一行被搜到了')

      // ③ 跳过去之后**屏上真能看见**它（搜索期间是展开着画的）
      const 搜中 = await tui.整屏()
      expect(去Sgr(搜中).includes('│ BIG-30'), '★ 「搜到了」还得「看得见」——消息区里要有那一行（展开后高过一屏，坐标系错了就看不见）').toBe(true)

      // ④ `Esc` 取消：回原位，且折叠状态恢复（`LINE-12` 重新看不见）
      tui.write('\x1b')
      await tui.waitFor((s) => !s.includes('命中'), 10_000, '取消搜索')
      const 取消后 = await tui.整屏()
      expect(去Sgr(取消后).includes('│ BIG-30'), '★ 取消之后折叠状态该原样回来（中段又折进去了）').toBe(false)
      expect(见(去Sgr(取消后), '│ BIG-1'), '前置内容还在（没把消息区搞乱）').toBe(true)
      expect(见(去Sgr(取消后), '│ BIG-60'), '尾行也在——刀91 之后它本来就画得出来').toBe(true)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)
})

describe.skipIf(pty === null).concurrent('并行工具报个数（刀89）', () => {
  it('★ 两个 bash 调用**按序串行**（P1-a）：状态栏始终只报一条、总耗时 = 两条之和', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // `tool-parallel`：一次回两个 `bash` 调用（`sleep 3` + `sleep 5`）。`P1-a` 起**副作用按序串行**，
    // 所以两条不会同时 running——判据变成「①读数始终只报一条（不说个数）②总耗时 ≥ 两条之和」。
    // （「多个并行时先报个数」的文案仍由 `tui-status-bar.test.ts` 的纯函数用例钉住。）
    const mock = await startMock('tool-parallel')
    const tui = startTui(cwd, home, mock.port, {}, 34, 120)
    const 起 = Date.now()
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')

      await tui.发命令('并行跑两条')

      // ① 出现读数（第一条命令在跑）——且**不**说「2 个」（串行 ⇒ 同时最多一条）
      await tui.waitFor((s) => /⏱ bash \d/u.test(s), 40_000, '★ 状态栏报出正在跑的工具')
      expect(tui.screen(), '副作用串行 ⇒ 不该同时报两条').not.toContain('⏱ 2 个')

      // ② 两条都跑完 ⇒ 读数整段消失（跑完还挂着耗时，用户会以为它还在跑）
      await tui.waitFor((s) => s.includes('两条都跑完了'), 60_000, '回合收尾')
      await tui.waitFor((s) => !s.includes('⏱'), 15_000, '★ 跑完读数消失')

      // ③ **串行的硬证据**：sleep 3 + sleep 5 串行 ⇒ 从发命令到收尾 ≥ 7s（并行会是 ~5s）
      expect(Date.now() - 起, '两条 bash 应串行（≥7s；并行约 5s）').toBeGreaterThanOrEqual(7_000)
    } finally {
      tui.kill()
      mock.close()
    }
  }, 180_000)

  /**
   * 设置**写错层级**要上首屏（`spec/settings.md` 演进「顶层错位」2026-10-23）。
   *
   * 为什么这条必须是真 pty 而不是喂 `initialModel()`：缺的那一段正是**接线**——
   * 纯函数判据（`core/test/settings/settings.test.ts`）只证明「认得出」，
   * 而「TUI 到底有没有把它放进 `bootNotices`」只有在真进程里才看得见。
   * 同一族教训：刀74 之前手造 meta 喂 policy 全绿，而 `interactiveShell` 根本没进 meta 清单。
   */
  it('★ 设置写在顶层（少一层 values）⇒ 首屏一句话说出口，且点名那个键', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // 真实路径是 `$XDG_CONFIG_HOME/daluo/settings.json`（`userConfigDir` 规则）——不是 `$HOME/settings.json`
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(join(home, '.config', 'daluo', 'settings.json'), JSON.stringify({
      version: 1,
      'permission.rules': [{ action: 'allow', tool: 'mcp__auriga__spec_tree' }],
    }))
    const mock = await startMock('text')
    const tui = startTui(cwd, home, mock.port, {}, 34, 110)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      // 首屏就要有：既点名那个键（作者要知道是哪一条没生效），也给出「要放进 values 下」
      await tui.waitFor((s) => s.includes('permission.rules') && s.includes('顶层'), 15_000, '首屏提示')
      const 屏 = await tui.整屏()
      expect(屏, '提示里要给出能照着改的形状').toContain('values')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)
})

/**
 * TUI 的文件预览面（GitHub issue #89 的 TUI 部分）：模型 `open_file` → 右侧非模态预览栏。
 * 三条验收：①文件内容真的上屏并定位到目标行；②**输入区仍可打字**（非模态）；③`Esc` 关闭回原视口。
 */
describe('TUI 文件预览面（issue #89）', () => {
  it('★ 模型 open_file ⇒ 右栏出现文件内容与目标行；输入区仍可打字；Esc 关闭', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 文件 = join(cwd, 'a.txt')
    await writeFile(文件, '第一行内容\n第二行目标行\n第三行\n', 'utf8')
    const mock = await startMock('open-file', undefined, undefined, {
      MOCK_LLM_OPEN_FILE: 文件,
      MOCK_LLM_OPEN_LINE: '2',
    })
    const tui = startTui(cwd, home, mock.port)
    try {
      await tui.waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
      await 等原始流(tui, (s) => s.includes('\u001b[?2004h'), 10_000, 'raw 模式')
      await tui.发命令('打开文件给我看')
      await tui.waitFor((s) => s.includes('第二行目标行'), 30_000, '预览面出现文件内容')
      const 帧 = tui.screen()
      expect(帧, '标题带文件与目标行').toContain('a.txt:2')
      expect(帧, '非模态：对话仍在屏上').toContain('打开文件给我看')
      // ② 输入区仍可打字（预览面没有抢焦点/吞键）
      tui.write('还能打字')
      await tui.waitFor((s) => s.includes('还能打字'), 10_000, '输入区仍可用')
      // ③ Esc 关闭：预览内容从屏上消失，输入区保留
      tui.write('\u001b')
      await tui.waitFor((s) => !s.includes('第二行目标行'), 10_000, 'Esc 关闭预览')
      expect(tui.screen()).toContain('还能打字')
    } finally {
      tui.kill()
      mock.close()
    }
  }, 120_000)
})
