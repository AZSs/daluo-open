import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { Tool } from '../../src/agent/tool.ts'
import {
  BUDGET_GUARD_STEP_ID,
  DEFAULT_SESSION_BUDGET,
  DEFAULT_SUBAGENT_BUDGET,
  DEFAULT_VERIFY_BUDGET,
  budgetExceeded,
  createBudgetGuardStep,
  describeBudgetStop,
  describeVerifyStop,
  sessionBudgetFromEnv,
  verifyBudgetFromEnv,
  type BudgetState,
} from '../../src/agent/budget.ts'

/**
 * 运行预算（spec/budget.md）：**优雅停 + 可解释终止原因**，不是崩溃。
 * 对齐 claudecode（`maxTurns` 200 / `error_max_budget_usd` / 提示写进返回文本）与
 * sirius（`stopReason='max-turns'`）、codex（`tokenBudget`/`timeUsedSeconds`）。
 */

const state = (over: Partial<BudgetState['limits']> = {}, used: Partial<BudgetState> = {}): BudgetState => ({
  limits: over,
  turns: 0,
  tokens: 0,
  startedAt: 1_000,
  ...used,
})

describe('budgetExceeded（纯逻辑）', () => {
  it('无限额 → 永不超（行为与加预算前一致）', () => {
    expect(budgetExceeded(state(), 999_999)).toBeUndefined()
  })

  it('轮次：达到上限即算超（turns >= maxTurns）', () => {
    expect(budgetExceeded(state({ maxTurns: 2 }, { turns: 1 }))).toBeUndefined()
    expect(budgetExceeded(state({ maxTurns: 2 }, { turns: 2 }))).toBe('budget-turns')
  })

  it('token：累计达到上限即算超', () => {
    expect(budgetExceeded(state({ maxTokens: 100 }, { tokens: 99 }))).toBeUndefined()
    expect(budgetExceeded(state({ maxTokens: 100 }, { tokens: 100 }))).toBe('budget-tokens')
  })

  it('时长：elapsed >= maxDurationMs（用传入的 now，测试可确定性）', () => {
    expect(budgetExceeded(state({ maxDurationMs: 1000 }, { startedAt: 0 }), 999)).toBeUndefined()
    expect(budgetExceeded(state({ maxDurationMs: 1000 }, { startedAt: 0 }), 1000)).toBe('budget-time')
  })

  it('多条同时超 → 取**先声明的**（turns → tokens → time，确定性优先）', () => {
    const st = state({ maxTurns: 1, maxTokens: 1, maxDurationMs: 1 }, { turns: 5, tokens: 5, startedAt: 0 })
    expect(budgetExceeded(st, 10_000)).toBe('budget-turns')
  })
})

describe('budget-guard step（原则③：分支是 Step 不是 if）', () => {
  it('无预算 → 直通 request（无条件装配，链保持静态）', async () => {
    const outcome = await createBudgetGuardStep().run({}, {} as EventLog)
    expect(outcome.next).toBe('request')
    expect(BUDGET_GUARD_STEP_ID).toBe('budget-guard')
  })

  it('超限 → 走向 end 并置 stop（run 结束原因可读）', async () => {
    const st = state({ maxTurns: 1 }, { turns: 1 })
    const outcome = await createBudgetGuardStep().run({ budgetState: st }, {} as EventLog)
    expect(outcome).toEqual({ next: 'end', reason: 'budget-turns' })
    expect(st.stop).toBe('budget-turns')
  })

  it('未超 → 直通 request（不置 stop）', async () => {
    const st = state({ maxTurns: 5 }, { turns: 1 })
    const outcome = await createBudgetGuardStep().run({ budgetState: st }, {} as EventLog)
    expect(outcome.next).toBe('request')
    expect(st.stop).toBeUndefined()
  })
})

describe('describeBudgetStop', () => {
  it('说明里点名**哪条**预算 + 具体限额（调用方才知道怎么调）', () => {
    const text = describeBudgetStop('budget-turns', state({ maxTurns: 200 }))
    expect(text).toMatch(/轮次/)
    expect(text).toContain('maxTurns=200')
  })

  it('★ 有缓存命中数据时附上命中率（否则用户看到"token 超了"会误判成真烧了钱）', () => {
    const text = describeBudgetStop('budget-tokens', {
      ...state({ maxTokens: 1000 }),
      promptTokens: 2000,
      cachedTokens: 1500,
    })
    expect(text).toContain('1500/2000')
    expect(text).toContain('75%')
  })

  it('★ 没有命中数据就不编（provider 没报 ⇒ 这段一个字都不加）', () => {
    const base = describeBudgetStop('budget-turns', state({ maxTurns: 200 }))
    const 无cached = describeBudgetStop('budget-turns', { ...state({ maxTurns: 200 }), promptTokens: 1000 })
    const 零命中 = describeBudgetStop('budget-turns', { ...state({ maxTurns: 200 }), promptTokens: 1000, cachedTokens: 0 })
    expect(无cached).toBe(base)
    expect(零命中, '命中 0 也不加（说了等于没说）').toBe(base)
  })
})

