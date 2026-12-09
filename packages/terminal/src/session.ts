/**
 * 行式终端会话（spec/web-terminal.md）：**一个持久的 shell 进程** + 有界输出 + 就绪判定。
 * 对齐 dsh `packages/terminal/terminal-bash`（它的第一版就是「line-oriented first release」）。
 *
 * **与上游的差异（都是刻意的，记在 spec 里；每条都有实测依据）**：
 * ① **不用 node-pty、也不要 PTY**：我们没有原生依赖，先试过用 `script(1)` 借一个 PTY，
 *    但**实测不通**——macOS 的 BSD `script` 在管道 stdio 下直接退出：
 *    `script: tcgetattr/ioctl: Operation not supported on socket`（它要把自己 stdin 的终端属性
 *    复制到新 pty，而我们的 stdin 是管道）。而同一次实测里 `bash -i` 直连管道**是通的**：
 *    `echo hi` 的 stdout、提示符（交互式 bash 把 PS1 打给 stderr）、以及提示符标记全都在。
 *    ⇒ 形态定为**管道 + `bash -i`**（dsh 自己第一版就是 line-oriented；TUI/回显不在契约里）。
 * ② **不做屏幕仿真**（上游用 @xterm/headless 维护屏状态）：我们只要**行**——净化后按行存，
 *    `read` 给的是行页；光标寻址/TUI 程序不在契约里（上游也把 TUI 留在后面）。
 * ③ **没有回显**：tty 驱动才有行回显，管道没有 ⇒ 用户在面板里敲的那一行由**页面自己**画成
 *    「输入行」（画的是真发出去的字节，不是编的输出）。
 * ④ **提示符标记 + 行缓冲**逐字保留：受控 bash 每次提示符前吐 `ESC ] 133;D; BEL`，
 *    就绪判定靠**看见标记**（`stdin_read`），不靠猜。
 * ⑤ `exactProbeAfterMs` / `handoffGraceMs` 两个上游旋钮**没有移植**——它们服务的是「精确探屏」
 *    与「浮窗交接」，我们没有屏也没有浮窗，照搬就是没有消费者的死配置。
 * ⑥ `rows`/`cols` 没有 PTY 可设：改成导出的 `COLUMNS`/`LINES`（advisory，程序愿意读就读）。
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { type SandboxKind, sandboxLaunch } from '@daluo/core/internal'

import { PTY_TERM_NAME, loadPty, ptyShellArgs, type PtyProcess } from './pty.ts'
import { TerminalScreen, type ScreenView } from './screen.ts'
import { cleanupShellLaunch, markerSnippet, prepareShellLaunch, type ShellDialect, type ShellLaunch } from './rc.ts'
import { CONTROLLED_PROMPT, PROMPT_MARKER_PREFIX, SENTINEL_MARKER_PREFIX, TerminalSanitizer } from './sanitize.ts'

/** 缺省值逐条对 dsh `terminal-bash/src/config.ts` 的 schema default（只列我们真用的）。 */
export const TERMINAL_DEFAULTS = {
  /** PTY 行数（上游同值）。 */
  rows: 40,
  /** PTY 列数（上游同值）。 */
  cols: 160,
  /** 回滚行数上限（上游 10_000）。 */
  scrollbackLines: 10_000,
  /** 回滚字节上限（上游 4MiB）。 */
  scrollbackMaxBytes: 4 * 1024 * 1024,
  /** Web 面板（xterm.js）重连时回铺的原始字节上限：一张屏 + 一屏回滚够用，别无限攒。 */
  rawSnapshotMaxBytes: 512 * 1024,
  /** 单次 read 最多回多少字节（上游 256KiB）。 */
  maxReadBytes: 256 * 1024,
  /** 空闲检查的轮询间隔（上游 50ms）。 */
  pollIntervalMs: 50,
  /** 输出停多久算「命令跑完了」（上游 3s）。 */
  idleSilenceMs: 3_000,
  /** 一次 send 等就绪的绝对上限（上游 30s）。 */
  timeoutMs: 30_000,
  /** 关闭时的宽限（上游 3s；超时再 SIGKILL）。 */
  disposeGraceMs: 3_000,
} as const

/** 一次交互式 send 为什么把控制权还回来（上游同名联合）。 */
export type TerminalWaitReason = 'stdin_read' | 'inferred_idle' | 'timeout' | 'session_exit' | 'cancelled'

/** 允许发给前台进程组的信号（上游同名联合，成员一致）。 */
export type TerminalSignal = 'SIGINT' | 'SIGTERM' | 'SIGKILL' | 'SIGTSTP' | 'SIGHUP'

/** 顶层进程状态（与某一次 send 的等待原因无关）。 */
export type TerminalSessionStatus =
  | { kind: 'running' }
  | { kind: 'exited'; exitCode: number | null; signal: string | null }

/** 有界回滚页（`offset`/`lineBegin`/`lineEnd` 都是**相对最新行的偏移**）。 */
export interface TerminalReadResult {
  /** 保留文本，按发生序。 */
  text: string
  /** 当前保留的总行数。 */
  totalLines: number
  /** 本页第一行的（含）最新相对偏移。 */
  lineBegin: number
  /** 本页之后的（不含）最新相对偏移。 */
  lineEnd: number
  /** 更旧的输出被丢过，或本页触到了上限。 */
  truncated: boolean
}

/** 一次 send 落定时的结果。 */
export interface TerminalSendResult {
  /** 落定时还剩下的有界输出。 */
  viewport: string
  /** 为什么返回（不代表任意子进程都退出了）。 */
  waitReason: TerminalWaitReason
  /** 落定时观察到的顶层状态。 */
  sessionStatus: TerminalSessionStatus
  /** 操作或回滚缓冲里丢过内容。 */
  truncated: boolean
}

/** 同一会话已经有 send/wait 在飞时，再发 send 的具名错误。 */
export class TerminalSendBusyError extends Error {
  constructor(id: string) {
    super(`终端会话 ${id} 正在执行上一条操作：同一会话同一时刻只允许一次 send（等它 done 再发）`)
    this.name = 'TerminalSendBusyError'
  }
}

