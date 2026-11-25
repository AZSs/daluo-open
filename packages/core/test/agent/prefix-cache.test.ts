import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { LlmClient, type ChatMessage } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **提示词前缀复用（provider 缓存）**——2026-09-21 补。
 *
 * 为什么要有这组判据：dsh 把这件事做成了**成文规则 + 活体判据**（`agent-loop/README.md:158-160` 的
 * KV Cache 规则；`agent-loop/tests/request-cache.e2e.ts` 拿真 key 断言「第一条之后每次请求
 * `cacheReadTokens > 0`」），而 daluo 此前**一条判据都没有**——架构上是对的（消息由纯函数从
 * append-only 事件日志 fold 出来），但没人钉住，任何「就地改历史」的改动都能悄悄把它弄坏。
 *
 * 本仓实测（被测网关 → deepseek-v4-flash）：
 * - 同前缀 + 尾部追加 ⇒ 命中 67%（768 prompt / 512 cached）
 * - 工具循环第二轮 ⇒ 命中 98.6%（15055 / 14848）
 * - **前缀中间改一个词** ⇒ 命中 **0**（就地改前缀 = 全失效，正是 dsh 那条规则）
 *
 * 判据分三层：①纯函数（日志 append ⇒ 消息序列 append）；②**真请求**（工具循环里第 2 次请求以第 1 次
 * 为前缀，且动态 context 块确实在场——否则判据是空的）；③压缩摘要那次调用复用主请求的前缀。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cache-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 动态 context 块注入成**独立的一条 user 消息**，每段带 `[context:<kind>]` 头（`buildContextBlock`）。 */
function isContextBlock(m: ChatMessage): boolean {
  return typeof m.content === 'string' && m.content.includes('[context:')
}
const withoutBlocks = (msgs: readonly ChatMessage[]): ChatMessage[] => msgs.filter((m) => !isContextBlock(m))

describe('① 日志 append ⇒ 消息序列 append（纯函数）', () => {
  it('★ 后一时刻的 messages 以**前一时刻整体为前缀**（任何「就地改历史」都会让这条红）', async () => {
    const dir = await tempDir()
    const log = await EventLog.create(join(dir, 's.jsonl'))
    const ev = (o: Record<string, unknown>, seq: number) =>
      log.append({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', ...o } as never)

    await ev({ type: 'session/created' }, 1)
    await ev({ type: 'message/user', content: '帮我改个东西' }, 2)
    const m1 = foldToLlmMessages(log.state)

    await ev({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'ls' } }] }, 3)
    await ev({ type: 'tool/result', toolCallId: 'c1', output: 'ok' }, 4)
    const m2 = foldToLlmMessages(log.state)

    expect(m2.length).toBeGreaterThan(m1.length)
    expect(m2.slice(0, m1.length), '前 N 条必须逐字节不变').toEqual(m1)
  })

  it('★ 派生历史**冻结**：就地改它当场抛（dsh 把这条做成「不可表达」，不是靠纪律）', async () => {
    // 为什么值得钉：把前缀缓存弄坏的改动，绝大多数是「就地改历史」——而它改完从外部看不出来
    // （实测：前缀中间改一个词 ⇒ 命中 0）。上游 dsh 的解法是让它**在语言层面不可表达**
    // （`2026-07-05-reconstructable-requests.zh.md`：通过投影变异已记录历史会抛异常）。
    const dir = await tempDir()
    const log = await EventLog.create(join(dir, 's.jsonl'))
    const ev = (o: Record<string, unknown>, seq: number) =>
      log.append({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', ...o } as never)
    await ev({ type: 'session/created' }, 1)
    await ev({ type: 'message/user', content: '改个东西' }, 2)
    await ev({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'ls' } }] }, 3)
    await ev({ type: 'tool/result', toolCallId: 'c1', output: 'ok' }, 4)
    const msgs = foldToLlmMessages(log.state)

    expect(Object.isFrozen(msgs), '数组本身冻结').toBe(true)
    expect(Object.isFrozen(msgs[0]), '消息对象冻结').toBe(true)
    expect(() => (msgs as unknown as ChatMessage[]).push({ role: 'user', content: 'x' })).toThrow()
    expect(() => { (msgs[0] as unknown as { role: string }).role = 'assistant' }).toThrow()
    // 真实形状：LLM 形态里 content 是 string/null（推理走 reasoning_content、工具走 tool_calls）
    // ⇒ 要冻的历史面是 **tool_calls**（模型当时要求的调用）。第一版判据断言 content 是数组 ⇒ 那个形状
    // 在 LLM 形态里根本不存在（当场红，说明判据得对准真形状而不是我想当然的形状）。
    const withCalls = msgs.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))
    expect(withCalls, '这条判据要有一条带 tool_calls 的历史消息').toBeDefined()
    const calls = (withCalls as unknown as { tool_calls: unknown[] }).tool_calls
    expect(Object.isFrozen(calls), 'tool_calls 数组冻结').toBe(true)
    expect(() => calls.push({ id: 'x' })).toThrow()
    expect(() => { (calls[0] as { id: string }).id = 'x' }).toThrow()
  })
})

