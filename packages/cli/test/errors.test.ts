import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, loadLlmConfig } from '@daluo/core'
// 按**源码路径**引那个类（不在 core 策展导出面上，改导出面要动 api-surface 快照——不值得为一个判据动：
// 跨包按源码路径引在测试里是本仓既有手法，server 侧多条判据也这么引 core）
import { LlmHttpError, LlmTimeoutError } from '../../core/src/llm/error-classify.ts'
import { CliUsageError, HOST_RETRYABLE, STOP_REASON_EXIT_CODES, classifyCliError, exitCodeForStopReason } from '../src/errors.ts'
import { EXIT } from '../src/exit-codes.ts'
import { LlmToolArgsError } from '@daluo/core/internal'
// core 的分类表：判据要**对照**它，证明两边语义确实不同（不是抄同一份）
import { classifyLlmError } from '../../core/src/llm/error-classify.ts'

/** CLI 错误分类（spec/b1-cli.md）：config/corrupt/network/timeout/rate-limit/auth/unknown → kind + 稳定 exit code + hint。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-err-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('classifyCliError', () => {
  it('config：真实 loadLlmConfig 缺 DALUO_LLM_*（zod env parse throw）→ kind config exit 3 hint 指引 .env', () => {
    let err: unknown
    try {
      loadLlmConfig({}) // 缺三个 DALUO_LLM_*
    } catch (e) {
      err = e
    }
    const c = classifyCliError(err)
    expect(c.kind).toBe('config')
    expect(c.exitCode).toBe(3)
    expect(c.hint).toContain('DALUO_LLM_')
  })

  it('corrupt：EventLog.restore 读到损坏日志 → kind corrupt exit 4 hint 含 [corrupt]', async () => {
    const dir = await tempDir()
    const file = join(dir, 'bad.jsonl')
    await writeFile(file, 'garbage-not-json\n{{{', 'utf8')
    let err: unknown
    try {
      await EventLog.restore(file)
    } catch (e) {
      err = e
    }
    const c = classifyCliError(err)
    expect(c.kind).toBe('corrupt')
    expect(c.exitCode).toBe(4)
    expect(c.hint).toContain('[corrupt]')
  })

  it('network：fetch failed 顶层 + cause ECONNREFUSED → kind network exit 1', () => {
    const cause = new Error('connect ECONNREFUSED 1.2.3.4:443')
    const err = new Error('fetch failed', { cause })
    const c = classifyCliError(err)
    expect(c.kind).toBe('network')
    expect(c.exitCode).toBe(1)
    expect(c.hint).toContain('DALUO_LLM_BASE_URL')
  })

  // 原断言「AbortError → timeout」是错的（daluo 自审发现 #4）：Ctrl-C 中断也 abort 出 AbortError，
  // 归 timeout 会让「用户主动中断」被打成「请重试」。现在单独归 interrupted（exit 130）。
  it('interrupted：AbortError（用户中断）→ kind interrupted exit 130，不提示重试', () => {
    const err = new Error('This operation was aborted')
    err.name = 'AbortError'
    const c = classifyCliError(err)
    expect(c.kind).toBe('interrupted')
    expect(c.exitCode).toBe(130)
    expect(c.hint ?? '').not.toContain('重试')
  })

  it('timeout：TimeoutError → kind timeout exit 1 hint 含重试', () => {
    const err = new Error('request timed out')
    err.name = 'TimeoutError'
    const c = classifyCliError(err)
    expect(c.kind).toBe('timeout')
    expect(c.exitCode).toBe(1)
    expect(c.hint).toContain('重试')
  })

  it('timeout：**LlmTimeoutError 按类名认**（不靠文案）——流式 watchdog 那条不含 timeout 字样', () => {
    // 现场（2026-09-21 查 2026-09-14 那条 TODO 时发现）：超时是 **`LlmTimeoutError`**（`retry.ts:34`，
    // name 就是它），而这里原先只认 `TimeoutError` + 文案里的 "timeout"。两条超时路径里，
    // 首字节超时的文案恰好含 "timeout"（于是碰巧分类对），而**流式 idle watchdog** 的文案是
    // `LLM streaming: idle 超过 90000ms 无数据（watchdog）`——一个 timeout 字样都没有 ⇒
    // 落到 `unknown`：退出码仍是 1（不致误报成功），但 kind 与 hint 全错，用户看不到「可重试」。
    const err = new LlmTimeoutError('LLM streaming: idle 超过 90000ms 无数据（watchdog）')
    const c = classifyCliError(err)
    expect(c.kind, '按类名认，别靠文案').toBe('timeout')
    expect(c.exitCode).toBe(1)
    expect(c.hint, '超时要给出可操作的提示').toContain('重试')
  })

  // 2026-09-28 加（spec/llm-errors.md 决策 6）：这两类此前都落 `unknown`（**没有 hint**），现在由 core 的
  // 分类表定类——「每类错误都有类型化处理，而不是字符串猜」。**退出码仍是 1**（稳定退出码契约不动）。
  it('rate-limit：429 → kind rate-limit exit 1 + hint 指向额度/模型（此前是 unknown，无 hint）', () => {
    const c = classifyCliError(new LlmHttpError(429, 2_000, 'LLM request failed: HTTP 429 {"error":"rate limited"}'))
    expect(c.kind).toBe('rate-limit')
    expect(c.exitCode).toBe(1)
    expect(c.hint, '限流要给可操作提示').toContain('限流')
  })

  it('auth：401 → kind auth exit 1 + hint 指向 API Key（此前是 unknown，无 hint）', () => {
    const c = classifyCliError(new LlmHttpError(401, undefined, 'LLM request failed: HTTP 401 {"error":"invalid api key"}'))
    expect(c.kind).toBe('auth')
    expect(c.exitCode).toBe(1)
    expect(c.hint, '认证失败要指向凭据').toContain('DALUO_LLM_API_KEY')
  })

  it('★ 非 LLM 错误不得被分类表带偏（fs 错不是 network）——`isLlmError` 门', () => {
    // 分类表的兜底分支把「其余」当传输层网络错（可重试）——那条启发式只在传输层内成立。
    // 本函数收到的是任意错误，若盲信类别，一个 ENOENT 会被提示「检查网络」。
    const c = classifyCliError(new Error("ENOENT: no such file or directory, open '/nope'"))
    expect(c.kind).toBe('unknown')
  })

  it('unknown：其他错误 → kind unknown exit 1', () => {
    const c = classifyCliError(new Error('something unexpected'))
    expect(c.kind).toBe('unknown')
    expect(c.exitCode).toBe(1)
  })

  it('非 Error（字符串抛）也兜底 unknown 不崩', () => {
    const c = classifyCliError('plain string')
    expect(c.kind).toBe('unknown')
  })
})

/**
 * 宿主视角的 `retryable`（2026-10-22，GitHub issue #3）：把 daluo 当子进程管的编排器据它决定
 * 「自动重试」还是「报给人」。
 *
 * 判据要钉的是**语义分界**，不是「有没有这个字段」：
 * - 环境类（network / timeout / rate-limit）⇒ `true`（换个时刻重跑大概率能成）；
 * - 配置/凭据类（config / auth）⇒ `false`（重跑一百次也一样，先改配置）；
 * - `unknown` ⇒ `false`（不知道就不自动重试——无人值守的自动重试在未知错上会放大故障）。
 */
