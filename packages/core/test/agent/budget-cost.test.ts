import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'

import { assertCostBudgetPriced, budgetExceeded, type BudgetState } from '../../src/agent/budget.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { PricingTable } from '../../src/session/pricing.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 成本预算（`spec/budget.md` 演进节，`G7-31`）：**花超就停**——`G8-30` 成本观测的执行半边。
 *
 * 两条硬要求：① 撞上限是**优雅停**（`stopReason='budget-cost'` + 原因进 reply），且**不再发下一轮**；
 * ② **配了上限却没有定价 ⇒ 装配期 fail loud**（否则成本恒 0、拦截永不触发，而使用者以为有上限）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-budget-cost-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** prompt 1.0 / completion 2.0 每百万 token。 */
const TABLE: PricingTable = { currency: 'USD', models: { 'm-1': { promptPerMillion: 1, completionPerMillion: 2 } } }

/** 先回一个**带 usage 的工具调用轮**，再回最终文本；usage 挂在 body 顶层（OpenAI 兼容）。 */
function toolThenText(promptTokens = 1_000_000): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    const body = n === 1
      ? {
          choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } }] } }],
          usage: { prompt_tokens: promptTokens, completion_tokens: 0 },
        }
      : { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '收尾' } }] }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm-1' }, fetchMock as unknown as typeof fetch), fetchMock }
}

describe('budgetExceeded：成本维度', () => {
  const state = (limits: BudgetState['limits'], extra: Partial<BudgetState> = {}): BudgetState => ({
    limits, turns: 0, tokens: 0, startedAt: 0, ...extra,
  })

  it('★ 超成本上限 ⇒ `budget-cost`', () => {
    expect(budgetExceeded(state({ maxCost: 0.5 }, { cost: 0.5 }))).toBe('budget-cost')
    expect(budgetExceeded(state({ maxCost: 0.5 }, { cost: 0.49 }))).toBeUndefined()
  })

  it('顺序 turns → tokens → **cost** → time：同一次检查多条同超 ⇒ 取先声明的', () => {
    const s = state({ maxTurns: 1, maxTokens: 1, maxCost: 0.1, maxDurationMs: 1 }, { turns: 1, tokens: 1, cost: 1, startedAt: 0 })
    expect(budgetExceeded(s, 10_000)).toBe('budget-turns')
    expect(budgetExceeded({ ...s, turns: 0 }, 10_000)).toBe('budget-tokens')
    expect(budgetExceeded({ ...s, turns: 0, tokens: 0 }, 10_000)).toBe('budget-cost')
    expect(budgetExceeded({ ...s, turns: 0, tokens: 0, cost: 0 }, 10_000)).toBe('budget-time')
  })
})