/** 进行中的一次 send（一个会话同时只允许一次）。 */
export interface TerminalSendOperation {
  /** 就绪/超时/取消/顶层退出后落定。 */
  done: Promise<TerminalSendResult>
  /** 取走上一次调用之后新产生的输出。 */
  readOutput(): { delta: string; truncated: boolean }
  /** 请求 SIGINT；操作已落定则返回 false。 */
  cancel(): boolean
}

/** 启动规格（纯函数产物：判据直接比对这几项）。 */
export interface TerminalLaunchSpec {
  command: string
  args: string[]
  /** **恒为 false**：我们不要 PTY（见文件头①的实测：macOS `script` 在管道下起不来）。
   *  留着这个字段是为了让「我们明知可以借 PTY 而选择不借」在判据里是显式的。 */
  pty: boolean
}

/**
 * 启动规格（纯函数）：**管道直连你自己的 shell**，不借 PTY。
 * 实测依据（2026-09-18，本机 macOS）：`/usr/bin/script -q /dev/null bash -c '…exec bash -i'`
 * 在 `stdio: pipe` 下立刻退出 —— `script: tcgetattr/ioctl: Operation not supported on socket`；
 * 而 `bash -i` 直连管道时，命令输出、提示符（stderr）、提示符标记（`ESC ] 133;D;`）一个不少。
 * 没有 PTY 就没有 TUI 与行编辑——那两件要真 PTY（原生依赖），见 spec 的「仍未做」。
 */
export function terminalLaunchSpec(input: { shell: string; shellArgs: string[] }): TerminalLaunchSpec {
  return { command: input.shell, args: input.shellArgs, pty: false }
}

/**
 * 受控环境（纯函数）：把提示符与标记注入 bash。
 * `PROMPT_COMMAND` 在**每次打印提示符之前**跑 ⇒ 标记先到、提示符后到，与上游那枚
 * `133;D;` 的语义一致（iTerm2 的 prompt-end 标记）。
 * `TERM=dumb` 是我们加的：行式渲染器会把颜色/光标序列全摘掉，让程序照屏宽排版反而是白费。
 */
/**
 * 进程环境（宿主 env + 额外变量 + 行列）。
 * **不再设 PS1/PROMPT_COMMAND/TERM**（2026-09-18「真终端」那一片）：提示符与就绪标记归
 * prepareShellLaunch 拼的 rc 管，TERM 走宿主透传——在这条路上再设一次就会跟用户的主题打架。
 * 行列仍以 COLUMNS/LINES 导出（没有 PTY，只能 advisory）。
 */
export function controlledTerminalEnv(input: {
  base: Record<string, string | undefined>
  rows?: number
  cols?: number
  extra?: Record<string, string>
}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.base)) {
    if (typeof value === 'string') env[key] = value
  }
  // 没有 PTY 可以设行列：导出这两个（愿意读的程序读得到；bash 的提示符折行不看它，如实记档）
  env.COLUMNS = String(input.rows === undefined ? TERMINAL_DEFAULTS.cols : input.cols ?? TERMINAL_DEFAULTS.cols)
  env.LINES = String(input.rows ?? TERMINAL_DEFAULTS.rows)
  for (const [key, value] of Object.entries(input.extra ?? {})) env[key] = value
  return env
}

/** 会话选项（缺省见 {@link TERMINAL_DEFAULTS}）。 */
export interface TerminalSessionOptions {
  /** 会话 id（调用方给：日志与页面上都用它）。 */
  id: string
  /**
   * **显式指定 shell**（缺省用它自己的 `$SHELL`——面板是给用户用的，要他的提示符/主题）。
   * 传了就按方言走（认 basename：zsh/bash）；判据也靠它注入受控 shell。
   */
  shell?: string
  /** shell 参数（**缺省由启动规格给**：bash 走 rcfile 那套、zsh 走 `-i`）。 */
  shellArgs?: string[]
  /** 起始工作目录。 */
  cwd?: string
  /** 额外环境变量。 */
  env?: Record<string, string>
  /**
   * **把整条交互式 shell 包进 OS 沙箱**（spec/policy.md 演进节「交互式 shell 与 bash 共用门」）。
   * 由**调用方先解出策略**再传进来（模型侧终端工具拿 policy 注入的那份 `sandbox`；网页面板不传 =
   * 用户自己的 shell，行为与从前一致——门是给**模型**的副作用装的，不是给用户的手装的）。
   * 给定即走 {@link sandboxLaunch} 的 `inner` 包装：**与 bash 同一个 spawn 缝隙**，不另开一条路。
   * 无可用后端时 `sandboxLaunch` 返回 `kind:'none'`（裸跑）——调用方**必须把这一点报出来**，别静默。
   */
  sandbox?: { workspace: string; readOnly?: boolean }
  rows?: number
  cols?: number
  scrollbackLines?: number
  scrollbackMaxBytes?: number
  /** 原始字节快照上限（xterm.js 面板重连回铺用；缺省 512KiB）。 */
  rawSnapshotMaxBytes?: number
  maxReadBytes?: number
  pollIntervalMs?: number
  idleSilenceMs?: number
  timeoutMs?: number
  disposeGraceMs?: number
}

/**
 * 哨兵命令：`send` 送完用户的字之后再送它，**它跑完 = 用户的命令跑完**。
 * 为什么不能只认提示符（实测踩了两次）：交互式 bash 会把我们写进去的那一行**回显在提示符那一行里**
 * （`daluo> echo hi`），于是「看见提示符」在文本上分不出「上一条命令的提示符」还是「这一条的」——
 * 上一条的提示符会把这一次 send 提前判成就绪（表现：viewports 里下一半输出还没到）。
 * 哨兵是**我们自己写的**、每次 send 恰好一枚 ⇒ 不靠猜。
 * 边界如实记：送 stdin 型交互程序（`cat` 之类）时，这行会被那个程序当输入吃掉——行式契约里不含交互程序。
 */
/** 本次 send 的哨兵命令：带唯一 token，防止上一条命令迟到的哨兵结掉下一条 send。 */
export function sendSentinel(token: string): string {
  return `printf '\\033]${SENTINEL_MARKER_PREFIX}${token}\\007'\n`
}

