/**
 * **`repl` 工具（Code Mode）**（`R-01`，`spec/repl-tool.md`）。
 *
 * 模型写**一个脚本**，脚本里顺序地 `await tools.read({...})`，只把最终结论带回上下文
 * ——中间结果留在脚本变量里，于是「读三个文件再 grep」不再是 4 次往返 + 4 段正文进 prompt。
 *
 * 十项纪律都在 spec 的决策 1–10；这里只写**实现上必须记住的四条**：
 * 1. **它是工具**，调度语义零变化；脚本内每次调用都走**同一个** dispatch（policy/guardian 一个不少）
 *    ——执行入口由 dispatch 注入（`replScoped`），本文件不碰 registry / log。
 * 2. **同进程 `node:vm`**：不引 worker/子进程。**它不是安全边界**（`eval`/原型链都能绕），
 *    防的是误伤与死循环；真正的边界是 policy + OS 沙箱。
 * 3. **只在 `danger-full` 档暴露**（装配面不给 + `pre-execute` 再判一次）。
 * 4. **内层调用不落事件**（`tool/call` 只能来自 assistant 消息），故第一版**只收只读四件**，
 *    并把 `trace` 带进外层结果——否则完成门/rewind/会话归属会同时假绿。
 */
import vm from 'node:vm'

import type { Tool } from '../tool.ts'
import { resolveToolName } from '../tool-aliases.ts'
import { LSP, READ_FILE, REPL, GREP, GLOB } from './names.ts'

/** 第一版能被脚本调用的工具（**显式名单**：不按 `readOnly === true` 取——那会带进 open_file/notify/monitor）。 */
export const REPL_TOOL_NAMES = [READ_FILE, GREP, GLOB, LSP] as const

/** 步数预算（每次 `await tools.X(...)` 记一步）。 */
export const REPL_MAX_STEPS = 50_000
/** 单次 `runInContext` 分片的同步超时（纯同步死循环靠它）。 */
export const REPL_SLICE_MS = 2_000
/** 整脚本墙钟（不含等人批的时间）。 */
export const REPL_WALL_MS = 30_000
/** 并发上限（超出即拒，不排队）。 */
export const REPL_MAX_CONCURRENCY = 8
/** console 收集上限（字符）。 */
export const REPL_CONSOLE_MAX = 8 * 1024
/** trace 上限：条数与累计字符（它本身就是摘要，不是全量日志）。 */
export const REPL_TRACE_MAX = 200
export const REPL_TRACE_CHARS = 4_000

/** 一次内层调用的结果（由 dispatch 注入的实现返回）。 */
export interface ReplExecResult {
  ok: boolean
  /** 给脚本的返回值（工具的输出；错误时是错误消息）。 */
  output: unknown
}

/** 内层执行器：**由 dispatch 注入**（它同时握着 log/decision/ask 通道…）。 */
export type ReplExecutor = (toolName: string, input: unknown, opts: { signal?: AbortSignal }) => Promise<ReplExecResult>

export interface ReplToolOptions {
  /** 本轮**声明集合**（真正发出去的工具 schema）；与只读名单取交集。 */
  declared: () => readonly string[]
  /** 执行器（dispatch 注入；缺 ⇒ 报错，不静默降级）。 */
  executor: () => ReplExecutor | undefined
  /** 会话 id（会话级 vm 的 key）。 */
  sessionId: () => string
  /** 外部取消（用户按停 / 子代理 stop）。 */
  signal?: () => AbortSignal | undefined
  /** 整脚本墙钟（`DALUO_REPL_TIMEOUT_MS`；缺省 `REPL_WALL_MS`）。 */
  wallMs?: number
}

interface TraceRow {
  tool: string
  args: string
  ok: boolean
}

/** 把内层调用的参数压成一行摘要（trace 要短）。 */
function 摘要(input: unknown): string {
  const 字 = JSON.stringify(input) ?? ''
  return 字.length <= 120 ? 字 : `${字.slice(0, 120)}…`
}

/**
 * 跑一段脚本。**导出的纯执行器**（判据直接喂它，不必起一整个 runner）。
 *
 * 返回 `{ output, error? }`：成功时 `output` 是脚本最后的表达式值；失败时 `error` 带「第几行 + 消息」。
 * **两种都带 trace**（失败也带——否则「它跑过什么」这个问题在出事时反而答不出来）。
 */
