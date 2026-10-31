import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { guardianReview } from '../../src/agent/guardian.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, LlmResponseFormatError, resolveResponseFormat } from '../../src/llm/client.ts'
import { loadLlmConfig, type LlmConfig } from '../../src/llm/env.ts'
import { SUMMARY_INSTRUCTION } from '../../src/session/compact-prompt.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 请求体生成参数（spec/llm-transport.md「请求体生成参数」演进节，`G7-03`）。
 *
 * 断言一律看**真 client 实际发出的体**（`JSON.parse(init.body)`）——参数的价值就在线上字节：
 * 「内部设了」而线上没写（或反过来，没设却写了 `null`）都是错，只有抓体才看得出来。
 */

const base: LlmConfig = { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }

/** 记录每次请求发出的体（已解析）。 */
function bodyLlm(config: LlmConfig = base): { llm: LlmClient; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string) as Record<string, unknown>)
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  return { llm: new LlmClient(config, fetchMock), bodies }
}

/** 三个参数键（线上名）——阴性对照与「只写设过的」都靠它。 */
const WIRE_KEYS = ['max_tokens', 'temperature', 'tool_choice'] as const

describe('请求体生成参数：只把设过的键写上线', () => {
  it('★ maxTokens / toolChoice 设了就写（线上 snake_case，与协议同名）', async () => {
    const { llm, bodies } = bodyLlm()
    await llm.complete([{ role: 'user', content: 'hi' }], { maxTokens: 256, toolChoice: 'none' })
    expect(bodies[0]!.max_tokens).toBe(256)
    expect(bodies[0]!.tool_choice).toBe('none')
  })

  it('★ temperature: 0 必须进体（0 是有意义的值：确定性，不能被真值判断吞掉）', async () => {
    const { llm, bodies } = bodyLlm()
    await llm.complete([{ role: 'user', content: 'hi' }], { temperature: 0 })
    expect(bodies[0]).toHaveProperty('temperature', 0)
  })

  it('★ 一个参数都不设 ⇒ 三个键都不得出现（阴性对照：别把它修成「永远都写」）', async () => {
    const { llm, bodies } = bodyLlm()
    await llm.complete([{ role: 'user', content: 'hi' }])
    for (const k of WIRE_KEYS) expect(bodies[0]).not.toHaveProperty(k)
  })

  it('★ 只设一个 ⇒ 另外两个仍然不得出现（不许写 undefined / null 占位）', async () => {
    const { llm, bodies } = bodyLlm()
    await llm.complete([{ role: 'user', content: 'hi' }], { temperature: 0.7 })
    expect(bodies[0]).toHaveProperty('temperature', 0.7)
    expect(bodies[0]).not.toHaveProperty('max_tokens')
    expect(bodies[0]).not.toHaveProperty('tool_choice')
  })

  it('流式路径同样带（completeStream 与 complete 共用一套参数）', async () => {
    const { llm, bodies } = bodyLlm()
    // 桩回的是普通 JSON ⇒ 流式路径按「网关不认 stream」回落解析（既有行为），体照样记下来
    await llm.completeStream([{ role: 'user', content: 'hi' }], { maxTokens: 64, temperature: 0 })
    expect(bodies[0]!.stream).toBe(true)
    expect(bodies[0]!.max_tokens).toBe(64)
    expect(bodies[0]).toHaveProperty('temperature', 0)
  })
})

