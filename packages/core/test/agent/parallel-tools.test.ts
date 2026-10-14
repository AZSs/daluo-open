import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool, writeFileTool } from '../../src/agent/tools/index.ts'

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

  it('★ G8-30 批边界落日志：一条 `tool/batch` 记下**哪些调用是一起跑的**（分组只活在内存里）', async () => {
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
    await new AgentRunner().run({ prompt: '读 a 和 b', sessionId: 's1', logFile, llm, decision, tools: [readFileTool] })

    const log = await EventLog.restore(logFile)
    const 批 = log.snapshot().filter((e) => e.type === 'tool/batch')
    expect(批, '每一批一条（低基数）').toHaveLength(1)
    const ev = 批[0]!
    if (ev.type !== 'tool/batch') throw new Error('unreachable')
    expect(ev.toolCallIds, '分组事后可复原').toEqual(['call_a', 'call_b'])
    expect(ev.ok).toBe(2)
    expect(ev.failed).toBe(0)
    expect(ev.ignorable, '纯结构信息 ⇒ 旧版本读到跳过即可').toBe(true)
    expect(Number.isFinite(Date.parse(ev.startedAt))).toBe(true)
    // **不进投影**：模型看不见它（fold no-op）——批边界是给「事后的人」看的
    expect(log.state.messages.some((m) => JSON.stringify(m).includes('tool/batch'))).toBe(false)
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

  it('★ G2-37 同一批里重复写同一路径：**后出现的被拒**（两个并发写都报成功是最坏的状态）', async () => {
    const dir = await tempDir()
    const a = join(dir, 'same.txt')
    const { llm } = sequencedLlm([
      {
        toolCalls: [
          { id: 'w1', type: 'function' as const, name: 'write_file', arguments: JSON.stringify({ path: a, content: '第一份\n' }) },
          { id: 'w2', type: 'function' as const, name: 'write_file', arguments: JSON.stringify({ path: a, content: '第二份\n' }) },
        ],
      },
      { content: '写完了' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({ prompt: '写两次同一个文件', sessionId: 's1', logFile, llm, decision, tools: [writeFileTool] })

    const log = await EventLog.restore(logFile)
    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    const byId = new Map(results.map((e) => [e.type === 'tool/result' ? e.toolCallId : '', e.type === 'tool/result' ? e.output : null]))
    // 第二个被**明确拒**（带结构化 code），不是静默覆盖
    expect(byId.get('w2')).toMatchObject({ code: 'duplicate-write-in-batch' })
    expect(String((byId.get('w2') as { error: string }).error)).toContain('同一批')
    // 第一个照常写成功；盘上就是它那份（顺序确定）
    expect(byId.get('w1')).toBe(`已写入 ${a}`)
    expect(readFileSync(a, 'utf8'), '终态 = 第一个（被接受的那个）').toBe('第一份\n')
    await decision.fiber.dispose()
  })

  it('★ G2-37 阳性对照：同一批写**不同**路径照旧都跑（门不是「一批只许一个写」）', async () => {
    const dir = await tempDir()
    const a = join(dir, 'a.txt')
    const b = join(dir, 'b.txt')
    const { llm } = sequencedLlm([
      {
        toolCalls: [
          { id: 'w1', type: 'function' as const, name: 'write_file', arguments: JSON.stringify({ path: a, content: 'A\n' }) },
          { id: 'w2', type: 'function' as const, name: 'write_file', arguments: JSON.stringify({ path: b, content: 'B\n' }) },
        ],
      },
      { content: '写完了' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({ prompt: '写两个文件', sessionId: 's1', logFile, llm, decision, tools: [writeFileTool] })
    expect(readFileSync(a, 'utf8')).toBe('A\n')
    expect(readFileSync(b, 'utf8')).toBe('B\n')
    await decision.fiber.dispose()
  })
})
