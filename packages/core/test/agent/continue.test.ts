import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { SUMMARY_INSTRUCTION } from '../../src/session/compact-prompt.ts'
import { sessionCompactBudget } from '../../src/session/context-budget.ts'

/** 摘要指令的首行（单行、无换行 ⇒ JSON 体里不被转义）——判据靠它认出「这次是摘要调用」。 */
const SUMMARY_MARK = SUMMARY_INSTRUCTION.split('\n')[0]!

/** 多轮会话续跑（spec/chat-continue.md）：同一 logFile 多次 run = 续跑，fold 态含历史。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cont-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 记录每次请求收到的 messages 的 mock LLM。 */
function recordingLlm(): { llm: LlmClient; messagesLog: string[][] } {
  const messagesLog: string[][] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    messagesLog.push(body.messages.map((m: { content?: string | null }) => m.content ?? '[tool-call]'))
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: `回应#${messagesLog.length}` },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), messagesLog }
}

describe('AgentRunner 多轮续跑', () => {
  it('同 logFile 跑两轮：created 不重复、user 各一轮、seq 续', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = recordingLlm()
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision })

    const log = await EventLog.restore(logFile)
    const snapshot = log.snapshot()
    const types = snapshot.map((e) => e.type)
    expect(types.filter((t) => t === 'session/created')).toHaveLength(1) // created 不重复
    expect(types.filter((t) => t === 'message/user')).toHaveLength(2)
    // 2026-09-17 翻面：多了一条 prompt/system（决策 49）——它**只在变化时记**，故两轮同配置只一条
    expect(snapshot.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]) // created+prompt/system+context/injected(决策 7)+ (user+assistant) ×2
    await decision.fiber.dispose()
  })

  it('第二轮 LLM 收到第一轮历史上下文', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, messagesLog } = recordingLlm()
    const runner = new AgentRunner()

    await runner.run({ prompt: '我的名字是Alice', sessionId: 's1', logFile, llm, decision })
    await runner.run({ prompt: '我叫什么？', sessionId: 's1', logFile, llm, decision })

    // 第二轮 messages 含第一轮的 user 内容（历史上下文）
    const secondRound = messagesLog[1]!
    expect(secondRound.some((c) => c === '我的名字是Alice')).toBe(true)
    await decision.fiber.dispose()
  })

  it('reply = 本轮最终答案（第二轮回复在日志末尾）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = recordingLlm()
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision })
    const second = await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision })

    expect(second.reply).toBe('回应#2')
    await decision.fiber.dispose()
  })
})

/**
 * **分级回收先于摘要**（`P0-4`，spec/compaction.md 演进）：长会话撑爆窗口的往往只是几条旧的巨型
 * tool result——先裁成「头+尾+标记」，够用就不摘要（省一次调用、也保留骨架）。
 *
 * 这条判据走**真实 request 路径**：种一段带 30k 旧结果的日志 → 真跑一轮 → 断言
 * ①日志里是 `compaction/prune`（不是 `compaction/summary`）；②**发出去的请求**里那段内容已被裁。
 */
async function seedOldHugeToolResult(logFile: string): Promise<void> {
  const log = await EventLog.create(logFile)
  const 追加 = async (e: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: '2026-11-19T00:00:00.000Z', ...e } as never)
  }
  await 追加({ type: 'session/created' })
  await 追加({ type: 'message/user', content: '跑构建' })
  await 追加({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c_old', toolName: 'bash', input: { command: 'make' } }] })
  await 追加({ type: 'tool/result', toolCallId: 'c_old', output: 'y'.repeat(30_000) })
  // 最后一条 assistant（无 tool-call）：让 c_old 不再属于「当前这一步」，成为裁剪候选
  await 追加({ type: 'message/assistant', content: [{ type: 'text', text: '构建完成' }] })
}

describe('分级回收先于摘要（P0-4）', () => {
  it('★ 旧的 30k tool result：请求里已被裁成头+尾+标记，且没有 compaction/summary', async () => {
    const logFile = await tempLogFile()
    await seedOldHugeToolResult(logFile)
    const decision = new Context()
    const { llm, messagesLog } = recordingLlm()

    await new AgentRunner().run({
      prompt: '继续',
      sessionId: 's1', logFile, llm, decision,
      compact: { contextWindowTokens: 8, reserveOutputTokens: 0, bufferTokens: 0, keepMessages: 1 },
    })

    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types, '走了分级回收').toContain('compaction/prune')
    expect(types, '够用就不摘要').not.toContain('compaction/summary')
    // 发出去的**第一份请求**里，那段 30k 正文已经是裁剪版
    const 平 = JSON.stringify(messagesLog[0])
    expect(平).toContain('已裁剪')
    expect(平.length, '请求显著变小（不再带 30k 原文）').toBeLessThan(20_000)
    await decision.fiber.dispose()
  })
})