/** 解析后的会话参数（缺省已填）。 */
interface ResolvedTerminalOptions {
  id: string
  sandbox?: { workspace: string; readOnly?: boolean }
  shell?: string
  shellArgs?: string[]
  cwd?: string
  env: Record<string, string>
  rows: number
  cols: number
  scrollbackLines: number
  scrollbackMaxBytes: number
  rawSnapshotMaxBytes: number
  maxReadBytes: number
  pollIntervalMs: number
  idleSilenceMs: number
  timeoutMs: number
  disposeGraceMs: number
}

/**
 * 原始快照按 **UTF-8 字节**取尾部。`String.slice` 的单位是 UTF-16 code unit：
 * 用它当字节预算会让中文/emoji 超限，还可能从代理对中间切开（GitHub #137）。
 * 从字节尾部返回，跳过落在续字节上的起点；结果一定是 well-formed 字符串且 <= maxBytes。
 * 未超限时也走 `toWellFormed()`：外部/异常输入里的孤立代理不能原样漏进快照。
 */
export function trimRawSnapshot(text: string, maxBytes: number): string {
  const max = Number.isNaN(maxBytes) ? 0 : Math.max(0, Math.floor(maxBytes))
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= max) return text.toWellFormed()
  let start = bytes.length - max
  // UTF-8 续字节形如 10xxxxxx：落在其中必须往后挪到下一个字符起点。
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1
  let tail = bytes.subarray(start).toString('utf8')
  // 保留原有「从下一个换行之后开始」口径：宁可少一行，也别从半个转义序列开头。
  const newline = tail.indexOf('\n')
  if (newline >= 0 && newline < tail.length - 1) tail = tail.slice(newline + 1)
  return tail
}

/** 有界文本缓冲：超行数或超字节就从**前面**丢（保最新），并记下「丢过」。 */
class BoundedText {
  private text = ''
  private dropped = false
  private readonly maxLines: number
  private readonly maxBytes: number

  constructor(maxLines: number, maxBytes: number) {
    this.maxLines = maxLines
    this.maxBytes = maxBytes
  }

  append(chunk: string): void {
    this.text += chunk
    const overflow = Buffer.byteLength(this.text) - this.maxBytes
    if (overflow > 0) {
      // 从头砍掉「超出」那么多字节（按码点走：别把代理对劈成半个字符）
      let removed = 0
      let cut = 0
      while (cut < this.text.length && removed < overflow) {
        const code = this.text.codePointAt(cut) ?? 0
        removed += Buffer.byteLength(String.fromCodePoint(code))
        cut += code > 0xffff ? 2 : 1
      }
      this.text = this.text.slice(cut)
      this.dropped = true
    }
    const lines = this.text.split('\n')
    if (lines.length > this.maxLines) {
      this.text = lines.slice(lines.length - this.maxLines).join('\n')
      this.dropped = true
    }
  }

  value(): string {
    return this.text
  }

  /** 截到指定的正文（启动残影用；比原文本长就忽略——防调用方写坏）。 */
  reset(text: string): void {
    if (text.length <= this.text.length) this.text = text
  }

  truncated(): boolean {
    return this.dropped
  }
}

const execFileAsync = promisify(execFile)

/** 收集 pid 的全部后代（POSIX；取不到就空表）。必须在 shell 死前调用，否则父子关系就断了。 */
async function collectDescendants(rootPid: number): Promise<number[]> {
  if (process.platform === 'win32') return []
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })
    const children = new Map<number, number[]>()
    for (const line of stdout.split('\n')) {
      const [pidText, ppidText] = line.trim().split(/\s+/)
      const pid = Number(pidText)
      const ppid = Number(ppidText)
      if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue
      const list = children.get(ppid) ?? []
      list.push(pid)
      children.set(ppid, list)
    }
    const result: number[] = []
    const queue = [...(children.get(rootPid) ?? [])]
    while (queue.length > 0) {
      const pid = queue.shift()!
      result.push(pid)
      queue.push(...(children.get(pid) ?? []))
    }
    return result
  } catch {
    return []
  }
}

/** 对快照里的后代发信号（忽略已退出的）。 */
function signalPids(pids: readonly number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal)
    } catch {
      /* 已经没了 */
    }
  }
}

/**
 * 一个持久的行式终端会话。
 * 生命周期：`create()`（spawn + 等到就绪，启动输出就是 `motd`）→ `write`/`send`/`signal`/`read`
 * → `dispose()`（关 stdin、SIGTERM 进程组、宽限后 SIGKILL）。
 */
export class TerminalSession {
  readonly id: string
  /** 启动输出（就绪那一刻为止的有界文本）——面板打开终端时先铺这一段。 */
  motd = ''
  private readonly options: ResolvedTerminalOptions
  private readonly sanitizer: TerminalSanitizer
  private readonly buffer: BoundedText
  private readonly listeners = new Set<(chunk: { text: string; prompt: boolean }) => void>()
  /**
   * **原始字节流**的第二条消费面（Web 面板的 xterm.js）：
   * 面板要自己解释清屏/光标寻址/备用屏，而回滚与模型那侧只吃净化后的行式文本——两条消费
   * 共用一个 PTY，但不能互相污染。这里只做有界保留（重连时回铺一张屏）与转发，不做任何清洗。
   */
  private readonly rawListeners = new Set<(data: string) => void>()
  private rawBuffer = ''
  private readonly exitListeners = new Set<(status: TerminalSessionStatus) => void>()
  /** 哨兵到达的内部通知（send 用来识别上一条超时命令的结束边界）。 */
  private readonly sentinelListeners = new Set<(token: string, textAfter: string) => void>()
  private child: ChildProcess | null = null
  /** 这次的启动规格（收尾时删临时 rc 目录）。 */
  private launch: ShellLaunch | null = null
  /** 真 PTY 的那条路（拿不到 node-pty 时为 null ⇒ 管道档，能力如实少三项）。 */
  private pty: PtyProcess | null = null
  /** 沙箱 profile 临时文件（seatbelt）——dispose 时清掉（同 bash 工具的处置）。 */
  private sandboxProfilePath: string | undefined
  /** 本次会话实际拿到的围栏（`none` = 裸跑）：**要如实报出去**，不许静默。 */
  private sandboxKind: SandboxKind = 'none'
  /** **屏幕模型**（只有 PTY 档有）：光标寻址/备用屏/局部重画都由它解，面板读它的快照。 */
  private screen: TerminalScreen | null = null
  private dialect: ShellDialect = 'bash'
  private state: TerminalSessionStatus = { kind: 'running' }
  private closed = false
  private lastOutputAt = 0
  /**
   * **本次等待期内**有没有来过输出（`waitForReadiness` 开头清零，`ingest` 到货即置位）。
   * 存在的理由：`inferred_idle`（「输出停了」）的前提是**输出真来过**——一个字节都没来过时的安静
   * 只说明「还没起来」（shell 冷启动/加载 rc 慢），不是「跑完了」。没有这条门槛，慢启动的 shell
   * 会被判成「就绪」，首屏 motd 是空串（面板一片空白）。见 `startIdleTimer`。
   */
  private sawOutputInWait = false
  /** 哨兵见过几枚（send 的就绪判定就认它）。 */
  private active: { settle: (reason: TerminalWaitReason) => void; owner: object } | null = null
  private idleTimer: ReturnType<typeof setInterval> | null = null
  private exited: Promise<void> | null = null

