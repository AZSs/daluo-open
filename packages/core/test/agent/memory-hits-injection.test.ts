import { describe, expect, it, vi } from 'vitest'

import { memoryContextParts } from '../../src/agent/memory-context-parts.ts'
import { buildAutoRecall } from '../../src/agent/auto-recall-input.ts'
import type { RecalledFact } from '../../src/agent/context-block.ts'

/**
 * **命中记账接进自动注入面**（`P1-g`，spec/a4-memory.md 演进「命中与时效」）。
 *
 * 判据：①只有**真正注入**的 fresh 条目才记账（跨轮去重后不重复计数）；②记账是遥测——
 * 实现抛错也不能让注入失败；③装配闭包（`buildAutoRecall`）把 store 的 `recordHits` 接上、
 * 且吞掉异步失败。
 */

const fact = (key: string): RecalledFact => ({ key, content: `正文 ${key}`, seq: 1, ts: '2026-11-01T00:00:00.000Z' } as RecalledFact)
const 消息 = [{ role: 'user' as const, content: '部署要怎么做' }]

describe('memoryContextParts × recordMemoryHits', () => {
  it('★ 注入即记账（只记 fresh 的 key）；第二轮去重后不再重复记', () => {
    const 记 = vi.fn()
    const memorySession = { injected: new Set<string>(), used: 0 }
    const ctx = {
      autoRecall: () => [fact('a'), fact('b')],
      autoRecallLimit: 5,
      memorySession,
      recordMemoryHits: 记,
    }
    const parts = memoryContextParts(ctx, 消息)
    expect(parts.some((p) => p.kind === 'memory')).toBe(true)
    expect(记, '两条都真注入了').toHaveBeenCalledWith(['a', 'b'])
    // 第二轮：同一批 key 已注入过 ⇒ 不注入、也不再记账
    memoryContextParts(ctx, 消息)
    expect(记).toHaveBeenCalledTimes(1)
    // 新 key 才算新鲜命中
    const ctx2 = { ...ctx, autoRecall: () => [fact('a'), fact('c')] }
    memoryContextParts(ctx2, 消息)
    expect(记).toHaveBeenLastCalledWith(['c'])
  })

  it('★ 记账实现抛错 ⇒ 注入照常（遥测 vs 真相的边界）', () => {
    const ctx = {
      autoRecall: () => [fact('a')],
      autoRecallLimit: 5,
      memorySession: { injected: new Set<string>(), used: 0 },
      recordMemoryHits: () => {
        throw new Error('记账炸了')
      },
    }
    expect(() => memoryContextParts(ctx, 消息)).not.toThrow()
    expect(memoryContextParts(ctx, 消息).some((p) => p.kind === 'memory' || p.kind === 'memory-index')).toBeDefined()
  })
})

describe('buildAutoRecall：把 store.recordHits 接进 ctx（吞掉异步失败）', () => {
  it('★ 有 recordHits 才暴露 recordMemoryHits；调用会转发 keys', async () => {
    const 记 = vi.fn(async () => undefined)
    const wiring = buildAutoRecall({ store: { recallRanked: () => [fact('k')], recordHits: 记 }, limit: 3 } as never, undefined)!
    expect(wiring.recordMemoryHits).toBeDefined()
    wiring.recordMemoryHits!(['k'])
    await Promise.resolve()
    await Promise.resolve()
    expect(记).toHaveBeenCalledWith(['k'])
  })

  it('★ store 没有 recordHits ⇒ 不暴露（旧装配零回归）', () => {
    const wiring = buildAutoRecall({ store: { recallRanked: () => [] } } as never, undefined)!
    expect(wiring.recordMemoryHits).toBeUndefined()
  })

  it('★ recordHits 抛错（同步或异步）⇒ 不外抛', async () => {
    const sync = buildAutoRecall({
      store: { recallRanked: () => [], recordHits: () => { throw new Error('sync boom') } },
    } as never, undefined)!
    expect(() => sync.recordMemoryHits!(['k'])).not.toThrow()
    const asyncFn = buildAutoRecall({
      store: { recallRanked: () => [], recordHits: async () => { throw new Error('async boom') } },
    } as never, undefined)!
    expect(() => asyncFn.recordMemoryHits!(['k'])).not.toThrow()
    await Promise.resolve()
  })
})
