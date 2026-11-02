import { describe, expect, it } from 'vitest'

import { createSessionSearch, failureTextOf } from '../../src/search/client.ts'
import { SEARCH_DEBOUNCE_MS, SEARCH_LOADING_TEXT, skippedNote, NO_USABLE_HITS_TEXT } from '../../src/search/texts.ts'
import type { SearchHit } from '../../src/search/types.ts'
import { SEARCH_IDLE, type SearchState } from '../../src/search/view.ts'
import type { TimerLike } from '../../src/watch/timers.ts'

/**
 * 取数状态机判据（假时钟 + 假 fetch，不跟真实 setTimeout/网络赛跑）：
 * - 旧页 `scheduleSearch` = 250ms 尾随去抖（`page.js:1267-1270`）：窗口内只发**最后一次**查询；
 * - 空查询不发请求（服务端对空 q 回 400，`server.ts:1520`）——省一次必然失败的请求；
 * - 非 200 / 网络失败 / 回包认不出 ⇒ **失败态**，绝不当「没有命中」；
 * - `skipped` 计数保留给呈现层如实提示（`page.js:1261`）。
 */
const hitA: SearchHit = { file: 's-1.jsonl', seq: 3, role: 'user', snippet: '…a…' }
const hitB: SearchHit = { file: 's-2.jsonl', seq: 9, role: 'assistant', snippet: '…b…' }

