/**
 * 评测 harness（`G8-16`，spec/eval-harness.md）：**跑真会话、断言 transcript + usage**。
 *
 * 两种模式（同一套断言，只有**谁在跑 agent**不同）：
 * - **脚本模式**（缺省，`脚本` 数组回放）：真 `AgentRunner`、真工具、真日志、真策略，**模型假**。
 *   量的是**本仓的行为**（工具编排、拒绝、落盘、账）—— 离线、不要 key、可复现。
 * - **真模式**（`--real`）：**进程外** spawn `daluo run`（本地或 SSH，见 `executor.ts`）。
 *   早先是在进程内把假 fetch 换成真 provider —— 那套装配只装用例点名的几个工具，
 *   与用户摸到的全套产品工具面差一大截（实测 56 秒 / 15.9 万 vs 100.5 秒 / 21.5 万 token）。
 *   它量的是**模型能力**（真任务做完没有、做对没有），所以用例的判据只能落在**任务自己的产物**上
 *   （文件内容、验证命令退出码）—— 不发明评分表，那个表会成为第二个真相源。
 *
 * 断言**全部从运行后的会话日志与工作目录现算**（`EventLog.restore` 读盘 + `sumUsage` 重算），
 * 不读 runner 的内存态：「跑完自己说成功」不是证据。
 */
import { existsSync, readFileSync } from 'node:fs'
import { exec } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, basename } from 'node:path'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { createPolicy } from '../../packages/core/src/agent/policy.ts'
import { daluoTools } from '../../packages/core/src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import { RECALL } from '../../packages/core/src/agent/tools/names.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { projectMemoryFile } from '../../packages/core/src/session/project-paths.ts'
import { measureSessionTokens } from '../../packages/core/src/session/token-meter.ts'
import { sumUsage, type UsageTotals } from '../../packages/core/src/session/usage.ts'
import { 汇总缓存, 用例缓存列, type 用例缓存列 as 缓存列 } from './cache-report.ts'
import { estimateTokens } from '../../packages/core/src/session/context-budget.ts'
import type { SessionEvent } from '../../packages/core/src/session/event/schema.ts'
import type { Tool } from '../../packages/core/src/agent/tool.ts'
import { 读用例集, type 用例, type 脚本回应 } from './case.ts'
import { 解析记忆条 } from '../memory-recall.ts'
import type { 执行器, 配置隔离 } from './executor.ts'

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
  /**
   * **缓存命中列**（`P2`，spec/eval-harness.md 演进「对外缓存命中对标表」）：per-task 的
   * prompt/cached/命中率 + 缺账/首冷口径，算法复用 `cache-observability.ts` 的稳态定义。
   * 与 `usage` 分开：`usage` 是**全量**账；这一列是**稳态口径**（排首冷、至少两轮才成率）。
   */
  cache: 缓存列
  /**
   * 真模式下 `daluo run` 自己的退出码（脚本模式 undefined）。
   *
   * **不参与判过**：评测量的是**模型能力**（任务做完没有），产品自评「本次算不算完成」
   * 是产品的事 —— 实测它会把 `node --test` 全过判成 `verification-missing`（退 1），
   * 那是产品的判定缺陷，不该把「模型做对了」的用例记成模型失败。
   * 但**执行器起不来**要判红（那是这条评测根本没跑成，见 `启动失败`）。
   */
  退出码?: number
  /**
   * 本次运行里模型**主动去读了记忆文件**（工具入参指向 `memory.jsonl`）。
   *
   * 消融（`--ablate`）必须看这个数：**关掉自动召回不等于模型看不到记忆** ——
   * `memory.jsonl` 就躺在工作目录的 `.daluo/` 下，模型完全可以自己 `read_file` / `grep` 它。
   * 2026-11-10 实测：一条用例的「关」组先去 `glob *` 看见它、再 `grep check|bun|npm` 读出来，
   * 于是答对了 —— 报告把那条记成「无分辨力（任务不靠记忆）」，而真相是**关组作弊**。
   * 没有这个字段，这类污染根本发现不了，而它会系统性地把「注入有用」压成「注入没用」。
   */
  读过的记忆文件?: boolean
  /**
   * 这一轮**实际注入**了哪些记忆 key（从日志的 `context/injected` 块里读，按出现顺序）。
   *
   * 消融（`--ablate`）靠它把两种会读反的情况分开：
   * - 开组没注入那条必需的记忆 ⇒ `漏召回`（召回器没选中），不是 `坏`（用例写错了）；
   * - 关组**也**注入了 ⇒ `开关失效`（旋钮没生效），不是 `无`（任务不靠记忆）。
   *
   * 空数组是**一条都没注入**这个事实（查过了、确实没有），`undefined` 是**没查到**
   * （运行没走到读日志那一步）—— 两者不能混：混了就是拿缺账当测得零。
   */
  注入的记忆?: readonly string[]
  /**
   * 这一轮**常驻索引里列出了**哪些 key（从 `context:memory-index` 块里读）。
   *
   * 为什么必须与 `注入的记忆` 分开：2026-11-12 起自动注入有两块 —— 正文 top-N
   * （`[context:memory]`，要 query 命中）与常驻索引（`[context:memory-index]`，一行一条 key，
   * 不要 query）。**词法零命中时正文块根本不出现**，开组能注进去的只有索引。
   * 只有一个读数的话，那种用例会显示「注入：开组 无」却判 `有` —— 报告自相矛盾，
   * 看的人只能猜是仪表坏了。
   *
   * 实测（`eval/suites/memory-index`，6 条词法零命中的真任务）：5 条开组过/关组不过，
   * 而开组正文块一条都没有 —— 绿是索引带来的。
   */
  索引列出的keys?: readonly string[]
  /**
   * 这一轮**根本没跑起来**（一条模型回复都没有）的原因 —— 与「跑完了但做错了」是两回事。
   *
   * 2026-11-11 实测：provider 账号余额耗尽（HTTP 402），`daluo run` 起得来、日志也落了
   * （`prompt/system` + `context/injected` 都在），但**没有任何 `message/assistant`**。
   * 于是断言逐条红、消融把它读成 `坏` 或 `漏召回` —— 一个「请求一次都没成功」的环境故障
   * 被记成「模型做不对」，而报告看起来完全正常。这类读数必须作废，不能进任何判定。
   */
  未执行?: string
}

