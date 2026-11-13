/**
 * 一次性外部 agent 运行的共用骨架：spawn → 逐行读 → 取终态 → 分类失败 → 收干净。
 *
 * **纪律（抄 DSH 两个 provider 包的公开契约，不自创）**：
 * - **一次运行 = 一个全新进程、一个轮次**，不续接、不池化、不恢复；
 * - **只回最终答案**：推理、工具活动、stderr、用量都不进父会话；
 * - **失败给固定类别**：细节可能是路径、命令、产品内部标识，一律不进模型可见文本。
 *
 * 失败类别取值对齐 DSH（`dsh-subagent-codex/README.zh.md` 的「失败轮次使用粗粒度类别」），
 * 只加本仓需要的三个：`not-installed` / `too-old`（探测面）与 `timeout`（墙钟）。
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'

/** 固定的失败类别。**不许**把产品内部细节塞进这个集合。 */
export type ExternalFailure =
  | 'not-installed'
  | 'too-old'
  | 'limit'
  | 'access-policy'
  | 'service'
  | 'transport'
  | 'product-error'
  | 'invalid-result'
  | 'process'
  | 'timeout'
  | 'aborted'
  | 'unknown'

/** 一行 stdout 解析出的终态。 */
export interface TerminalOutcome {
  readonly ok: boolean
  /** `ok: true` 时的最终答案（非空）。 */
  readonly reply?: string
  /** `ok: false` 时的类别与**安全**事实（不含路径/命令/凭据）。 */
  readonly failure?: { readonly category: ExternalFailure; readonly detail?: string }
}

export interface RunExternalSpec {
  /** 可执行名（探测给的那个）。 */
  readonly bin: string
  /** 完整参数（含任务文本）。 */
  readonly argv: readonly string[]
  /** 子进程工作目录 = 父会话的工作目录。 */
  readonly cwd: string
  /** 已经过白名单的 env（`env.ts`）。 */
  readonly env: Record<string, string>
  /** 外部取消（工具 dispatcher 给的 `signal`）。 */
  readonly signal?: AbortSignal | undefined
  /** 墙钟上限；到点按 `timeout` 结算并杀进程。 */
  readonly timeoutMs: number
  /** 每收到一行调用一次（停顿看门狗据此判「还活着」）。 */
  readonly onActivity?: (() => void) | undefined
  /** 把一行 stdout 解析成终态；返回 `undefined` = 这行不是终态。 */
  readonly parseTerminal: (line: string) => TerminalOutcome | undefined
}

export type RunExternalResult =
  | { readonly ok: true; readonly reply: string }
  | { readonly ok: false; readonly category: ExternalFailure; readonly detail: string }

/** 杀进程的宽限（先 SIGTERM，给产品自己收尾的机会，再 SIGKILL）。 */
const KILL_GRACE_MS = 3_000

/**
 * 跑一次，返回终态或类别化失败。**永不 throw**——工具错误是结果不是崩溃（`tool.ts:2` 的口径）。
 */