  constructor(options: TerminalSessionOptions) {
    this.id = options.id
    this.options = {
      id: options.id,
      ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
      ...(options.shell === undefined ? {} : { shell: options.shell }),
      ...(options.shellArgs === undefined ? {} : { shellArgs: options.shellArgs }),
      rows: options.rows ?? TERMINAL_DEFAULTS.rows,
      cols: options.cols ?? TERMINAL_DEFAULTS.cols,
      scrollbackLines: options.scrollbackLines ?? TERMINAL_DEFAULTS.scrollbackLines,
      scrollbackMaxBytes: options.scrollbackMaxBytes ?? TERMINAL_DEFAULTS.scrollbackMaxBytes,
      rawSnapshotMaxBytes: options.rawSnapshotMaxBytes ?? TERMINAL_DEFAULTS.rawSnapshotMaxBytes,
      maxReadBytes: options.maxReadBytes ?? TERMINAL_DEFAULTS.maxReadBytes,
      pollIntervalMs: options.pollIntervalMs ?? TERMINAL_DEFAULTS.pollIntervalMs,
      idleSilenceMs: options.idleSilenceMs ?? TERMINAL_DEFAULTS.idleSilenceMs,
      timeoutMs: options.timeoutMs ?? TERMINAL_DEFAULTS.timeoutMs,
      disposeGraceMs: options.disposeGraceMs ?? TERMINAL_DEFAULTS.disposeGraceMs,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: options.env ?? {},
    }
    this.sanitizer = new TerminalSanitizer(this.options.maxReadBytes)
    this.buffer = new BoundedText(this.options.scrollbackLines, this.options.scrollbackMaxBytes)
  }

  /** 起进程 + 等到就绪（或超时/退出）→ 返回会话（`motd` 已就位）。 */
  static async create(options: TerminalSessionOptions): Promise<TerminalSession> {
    const session = new TerminalSession(options)
    await session.start()
    await session.awaitReady()
    // 首屏：**他自己的提示符**（颜色/主题都在），不做任何注入 ⇒ 不会有第二个提示符。
    // 仍留一道「连着两个相同提示符就收一个」的兜底（他自己的 rc 里若自己也打一次提示符）。
    await session.trimDuplicatePrompts()
    session.motd = session.buffer.value()
    return session
  }