interface Deferred {
  query: string
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

function fakeClock(): {
  timer: TimerLike
  delays: number[]
  pending: () => number
  fireNext: () => boolean
} {
  let nextId = 0
  const timers = new Map<number, () => void>()
  const delays: number[] = []
  return {
    delays,
    timer: {
      set(callback: () => void, ms: number): unknown {
        nextId += 1
        delays.push(ms)
        timers.set(nextId, callback)
        return nextId
      },
      clear(handle: unknown): void {
        timers.delete(handle as number)
      },
    },
    pending: () => timers.size,
    fireNext(): boolean {
      const first = timers.entries().next()
      if (first.done === true) return false
      const [id, callback] = first.value
      timers.delete(id)
      callback()
      return true
    },
  }
}

/** 微任务冲洗：`run()` 是 async（await request 后回调），两三轮足够。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

function harness(): {
  clock: ReturnType<typeof fakeClock>
  calls: string[]
  pending: Deferred[]
  states: SearchState[]
  last: () => SearchState
  controller: ReturnType<typeof createSessionSearch>
} {
  const clock = fakeClock()
  const calls: string[] = []
  const pending: Deferred[] = []
  const states: SearchState[] = []
  const controller = createSessionSearch({
    timer: clock.timer,
    request: (query) => {
      calls.push(query)
      return new Promise<unknown>((resolve, reject) => {
        pending.push({ query, resolve, reject })
      })
    },
    onState: (state) => {
      states.push(state)
    },
  })
  return {
    clock,
    calls,
    pending,
    states,
    last: () => states[states.length - 1] ?? SEARCH_IDLE,
    controller,
  }
}

describe('createSessionSearch', () => {
  it('空查询不请求：立刻回 idle，窗口一个都不开', () => {
    const h = harness()
    h.controller.update('   ')
    expect(h.calls).toEqual([])
    expect(h.clock.pending()).toBe(0)
    expect(h.last()).toEqual(SEARCH_IDLE)
  })

  it('250ms 窗口内不发请求；连续输入只发最后一次（尾随去抖）', async () => {
    const h = harness()
    h.controller.update('a')
    expect(h.calls).toEqual([])
    expect(h.clock.delays).toEqual([SEARCH_DEBOUNCE_MS])
    h.controller.update('ab')
    h.controller.update('abc')
    expect(h.calls).toEqual([])
    expect(h.clock.pending()).toBe(1)
    expect(h.clock.fireNext()).toBe(true)
    await settle()
    expect(h.calls).toEqual(['abc'])
    expect(h.clock.delays.every((ms) => ms === 250)).toBe(true)
  })

  it('提交后立刻进加载态（250ms 等待期也不是空白）', () => {
    const h = harness()
    h.controller.update('foo')
    expect(h.last().phase).toBe('loading')
    expect(h.states.some((state) => state.phase === 'loading')).toBe(true)
  })

  it('成功：rows + 命中 + skipped 计数', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    expect(h.pending).toHaveLength(1)
    h.pending[0]?.resolve({ hits: [hitA, hitB], filesScanned: 3, skipped: ['broken.jsonl'] })
    await settle()
    expect(h.last().phase).toBe('rows')
    expect(h.last().hits).toEqual([hitA, hitB])
    expect(h.last().skipped).toBe(1)
    expect(h.last().failure).toBeNull()
  })

  it('无命中的成功回包：rows 空，不伪造说明（跳过提示由呈现层出）', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    h.pending[0]?.resolve({ hits: [], filesScanned: 0, skipped: [] })
    await settle()
    expect(h.last()).toEqual({ phase: 'rows', hits: [], skipped: 0, failure: null })
  })

  it('非 200 ⇒ 失败态「内容检索不可用：服务端原话」（旧页 :1257）', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    h.pending[0]?.reject(Object.assign(new Error('boom'), { status: 500 }))
    await settle()
    expect(h.last()).toMatchObject({ phase: 'failure', hits: [], failure: '内容检索不可用：boom' })
  })

  it('非 200 但服务端没给 error 原文 ⇒ 用状态码（旧页 `|| res.status`）', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    h.pending[0]?.reject(Object.assign(new Error(''), { status: 400 }))
    await settle()
    expect(h.last().failure).toBe('内容检索不可用：400')
  })

  it('网络失败 ⇒ 失败态「内容检索失败：原因」（旧页 :1264 的 catch）', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    h.pending[0]?.reject(new TypeError('Failed to fetch'))
    await settle()
    expect(h.last().failure).toBe('内容检索失败：Failed to fetch')
  })

  it('200 但回包认不出 ⇒ 失败态，不是「没有命中」', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    h.pending[0]?.resolve({ hits: 'nope' })
    await settle()
    expect(h.last()).toMatchObject({ phase: 'failure', hits: [] })
    expect(h.last().failure).toBe('内容检索失败：回包形状不认识')
    expect(h.last().failure).not.toContain('正文里没有匹配')
  })

  it('过期应答丢弃：先发的请求后回也不许画到新查询下面', async () => {
    const h = harness()
    h.controller.update('a')
    h.clock.fireNext()
    await settle()
    expect(h.calls).toEqual(['a'])
    h.controller.update('ab')
    h.clock.fireNext()
    await settle()
    expect(h.calls).toEqual(['a', 'ab'])
    h.pending[0]?.resolve({ hits: [hitA], filesScanned: 1, skipped: [] })
    await settle()
    // 'a' 的应答被丢弃：状态仍是 'ab' 的加载态，绝不出现 hitA。
    expect(h.last().phase).toBe('loading')
    expect(h.states.some((state) => state.hits.includes(hitA))).toBe(false)
    h.pending[1]?.resolve({ hits: [hitB], filesScanned: 1, skipped: [] })
    await settle()
    expect(h.last().phase).toBe('rows')
    expect(h.last().hits).toEqual([hitB])
  })

  it('cancel 作废在飞应答：解锁后也不画', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    h.controller.cancel()
    h.pending[0]?.resolve({ hits: [hitA], filesScanned: 1, skipped: [] })
    await settle()
    expect(h.states.some((state) => state.phase === 'rows')).toBe(false)
  })

  it('dispose 后不再回调状态', async () => {
    const h = harness()
    h.controller.update('foo')
    h.clock.fireNext()
    await settle()
    const before = h.states.length
    h.controller.dispose()
    h.pending[0]?.resolve({ hits: [hitA], filesScanned: 1, skipped: [] })
    await settle()
    expect(h.states.length).toBe(before)
  })

  it('loading 文案与跳过文案保持与旧页/呈现层一致', () => {
    expect(SEARCH_LOADING_TEXT).toBe('检索中…')
    expect(skippedNote(2)).toBe('2 个会话读不到，未参与检索')
    expect(NO_USABLE_HITS_TEXT).toBe('（未检索到可用的正文命中）')
  })

  it('failureTextOf：有状态码用「不可用」，没有用「失败」', () => {
    expect(failureTextOf(Object.assign(new Error('x'), { status: 502 }))).toBe('内容检索不可用：x')
    expect(failureTextOf(new Error('net'))).toBe('内容检索失败：net')
    expect(failureTextOf('weird')).toBe('内容检索失败：weird')
  })
})
