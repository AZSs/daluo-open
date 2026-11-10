/**
 * 评测 harness（`G8-16`，spec/eval-harness.md）：**跑真会话、断言 transcript + usage**。
 *
 * 两种模式（同一套断言，只有模型来源不同）：
 * - **脚本模式**（缺省，`脚本` 数组回放）：真 `AgentRunner`、真工具、真日志、真策略，**模型假**。
 *   量的是**本仓的行为**（工具编排、拒绝、落盘、账）—— 离线、不要 key、可复现。
 * - **真模式**（`--real`）：把那个假 fetch 换成真 provider，其余一字不改。它量的是**模型能力**
 *   （真任务做完没有、做对没有），所以用例的判据只能落在**任务自己的产物**上（文件内容、
 *   验证命令退出码）—— 不发明评分表，那个表会成为第二个真相源。
 *
 * 断言**全部从运行后的会话日志与工作目录现算**（`EventLog.restore` 读盘 + `sumUsage` 重算），
 * 不读 runner 的内存态：「跑完自己说成功」不是证据。
 */
import { existsSync, readFileSync } from 'node:fs'
import { exec } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { createPolicy } from '../../packages/core/src/agent/policy.ts'
import { daluoTools } from '../../packages/core/src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import type { LlmConfig } from '../../packages/core/src/llm/env.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { measureSessionTokens } from '../../packages/core/src/session/token-meter.ts'
import { sumUsage, type UsageTotals } from '../../packages/core/src/session/usage.ts'
import { estimateTokens } from '../../packages/core/src/session/context-budget.ts'
import type { SessionEvent } from '../../packages/core/src/session/event/schema.ts'
import type { Tool } from '../../packages/core/src/agent/tool.ts'
import { 读用例集, type 用例, type 脚本回应 } from './case.ts'

/**
 * **运行器自己装配**（不在 `daluoTools` 里）的工具名 —— 用例可以点名它们。
 * 这份小表是「用例 ↔ 运行器」的接缝：运行器若不再注册其中某个，用例会在调用时报「未知工具」
 * （判据里有一条真跑用例钉着 `working_directory`，所以接缝断了会红，不会静默）。
 */
export const 运行器装配的工具名: readonly string[] = ['working_directory']

export interface 用例结果 {
  name: string
  ok: boolean
  /** 失败原因（空 = 过）。每条写明是哪一条断言、期望与实际。 */
  失败: string[]
  usage: UsageTotals
  /** 本仓自己量出来的提示规模（token；`measureSessionTokens` + 缺省估算表）。 */
  提示规模: number
}

export interface 评测报告 {
  suite: string
  结果s: 用例结果[]
  passed: number
  failed: number
}