  /**
   * 收掉**连着重复的提示符行**，只留一个。
   * 为什么留一个而不是全清：首屏该是「一个等着输入的行」。判定只在「最后两个非空行一模一样」时成立
   * ——他自己的 rc 若打了两行相同提示符也收一个；若中间有别的内容（错误/欢迎语），一个字都不吃。
   */
  private async trimDuplicatePrompts(): Promise<void> {
    const deadline = Date.now() + 300
    while (Date.now() < deadline) {
      if (this.buffer.value().trimEnd().length > 0) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const lines = this.buffer.value().split('\n')
    let last = lines.length - 1
    while (last >= 0 && lines[last]!.trim() === '') last -= 1
    if (last < 1) return
    if (lines[last]!.trim() !== lines[last - 1]!.trim()) return
    lines.splice(last, 1)
    this.buffer.reset(lines.join('\n'))
  }


  private async start(): Promise<void> {
    // **用他自己的 shell + 拼出来的 rc**（spec/web-terminal.md「真终端」）：提示符/别名/主题都是他的，
    // 我们只在他的 rc 之后挂钩子（就绪标记、关 job control、合并两条流）——**一条命令都不注入**
    // （注入命令会多一个提示符，首屏就两个，用户贴回来过）。
    const ptyModule = loadPty()
    const launch: ShellLaunch = await prepareShellLaunch({
      env: { ...process.env, ...this.options.env },
      ...(this.options.shell === undefined ? {} : { shell: this.options.shell }),
      ...(this.options.shellArgs === undefined ? {} : { shellArgs: this.options.shellArgs }),
      pty: ptyModule !== null,
    })
    this.launch = launch
    this.dialect = launch.dialect
    if (ptyModule !== null) {
      // **真 PTY**（spec/web-terminal.md 的「真 PTY」那一片）：isatty 类程序自己上色、
      // shell 的 readline 做行编辑/历史/Tab、job control 是真的（Ctrl-C 打前台作业）、
      // 行列是真的（SIGWINCH 也能传下去）。拿不到 node-pty 就落到下面的管道档。
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries({ ...controlledTerminalEnv({ base: process.env, rows: this.options.rows, cols: this.options.cols, extra: this.options.env }), ...launch.env })) {
        if (typeof value === 'string') env[key] = value
      }
      // **围栏与 bash 同一条缝隙**：要走沙箱就把 (shell, rc 参数) 作为 inner 包进 sandboxLaunch，
      // 拿到的是「怎么起这个进程」的最终 argv（seatbelt: sandbox-exec -f profile <shell> …）。
      // 不传 sandbox（网页面板）⇒ 原样起他自己的 shell，一行行为都不变。
      let spawnCommand = launch.shell
      let spawnArgs = ptyShellArgs(launch.dialect, launch.rcFile ?? '')
      if (this.options.sandbox !== undefined && this.options.sandbox.workspace !== '') {
        const wrapped = await sandboxLaunch(this.options.sandbox.workspace, {
          readOnly: this.options.sandbox.readOnly === true,
          inner: { command: launch.shell, args: spawnArgs },
        })
        this.sandboxKind = wrapped.kind
        this.sandboxProfilePath = wrapped.profilePath
        spawnCommand = wrapped.command
        spawnArgs = wrapped.args
      }
      this.pty = ptyModule.spawn(spawnCommand, spawnArgs, {
        name: PTY_TERM_NAME,
        cols: this.options.cols,
        rows: this.options.rows,
        ...(this.options.cwd === undefined ? {} : { cwd: this.options.cwd }),
        env,
      })
      this.lastOutputAt = Date.now()
      // 屏幕模型**惰性建**（xterm 是惰性 import 的：没开终端会话的进程不该背它的句柄）
      this.screen = await TerminalScreen.create({ cols: this.options.cols, rows: this.options.rows })
      this.pty.onData((data) => {
        // 三个消费者共用一个流：**原始面**（xterm.js 面板）、**屏幕模型**（格子）、**净化器**（回滚/模型）
        const text = String(data)
        this.ingestRaw(text)
        this.screen?.write(text)
        this.ingest(text)
      })
      this.exited = new Promise<void>((resolve) => {
        this.pty!.onExit(({ exitCode }) => {
          this.append(this.sanitizer.flush())
          this.state = { kind: 'exited', exitCode, signal: null }
          this.stopIdleTimer()
          this.settle('session_exit')
          this.closed = true
          for (const listener of this.exitListeners) listener(this.state)
          resolve()
        })
      })
      this.startIdleTimer()
      return
    }
    const spec = terminalLaunchSpec({ shell: launch.shell, shellArgs: launch.args })
    const child = spawn(spec.command, spec.args, {
      ...(this.options.cwd === undefined ? {} : { cwd: this.options.cwd }),
      env: { ...controlledTerminalEnv({ base: process.env, rows: this.options.rows, cols: this.options.cols, extra: this.options.env }), ...launch.env },
      detached: true, // 独立进程组：SIGINT 能打到前台命令（含它的子进程）
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    this.lastOutputAt = Date.now()
    const feed = (data: Buffer): void => {
      const text = data.toString()
      this.ingestRaw(text)
      this.ingest(text)
    }
    child.stdout?.on('data', feed)
    child.stderr?.on('data', feed)
    child.on('error', (err) => {
      // spawn 失败（ENOENT 等）只发 error 不发 close——必须在这里落定，否则 wait 永远等下去
      this.append(`\n[终端启动失败] ${err.message}\n`)
      this.state = { kind: 'exited', exitCode: null, signal: null }
      this.settle('session_exit')
    })
    this.exited = new Promise<void>((resolve) => {
      child.on('close', (code, signal) => {
        this.append(this.sanitizer.flush())
        this.state = { kind: 'exited', exitCode: code, signal: signal === null ? null : String(signal) }
        this.stopIdleTimer()
        this.settle('session_exit')
        this.closed = true
        for (const listener of this.exitListeners) listener(this.state)
        resolve()
      })
    })
    this.startIdleTimer()
  }

  /** 一块 PTY 输出：净化 → 进缓冲 → 通知监听者 → 标记到了就落定 send。 */
  private ingest(raw: string): void {
    const chunk = this.sanitizer.push(raw)
    if (chunk.text !== '') {
      this.append(chunk.text)
      this.lastOutputAt = Date.now()
      this.sawOutputInWait = true
      for (const listener of this.listeners) listener({ text: chunk.text, prompt: false })
    }
    if (chunk.prompt) {
      // 标记本身不进正文（净化器已吃掉）；**可打印的提示符是紧跟着的那段文本**，随上面的 text 一起进缓冲，
      // 所以这里不再补画一个（补了就重复一行）。
      this.lastOutputAt = Date.now()
      this.sawOutputInWait = true
      for (const listener of this.listeners) listener({ text: '', prompt: true })
      this.atPrompt = true
      const waiting = this.markerWait
      if (waiting !== null) {
        this.markerWait = null
        waiting()
      }
      // **提示符不结 sentinel 等待**：上一条命令的 PROMPT_COMMAND 标记可能在本条 send 之后才到；
      // 用它当就绪会把下一条 send 提前结在半截回显上（并发/负载下稳定复现，GitHub #139）。
    }
    if (chunk.sentinelTokens !== undefined) {
      // 只结算**token 匹配**的那次 send；上一条命令迟到的哨兵直接忽略。
      // 同一块里可能有多枚（真哨兵后跟着后台进程打印的假哨兵）——逐个试，不能只留最后一枚。
      for (let i = 0; i < chunk.sentinelTokens.length; i += 1) {
        const token = chunk.sentinelTokens[i]!
        const offset = chunk.sentinelOffsets?.[i]
        const textAfter = offset === undefined ? '' : chunk.text.slice(offset)
        for (const listener of this.sentinelListeners) listener(token, textAfter)
        this.sentinelWait?.(token)
      }
    }
  }

  private append(text: string): void {
    if (text === '') return
    this.buffer.append(text)
  }

  /** 等到首屏就绪（标记 / 空闲 / 超时）；**不抛**——退出的会话由 status() 如实报，面板要看得到失败。 */
  private async awaitReady(): Promise<void> {
    await this.waitForReadiness()
  }

  /**
   * 等就绪。两种口径：
   * · `sentinelAt === undefined`（首屏）：看见**提示符标记**就算到了；
   * · `sentinelAt = 某个序号`（一次 send）：等**哨兵**（我们那条命令跑完的确定信号）。
   * 静默命令也走哨兵 ⇒ 不必等 idleSilenceMs；哨兵丢了/没跑（stdin 被程序吃了）才落到
   * `inferred_idle`（输出停了）或 `timeout`（绝对上限）——上游那两档语义照旧。
   *
   * **等待期一开就把 `sawOutputInWait` 清零**：空闲档只认「本次等待期内来过的输出」（见
   * `startIdleTimer`）——上一条命令的旧输出不能替这一条担保，还没起来的 shell 也不能算就绪。
   */
  private waitForReadiness(timeoutMs?: number, sentinelToken?: string, owner: object = {}): Promise<TerminalWaitReason> {
    return new Promise<TerminalWaitReason>((resolve) => {
      let settled = false
      // **从这一刻起算「安静」**：空闲那一档量的是「等的时候还有没有新输出」。
      // 不重置就会拿上一次输出的年龄去判——`waitForPrompt()`（中断之后等提示符）当场踩到：
      // 上一条命令的输出早就超过 idleSilenceMs 了，于是空闲档**抢在提示符标记之前**把等待结掉。
      this.lastOutputAt = Date.now()
      this.sawOutputInWait = false
      // **send 等真哨兵时禁用 idle 兜底**：`sleep 4.5; echo X` 在前 3 秒没有输出，
      // 但命令还在跑；把「安静」当跑完会提前返回半截结果（GitHub #139 复审）。
      this.allowIdleInWait = sentinelToken === undefined
      const finish = (reason: TerminalWaitReason): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.active = null
        this.markerWait = null
        this.sentinelWait = null
        resolve(reason)
      }
      const timer = setTimeout(() => {
        finish(this.state.kind === 'running' ? 'timeout' : 'session_exit')
      }, timeoutMs ?? this.options.timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      this.active = { settle: finish, owner }
      if (sentinelToken === undefined) {
        this.markerWait = () => finish('stdin_read')
        return
      }
      this.sentinelWait = (token) => {
        if (token === sentinelToken) finish('stdin_read')
      }
    })
  }

  private settle(reason: TerminalWaitReason): void {
    const active = this.active
    if (active === null) return
    active.settle(reason)
  }

  /** 落定前的两个观察点：一个标记到了、一块输出到了——send 的就绪判定要**两个一起看**。 */
  private markerWait: (() => void) | null = null
  private sentinelWait: ((token: string) => void) | null = null
  /** 本次等待是否允许 `inferred_idle` 兜底（send 等真哨兵时禁用：输出安静 ≠ 命令跑完）。 */
  private allowIdleInWait = true
  /** 最后一个事件是提示符标记（且此后没有写入）⇒ 现在就在提示符上。 */
  private atPrompt = false

  /**
   * 空闲判定（两条路共用）：超过 idleSilenceMs 没有新输出就按「安静」落定在飞的等待。
   *
   * **门槛**：「输出停了」要成立，前提是**本次等待期内真的来过输出**（`sawOutputInWait`）。
   * 一个字节都没来过时的安静分不出「还没起来」和「跑完了」——shell 冷启动/加载 rc 慢于 idleSilenceMs
   * 就会被判成「就绪」，`create()` 的首屏 motd 因此是空串（面板一片空白）。
   * 实测：真 bash 在并发全量跑下启动常慢过 300ms；判据见 session.test.ts
   * 「首屏不被「空闲档」提前结掉」那条。没输出 ⇒ 继续等标记，直到绝对上限（或进程退出）。
   */
  private startIdleTimer(): void {
    this.idleTimer = setInterval(() => {
      if (this.state.kind !== 'running') return
      if (!this.allowIdleInWait) return
      if (!this.sawOutputInWait) return
      if (Date.now() - this.lastOutputAt >= this.options.idleSilenceMs) this.settle('inferred_idle')
    }, this.options.pollIntervalMs)
    // 定时器不该把进程吊住（会话是长事务；dispose 会显式清）
    if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref()
  }

  private stopIdleTimer(): void {
    if (this.idleTimer !== null) clearInterval(this.idleTimer)
    this.idleTimer = null
  }

  /** 订阅**原始**输出（xterm.js 面板走这条；返回退订函数）。 */
  onRawOutput(listener: (data: string) => void): () => void {
    this.rawListeners.add(listener)
    return () => {
      this.rawListeners.delete(listener)
    }
  }

  /** 原始字节快照：面板刚连上/重连时据此把一屏铺回来（不是空屏，也不会叠两份）。 */
  rawSnapshot(): string {
    return this.rawBuffer
  }

  /**
   * 原始面入账：有界保留 + 转发。
   * 超出上限时**从下一个换行之后开始留**——否则快照会从半个转义序列/半个宽字符中间开始，
   * xterm 首屏会多出几枚乱码（宁可少前面几行，也不要坏序列）。
   */
  private ingestRaw(raw: string): void {
    this.rawBuffer = trimRawSnapshot(this.rawBuffer + raw, this.options.rawSnapshotMaxBytes)
    for (const listener of this.rawListeners) listener(raw)
  }

  /** 内部：订阅哨兵 token（send 用来识别上一条命令的结束边界）。 */
  private onSentinelToken(listener: (token: string, textAfter: string) => void): () => void {
    this.sentinelListeners.add(listener)
    return () => {
      this.sentinelListeners.delete(listener)
    }
  }

  /** 订阅输出（返回退订函数）。面板走这条（不关心就绪，来一块画一块）。 */
  onOutput(listener: (chunk: { text: string; prompt: boolean }) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * 订阅退出（进程收工时通知一次；返回退订函数）。
   * 面板靠它把「已退出 + 重启钮」立刻画出来——不必等下一次心跳或下一次写才发现在写空气。
   */
  onExit(listener: (status: TerminalSessionStatus) => void): () => void {
    this.exitListeners.add(listener)
    return () => {
      this.exitListeners.delete(listener)
    }
  }

  /** 直接写 stdin（**不等就绪**：用户敲命令、按 Ctrl-C 走这条）。 */
  write(text: string): void {
    if (this.closed) return
    if (text !== '') this.atPrompt = false
    if (this.pty !== null) {
      this.pty.write(text)
      return
    }
    if (this.child?.stdin === null || this.child === null) return
    this.child.stdin.write(text)
  }

  /**
   * 发一行（或一段）过去并**等就绪**——模型工具走这条。
   * 就绪 = 看见提示符标记（`stdin_read`）｜输出停了（`inferred_idle`）｜绝对超时（`timeout`）｜进程退出（`session_exit`）。
   */
  send(text: string, options: { submit?: boolean; timeoutMs?: number } = {}): TerminalSendOperation {
    // **并发门必须在写 stdin 之前**：共享的 active/sentinel 回调只能服务一个等待；
    // 第二条若也写进去，会覆盖第一条的等待并串收输出（GitHub #139）。
    if (this.active !== null) throw new TerminalSendBusyError(this.id)
    // 已退出/已关闭：write 会静默 no-op，若还建等待就只能空等满 timeout（工具缺省 30s）。
    if (this.state.kind !== 'running' || this.closed) {
      return {
        done: Promise.resolve({
          viewport: this.buffer.value(),
          waitReason: 'session_exit',
          sessionStatus: this.state,
          truncated: this.buffer.truncated(),
        }),
        readOutput: () => ({ delta: '', truncated: false }),
        cancel: () => false,
      }
    }
    const submit = options.submit !== false
    // **不可猜**：若 token 可预测，命令自己打印一枚假哨兵就能提前结掉后续 send。
    const sentinelToken = submit ? randomBytes(12).toString('hex') : undefined
    const owner = {}
    const limit = Buffer.byteLength(text) <= this.options.maxReadBytes
    let delta = ''
    let deltaTruncated = !limit
    const wait = this.waitForReadiness(options.timeoutMs, sentinelToken, owner)
    this.write(submit ? `${text}\n` : text)
    // 哨兵紧跟着写：它排在用户命令之后执行（同一个 shell、同一条 stdin），并带本次唯一 token
    if (sentinelToken !== undefined) this.write(sendSentinel(sentinelToken))
    const unsubscribe = this.onOutput((chunk) => {
      delta += chunk.text
      if (Buffer.byteLength(delta) > this.options.maxReadBytes) {
        delta = delta.slice(-this.options.maxReadBytes)
        deltaTruncated = true
      }
    })
    // 别的 token 的哨兵 = 上一条（可能已超时的）命令真正结束的边界：
    // 从这一刻起才把输出算作本条 send 的 readOutput，避免 A 的尾巴串给 B。
    const unsubscribeSentinel = this.onSentinelToken((token, textAfter) => {
      if (token !== sentinelToken) {
        // 同一块里可能「上一条的迟到哨兵 + 本条输出」并存：只保留哨兵之后的正文，
        // 不能整段清空（那会把本条合法输出一起丢掉）。
        delta = textAfter
        deltaTruncated = false
      }
    })
    return {
      done: wait.then((reason) => {
        unsubscribe()
        unsubscribeSentinel()
        const viewport = this.buffer.value()
        return {
          viewport,
          waitReason: reason,
          sessionStatus: this.state,
          truncated: deltaTruncated || this.buffer.truncated(),
        }
      }),
      readOutput: () => {
        const out = { delta, truncated: deltaTruncated }
        delta = ''
        return out
      },
      cancel: () => {
        // 接口契约：**操作已落定就返回 false**。旧句柄迟到/重复 cancel 绝不能打断新 send。
        if (this.closed || this.active?.owner !== owner) return false
        const delivered = this.signal('SIGINT')
        // SIGINT 会让 shell 丢掉已缓冲的哨兵行 ⇒ 不能只发信号再干等 timeout。
        // 取消是一次显式落定：当前操作立刻以 `cancelled` 返回，shell 的提示符由 waitForPrompt 再等。
        if (delivered) this.settle('cancelled')
        return delivered
      },
    }
  }

  /**
   * 等 shell 回到提示符（**中断之后必须先等它**）。
   * 实测：SIGINT 到达后交互式 bash 会**丢掉已经缓冲的输入行**（真终端里 Ctrl-C 就是丢掉半截命令），
   * 所以紧接着写下去的那一条可能根本没被执行——表现就是「中断后发的那条命令没有输出」。
   * 面板/工具的用法：中断 → 等这里返回 → 再写。
   */
  waitForPrompt(timeoutMs?: number): Promise<TerminalWaitReason> {
    // 共享等待槽只能有一个主人：send 在飞时再开 waitForPrompt 会清掉 send 的等待，
    // 造成首条稍后假 timeout、第三条又被放行（GitHub #139 复审）。
    if (this.active !== null) throw new TerminalSendBusyError(this.id)
    // 已退出：没有提示符会再来，直接给事实，别空等满 timeout。
    if (this.state.kind !== 'running' || this.closed) return Promise.resolve('session_exit')
    // 提示符标记可能在我们开始等之前就到了；它被消费掉不等于「不在提示符上」。
    if (this.atPrompt) return Promise.resolve('stdin_read')
    return this.waitForReadiness(timeoutMs)
  }

  /** 有界回滚页：`offset` 从最新一行往回数，`count` 是行数。 */
  read(request: { offset?: number; count?: number } = {}): TerminalReadResult {
    const lines = this.buffer.value().split('\n')
    const total = lines.length
    const offset = Math.max(0, Math.floor(request.offset ?? 0))
    const count = Math.max(0, Math.floor(request.count ?? 200))
    const to = Math.max(0, total - offset)
    const from = Math.max(0, to - count)
    // 单页字节上限：从前往后砍到进界（保最新那段）
    let page = lines.slice(from, to)
    let clipped = false
    while (page.length > 0 && Buffer.byteLength(page.join('\n')) > this.options.maxReadBytes) {
      page = page.slice(1)
      clipped = true
    }
    return {
      text: page.join('\n'),
      totalLines: total,
      lineBegin: offset,
      lineEnd: offset + page.length,
      truncated: clipped || this.buffer.truncated(),
    }
  }

  /** 给顶层进程组发信号（前台命令收得到：我们 spawn 时开了独立进程组）。 */
  signal(signal: TerminalSignal): boolean {
    const delivered = this.deliverSignal(signal, false)
    if (delivered) this.atPrompt = false
    // 外部 SIGINT 会丢掉在飞命令的哨兵：必须显式落定，不能让它干等 timeout。
    if (delivered && signal === 'SIGINT' && this.active !== null) this.settle('cancelled')
    return delivered
  }

  /** `force=true` 只给 dispose 用：已经置 closed 后仍必须把收尾信号真发出去。 */
  private deliverSignal(signal: TerminalSignal, force: boolean): boolean {
    if (this.pty !== null && (force || !this.closed)) {
      // PTY：**写 ETX 就是 Ctrl-C**（行规程把它翻成给前台作业组的 SIGINT——这正是真终端的行为，
      // 也让 TUI 程序（vim 等）收得到）。别的信号仍走进程组。
      if (signal === 'SIGINT') {
        try {
          this.pty.write('\x03')
          return true
        } catch {
          return false
        }
      }
      try {
        this.pty.kill(signal)
        return true
      } catch {
        return false
      }
    }
    const child = this.child
    if (child === null || (!force && this.closed) || typeof child.pid !== 'number') return false
    try {
      process.kill(-child.pid, signal) // 负 pid = 整个进程组
      return true
    } catch {
      try {
        return child.kill(signal)
      } catch {
        return false
      }
    }
  }

  status(): TerminalSessionStatus {
    return this.state
  }

  /** 顶层进程号（拿不到就是 undefined：spawn 失败或已回收）。 */
  pid(): number | undefined {
    const pid = this.pty !== null ? this.pty.pid : this.child?.pid
    return typeof pid === 'number' ? pid : undefined
  }

  /** 这次会话跑在真 PTY 上吗（面板/判据据此说清能力：行编辑、isatty 上色、job control 都在不在）。 */
  get usesPty(): boolean {
    return this.pty !== null
  }

  /** 改终端尺寸（真 PTY 才有效；行式管道没有尺寸这回事）。屏幕模型跟着改（TUI 据此重排）。 */
  resize(cols: number, rows: number): void {
    if (this.pty === null) return
    try {
      this.pty.resize(Math.max(20, Math.floor(cols)), Math.max(5, Math.floor(rows)))
    } catch {
      /* 进程没了就算了 */
    }
    try {
      this.screen?.resize(cols, rows)
    } catch {
      /* 同上 */
    }
  }

  /** 此刻的一屏（屏幕模型；管道档返回 null——那时面板走行式渲染）。 */
  screenView(): ScreenView | null {
    return this.screen === null ? null : this.screen.view()
  }

  /** 本次会话实际拿到的围栏（`none` = 裸跑）。**调用方要把它报给模型/用户**，不许静默当「有围栏」。 */
  sandboxEnforcement(): SandboxKind {
    return this.sandboxKind
  }

  /** 关掉这个会话：落定在飞的 send、关 stdin、SIGTERM 进程组、宽限后 SIGKILL。 */
  async dispose(): Promise<void> {
    // **先立 closed**：即使宽限到期进程仍不吐 exit，send/waitForPrompt 也必须立刻快返，
    // 不能因为 onExit 没来就一直等在飞门/超时上。
    this.closed = true
    if (this.sandboxProfilePath !== undefined) {
      const path = this.sandboxProfilePath
      this.sandboxProfilePath = undefined
      // 与 bash 工具同一处置：临时 profile 用完即删（best-effort，删不掉不影响关会话）
      await import('node:fs/promises').then(({ unlink }) => unlink(path).catch(() => undefined)).catch(() => undefined)
    }
    this.settle('session_exit')
    this.stopIdleTimer()
    this.screen?.dispose()
    this.screen = null
    if (this.pty !== null) {
      // **先快照后代**：node-pty 的 kill 只杀 shell，前台作业（sleep/vim/npm start）会变孤儿；
      // shell 一死父子关系就断了，所以必须在 kill 之前把整棵树记下来。
      const descendants = await collectDescendants(this.pty.pid)
      // PTY：先写一次 ETX/exit，再 kill 整棵（node-pty 的 kill 会带走子进程树）
      try {
        this.pty.kill()
      } catch {
        /* 已经没了 */
      }
      signalPids(descendants, 'SIGTERM')
      const exitedPty = this.exited
      if (exitedPty === null) return
      let exited = false
      await Promise.race([
        exitedPty.then(() => { exited = true }),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.options.disposeGraceMs)
          if (typeof timer.unref === 'function') timer.unref()
        }),
      ])
      if (!exited) {
        // 产品/命令可能忽略 SIGHUP/SIGTERM：宽限到期必须升级 SIGKILL，否则 dispose 只“好像”关了。
        try {
          this.pty.kill('SIGKILL')
        } catch {
          /* 已经没了 */
        }
        signalPids(descendants, 'SIGKILL')
        await Promise.race([
          exitedPty,
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, this.options.disposeGraceMs)
            if (typeof timer.unref === 'function') timer.unref()
          }),
        ])
      } else {
        // shell 自己退了也不代表前台作业没了：快照里的后代统一强杀。
        signalPids(descendants, 'SIGKILL')
      }
      return
    }
    const child = this.child
    if (child === null) return
    // 先快照后代：shell 可能先退，后台作业（`cmd &`/wait）会留下来。
    const descendants = await collectDescendants(child.pid ?? -1)
    try {
      child.stdin?.end()
    } catch {
      /* stdin 可能已关 */
    }
    this.deliverSignal('SIGTERM', true)
    const exited = this.exited
    if (exited === null) return
    const graceful = await Promise.race([
      exited.then(() => true),
      new Promise<false>((resolve) => {
        const timer = setTimeout(() => resolve(false), this.options.disposeGraceMs)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
    if (graceful) {
      signalPids(descendants, 'SIGKILL')
      return
    }
    this.deliverSignal('SIGKILL', true)
    signalPids(descendants, 'SIGKILL')
    // SIGKILL 之后再给一段宽限就放手：**卡住的子进程不许把调用方吊住**（dispose 会出现在服务关闭路径上）。
    await Promise.race([
      exited,
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.options.disposeGraceMs)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
  }
}
