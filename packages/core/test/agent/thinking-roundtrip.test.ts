import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type ChatMessage } from '../../src/llm/client.ts'
import { attachReasoningToLastToolTurn } from '../../src/agent/to-llm.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'

/**
 * 思考模式的 `reasoning_content` 回传（spec/llm-transport.md 演进3）。
 *
 * **先把事实说清楚**：那条 400 是 hub 的 `upstream_error`（上游校验），2026-09-16 我用**真实 provider**
 * 试了 8 种请求形状（单轮/两轮工具回环、结尾是 tool / 追加 user、带正文的工具轮、content 空串、
 * 流式、带与不带 reasoning）——**全部成功，复现不出来**。所以这里**不假装复现**：
 *
 * 这个假 provider 按 upstream 的**错误原文**实现那条规则（思考模式下「上一轮带工具调用的 assistant
 * 消息必须带 reasoning_content」），拿它当**回归样本**：它把「不回传」这种写法判为 400，
 * 于是「修好了没有」这件事变得**可断言**，而不是靠「今天上游没发脾气」。
 */
const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-think-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface WireMessage { role: string; content?: unknown; tool_calls?: unknown[]; reasoning_content?: string }

/**
 * 按 upstream 规则判卷的假 provider：
 * ① 一轮里：先回「思考 + 工具调用」（带 reasoning_content）；
 * ② 下一轮请求进来时**按上游的规则判卷**——若历史里最后一条带 tool_calls 的 assistant 消息没有
 *    `reasoning_content`，就回 400 + 上游那句原文；
 * ③ 判卷通过 → 回最终文本。
 * 同时把每次请求的**消息数组**记下来，供判据直接看「我们到底发了什么」。
 */
function 思考型Provider(): { llm: LlmClient; 请求体: WireMessage[][]; 规则被触发: () => number } {
  const 请求体: WireMessage[][] = []
  let 触发 = 0
  let call = 0
  const impl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    call += 1
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: WireMessage[] }
    const messages = body.messages ?? []
    请求体.push(messages)
    if (call === 1) {
      // 第一轮：思考 + 要读文件
      return new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: null,
            reasoning_content: '用户要我看一个文件，先读它。',
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'seed.txt' }) } }],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    // 后续轮：判卷（上游的规则）
    const lastToolTurn = [...messages].reverse().find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))
    if (lastToolTurn !== undefined && typeof lastToolTurn.reasoning_content !== 'string') {
      触发 += 1
      return new Response(JSON.stringify({
        error: {
          type: 'upstream_error', code: 'upstream_error',
          message: 'The `reasoning_content` in the thinking mode must be passed back to the API.',
        },
      }), { status: 400, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '看完了。' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl), 请求体, 规则被触发: () => 触发 }
}