describe('AgentRunner 上下文预算压缩（token 驱动，长会话自愈）', () => {
  it('历史按 token 估算超阈值 → request 发送前自动 compact 到 keepMessages，日志含 compaction/summary', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = recordingLlm()
    const runner = new AgentRunner()

    // 极小 contextWindow 触发：system 不计（slice 排除），历史累积后每轮发送前压缩到 keep1。
    // 每轮正文给足量（~12k 字符 ≈ 3k token）：reclaim 闸（G1-32）要求候选真的**变小**——
    // 一轮几个字的会话折叠一次只会更长，闸会（正确地）拦下。
    for (let i = 1; i <= 10; i++) {
      await runner.run({
        prompt: `第${i}轮问题：${'w'.repeat(12_000)}`,
        sessionId: 's1', logFile, llm, decision,
        compact: { contextWindowTokens: 8, reserveOutputTokens: 0, bufferTokens: 0, keepMessages: 1 },
      })
    }

    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('compaction/summary') // 发送前压缩发生
    // 最终 fold 态 messages 有界（[摘要] + 保留最近 1，不再按消息条数无限累积）
    expect(log.state.messages.length).toBeLessThanOrEqual(3)
    await decision.fiber.dispose()
  })

  /**
   * 来源分级（G1-26）：provider 实测 usage **优先于**字符估算。
   * 这一对判据证明分级是**接线过的**（不是躺在模块里的死函数）：
   * 同一个极小会话，估算远远够不着阈值——差别只可能来自 provider 回的 promptTokens。
   */
  it('★ provider 实测 promptTokens 超阈值 ⇒ 压缩（估算根本够不着：证明分级真接线了）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const runner = new AgentRunner()
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { content?: string | null }[] }
      // 历史只有几百字符（估算 < 100 token），但 provider 说这一请求吃了 120k token
      const isSummary = (body.messages.at(-1)?.content ?? '').includes(SUMMARY_MARK)
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: isSummary ? '摘要' : '好' } }],
        // 摘要那次调用不回 usage（它不参与预算判定）
        ...(isSummary ? {} : { usage: { prompt_tokens: 120_000, completion_tokens: 3 } }),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    // 窗口 128k − reserve 20k − buffer 13k = 阈值 95k：实测 120k 超、估算（几百字符）远不超
    const compact = { contextWindowTokens: 128_000, keepMessages: 1 }

    await runner.run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().map((e) => e.type), '第一轮不超（锚点还没出现）').not.toContain('compaction/summary')

    await runner.run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
    const log2 = await EventLog.restore(logFile)
    expect(log2.snapshot().map((e) => e.type), '实测 120k > 阈值 95k ⇒ 压缩').toContain('compaction/summary')
    // **压缩改写历史头 ⇒ 锚点作废**：压缩后必须回落估算，于是这一轮**只压一次**。
    // 不作废的话那个 120k 的老锚点会让循环压到 breaker 上限（3 次）——本判据就是钉它的。
    expect(
      log2.snapshot().filter((e) => e.type === 'compaction/summary'),
      '同一轮里只压一次（压缩后锚点作废，不能用老锚点接着压）',
    ).toHaveLength(1)
    await decision.fiber.dispose()
  })

  /**
   * 刀28（产品入口）+ `P0-3` 改判：**真跑**一次自动压缩，看摘要来源是不是跟着产品旋钮走。
   *
   * 为什么要有这条（而不是只测 `sessionCompactBudget` 返回的那个布尔）：布尔对了只说明函数读到了 env；
   * 这条要证明的是**读到的值真的走到了压缩引擎**（预算对象 → runner → `request-step` 的自动压缩 →
   * `compaction/summary.summarySource`）。接线里任何一段断了它都红——这正是刀28 之前的状态
   * （core 认得 `enableLlmSummary`，可是没有产品入口能把它设成 true）。
   */
  it('★ 刀28 + P0-3：自动压缩摘要来源跟着产品旋钮走（**缺省 llm**；`=0` ⇒ rule）', async () => {
    // 触发压缩的手段沿用上一条（provider 实测 120k 超阈值 95k）；两遍只差一个 env。
    const 跑一遍 = async (env: Record<string, string | undefined>): Promise<string | undefined> => {
      const logFile = await tempLogFile()
      const decision = new Context()
      const runner = new AgentRunner()
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as { messages: { content?: string | null }[] }
        const isSummary = (body.messages.at(-1)?.content ?? '').includes(SUMMARY_MARK)
        return new Response(JSON.stringify({
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: isSummary ? '这是一条 LLM 写的摘要' : '好' },
          }],
          // 摘要那次调用不回 usage（同主路径的既有约定：它不进成本账）
          ...(isSummary ? {} : { usage: { prompt_tokens: 120_000, completion_tokens: 3 } }),
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }) as unknown as typeof fetch
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
      const compact = sessionCompactBudget(128_000, env) // ← **产品入口本身**（不是手写的字面量）
      await runner.run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
      await runner.run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
      const log = await EventLog.restore(logFile)
      const 摘要 = log.snapshot().filter((e) => e.type === 'compaction/summary').at(-1)
      await decision.fiber.dispose()
      return 摘要?.type === 'compaction/summary' ? 摘要.summarySource : undefined
    }
    // ① **产品缺省**（P0-3）：不设旋钮 ⇒ LLM 语义摘要（这一半才是「缺省是什么」的判据）
    expect(await 跑一遍({ DALUO_SESSION_KEEP_MESSAGES: '3' }), '缺省走 LLM 摘要').toBe('llm')
    // ② 显式退开 ⇒ 规则摘要（逐轮压缩想省那次调用的人）
    expect(
      await 跑一遍({ DALUO_SESSION_KEEP_MESSAGES: '3', DALUO_SESSION_LLM_SUMMARY: '0' }),
      '=0 就该退回规则摘要——不通就说明某个入口没把预算传到压缩引擎',
    ).toBe('rule')
  })

  it('★ 同一极小会话但 provider 不回 usage ⇒ 不压缩（对照：差别只来自实测锚点）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const runner = new AgentRunner()
    const { llm } = recordingLlm() // 不带 usage

    await runner.run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact: { contextWindowTokens: 128_000, keepMessages: 1 } })
    await runner.run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact: { contextWindowTokens: 128_000, keepMessages: 1 } })
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().map((e) => e.type)).not.toContain('compaction/summary')
    await decision.fiber.dispose()
  })

  it('★ 锚点只对「最后一次压缩之后」的请求有效——压缩过的老 usage 不许再拿来判（否则每轮都压）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const runner = new AgentRunner()
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      // **只有第 1 次**（第一轮的请求）回 usage：它量的是压缩**之前**那份提示。
      // 之后（含摘要那次）都不回 —— 于是第 3 轮的「最后一条带 usage 的 assistant」落在压缩之前，
      // 锚点按规则作废，判定回落估算（历史很小 ⇒ 不该再压）。
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: `回应#${calls}` } }],
        ...(calls === 1 ? { usage: { prompt_tokens: 120_000, completion_tokens: 3 } } : {}),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const compact = { contextWindowTokens: 128_000, keepMessages: 1 }

    await runner.run({ prompt: `第一问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })
    await runner.run({ prompt: `第二问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact }) // 靠第 1 轮的锚点压一次
    await runner.run({ prompt: `第三问：${'x'.repeat(20_000)}`, sessionId: 's1', logFile, llm, decision, compact })

    const log = await EventLog.restore(logFile)
    expect(
      log.snapshot().filter((e) => e.type === 'compaction/summary'),
      '第 3 轮不许再用压缩前的老锚点（否则每轮都压，历史会被压成空）',
    ).toHaveLength(1)
    await decision.fiber.dispose()
  })

  it('★ reclaim 闸拒绝后**不再重试**：摘要那次调用只打一次（同一份历史再压一次是同一结论）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const runner = new AgentRunner()
    let summaryCalls = 0
    let requests = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { content?: string | null }[] }
      const isSummary = (body.messages.at(-1)?.content ?? '').includes(SUMMARY_MARK)
      if (isSummary) summaryCalls += 1
      else requests += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: isSummary ? '摘要' : '好' } }],
        ...(isSummary ? {} : { usage: { prompt_tokens: 120_000, completion_tokens: 3 } }),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    // 极小历史（几百字符）+ 实测锚点 120k ⇒ 触发压缩、但候选回收不过地板（摘要加回来更长）⇒ 闸拒绝
    const compact = { contextWindowTokens: 128_000, keepMessages: 1, enableLlmSummary: true }

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, compact })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, compact })

    const log = await EventLog.restore(logFile)
    expect(log.snapshot().some((e) => e.type === 'compaction/summary'), '被闸拦下 ⇒ 没有压缩事件').toBe(false)
    expect(summaryCalls, '拒绝就不该再压第二次（同一份历史同一结论）').toBe(1)
    expect(requests).toBe(2)
    await decision.fiber.dispose()
  })

  it('★ 压缩摘要那一次 LLM 调用也接 signal：中断能打断它（不是「停不下来」）', async () => {
    // 真跑查实过的一类缺陷：中断只贯通了主请求那条路，**收尾/旁路**的 LLM 调用没接 signal。
    // 这条钉住压缩摘要那一处（`enableLlmSummary` 才走 LLM，缺省走规则摘要——所以必须显式开）。
    const logFile = await tempLogFile()
    const decision = new Context()
    const runner = new AgentRunner()
    // **窗口不能太小**（2026-10-31 起）：摘要请求现在按剩余窗口夹紧、放不下一份摘要就**不发**
    // （`spec/compaction.md` 演进节）——窗口 8 那种极端预算下这次调用会被合法跳过，判据就卡到
    // 主请求上了（假绿）。这里给一个「压缩必触发、剩余又放得下一次摘要」的真窗口：
    // **不显式覆盖 reserve/buffer**（用缺省 20k/13k ⇒ 小窗口下 threshold 归 0，压缩必触发）；
    // 若显式写 0，threshold = 整个窗口，压缩只在历史已超窗口时发生——那时摘要必定放不下。
    const budget = { contextWindowTokens: 8_000, keepMessages: 1 }
    // 先**不压缩**地种出长历史（每轮正文写长一点）：这样下一轮才会真的超阈值触发压缩。
    // （第一版用"每轮都压缩"当种子，结果历史被压得很短、第 4 轮根本不触发压缩——
    //   判据于是卡在主请求上，绿得毫无意义。这条注释就是那次教训。）
    const { llm: seed } = recordingLlm()
    for (let i = 1; i <= 3; i++) await runner.run({ prompt: `第${i}轮问题` + '啊'.repeat(400), sessionId: 's1', logFile, llm: seed, decision })

    let calls = 0
    let markStarted: () => void = () => {}
    const started = new Promise<void>((r) => { markStarted = r })
    const controller = new AbortController()
    let firstCallWasSummary = false
    const fetchMock = vi.fn(async (_url: string, init?: { signal?: AbortSignal; body?: unknown }) => {
      calls += 1
      // **证明自己卡的是哪一次调用**：不证明的话，判据可能卡在主请求上（那条路本来就接 signal），
      // 于是它对"摘要没接 signal"这个改动完全无感（第一版就是这样：改坏了也照样绿）。
      const body = String(init?.body ?? '')
      if (calls === 1) {
        // 锚点换成**摘要指令的首行**（单一来源）：旧的「你是会话压缩器」是另一份 summary system 的开头，
        // 那个形状已按「复用暖前缀」改掉（spec/llm-transport.md 演进3）——探测锚点跟着换，
        // 但这条判据要的性质不变：**必须证明卡住的是摘要那次调用**（卡在主请求上它对本文改动无感）。
        firstCallWasSummary = body.includes(SUMMARY_MARK)
        markStarted()
      }
      await new Promise<void>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
        setTimeout(() => _res(), 5_000)
      })
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '摘要' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runP = runner.run({
      prompt: '再来一轮', sessionId: 's1', logFile, llm, decision, signal: controller.signal,
      compact: { ...budget, enableLlmSummary: true },
    })
    await started
    controller.abort('user-interrupt')
    const t0 = Date.now()
    await runP
    expect(Date.now() - t0, '摘要调用要能被中断打断（否则停在"正在压缩"上等满一次请求）').toBeLessThan(2_000)
    expect(calls, '摘要确实发起过（这条测的是"发起后被打断"）').toBe(1)
    expect(firstCallWasSummary, '这条判据必须**卡在压缩摘要**上——卡在主请求上就测不到本处改动').toBe(true)
    await decision.fiber.dispose()
  }, 30_000)
})