export async function runReplScript(input: {
  script: string
  state: Record<string, unknown>
  declared: readonly string[]
  executor: ReplExecutor | undefined
  signal?: AbortSignal
  /** 注入 clock（判据用）。 */
  now?: () => number
  /** 整脚本墙钟（判据用短值；缺省 `REPL_WALL_MS`）。 */
  wallMs?: number
}): Promise<{ output: unknown; error?: string; trace: TraceRow[]; console: string; steps: number }> {
  const now = input.now ?? Date.now
  /** **等人批的时间不计入墙钟**（spec 决策 9）：内层调用在飞的那段不算脚本自己的耗时。 */
  let 暂停累计 = 0
  /** 有内层调用在飞时，计费时钟**冻结**在起跑那一刻（不能等到它返回才扣，否则墙钟会在等待中误伤）。 */
  let 冻结在: number | undefined
  const 计费时 = (): number => 冻结在 ?? now() - 暂停累计
  const trace: TraceRow[] = []
  let consoleText = ''
  let steps = 0
  let 已退出 = false
  /** 墙钟定时器（`finally` 里清：正常完成也要清，否则每次调用留一个 30s 定时器）。 */
  let 计时: ReturnType<typeof setInterval> | undefined
  const 墙钟 = input.wallMs ?? REPL_WALL_MS
  const 截止 = 计费时() + 墙钟

  if (input.executor === undefined) {
    return { output: undefined, error: 'repl: 内层执行器未注入（装配坏了）——拒绝执行脚本', trace, console: '', steps }
  }
  // **声明集合 ∩ 只读名单**：交集为空 ⇒ fail loud（暴露一个什么也调不了的 REPL 是自欺）
  const 允许 = REPL_TOOL_NAMES.filter((n) => input.declared.includes(n))
  if (允许.length === 0) {
    return { output: undefined, error: 'repl: 本轮没有可用的只读工具（声明集合 ∩ 只读名单为空）——拒绝执行', trace, console: '', steps }
  }

  /** 并发闸：只读可以并行，但要有上限；超出**拒绝**而不是排队。 */
  let 在飞 = 0
  const tools: Record<string, (args: unknown) => Promise<unknown>> = {}
  for (const 名 of 允许) {
    tools[名] = async (args: unknown): Promise<unknown> => {
      if (已退出) throw new Error('repl: 脚本已中止')
      if (input.signal?.aborted === true) throw new Error('repl: 脚本已中止（用户停止）')
      if (计费时() > 截止) throw new Error('repl: 超出脚本墙钟')
      steps += 1
      if (steps > REPL_MAX_STEPS) throw new Error(`repl: 超出步数预算（${REPL_MAX_STEPS}）`)
      if (在飞 >= REPL_MAX_CONCURRENCY) throw new Error(`repl: 并发超过上限（${REPL_MAX_CONCURRENCY}），这条被拒（不排队）`)
      在飞 += 1
      const 开始 = now()
      if (冻结在 === undefined) 冻结在 = 计费时()
      try {
        const r = await input.executor!(名, args, { ...(input.signal ? { signal: input.signal } : {}) })
        if (trace.length < REPL_TRACE_MAX) trace.push({ tool: 名, args: 摘要(args), ok: r.ok })
        return r.output
      } finally {
        在飞 -= 1
        暂停累计 += now() - 开始 // 这段是「等工具/等人批」，不计入脚本墙钟
        if (在飞 === 0) 冻结在 = undefined
      }
    }
  }
  // **未声明的名字**：不是 undefined（那会崩在 TypeError 上），而是一条能读懂的错误
  const proxy = new Proxy(tools, {
    get(target, prop: string | symbol): unknown {
      if (typeof prop !== 'string') return undefined
      const 命中 = target[prop]
      if (命中 !== undefined) return 命中
      // 名字归一（`T-05`）：脚本里可能写 `tools.Read(...)`/`tools.read_file(...)`（别的 harness 的写法），
      // 归一到本轮允许集里的规范名；仍认不出就走下面那条可读错误。
      const 规范 = resolveToolName(prop, 允许)
      const 归一 = 规范 === undefined ? undefined : target[规范]
      if (归一 !== undefined) return 归一
      return async (): Promise<unknown> => {
        throw new Error(
          `repl: 工具 ${prop} 不在本轮可用集合（只读名单：${允许.join(' / ')}）——`
          + '需要它就请主代理在 tools 里声明它',
        )
      }
    },
  })

  const 写 = (s: string): void => {
    if (已退出) return // **中止后不再写 console**（否则中止之后日志还在长）
    const 剩余 = REPL_CONSOLE_MAX - consoleText.length
    if (剩余 <= 0) return
    consoleText += s.length <= 剩余 ? s : s.slice(0, 剩余)
  }
  const sandbox = {
    state: input.state,
    tools: proxy,
    console: {
      log: (...a: unknown[]) => 写(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      error: (...a: unknown[]) => 写(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
    },
  }
  const ctx = vm.createContext(sandbox, { codeGeneration: { strings: true, wasm: false } })
  try {
    /**
     * **包成 async 并尽量返回「最后那个表达式的值」**（普通脚本没有顶层 await，所以必须包）：
     * 先试「表达式形态」(`return ( <script> )`)——单表达式脚本（最常见：一个管道或一个对象字面量）能直接拿到值；
     * 语法不成立（多语句脚本）就退回语句形态，此时**脚本要自己 `return`**（工具描述里写明）。
     */
    /**
     * 三种包装，按「最可能拿到返回值」的顺序试编译（**都是编译期试，不执行**）：
     * ① **语句 + 末行表达式**（最常见：`const a = ...; const b = ...; a + b`）——把最后一行当返回值；
     * ② **单表达式**（整段就是一个表达式）；
     * ③ **纯语句**（脚本自己 `return`；多语句且末行不是表达式时走这里）。
     * 依次尝试是为了让「脚本最后一行写个表达式就有值」这个**最自然**的用法成立。
     */
    const 行s = input.script.split('\n')
    let 末行 = 行s.length - 1
    while (末行 >= 0 && 行s[末行]!.trim() === '') 末行 -= 1
    const 头 = 行s.slice(0, Math.max(0, 末行)).join('\n')
    const 尾 = 末行 >= 0 ? 行s[末行]! : ''
    /**
     * 三种包装，按「最可能拿到返回值」的顺序试编译（**都是编译期试，不执行**）。
     * 每种自带**行号映射**（第一轮审查 P1）：wrapper 插了几行就减几行，不能一律 -1。
     */
    const 候选: { 源码: string; 映射: (n: number) => number }[] = [
      {
        /**
         * ① 语句 + 末行表达式（最常见：`const a = …; a`）。**`return (` 与末行写在同一行**——
         * 这样 wrapper 只比用户脚本多**一行**（第一行 `(async () => {`），行号映射对所有行都是「-1」一个偏移。
         * 分三行写会让末行表达式的偏移变成 -2 且 V8 有时把抛点算到收尾括号那行（实测），换算就不可靠了。
         */
        源码: 头 === '' ? `(async () => {\nreturn (${尾})\n})()` : `(async () => {\n${头}\nreturn (${尾})\n})()`,
        映射: (n) => Math.max(1, n - 1),
      },
      { 源码: `(async () => { return (\n${input.script}\n) })()`, 映射: (n) => Math.max(1, n - 1) },
      { 源码: `(async () => {\n${input.script}\n})()`, 映射: (n) => Math.max(1, n - 1) },
    ]
    let 命中: { 源码: string; 映射: (n: number) => number } | undefined
    let script: vm.Script | undefined
    for (const c of 候选) {
      try {
        script = new vm.Script(c.源码, { filename: 'repl.js' })
        命中 = c
        break
      } catch {
        continue // 这种包装与脚本语法不合，试下一个
      }
    }
    if (script === undefined || 命中 === undefined) throw new SyntaxError('脚本语法错误（三种包装都编译不过）——检查括号与引号')
    const result: unknown = script.runInContext(ctx, { timeout: REPL_SLICE_MS })
    /**
     * **整脚本墙钟**：只有「同步超时」挡不住 `await 永不 settle` 的脚本 —— 必须与墙钟 race，
     * 并且**每个内层调用点**也检查 signal/deadline（见 `tools[名]`）。
     */
    /**
     * **墙钟用轮询而不是单个 `setTimeout`**（第二轮审查 P1）：单次定时器按**真实时间**到点就会误伤
     * 「慢工具/等人批」——而那段按 spec 不该计入。轮询每 25ms 看一次**计费时**（已扣掉等待），
     * 于是「脚本自己耗掉 30s」才会到点。
     */
    let 拒绝: ((e: Error) => void) | undefined
    const output = await Promise.race([
      result as Promise<unknown>,
      new Promise((_r, reject) => {
        拒绝 = (e: Error): void => reject(e)
        计时 = setInterval(() => {
          if (计费时() > 截止) 拒绝?.(new Error(`repl: 超出脚本墙钟（${Math.round(墙钟 / 1000)}s）`))
        }, 25)
        计时.unref?.()
      }),
    ])
    return { output, trace, console: consoleText, steps }
  } catch (error) {
    /**
     * **别用 `instanceof Error`**：vm 里抛出来的是**另一个 realm** 的 Error，`instanceof` 为假
     * （第一版就栽在这里：`msg` 变成 `"Error: 第二行炸"`、`stack` 空 ⇒ 行号永远取不到）。
     * 按结构取：`message` / `stack` 有就用。
     */
    const 错误对象 = error as { message?: unknown; stack?: unknown }
    const msg = typeof 错误对象.message === 'string' ? 错误对象.message : String(error)
    // **行号**：从 stack 里找（V8 的 async 栈把 `repl.js:N` 放在 stack）；wrapper 开头加一行 ⇒ 减 1
    const stack = typeof 错误对象.stack === 'string' ? 错误对象.stack : ''
    const m = /repl\.js:(\d+)/.exec(stack) ?? /repl\.js:(\d+)/.exec(msg)
    const 行 = m === null ? undefined : Math.max(1, Number(m[1]) - 1)
    return {
      output: undefined,
      error: `repl 脚本出错${行 === undefined ? '' : `（第 ${行} 行）`}：${msg}`,
      trace,
      console: consoleText,
      steps,
    }
  } finally {
    // 正常/异常都清（异常路径原先会漏一个定时器）
    if (计时 !== undefined) clearInterval(计时)
    已退出 = true
  }
}

/** 结果正文：围栏 + 输出 + console + trace（trace 是**摘要**，不是全量日志）。 */
export function renderReplResult(r: {
  output: unknown
  error?: string
  console: string
  trace: readonly TraceRow[]
  steps: number
}): string {
  /** 序列化失败（BigInt / 循环引用 / 跨 realm 怪对象）**降级成 String()**：渲染不该把工具结果变成 run 级异常。 */
  const 渲染 = (v: unknown): string => {
    if (typeof v === 'string') return v
    try {
      return JSON.stringify(v, null, 2) ?? String(v)
    } catch {
      return String(v)
    }
  }
  const 值 = r.output === undefined ? '' : 渲染(r.output)
  const 行: string[] = []
  行.push('<repl-output>')
  if (r.error !== undefined) 行.push(`[错误] ${r.error}`)
  if (值 !== '') 行.push(值)
  if (r.console !== '') {
    行.push('--- console ---', r.console)
    if (r.console.length >= REPL_CONSOLE_MAX) 行.push(`（console 已达上限 ${REPL_CONSOLE_MAX} 字符，之后的输出被丢弃）`)
  }
  if (r.trace.length > 0) {
    const traceLines = r.trace.map((t) => `- ${t.tool}(${t.args}) ${t.ok ? 'ok' : '失败'}`)
    const 截断 = traceLines.join('\n')
    行.push('--- trace（内层调用摘要，正文不入上下文）---', 截断.length <= REPL_TRACE_CHARS ? 截断 : `${截断.slice(0, REPL_TRACE_CHARS)}…`)
  }
  行.push(`--- ${r.steps} 步 ---`)
  行.push('</repl-output>')
  return 行.join('\n')
}

/** 造工具。**注入缺失 ⇒ 执行时 fail loud**（不是静默「只能跑纯 JS」）。 */
export function createReplTool(opts: ReplToolOptions): Tool {
  return {
    name: REPL,
    description:
      '在一个长期存活的 JS 脚本上下文里编排**只读**工具（Code Mode）：把多个读/搜/诊断调用写进一个脚本，'
      + '只把最终结论带回对话（中间结果留在脚本里 ⇒ 省 token、少往返）。'
      + `用法：脚本里 \`const r = await tools.${READ_FILE}({ path })\`（必须 await；工具名见本轮 tools）；`
      + '跨调用要记住东西就写进 `state`（`var`/`let` 不跨调用）。'
      + `可用工具：${REPL_TOOL_NAMES.join(' / ')}。单脚本墙钟 ${REPL_WALL_MS / 1000}s、步数 ${REPL_MAX_STEPS}、`
      + `并发 ${REPL_MAX_CONCURRENCY}。**注意**：它不是沙箱（同进程 vm），长时间同步循环会拖慢同一进程里的其它会话。`,
    parameters: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'JS 脚本（可以用 await；返回值就是结果）' },
      },
      required: ['script'],
    },
    // 它能跑任意脚本 ⇒ **不能**静态说只读（plan 模式据此拒、MCP 默认不暴露）
    readOnly: false,
    // 需要 dispatch 注入内层执行器（谁握着 log/decision 谁注入）
    replScoped: true,
    async run(input) {
      const script = typeof input.script === 'string' ? input.script : ''
      if (script.trim() === '') return { kind: 'error', message: `${REPL}: 缺 script` }
      const 注入 = input as {
        replState?: Record<string, unknown>
        replExec?: (toolName: string, innerInput: unknown, o?: { signal?: AbortSignal }) => Promise<ReplExecResult>
      }
      const r = await runReplScript({
        script,
        state: 注入.replState ?? {},
        declared: opts.declared(),
        executor: 注入.replExec, // **由 dispatch 注入**；缺失时 runReplScript 会 fail loud
        ...(opts.signal?.() !== undefined ? { signal: opts.signal()! } : {}),
        ...(opts.wallMs !== undefined ? { wallMs: opts.wallMs } : {}),
      })
      const 正文 = renderReplResult(r)
      // 失败也走「成功形状里内嵌 error」：`kind:'error'` 带不了 trace（spec 决策 4）
      if (r.error !== undefined) return { kind: 'success', output: { error: r.error, text: 正文 } }
      void opts.sessionId
      return { kind: 'success', output: 正文 }
    },
  }
}