describe('配置级参数与覆盖顺序', () => {
  it('config.generation 生效（用户只配一个旋钮也能控）', async () => {
    const { llm, bodies } = bodyLlm({ ...base, generation: { maxTokens: 128, temperature: 0.2 } })
    await llm.complete([{ role: 'user', content: 'hi' }])
    expect(bodies[0]!.max_tokens).toBe(128)
    expect(bodies[0]!.temperature).toBe(0.2)
  })

  it('★ 调用级逐键覆盖：只给 temperature 时，config 的 maxTokens 仍要生效', async () => {
    const { llm, bodies } = bodyLlm({ ...base, generation: { maxTokens: 128, temperature: 0.2 } })
    await llm.complete([{ role: 'user', content: 'hi' }], { temperature: 0 })
    expect(bodies[0]).toHaveProperty('temperature', 0)
    expect(bodies[0]!.max_tokens, '整对象替换会让 config 的 maxTokens 静默消失').toBe(128)
  })

  it('★ withModel 派生后 config 的 generation 仍在（换模型不丢参数）', async () => {
    const { llm, bodies } = bodyLlm({ ...base, generation: { maxTokens: 128 } })
    await llm.withModel('m2').complete([{ role: 'user', content: 'hi' }])
    expect(bodies[0]!.model).toBe('m2')
    expect(bodies[0]!.max_tokens).toBe(128)
  })

  it('★ withConfig 换连接后 config 的 generation 仍在', async () => {
    const { llm, bodies } = bodyLlm({ ...base, generation: { temperature: 0 } })
    await llm.withConfig({ baseUrl: 'https://y/v1' }).complete([{ role: 'user', content: 'hi' }])
    expect(bodies[0]).toHaveProperty('temperature', 0)
  })
})