describe('AgentRunner：成本预算', () => {
  it('★ 真跑：第一轮就烧穿成本上限 ⇒ 优雅停 `budget-cost`，且**不再发下一轮**', async () => {
    const dir = await tempDir()
    const target = join(dir, 'a.txt')
    await writeFile(target, 'x', 'utf8')
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = toolThenText(1_000_000) // 1.0 USD 一轮

    const result = await new AgentRunner().run({
      prompt: '读一下', sessionId: 's1', logFile, llm, decision: new Context(),
      tools: [readFileTool], budget: { maxTurns: 50, maxCost: 0.5 }, pricing: TABLE,
    })

    expect(fetchMock, '超限后不许再发请求（否则「上限」是假的）').toHaveBeenCalledTimes(1)
    expect(result.stopReason).toBe('budget-cost')
    expect(result.reply).toContain('已达运行预算')
    expect(result.reply).toContain('0.5')

    // 落盘也有账（stopReason 与 reply 同源，不另存真相）
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().some((e) => e.type === 'message/assistant')).toBe(true)
  })

  it('★ 配了 `maxCost` 却**没给定价表** ⇒ 装配期 fail loud（不许成本恒 0、拦截静默失效）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = toolThenText()
    await expect(
      new AgentRunner().run({ prompt: 'x', sessionId: 's1', logFile, llm, decision: new Context(), budget: { maxCost: 1 } }),
    ).rejects.toThrow(/maxCost|定价/)
  })

  it('★ 定价表里**没有这个模型** ⇒ 同样装配期 fail loud（不是「算成 0」）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = toolThenText()
    await expect(
      new AgentRunner().run({
        prompt: 'x', sessionId: 's1', logFile, llm, decision: new Context(),
        budget: { maxCost: 1 }, pricing: { currency: 'USD', models: { 别的模型: { promptPerMillion: 1, completionPerMillion: 1 } } },
      }),
    ).rejects.toThrow(/m-1|定价/)
  })

  /**
   * ★ 按**实际发出去的模型**计价（2026-10-23，`G1-04` 自审 M1 的第三半）：
   * capacity 错（429/529）会让 transport 逐模型 fallback 重发，成功那一轮可能换成了链上的另一个。
   * 此前按「声明的模型」查价 ⇒ 换成更贵的模型时**少记**、换成更便宜时**多记**，两种都是错账，
   * 而且账面上看不出来（成本是个总数，没人会去反推每轮用的是哪个模型）。
   */
  it('★ capacity 错 fallback 到另一个模型 ⇒ 按**实际模型**的价算（不是声明那个）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    let 轮 = 0
    const fetchMock = vi.fn(async () => {
      轮 += 1
      if (轮 === 1) return new Response('', { status: 529 }) // 主模型 capacity 超限
      return new Response(
        JSON.stringify({
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
          usage: { prompt_tokens: 20_000, completion_tokens: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: '贵' }, fetchMock as unknown as typeof fetch, undefined, {
      maxRetries: 0,
      fallbackModels: ['便宜'],
    })

    const result = await new AgentRunner().run({
      prompt: 'x', sessionId: 's1', logFile, llm, decision: new Context(), tools: [],
      budget: { maxCost: 100 },
      pricing: {
        currency: 'USD',
        models: {
          贵: { promptPerMillion: 0.5, completionPerMillion: 0 },
          便宜: { promptPerMillion: 100, completionPerMillion: 0 },
        },
      },
    })

    expect(fetchMock, '自检：确实重发过一次（否则这条测的不是 fallback）').toHaveBeenCalledTimes(2)
    // 正确 = 20_000/1e6 × 100 = 2；按「贵」记会得到 0.01（差 200 倍）
    expect(result.cost?.total, '按实际模型的单价').toBeCloseTo(2, 6)
  })

  /**
   * `maxCost` 的硬前置此前只校验**声明的主模型**，而 capacity 错时 transport 会换到 `fallbackModels`
   * 里的模型（`client.ts` 的 chain）。主模型有价、备用无价 ⇒ 那几轮不计成本 ⇒ `budget-cost` 永不命中 ——
   * 正是 `G7-31` 要防的「我明明设了上限」悬案，只是漏了链上其余模型。
   *
   * **边界（取证后收窄）**：不设 `maxCost` 时**不拒跑** —— 账上由 `pricing.ts` 的 `unpriced` 如实标注
   * （`daluo usage` 印「未定价 N 轮（模型名）」），拒跑一份能算清 90% 的账没有意义。
   */
  it('★ 设了 `maxCost` 而 fallback 链上有模型没价 ⇒ 装配期 fail loud（点名缺价的，一次请求都不发）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const fetchMock = vi.fn()
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: '主' }, fetchMock as unknown as typeof fetch, undefined, {
      maxRetries: 0,
      fallbackModels: ['备'],
    })

    const err = await new AgentRunner().run({
      prompt: 'x', sessionId: 's1', logFile, llm, decision: new Context(),
      budget: { maxCost: 1 },
      pricing: { currency: 'USD', models: { 主: { promptPerMillion: 1, completionPerMillion: 1 } } },
    }).then(() => undefined, (e: unknown) => e as Error)

    expect(err?.message, '点名缺价的那个模型（不是笼统「定价缺失」）').toMatch(/备/)
    expect(err?.message).toMatch(/maxCost|定价/)
    expect(fetchMock, '装配期就拦下，一次请求都不许发').not.toHaveBeenCalled()
  })

  it('★ 同一条链、不设成本上限 ⇒ 放行（账上由 unpriced 标注，不靠拒跑）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
        usage: { prompt_tokens: 1_000, completion_tokens: 0 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: '主' }, fetchMock as unknown as typeof fetch, undefined, {
      maxRetries: 0,
      fallbackModels: ['备'],
    })

    const result = await new AgentRunner().run({
      prompt: 'x', sessionId: 's1', logFile, llm, decision: new Context(), tools: [],
      budget: { maxTurns: 5 },
      pricing: { currency: 'USD', models: { 主: { promptPerMillion: 1, completionPerMillion: 1 } } },
    })
    expect(result.reply, '真跑起来了（不是装配期拒绝）').toContain('好')
    // 这一轮走的是「主」（有价）⇒ 账算得出来；「备」没被触发，所以 unpriced 为空
    expect(result.cost?.total).toBeCloseTo(0.001, 6)
  })

  it('★ 正控：链上每个模型都有价 ⇒ 装配期放行；chain 去重（主模型重复出现在 fallback 里只算一次）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
        usage: { prompt_tokens: 1_000, completion_tokens: 0 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: '主' }, fetchMock as unknown as typeof fetch, undefined, {
      maxRetries: 0,
      fallbackModels: ['主', '备'], // 「主」重复声明：chain 上只能出现一次
    })
    expect(llm.modelChain, 'primary + fallback 去重，顺序即切换顺序').toEqual(['主', '备'])

    const result = await new AgentRunner().run({
      prompt: 'x', sessionId: 's1', logFile, llm, decision: new Context(), tools: [],
      budget: { maxCost: 100 },
      pricing: {
        currency: 'USD',
        models: {
          主: { promptPerMillion: 1, completionPerMillion: 1 },
          备: { promptPerMillion: 1, completionPerMillion: 1 },
        },
      },
    })
    expect(result.reply).toContain('好')
  })
})

