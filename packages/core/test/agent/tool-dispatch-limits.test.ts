import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { executeCall, mapWithConcurrency, DEFAULT_MAX_PARALLEL_TOOLS } from '../../src/agent/tool-dispatch.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * 工具执行侧的资源闸（spec/tool-registry.md「演进：timeoutMs 接线」+ spec/parallel-tools.md「演进：批并发上限」）。
 *
 * 依据（有复现）：fs 类工具链上**没有任何超时**——`read_file` 走 `fs/promises.readFile`（不认 AbortSignal），
 * 读到 FIFO 即永久挂住整个 run（探针见 spec/compat-guards.md §3）；批并发 v1 无上限，
 * 模型一次吐 N 个调用就真起 N 个（claudecode/dsh 都设 10）。
 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-dispatch-limits-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function registryOf(...tools: Tool[]): ToolRegistry {
  const r = new ToolRegistry()
  for (const t of tools) r.register(t)
  return r
}

describe.skipIf(process.platform === 'win32')('★ 真工具 + 真 FIFO：文件门快速拒（不挂住、不靠超时兜底）', () => {
  it('read_file 读到 FIFO → 秒级 error result（此前永久挂住整轮；加了超时后也要等 30s 才报错）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-fifo-'))
    dirs.push(dir)
    const fifo = join(dir, 'pipe1')
    const { execFile } = await import('node:child_process')
    await new Promise<void>((resolve, reject) => {
      execFile('mkfifo', [fifo], (err) => (err ? reject(err) : resolve()))
    })
    const decision = new Context()
    const t0 = Date.now()
    const out = await executeCall(
      decision, registryOf(readFileTool), { toolCallId: 'c1', toolName: 'read_file', input: { path: fifo } },
      new Set(), new Map(),
    )
    const elapsed = Date.now() - t0
    expect(JSON.stringify(out.output)).toMatch(/普通文件/)
    expect(elapsed).toBeLessThan(2000) // 秒级拒绝（不是 30s 超时，更不是永久挂住）
  }, 30_000)
})

describe('per-tool 超时（executeCall 的 dispatch 级 deadline）', () => {
  it('★ 声明 timeoutMs 的工具不返回（模拟 FIFO 阻塞）→ 到点返回 error result，不挂住 run', async () => {
    let sawAbort = false
    const hanging: Tool = {
      name: 'hang',
      readOnly: false,
      description: 'never resolves',
      parameters: { type: 'object', properties: {}, required: [] },
      timeoutMs: 50,
      run(_input, signal) {
        signal?.addEventListener('abort', () => { sawAbort = true }, { once: true })
        return new Promise(() => {}) // 永不 settle（fs 特殊文件那类）
      },
    }
    const decision = new Context()
    const t0 = Date.now()
    const out = await executeCall(
      decision, registryOf(hanging), { toolCallId: 'c1', toolName: 'hang', input: {} }, new Set(), new Map(),
    )
    const elapsed = Date.now() - t0
    expect(JSON.stringify(out.output)).toMatch(/超时/)
    expect(elapsed).toBeLessThan(2000) // 真的到点返回了（不是等它）
    expect(sawAbort).toBe(true) // 同时把 abort 传给了工具（响应的工具能被真停）
  })

  it('声明 timeoutMs 但工具很快返回 → 正常成功（不误伤）', async () => {
    const fast: Tool = {
      name: 'fast',
      readOnly: false,
      description: 'fast',
      parameters: { type: 'object', properties: {}, required: [] },
      timeoutMs: 1000,
      async run() { return { kind: 'success', output: 'done' } },
    }
    const decision = new Context()
    const out = await executeCall(
      decision, registryOf(fast), { toolCallId: 'c1', toolName: 'fast', input: {} }, new Set(), new Map(),
    )
    expect(out.output).toBe('done')
  })

  it('未声明 timeoutMs 的工具 → 行为与接线前一致（慢工具照常跑完）', async () => {
    const slow: Tool = {
      name: 'slow',
      readOnly: false,
      description: 'slow',
      parameters: { type: 'object', properties: {}, required: [] },
      async run() { await sleep(60); return { kind: 'success', output: 'slow-ok' } },
    }
    const decision = new Context()
    const out = await executeCall(
      decision, registryOf(slow), { toolCallId: 'c1', toolName: 'slow', input: {} }, new Set(), new Map(),
    )
    expect(out.output).toBe('slow-ok')
  })
})

describe('mapWithConcurrency（有界并发 + 保序）', () => {
  it('保序：结果按输入下标回填（乱序完成也不乱序）', async () => {
    const out = await mapWithConcurrency([30, 5, 20, 1], 2, async (ms, i) => { await sleep(ms); return i })
    expect(out).toEqual([0, 1, 2, 3])
  })

  it('★ 上限生效：同时在飞的数量 ≤ limit', async () => {
    let inFlight = 0
    let peak = 0
    await mapWithConcurrency(Array.from({ length: 8 }, (_, i) => i), 3, async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await sleep(15)
      inFlight -= 1
      return 0
    })
    expect(peak).toBe(3)
  })

  it('limit > 长度 / 空集 不炸', async () => {
    expect(await mapWithConcurrency([1, 2], 10, async (x) => x * 2)).toEqual([2, 4])
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([])
  })

  it('非法 limit → fail loud', async () => {
    await expect(mapWithConcurrency([1], 0, async (x) => x)).rejects.toThrow(/limit/)
    await expect(mapWithConcurrency([1], 1.5, async (x) => x)).rejects.toThrow(/limit/)
  })
})

describe('tool-dispatch 批并发上限（真实 runner 路径）', () => {
  it('★ 一批 12 个调用 → 并发峰值 ≤ 默认上限 10（无上限则为 12）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let inFlight = 0
    let peak = 0
    const slowStub: Tool = {
      name: 'slow_stub',
      readOnly: false,
      description: 'tracks concurrency',
      parameters: { type: 'object', properties: { i: { type: 'number' } }, required: [] },
      async run() {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await sleep(20)
        inFlight -= 1
        return { kind: 'success', output: 'ok' }
      },
    }
    const calls = Array.from({ length: 12 }, (_, i) => ({
      id: `c${i}`, type: 'function', function: { name: 'slow_stub', arguments: JSON.stringify({ i }) },
    }))
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      return n === 1
        ? new Response(JSON.stringify({
            choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: '批量', tool_calls: calls } }],
          }), { status: 200 })
        : new Response(JSON.stringify({
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '完了' } }],
          }), { status: 200 })
    }) as unknown as typeof fetch
    const result = await new AgentRunner().run({
      prompt: '批量调',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [slowStub],
    })
    expect(result.reply).toContain('完了') // 非只读工具动过手 → 完成契约另补提示，故只断言包含
    // 用**字面量**断言（不用被测常量自指——否则改常量时用例跟着松，闸就白设了）
    expect(DEFAULT_MAX_PARALLEL_TOOLS).toBe(10)
    expect(peak).toBeLessThanOrEqual(10)
    expect(peak).toBeGreaterThan(1) // 仍是真的并行（上限不是串行化）
    // 保序：12 条 tool/result 按 calls 顺序落盘
    const log = await EventLog.restore(logFile)
    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(results).toHaveLength(12)
    await decision.fiber.dispose()
  }, 60_000)
})
