import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { extractMemories } from '../../src/agent/auto-memory.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { MemoryLog } from '../../src/memory/memory.ts'

/** 自动记忆提取（spec/a4-memory.md Phase 4/5）：turn-end LLM 提取四类，写入 store。 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(content: string): LlmClient {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 }),
  ) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('extractMemories（单次 LLM 提取四类）', () => {
  it('LLM 返回 JSON 数组 → 解析为记忆列表', async () => {
    const llm = mockLlm(JSON.stringify([
      { key: 'test-cmd', content: 'npm test', memoryType: 'project', confidence: 0.9 },
      { key: 'user-bg', content: '用户是数据科学家', memoryType: 'user', confidence: 0.8 },
    ]))
    const out = await extractMemories({ llm, messages: [{ role: 'user', content: '测试用 npm test' }], existingFacts: [] })
    expect(out).toEqual([
      { key: 'test-cmd', content: 'npm test', memoryType: 'project', confidence: 0.9 },
      { key: 'user-bg', content: '用户是数据科学家', memoryType: 'user', confidence: 0.8 },
    ])
  })

  it('LLM 输出 [] → 返回空', async () => {
    const llm = mockLlm('[]')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out).toEqual([])
  })

  it('LLM 输出非法 JSON → 返回空（静默不抛）', async () => {
    const llm = mockLlm('not json')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out).toEqual([])
  })

  it('markdown 代码块包裹 → 仍解析；缺 key/content/非法 memoryType → 过滤', async () => {
    const llm = mockLlm('```json\n[{"key":"ok","content":"合法","memoryType":"feedback","confidence":0.5},{"content":"缺 key"},{"key":"bad-type","content":"x","memoryType":"nope"}]\n```')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out).toEqual([{ key: 'ok', content: '合法', memoryType: 'feedback', confidence: 0.5 }])
  })
})

describe('run + autoExtract 集成（提取写入 store，静默不阻断）', () => {
  it('run 结束后提取的记忆写入 store', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()

    let callCount = 0
    const fetchMock = vi.fn(async () => {
      const content = callCount === 0
        ? '主循环回复'
        : JSON.stringify([{ key: 'auto-key', content: '自动提取的记忆', memoryType: 'project', confidence: 0.7 }])
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runner = new AgentRunner()
    await runner.run({ prompt: '记住自动提取', sessionId: 's1', logFile, llm, decision, autoExtract: { store } })

    expect(store.state.facts.get('auto-key')?.content).toBe('自动提取的记忆')
    expect(callCount).toBe(2) // 主循环 1 + 提取 1
    await decision.fiber.dispose()
  })

  it('提取 LLM 失败 → 静默，run 正常返回', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-fail-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()

    const fetchMock = vi.fn(async () => {
      // 第一次（主循环）成功，第二次（提取）抛网络错误
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runner = new AgentRunner()
    // 用非法 JSON 模拟提取失败（LLM 返回非 JSON）——run 仍正常返回
    const result = await runner.run({ prompt: 'x', sessionId: 's1', logFile, llm, decision, autoExtract: { store } })
    expect(result.reply).toBe('ok')
    expect(store.state.facts.size).toBe(0) // 提取失败无写入
    await decision.fiber.dispose()
  })
})