describe('真消费方（不是「设了参数」自证，而是真调用点带上了）', () => {
  it('★ guardian 审查带 temperature: 0（安全门的判定要可复现）', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string) as Record<string, unknown>)
      return new Response(
        JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"outcome":"approve","reason":"安全"}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch
    const verdict = await guardianReview(new LlmClient(base, fetchMock), 'bash', { command: 'ls' })
    expect(verdict.outcome).toBe('approve')
    expect(bodies[0], 'guardian 一个 options 都不传 ⇒ 安全门不可复现').toHaveProperty('temperature', 0)
  })

  it('★ 压缩摘要调用带 tool_choice: none（结构性禁工具，不再只靠指令约束）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-gen-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const runner = new AgentRunner()
      const bodies: Record<string, unknown>[] = []
      const SUMMARY_MARK = SUMMARY_INSTRUCTION.split('\n')[0]!
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as {
          messages: { content?: string | null }[]
          tools?: unknown[]
        }
        bodies.push(body as unknown as Record<string, unknown>)
        const isSummary = (body.messages.at(-1)?.content ?? '').includes(SUMMARY_MARK)
        return new Response(
          JSON.stringify({
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: isSummary ? '摘要' : '好' } }],
            // 摘要那次不回 usage（它不参与预算判定）；正常那次报 120k 把压缩逼出来
            ...(isSummary ? {} : { usage: { prompt_tokens: 120_000, completion_tokens: 3 } }),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }) as unknown as typeof fetch
      const llm = new LlmClient(base, fetchMock)
      const compact = { contextWindowTokens: 128_000, keepMessages: 1, enableLlmSummary: true }

      await runner.run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
      await runner.run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })

      const log = await EventLog.restore(logFile)
      expect(log.snapshot().map((e) => e.type), '压缩没触发 ⇒ 下面找不到摘要调用').toContain('compaction/summary')

      const summaryBody = bodies.find((b) => {
        const msgs = b.messages as { content?: string | null }[]
        return (msgs.at(-1)?.content ?? '').includes(SUMMARY_MARK)
      })
      expect(summaryBody, '没抓到摘要调用').toBeDefined()
      expect(summaryBody!.tool_choice, '摘要调用的工具约束必须结构化，不能只靠指令').toBe('none')
      // 摘要**不**硬编码上限：截断会把压缩关键路径退化成 ruleSummary（正文拿不到），而「摘要别太长」
      // 由模板与命中率保证——真要封顶，用户用 DALUO_LLM_MAX_TOKENS 封全局面。这条钉住「别顺手加」。
      // **2026-10-31 口径细化**：只在剩余窗口窄于 8K 时才夹紧（正常窗口仍是这条判据的现场，
      // 见下方两条窄窗口 E2E）；不是「任何情况都带」。
      expect(summaryBody, '关键路径不硬编码上限').not.toHaveProperty('max_tokens')
      // 既有行为不许被这条改动碰掉：tools 照传（前缀缓存依赖它，schema 在 token 流前部）
      expect(Array.isArray(summaryBody!.tools) && (summaryBody!.tools as unknown[]).length > 0).toBe(true)

      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('★ 摘要那次调用的 usage/model 落进 compaction/summary（2026-10-31 旁路记账）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-gen-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const runner = new AgentRunner()
      const SUMMARY_MARK = SUMMARY_INSTRUCTION.split('\n')[0]!
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as { messages: { content?: string | null }[] }
        const isSummary = (body.messages.at(-1)?.content ?? '').includes(SUMMARY_MARK)
        return new Response(
          JSON.stringify({
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: isSummary ? '摘要' : '好' } }],
            // 摘要那次**回** usage（2026-10-31 起它要进旁路口径）；正常那次报 120k 把压缩逼出来
            usage: isSummary
              ? { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 500 } }
              : { prompt_tokens: 120_000, completion_tokens: 3 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }) as unknown as typeof fetch
      const llm = new LlmClient(base, fetchMock)
      const compact = { contextWindowTokens: 128_000, keepMessages: 1, enableLlmSummary: true }

      await runner.run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
      await runner.run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })

      const log = await EventLog.restore(logFile)
      const 摘要 = log.snapshot().filter((e) => e.type === 'compaction/summary').at(-1) as
        | { summarySource?: string; usage?: { promptTokens: number; completionTokens: number; cachedTokens?: number }; model?: string }
        | undefined
      expect(摘要, '压缩没触发 ⇒ 找不到摘要调用').toBeDefined()
      expect(摘要!.summarySource, 'LLM 摘要路径').toBe('llm')
      expect(摘要!.usage, '摘要调用自己的账（此前被丢弃）').toEqual({ promptTokens: 900, completionTokens: 40, cachedTokens: 500 })
      expect(摘要!.model, '真发出去的模型（servedModel）').toBe('m')
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('★ 剩余窗口窄 ⇒ 摘要请求的 max_tokens 夹紧到剩余（2026-10-31，上游 kimi 68a283894）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-gen-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const bodies: Record<string, unknown>[] = []
      const SUMMARY_MARK = SUMMARY_INSTRUCTION.split('\n')[0]!
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as { messages: { content?: string | null }[] }
        bodies.push(body as unknown as Record<string, unknown>)
        const isSummary = (body.messages.at(-1)?.content ?? '').includes(SUMMARY_MARK)
        return new Response(
          JSON.stringify({
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: isSummary ? '摘要' : '好' } }],
            // 窗口小（12k）+ 历史按 10k 记账 ⇒ 压缩触发；摘要那次的剩余窗口已窄于 8K ⇒ 必须夹紧
            usage: isSummary ? { prompt_tokens: 300, completion_tokens: 20 } : { prompt_tokens: 10_000, completion_tokens: 3 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }) as unknown as typeof fetch
      const llm = new LlmClient(base, fetchMock)
      const compact = { contextWindowTokens: 12_000, keepMessages: 1, enableLlmSummary: true }

      await new AgentRunner().run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
      await new AgentRunner().run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })

      const summaryBody = bodies.find((b) => {
        const msgs = b.messages as { content?: string | null }[]
        return (msgs.at(-1)?.content ?? '').includes(SUMMARY_MARK)
      })
      expect(summaryBody, '这个窗口下压缩摘要调用应当发生').toBeDefined()
      const mt = summaryBody!.max_tokens
      expect(typeof mt, '窄窗口必须显式夹紧（此前不传 ⇒ 可能超剩余 ⇒ 400 ⇒ 静默降级）').toBe('number')
      expect(mt as number, '夹紧值必须为正').toBeGreaterThan(0)
      expect(mt as number, '夹紧值不得超过剩余窗口（12k）').toBeLessThan(12_000)
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('★ 剩余窗口连摘要都放不下 ⇒ 不发这次 LLM 请求，直接规则兜底（不白付白降级）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-gen-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const bodies: Record<string, unknown>[] = []
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const SUMMARY_MARK = SUMMARY_INSTRUCTION.split('\n')[0]!
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as { messages: { content?: string | null }[] }
        bodies.push(body as unknown as Record<string, unknown>)
        return new Response(
          JSON.stringify({
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
            usage: { prompt_tokens: 3_500, completion_tokens: 3 }, // 远超窗口 ⇒ 压缩必然触发
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }) as unknown as typeof fetch
      const llm = new LlmClient(base, fetchMock)
      // 窗口 1500：即便压过一次，system+工具面+保留窗口也已吃掉大半 ⇒ 剩余的「摘要预算」连 256 都不到
      const compact = { contextWindowTokens: 1_500, keepMessages: 1, enableLlmSummary: true }

      await new AgentRunner().run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
      await new AgentRunner().run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })

      expect(bodies.some((b) => ((b.messages as { content?: string | null }[]).at(-1)?.content ?? '').includes(SUMMARY_MARK)), '放不下就别发（必 400 的请求）').toBe(false)
      const log = await EventLog.restore(logFile)
      const 摘要 = log.snapshot().filter((e) => e.type === 'compaction/summary').at(-1) as { summarySource?: string } | undefined
      expect(摘要?.summarySource, '降级要如实标（不假装智能摘要）').toBe('rule-degraded')
      expect(String(warn.mock.calls.at(-1)?.[0] ?? '')).toContain('摘要降级')
      warn.mockRestore()
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('★ 主循环（未设参数）不得被消费方改动带偏：体里没有这三个键', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-gen-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const bodies: Record<string, unknown>[] = []
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string) as Record<string, unknown>)
        return new Response(
          JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }) as unknown as typeof fetch
      await new AgentRunner().run({
        prompt: '普通一问', sessionId: 's1', logFile, llm: new LlmClient(base, fetchMock), decision,
      })
      const main = bodies.at(-1)!
      for (const k of WIRE_KEYS) expect(main, `主循环不该出现 ${k}`).not.toHaveProperty(k)
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('env 旋钮（DALUO_LLM_MAX_TOKENS / DALUO_LLM_TEMPERATURE）', () => {
  const validEnv = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }

  it('两个旋钮解析进 config.generation', () => {
    const cfg = loadLlmConfig({ ...validEnv, DALUO_LLM_MAX_TOKENS: '256', DALUO_LLM_TEMPERATURE: '0' })
    expect(cfg.generation).toEqual({ maxTokens: 256, temperature: 0 })
  })

  it('都不设 ⇒ 连 generation 键都不出现（既有 toEqual 三键不破）', () => {
    expect(loadLlmConfig(validEnv)).not.toHaveProperty('generation')
  })

  it('只设一个 ⇒ 另一个键不出现（不伪造）', () => {
    expect(loadLlmConfig({ ...validEnv, DALUO_LLM_MAX_TOKENS: '9' }).generation).toEqual({ maxTokens: 9 })
  })

  it('非法值 fail loud（maxTokens=0 / temperature=3 / 非数字）', () => {
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_MAX_TOKENS: '0' })).toThrow()
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_TEMPERATURE: '3' })).toThrow()
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_TEMPERATURE: 'hot' })).toThrow()
  })
})

