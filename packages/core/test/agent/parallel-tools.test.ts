import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'

/** 并行工具执行（spec/parallel-tools.md）：执行并行 + append 串行（seq 单调）。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-para-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): {
  llm: LlmClient
  fetchMock: ReturnType<typeof vi.fn>
} {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

describe('并行工具执行', () => {
  it('LLM 一次回 2 个 read_file → 都执行、tool/result 内容正确、seq 连续', async () => {
    const dir = await tempDir()
    const a = join(dir, 'a.txt')
    const b = join(dir, 'b.txt')
    await writeFile(a, 'AAA', 'utf8')
    await writeFile(b, 'BBB', 'utf8')

    const { llm } = sequencedLlm([
      {
        toolCalls: [
          { id: 'call_a', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: a }) },
          { id: 'call_b', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: b }) },
        ],
      },
      { content: '读完了' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    await runner.run({
      prompt: '读 a 和 b',
      sessionId: 's1', logFile, llm, decision,
      tools: [readFileTool],
    })

    const log = await EventLog.restore(logFile)
    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(results).toHaveLength(2)
    const outputs = results.map((e) => (e.type === 'tool/result' ? e.output : null))
    expect(outputs).toContain('AAA')
    expect(outputs).toContain('BBB')
    // 两个 tool/result 的 seq 相邻（差 1，各自 call 序），且对应 toolCallId 的 output 正确
    const seqs = results
      .map((e) => (e.type === 'tool/result' ? { seq: e.seq, id: e.toolCallId } : null))
      .sort((x, y) => (x!.seq < y!.seq ? -1 : 1))
    expect(seqs[0]!.seq).toBe(seqs[1]!.seq - 1) // 相邻
    const byId = new Map(results.map((e) => [e.type === 'tool/result' ? e.toolCallId : '', e.type === 'tool/result' ? e.output : null]))
    expect(byId.get('call_a')).toBe('AAA')
    expect(byId.get('call_b')).toBe('BBB')
    await decision.fiber.dispose()
  })

  it('单工具失败不影响另一工具（error + success 并存）', async () => {
    const dir = await tempDir()
    const missing = join(dir, 'nope.txt') // 不存在
    const ok = join(dir, 'ok.txt')
    await writeFile(ok, 'OK', 'utf8')

    const { llm } = sequencedLlm([
      {
        toolCalls: [
          { id: 'call_miss', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: missing }) },
          { id: 'call_ok', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: ok }) },
        ],
      },
      { content: '一个失败一个成功' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '读两个文件', sessionId: 's1', logFile, llm, decision, tools: [readFileTool],
    })

    expect(result.reply).toContain('失败')
    const log = await EventLog.restore(logFile)
    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(results).toHaveLength(2)
    // 一个 error 一个 success
    const kinds = results.map((e) => {
      const o = e.type === 'tool/result' ? e.output : null
      return typeof o === 'object' && o !== null && 'error' in (o as object) ? 'error' : 'ok'
    })
    expect(kinds).toContain('error')
    expect(kinds).toContain('ok')
    await decision.fiber.dispose()
  })
})