describe('思考模式：带工具调用的助手轮要把 reasoning_content 回传（spec/llm-transport.md 演进3）', () => {
  it('★ 工具回环的第二轮请求里，上一轮 assistant 带着 reasoning_content（否则上游按规则 400）', async () => {
    const dir = await tempDir()
    process.env.HOME = join(dir, 'home')
    process.env.USERPROFILE = join(dir, 'home')
    await writeFile(join(dir, 'seed.txt'), '内容\n')
    const { llm, 请求体, 规则被触发 } = 思考型Provider()
    const runner = new AgentRunner()
    const decision = new Context()
    const result = await runner.run({
      prompt: '读一下 seed.txt',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm,
      decision,
      tools: [readFileTool],
    })
    expect(result.reply).toBe('看完了。')
    // 判据跑的是**我们真的发出去的消息**：第二轮里那条带 tool_calls 的 assistant 必须带着思维链
    expect(请求体.length).toBeGreaterThanOrEqual(2)
    const 第二轮 = 请求体[1]!
    const 上一轮助手 = [...第二轮].reverse().find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))
    expect(上一轮助手, '第二轮请求里应当有上一轮的 assistant 工具调用消息').toBeDefined()
    expect(上一轮助手!.reasoning_content, '思维链必须回传（上游明文要求）').toBe('用户要我看一个文件，先读它。')
    expect(规则被触发(), '上游规则一次都不该被触发').toBe(0)
    // **思维链落日志了**（2026-09-16 决策改判）：续跑时它是唯一能把 reasoning 带回来的地方
    const raw = await EventLogRaw(join(dir, 's.jsonl'))
    expect(raw).toContain('用户要我看一个文件')
    expect(raw).toContain('"type":"reasoning"')
    // **分片顺序**（2026-09-20 顺序翻面）：reasoning 排在正文/工具卡**之前**——阅读顺序=先想后答。
    // 这条专钉**工具轮**那一处组装（正文轮那处由 runner.test 的 toEqual 覆盖；两处是各自写的，别只钉一处）。
    const 带思维链的助手事件 = raw
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as { type?: string; content?: { type?: string }[] })
      .find((e) => e.type === 'message/assistant' && Array.isArray(e.content) && e.content.some((p) => p.type === 'reasoning'))
    expect(带思维链的助手事件, '工具轮的助手事件要落进日志').toBeDefined()
    expect(带思维链的助手事件!.content![0]?.type, 'reasoning 必须是 content 的第一个分片').toBe('reasoning')
    await decision.fiber.dispose()
  }, 60_000)
})