/**
 * 结构化输出开关（`spec/llm-transport.md` 演进「response_format 开关」，2026-10-22）。
 *
 * 三档的边界是**谁有权决定发这个键**：`off` 谁都不发（压过调用级）、`structured` 只发调用级要求的、
 * `always` 全发。判据一律看**线上体**——「内部算对了但没写上去」和「写了个伪值」只有抓体看得出来。
 */
describe('结构化输出开关（response_format）', () => {
  const withMode = (mode: 'off' | 'structured' | 'always'): LlmConfig => ({ ...base, responseFormatMode: mode })

  it('★ 缺省（config 里没有这个键）⇒ 体里不出现 response_format（与改动前逐字节等价）', async () => {
    const { llm, bodies } = bodyLlm()
    await llm.complete([{ role: 'user', content: '说个 json 吧' }])
    expect(bodies[0]).not.toHaveProperty('response_format')
  })

  it('★ off 压过调用级要求（用户说关就关，调用方无权越界）', async () => {
    const { llm, bodies } = bodyLlm(withMode('off'))
    await llm.complete([{ role: 'user', content: '说个 json 吧' }], { responseFormat: 'json_object' })
    expect(bodies[0]).not.toHaveProperty('response_format')
  })

  it('★ structured：调用级要了才发，主循环（没要）一个字节都不多', async () => {
    const { llm, bodies } = bodyLlm(withMode('structured'))
    await llm.complete([{ role: 'user', content: '说个 json 吧' }], { responseFormat: 'json_object' })
    await llm.complete([{ role: 'user', content: '随便聊聊' }])
    expect(bodies[0], '调用级要了 ⇒ 要发').toHaveProperty('response_format', { type: 'json_object' })
    expect(bodies[1], '主循环没要 ⇒ 不许发（否则正文会被强制成 JSON）').not.toHaveProperty('response_format')
  })

  it('★ always：谁都没要也发（主循环的正文因此会变成 JSON 串，这是用户显式选的代价）', async () => {
    const { llm, bodies } = bodyLlm(withMode('always'))
    await llm.complete([{ role: 'user', content: '把结果按 json 给我' }])
    expect(bodies[0]).toHaveProperty('response_format', { type: 'json_object' })
  })

  it('★ 要发但 prompt 里没有 json 字样 ⇒ fail loud 且**一个请求都不发**（上游必 400，不白跑）', async () => {
    const { llm, bodies } = bodyLlm(withMode('always'))
    await expect(llm.complete([{ role: 'user', content: '写一句话' }])).rejects.toBeInstanceOf(LlmResponseFormatError)
    expect(bodies.length, '拦在本地：不许发出去等上游回 400').toBe(0)
  })

  it('json 字样出现在任何 role 上都算过（与上游判据一致：整份 prompt 里出现过）', async () => {
    const { llm, bodies } = bodyLlm(withMode('always'))
    await llm.complete([
      { role: 'system', content: '输出 JSON' },
      { role: 'user', content: '写一句话' },
    ])
    expect(bodies.length).toBe(1)
  })

  it('★ 真消费方：guardian 在 structured 档下带上 response_format（旁路真的接上了）', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string) as Record<string, unknown>)
      return new Response(
        JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"outcome":"approve","reason":"安全"}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch
    const verdict = await guardianReview(new LlmClient(withMode('structured'), fetchMock), 'bash', { command: 'ls' })
    expect(verdict.outcome).toBe('approve')
    expect(bodies[0], 'completeStructured 是「本来就要 JSON」的调用，structured 档该放行').toHaveProperty(
      'response_format',
      { type: 'json_object' },
    )
  })

  it('★ resolveResponseFormat 的四组合（纯函数，判据不问网络）', () => {
    expect(resolveResponseFormat(undefined, 'json_object')).toBeUndefined()
    expect(resolveResponseFormat('off', 'json_object')).toBeUndefined()
    expect(resolveResponseFormat('structured', undefined)).toBeUndefined()
    expect(resolveResponseFormat('structured', 'json_object')).toBe('json_object')
    expect(resolveResponseFormat('always', undefined)).toBe('json_object')
  })

  it('★ env 旋钮：三档解析进 config，非法值 fail loud，缺省不出现这个键', () => {
    const validEnv = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }
    expect(loadLlmConfig({ ...validEnv, DALUO_LLM_RESPONSE_FORMAT: 'structured' }).responseFormatMode).toBe('structured')
    expect(loadLlmConfig({ ...validEnv, DALUO_LLM_RESPONSE_FORMAT: 'always' }).responseFormatMode).toBe('always')
    // 显式 off 要写进来（「显式关」与「没设过」是两件事，诊断面要分得开）
    expect(loadLlmConfig({ ...validEnv, DALUO_LLM_RESPONSE_FORMAT: 'off' }).responseFormatMode).toBe('off')
    expect(loadLlmConfig(validEnv)).not.toHaveProperty('responseFormatMode')
    expect(() => loadLlmConfig({ ...validEnv, DALUO_LLM_RESPONSE_FORMAT: 'on' })).toThrow()
  })
})
