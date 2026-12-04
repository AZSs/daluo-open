import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { Tool } from '../../src/agent/tool.ts'

/** AgentRunner v1 — 真实单轮 agent 会话（spec/agent-runner.md）：mock LLM + 真 EventLog。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-agent-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(content: string): LlmClient {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  ) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock)
}

describe('AgentRunner.run', () => {
  it('run 后 log 含 created + user + assistant 且 seq 连续', async () => {
    const logFile = await tempLogFile()
    const runner = new AgentRunner()
    const decision = new Context()

    await runner.run({
      prompt: '帮我写个 hello',
      sessionId: 's1',
      logFile,
      llm: mockLlm('你好'),
      decision,
    })

    const log = await EventLog.restore(logFile)
    const snapshot = log.snapshot()
    // 2026-09-17 翻面：多一条 prompt/system（决策 49：这一轮真发出去的 system）
    // 2026-09-21 翻面：多一条 context/injected（决策 7：动态块落日志；实测顺序在 prompt/system **之后**）
    expect(snapshot.map((e) => e.type)).toEqual(['session/created', 'message/user', 'prompt/system', 'context/injected', 'message/assistant'])
    expect(snapshot.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]) // 多一条 prompt/system（决策 49）后 seq 仍连续
    await decision.fiber.dispose()
  })

  it('★ abort 落在让出等待的路径上也要自证（审计点名的 `task_wait` 那条：改前报成 waiting ⇒ 退出码 0）', async () => {
    const logFile = await tempLogFile()
    const runner = new AgentRunner()
    const decision = new Context()
    const ac = new AbortController()
    // 复现「工具在等人期间被中断」：工具像 `task_wait` 一样返回让出标记，并在返回前 abort。
    // 调度器随后走 wait step ⇒ `end reason:'waiting'`（**这是一条成功档**，CLI 退出码 0），
    // 而 `endReason` 只在 LLM 请求的 catch 里产出 `'aborted'` ⇒ 改前中断被记成「主动让出」。
    const 让出工具: Tool = {
      name: 'wait_like',
      description: '模拟 task_wait 让出',
      parameters: { type: 'object', properties: {}, required: [] },
      readOnly: true,
      async run() {
        ac.abort()
        return {
          kind: 'success' as const,
          output: { status: 'timeout', pending: ['task-1'], daluoWait: { yield: true as const }, message: '已让出' },
        }
      },
    }
    const 一次 = (async () =>
      new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'wait_like', arguments: '{}' } }],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    const out = await runner.run({
      prompt: 'hi',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, 一次),
      decision,
      tools: [让出工具],
      signal: ac.signal,
    })
    expect(out.stopReason, '被中断就报中断，不许报成「有意让出」').toBe('aborted')
    await decision.fiber.dispose()
  })

  it('★ 请求期间被 abort ⇒ stopReason=\'aborted\'，不与「模型答了个空」混淆（2026-12-04 审计 `agent-loop.md`）', async () => {
    const logFile = await tempLogFile()
    const runner = new AgentRunner()
    const decision = new Context()
    const ac = new AbortController()
    // fetch 挂着不返回，直到我们 abort —— 模拟「请求期间按了中断」
    const fetchMock = (async (_url: unknown, init: { signal?: AbortSignal }) =>
      await new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })) as unknown as typeof fetch
    const 跑 = runner.run({
      prompt: 'hi',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock),
      decision,
      signal: ac.signal,
    })
    // 等请求真发出去再中断
    for (let i = 0; i < 50; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
      if ((await EventLog.restore(logFile)).snapshot().some((e) => e.type === 'prompt/system')) break
    }
    ac.abort()
    const out = await 跑
    // 改前：stopReason 是 undefined —— 与「模型回了个空的」完全无法区分，编排器/评测会把中断记成完成
    expect(out.stopReason, '中断必须自证').toBe('aborted')
    await decision.fiber.dispose()
  })

  it('回复 = fold 态最后 assistant 文本', async () => {
    const runner = new AgentRunner()
    const decision = new Context()
    const result = await runner.run({
      prompt: 'hi',
      sessionId: 's1',
      logFile: await tempLogFile(),
      llm: mockLlm('这是回复'),
      decision,
    })

    expect(result.reply).toBe('这是回复')
    expect(result.logFile).toBeTruthy()
    await decision.fiber.dispose()
  })

  it('reasoning 落日志但**不混进正文**（content = text 分片 + reasoning 分片）', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: '正文', reasoning_content: '思维链' },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock)
    const runner = new AgentRunner()
    const decision = new Context()
    const logFile = await tempLogFile()

    await runner.run({ prompt: 'hi', sessionId: 's1', logFile, llm, decision })

    const log = await EventLog.restore(logFile)
    const assistant = log.snapshot().find((e) => e.type === 'message/assistant')
    // **2026-09-16 契约改判**：思维链从「不进日志」改成「落日志」（provider 要求回传 + 续跑只能靠日志）。
    // 但**正文里不能有它**：text 分片与 reasoning 分片是分开的两块（这条从前断言的是「只有 text 分片」）。
    // 2026-09-20 顺序翻面：**reasoning 排在正文之前**（阅读顺序=先想后答，与流式那半截一致；
    // 旧形状是追加在末尾，渲染出来「思考」掉在正文下面）。契约翻面 → 这条断言跟着翻。
    expect(assistant?.type === 'message/assistant' ? assistant.content : []).toEqual([
      { type: 'reasoning', text: '思维链' },
      { type: 'text', text: '正文' },
    ])
    await decision.fiber.dispose()
  })

  it('before/request 决策点拦截（listener throw）→ run 抛', async () => {
    const decision = new Context()
    decision.on('before/request', () => {
      throw new Error('blocked-by-plugin')
    })
    const runner = new AgentRunner()

    await expect(
      runner.run({ prompt: 'hi', sessionId: 's1', logFile: await tempLogFile(), llm: mockLlm('x'), decision }),
    ).rejects.toThrow(/blocked-by-plugin/)
    await decision.fiber.dispose()
  })

  it('before/request 决策点改 model → mock LLM 收到改后 model', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'orig-model' }, fetchMock)
    const decision = new Context()
    decision.on('before/request', (req) => ({ ...req, model: 'changed-model' }))
    const runner = new AgentRunner()

    await runner.run({ prompt: 'hi', sessionId: 's1', logFile: await tempLogFile(), llm, decision })

    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]!
    const body = JSON.parse((call[1] as RequestInit).body as string)
    expect(body.model).toBe('changed-model')
    await decision.fiber.dispose()
  })
})

/**
 * issue #58：`reply` 曾经扫**整个会话**的最后一条 assistant 文本——本轮零文本（全是工具调用）且被
 * 熔断停下时，会把**上一轮**的答案当成这一轮的回复。判据：第二轮 `reply` 为空，不带上轮文本。
 */