describe('产品缺省预算（sessionBudgetFromEnv）', () => {
  it('缺省 = DEFAULT_SESSION_BUDGET（maxTurns 200，对齐子代理/claudecode 缺省）', () => {
    expect(DEFAULT_SESSION_BUDGET).toEqual({ maxTurns: 200 })
    expect(sessionBudgetFromEnv({})).toEqual({ maxTurns: 200 })
  })

  it('DALUO_SESSION_MAX_TURNS 覆盖（长任务可放宽/收紧）', () => {
    expect(sessionBudgetFromEnv({ DALUO_SESSION_MAX_TURNS: '500' })).toEqual({ maxTurns: 500 })
    expect(sessionBudgetFromEnv({ DALUO_SESSION_MAX_TURNS: '1' })).toEqual({ maxTurns: 1 })
  })

  it('非法值 → fail loud（不静默兜底成默认值）', () => {
    expect(() => sessionBudgetFromEnv({ DALUO_SESSION_MAX_TURNS: '0' })).toThrow(/DALUO_SESSION_MAX_TURNS/)
    expect(() => sessionBudgetFromEnv({ DALUO_SESSION_MAX_TURNS: '-3' })).toThrow(/DALUO_SESSION_MAX_TURNS/)
    expect(() => sessionBudgetFromEnv({ DALUO_SESSION_MAX_TURNS: 'abc' })).toThrow(/DALUO_SESSION_MAX_TURNS/)
    expect(() => sessionBudgetFromEnv({ DALUO_SESSION_MAX_TURNS: '2.5' })).toThrow(/DALUO_SESSION_MAX_TURNS/)
  })

  /**
   * 墙钟旋钮（issue #46）：缺省**不设**（改缺省等于改所有既有用户的行为），设了才 bind。
   * 上面那条 `toEqual({ maxTurns: 200 })` 就是「缺省不带时长」的判据——不设时多一个字段它就会红。
   */
  it('DALUO_SESSION_MAX_MINUTES 覆盖墙钟上限（分钟 → ms，与轮次共存）', () => {
    expect(sessionBudgetFromEnv({ DALUO_SESSION_MAX_MINUTES: '1' })).toEqual({ maxTurns: 200, maxDurationMs: 60_000 })
    expect(sessionBudgetFromEnv({ DALUO_SESSION_MAX_MINUTES: '30' })).toEqual({ maxTurns: 200, maxDurationMs: 1_800_000 })
    // 与另外两个旋钮共存，谁也吃不掉谁
    expect(sessionBudgetFromEnv({ DALUO_SESSION_MAX_TURNS: '5', DALUO_SESSION_MAX_MINUTES: '2', DALUO_SESSION_MAX_COST: '0.5' }))
      .toEqual({ maxTurns: 5, maxCost: 0.5, maxDurationMs: 120_000 })
  })

  it('★ 墙钟的坏值也 fail loud（含 `30m` / `0` / `1.5`——静默兜底会让「我明明设了 5 分钟」变成悬案）', () => {
    for (const bad of ['0', '-1', 'abc', '1.5', '30m', ' ']) {
      expect(() => sessionBudgetFromEnv({ DALUO_SESSION_MAX_MINUTES: bad }), bad).toThrow(/DALUO_SESSION_MAX_MINUTES/)
    }
    // 空串 = 没设（与既有两个旋钮同规矩）
    expect(sessionBudgetFromEnv({ DALUO_SESSION_MAX_MINUTES: '' })).toEqual({ maxTurns: 200 })
  })
})

// ── runner 集成：真 AgentRunner + mock LLM（工具循环）──

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-budget-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 一次就收工的 LLM（不调工具、直接给文本）——用来量"这次运行到底有没有预算"，不跑循环。 */
function oneShotLlm(): LlmClient {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

/** 每次都要求调工具的 LLM（逼出工具循环）；toolCalls 有 id 递增以免与历史撞。 */
function loopingLlm(): LlmClient {  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: `第 ${n} 轮`,
          tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'ping', arguments: '{}' } }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