describe('挂载口径（纯函数）：只挂给**最后一条**带工具调用的助手轮，且不改入参', () => {
  const toolCall = [{ id: 'c1', type: 'function' as const, function: { name: 'read_file', arguments: '{}' } }]
  it('★ 挂到**最后一条**带 tool_calls 的 assistant；纯文本轮不动；空/未定义则原样返回', () => {
    const 消息: ChatMessage[] = [
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: null, tool_calls: toolCall },
      { role: 'tool', tool_call_id: 'c1', content: 'r1' },
      { role: 'assistant', content: '我先说一句。' }, // 纯文本轮：不该被挂
      { role: 'assistant', content: null, tool_calls: [{ ...toolCall[0]!, id: 'c2' }] },
      { role: 'tool', tool_call_id: 'c2', content: 'r2' },
    ]
    const 挂后 = attachReasoningToLastToolTurn(消息, '最新一轮的想法')
    expect(挂后[4], '挂在最后一条工具轮上').toMatchObject({ reasoning_content: '最新一轮的想法' })
    expect((挂后[1] as { reasoning_content?: string }).reasoning_content, '更早的工具轮**不该**被挂').toBeUndefined()
    expect((挂后[3] as { reasoning_content?: string }).reasoning_content, '纯文本轮不该被挂').toBeUndefined()
    expect((消息[4] as { reasoning_content?: string }).reasoning_content, '不许改入参（原数组原样）').toBeUndefined()
    // 空/未定义 = 不回传（别给 provider 塞一个空字段冒充「回传过了」）
    expect(attachReasoningToLastToolTurn(消息, undefined)).toBe(消息)
    expect(attachReasoningToLastToolTurn(消息, '')).toBe(消息)
    // 没有工具轮时原样返回
    expect(attachReasoningToLastToolTurn([{ role: 'user', content: 'x' }], '有想法')).toEqual([{ role: 'user', content: 'x' }])
  })
})


  it('★ 两轮工具回环：每一轮回传的都是**最新那一轮**的思维链（不是最早的）', async () => {
    const dir = await tempDir()
    process.env.HOME = join(dir, 'home')
    process.env.USERPROFILE = join(dir, 'home')
    await writeFile(join(dir, 'seed.txt'), '内容\n')
    const 请求体: WireMessage[][] = []
    let call = 0
    const impl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      call += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: WireMessage[] }
      请求体.push(body.messages ?? [])
      const 判卷 = (messages: WireMessage[]): Response | undefined => {
        const last = [...messages].reverse().find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))
        if (last !== undefined && typeof last.reasoning_content !== 'string') {
          return new Response(JSON.stringify({ error: { message: 'The `reasoning_content` in the thinking mode must be passed back to the API.' } }), { status: 400 })
        }
        return undefined
      }
      if (call === 1) {
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, reasoning_content: '第一轮的想法', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'seed.txt' }) } }] } }] }), { status: 200 })
      }
      const 违规 = 判卷(body.messages ?? [])
      if (违规 !== undefined) return 违规
      if (call === 2) {
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, reasoning_content: '第二轮的想法', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'seed.txt' }) } }] } }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '两轮都看完了。' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const runner = new AgentRunner()
    const decision = new Context()
    const result = await runner.run({
      prompt: '读两遍 seed.txt', sessionId: 's2', logFile: join(dir, 's2.jsonl'),
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl),
      decision, tools: [readFileTool],
    })
    expect(result.reply).toBe('两轮都看完了。')
    expect(请求体.length).toBe(3)
    const 第三轮 = 请求体[2]!
    const 带工具轮 = 第三轮.filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))
    expect(带工具轮.length).toBe(2)
    expect(带工具轮[1]!.reasoning_content, '最新那轮（第二轮）的想法').toBe('第二轮的想法')
    expect(带工具轮[0]!.reasoning_content, '更早那轮**也**回传它自己的（落日志后每条助手轮自带推理）').toBe('第一轮的想法')
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 续跑（跨进程）：日志里已有的思维链，能在**新一次 run** 的第一个请求里被带回', async () => {
    // 这一条是「决策改判」的全部理由：内存方案在续跑那条路上必然失效，
    // 所以思维链必须落日志——**判据直接手写一份带思维链的日志**，再在它上面开一次新 run。
    const dir = await tempDir()
    process.env.HOME = join(dir, 'home')
    process.env.USERPROFILE = join(dir, 'home')
    const logFile = join(dir, 'resume.jsonl')
    const 行 = [
      JSON.stringify({ $daluoFormat: 1 }),
      JSON.stringify({ sessionId: 'sr', seq: 1, ts: '2026-09-16T00:00:00.000Z', type: 'session/created' }),
      JSON.stringify({ sessionId: 'sr', seq: 2, ts: '2026-09-16T00:00:01.000Z', type: 'message/user', content: '读一下 seed.txt' }),
      JSON.stringify({
        sessionId: 'sr', seq: 3, ts: '2026-09-16T00:00:02.000Z', type: 'message/assistant',
        content: [
          { type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'seed.txt' } },
          { type: 'reasoning', text: '上一轮（上次进程）留下的推理' },
        ],
      }),
      JSON.stringify({ sessionId: 'sr', seq: 4, ts: '2026-09-16T00:00:03.000Z', type: 'tool/result', toolCallId: 'c1', ok: true, output: '内容' }),
    ]
    await writeFile(logFile, 行.join('\n') + '\n')
    const 请求体: WireMessage[][] = []
    const impl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: WireMessage[] }
      请求体.push(body.messages ?? [])
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好。' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const runner = new AgentRunner()
    const decision = new Context()
    await runner.run({
      prompt: '继续', sessionId: 'sr', logFile, decision, tools: [readFileTool],
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl),
    })
    expect(请求体.length).toBeGreaterThanOrEqual(1)
    const 首个 = 请求体[0]!
    const 上轮 = 首个.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))
    expect(上轮, '历史里那条工具轮应当被带上').toBeDefined()
    expect(上轮!.reasoning_content, '续跑时从**日志**里把它带回给 provider').toBe('上一轮（上次进程）留下的推理')
    await decision.fiber.dispose()
  }, 60_000)

/** 读日志原始字节（判据用，别经 fold）。 */
async function EventLogRaw(file: string): Promise<string> {
  const { readFile } = await import('node:fs/promises')
  return readFile(file, 'utf8')
}
