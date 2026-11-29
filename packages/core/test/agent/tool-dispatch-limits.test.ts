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
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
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

describe('外层取消 ≠ 工具超时（`P1-18`）', () => {
  it('★ 外层先取消（工具不响应 signal）→ 取消那一刻就以「中断」结算，不等满工具自己的超时', async () => {
    const hanging: Tool = {
      name: 'hang',
      readOnly: false,
      description: 'never resolves, ignores abort',
      parameters: { type: 'object', properties: {}, required: [] },
      timeoutMs: 3000,
      run() { return new Promise(() => {}) }, // 不响应 signal（fs/promises、FIFO 那类）
    }
    const ctrl = new AbortController()
    setTimeout(() => ctrl.abort('用户停止'), 30)
    const t0 = Date.now()
    const out = await executeCall(
      new Context(), registryOf(hanging), { toolCallId: 'c1', toolName: 'hang', input: {} },
      new Set(), new Map(), undefined, false, ctrl.signal,
    )
    const text = JSON.stringify(out.output)
    expect(Date.now() - t0, '取证：修复前要等满 3000ms 才返回').toBeLessThan(1000)
    expect(text).toMatch(/被中断/)
    expect(text, '归因不能说成工具自己超时——模型据此的动作完全不同').not.toMatch(/执行超时/)
  }, 20_000)

  it('进 dispatch 时 signal 已取消 → 工具一次都不跑（不留白跑）', async () => {
    let ran = 0
    const tool: Tool = {
      name: 't',
      readOnly: false,
      description: 'd',
      parameters: { type: 'object', properties: {}, required: [] },
      timeoutMs: 1000,
      async run() { ran += 1; return { kind: 'success', output: 'x' } },
    }
    const ctrl = new AbortController()
    ctrl.abort('已取消')
    const out = await executeCall(
      new Context(), registryOf(tool), { toolCallId: 'c1', toolName: 't', input: {} },
      new Set(), new Map(), undefined, false, ctrl.signal,
    )
    expect(ran).toBe(0)
    expect(JSON.stringify(out.output)).toMatch(/未执行/)
  })

  it('同一 signal 上连续 15 次调用 → 每次加的 abort 监听都被摘掉（不留悬挂 listener）', async () => {
    const fast: Tool = {
      name: 'fast',
      readOnly: false,
      description: 'fast',
      parameters: { type: 'object', properties: {}, required: [] },
      timeoutMs: 1000,
      async run() { return { kind: 'success', output: 'ok' } },
    }
    const ctrl = new AbortController()
    // AbortSignal **不**发 MaxListenersExceededWarning（实测），只能自己数 add/remove。
    const adds: unknown[] = []
    const removes: unknown[] = []
    const 原加 = ctrl.signal.addEventListener.bind(ctrl.signal)
    const 原删 = ctrl.signal.removeEventListener.bind(ctrl.signal)
    ctrl.signal.addEventListener = ((...args: never[]) => {
      if (args[0] === 'abort') adds.push(args[1])
      原加(...(args as unknown as Parameters<typeof 原加>))
    }) as typeof ctrl.signal.addEventListener
    ctrl.signal.removeEventListener = ((...args: never[]) => {
      if (args[0] === 'abort') removes.push(args[1])
      原删(...(args as unknown as Parameters<typeof 原删>))
    }) as typeof ctrl.signal.removeEventListener
    for (let i = 0; i < 15; i++) {
      await executeCall(
        new Context(), registryOf(fast), { toolCallId: `c${i}`, toolName: 'fast', input: {} },
        new Set(), new Map(), undefined, false, ctrl.signal,
      )
    }
    expect(adds.length, '每次调用两个：abort 转发 + 外层取消结算').toBe(30)
    expect(removes.length, '加的每一个都要在 finally 里摘掉').toBe(adds.length)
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

  /**
   * `P1-60` 的「显式 drain」—— **实测不需要**（2026-10-21），这条判据钉住那条结论。
   *
   * 原本的担心：`mapWithConcurrency` 用 `Promise.all(workers)`，某个 worker 抛错时其余 worker
   * 仍在飞，它们的拒绝会不会变成 unhandled rejection（Node 默认策略会崩进程）？
   *
   * **不会**。`Promise.all` 给**每一个**传入的 promise 都附加了处理器，第一个 reject 之后
   * 其余 promise 的拒绝仍被它接住（只是不再影响结果）。所以这里没有崩溃风险，
   * 只有「其余错误被静默丢弃」的信息损失 —— 而 `executeCall` 把工具错误转成 error result
   * 落日志（不抛），实践中「多个 worker 同时抛」根本走不到。
   *
   * 判据写成**阳性对照**：确实发生多个 worker 抛错时，进程级不出现 unhandled rejection。
   * 将来若有人把 `Promise.all` 换成 `Promise.race` 或手工 `.then`，这条会红。
   */
  it('★ 多个 worker 同时抛错时不会产生 unhandled rejection（P1-60 实测不需要 drain）', async () => {
    const 逃逸: unknown[] = []
    const 监听 = (e: unknown): void => { 逃逸.push(e) }
    process.on('unhandledRejection', 监听)
    try {
      await expect(mapWithConcurrency([1, 2, 3, 4], 4, async (n) => {
        await sleep(n === 1 ? 5 : 15)
        throw new Error(`boom-${n}`)
      })).rejects.toThrow(/boom-/)
      await sleep(120) // 给 unhandled 事件一个真正触发的窗口（只等一次 tick 抓不到）
    } finally {
      process.off('unhandledRejection', 监听)
    }
    expect(逃逸, '多个 worker 抛错不该逃到进程级').toEqual([])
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
      // `P1-a` 起副作用按序串行 ⇒ 测「并发上限」必须用**只读**工具（否则峰值恒 1，闸测不到了）
      readOnly: true,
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

/**
 * ② 统一兜底（`tool.ts:3`）：**任何**工具的 `run` 抛错都必须在 dispatch 出口变成 error 结果。
 *
 * 收口点在 `tool-deadline.ts` 的 `安全run`（所有 `tool.run` 的唯一调用处，含 REPL 内层调用），
 * 这条判据从**真实 dispatch 入口** `executeCall` 打上去，防「兜底只写在单测里、没接进链路」。
 */
describe('工具抛错（②：dispatch 出口是 error 结果，不是崩溃）', () => {
  it('★ run 抛错 ⇒ executeCall 正常 resolve，output 带 tool 名与原始消息', async () => {
    const boom: Tool = {
      name: 'boom-tool',
      readOnly: false,
      description: 'run 必抛',
      parameters: { type: 'object', properties: {}, required: [] },
      run: async () => {
        throw new Error('内部炸了')
      },
    }
    const decision = new Context()
    const out = await executeCall(
      decision,
      registryOf(boom),
      { toolCallId: 'c-boom', toolName: 'boom-tool', input: {} },
      new Set(),
      new Map(),
    )
    expect(out.output).toMatchObject({ error: expect.stringContaining('boom-tool') })
    expect(JSON.stringify(out.output)).toContain('内部炸了')
  })
})