export async function runExternal(spec: RunExternalSpec): Promise<RunExternalResult> {
  if (spec.signal?.aborted === true) return { ok: false, category: 'aborted', detail: '调用在启动前已被取消' }

  // stdin 是 `'ignore'`（不是 pipe）⇒ 按 stdio 形状取类型，别用 `ChildProcessWithoutNullStreams`
  // （那个要求 stdin 可写，`'ignore'` 下它是 null，TS2322）。
  let child: ChildProcessByStdio<null, Readable, Readable>
  try {
    child = spawn(spec.bin, [...spec.argv], {
      cwd: spec.cwd,
      env: spec.env,
      // stdin 关掉：这些产品在非交互模式下从不读 stdin，留着它只会在某些版本上挂住。
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(process.platform === 'win32' ? { windowsHide: true } : {}),
    })
  } catch (error) {
    // spawn 本身失败（ENOENT 等）。探测已经拦过一次，走到这里说明环境在探测后变了。
    return { ok: false, category: 'not-installed', detail: `无法启动 ${spec.bin}（${errorCode(error)}）` }
  }

  return await new Promise<RunExternalResult>((resolve) => {
    let settled = false
    let terminal: TerminalOutcome | undefined
    let exitCode: number | null = null
    let exitSignal: string | null = null
    let killedFor: 'timeout' | 'aborted' | undefined
    let stderrTail = ''
    /** 半行缓冲：流会把一行切成多块，凑齐了再解析。 */
    let pending = ''

    const settle = (result: RunExternalResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      spec.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const handleLine = (line: string): void => {
      if (line.trim() === '') return
      spec.onActivity?.()
      let parsed: TerminalOutcome | undefined
      try {
        parsed = spec.parseTerminal(line)
      } catch {
        /**
         * 解析器自己炸了（产品给了畸形的 JSON、或解析器有 bug）。**必须在这里兜住**：
         * 这段跑在 `stdout.on('data')` 的回调里，抛出去就是**未捕获异常**——它会打穿整个进程，
         * 而 Promise 永远不会 settle（工具调用挂死，比报错严重得多）。
         * 归类为 `invalid-result`：产品给了东西，但我们没能从里面取出可用的终态。
         */
        terminal = { ok: false, failure: { category: 'invalid-result', detail: '终态行解析失败' } }
        return
      }
      if (parsed !== undefined) terminal = parsed
    }

    const onAbort = (): void => {
      killedFor ??= 'aborted'
      terminate()
    }

    const terminate = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.kill('SIGTERM')
      // 产品可能无视 SIGTERM（或卡在自己的清理里）；宽限后强杀，不让工具调用永远挂着。
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, KILL_GRACE_MS).unref()
    }

    const timer = setTimeout(() => {
      killedFor ??= 'timeout'
      terminate()
    }, spec.timeoutMs)
    // 不让定时器把 Node 进程本身撑住（工具跑完宿主该能退出）。
    timer.unref()

    spec.signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      pending += chunk
      let index = pending.indexOf('\n')
      while (index !== -1) {
        const line = pending.slice(0, index)
        pending = pending.slice(index + 1)
        handleLine(line)
        index = pending.indexOf('\n')
      }
    })

    // stderr 只留尾巴做安全摘要的来源，**永远不进模型可见文本**（可能含路径与凭据）。
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      spec.onActivity?.()
      stderrTail = (stderrTail + chunk).slice(-2_000)
    })

    child.on('error', (error) => {
      settle({ ok: false, category: 'not-installed', detail: `子进程出错（${errorCode(error)}）` })
    })

    child.on('close', (code, signal) => {
      exitCode = code
      exitSignal = signal
      // 最后一行可能没有换行结尾。
      if (pending !== '') {
        handleLine(pending)
        pending = ''
      }
      settle(classify())
    })

    function classify(): RunExternalResult {
      if (killedFor === 'aborted') return { ok: false, category: 'aborted', detail: '调用已取消' }
      if (killedFor === 'timeout') return { ok: false, category: 'timeout', detail: `超过墙钟上限 ${Math.round(spec.timeoutMs / 1000)}s，已终止` }

      if (terminal !== undefined) {
        if (!terminal.ok) {
          const category = terminal.failure?.category ?? 'product-error'
          const detail = terminal.failure?.detail
          return { ok: false, category, detail: detail === undefined ? failureText(category) : `${failureText(category)}（${detail}）` }
        }
        const reply = terminal.reply ?? ''
        if (reply.trim() === '') {
          return { ok: false, category: 'invalid-result', detail: '产品报了成功但没有给出任何答案文本' }
        }
        return { ok: true, reply }
      }

      // 没有终态行：进程怎么死的才是事实。
      const how = exitSignal !== null ? `被信号 ${exitSignal} 终止` : `退出码 ${exitCode ?? '未知'}`
      const hint = stderrHint(stderrTail)
      return { ok: false, category: 'process', detail: `产品没有给出终态就结束（${how}）${hint}` }
    }
  })
}

/** 类别 → 给模型看的固定说明。**不含**路径、命令、产品内部标识。 */
export function failureText(category: ExternalFailure): string {
  switch (category) {
    case 'not-installed': return '外部 agent 未安装或不可启动'
    case 'too-old': return '外部 agent 版本过低'
    case 'limit': return '外部 agent 触到用量或速率上限'
    case 'access-policy': return '外部 agent 的权限策略拒绝了这次任务'
    case 'service': return '外部 agent 的服务端错误'
    case 'transport': return '与外部 agent 的连接中断'
    case 'product-error': return '外部 agent 报错'
    case 'invalid-result': return '外部 agent 的返回不是可用的最终答案'
    case 'process': return '外部 agent 进程异常结束'
    case 'timeout': return '外部 agent 超过墙钟上限'
    case 'aborted': return '调用已取消'
    case 'unknown': return '外部 agent 失败（原因未知）'
  }
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'unknown'
}

/**
 * 从 stderr 尾巴里只挑**一种**安全事实：有没有出现认证/网络的通用词。
 * 原文一律不外传——stderr 里常有绝对路径、模型名与账号标识。
 */
function stderrHint(tail: string): string {
  if (tail === '') return ''
  if (/unauthorized|authentication|not logged in|api key/i.test(tail)) return '；看起来是认证没配好'
  if (/rate.?limit|quota/i.test(tail)) return '；看起来是用量受限'
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(tail)) return '；看起来是网络不通'
  return ''
}
