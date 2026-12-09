/**
 * 终端工具（模型侧，spec/policy.md 演进节 + spec/web-terminal.md）：
 * 给模型一个**跨调用保活的交互式 shell**（调试器/REPL/被中断后回到原 shell）——
 * 一次性的 `bash` 记不住 `cd`、也没有 stdin，这两件事只能靠常驻会话。
 *
 * **门的形状（对齐 codex 的 unified_exec 与 dsh 的 terminal 家族，三家实读见 TODO.md）**：
 * - **与 bash 共用门，且是结构性的**：档位判定调 policy 的 `bashAutoApprove`（同一个函数），围栏走
 *   `TerminalSession` 的沙箱包装（与 bash 同一条 `sandboxLaunch` 缝隙）。**这里不做任何自己的权限判断**。
 * - **会话钉档**：开的时候 policy 注入 `shellTier`；之后每次 send/signal 都比一次——窄了就拒（dsh：
 *   *a terminal opened with wider access cannot survive a downgrade*）。要换档就 `close` 再 `open`。
 * - **围栏如实报**：policy 放行但平台没有 OS 后端时是裸跑（政策已经带告警问过用户），
 *   `open` 的返回里照实写「本次没有 OS 围栏」——**不静默当有**。
 * - **归属是构造性的**：本工具持**私有 registry**，`list` 只看得到自己开的会话，
 *   send/signal/close/read 传别人的 id 一律拒——模型够不到用户在网页面板里开的那个终端。
 *
 * **边界如实记**：需要真 PTY（`node-pty`）。拿不到就**报错**，不退化成管道档——
 * 管道档是给页面渲染用的行式契约，与「模型可用的终端」不是同一个东西（行编辑/信号/TUI 都不同），
 * 静默换档等于悄悄换语义。
 */
import type { Tool, ToolOutcome } from '@daluo/core/internal'
import { TerminalRegistry } from './registry.ts'
import { TerminalSendBusyError, type TerminalSession, type TerminalSignal } from './session.ts'
import { loadPty } from './pty.ts'
import { sandboxEffectiveKind, sandboxRefusal } from '@daluo/core/internal'

/** 单次结果字节上限（dsh `maxResultBytes` 262144 是同一个量级；这里取 32KB——终端输出多为行式）。 */
export const TERMINAL_TOOL_MAX_RESULT_CHARS = 32 * 1024

/** 允许模型发的信号（与页面同一张表：别让它随手 SIGKILL 掉整个进程组）。 */
const ALLOWED_SIGNALS: readonly TerminalSignal[] = ['SIGINT', 'SIGTERM', 'SIGTSTP', 'SIGHUP']

/** 档位的宽窄序（**钉档比较用**：窄了就拒发）。数字越大越宽。 */
export const SHELL_TIER_WIDTH: Readonly<Record<string, number>> = {
  'read-only': 1,
  workspace: 2,
  'danger-full': 3,
}

/** 会话开档时的记录（工具私有，不进日志——它是本进程内的一次性状态）。 */
interface OwnedSession {
  id: string
  /** 开档时 policy 注入的档位（缺失 = 调用方没走 policy，按最窄处理，绝不按最宽）。 */
  tier: string
  session: TerminalSession
}

/**
 * 单次结果的**头尾保留**裁剪（导出供判据直接打；不是产品 API）。
 *
 * 为什么不是「只留头」：终端输出的**尾部才是最新的那段** —— 会话层自己就是保尾
 * （`terminal/session.ts` 的 `delta.slice(-maxReadBytes)`），而统一结果预算的口径也是
 * 「首尾已保留、中段省略」（`tool-result-budget.ts` 的 `truncateMiddleParts`）。只留头 =
 * 把会话层刚保住的最新输出又丢掉，且与另一层口径相反（`G2-67`）。
 */
export function clipTerminalOutput(text: string): string {
  if (text.length <= TERMINAL_TOOL_MAX_RESULT_CHARS) return text
  const reserve = 200 // 给下面那行说明留位，保证返回值**不超过**上限（否则统一预算会再裁一次）
  const half = Math.floor((TERMINAL_TOOL_MAX_RESULT_CHARS - reserve) / 2)
  const head = text.slice(0, half)
  const tail = text.slice(-half)
  const omitted = text.length - head.length - tail.length
  return `${head}\n…（中段省略 ${omitted} 字符：原文共 ${text.length} 字符，上限 ${TERMINAL_TOOL_MAX_RESULT_CHARS}；首尾已保留。要更多请 action=read + offset/limit 分页重读）\n${tail}`
}

/** 注入字段的读取（policy 注入 `sandbox` / `shellTier`；没走 policy 时两者都缺）。 */
interface InjectedInput {
  sandbox?: { workspace?: string; readOnly?: boolean }
  shellTier?: string
  cwd?: string
}

