import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { LlmClient } from '@daluo/core'
import { EventLog } from '@daluo/core'
import { chatLoop } from '../src/chat.ts'

/** daluo chat（spec/chat-continue.md）：chatLoop 纯逻辑（ask 注入，不碰 readline 时序）。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cli-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlmResponses(responses: string[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const content = responses[Math.min(i, responses.length - 1)]
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: 'stop',
        message: { role: 'assistant', content },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('chatLoop 多轮交互', () => {
  it('喂两行 → 同 log 续跑两轮，回复输出；null 后退出', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['答一', '答二'])
    const inputs = ['第一问', '第二问', null]
    let i = 0
    const out: string[] = []

    await chatLoop({
      logFile,
      llm,
      decision,
      ask: async () => {
        const v = inputs[i]
        i += 1
        return v ?? null
      },
      write: (s) => out.push(s),
    })

    // 两次回复都输出了
    expect(out.join('')).toContain('答一')
    expect(out.join('')).toContain('答二')
    // 同 log 续跑：created 一条、user 两轮
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types.filter((t) => t === 'session/created')).toHaveLength(1)
    expect(types.filter((t) => t === 'message/user')).toHaveLength(2)
    await decision.fiber.dispose()
  })

  it('空行跳过、exit 退出', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['唯一答'])
    const inputs = ['', '问一句', 'exit']
    let i = 0

    await chatLoop({
      logFile,
      llm,
      decision,
      ask: async () => {
        const v = inputs[i]
        i += 1
        return v === 'exit' ? null : v ?? null
      },
      write: () => {},
    })

    const log = await EventLog.restore(logFile)
    // 空行没 append、exit 退出前只有一问一轮
    expect(log.snapshot().filter((e) => e.type === 'message/user')).toHaveLength(1)
    await decision.fiber.dispose()
  })
})