/** 记录每次真请求（messages/tools）的 mock LLM；按请求序号给脚本化答复。 */
function recordingLlm(
  script: (n: number, msgs: readonly ChatMessage[]) => Record<string, unknown>,
  /**
   * provider 回的 usage（缺省固定 10）。**判据涉及 token 估算时给真实量级**：固定 10 会让本仓的
   * token 自校准（`observe(chars, promptTokens)`）把估算比值压到极小，随后整请求估算失去分辨力。
   */
  usageOf: (msgs: readonly ChatMessage[]) => { prompt_tokens: number; completion_tokens: number } = () => ({ prompt_tokens: 10, completion_tokens: 5 }),
): {
  llm: LlmClient
  requests: { messages: ChatMessage[]; withTools: boolean }[]
} {
  const requests: { messages: ChatMessage[]; withTools: boolean }[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    requests.push({ messages: body.messages, withTools: Array.isArray(body.tools) && body.tools.length > 0 })
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: script(requests.length, body.messages) }], usage: usageOf(body.messages) }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), requests }
}

/** 一次工具往返的脚本：第 1 次要求调工具，之后给文本。 */
const toolThenText = (n: number): Record<string, unknown> =>
  n === 1
    ? { role: 'assistant', content: '先看一眼', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } }] }
    : { role: 'assistant', content: '看完了' }

describe('② 真请求：工具循环里第 2 次请求以第 1 次为前缀', () => {
  it('★ 去掉每轮新注入的动态 context 块后，前缀逐条相同（且块确实在场——否则这条是空的）', async () => {
    const dir = await tempDir()
    await (await import('node:fs/promises')).writeFile(join(dir, 'a.txt'), 'hi\n', 'utf8')
    const decision = new Context()
    const { llm, requests } = recordingLlm(toolThenText)
    try {
      await new AgentRunner().run({
        prompt: '读一下 a.txt', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
        env: { cwd: dir },
        tools: [{ name: 'read_file', description: 'r', parameters: { type: 'object' }, readOnly: true, async run() { return { kind: 'success' as const, output: 'hi' } } }],
      })
    } finally {
      await decision.fiber.dispose()
    }
    expect(requests.length, '这条判据要两次以上请求才有意义').toBeGreaterThanOrEqual(2)
    const first = requests[0]!
    const second = requests[1]!
    // 正向对照（第一版写反了：先 `withoutBlocks` 再问「有没有块」⇒ 恒假，正是「空判据」的坑）
    expect(first.messages.some(isContextBlock), '正向对照：第 1 次请求里确实注入了 context 块').toBe(true)
    const a = withoutBlocks(first.messages)
    const b = withoutBlocks(second.messages)
    expect(b.length).toBeGreaterThan(a.length)
    expect(b.slice(0, a.length), '第 2 次请求的前 a.length 条必须与第 1 次逐条相同').toEqual(a)
  })
})

