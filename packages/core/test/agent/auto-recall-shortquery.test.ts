/**
 * 短句轮次的自动召回（评审 P1「自动召回的 query 只取最后一条 user 消息」）。
 *
 * 这条判据只能在**真跑一轮**上量：旧实现的问题不是函数算错，而是它在多轮会话里拿到的 query
 * 根本不含关键词（「继续」），于是 recallRanked 返回空 —— 单测纯函数只能证明「拼对了」，
 * 证明不了「拼对之后确实召回得到」。所以这里续跑同一个 logFile，看第二轮请求里有没有记忆块。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { MemoryLog, USER_ORIGIN } from '../../src/memory/memory.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(): { llm: LlmClient; requests: () => { role: string; content: unknown }[][] } {
  const 请求: { role: string; content: unknown }[][] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }
    请求.push(body.messages)
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), requests: () => 请求 }
}

describe('短句轮次的自动召回（query 回溯）', () => {
  it('★ 第二轮只说「继续」⇒ 仍能召回上一轮提到的测试命令（旧实现这里是空的）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-short-query-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    // 记忆内容是**上一轮话题**的约定：与「继续」二字毫无字面重合
    await store.remember({ key: 'test-cmd', content: '运行测试：npm run check（不要用 npm test）', origin: USER_ORIGIN })
    const { llm, requests } = mockLlm()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()

    const 第一轮 = new Context()
    const 第一轮记忆 = { injected: new Set<string>(), used: 0 }
    await runner.run({
      prompt: '这个仓库的测试怎么跑？我在提交前想跑一遍全量',
      sessionId: 's1', logFile, llm, decision: 第一轮,
      autoRecall: { store, limit: 5, session: 第一轮记忆 },
    })
    const 第二轮 = new Context()
    // 第二轮用一份**新的**注入账：`used/injected` 只统计这一轮注入了什么。
    // （不能拿「第二次请求的 messages 里有没有 test-cmd」当判据——第一轮注入的块作为
    //  `context/injected` 事件留在日志里，会随历史一起投影进第二次请求，那断言恒真 = 假绿。
    //  这一条是本文件第一版真撞上的坑。）
    const 第二轮记忆 = { injected: new Set<string>(), used: 0 }
    await runner.run({
      prompt: '继续',
      sessionId: 's1', logFile, llm, decision: 第二轮,
      autoRecall: { store, limit: 5, session: 第二轮记忆 },
    })

    const 全部 = requests()
    expect(全部.length, '两轮各一次请求').toBe(2)
    expect(第一轮记忆.injected.has('test-cmd'), '第一轮自己就该召回（完整提问）').toBe(true)
    expect(第二轮记忆.used, '★ 第二轮只说了「继续」，回溯上文之后仍召回得到').toBe(1)
    expect([...第二轮记忆.injected]).toEqual(['test-cmd'])

    await 第一轮.fiber.dispose()
    await 第二轮.fiber.dispose()
  })

})
