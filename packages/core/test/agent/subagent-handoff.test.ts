import { describe, expect, it, beforeEach, afterEach } from 'vitest'

import {
  AsyncAgentRegistry,
  SubagentLimitError,
  asyncAgentRegistry,
  resetAsyncAgentRegistry,
  type AsyncAgentTask,
} from '../../src/agent/async-agent.ts'
import { createSubagentTool } from '../../src/agent/tools/subagent.ts'
import type { RunOutput } from '../../src/agent/run-output.ts'

/**
 * **前台子代理 → 后台交接**（`P1-b`，spec/a3-subagent.md 演进）。
 *
 * 判据：①运行中被父级中断 ⇒ **不杀子运行**，转后台继续（返回 agentId，`task_list` 可查到最终 reply）；
 * ②交接仍受后台并发上限约束（交不出去就如实中止，不假装继续）；③`subagent_stop` 对交接来的任务照样有效；
 * ④交接**不写** `subagent/report`（父 run 正在收尾，跨 run 写父日志会撞 seq）。
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** 假 deps：runSubagent 在 delay 后给出 reply；annotate 只记录（判据数事件条数）。 */
function depsOf(opts: { delayMs?: number; reply?: string; events?: Record<string, unknown>[]; signalSeen?: { value?: AbortSignal } }) {
  return {
    annotate: async (event: Record<string, unknown>) => {
      opts.events?.push(event)
    },
    subagentTools: [],
    runSubagent: async ({ signal }: { signal?: AbortSignal }): Promise<RunOutput> => {
      if (opts.signalSeen !== undefined) opts.signalSeen.value = signal
      await sleep(opts.delayMs ?? 30)
      return { reply: opts.reply ?? '子代理干完了', logFile: 'x.jsonl', sessionId: 'x' }
    },
  } as unknown as Parameters<typeof createSubagentTool>[0]
}

function idFrom(输出: string): string {
  const m = /task=subagent:([^\s）)]+)/.exec(输出)
  return m?.[1] ?? ''
}

beforeEach(() => resetAsyncAgentRegistry())
afterEach(() => resetAsyncAgentRegistry())

describe('AsyncAgentRegistry.adoptInFlight（接管在飞的 run）', () => {
  it('★ 登记 → 完成 ⇒ task_list 的列表里能读到最终 reply', async () => {
    const reg = new AsyncAgentRegistry(2)
    const controller = new AbortController()
    let resolve!: (r: { status: 'completed'; reply: string }) => void
    reg.adoptInFlight({
      agentId: 'handoff-1',
      logFile: 'x.jsonl',
      controller,
      run: new Promise((r) => { resolve = r }),
      label: '演示',
    })
    expect(reg.get('handoff-1')?.status).toBe('running')
    expect(reg.get('handoff-1')?.label).toBe('演示')
    expect(reg.runningCount()).toBe(1)
    resolve({ status: 'completed', reply: '最终结果' })
    await sleep(5)
    const task = reg.get('handoff-1') as AsyncAgentTask
    expect(task.status).toBe('completed')
    expect(task.reply).toBe('最终结果')
    expect(task.finishedAt).toBeDefined()
  })

  it('★ stop 对交接来的任务照样有效（controller.abort + 状态 stopped，不被完成回调覆盖）', async () => {
    const reg = new AsyncAgentRegistry(2)
    const controller = new AbortController()
    let resolve!: (r: { status: 'completed'; reply: string }) => void
    reg.adoptInFlight({ agentId: 'handoff-2', logFile: 'x.jsonl', controller, run: new Promise((r) => { resolve = r }) })
    expect(reg.stop('handoff-2').stopped).toBe(true)
    expect(controller.signal.aborted).toBe(true)
    resolve({ status: 'completed', reply: '迟到的结果' })
    await sleep(5)
    expect(reg.get('handoff-2')?.status, '被停掉的任务不该被完成回调改回 completed').toBe('stopped')
  })

  it('★ 交接不是并发上限的后门：满了就抛 SubagentLimitError', async () => {
    const reg = new AsyncAgentRegistry(1)
    reg.spawn(async () => {
      await sleep(50)
      return { status: 'completed' as const, reply: '占位' }
    }, '占位任务')
    expect(() =>
      reg.adoptInFlight({ agentId: 'x', logFile: 'x.jsonl', controller: new AbortController(), run: new Promise(() => {}) }),
    ).toThrow(SubagentLimitError)
  })

  it('agentId 重复 ⇒ 抛（不覆盖已有任务）', () => {
    const reg = new AsyncAgentRegistry(2)
    reg.adoptInFlight({ agentId: 'dup', logFile: 'x.jsonl', controller: new AbortController(), run: new Promise(() => {}) })
    expect(() =>
      reg.adoptInFlight({ agentId: 'dup', logFile: 'y.jsonl', controller: new AbortController(), run: new Promise(() => {}) }),
    ).toThrow(/已在任务表/)
  })
})