const pingTool: Tool = {
  name: 'ping',
  readOnly: true,
  description: 'ping',
  parameters: { type: 'object', properties: {}, required: [] },
  async run() {
    return { kind: 'success', output: 'pong' }
  },
}

describe('runner 集成（真循环 + 预算）', () => {
  it('**maxTurns 到点即停**：不发下一次 request，返回文本带终止说明 + stopReason', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm: loopingLlm(),
      decision,
      tools: [pingTool],
      budget: { maxTurns: 2 },
    })
    expect(result.stopReason).toBe('budget-turns')
    expect(result.reply).toContain('已达运行预算')
    expect(result.reply).toContain('maxTurns=2')

    // 真停住了：LLM 只被请求 2 次（guard 在链首，第 3 轮前截断）
    const log = await EventLog.restore(logFile)
    const assistantTurns = log.snapshot().filter((e) => e.type === 'message/assistant').length
    expect(assistantTurns).toBe(2)
    await decision.fiber.dispose()
  })

  /**
   * ★ 墙钟真停（issue #46）：`maxDurationMs` 这条**库层一直有判定、产品层从没人设** ⇒ 此前
   * 它在真实入口上等于不存在。这里用 1ms 让它在**第一轮之前**就超（确定性，不 sleep）——
   * 判据要钉的是「它真的走同一条 stop 出口（stopReason + 终止说明 + 日志里那一轮都没发）」，
   * 而不是「等 1 分钟看看」。
   */
  it('★ maxDurationMs 到点即停：与 maxTurns 同一条出口（stopReason=budget-time + 说明 + 一次请求都不发）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm: loopingLlm(),
      decision,
      tools: [pingTool],
      // 轮次给得足够宽：停的原因必须是**时长**，不能是轮次顺带实现了这条判据。
      // 0 ms = 「一开始就已超」（判定是 `now - startedAt >= maxDurationMs`）——不 sleep，确定性。
      budget: { maxTurns: 200, maxDurationMs: 0 },
    })
    expect(result.stopReason).toBe('budget-time')
    expect(result.reply).toContain('已达运行预算')
    expect(result.reply).toContain('时长上限')
    expect(result.reply).toContain('maxDurationMs=0')

    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'message/assistant').length, '一次请求都不该发').toBe(0)
    // `budget_ms`（issue #47）：宿主据它与 `duration_ms` 算超出量 ⇒ 只在设了时长上限时出现，且等于生效值
    expect(result.budgetMs, '本次生效的时长上限要外化给宿主').toBe(0)
    await decision.fiber.dispose()
  })

  /**
   * ★ **回合边界语义**（issue #47，`spec/budget.md` 决策 8）：检查点只在 `budget-guard`（发下一轮请求之前）
   * ⇒ 撞线时刻落在**回合中途**时，已开跑的工具**跑完**才停，绝不在工具中途 abort。
   *
   * 为什么这条值得一条判据：它是「实际停止会晚于上限」的**成因**，而外部硬超时要是按上限等值设置就会
   * SIGKILL（#46 白修）。数值取 1500ms / 工具 1600ms：工具必然越过上限，而「装配到第一回合」远小于
   * 1500ms，所以不是靠运气卡时序；工具跑完是**确定**的（只有 abort 才会跑不完）。
   */
  it('★ 已开跑的工具不被打断：撞线发生在回合中途时，先跑完工具、下一边界才停', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 工具跑完了 = false
    const slowTool: Tool = {
      name: 'slow',
      readOnly: true,
      description: 'slow',
      parameters: { type: 'object', properties: {}, required: [] },
      async run() {
        await new Promise((r) => setTimeout(r, 1600))
        工具跑完了 = true
        return { kind: 'success', output: 'done' }
      },
    }
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      const first = n === 1
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: first ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: first ? '先跑个慢工具' : '收工',
            ...(first ? { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'slow', arguments: '{}' } }] } : {}),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const result = await new AgentRunner().run({
      prompt: '干点事',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [slowTool],
      // 轮次给得足够宽：停的原因只能是时长，不能是轮次顺带实现了这条判据
      budget: { maxTurns: 50, maxDurationMs: 1500 },
    })
    expect(工具跑完了, '工具不该被预算中途 abort —— 那会让工作区停在一半').toBe(true)
    expect(result.stopReason).toBe('budget-time')
    // 工具的结果照常落盘（能复盘「停下时工作区是什么样」），且只发了 1 次请求
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'tool/result').length).toBe(1)
    expect(n).toBe(1)
    expect(result.budgetMs).toBe(1500)
    await decision.fiber.dispose()
  })

  /**
   * **改名 + 加断言（R13，2026-09-19）**：这条原名「无预算 → 不截断、无 stopReason（行为与加预算前一致）」。
   * 现在**缺省有预算**（`DEFAULT_SESSION_BUDGET`）⇒ 它不被截断的原因变了：是**3 轮就自然结束**、
   * 够不着 200 轮，而不再是"没有预算"。名字与断言都跟着改，免得日后有人看着旧名字以为默认还是无界。
   */
  it('自然结束的循环不受预算影响（3 轮就完，够不着默认的 200 轮）；**缺省确有预算**（`turns` 有口径）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    // 第 3 次起改回文本 → 自然结束（证明「循环不是被预算截断的」）
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      const loop = n <= 2
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: loop ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: loop ? `第 ${n} 轮` : '干完了',
            ...(loop ? { tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'ping', arguments: '{}' } }] } : {}),
          },
        }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const result = await new AgentRunner().run({
      prompt: '干两轮',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [pingTool],
    })
    expect(result.stopReason).toBeUndefined()
    expect(result.reply).toBe('干完了')
    // `turns` **只在有预算时才有口径**（runner 返回处那句注释）⇒ 它能证明"缺省确实带上了预算"
    expect(result.turns, '缺省不再是"无预算"').toBe(3)
    await decision.fiber.dispose()
  })

  /**
   * R13：`budget` 三个取值的分界。**判据用 `turns` 有没有口径来分辨**——它是"这次运行到底有没有预算"
   * 的可观测投影（runner 只在 `budgetState` 存在时才回它），所以不必真跑到 200 轮。
   */
  it("★ R13：`budget` 不给 / 'default' ⇒ 有预算；只有显式 'none' 才是无界", async () => {
    const 跑一次 = async (budget?: 'default' | 'none') => {
      const logFile = await tempLogFile()
      const decision = new Context()
      const result = await new AgentRunner().run({
        prompt: '一句话',
        sessionId: 's1',
        logFile,
        llm: oneShotLlm(),
        decision,
        tools: [],
        ...(budget === undefined ? {} : { budget }),
      })
      await decision.fiber.dispose()
      return result
    }
    expect((await 跑一次()).turns, '不写 budget ⇒ 带上默认预算（"忘了配"不再无界）').toBeDefined()
    expect((await 跑一次('default')).turns, "写 'default' ⇒ 同上").toBeDefined()
    expect((await 跑一次('none')).turns, "只有显式 'none' 才无界（`turns` 没口径）").toBeUndefined()
  })

  /**
   * 非只读 stub，名字取 `edit`（改动类工具名）：让**验证核验**这条闸走 nudge 而非放行。
   * 目标模式自 2026-09-16 起缺省关（用户显式开启），能把文本出口一次次顶回 request 的缺省闸
   * 只剩验证核验——所以这里的 stub 必须是「改过非文档文件」的形状（名字 + `path` 入参），
   * 否则一轮即停、预算闸压根没机会被经过（那样这两条判据会静默失去区分力）。
   */
  const stampTool: Tool = {
    name: 'edit',
    readOnly: false,
    description: 'stamp',
    parameters: { type: 'object', properties: {}, required: [] },
    async run() {
      return { kind: 'success', output: 'ok' }
    },
  }
  const STAMP_ARGS = JSON.stringify({ path: '/p/src/a.ts', old_string: 'a', new_string: 'b' })

  it('★ 文本出口回归也过预算闸：completion-guard nudge 后先经 budget-guard，不发第 3 次请求', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      // 第 1 轮调改动类工具（触发验证核验「改过文件还没验证」），第 2 轮纯文本出口 → completion-guard nudge
      const loop = n === 1
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: loop ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: loop ? '第 1 轮' : '我说完了',
            ...(loop ? { tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'edit', arguments: STAMP_ARGS } }] } : {}),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const result = await new AgentRunner().run({
      prompt: '干点事',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [stampTool],
      budget: { maxTurns: 2 },
    })
    // nudge 的回归被 budget-guard 拦下（修复前直连 request → 至少多发一轮 LLM 请求）
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.stopReason).toBe('budget-turns')
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'message/assistant').length).toBe(2)
    await decision.fiber.dispose()
  })

  it('★ text-loop 恢复路径同样过预算闸：recover 后先经 budget-guard，撞限即停', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      // 第 1 轮改动类工具（成立验证核验），其后每轮逐字相同文本 → 纠正打转 → 第 3 条起 detect 命中 → recover
      const loop = n === 1
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: loop ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: loop ? '第 1 轮' : '一样的回答',
            ...(loop ? { tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'edit', arguments: STAMP_ARGS } }] } : {}),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const result = await new AgentRunner().run({
      prompt: '干点事',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [stampTool],
      budget: { maxTurns: 5 },
    })
    // 第 4 轮文本后 detect 命中 → recover 回归经 budget-guard（4<5 放行）→ 第 5 轮再命中 → recover → budget-guard 截停
    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect(result.stopReason).toBe('budget-turns')
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'message/assistant').length).toBe(5)
    await decision.fiber.dispose()
  })
})

