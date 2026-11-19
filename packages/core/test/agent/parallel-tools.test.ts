import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { bashTool, readFileTool, writeFileTool } from '../../src/agent/tools/index.ts'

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


/**
 * **副作用串行 + exec 失败屏障**（`P1-a`，spec/parallel-tools.md 演进）。
 *
 * 三条判据：①只读批次仍有界并行；②副作用（写/命令）**按序串行**；③本批 shell 工具失败 ⇒
 * 后续副作用**不执行**（`skipped-prior-failure`，文件不变、命令没跑）；而「写/编辑失败」不连坐。
 */
function 并发探针工具(
  name: string,
  opts: { readOnly: boolean; shell?: boolean; delayMs?: number; fail?: boolean },
  /** 共享探针（跨工具看**同批重叠**；不传则各工具独立计数）。 */
  shared?: { active: number; peak: number },
): { tool: import('../../src/agent/tool.ts').Tool; 峰值: () => number; 顺序: string[] } {
  const 计数 = shared ?? { active: 0, peak: 0 }
  const 顺序: string[] = []
  const tool = {
    name,
    description: '并发探针',
    readOnly: opts.readOnly,
    ...(opts.shell === true ? { shell: true } : {}),
    parameters: { type: 'object', properties: {} },
    run: async () => {
      计数.active += 1
      计数.peak = Math.max(计数.peak, 计数.active)
      顺序.push(name)
      await new Promise((r) => setTimeout(r, opts.delayMs ?? 10))
      计数.active -= 1
      return opts.fail === true ? { kind: 'error' as const, message: `${name} 失败` } : { kind: 'success' as const, output: `${name} ok` }
    },
  } as unknown as import('../../src/agent/tool.ts').Tool
  return { tool, 峰值: () => 计数.peak, 顺序 }
}

const 调用 = (id: string, name: string, args: Record<string, unknown> = {}): LlmToolCall => ({ id, type: 'function', name, arguments: JSON.stringify(args) })

describe('副作用串行 + exec 失败屏障（P1-a）', () => {
  it('★ 只读批次仍有界并行（并发峰值 > 1）；副作用按序串行（峰值 = 1，且顺序 = calls 顺序）', async () => {
    const dir = await tempDir()
    const decision = new Context()
    let 只读峰值 = 0
    // ① 两个只读探针：同一批 → 并行
    {
      const 共享 = { active: 0, peak: 0 }
      const p1 = 并发探针工具('probe_r1', { readOnly: true, delayMs: 40 }, 共享)
      const p2 = 并发探针工具('probe_r2', { readOnly: true, delayMs: 40 }, 共享)
      const { llm } = sequencedLlm([
        { toolCalls: [调用('r1', 'probe_r1'), 调用('r2', 'probe_r2')] },
        { content: '好' },
      ])
      const logFile = join(dir, 'read.jsonl')
      await new AgentRunner().run({ prompt: '读', sessionId: 's1', logFile, llm, decision, tools: [p1.tool, p2.tool] })
      只读峰值 = 共享.peak
      expect(只读峰值, '只读批次应并行').toBeGreaterThan(1)
    }
    // ② 两个副作用探针：同一批 → 串行（并发峰值恒为 1）
    {
      const p1 = 并发探针工具('probe_w1', { readOnly: false, delayMs: 20 })
      const p2 = 并发探针工具('probe_w2', { readOnly: false, delayMs: 20 })
      const { llm } = sequencedLlm([
        { toolCalls: [调用('w1', 'probe_w1'), 调用('w2', 'probe_w2')] },
        { content: '好' },
      ])
      const logFile = join(dir, 'write.jsonl')
      await new AgentRunner().run({ prompt: '写', sessionId: 's1', logFile, llm, decision, tools: [p1.tool, p2.tool] })
      expect(p1.峰值(), '副作用不该并发').toBe(1)
      expect(p2.峰值()).toBe(1)
      expect(p1.顺序.concat(p2.顺序), '按 calls 顺序串行').toEqual(['probe_w1', 'probe_w2'])
    }
    await decision.fiber.dispose()
  }, 60_000)

  it('★ [bash(失败), write_file] 同批 ⇒ write 标 skipped-prior-failure、文件未生成；tool/batch 记 skipped:1', async () => {
    const dir = await tempDir()
    const target = join(dir, 'should-not-exist.txt')
    const { llm } = sequencedLlm([
      {
        toolCalls: [
          调用('c_bash', 'bash', { command: 'exit 7' }),
          调用('c_write', 'write_file', { path: target, content: '不应写入' }),
        ],
      },
      { content: '好' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({ prompt: '跑命令再写文件', sessionId: 's1', logFile, llm, decision, tools: [bashTool, writeFileTool] })

    const log = await EventLog.restore(logFile)
    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    const write = results.find((e) => e.type === 'tool/result' && e.toolCallId === 'c_write')
    const 输出 = write?.type === 'tool/result' ? (write.output as { code?: string; error?: string }) : undefined
    expect(输出?.code, '后续副作用必须被标为未执行').toBe('skipped-prior-failure')
    expect(输出?.error).toContain('前一个命令失败')
    expect(() => readFileSync(target, 'utf8'), '文件不该被写出来').toThrow()
    const batch = log.snapshot().find((e) => e.type === 'tool/batch')
    expect(batch?.type === 'tool/batch' ? batch.skipped : undefined, '批边界如实记 skipped').toBe(1)
    // 阳性对照：失败那条命令本身照常落结果（不是被吞掉）
    const bash = results.find((e) => e.type === 'tool/result' && e.toolCallId === 'c_bash')
    expect(bash).toBeDefined()
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 屏障只由 shell 失败设立：写/编辑类失败**不连坐**后面独立的副作用', async () => {
    const dir = await tempDir()
    const fail = 并发探针工具('probe_write_fail', { readOnly: false, fail: true })
    const after = 并发探针工具('probe_after', { readOnly: false })
    const { llm } = sequencedLlm([
      { toolCalls: [调用('f', 'probe_write_fail'), 调用('a', 'probe_after')] },
      { content: '好' },
    ])
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({ prompt: '写两次', sessionId: 's1', logFile, llm, decision, tools: [fail.tool, after.tool] })
    expect(after.顺序, '写失败不该让后面的独立写入被跳过').toEqual(['probe_after'])
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().find((e) => e.type === 'tool/batch')?.type === 'tool/batch' ? (log.snapshot().find((e) => e.type === 'tool/batch') as { skipped?: number }).skipped : undefined).toBeUndefined()
    await decision.fiber.dispose()
  }, 60_000)
})