export interface TerminalToolConfig {
  /** 工作区根（会话 cwd 钉在这里；沙箱 workspace 也用它）。 */
  cwd: string
  /** 注入用（判据可换成受控 shell）；缺省用户自己的 $SHELL。 */
  shell?: string
  shellArgs?: string[]
}

export function createTerminalTool(config: TerminalToolConfig): Tool {
  // **私有 registry**：模型看不到、也够不到别处（网页面板）开的会话——归属靠构造，不靠检查。
  const registry = new TerminalRegistry()
  const owned = new Map<string, OwnedSession>()

  const pick = (input: Record<string, unknown>): { ok: true; entry: OwnedSession } | { ok: false; message: string } => {
    const id = typeof input.session === 'string' ? input.session : ''
    if (id === '') return { ok: false, message: '缺 session（`list` 看有哪些）' }
    const entry = owned.get(id)
    if (entry === undefined) return { ok: false, message: `会话 ${id} 不是这个工具开的（本工具只能操作自己开的会话）` }
    return { ok: true, entry }
  }

  return {
    name: 'terminal',
    readOnly: false,
    // 声明它是「交互式 shell」：policy 据此走那一条与 bash 共用的档位+沙箱门（含 plan 只读处置）
    interactiveShell: true,
    description:
      '常驻终端会话：跨调用保留 cwd/环境变量/正在跑的子进程。' +
      'action=open 开会话（返回 id 与首屏）、send 送输入并等就绪（submit=true 会回车）、' +
      'read 只读已保留的输出（分页）、signal 给前台进程组发信号、close 收掉、list 列自己开的。' +
      '有界工作用它不方便——那类用一次性的 bash。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'send', 'read', 'signal', 'close', 'list'], description: '要做的动作' },
        session: { type: 'string', description: '会话 id（open 返回；send/read/signal/close 必填）' },
        text: { type: 'string', description: 'send：要写进去的文本' },
        submit: { type: 'boolean', description: 'send：写完是否按回车（缺省 true）' },
        timeout_ms: { type: 'number', description: 'send：等待就绪的上限毫秒（缺省用会话默认）' },
        signal: { type: 'string', enum: [...ALLOWED_SIGNALS], description: 'signal：发给前台进程组的信号' },
        offset: { type: 'number', description: 'read：从第几个字符开始（缺省接上次读到的位置）' },
        count: { type: 'number', description: 'read：最多读多少字符' },
      },
      required: ['action'],
    },
    present: (input) => ({ title: `终端：${String(input.action ?? '')}${typeof input.session === 'string' ? ' ' + input.session : ''}`, kind: 'terminal' }),

    async run(input): Promise<ToolOutcome> {
      const action = typeof input.action === 'string' ? input.action : ''
      const injected = input as InjectedInput

      if (action === 'list') {
        const rows = [...owned.values()].map((e) => ({ id: e.id, status: e.session.status(), pid: e.session.pid(), tier: e.tier }))
        return { kind: 'success', output: rows.length === 0 ? '（没有自己开的会话）' : JSON.stringify(rows, null, 2) }
      }

      if (action === 'open') {
        // 没有真 PTY 就不开：管道档是页面渲染用的行式契约，与「模型可用的终端」不是同一个东西
        // （行编辑/信号/TUI 都不同）——静默换档等于悄悄换语义。
        if (loadPty() === null) {
          return {
            kind: 'error',
            // 「没装」最常见的原因是**瘦安装**（`--omit=optional`）：那是有意为之、不是故障，
            // 所以把话说到「怎么拿回来」，而不是让用户去猜原生依赖为什么缺。
            message:
              '本机拿不到 node-pty（原生依赖没装或安装脚本被拦）⇒ 终端工具不可用；有界命令请用 bash。'
              + '若安装时用了 --omit=optional（瘦安装），重装时不带它即可（npm i -g @daluo/cli）。',
          }
        }
        if (owned.size >= 8) return { kind: 'error', message: `已经开着 ${owned.size} 个会话（上限 8）：先 close 掉不用的` }
        const sandboxWs = typeof injected.sandbox?.workspace === 'string' ? injected.sandbox.workspace : injected.cwd ?? config.cwd
        const useSandbox = typeof injected.sandbox?.workspace === 'string' && injected.sandbox.workspace !== ''
        // fail-closed 门（spec/sandbox.md 演进节）：REQUIRE 开着而本次没有沙箱 ⇒ 开都别开
        // （bash 用 sandboxLaunch 的返回判断；终端在 open 之前用 effectiveKind，不开进程、无副作用）。
        const eff = useSandbox
          ? await sandboxEffectiveKind(sandboxWs, { readOnly: injected.sandbox?.readOnly === true })
          : ({ kind: 'none' as const, detail: '当前档位未注入沙箱' })
        const refuse = sandboxRefusal(eff)
        if (refuse !== undefined) return { kind: 'error', message: refuse }
        const session = await registry.open({
          cwd: injected.cwd ?? config.cwd,
          ...(config.shell === undefined ? {} : { shell: config.shell }),
          ...(config.shellArgs === undefined ? {} : { shellArgs: config.shellArgs }),
          /**
           * 围栏只认 **policy 注入的那一份**（本工具不自造策略）。没注入（危险档/没开沙箱开关）就不传，
           * 与 bash 的行为完全一致。
           */
          ...(useSandbox ? { sandbox: { workspace: sandboxWs, readOnly: injected.sandbox?.readOnly === true } } : {}),
        })
        const enforcement = session.sandboxEnforcement()
        owned.set(session.id, { id: session.id, tier: injected.shellTier ?? 'read-only', session })
        // 两种「没有围栏」**必须分开说**（活体抓到旧文案把第二種说成第一种）：
        // ① 政策这一档就没要求（危险档，或部署关掉了开关）② 要求了但本平台取不到后端（裸跑）
        const fence =
          enforcement !== 'none'
            ? `（OS 围栏：${enforcement}）`
            : useSandbox
              ? '（**本次没有 OS 围栏**：政策要求了，但本平台没有可用的沙箱后端 ⇒ 裸跑）'
              : '（本次没有 OS 围栏：当前档位没有要求——危险档，或部署关掉了 bash 沙箱开关）'
        return { kind: 'success', output: clipTerminalOutput(`会话 ${session.id} 已就绪 ${fence}\n${session.motd}`) }
      }

      const picked = pick(input)
      if (!picked.ok) return { kind: 'error', message: picked.message }
      const { entry } = picked

      if (action === 'send' || action === 'signal') {
        // **钉档**：policy 每次调用都注入当前档位；比开档时窄 ⇒ 拒（要换档就 close 再 open）。
        const now = injected.shellTier ?? 'read-only'
        const pinned = SHELL_TIER_WIDTH[entry.tier] ?? 1
        const current = SHELL_TIER_WIDTH[now] ?? 1
        if (current < pinned) {
          return {
            kind: 'error',
            message: `会话 ${entry.id} 是在「${entry.tier}」档下开的，现在是「${now}」——窄了。为免「开一个宽档会话再降档」绕过，这个会话不再接受输入：请 close 掉，需要就在当前档重新 open`,
          }
        }
      }

      if (action === 'send') {
        const text = typeof input.text === 'string' ? input.text : ''
        const timeoutMs = typeof input.timeout_ms === 'number' ? input.timeout_ms : undefined
        let op
        try {
          op = entry.session.send(text, { submit: input.submit !== false, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
        } catch (error) {
          if (error instanceof TerminalSendBusyError) return { kind: 'error', message: error.message }
          throw error
        }
        const settled = await op.done
        const output = clipTerminalOutput(op.readOutput().delta)
        return {
          kind: 'success',
          output:
            `${output || '(无输出)'}\n[${settled.waitReason}；status=${settled.sessionStatus.kind}` + // 活体抓到过写成对象 ⇒ `[object Object]`
            `${entry.session.pid() === undefined ? '' : ` pid=${entry.session.pid()}`}${settled.truncated ? ' truncated' : ''}]`,
        }
      }

      if (action === 'read') {
        const offset = typeof input.offset === 'number' ? input.offset : undefined
        const count = typeof input.count === 'number' ? input.count : undefined
        const page = entry.session.read({ ...(offset === undefined ? {} : { offset }), ...(count === undefined ? {} : { count }) })
        return {
          kind: 'success',
          output: `${clipTerminalOutput(page.text) || '(无输出)'}\n[行 ${page.lineBegin}..${page.lineEnd} / 共 ${page.totalLines} 行${page.truncated ? ' truncated' : ''}]`,
        }
      }

      if (action === 'signal') {
        const signal = (typeof input.signal === 'string' ? input.signal : 'SIGINT') as TerminalSignal
        if (!ALLOWED_SIGNALS.includes(signal)) return { kind: 'error', message: `信号 ${signal} 不在允许表（${ALLOWED_SIGNALS.join('/')}）` }
        const delivered = entry.session.signal(signal)
        return { kind: 'success', output: delivered ? `已发 ${signal}（前台进程组）` : `${signal} 没发出去（会话已退出？status=${entry.session.status()}）` }
      }

      if (action === 'close') {
        owned.delete(entry.id)
        await entry.session.dispose()
        return { kind: 'success', output: `会话 ${entry.id} 已关闭` }
      }

      return { kind: 'error', message: `未知 action：${action}（open/send/read/signal/close/list）` }
    },
  }
}