describe('验证者预算（spec/a2-plan-goal.md A2b-6）', () => {
  it('缺省比子代理紧：60 轮 / 10 分钟（它是阻塞式调用，上限=父级墙钟）', () => {
    expect(DEFAULT_VERIFY_BUDGET).toEqual({ maxTurns: 60, maxDurationMs: 600_000 })
    expect(DEFAULT_VERIFY_BUDGET.maxTurns!).toBeLessThan(DEFAULT_SUBAGENT_BUDGET.maxTurns!)
  })

  it('env 旋钮各自覆盖；两个都不给 → 全用缺省', () => {
    expect(verifyBudgetFromEnv({})).toEqual(DEFAULT_VERIFY_BUDGET)
    expect(verifyBudgetFromEnv({ DALUO_VERIFY_MAX_TURNS: '200' })).toEqual({ maxTurns: 200, maxDurationMs: 600_000 })
    expect(verifyBudgetFromEnv({ DALUO_VERIFY_MAX_MINUTES: '30' })).toEqual({ maxTurns: 60, maxDurationMs: 1_800_000 })
    expect(verifyBudgetFromEnv({ DALUO_VERIFY_MAX_TURNS: '80', DALUO_VERIFY_MAX_MINUTES: '5' }))
      .toEqual({ maxTurns: 80, maxDurationMs: 300_000 })
  })

  it('非法值 fail loud（不静默兜底：否则「我明明设了 200」变成查不出的悬案）', () => {
    for (const bad of ['0', '-3', '1.5', 'abc']) {
      expect(() => verifyBudgetFromEnv({ DALUO_VERIFY_MAX_TURNS: bad })).toThrow(/DALUO_VERIFY_MAX_TURNS 非法/)
    }
    expect(() => verifyBudgetFromEnv({ DALUO_VERIFY_MAX_MINUTES: 'x' })).toThrow(/DALUO_VERIFY_MAX_MINUTES 非法/)
  })

  it('截断说明点名旋钮（不写出来，模型只会用同样预算重试再被截断）', () => {
    const turns = describeVerifyStop('budget-turns', { maxTurns: 60, maxDurationMs: 600_000 })
    expect(turns).toContain('budget-turns')
    expect(turns).toContain('60 轮')
    expect(turns).toContain('DALUO_VERIFY_MAX_TURNS')
    const time = describeVerifyStop('budget-time', { maxTurns: 60, maxDurationMs: 600_000 })
    expect(time).toContain('10 分钟')
    expect(time).toContain('DALUO_VERIFY_MAX_MINUTES')
    expect(turns).toContain('不当作通过')
  })

  it('★ 按 reason 分支：budget-tokens 给 token 上限（不给不存在的旋钮名）', () => {
    const text = describeVerifyStop('budget-tokens', { maxTokens: 5000 })
    expect(text).toContain('budget-tokens')
    expect(text).toContain('5000 token')
    expect(text).not.toContain('DALUO_VERIFY_MAX_TURNS') // 轮次旋钮帮不上 token 超限，不许误导
  })

  it('★ 对应上限缺失 → 说「嵌入方自定义上限」（不猜数、不给无关旋钮）', () => {
    expect(describeVerifyStop('budget-turns', {})).toContain('嵌入方自定义上限')
    expect(describeVerifyStop('budget-tokens', {})).toContain('嵌入方自定义上限')
    expect(describeVerifyStop('budget-time', {})).toContain('嵌入方自定义上限')
  })

  it('★ 非预算类停因（如 repeat-loop）→ 通用「未跑完」说明，不带旋钮建议', () => {
    const text = describeVerifyStop('repeat-loop', { maxTurns: 60, maxDurationMs: 600_000 })
    expect(text).toContain('repeat-loop')
    expect(text).toContain('未跑完')
    expect(text).not.toContain('可放宽')
    expect(text).not.toContain('DALUO_VERIFY')
  })
})
