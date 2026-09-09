import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** B2 流式渲染基础（spec/b2 演进）：request 走 completeStream（逐块聚合）→ delta 外发 + 事件落盘与非流式一致。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rstream-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sseBody(chunks: string[], finish = 'stop'): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  const lines: string[] = []
  for (const c of chunks) {
    lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: c } }] })}\n\n`)
  }
  lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\n`)
  lines.push('data: [DONE]\n\n')
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) controller.enqueue(enc.encode(l))
      controller.close()
    },
  })
}

describe('AgentRunner 流式路径（stream）', () => {
  it('assistant 文本逐块外发（onAssistantText 拼接 = content），事件日志与非流式一致', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const chunks = ['你', '好，', '这是流式渲染', '的验证。']
    const content = chunks.join('')
    const fetchMock = vi.fn(async () => new Response(sseBody(chunks), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()

    let delta = ''
    const result = await runner.run({
      prompt: 'hi',
      sessionId: 's1', logFile, llm, decision,
      stream: true,
      onAssistantText: (t) => {
        delta += t
      },
    })

    expect(delta).toBe(content) // 增量实时外发且拼接正确
    expect(result.reply).toBe(content) // 聚合 reply 一致
    // 事件日志：assistant 文本一次落盘（聚合），不含分段碎片
    const log = await EventLog.restore(logFile)
    const assistant = log.snapshot().find((e) => e.type === 'message/assistant')
    expect(assistant && assistant.type === 'message/assistant').toBe(true)
    if (assistant && assistant.type === 'message/assistant') {
      const text = assistant.content.filter((p) => p.type === 'text').map((p) => (p.type === 'text' ? p.text : '')).join('')
      expect(text).toBe(content)
    }
    await decision.fiber.dispose()
  })
})