describe('reply 只看本轮（issue #58）', () => {
  function 重复工具调用Llm(次数上限 = 40): LlmClient {
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: n <= 次数上限
              ? [{ id: `c${n}`, type: 'function', function: { name: 'stub_peek', arguments: '{"key":"k"}' } }]
              : [],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock)
  }

  const 只读stub = {
    name: 'stub_peek',
    readOnly: true,
    description: '只读 stub（计数/重复用）',
    parameters: { type: 'object', properties: { key: { type: 'string' } }, required: [] },
    async run() {
      return { kind: 'success' as const, output: 'same' }
    },
  }

  it('★ 第一轮有文本、第二轮零文本被熔断 ⇒ 第二轮 reply 为空（不是上一轮文本）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const runner = new AgentRunner()

    const 第一轮 = await runner.run({ prompt: '第一轮', sessionId: 's1', logFile, llm: mockLlm('第一轮答案'), decision })
    expect(第一轮.reply).toBe('第一轮答案')

    const 第二轮 = await runner.run({
      prompt: '第二轮',
      sessionId: 's1',
      logFile,
      llm: 重复工具调用Llm(),
      decision,
      tools: [只读stub],
    })
    expect(第二轮.stopReason, '重复调用熔断').toBe('repeat-loop')
    // 本轮零文本 ⇒ reply 只剩 stopReason 的说明文案（熔断原因），**不含上一轮答案**。
    expect(第二轮.reply, '不许拿上一轮的文本').not.toContain('第一轮答案')
    expect(第二轮.reply, '空文本时由 stopReason 文案说明').toContain('死循环')
    await decision.fiber.dispose()
  })
})

/**
 * issue #66：`assertTimeoutLadder` 生产路径零调用（只活在测试里）。心跳的 silent/hardStall 是
 * 真实嵌套的两层（内层先开枪、外层要晚 grace）——在 runner 装配心跳时 fail loud 一次。
 */
describe('心跳超时阶梯装配期校验（issue #66）', () => {
  it('★ 外层 hardStall 没晚于内层 silent + grace ⇒ 起心跳时装配期抛（不等到线上超时才暴露）', async () => {
    const decision = new Context()
    await expect(new AgentRunner().run({
      prompt: 'hi',
      sessionId: 's1',
      logFile: await tempLogFile(),
      llm: mockLlm('好'),
      decision,
      turnHeartbeat: { silentMs: 1_000, hardStallMs: 1_100 }, // 只多 100ms < grace 30s
    })).rejects.toThrow(/超时开枪次序违规/)
    await decision.fiber.dispose()
  })

  it('对照：合规的心跳配置照常跑（没把正常路径变红）', async () => {
    const decision = new Context()
    const result = await new AgentRunner().run({
      prompt: 'hi',
      sessionId: 's1',
      logFile: await tempLogFile(),
      llm: mockLlm('好'),
      decision,
      turnHeartbeat: { silentMs: 10_000, hardStallMs: 60_000 },
    })
    expect(result.reply).toBe('好')
    await decision.fiber.dispose()
  })
})
