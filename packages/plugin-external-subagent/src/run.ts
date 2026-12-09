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

/** stdout **单行**字节上限（外部 agent 的 stdout 是不受信任输入；一项 JSONL 不该无限长）。 */
export const MAX_STDOUT_LINE_BYTES = 1_000_000

/** 杀进程的宽限（先 SIGTERM，给产品自己收尾的机会，再 SIGKILL）。 */
const KILL_GRACE_MS = 3_000

/** 进程退出后等管道关的上限。见 `child.on('exit')` 那段：`'close'` 可能永远不来。 */
const DRAIN_GRACE_MS = 500

const POSIX = process.platform !== 'win32'

/**
 * 跑一次，返回终态或类别化失败。**永不 throw**——工具错误是结果不是崩溃（`tool.ts:2` 的口径）。
 */
export async function runExternal(spec: RunExternalSpec): Promise<RunExternalResult> {
  if (spec.signal?.aborted === true) return { ok: false, category: 'aborted', detail: '调用在启动前已被取消' }

  // `.cmd`/`.bat` **没有安全启动方式**：Node 直接 spawn 会被拒（EINVAL），而经 `shell: true`
  // 启动等于把任务文本当命令行解析——任务里一个 `&` 就是命令注入。所以明确拒，不"尽力而为"。
  // 判断**按扩展名而不按平台**：`.cmd` 在哪个平台都起不来，而且这样这条分支在 mac/Linux 上也能被测到。
  // （探测侧已不列这类候选，这里再兜一道。）
  if (/\.(cmd|bat)$/i.test(spec.bin)) {
    return {
      ok: false,
      category: 'not-installed',
      detail: '不支持 .cmd/.bat 形态（Node 不能直接启动它，经 shell 启动会把任务文本当命令行解析）——请用原生安装的 .exe，或改用 WSL',
    }
  }

  // stdin 是 `'ignore'`（不是 pipe）⇒ 按 stdio 形状取类型，别用 `ChildProcessWithoutNullStreams`
  // （那个要求 stdin 可写，`'ignore'` 下它是 null，TS2322）。
  let child: ChildProcessByStdio<null, Readable, Readable>
  try {
    child = spawn(spec.bin, [...spec.argv], {
      cwd: spec.cwd,
      env: spec.env,
      // stdin 关掉：这些产品在非交互模式下从不读 stdin，留着它只会在某些版本上挂住。
      stdio: ['ignore', 'pipe', 'pipe'],
      /**
       * **独立进程组**：产品会派生子孙进程（MCP server、bash 工具、hooks）。超时/取消时必须能
       * 杀**整棵树**——只杀直接子进程的话，孤儿会继续跑命令、写文件、出网；而且它们继承着
       * stdout/stderr 的写端，会让 `'close'` 永远不来（见下面的 exit 兜底）。
       */
      ...(POSIX ? { detached: true } : {}),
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
    let killedFor: 'timeout' | 'aborted' | 'stdout-limit' | undefined
    let stderrTail = ''
    /** 半行缓冲：流会把一行切成多块，凑齐了再解析；**按 UTF-8 字节计**上限。 */
    let pending = ''
    let pendingBytes = 0
    let stdoutTooLong = false
    let stdoutLimitDetail = ''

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
      // 用户取消是最高优先级：即使之前已因超限/超时开始收尾，也以 aborted 结算。
      killedFor = 'aborted'
      terminate()
    }

    /**
     * 杀**整棵进程树**。产品会派生 MCP server / bash 工具 / hooks 一类子孙进程，
     * `child.kill()` 只杀直接子进程 ⇒ 孤儿继续跑命令、写文件、出网（且它们持着 stdout 写端）。
     * spawn 时加了 `detached: true`，所以直接子进程的 pid 就是新进程组的组长，负 pid 即整组。
     */
    const killTree = (signal: NodeJS.Signals): void => {
      if (POSIX && child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal)
          return
        } catch {
          // 进程组已经没了（或 pid 不可用）⇒ 退回单杀，别让清理本身抛出去。
        }
      }
      child.kill(signal)
    }

    const terminate = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) {
        // 直接子进程已经退了——但子孙可能还在（孤儿）。仍要清一遍组，别把它们漏下。
        killTree('SIGKILL')
        return
      }
      killTree('SIGTERM')
      // 产品可能无视 SIGTERM（或卡在自己的清理里）；宽限后强杀，不让工具调用永远挂着。
      setTimeout(() => {
        killTree('SIGKILL')
      }, KILL_GRACE_MS).unref()
    }

    const timer = setTimeout(() => {
      killedFor ??= 'timeout'
      terminate()
    }, spec.timeoutMs)
    // 不让定时器把 Node 进程本身撑住（工具跑完宿主该能退出）。
    timer.unref()

    spec.signal?.addEventListener('abort', onAbort, { once: true })

    /**
     * 超限：清缓冲、销毁 stdout、杀进程树，**统一交给 classify() 结算**。
     * 不能在这里直接 settle：已到手的终态、abort、timeout 都有自己的优先级（终态 > 超时；abort 最高）。
     * 销毁 stdout 后即使子进程无视信号继续写，父进程也不会再收到 data ⇒ 内存峰值由这里封顶。
     */
    const stdoutOverLimit = (): void => {
      if (stdoutTooLong) return
      stdoutTooLong = true
      pending = ''
      pendingBytes = 0
      stdoutLimitDetail = `stdout 单行超过 ${MAX_STDOUT_LINE_BYTES} 字节上限，已终止`
      killedFor ??= 'stdout-limit'
      try {
        child.stdout.destroy()
      } catch {
        // 已关闭也无妨：下面的 terminate 仍会收进程树
      }
      terminate()
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (stdoutTooLong) return
      let rest = chunk
      for (;;) {
        const index = rest.indexOf('\n')
        if (index === -1) {
          pendingBytes += Buffer.byteLength(rest, 'utf8')
          if (pendingBytes > MAX_STDOUT_LINE_BYTES) {
            stdoutOverLimit()
            return
          }
          pending += rest
          return
        }
        const part = rest.slice(0, index)
        pendingBytes += Buffer.byteLength(part, 'utf8')
        if (pendingBytes > MAX_STDOUT_LINE_BYTES) {
          stdoutOverLimit()
          return
        }
        pending += part
        const line = pending
        pending = ''
        pendingBytes = 0
        handleLine(line)
        rest = rest.slice(index + 1)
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

    /** 最后一行可能没有换行结尾 ⇒ 退出前把它当完整一行解析掉。 */
    const flushPending = (): void => {
      if (pending === '') return
      const rest = pending
      pending = ''
      pendingBytes = 0
      handleLine(rest)
    }

    child.on('close', (code, signal) => {
      exitCode = code
      exitSignal = signal
      flushPending()
      settle(classify())
    })

    /**
     * **兜底结算**。`'close'` 要求进程退出**且两条 stdio 都关**；子孙进程若继承了写端还活着
     * （产品自己 setsid 出去的子进程，`killTree` 也够不着），`'close'` 就永远不来
     * ⇒ Promise 永不 settle ⇒ 工具调用**永久挂住**。挂死比报错严重得多，所以这里在 `'exit'`
     * 之后给管道一个有界的 drain 窗口，到点无论 `'close'` 来没来都结算。
     */
    child.on('exit', (code, signal) => {
      exitCode = code
      exitSignal = signal
      setTimeout(() => {
        if (settled) return
        flushPending()
        settle(classify())
      }, DRAIN_GRACE_MS).unref()
    })

    function classify(): RunExternalResult {
      // **取消优先于一切**：用户主动放弃，答案就算在手里也不该交回去。
      if (killedFor === 'aborted') return { ok: false, category: 'aborted', detail: '调用已取消' }

      /**
       * **终态优先于超时**。已经收到终态说明产品这一步真的做完了，只是收尾慢（或卡在自己清理里）
       * 才被墙钟杀掉——把到手的答案丢掉、报「超过墙钟上限」是**误判失败**（昂贵的委派跑完了
       * 却被说成没跑完）。与 `codex.ts` 头注释的「唯一判据是终态事件」保持一致。
       */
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

      if (killedFor === 'timeout') return { ok: false, category: 'timeout', detail: `超过墙钟上限 ${Math.round(spec.timeoutMs / 1000)}s，已终止` }
      if (killedFor === 'stdout-limit') return { ok: false, category: 'invalid-result', detail: stdoutLimitDetail }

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