describe('③ 压缩摘要那次调用复用主请求的前缀（暖前缀）', () => {
  it('★ 摘要请求用的是**同一份 system + 真实会话消息**（不是另拼的摘要 prompt），且 tools 一致', async () => {
    const dir = await tempDir()
    const decision = new Context()
    // 窗口给小 ⇒ 阈值立刻被超过 ⇒ 每次发主请求之前先做一次 LLM 摘要（顺序：摘要 → 主请求）
    const { llm, requests } = recordingLlm((n, msgs) => {
      const last = msgs.at(-1)
      const isSummary = typeof last?.content === 'string' && last.content.includes('不要调用任何工具')
      return isSummary ? { role: 'assistant', content: '摘要：用户在测试缓存。' } : toolThenText(n)
    })
    try {
      await new AgentRunner().run({
        prompt: '读一下 a.txt', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
        env: { cwd: dir },
        compact: { contextWindowTokens: 10_000, keepMessages: 2, enableLlmSummary: true },
        tools: [{ name: 'read_file', description: 'r', parameters: { type: 'object' }, readOnly: true, async run() { return { kind: 'success' as const, output: 'hi' } } }],
      })
    } finally {
      await decision.fiber.dispose()
    }
    const isSummary = (r: { messages: ChatMessage[] }): boolean => {
      const last = r.messages.at(-1)
      return typeof last?.content === 'string' && last.content.includes('不要调用任何工具')
    }
    const summaryIdx = requests.findIndex(isSummary)
    expect(summaryIdx, '这条判据要求真的走了 LLM 摘要（小窗口 + enableLlmSummary）').toBeGreaterThanOrEqual(0)
    const summaryReq = requests[summaryIdx]!
    // 与它**紧接着的那次主请求**比：system 必须逐字相同（旧写法是「你是会话压缩器…」另一份 ⇒ 这条必红）。
    // 注意历史部分**不该**相同——主请求是压缩**之后**的（历史已被摘要替换），这正是压缩的意义；
    // 要复用暖前缀的是「压缩前那一份」，见下面那条前置请求判据。
    const nextMain = requests.slice(summaryIdx + 1).find((r) => !isSummary(r))
    expect(nextMain, '摘要之后应有一次主请求').toBeDefined()
    expect(summaryReq.messages[0], 'system 必须与主请求同一份（前缀复用的根）').toEqual(nextMain!.messages[0])
    expect(String(summaryReq.messages[0]?.content), '是 daluo 的 system，不是摘要专用 system').toContain('你是 daluo')
    // 真实会话消息在场（含动态 context 块）——旧写法是把历史**拍平成一段文本**塞进新 user 消息
    expect(summaryReq.messages.some(isContextBlock), '摘要请求里带着真实注入的 context 块').toBe(true)
    expect(summaryReq.messages.some((m) => m.content === '读一下 a.txt'), '带着真实用户消息').toBe(true)
    // 工具 schema 也必须一致：它在 token 流前部，变了就从那里起全失效
    expect(summaryReq.withTools, '主请求带工具时摘要请求也要带（否则前缀从 tools 那段就断）').toBe(nextMain!.withTools)
    // 压缩**之后**那次主请求仍要带上下文块——块是在压缩检查之前建的，压缩会重建消息数组，
    // 忘了补回去 ⇒ 模型这一轮丢掉 date/工作区/记忆（实测：这个漏没有别的东西管，补一条钉住）
    expect(nextMain!.messages.some(isContextBlock), '压缩后的主请求也要带上下文块').toBe(true)
  })

  it('★ 摘要请求**以前一次真发出去的主请求为前缀**（暖前缀的直接证据）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    let 主请求数 = 0
    // usage 给真实量级（4 字符/token）：固定 10 会让 token 自校准把估算比值压垮，
    // **P1-d 起阈值比整请求估算**，估算失真就测不到压缩（实测：固定 10 时第 2 轮 promptTokens 只剩 1_420）。
    const { llm, requests } = recordingLlm((_n, msgs) => {
      const last = msgs.at(-1)
      const isSummaryMsg = typeof last?.content === 'string' && last.content.includes('不要调用任何工具')
      if (isSummaryMsg) return { role: 'assistant', content: '摘要：X' }
      主请求数 += 1
      return toolThenText(主请求数) // 前两次主请求要求调工具（第二轮才有「前置主请求」）
    }, (msgs) => ({ prompt_tokens: Math.ceil(JSON.stringify(msgs).length / 4), completion_tokens: 5 }))
    try {
      await new AgentRunner().run({
        prompt: '读一下 a.txt', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
        env: { cwd: dir },
        // 阈值卡在「第 1 轮之后、第 2 轮之前」：第 1 轮不压缩（否则压缩会重写历史头，前缀本就该重置），
        // 第 2 轮才压。**`P1-d` 起阈值比的是整请求估算**（历史 + 静态 system + 工具定义）。
        // 2026-11-25：core 提示词按 claudecode + codex 对齐后涨到 ~5.4k 字符（≈+450 token 估算），
        // 第 1 轮从 ≈1_808 升到 ≈2_250、第 2 轮从 ≈2_700 升到 ≈3_150 ⇒ 阈值从 2_500 上移到 3_000
        // （窗口 20k、预留 17_000），仍然落在两者之间。
        // **工具结果必须低于 `PRUNE_MIN_CHARS`(8192)**：否则 P1-e 的第二阶段会先把它裁掉（投影变小 ⇒
        // 阈值不再被越过，这条判据测的就不再是「摘要请求复用暖前缀」）。
        // **窗口本身不能取 2_500**：摘要那次调用要复用主请求（含工具 schema）当暖前缀，窗口太小会让
        // 「剩余上下文不足以生成语义摘要」直接降级成规则摘要（实测阈值=窗口=2_400 时剩余 −1572）。
        // 所以窗口给 20k、用预留把**阈值**压回 2_500：threshold = 20_000 − 17_500 − 0 = 2_500。
        compact: { contextWindowTokens: 20_000, reserveOutputTokens: 17_000, bufferTokens: 0, keepMessages: 40, enableLlmSummary: true },
        tools: [{ name: 'read_file', description: 'r', parameters: { type: 'object' }, readOnly: true, async run() { return { kind: 'success' as const, output: 'x'.repeat(8_000) } } }],
      })
    } finally {
      await decision.fiber.dispose()
    }
    const isSummary = (r: { messages: ChatMessage[] }): boolean => {
      const last = r.messages.at(-1)
      return typeof last?.content === 'string' && last.content.includes('不要调用任何工具')
    }
    expect(isSummary(requests[0]!), '自检：第 1 轮不该压缩（否则这条判据量的是压缩后的新前缀，不是暖前缀）').toBe(false)
    // 找一次「前面紧挨着主请求」的摘要调用（工具循环第二轮那次）
    const idx = requests.findIndex((r, i) => isSummary(r) && i > 0 && !isSummary(requests[i - 1]!))
    expect(idx, '工具循环的第二轮应当有一次摘要调用，且前一次是主请求').toBeGreaterThan(0)
    const prevMain = requests[idx - 1]!
    const summary = requests[idx]!
    const a = withoutBlocks(prevMain.messages)
    const b = withoutBlocks(summary.messages)
    expect(b.slice(0, a.length), '摘要请求的前 a.length 条 = 上一次真发出去的主请求（暖前缀直接命中）').toEqual(a)
    expect(b.length, '尾部至少多了指令（+ 可能的工具往返）').toBeGreaterThan(a.length)
  })
})