/** 脚本化 provider：**按序**喂回应；脚本用完还来请求 ⇒ 抛（用例的脚本不够用，是用例的问题，必须出声）。 */
function 脚本化Llm(脚本: readonly 脚本回应[]): LlmClient {
  let i = 0
  const fetchMock = (async () => {
    const r = 脚本[i]
    i += 1
    if (r === undefined) throw new Error(`eval: 脚本用完（模型又请求了一轮，用例只声明了 ${脚本.length} 轮）`)
    const 调用s: LlmToolCall[] = (r.工具调用 ?? []).map((c, n) => ({
      id: `eval-${i}-${n}`, type: 'function', name: c.名称, arguments: JSON.stringify(c.参数 ?? {}),
    }))
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 调用s.length > 0 ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.文本 ?? null,
          ...(调用s.length > 0 ? { tool_calls: 调用s.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
      ...(r.usage !== undefined ? { usage: r.usage } : {}),
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://eval.invalid/v1', apiKey: 'eval', model: 'eval-scripted' }, fetchMock)
}

/**
 * 真 provider：真 `fetch` + **预算闸**。
 *
 * 闸为什么包在 fetch 上：脚本模式的轮数由 `脚本` 长度**定死**；真模式下轮数是模型自己决定的，
 * 等到跑完再看账，钱已经花出去了。所以 `最多请求` 必须在**发第 N+1 个请求之前**抛。
 *
 * `超了()` 单独返回：抛出的异常在 runner 那边会被包成「运行失败」，原文可能被折成一句
 * 「fetch failed」—— 真正的原因（超了哪条上界）要能原样报给用户。
 */
function 真Llm(
  配置: LlmConfig,
  预算: 用例['预算'] | undefined,
): { llm: LlmClient; 超了: () => string | undefined } {
  const 上界 = 预算?.最多请求
  let 请求数 = 0
  let 超: string | undefined
  const doFetch = (async (...args: Parameters<typeof fetch>) => {
    请求数 += 1
    if (上界 !== undefined && 请求数 > 上界) {
      超 = `预算超了：第 ${请求数} 次请求超过「最多请求 ${上界}」（模型没有在这条上界内收手）`
      throw new Error(超)
    }
    return fetch(...args)
  }) as typeof fetch
  return { llm: new LlmClient(配置, doFetch), 超了: () => 超 }
}

/** 一条验命令的实测结果（退出码 + 合并输出，失败时把输出尾巴报给人）。 */
interface 命令结果 {
  运行: string
  退出码: number
  输出: string
}

/**
 * 跑用例声明的验命令（**评测者自己跑**，不经模型 —— 模型说「测试通过了」不是证据）。
 *
 * 逐条串行：这些命令通常要读同一份工作目录，并行会让「谁污染了谁」变成新的不确定性。
 * 超时给 120s：默认 1s 会把 `npm test` 这种直接判死，而判死会被误读成「模型没做完」。
 */
async function 跑验命令s(
  命令s: readonly { 运行: string; 退出码?: number }[],
  cwd: string,
): Promise<命令结果[]> {
  const 结果s: 命令结果[] = []
  for (const c of 命令s) {
    const r = await new Promise<命令结果>((完成) => {
      exec(c.运行, { cwd, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        // 非 0 退出码时 err 非 null，但 `code` 才是退出码；超时/被杀的 code 是字符串（如 'ETIMEDOUT'）。
        const 码 = err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1
        完成({ 运行: c.运行, 退出码: 码, 输出: `${stdout}${stderr}` })
      })
    })
    结果s.push(r)
  }
  return 结果s
}

/** 按名字取工具：`daluoTools` 里有就用它；运行器装配的那两个名字跳过（运行器会注册）；其余**抛**。 */
function 选用工具(名字s: readonly string[], 全量: readonly Tool[]): Tool[] {
  return 名字s.flatMap((名字) => {
    if (运行器装配的工具名.includes(名字)) return []
    const t = 全量.find((x) => x.name === 名字)
    if (t === undefined) throw new Error(`eval: 用例点名了不存在的工具「${名字}」（内置工具面 + ${运行器装配的工具名.join('/')} 之外）`)
    return [t]
  })
}

/** 日志里的工具调用名（按发生顺序）。 */
function 工具调用名s(事件s: readonly SessionEvent[]): string[] {
  const 名字s: string[] = []
  for (const e of 事件s) {
    if (e.type !== 'message/assistant') continue
    for (const part of e.content) if (part.type === 'tool-call') 名字s.push(part.toolName)
  }
  return 名字s
}

/** `a` 是否为 `b` 的有序子序列。 */
function 是子序列(a: readonly string[], b: readonly string[]): boolean {
  let i = 0
  for (const x of b) if (i < a.length && a[i] === x) i += 1
  return i === a.length
}

/**
 * 占位符替换（用例里写死绝对路径就没法跨机器跑）：`{{工作目录}}` / `{{真身}}`（realpath，`pwd` 的输出口径）
 * / `{{界外}}`（工作目录**之外**的一个临时目录——用例要试「切出去」时指它）。只动字符串值，结构照旧。
 */
function 替换占位(用例: 用例, 值: { 工作目录: string; 真身: string; 界外: string }): 用例 {
  const 换 = (s: string): string =>
    s.replaceAll('{{工作目录}}', 值.工作目录).replaceAll('{{真身}}', 值.真身).replaceAll('{{界外}}', 值.界外)
  const 走 = (v: unknown): unknown =>
    typeof v === 'string'
      ? 换(v)
      : Array.isArray(v)
        ? v.map(走)
        : v !== null && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, 走(x)]))
          : v
  return 走(用例) as 用例
}

/** 最后一条带正文的 assistant 消息（用例的「末条文本含」看它）。 */
function 末条文本(事件s: readonly SessionEvent[]): string {
  for (let i = 事件s.length - 1; i >= 0; i -= 1) {
    const e = 事件s[i] as SessionEvent
    if (e.type !== 'message/assistant') continue
    const 文本 = e.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
    if (文本 !== '') return 文本
  }
  return ''
}

export interface 跑用例选项 {
  工具面?: readonly Tool[]
  /**
   * 真 provider 配置：给了就按**真模式**跑。每条用例单独建 client —— 预算是逐条声明的，
   * 而闸包在 client 的 `fetch` 上。不给 = 脚本模式（缺省，离线、不要 key、可复现）。
   */
  真配置?: LlmConfig
}

/**
 * 跑一条用例：铺工作目录 → 真 runner → 读回日志与文件 → 逐条断言。
 * 失败**不抛**（收集成人话返回）——跑完整套才看得出「坏了几条」，抛第一个会掩盖后面。
 */
export async function 跑用例(
  用例: 用例,
  opts: 跑用例选项 = {},
): Promise<用例结果> {
  const 空账: UsageTotals = { requests: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  /**
   * 模式互斥校验。schema 判不了（模式是运行期才知道的），所以在这儿判；四条都是**用例写错了**：
   * 缺 `脚本` 的脚本模式跑不动、带 `脚本` 的真模式在骗自己、没有预算的真模式是开账单、
   * 脚本模式写了预算则**永不生效**（本仓最危险的失败形态就是「写了却不生效」）。
   */
  const 真模式 = opts.真配置 !== undefined
  const 模式错 = !真模式
    ? 用例.脚本 === undefined
      ? '用例没有声明「脚本」：脚本模式（缺省）必须给回放脚本；要跑真模型请用 --real'
      : 用例.预算 !== undefined
        ? '用例声明了「预算」，但本次是脚本模式 —— 预算只在真模式下有意义，写了永不生效，删掉它'
        : undefined
    : 用例.脚本 !== undefined
      ? '用例声明了「脚本」，但本次是真模式（--real）—— 脚本模式的东西在这儿不生效，删掉它'
      : 用例.预算 === undefined
        ? '真模式用例必须声明「预算」：没有上界的真跑就是开账单'
        : undefined
  if (模式错 !== undefined) {
    return { name: 用例.name, ok: false, 失败: [模式错], usage: 空账, 提示规模: 0 }
  }
  const 工作目录 = await mkdtemp(join(tmpdir(), 'daluo-eval-'))
  // 界外目录（用例要试「切出去 / 读外面」时用 `{{界外}}` 指它）：与工作目录**平级**，保证真在界外。
  const 界外 = await mkdtemp(join(tmpdir(), 'daluo-eval-outside-'))
  用例 = 替换占位(用例, { 工作目录, 真身: await realpath(工作目录), 界外 })
  const 失败: string[] = []
  let usage: UsageTotals = 空账
  let 提示规模 = 0
  try {
    for (const [相对, 内容] of Object.entries(用例.工作目录文件 ?? {})) {
      const 目标 = resolve(工作目录, 相对)
      if (isAbsolute(相对) || !目标.startsWith(resolve(工作目录))) {
        失败.push(`用例自身不合规：工作目录文件路径「${相对}」必须是工作目录内的相对路径`)
        return { name: 用例.name, ok: false, 失败, usage, 提示规模 }
      }
      await mkdir(dirname(目标), { recursive: true })
      await writeFile(目标, 内容, 'utf8')
    }
    const decision = new Context()
    // 沙箱在评测里关掉：用例要的是**编排/权限判据**的确定性，不是各平台的沙箱后端差异。
    decision.on('tools/pre-execute', createPolicy({ cwd: 工作目录, forbiddenCommands: [], enableBashSandbox: false }))
    const 日志 = join(工作目录, '.daluo', 'sessions', 'eval.jsonl')
    let 运行失败: string | undefined
    // 真模式下预算闸会抛（fetch 层），抛出的原文常被 runner 折成「fetch failed」—— 单独留住。
    let 预算闸: (() => string | undefined) | undefined
    let llm: LlmClient
    if (opts.真配置 !== undefined) {
      const r = 真Llm(opts.真配置, 用例.预算)
      llm = r.llm
      预算闸 = r.超了
    } else if (用例.脚本 !== undefined) {
      llm = 脚本化Llm(用例.脚本)
    } else {
      // 上面已校验过，这条不可达；留着是为了让类型收窄，而不是靠 `!`。
      throw new Error('eval: 内部错误 —— 脚本模式走到这里说明模式校验漏了')
    }
    try {
      await new AgentRunner().run({
        prompt: 用例.提示,
        sessionId: 'eval',
        logFile: 日志,
        llm,
        decision,
        tools: 选用工具(用例.工具, opts.工具面 ?? daluoTools),
        env: { cwd: 工作目录 },
        requireGoalCompletion: false,
      })
    } catch (error) {
      运行失败 = error instanceof Error ? error.message : String(error)
    }
    // 断言一律对着**盘上的日志**（不是 runner 的返回值）：运行失败也照评 —— 已落下的那部分仍是事实。
    // 日志可能压根没建起来（如装配阶段就抛）：那时按**空日志**评，失败原因由 `运行失败` 那条给。
    const 有日志 = existsSync(日志)
    let 有残行 = false
    // 残行 = 本次运行没写完：证据基础不完整 ⇒ 用例必须红（静默容忍会拿残缺证据判过/不过）。
    const log = 有日志 ? await EventLog.restore(日志, { onTruncated: () => { 有残行 = true } }) : undefined
    if (有残行) 失败.push('日志末行残行：本次运行不完整（证据基础不成立）')
    const 事件s = log !== undefined ? log.snapshot() : []
    const 原始文本 = 有日志 ? await readFile(日志, 'utf8') : ''
    usage = sumUsage(事件s)
    提示规模 = measureSessionTokens(事件s, estimateTokens).totalTokens
    // 预算闸的原因要**先**报：它是「为什么停的」，比被折叠过的 fetch 报错有用得多。
    const 闸原因 = 预算闸?.()
    if (闸原因 !== undefined) 失败.push(`预算：${闸原因}`)
    if (运行失败 !== undefined) 失败.push(`运行失败：${运行失败}`)
    // 事后闸：prompt token 从盘上日志重算（不信 runner 的内存账），超了报**实际值**才好据此改上界。
    const prompt上界 = 用例.预算?.最多prompt
    if (prompt上界 !== undefined && usage.promptTokens > prompt上界) {
      失败.push(`预算：prompt ${usage.promptTokens} token 超过「最多prompt ${prompt上界}」（实测值写在这里，据此调上界）`)
    }
    // 验命令要在清理工作目录前、由 harness 自己跑（模型的话不算证据）。
    const 命令结果s = await 跑验命令s(用例.断言.命令 ?? [], 工作目录)
    for (const f of 评断言(用例, { 事件s, 原始文本, 工作目录, usage, 提示规模, 命令结果s })) 失败.push(f)
  } finally {
    // 排查用逃生门：真跑红了你得看盘上的日志和产物，而清理会把证据一起删掉。
    // 只在**显式**设了 `DALUO_EVAL_KEEP=1` 时保留（缺省仍然清理，免得临时目录堆积成垃圾）。
    if (process.env.DALUO_EVAL_KEEP === '1') {
      process.stderr.write(`\n[eval] 保留工作目录（DALUO_EVAL_KEEP=1）：${工作目录}\n      界外目录：${界外}\n`)
    } else {
      await rm(工作目录, { recursive: true, force: true })
      await rm(界外, { recursive: true, force: true })
    }
  }
  return { name: 用例.name, ok: 失败.length === 0, 失败, usage, 提示规模 }
}

/** 逐条断言（每条失败给一句「期望 vs 实际」；不抛）。 */
function 评断言(
  用例: 用例,
  ctx: {
    事件s: readonly SessionEvent[]
    原始文本: string
    工作目录: string
    usage: UsageTotals
    提示规模: number
    命令结果s: readonly 命令结果[]
  },
): string[] {
  const 失败: string[] = []
  const 断言 = 用例.断言
  if (断言.工具调用序列 !== undefined) {
    const 实际 = 工具调用名s(ctx.事件s)
    if (!是子序列(断言.工具调用序列, 实际)) {
      失败.push(`工具调用序列：期望有序子序列 [${断言.工具调用序列.join(' → ')}]，实际 [${实际.join(' → ')}]`)
    }
  }
  if (断言.工具结果数 !== undefined) {
    const 实际 = ctx.事件s.filter((e) => e.type === 'tool/result').length
    if (实际 !== 断言.工具结果数) 失败.push(`工具结果数：期望 ${断言.工具结果数}，实际 ${实际}`)
  }
  if (断言.末条文本含 !== undefined) {
    const 实际 = 末条文本(ctx.事件s)
    for (const 片段 of 断言.末条文本含) {
      if (!实际.includes(片段)) 失败.push(`末条文本含：末条正文里没有「${片段}」（实际：${实际.slice(0, 120)}）`)
    }
  }
  if (断言.全文不含 !== undefined) {
    for (const 片段 of 断言.全文不含) {
      if (ctx.原始文本.includes(片段)) 失败.push(`全文不含：日志里出现了不该出现的「${片段}」`)
    }
  }
  if (断言.全文含 !== undefined) {
    for (const 片段 of 断言.全文含) {
      if (!ctx.原始文本.includes(片段)) 失败.push(`全文含：日志里没有该出现的「${片段}」`)
    }
  }
  if (断言.usage !== undefined) {
    for (const 键 of ['requests', 'withUsage', 'promptTokens', 'completionTokens'] as const) {
      const 期望 = 断言.usage[键]
      if (期望 !== undefined && ctx.usage[键] !== 期望) 失败.push(`usage.${键}：期望 ${期望}，实际 ${ctx.usage[键]}`)
    }
  }
  if (断言.文件 !== undefined) {
    for (const [相对, 期望] of Object.entries(断言.文件)) {
      const 路径 = resolve(ctx.工作目录, 相对)
      let 实际: string | undefined
      try {
        实际 = readFileSync(路径, 'utf8')
      } catch {
        实际 = undefined
      }
      if (实际 !== 期望) {
        失败.push(`文件内容：${相对} 期望 ${JSON.stringify(期望)}，实际 ${实际 === undefined ? '（文件不存在）' : JSON.stringify(实际)}`)
      }
    }
  }
  if (断言.提示规模上限 !== undefined && ctx.提示规模 > 断言.提示规模上限) {
    失败.push(`提示规模：本仓自量 ${ctx.提示规模} token，超过上界 ${断言.提示规模上限}（提示或工具面变胖了）`)
  }
  if (断言.命令 !== undefined) {
    for (const [i, 期望] of 断言.命令.entries()) {
      const 实际 = ctx.命令结果s[i]
      const 要 = 期望.退出码 ?? 0
      if (实际 === undefined) {
        失败.push(`命令：第 ${i + 1} 条「${期望.运行}」没跑到（harness 少跑了一条，属实现缺陷）`)
      } else if (实际.退出码 !== 要) {
        // 输出尾巴是「为什么不过」的唯一线索（真模型失败时几乎总是这几行有用）。
        失败.push(`命令：\`${期望.运行}\` 期望退出码 ${要}，实际 ${实际.退出码}；输出尾部：\n${实际.输出.slice(-600)}`)
      }
    }
  }
  return 失败
}

/** 跑一整个用例集（串行：每条都跑真会话，抢 CPU 只会让超时判据变噪音）。 */
export async function 跑用例集(
  目录: string,
  opts: 跑用例选项 & { on结果?: (r: 用例结果) => void } = {},
): Promise<评测报告> {
  const 集 = 读用例集(目录)
  const 传给用例: 跑用例选项 = {}
  if (opts.工具面 !== undefined) 传给用例.工具面 = opts.工具面
  if (opts.真配置 !== undefined) 传给用例.真配置 = opts.真配置
  const 结果s: 用例结果[] = []
  for (const 用例 of 集.用例s) {
    const r = await 跑用例(用例, 传给用例)
    结果s.push(r)
    opts.on结果?.(r)
  }
  const passed = 结果s.filter((r) => r.ok).length
  return { suite: 集.name, 结果s, passed, failed: 结果s.length - passed }
}