/**
 * 这一轮跑起来了没有。
 *
 * 判据只认「日志里有没有模型回复」：**没有任何 `message/assistant` 就等于一次都没答过**。
 * 为什么不用退出码：`daluo run` 在「产品自评未完成」时也退 1（见 `退出码` 那段），而那是
 * 正常跑完的读数 —— 用退出码判会把两者混成一件。也不认 provider 的错误文案：那是外部系统的
 * 措辞，换一家网关就变；而「一条回复都没有」是日志里的结构事实。
 */
export function 跑起来了(事件s: readonly { type?: string }[]): boolean {
  return 事件s.some((e) => e.type === 'message/assistant')
}

export interface 评测报告 {
  suite: string
  结果s: 用例结果[]
  passed: number
  failed: number
  /** 跑批缓存汇总（Σcached/Σprompt 加权 + 口径句；缺账/首冷单独计数）。 */
  缓存汇总: ReturnType<typeof 汇总缓存>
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
 * 找出本轮真跑落下的会话日志。
 *
 * 真模式下日志由 `daluo run` 自己按时间戳命名（`<cwd>/.daluo/sessions/<session>.jsonl`），
 * harness 事先不知道文件名 —— 只能跑完再挑**最新的**那条。多条时取 mtime 最大的：
 * 同一工作目录只跑一轮，所以「最新」就是「本轮」。
 */
async function 找最新日志(工作目录: string): Promise<string | undefined> {
  const 目录 = join(工作目录, '.daluo', 'sessions')
  if (!existsSync(目录)) return undefined
  const 候选 = (await readdir(目录)).filter((f) => f.endsWith('.jsonl'))
  let 最新: string | undefined
  let 最新时 = -1
  for (const f of 候选) {
    const s = await stat(join(目录, f))
    if (s.mtimeMs > 最新时) {
      最新时 = s.mtimeMs
      最新 = join(目录, f)
    }
  }
  return 最新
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
   * 执行器：给了就按**真模式**跑 —— spawn `daluo run`（本地或 SSH，见 `executor.ts`）。
   *
   * 为什么不在进程内 `new AgentRunner().run(...)` 了：那套装配只装用例点名的几个工具，
   * 而用户摸到的 `daluo run` 装全套 16 个 —— 实测同一任务 56 秒 vs 100.5 秒、15.9 万 vs
   * 21.5 万 prompt token。**评测评的不是用户摸到的东西**，这比任何窗口统计都严重。
   *
   * 不给 = 脚本模式（缺省，离线、不要 key、可复现）。
   */
  执行器?: 执行器
  /**
   * 透传给执行器的**额外环境变量**（见 `executor.ts` 的 `执行选项.额外env`）。
   *
   * **只在真模式有意义**：脚本模式的 runner 是 harness 自己在进程内装配的，它压根不装
   * `autoRecall`（那是 CLI/server 的装配点），所以在这里设 `DALUO_AUTO_RECALL=0`
   * 关的是一个**不存在的东西** —— 两组会跑出一模一样的结果，然后被读成「注入没用」。
   * 给了就红，不让它静默生效不了（本仓最危险的失败形态就是「写了却没生效」）。
   */
  额外env?: Readonly<Record<string, string>>
  /**
   * **不铺记忆库**（真模式 + 消融关组专用）：把用例声明的记忆文件从工作目录里去掉。
   *
   * 为什么关组要这么做（2026-11-11 实测）：`DALUO_AUTO_RECALL=0` 只关**自动注入**，
   * `recall` 工具还开着 —— 真任务形态下模型会自己 `recall(query=…)` 把同一份记忆取回来照着做
   * （`14` 的关组原话：「我是从跨会话记忆里取到的」）。于是「关组 = 关掉注入」不成立，
   * 它变成了「换条路拿到同一份记忆」，读数会被记成 `无`（空转）——方向完全相反。
   * 去掉记忆库之后，关组才真的是**没有这条记忆的对照组**。
   *
   * 关组仍可能调 `recall`（那时取到空），所以 `读过的记忆文件` 的检测照样保留：
   * 它现在把 `recall` 调用也算作弊证据，读数会如实变成 `污染` 而不是静默的 `无`。
   */
  不带记忆库?: boolean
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
   * 模式互斥校验。schema 判不了（模式是运行期才知道的），所以在这儿判；每条都是**用例写错了**：
   * 缺 `脚本` 的脚本模式跑不动、带 `脚本` 的真模式在骗自己、没有预算的真模式是开账单、
   * 脚本模式写了预算则**永不生效**（本仓最危险的失败形态就是「写了却不生效」）。
   *
   * `工具` 同理，两个方向都不生效：真模式穿的是产品全套工具面（用例点名也选不出来），
   * 脚本模式则必须点名（否则装全套 = 用例在测自己没打算测的东西）。
   */
  const 真模式 = opts.执行器 !== undefined
  const 模式错 = !真模式
    ? 用例.脚本 === undefined
      ? '用例没有声明「脚本」：脚本模式（缺省）必须给回放脚本；要跑真模型请用 --real'
      : 用例.预算 !== undefined
        ? '用例声明了「预算」，但本次是脚本模式 —— 预算只在真模式下有意义，写了永不生效，删掉它'
        : 用例.后续提示 !== undefined
          ? '用例声明了「后续提示」，但本次是脚本模式 —— 脚本模式的回应是定长数组，第二轮会从头回放同一批回应，续会话在这里不生效；要测多轮请用 --real'
          : 用例.工具.length === 0
            ? '脚本模式用例必须点名「工具」：装全套工具面等于在测用例没打算测的东西'
            : undefined
    : 用例.脚本 !== undefined
      ? '用例声明了「脚本」，但本次是真模式（--real）—— 脚本模式的东西在这儿不生效，删掉它'
      : 用例.预算 === undefined
        ? '真模式用例必须声明「预算」：没有上界的真跑就是开账单'
        : 用例.工具.length > 0
          ? '用例声明了「工具」，但本次是真模式 —— 真模式跑的是 `daluo run` 的全套产品工具面，用例点名的工具选不出来，删掉它'
          : undefined
  if (模式错 !== undefined) {
    return { name: 用例.name, ok: false, 失败: [模式错], usage: 空账, 提示规模: 0, cache: 用例缓存列([]) }
  }
  if (!真模式 && opts.额外env !== undefined && Object.keys(opts.额外env).length > 0) {
    // 见 `跑用例选项.额外env`：脚本模式装配里没有 autoRecall，这里设开关是**关一个不存在的东西**。
    // 静默放过的后果是两组结果完全一样，然后被读成「注入无效」—— 比报错贵得多。
    return {
      name: 用例.name,
      ok: false,
      失败: [`给了额外env（${Object.keys(opts.额外env).join(', ')}），但本次是脚本模式 —— 脚本模式的 runner 不装 autoRecall 这类装配，这个开关在这里不生效；要跑消融请用 --real`],
      usage: 空账,
      提示规模: 0,
      cache: 用例缓存列([]),
    }
  }
  const 工作目录 = await mkdtemp(join(tmpdir(), 'daluo-eval-'))
  // 界外目录（用例要试「切出去 / 读外面」时用 `{{界外}}` 指它）：与工作目录**平级**，保证真在界外。
  const 界外 = await mkdtemp(join(tmpdir(), 'daluo-eval-outside-'))
  /**
   * **用户配置隔离**（真模式）：向执行器要一份「临时配置目录 + 怎么收」，把它给的 env 叠进每一轮。
   *
   * 为什么要隔离（2026-11-11 实测两笔账）：①**全局记忆会串进评测** —— 全局记忆在
   * `<配置目录>/memory.jsonl`，属于「用户过去的会话」，不是用例的一部分；它一进来注入面就混着与
   * 用例无关的条目，而 `不带记忆库` 只删项目那份 ⇒ 关组仍能用 `recall` 把它取回来（同一条
   * 「关组作弊」的洞，只是换了个 store）。②**会写脏用户的真实配置** —— `daluo run --trust` 往
   * `config.json` 追加 `trustedDirs`，只增不减：实测本机已到 227 条，全是跑完就删的临时目录。
   *
   * 为什么由**执行器**决定怎么隔离（而不是这里统一设 `XDG_CONFIG_HOME`）：那是环境变量，SSH
   * 执行器会把它拼进**远端**命令行 —— 本机 `mkdtemp` 出来的路径在远端根本不存在，真跑会因为
   * 读不到凭证整批崩掉。第一版就是这么写的，自审时撤掉（见 `执行器.隔离用户配置`）。
   */
  let 隔离: 配置隔离 | undefined
  if (opts.执行器 !== undefined && opts.执行器.隔离用户配置 !== undefined) {
    隔离 = await opts.执行器.隔离用户配置()
  }
  用例 = 替换占位(用例, { 工作目录, 真身: await realpath(工作目录), 界外 })
  const 失败: string[] = []
  let usage: UsageTotals = 空账
  let 提示规模 = 0
  /** 缓存列（异常路径返回空列：没有事件就不是「命中率 0%」）。 */
  let cache: 缓存列 = 用例缓存列([])
  let 退出码: number | undefined
  // `事件s` 活在上面的 try 里（下面 `finally` 会清工作目录），所以在这一层留一份结论。
  let 读过记忆 = false
  /** `undefined` = 没走到读日志那一步（不是「没注入」—— 那个是空数组）。 */
  let 注入keys: string[] | undefined
  /** 常驻索引里列出过哪些 key（与 `注入keys` 同一个口径：`undefined` = 没查到，`[]` = 查了没有）。 */
  let 索引keys: string[] | undefined
  /** `undefined` = 这一轮跑起来了（或还没跑到判据）；有值 = 一次都没答过。 */
  let 未执行: string | undefined
  /** 多轮用例里**中途**某一轮空转 ⇒ 记在这里（末轮的日志里仍有前几轮的回复，现算会把它盖掉）。 */
  let 中途未执行: string | undefined
  try {
    for (const [相对, 内容] of Object.entries(用例.工作目录文件 ?? {})) {
      const 目标 = resolve(工作目录, 相对)
      if (isAbsolute(相对) || !目标.startsWith(resolve(工作目录))) {
        失败.push(`用例自身不合规：工作目录文件路径「${相对}」必须是工作目录内的相对路径`)
        return { name: 用例.name, ok: false, 失败, usage, 提示规模, cache: 用例缓存列([]) }
      }
      await mkdir(dirname(目标), { recursive: true })
      await writeFile(目标, 内容, 'utf8')
    }
    if (opts.不带记忆库 === true) {
      // 消融关组：连 `recall` 也取不到（见 `跑用例选项.不带记忆库`）。路径从产品那份算，不写死文件名。
      await rm(projectMemoryFile(工作目录, { create: false }), { force: true })
    }
    let 运行失败: string | undefined
    /** 执行器/runner 的原始输出（只用来给「没跑起来」配一条证据尾巴，不参与断言）。 */
    let 运行输出 = ''
    // 缺省指向一个（脚本模式一定会写的）路径：真模式下每轮都会被 `找最新日志` 的结果覆盖。
    let 日志 = join(工作目录, '.daluo', 'sessions', 'eval.jsonl')
    if (opts.执行器 !== undefined) {
      // 真模式：交给执行器（本地 spawn `daluo run`，或 SSH 远端跑完拉回来）。
      // 预算交给**产品自己的闸**（`DALUO_SESSION_MAX_TURNS`）：harness 碰不到子进程的 fetch，
      // 从外面包一层只会造出「评测里有、产品里没有」的第二套上界。
      //
      // **多轮**：首轮用 `提示`，之后用 `后续提示` 逐条续跑**同一个会话**（`--resume`）。断言只在
      // 整个序列跑完后评一次 —— 中间态的文件断言会瞎判（`用例.后续提示` 里写了理由）。
      const 提示s = [用例.提示, ...(用例.后续提示 ?? [])]
      /** 首轮跑出来的会话文件名：后面几轮都续它。传 basename（SSH 那侧 cwd 在远端）。 */
      let 会话文件: string | undefined
      /**
       * **每轮**都判「有没有答过」：中途某一轮空转（余额没了、请求没走通），后面几轮就是花钱演空戏。
       *
       * 判据是**本轮新增了几条 assistant**，不是「日志里有没有 assistant」：续跑的会话日志是
       * **累积**的，末轮里仍有前几轮的回复 —— 在那儿现算会读成「跑起来了」（`跑用例` 末尾那条
       * 事后判据正是这个形态，所以中间那轮的账必须在这里记）。
       */
      let 上轮助手数 = 0
      for (const [序, 本轮提示] of 提示s.entries()) {
        const r = await opts.执行器.跑(工作目录, 本轮提示, {
          ...(用例.预算?.最多请求 !== undefined ? { 最多轮数: 用例.预算.最多请求 } : {}),
          // 全局记忆与真实 trustedDirs 不该跟着实验条件一起回到评测里 —— 隔离 env **排最后**（同键时赢）。
          额外env: { ...(opts.额外env ?? {}), ...(隔离?.env ?? {}) },
          ...(会话文件 !== undefined ? { 续会话: 会话文件 } : {}),
        })
        退出码 = r.退出码
        运行输出 = r.输出
        // 起不来 ⇒ 这条评测根本没跑成，必须红（跟「跑完了但产品自评没做完」是两回事）。
        // 后面的轮次同样起不来，继续跑只是把同一个错误再打一遍。
        if (r.启动失败 !== undefined) {
          失败.push(`执行器起不来：${r.启动失败}`)
          break
        }
        const 本轮日志 = await 找最新日志(工作目录)
        if (会话文件 === undefined && 本轮日志 !== undefined) 会话文件 = basename(本轮日志)
        // 日志由 `daluo run` 自己按时间戳命名（harness 事先不知道文件名）。
        // 找不到就退回一个不存在的路径 —— 下面的 `有日志` 判据会把它当成「没有证据」。
        日志 = 本轮日志 ?? join(工作目录, '.daluo', 'sessions', 'eval.jsonl')
        const 本轮事件s = existsSync(日志) ? (await EventLog.restore(日志)).snapshot() : []
        const 助手数 = 本轮事件s.filter((e) => e.type === 'message/assistant').length
        if (助手数 <= 上轮助手数) {
          const 哪轮 = 提示s.length > 1 ? `第 ${序 + 1}/${提示s.length} 轮` : '这一轮'
          中途未执行 = `${哪轮}**一条模型回复都没有**（日志里只有 system / 用户提示 / 注入块）⇒ 请求根本没走通，不是「模型做不对」` +
            `${运行输出.trim() === '' ? '' : `；原始输出尾部：${运行输出.trim().slice(-400)}`}`
          break
        }
        上轮助手数 = 助手数
      }
    } else {
      if (用例.脚本 === undefined) {
        // 上面已校验过，这条不可达；留着是为了让类型收窄，而不是靠 `!`。
        throw new Error('eval: 内部错误 —— 脚本模式走到这里说明模式校验漏了')
      }
      日志 = join(工作目录, '.daluo', 'sessions', 'eval.jsonl')
      const decision = new Context()
      // 沙箱在评测里关掉：用例要的是**编排/权限判据**的确定性，不是各平台的沙箱后端差异。
      decision.on('tools/pre-execute', createPolicy({ cwd: 工作目录, forbiddenCommands: [], enableBashSandbox: false }))
      try {
        await new AgentRunner().run({
          prompt: 用例.提示,
          sessionId: 'eval',
          logFile: 日志,
          llm: 脚本化Llm(用例.脚本),
          decision,
          tools: 选用工具(用例.工具, opts.工具面 ?? daluoTools),
          env: { cwd: 工作目录 },
          requireGoalCompletion: false,
        })
      } catch (error) {
        运行失败 = error instanceof Error ? error.message : String(error)
      }
    }
    // 断言一律对着**盘上的日志**（不是 runner 的返回值）：运行失败也照评 —— 已落下的那部分仍是事实。
    // 日志可能压根没建起来（如装配阶段就抛）：那时按**空日志**评，失败原因由 `运行失败` 那条给。
    const 有日志 = existsSync(日志)
    let 有残行 = false
    // 残行 = 本次运行没写完：证据基础不完整 ⇒ 用例必须红（静默容忍会拿残缺证据判过/不过）。
    const log = 有日志 ? await EventLog.restore(日志, { onTruncated: () => { 有残行 = true } }) : undefined
    if (有残行) 失败.push('日志末行残行：本次运行不完整（证据基础不成立）')
    const 事件s = log !== undefined ? log.snapshot() : []
    // 「一条模型回复都没有」不是判定，是**这次没测到任何东西**：账面留 `未执行` 给调用方
    // （消融必须据此作废读数），同时把原始输出的尾巴贴出来 —— 没有它，看报告的人只能猜
    // 是模型笨还是余额没了。`跑起来了` 只认日志结构，理由与证据在这里拼。
    // 中途那轮的账优先：末尾日志里仍有前几轮的回复，现算会把它读成「跑起来了」（见 `中途未执行`）。
    const 未执行原因 = 中途未执行 ?? (跑起来了(事件s)
      ? undefined
      : '这一轮**一条模型回复都没有**（日志里只有 system / 用户提示 / 注入块）⇒ 请求根本没走通，不是「模型做不对」' +
        `${运行输出.trim() === '' ? '' : `；原始输出尾部：${运行输出.trim().slice(-400)}`}`)
    未执行 = 未执行原因
    if (未执行 !== undefined) 失败.push(`未执行：${未执行}`)
    读过记忆 = 读过记忆文件(事件s, basename(projectMemoryFile(工作目录, { create: false })))
    注入keys = 注入的记忆keys(事件s)
    索引keys = 索引列出的keys(事件s)
    const 原始文本 = 有日志 ? await readFile(日志, 'utf8') : ''
    usage = sumUsage(事件s)
    提示规模 = measureSessionTokens(事件s, estimateTokens).totalTokens
    cache = 用例缓存列(事件s)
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
    // 配置副本**一律删**（里面有凭证的拷贝，且每轮都会攒一份）—— `DALUO_EVAL_KEEP=1` 也不例外：
    // 那个逃生门是为了看日志与产物，凭证不该因为它被留在盘上。
    if (隔离 !== undefined) await 隔离.清()
  }
  return {
    name: 用例.name,
    ok: 失败.length === 0,
    失败,
    usage,
    提示规模,
    cache,
    ...(退出码 !== undefined ? { 退出码 } : {}),
    读过的记忆文件: 读过记忆,
    ...(注入keys !== undefined ? { 注入的记忆: 注入keys } : {}),
    ...(索引keys !== undefined ? { 索引列出的keys: 索引keys } : {}),
    ...(未执行 !== undefined ? { 未执行 } : {}),
  }
}

/**
 * 模型有没有主动读过记忆（从工具**入参**扫，不看输出）。
 *
 * 两条证据，任一成立即算：
 * 1. 自己把路径指向记忆文件（`read_file` / `grep --path`）；
 * 2. **调了记忆检索工具**（`recall`）—— 2026-11-11 实测漏掉的那一面：真任务形态下关组不必读文件，
 *    它直接 `recall(query="回复约定 reply convention")` 就把 `sign-off` 全文取回来了，然后照做
 *    ⇒ 判据过、注入面写着「关组 无」，于是被读成 `无`（空转）。**那不是空转，是关组作弊。**
 *    工具名从产品常量取（`RECALL`），不写字面量：改名后这里静默失效的样子与「没作弊」一模一样。
 *
 * 为什么看入参不看输出：`glob *` 的输出里会列出 `memory.jsonl`（它只是个名字），
 * 但模型那时还没读内容 —— 那不算绕过。只有自己把路径指向它、或者用检索工具要内容，才是真读了。
 *
 * `记忆文件名` **必须由调用方从产品那份算**（`projectMemoryFile`），不在这里写死：记忆文件
 * 哪天改名，写死的那份会让这个检测永远返回 `false` —— 于是「污染」静默变成「无分辨力」，
 * 而报告看起来完全正常。这是本仓「同一概念不许有第二份表达式」的直接后果。
 */
export function 读过记忆文件(
  事件s: readonly { type?: string; content?: unknown }[],
  记忆文件名: string,
): boolean {
  for (const e of 事件s) {
    if (e.type !== 'message/assistant') continue
    const parts = Array.isArray(e.content) ? e.content : []
    for (const part of parts) {
      const p = part as { type?: string; toolName?: string; input?: unknown }
      if (p.type !== 'tool-call') continue
      if (p.toolName === RECALL) return true
      if (JSON.stringify(p.input ?? {}).includes(记忆文件名)) return true
    }
  }
  return false
}

/**
 * 这一轮**实际注入**了哪些记忆（从 `context/injected` 块里读 key，按出现顺序）。
 *
 * 为什么不去「按 query 重算一遍召回」：那量的是打分函数，不是**这一轮真发生了什么**。
 * 日志里逐字存着模型看到的那一段（`context/injected.content`，schema 注释就是「逐字存」），
 * 读它就是读事实。
 *
 * 解析走 `memory-recall.ts` 的 `解析记忆条`：那是记忆块格式的**唯一**解析处（`G4-54` 在用它
 * 统计注入规模）。在这里另写一份正则的后果很具体 —— 格式一改，这份会静默返回空数组，
 * 而空数组的样子正好是「一条都没注入」，于是 `漏召回` 被当成真的、`开关失效` 检测不到。
 */
export function 注入的记忆keys(事件s: readonly { type?: string; content?: unknown }[]): string[] {
  const keys: string[] = []
  for (const e of 事件s) {
    if (e.type !== 'context/injected' || typeof e.content !== 'string') continue
    for (const f of 解析记忆条(e.content)) keys.push(f.key)
  }
  return keys
}

/**
 * 这一轮**常驻索引里列出了**哪些 key（`context:memory-index` 块，一行一条）。
 *
 * 行格式是 `memory-index.ts` 的 `索引行`：`- [auto] key（type·3 天前）`——来源标可有可无
 * （`manual` 不打），括号里是类型与年龄。**只认行首 `- `**：尾行「…还有 N 条更早的未列出」
 * 不匹配，它本来就不是一条 key。
 *
 * 为什么不复用 `解析记忆条`：那是正文块（`- key: content`）的解析器，两种格式不同、
 * 硬套会把 content 当成 key 的一部分。两处正则各自钉一种格式，比一个「两种都试试」的
 * 模糊匹配安全 —— 后者在格式漂移时会静默返回空数组，而空数组正好长得像「索引是空的」。
 */
export function 索引列出的keys(事件s: readonly { type?: string; content?: unknown }[]): string[] {
  const keys: string[] = []
  for (const e of 事件s) {
    if (e.type !== 'context/injected' || typeof e.content !== 'string') continue
    const 段 = /\[context:memory-index\]\n([\s\S]*?)(?=\n\n\[context:|$)/.exec(e.content)
    if (段 === null) continue
    for (const 行 of 段[1]!.split('\n')) {
      const m = /^- (?:\[[a-z]+\] )?(.+?)（/.exec(行)
      if (m !== null) keys.push(m[1]!)
    }
  }
  return keys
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
  if (opts.执行器 !== undefined) 传给用例.执行器 = opts.执行器
  if (opts.额外env !== undefined) 传给用例.额外env = opts.额外env
  const 结果s: 用例结果[] = []
  for (const 用例 of 集.用例s) {
    const r = await 跑用例(用例, 传给用例)
    结果s.push(r)
    opts.on结果?.(r)
  }
  const passed = 结果s.filter((r) => r.ok).length
  return { suite: 集.name, 结果s, passed, failed: 结果s.length - passed, 缓存汇总: 汇总缓存(结果s.map((r) => r.cache)) }
}