describe('classifyCliError.retryable（宿主视角，不是 core 那个进程内字段）', () => {
  it('★ auth / config ⇒ 不可重试（换凭证 / 改配置才有用）', () => {
    expect(classifyCliError(new LlmHttpError(401, undefined, 'LLM request failed: HTTP 401')).retryable).toBe(false)
    let 配置错: unknown
    try {
      loadLlmConfig({})
    } catch (e) {
      配置错 = e
    }
    expect(classifyCliError(配置错).kind).toBe('config')
    expect(classifyCliError(配置错).retryable).toBe(false)
  })

  it('★ network / rate-limit ⇒ 可重试', () => {
    expect(classifyCliError(new Error('fetch failed')).retryable).toBe(true)
    expect(classifyCliError(new LlmHttpError(429, 2_000, 'LLM request failed: HTTP 429')).retryable).toBe(true)
  })

  it('★ timeout ⇒ **可重试**（与 core 的 `retryable:false` 刻意相反：进程内立刻重发 vs 宿主换个时刻再跑）', () => {
    const 超时 = new LlmTimeoutError('LLM request timeout')
    expect(classifyCliError(超时).kind).toBe('timeout')
    // core 那张表答的是「进程内立刻重发有没有用」⇒ 不重试（fail fast，防卡循环）
    expect(classifyLlmError(超时).retryable, '前提：core 的语义确实是 false').toBe(false)
    // CLI 这张表答的是「宿主再跑一次有没有机会」⇒ 有，而且 hint 一直就这么写
    expect(classifyCliError(超时).retryable).toBe(true)
    expect(classifyCliError(超时).hint).toContain('重试')
  })

  it('★ unknown / 用户中断 ⇒ 不可重试（保守侧：不知道就别自动重试；用户按的 Ctrl+C 别对抗）', () => {
    expect(classifyCliError(new Error('something unexpected')).retryable).toBe(false)
    expect(classifyCliError(new Error('user-interrupt')).retryable).toBe(false)
  })

  it('★ 收敛面：每个返回值都**恰好**等于表里那一格（防「表有了、某条 return 又写死一个字面量」）', () => {
    const 样例: Record<string, unknown> = {
      config: (() => { try { loadLlmConfig({}) } catch (e) { return e } })(),
      network: new Error('fetch failed'),
      timeout: new LlmTimeoutError('LLM request timeout'),
      'rate-limit': new LlmHttpError(429, 2_000, 'LLM request failed: HTTP 429'),
      auth: new LlmHttpError(401, undefined, 'LLM request failed: HTTP 401'),
      unknown: new Error('something unexpected'),
      interrupted: new Error('user-interrupt'),
    }
    for (const [kind, err] of Object.entries(样例)) {
      const c = classifyCliError(err)
      expect(c.kind, `${kind} 的样例没落在预期档`).toBe(kind)
      expect(c.retryable, `${kind}: 产物与 HOST_RETRYABLE 不一致`).toBe(HOST_RETRYABLE[c.kind])
    }
  })
})

