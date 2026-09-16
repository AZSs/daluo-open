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
  // reasoning 增量（deepseek reasoning_content）也按同一格式发——判据要验「到得了回调、但进不了日志」
  const enc = new TextEncoder()
  const lines: string[] = []
  for (const c of chunks) {
    const first = chunks.indexOf(c) === 0
    lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: first ? { reasoning_content: '先想一下。', content: c } : { content: c } }] })}\n\n`)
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
  it('assistant 增量逐块外发（正文按 kind=text 拼接 = content）、**思维链到回调且落日志（独立分片）**', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const chunks = ['你', '好，', '这是流式渲染', '的验证。']
    const content = chunks.join('')
    const fetchMock = vi.fn(async () => new Response(sseBody(chunks), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()

    let delta = ''
    let think = ''
    const result = await runner.run({
      prompt: 'hi',
      sessionId: 's1', logFile, llm, decision,
      stream: true,
      onModelDelta: (d) => {
        if (d.kind === 'reasoning') think += d.text
        else delta += d.text
      },
    })

    expect(delta).toBe(content) // 正文增量实时外发且拼接正确
    // 思维链：**到得了回调**（页面的 Think 块靠它），但**不进日志**（spec/llm-transport.md 决策 Q1）
    expect(think).toBe('先想一下。')
    expect(result.reply).toBe(content) // 聚合 reply 一致
    // 事件日志：assistant 文本一次落盘（聚合），不含分段碎片
    const log = await EventLog.restore(logFile)
    const assistant = log.snapshot().find((e) => e.type === 'message/assistant')
    expect(assistant && assistant.type === 'message/assistant').toBe(true)
    if (assistant && assistant.type === 'message/assistant') {
      const text = assistant.content.filter((p) => p.type === 'text').map((p) => (p.type === 'text' ? p.text : '')).join('')
      expect(text).toBe(content)
    }
    // **2026-09-16 契约改判**：思维链要落日志（provider 要求回传，而续跑只能靠日志）。
    // 这条从前断言的是「落盘里一个 reasoning 都不许有」，随契约翻面——但仍要断言它**没混进正文**。
    const 落盘 = log.snapshot()
    expect(JSON.stringify(落盘)).toContain('先想一下')
    const 助手 = 落盘.find((e) => e.type === 'message/assistant')
    if (助手?.type === 'message/assistant') {
      const 正文 = 助手.content.filter((p) => p.type === 'text').map((p) => (p.type === 'text' ? p.text : '')).join('')
      expect(正文, '正文里不许混进思维链').toBe(content)
      expect(助手.content.some((p) => p.type === 'reasoning'), '思维链是独立分片').toBe(true)
    }
    await decision.fiber.dispose()
  })
})
