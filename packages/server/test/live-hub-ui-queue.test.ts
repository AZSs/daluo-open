import { afterEach, describe, expect, it } from 'vitest'

import { 界面交付流, 界面请求流 } from '@daluo/core/internal'

import { createLiveHub, 界面请求待发上限 } from '../src/live-hub.ts'

/**
 * **界面请求的两条待发队列**（`T-02` 第一轮审查 P1-2）。
 *
 * 要证明的事：①两种请求**各排各的**（打开文件不会把交付挤掉）；②溢出的丢弃计数**带上是哪一种**
 * （页面提示要说得对）；③重连时按到达顺序补发、且**只发一次**。
 *
 * 这些都必须打在 **hub 级**：解析器单测（`liveFrames.test.ts`）只能证明「收到帧会怎么解」，
 * 证不到「服务端到底发了什么」。
 */
afterEach(() => {
  界面请求流().reset()
  界面交付流().reset()
})

const 打开 = (i: number) => ({ requestId: `o${String(i)}`, 会话: '/s.jsonl', path: `/p/o${String(i)}.ts`, at: 'T' })
const 交付 = (i: number) => ({ requestId: `d${String(i)}`, 会话: '/s.jsonl', path: `/p/d${String(i)}.md`, at: 'T' })

/** 没有订阅者时，两条流都只会排队（这正是我们要验的那条路）。 */
describe('两类请求各排各的（T-02）', () => {
  it('★ 打开文件塞满上限，交付仍能排进来（不共用 FIFO）', () => {
    const hub = createLiveHub()
    try {
      for (let i = 0; i < 界面请求待发上限; i += 1) 界面请求流().发布(打开(i))
      界面交付流().发布(交付(1))
      const 帧s = hub.取走界面请求('/s.jsonl')
      expect(帧s.filter((f) => (f as { ui?: { kind?: string } }).ui?.kind === '打开文件')).toHaveLength(界面请求待发上限)
      expect(帧s.filter((f) => (f as { ui?: { kind?: string } }).ui?.kind === '交付文件')).toHaveLength(1)
      expect(帧s.some((f) => 'uiDropped' in f), '都没溢出 ⇒ 不该有丢弃帧').toBe(false)
    } finally {
      hub.dispose()
    }
  })

  it('★ 各自的溢出各自计数，且帧里**说清是哪一种**', () => {
    const hub = createLiveHub()
    try {
      const 超 = 2
      for (let i = 0; i < 界面请求待发上限 + 超; i += 1) 界面请求流().发布(打开(i))
      for (let i = 0; i < 界面请求待发上限 + 1; i += 1) 界面交付流().发布(交付(i))
      const 帧s = hub.取走界面请求('/s.jsonl')
      expect(帧s[0]).toEqual({ uiDropped: 超, uiDroppedKind: '打开文件' })
      expect(帧s[1]).toEqual({ uiDropped: 1, uiDroppedKind: '交付文件' })
      // 补发的是**各自留下的最后 N 条**（丢最旧）
      const 打开帧 = 帧s.filter((f) => (f as { ui?: { kind?: string } }).ui?.kind === '打开文件')
      expect(打开帧.map((f) => (f as { ui: { requestId: string } }).ui.requestId)).toEqual(
        Array.from({ length: 界面请求待发上限 }, (_, i) => `o${String(i + 超)}`),
      )
    } finally {
      hub.dispose()
    }
  })

  it('★ 取走即删：第二次调用是空的（「只展示一次」）', () => {
    const hub = createLiveHub()
    try {
      界面交付流().发布(交付(1))
      expect(hub.取走界面请求('/s.jsonl')).toHaveLength(1)
      expect(hub.取走界面请求('/s.jsonl')).toEqual([])
    } finally {
      hub.dispose()
    }
  })

  it('★ 有订阅者时**直接广播**、不入队；帧里带 `rel`/`size`（生产者真的发对了字段）', () => {
    const hub = createLiveHub()
    const 收到: string[] = []
    hub.subscribers.set('/s.jsonl', new Set([(frame: string) => { 收到.push(frame); return true }]))
    try {
      界面交付流().发布({ ...交付(1), 相对路径: 'out/d1.md', 大小: 2048 })
      expect(hub.取走界面请求('/s.jsonl'), '广播成功就不该入队').toEqual([])
      expect(收到).toHaveLength(1)
      // SSE 帧形状是 `data: {...}\n\n`（生产里就是这么发的，判据照它的真实形状解）
      const 帧 = JSON.parse(收到[0]!.replace(/^data: /, '').trim()) as { ui: Record<string, unknown> }
      expect(帧.ui).toMatchObject({ kind: '交付文件', path: '/p/d1.md', rel: 'out/d1.md', size: 2048 })
    } finally {
      hub.dispose()
    }
  })
})