/**
 * `daluo run` 的**收尾退出码**：终态不是成功 ⇒ 非 0。
 *
 * 口径来自上游实读（claudecode，本仓指定的教材）：`src/cli/print.ts:965` 一行定码——
 * `gracefulShutdownSync(lastMessage?.type === 'result' && lastMessage?.is_error ? 1 : 0)`；
 * 而 `is_error: true` 覆盖三种终态：`error_max_turns`（`src/QueryEngine.ts:853`）、
 * `error_max_budget_usd`、`error_during_execution`（`src/QueryEngine.ts:1085`，由
 * `isResultSuccessful`（`src/utils/queryHelpers.ts:56`）判「终态是否有效」）。
 * ⇒ **「没干完」在上游就是非 0**；daluo 的对应物是结构化的 `RunStopReason`，此前 CLI 完全不看它。
 */
describe('exitCodeForStopReason（对齐 claudecode headless 的终态退出码）', () => {
  it('★ 正常跑完（没有 stopReason）⇒ 0', () => {
    expect(exitCodeForStopReason(undefined)).toBe(0)
  })

  it('★ 计划已提交是**成功收尾** ⇒ 0（它是本仓唯一「非正常但也没失败」的那档）', () => {
    // 若这一条写成 1，`--plan` 那条路（只出计划、提交即收尾）会被判成失败——过头的非 0 一样是错
    expect(exitCodeForStopReason('plan-submitted')).toBe(0)
  })

  it('★ 「没干完」的其余各档 ⇒ 1（逐档钉住，不是抽样）', () => {
    for (const reason of [
      'budget-tokens', 'budget-time',
      'goal-incomplete', 'verification-missing',
      'denial-loop', 'repeat-loop', 'plan-unconverged', 'compaction-failed',
    ] as const) {
      expect(exitCodeForStopReason(reason), `${reason} 应非 0`).toBe(1)
    }
  })

  it('★ 轮数耗尽单独成 53（G9-03：脚本要能把它与「网络挂了」分开）', () => {
    // 上游 gemini-cli headless 把「超出轮数限制」单列成 53（spec/b1-cli.md §2 码表）。这是本仓
    // **唯一**一处码值不再是 1 的收尾档，所以单独一条钉住它（否则「拆出去」这件事本身没有判据）。
    expect(exitCodeForStopReason('budget-turns')).toBe(53)
  })

  it('★ 收敛面：表里算成功的**只有** `plan-submitted` / `waiting` 两档（都是有意收尾；防止有人手滑把失败档标成 0）', () => {
    // 「新加一档必须站队」这件事由**类型**钉（`Record<RunStopReason, number>` 穷尽 ⇒ 不站队 tsc 报错），
    // 不靠这条运行期判据。这里钉的是另一半：表里**不许出现第二个 0**——
    // 默认值会把新档静默归进某一侧，而漏报失败正是这条要防的事。
    const 成功档 = Object.entries(STOP_REASON_EXIT_CODES).filter(([, code]) => code === 0).map(([reason]) => reason)
    // `waiting`（P2 回合让出）是**成功收尾**：后台任务还在跑，宿主按 stopReason 决定何时继续，不是失败。
    expect(成功档.sort()).toEqual(['plan-submitted', 'waiting'])
    // 「非 0」那侧只允许这些**已登记**的档：通用失败 `1`、轮数超限 `53`、用户中断 `130`
    // （`EXIT.interrupted`，码表里本来就有它、`classifyCliError` 的 `interrupted` 也走它）。
    // 冒出别的码 = 有人加了未登记的口径。
    //
    // `aborted`（2026-12-04，外部审计 `agent-loop.md`）归 `130` 而不是 `1`：中断不是「它坏了」，
    // 脚本该能把它与失败分开。改前这一档不存在 ⇒ `stopReason` 是 `undefined` ⇒
    // `exitCodeForStopReason` 回 **0**，也就是「用户按了停」被报成**成功**。
    const 允许的非零码 = new Set([1, 53, 130])
    for (const [reason, code] of Object.entries(STOP_REASON_EXIT_CODES)) {
      expect(code === 0 || 允许的非零码.has(code), `${reason} 的退出码 ${code} 不在允许集合 {0,1,53,130} 内`).toBe(true)
    }
  })
})