describe('装配期定价前置（`assertCostBudgetPriced`）', () => {
  /**
   * 纯函数面（`assertCostBudgetPriced`）：端到端那条只撞了**一个**缺价模型，测不到「全部点名」。
   * 只报第一个会让人配完再撞一次 —— 「一次把所有缺的说清」是这个函数存在的理由之一。
   */
  it('★ 链上缺多个 ⇒ **全部点名**（不是只报第一个）', () => {
    const err = (() => {
      try {
        assertCostBudgetPriced(['主', '备', '兜'], { currency: 'USD', models: { 主: { promptPerMillion: 1, completionPerMillion: 1 } } }, 1)
        return undefined
      } catch (e) { return e as Error }
    })()
    expect(err?.message).toContain('备')
    expect(err?.message).toContain('兜')
    expect(err?.message, '有价的别点名（噪声）').not.toContain('「主」')
  })

  it('★ 整张表都没给 ⇒ 链上全部点名（不是笼统「定价缺失」）', () => {
    const err = (() => {
      try {
        assertCostBudgetPriced(['主', '备'], undefined, 1)
        return undefined
      } catch (e) { return e as Error }
    })()
    expect(err?.message).toContain('主')
    expect(err?.message).toContain('备')
  })

  it('★ 正控：链上全有价 ⇒ 不抛', () => {
    const 表 = { currency: 'USD', models: { 主: { promptPerMillion: 1, completionPerMillion: 1 } } }
    expect(() => assertCostBudgetPriced(['主'], 表, 1)).not.toThrow()
  })
})