describe('前台子代理中断 ⇒ 转后台（工具路径）', () => {
  it('★ 运行中被中断：返回 agentId + 「已转后台」；子运行**没有被 abort**；不写 subagent/report', async () => {
    const events: Record<string, unknown>[] = []
    const signalSeen: { value?: AbortSignal } = {}
    const tool = createSubagentTool(depsOf({ delayMs: 40, reply: '后台最终回复', events, signalSeen }))
    const controller = new AbortController()

    const p = tool.run({ task: '长任务' }, controller.signal)
    controller.abort() // 父级中断（用户 Ctrl-C）
    const r = await p

    expect(r.kind).toBe('success')
    const 输出 = String(r.kind === 'success' ? r.output : '')
    expect(输出).toContain('转后台')
    const id = idFrom(输出)
    expect(id, '返回里要带 agentId（后续 task_list 查它）').not.toBe('')
    // **不杀子运行**：子代理看到的信号没有被 abort（交接后由 registry 的 stop 管）
    expect(signalSeen.value?.aborted, '交接不该 abort 子运行').toBe(false)

    await sleep(60)
    const task = asyncAgentRegistry().get(id)
    expect(task?.status).toBe('completed')
    expect(task?.reply).toContain('后台最终回复')
    // 交接路径不写 report（父 run 正在收尾；跨 run 写父日志会撞 seq）——只有 start
    expect(events.map((e) => e.type)).toEqual(['subagent/start'])
  })

  it('★ 交不出去（后台并发已满）⇒ 真中止并如实说「无法转后台」（不假装继续）', async () => {
    const 旧 = process.env.DALUO_MAX_CONCURRENT_SUBAGENTS
    process.env.DALUO_MAX_CONCURRENT_SUBAGENTS = '1'
    resetAsyncAgentRegistry()
    try {
      const reg = asyncAgentRegistry()
      // 占满唯一槽位（永不完成，直到测试结束）
      reg.spawn(() => new Promise(() => {}), '占位')
      const tool = createSubagentTool(depsOf({ delayMs: 50 }))
      const controller = new AbortController()
      const p = tool.run({ task: '长任务' }, controller.signal)
      controller.abort()
      const r = await p
      expect(r.kind).toBe('error')
      expect(String(r.kind === 'error' ? r.message : '')).toContain('无法转后台')
      expect(String(r.kind === 'error' ? r.message : '')).toContain('子代理并发上限')
    } finally {
      if (旧 === undefined) delete process.env.DALUO_MAX_CONCURRENT_SUBAGENTS
      else process.env.DALUO_MAX_CONCURRENT_SUBAGENTS = 旧
      resetAsyncAgentRegistry()
    }
  })

  it('对照：没有中断 ⇒ 行为不变（同步返回 reply，写 subagent/report）', async () => {
    const events: Record<string, unknown>[] = []
    const tool = createSubagentTool(depsOf({ delayMs: 5, reply: '同步结果', events }))
    const r = await tool.run({ task: '短任务' })
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toContain('同步结果')
    expect(events.map((e) => e.type)).toEqual(['subagent/start', 'subagent/report'])
  })
})