describe('配置缺失的用户可读提示（spec：首次体验，对齐 claudecode 的错误文案常量思路）', () => {
  function missingConfigError(env: Record<string, string>): unknown {
    try {
      loadLlmConfig(env)
      return undefined
    } catch (e) {
      return e
    }
  }

  it('缺全部 DALUO_LLM_* → message 是人话，不含 zod 内部 JSON', () => {
    const c = classifyCliError(missingConfigError({}))
    expect(c.message).toBeDefined()
    expect(c.message).not.toContain('invalid_type') // zod 内部码不外泄
    expect(c.message).not.toContain('"expected"')
    expect(c.message).not.toContain('received undefined')
    expect(c.message).toContain('未配置') // 人话
  })

  it('缺哪几项就列哪几项（可操作）', () => {
    const c = classifyCliError(missingConfigError({ DALUO_LLM_API_KEY: 'k' }))
    expect(c.message).toContain('DALUO_LLM_BASE_URL')
    expect(c.message).toContain('DALUO_LLM_MODEL')
    expect(c.message).not.toContain('DALUO_LLM_API_KEY') // 已提供的不用列
  })

  it('base_url 非法（非 url）→ 指出该项与原因', () => {
    const c = classifyCliError(
      missingConfigError({ DALUO_LLM_BASE_URL: 'not-a-url', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }),
    )
    expect(c.message).toContain('DALUO_LLM_BASE_URL')
  })

  it('[P2] custom issue 用可读文案：非回环缺 key 是「缺」不是「非法值」，且不打印 baseUrl 的 userinfo', () => {
    let err: unknown
    try {
      loadLlmConfig({ DALUO_LLM_BASE_URL: 'https://user:secret@api.example.com/v1', DALUO_LLM_MODEL: 'm' })
    } catch (e) {
      err = e
    }
    const c = classifyCliError(err)
    expect(c.kind).toBe('config')
    expect(c.message, 'superRefine 的可读文案要被采用').toContain('缺 DALUO_LLM_API_KEY')
    expect(c.message, '不能把「没填」说成「填错了」').not.toContain('非法值 DALUO_LLM_API_KEY')
    expect(c.message, 'userinfo 不许进错误信息（可能含口令）').not.toContain('user:secret')
    expect(c.message).not.toContain('secret@')
  })

  it('hint 指向配置方式（含配置文件与 README）', () => {
    const c = classifyCliError(missingConfigError({}))
    expect(c.hint).toContain('DALUO_LLM_')
  })

  it('非 config 类错误的 message 不被改动（回归）', () => {
    const c = classifyCliError(new Error('fetch failed'))
    expect(c.message).toBeUndefined() // 非 config 不设自定义 message，走原 error.message
  })
})

/**
 * usage 档（2026-10-22）：`CliUsageError` ⇒ kind `usage` / 退出码 42 / retryable false。
 *
 * 为什么要这个类：usage 错原先各自 `console.error` + `process.exit(42)`，**绕开分类器** ⇒
 * 结构化档下 stdout 空。抛它之后所有失败共用同一条出口（`{"type":"error","code":"usage"}`）。
 */
