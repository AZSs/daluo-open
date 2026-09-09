import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import {
  applySingleBudget, budgetTurn, buildPersistedStub, DEFAULT_MAX_RESULT_SIZE_CHARS,
  effectiveResultLimit, inlineElide, PREVIEW_CHARS, resultContentLength, resultPersistText,
} from '../../src/agent/tool-result-budget.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'

/** 工具结果统一预算（spec/result-budget.md，回炉0）：A 级单结果 + B 级每批聚合 + 落盘 stub + 内联 fallback。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-budget-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const bigText = (n: number): string => 'y'.repeat(n)

describe('预算辅助纯函数', () => {
  it('effectiveResultLimit：缺省全局 / Infinity 保留 / 声明更小取 min', () => {
    expect(effectiveResultLimit(undefined)).toBe(DEFAULT_MAX_RESULT_SIZE_CHARS)
    expect(effectiveResultLimit(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY)
    expect(effectiveResultLimit(20_000)).toBe(20_000)
    expect(effectiveResultLimit(1_000_000)).toBe(DEFAULT_MAX_RESULT_SIZE_CHARS)
  })

  it('resultContentLength/resultPersistText：string 按字长、object 按 JSON', () => {
    expect(resultContentLength('abc')).toBe(3)
    expect(resultContentLength({ a: 1 })).toBe(JSON.stringify({ a: 1 }).length)
    expect(resultContentLength(undefined)).toBe(0)
    expect(resultPersistText('raw')).toBe('raw')
    expect(resultPersistText({ a: 1 })).toBe('{"a":1}')
  })

  it('buildPersistedStub：含路径/预览/尺寸，确定性；预览按新行边界切', () => {
    const full = 'line1\nline2\n' + 'w'.repeat(PREVIEW_CHARS + 50)
    const stub = buildPersistedStub(full, '/tmp/r.txt')
    expect(stub).toContain('<persisted-output>')
    expect(stub).toContain('/tmp/r.txt')
    expect(stub).toContain('Preview')
    expect(buildPersistedStub(full, '/tmp/r.txt')).toBe(stub) // 确定性
    // 预览不长于 PREVIEW_CHARS
    const previewLine = stub.split('Preview (first 2000 chars):\n')[1]!.split('\n')[0]!
    expect(previewLine.length).toBeLessThanOrEqual(PREVIEW_CHARS)
  })

  it('inlineElide：有界截断 + 尾注（无文件引用）', () => {
    const elided = inlineElide(bigText(DEFAULT_MAX_RESULT_SIZE_CHARS + 5000), DEFAULT_MAX_RESULT_SIZE_CHARS)
    expect(elided.length).toBeLessThan(DEFAULT_MAX_RESULT_SIZE_CHARS + 500)
    expect(elided).toContain('输出过大')
  })
})

describe('A 级单结果预算', () => {
  it('> 限额 → 落盘文件存在 + output 变 stub（含路径）', async () => {
    const dir = await tempDir()
    const full = bigText(DEFAULT_MAX_RESULT_SIZE_CHARS + 1000)
    const { output } = await applySingleBudget(
      { toolCallId: 'call_1', toolName: 'bash', output: full },
      dir,
    )
    expect(output).toContain('<persisted-output>')
    expect(String(output)).toContain(join(dir, 'call_1.txt'))
    const fileContent = await readFile(join(dir, 'call_1.txt'), 'utf8')
    expect(fileContent).toBe(full) // 全文落盘
  })

  it('≤ 限额 → 原样不动', async () => {
    const dir = await tempDir()
    const { output } = await applySingleBudget(
      { toolCallId: 'call_1', toolName: 'bash', output: bigText(100) },
      dir,
    )
    expect(output).toBe(bigText(100))
    await expect(stat(join(dir, 'call_1.txt'))).rejects.toThrow()
  })

  it('无产物根 → 内联省略（无文件、仍把大头移出上下文）', async () => {
    const { output } = await applySingleBudget(
      { toolCallId: 'call_1', toolName: 'bash', output: bigText(DEFAULT_MAX_RESULT_SIZE_CHARS + 1000) },
      undefined,
    )
    expect(String(output)).toContain('输出过大')
    expect(String(output)).not.toContain('Full output saved to')
  })

  it('Infinity（read 例外）→ 永不落盘，原样返回', async () => {
    const dir = await tempDir()
    const { output, rawLen } = await applySingleBudget(
      { toolCallId: 'call_r', toolName: 'read_file', output: bigText(200_000), maxResultSizeChars: Number.POSITIVE_INFINITY },
      dir,
    )
    expect(output).toBe(bigText(200_000))
    expect(rawLen).toBeNull()
  })

  it('声明更小限额（grep 20k）→ 生效更小', async () => {
    const dir = await tempDir()
    const { output } = await applySingleBudget(
      { toolCallId: 'call_g', toolName: 'grep', output: bigText(30_000), maxResultSizeChars: 20_000 },
      dir,
    )
    expect(String(output)).toContain('<persisted-output>')
  })
})

describe('B 级每批聚合预算', () => {
  it('各自 < A 限额但总和超批限额 → 最大者落盘转 stub', async () => {
    const dir = await tempDir()
    // 每个 60k（< 50k？不——用各自 <50k 但求和 >200k：5 个 45k = 225k）
    const items = Array.from({ length: 5 }, (_, i) => ({
      toolCallId: `call_${i}`,
      toolName: 'bash',
      output: bigText(45_000),
    }))
    const outputs = await budgetTurn(items, dir)
    // 至少一个被落盘转 stub（否则总和 225k > 200k 无法收）
    const stubbed = outputs.filter((o) => String(o).startsWith('<persisted-output>'))
    expect(stubbed.length).toBeGreaterThanOrEqual(1)
    // 且仍有 raw 保留（未全压）
    const raw = outputs.filter((o) => !String(o).startsWith('<persisted-output>'))
    expect(raw.length).toBeGreaterThan(0)
  })

  it('总和 ≤ 批限额 → 全保留不落盘', async () => {
    const dir = await tempDir()
    const items = Array.from({ length: 3 }, (_, i) => ({
      toolCallId: `call_${i}`,
      toolName: 'bash',
      output: bigText(10_000),
    }))
    const outputs = await budgetTurn(items, dir)
    expect(outputs.every((o) => !String(o).startsWith('<persisted-output>'))).toBe(true)
  })

  it('无产物根 → 批预算退化为各结果 A 级内联（各自有界，无批落盘）', async () => {
    const items = Array.from({ length: 5 }, (_, i) => ({
      toolCallId: `call_${i}`,
      toolName: 'bash',
      output: bigText(45_000),
    }))
    const outputs = await budgetTurn(items, undefined)
    for (const o of outputs) {
      expect(String(o).length).toBeLessThan(DEFAULT_MAX_RESULT_SIZE_CHARS + 500) // 各自有界
    }
  })
})

describe('dispatch 集成（bash 超限 → 事件存 stub + 文件可续读）', () => {
  it('bash 真实超限输出 → tool/result output 是 stub + 溢出文件存在且 read_file 可读回全文', async () => {
    const dir = await tempDir()
    const resultsRoot = join(dir, 'tool-results')
    let i = 0
    const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
      { toolCalls: [{ id: 'call_big', type: 'function' as const, name: 'bash', arguments: JSON.stringify({ command: `head -c 60000 < /dev/zero | tr '\\0' 'x'` }) }] },
      { content: '输出大已截断' },
    ]
    const fetch = vi.fn(async () => {
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetch as unknown as typeof fetch)
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')

    const runner = new AgentRunner()
    await runner.run({
      prompt: '跑个长命令',
      sessionId: 's1', logFile, llm, decision,
      tools: [bashTool],
      toolResultsDir: resultsRoot,
    })

    const log = await EventLog.restore(logFile)
    const resultEvent = log.snapshot().find((e) => e.type === 'tool/result')
    expect(resultEvent).toBeDefined()
    if (resultEvent && resultEvent.type === 'tool/result') {
      const output = resultEvent.output
      expect(typeof output).toBe('string')
      expect(String(output)).toContain('<persisted-output>')
      const m = String(output).match(/saved to: ([^\n]+)/)
      expect(m).toBeTruthy()
      // 溢出文件真实落盘，内容 = 全文（模型可 read_file 续读）
      const filePath = m![1]!.trim()
      const full = await readFile(filePath, 'utf8')
      expect(full.length).toBeGreaterThan(50_000)
      // 事件存 stub（有界）→ 重放同态（再 restore 仍 stub）
      const log2 = await EventLog.restore(logFile)
      const out2 = log2.snapshot().find((e) => e.type === 'tool/result')
      expect(out2 && out2.type === 'tool/result' ? out2.output : '').toBe(output)
    }
    await decision.fiber.dispose()
  }, 20_000)
})
