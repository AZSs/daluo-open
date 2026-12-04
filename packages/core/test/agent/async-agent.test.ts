import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AsyncAgentRegistry,
  SubagentLimitError,
  DEFAULT_MAX_CONCURRENT_SUBAGENTS,
  MAX_CONCURRENT_SUBAGENTS_ENV,
  asyncAgentRegistry,
  resetAsyncAgentRegistry,
} from '../../src/agent/async-agent.ts'

/** 异步 subagent registry（spec/async-subagent.md）：spawn 异步 + 状态/结果 + stop；进程内运行态豁免。 */

beforeEach(() => resetAsyncAgentRegistry())
afterEach(() => resetAsyncAgentRegistry())

describe('AsyncAgentRegistry（进程内运行态）', () => {
  it('spawn 异步返回 agentId；完成后 status=completed + reply', async () => {
    const reg = asyncAgentRegistry()
    const { agentId } = reg.spawn(async () => ({ status: 'completed', reply: 'done' }))
    expect(agentId).toBe('agent-1')
    expect(reg.get(agentId)!.status).toBe('running') // spawn 后立即 running
    await new Promise((r) => setTimeout(r, 20))
    expect(reg.get(agentId)!.status).toBe('completed')
    expect(reg.get(agentId)!.reply).toBe('done')
  })

  it('run 抛错 → failed + reply（错误摘要）', async () => {
    const reg = asyncAgentRegistry()
    const { agentId } = reg.spawn(async () => {
      throw new Error('boom')
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(reg.get(agentId)!.status).toBe('failed')
    expect(reg.get(agentId)!.reply).toBe('boom')
  })

  it('stop 运行中 → stopped', () => {
    const reg = asyncAgentRegistry()
    const { agentId } = reg.spawn(async () => ({ status: 'completed', reply: 'x' }))
    expect(reg.stop(agentId).stopped).toBe(true)
    expect(reg.get(agentId)!.status).toBe('stopped')
  })

  it('stop 触发 AbortSignal（真 abort，打断子代理 LLM 调用）', async () => {
    const reg = asyncAgentRegistry()
    let receivedSignal: AbortSignal | undefined
    const { agentId } = reg.spawn(async (signal) => {
      receivedSignal = signal
      return await new Promise(() => {}) // 永不 resolve（模拟长任务子代理）
    })
    await new Promise((r) => setTimeout(r, 10)) // 等 run 执行、receivedSignal 赋值
    expect(receivedSignal?.aborted).toBe(false)
    reg.stop(agentId)
    expect(receivedSignal?.aborted).toBe(true) // stop 真 abort
    expect(reg.get(agentId)!.status).toBe('stopped')
  })

  it('stop 后子代理完成 → status 保持 stopped（完成回调不覆盖）', async () => {
    const reg = asyncAgentRegistry()
    let resolveRun!: (v: { status: 'completed' | 'failed'; reply: string }) => void
    const { agentId } = reg.spawn(() => new Promise((res) => { resolveRun = res }))
    expect(reg.stop(agentId).stopped).toBe(true)
    expect(reg.get(agentId)!.status).toBe('stopped')
    resolveRun({ status: 'completed', reply: 'x' }) // stop 后子代理才完成
    await new Promise((r) => setTimeout(r, 10))
    expect(reg.get(agentId)!.status).toBe('stopped') // 不被完成回调覆盖
    expect(reg.get(agentId)!.reply).toBeUndefined()
  })

  it('★ abort 抛错 ⇒ 不许先把状态改成 stopped（2026-12-04 审计 `session-runtime.md`）', () => {
    const reg = asyncAgentRegistry()
    // `adoptInFlight` 吃**注入的** controller —— 正好拿来造一个 abort 会抛的（abort 监听器里抛就会这样）
    const 坏 = {
      signal: new AbortController().signal,
      abort: () => {
        throw new Error('注入：abort 监听器抛错')
      },
    } as unknown as AbortController
    reg.adoptInFlight({ agentId: 'bad-1', logFile: '/tmp/bad-1.jsonl', controller: 坏, run: new Promise(() => {}) })
    // 改前：状态先被写成 stopped，再 abort 抛出来 ⇒ 任务其实还在跑，却已经「不是 running 了」
    // （`prune` 会把它连同 controller/inbox 一起删掉，而它仍在烧 LLM 调用）
    expect(() => reg.stop('bad-1')).not.toThrow()
    expect(reg.get('bad-1')!.status, 'abort 没成功就不许声称停了').toBe('running')
  })

  it('不存在 agentId → undefined；stop 不存在 → stopped:false', () => {
    const reg = asyncAgentRegistry()
    expect(reg.get('agent-999')).toBeUndefined()
    expect(reg.stop('agent-999').stopped).toBe(false)
  })

  it('agentId 递增唯一 + 可注入自定义 id（关联事件溯源）', () => {
    const reg = asyncAgentRegistry()
    expect(reg.spawn(async () => ({ status: 'completed', reply: 'a' })).agentId).toBe('agent-1')
    expect(reg.spawn(async () => ({ status: 'completed', reply: 'b' }), 'custom-id').agentId).toBe('custom-id')
    expect(reg.get('custom-id')?.status).toBe('running')
  })
})

/**
 * 并发上限与槽位规则（`G5-04`；上游口径 claudecode：默认同会话 20 个并发、
 * `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` 可改、超限报「Concurrent subagent limit reached」，
 * 且 `/subtask` fork **占槽但不被限**、resume 已完成**不检查上限**——
 * 见 `.scratch/agent-gap-research/C-competitors.md:51,918`）。
 *
 * 本仓的对等物（逐条对号，不照抄）：①只有**后台**子代理走这个 registry（前台是内联跑），
 * 所以上限天然只约束「模型一次起一堆后台子代理」；②「resume 不检查上限」在本仓 = **终态释放槽位**
 * （daluo 还没有 resume 子代理那一路，见 `TODO.md` 的 `G5-06`）。
 */
describe('★ 并发上限与槽位规则（G5-04）', () => {
  /** 永不 settle 的 run（保持 running → 占槽）。 */
  const never = (): Promise<{ status: 'completed'; reply: string }> => new Promise(() => {})
  const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms))

  function withEnv(value: string | undefined, body: () => void): void {
    const 旧 = process.env[MAX_CONCURRENT_SUBAGENTS_ENV]
    if (value === undefined) delete process.env[MAX_CONCURRENT_SUBAGENTS_ENV]
    else process.env[MAX_CONCURRENT_SUBAGENTS_ENV] = value
    try {
      body()
    } finally {
      if (旧 === undefined) delete process.env[MAX_CONCURRENT_SUBAGENTS_ENV]
      else process.env[MAX_CONCURRENT_SUBAGENTS_ENV] = 旧
    }
  }

  it('★ 默认上限 20：起满 20 个 running 后，第 21 个抛 SubagentLimitError（具名 + 可行动文案）', () => {
    withEnv(undefined, () => {
      const reg = new AsyncAgentRegistry()
      expect(reg.maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT_SUBAGENTS)
      for (let i = 0; i < DEFAULT_MAX_CONCURRENT_SUBAGENTS; i += 1) reg.spawn(never)
      expect(reg.runningCount()).toBe(DEFAULT_MAX_CONCURRENT_SUBAGENTS)
      expect(() => reg.spawn(never)).toThrow(SubagentLimitError)
      // 文案要能照着做：点名上限 + 两条自救路（停掉不再需要的 / 等完成）
      let msg = ''
      try {
        reg.spawn(never)
      } catch (e) {
        msg = (e as Error).message
      }
      expect(msg).toContain('20')
      expect(msg).toContain('subagent_stop')
      expect(msg).toContain('task_list')
    })
  })

  it('上限可注入（构造参数）；非法值 fail loud（不静默回落默认）', () => {
    expect(new AsyncAgentRegistry(3).maxConcurrent).toBe(3)
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => new AsyncAgentRegistry(bad), String(bad)).toThrow()
    }
  })

  it('★ env 可配；非数字值 fail loud；空串/未设 = 用默认（这条口径写在 spec 里，不是静默回落）', () => {
    withEnv('2', () => expect(new AsyncAgentRegistry().maxConcurrent).toBe(2))
    for (const bad of ['abc', '0', '-3', '2.5']) {
      withEnv(bad, () => expect(() => new AsyncAgentRegistry(), bad).toThrow())
    }
    withEnv('', () => expect(new AsyncAgentRegistry().maxConcurrent).toBe(DEFAULT_MAX_CONCURRENT_SUBAGENTS))
  })

  it('★ 终态**释放槽位**（上游「resume 已完成不检查上限」在本仓的对等物）', async () => {
    const reg = new AsyncAgentRegistry(1)
    reg.spawn(async () => ({ status: 'completed', reply: 'x' }))
    expect(() => reg.spawn(never)).toThrow(SubagentLimitError) // 占满
    await tick() // 完成 → 释放
    expect(reg.runningCount()).toBe(0)
    expect(() => reg.spawn(never)).not.toThrow()
  })

  it('stop 也释放槽位（停了就不该继续占）', async () => {
    const reg = new AsyncAgentRegistry(1)
    const { agentId } = reg.spawn(never)
    expect(() => reg.spawn(never)).toThrow(SubagentLimitError)
    expect(reg.stop(agentId).stopped).toBe(true)
    await tick(0)
    expect(reg.runningCount()).toBe(0)
    expect(() => reg.spawn(never)).not.toThrow()
  })

  it('★ 文案只有一处来源：capacityError() 与 spawn 抛出的是同一条', () => {
    const reg = new AsyncAgentRegistry(1)
    reg.spawn(never)
    const fromCapacity = reg.capacityError()
    expect(fromCapacity).toBeInstanceOf(SubagentLimitError)
    let thrown: unknown
    try {
      reg.spawn(never)
    } catch (e) {
      thrown = e
    }
    expect((thrown as Error).message).toBe(fromCapacity!.message)
    expect(reg.capacityError(), '抛过之后仍在满位（那次 spawn 没放进去）').toBeInstanceOf(SubagentLimitError)
    expect(new AsyncAgentRegistry(1).capacityError(), '有空位时没有错误').toBeUndefined()
  })
})

/** issue #65：异步子代理 registry 的 tasks/controllers/inbox 永不回收（长驻进程只增不减，与后台任务 registry 不对称）。 */
describe('clearFinished 回收终态子代理（issue #65）', () => {
  it('★ 终态条目清理；运行中的不受影响', async () => {
    const reg = asyncAgentRegistry()
    const ids: string[] = []
    for (let i = 0; i < 10; i += 1) {
      const { agentId } = reg.spawn(async () => ({ status: 'completed' as const, reply: 'ok' }), `done-${i}`)
      ids.push(agentId)
    }
    // 一个永不结束的（运行中）
    const { agentId: 活 } = reg.spawn(async () => new Promise(() => {}), 'still-running')
    await reg.waitFor(ids, 5_000)
    expect(ids.every((id) => reg.get(id)?.status === 'completed')).toBe(true)

    const 清 = reg.clearFinished()
    expect(清, '10 个终态条目被清').toBe(10)
    for (const id of ids) expect(reg.get(id), `${id} 该被清掉`).toBeUndefined()
    expect(reg.get(活), '运行中的不许删').toBeDefined()
  })
})