describe('CliUsageError：用法错走统一出口', () => {
  it('kind/退出码/hint 三件（退出码取 EXIT.input，不写 42 字面量）', () => {
    const c = classifyCliError(new CliUsageError('--output-format 只接受 text | json | stream-json'))
    expect(c.kind).toBe('usage')
    expect(c.exitCode).toBe(EXIT.input)
    expect(c.retryable, 'HOST_RETRYABLE.usage = false').toBe(false)
    // **不覆盖** message：`ClassifiedCliError.message` 的契约是「覆盖 error.message」，
    // 缺省 undefined 时 run.ts 的 detail 就落回 error.message（`classified.message ?? error.message`）。
    // 用法错的原文本来就是给用户看的（"--output-format 只接受 …"），再抄一遍到 message 徒增两处各说一套。
    expect(c.message, 'usage 档不设 message，detail 走 error.message').toBeUndefined()
    expect(new CliUsageError('--output-format 只接受 text | json | stream-json').message).toContain('output-format')
  })

  it('★ 优先于文案匹配：message 里写着 DALUO_LLM_ 也不许被误判成 config 错', () => {
    // 用户完全可能把某个路径/参数写成 DALUO_LLM_ 开头；按文案匹配会给出「配凭证」的误导 hint
    const c = classifyCliError(new CliUsageError('未知命令 DALUO_LLM_foo'))
    expect(c.kind).toBe('usage')
    expect(c.exitCode).toBe(EXIT.input)
  })

  it('普通 Error 仍是 unknown（阴性对照：别把所有错都当成 usage）', () => {
    expect(classifyCliError(new Error('随便什么')).kind).toBe('unknown')
  })
})

describe('model-output 档：模型吐非法工具参数（GitHub issue #5）', () => {
  it('★ 不再落 unknown：kind=model-output、retryable=true、提示指向「重跑一次」', () => {
    const c = classifyCliError(new LlmToolArgsError('request step: tool_calls arguments 非 JSON（name=ask_answer）', 'ask_answer'))
    expect(c.kind, 'issue #5 的核心诉求：这是一类已知失败，不是 unknown').toBe('model-output')
    expect(c.retryable, 'HOST_RETRYABLE.model-output = true：宿主该重跑而不是放弃').toBe(true)
    expect(c.exitCode, '仍是「非 0 = 没干完」那一档，不新增码值').toBe(EXIT.error)
    expect(String(c.message)).toContain('ask_answer')
    expect(String(c.hint), 'hint 要指路，而不是复述 message').toContain('重跑')
  })

  it('阴性对照：普通 Error 仍是 unknown + retryable:false（别把这条扩成万能兜底）', () => {
    const c = classifyCliError(new Error('随便什么'))
    expect(c.kind).toBe('unknown')
    expect(c.retryable).toBe(false)
  })
})

/**
 * **truncated 档**（GitHub issue #9）：`finish_reason=length` 下的坏 tool 参数。
 * 与 `model-output` 症状一样、处置相反 —— 判据的价值全在「这两档分得开」。
 */
describe('truncated 档：输出被 max_tokens 截断（issue #9）', () => {
  it('★ kind=truncated、retryable=false、hint 指向输出上限（不是「重跑一次」）', () => {
    const c = classifyCliError(new LlmToolArgsError('request step: tool_calls arguments 非 JSON（name=bash）', 'bash', 'length'))
    expect(c.kind, 'issue #9：截断不能混进 model-output').toBe('truncated')
    expect(c.retryable, 'HOST_RETRYABLE.truncated = false：同配置重跑还会断').toBe(false)
    expect(c.exitCode, '仍是「非 0 = 没干完」那一档，不新增码值').toBe(EXIT.error)
    expect(String(c.message)).toContain('截断')
    expect(String(c.message)).toContain('bash')
    expect(String(c.hint), 'hint 要指到 maxTokens（可操作），而不是复述 message').toContain('maxTokens')
  })

  it('★ 阴性对照：同一条错误但不带 length ⇒ 仍是 model-output + retryable=true', () => {
    const c = classifyCliError(new LlmToolArgsError('request step: tool_calls arguments 非 JSON（name=bash）', 'bash'))
    expect(c.kind).toBe('model-output')
    expect(c.retryable).toBe(true)
  })
})
