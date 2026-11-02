/**
 * `/live` 连接层判据：用**假 EventSource** 直接驱动，不装 jsdom。
 *
 * 覆盖：URL / 连接生命周期（换上会话、收连接、卸载）、帧批处理（多帧合并成一次回调）、
 * 同值短路（空增量/未知帧不回调）、未知帧静默丢并计数、`onerror` **不关连接**（浏览器的重连语义）、
 * done 的 4 秒兜底、交棒清正文（不重复画最终消息）。
 */
import { describe, expect, it } from 'vitest'

import { DONE_HIDE_MS, LiveController, type LiveSourceLike } from '../../src/live/controller.ts'
import type { LiveState } from '../../src/live/state.ts'

class FakeSource implements LiveSourceLike {
  readonly url: string
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  closed = 0

  constructor(url: string) {
    this.url = url
  }

  close(): void {
    this.closed += 1
  }

  push(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload)
    this.onmessage?.({ data })
  }
}

interface Timer {
  ms: number
  run: () => void
  cancelled: boolean
}

function harness(): {
  controller: LiveController
  sources: FakeSource[]
  scheduled: (() => void)[]
  timers: Timer[]
  changes: LiveState[]
  flush: () => void
} {
  const sources: FakeSource[] = []
  const scheduled: (() => void)[] = []
  const timers: Timer[] = []
  const changes: LiveState[] = []
  const controller = new LiveController({
    factory: (url) => {
      const source = new FakeSource(url)
      sources.push(source)
      return source
    },
    schedule: (run) => {
      scheduled.push(run)
    },
    after: (ms, run) => {
      const timer: Timer = { ms, run, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    onChange: (state) => {
      changes.push(state)
    },
  })
  const flush = (): void => {
    const run = scheduled.shift()
    if (run === undefined) throw new Error('没有排队的批处理')
    run()
  }
  return { controller, sources, scheduled, timers, changes, flush }
}

describe('连接生命周期', () => {
  it('没会话或没在跑 ⇒ 不连 /live', () => {
    const { controller, sources } = harness()
    controller.start(null, true)
    expect(sources).toHaveLength(0)
    controller.start('s.jsonl', false)
    expect(sources).toHaveLength(0)
    expect(controller.connected).toBe(false)
  })

  it('在跑 ⇒ 开 `/live?session=`（与 /events 同一个会话键）', () => {
    const { controller, sources } = harness()
    controller.start('s-1.jsonl', true)
    expect(sources).toHaveLength(1)
    expect(sources[0]?.url).toBe('/live?session=s-1.jsonl')
    expect(controller.connected).toBe(true)
  })

  it('重复 start 同一个 (session, running) 不重开连接（否则每次渲染断一次）', () => {
    const { controller, sources } = harness()
    controller.start('s.jsonl', true)
    controller.start('s.jsonl', true)
    expect(sources).toHaveLength(1)
    expect(sources[0]?.closed).toBe(0)
  })

  it('换会话 ⇒ 关旧连接、开新连接；状态清空', () => {
    const { controller, sources } = harness()
    controller.start('a.jsonl', true)
    controller.start('b.jsonl', true)
    expect(sources[0]?.closed).toBe(1)
    expect(sources[1]?.url).toBe('/live?session=b.jsonl')
    expect(controller.state.session).toBe('b.jsonl')
    expect(controller.state.text).toBe('')
  })

  it('跑完（running=false）⇒ 关连接；之后再来帧不进状态', () => {
    const { controller, sources } = harness()
    controller.start('s.jsonl', true)
    const source = sources[0] as FakeSource
    controller.start('s.jsonl', false)
    expect(source.closed).toBe(1)
    expect(controller.connected).toBe(false)
    source.push({ delta: '迟到的帧' })
    expect(controller.state.text).toBe('')
  })

  it('dispose ⇒ 关连接并退订（之后 pushRaw 是空操作）', () => {
    const { controller, sources } = harness()
    controller.start('s.jsonl', true)
    controller.dispose()
    expect(sources[0]?.closed).toBe(1)
    controller.pushRaw(JSON.stringify({ delta: '卸载后' }))
    expect(controller.state.text).toBe('')
  })
})

describe('帧批处理（高频增量不逐帧 setState）', () => {
  it('两帧进来只排一次批处理、只回调一次；两段文本都拼上', () => {
    const { controller, sources, scheduled, changes, flush } = harness()
    controller.start('s.jsonl', true)
    const before = changes.length // start 自己会把「清空状态」发一次（组件据此拿到 session）
    sources[0]?.push({ delta: '你' })
    sources[0]?.push({ delta: '好' })
    expect(scheduled).toHaveLength(1)
    expect(changes.length).toBe(before)
    flush()
    expect(changes.length).toBe(before + 1)
    expect(changes[before]?.text).toBe('你好')
    expect(controller.state.frames).toBe(2)
  })

  it('同一批里的正文/思维链/命令各归各位', () => {
    const { controller, sources, flush } = harness()
    controller.start('s.jsonl', true)
    sources[0]?.push({ reasoning: '想' })
    sources[0]?.push({ delta: '答' })
    sources[0]?.push({ 命令: { kind: '命令输出', toolCallId: 't1', 流: 'stdout', 文本: 'out' } })
    flush()
    expect(controller.state.reasoning).toBe('想')
    expect(controller.state.text).toBe('答')
    expect(controller.state.commands.get('t1')?.tail).toBe('out')
  })

  it('无变化的帧不回调（空增量 ⇒ 同值短路）', () => {
    const { controller, sources, changes, flush } = harness()
    controller.start('s.jsonl', true)
    const before = changes.length
    sources[0]?.push({ delta: '' })
    flush()
    expect(changes.length).toBe(before)
  })

  it('没有排队帧时 flush 空转', () => {
    const { controller, changes } = harness()
    controller.start('s.jsonl', true)
    const before = changes.length
    controller.flush()
    expect(changes.length).toBe(before)
  })
})

describe('未知帧 / 断线', () => {
  it('坏 JSON 与不认识的对象帧 ⇒ 静默丢、不回调，只计数', () => {
    const { controller, sources, scheduled, changes } = harness()
    controller.start('s.jsonl', true)
    const before = changes.length
    sources[0]?.push('{坏')
    sources[0]?.push({ foo: 1 })
    sources[0]?.push('"字符串"')
    expect(scheduled).toHaveLength(0)
    expect(changes.length).toBe(before)
    expect(controller.unknownFrames).toBe(3)
  })

  it('onerror **不关连接、不画错误**（EventSource 自己重连；增量可丢）', () => {
    const { controller, sources, changes } = harness()
    controller.start('s.jsonl', true)
    const source = sources[0] as FakeSource
    const before = changes.length
    source.onerror?.()
    expect(source.closed).toBe(0)
    expect(controller.connected).toBe(true)
    expect(changes.length).toBe(before)
    // 重连后服务端把「已有」补回来：命令起帧换掉尾巴（不重复画同一段输出）
    source.push({ 命令: { kind: '命令起', toolCallId: 't1', command: 'ls', 已有: '旧尾巴' } })
    source.push({ delta: '继续' })
    // 注意：这里没 flush 也要能确认没崩
    expect(controller.state.text).toBe('')
  })
})

describe('收尾：done 兜底 + 交棒去重', () => {
  it('done ⇒ 登记 4 秒兜底；到点清正文并收气泡', () => {
    const { controller, sources, timers, flush } = harness()
    controller.start('s.jsonl', true)
    sources[0]?.push({ delta: '半截' })
    sources[0]?.push({ done: true, dropped: 2 })
    flush()
    expect(controller.state.done).toBe(true)
    expect(controller.state.dropped).toBe(2)
    expect(timers).toHaveLength(1)
    expect(timers[0]?.ms).toBe(DONE_HIDE_MS)
    expect(controller.state.visible).toBe(true) // 兜底还没到点：气泡还在
    timers[0]?.run()
    expect(controller.state.visible).toBe(false)
    expect(controller.state.text).toBe('')
  })

  it('done 到达 ⇒ 立刻收连接（旧页 closeLive 同款），同一对 (session,running) 不会把它开回来', () => {
    const { controller, sources, flush } = harness()
    controller.start('s.jsonl', true)
    sources[0]?.push({ done: true })
    flush()
    expect(sources[0]?.closed).toBe(1)
    expect(controller.connected).toBe(false)
    // 组件可能因为别的状态再渲染一次，effect 重跑 start：连接不许被开回来
    controller.start('s.jsonl', true)
    expect(sources).toHaveLength(1)
    // 新一轮（running 先落回 false 再起）才重开
    controller.start('s.jsonl', false)
    controller.start('s.jsonl', true)
    expect(sources).toHaveLength(2)
  })

  it('交棒：清直播正文并收气泡，撤掉 done 兜底（最终消息已接手）', () => {
    const { controller, sources, timers, flush } = harness()
    controller.start('s.jsonl', true)
    sources[0]?.push({ delta: '直播半截' })
    sources[0]?.push({ done: true })
    flush()
    const timer = timers[0] as Timer
    controller.handoff()
    expect(controller.state.text).toBe('')
    expect(controller.state.visible).toBe(false)
    expect(timer.cancelled).toBe(true)
  })

  it('交棒后下一轮增量重新开气泡（旧页 dropLive 后新 delta 重建气泡）', () => {
    const { controller, sources, flush } = harness()
    controller.start('s.jsonl', true)
    sources[0]?.push({ delta: '第一轮' })
    flush()
    controller.handoff()
    expect(controller.state.text).toBe('')
    sources[0]?.push({ delta: '第二轮' })
    flush()
    expect(controller.state.text).toBe('第二轮')
    expect(controller.state.visible).toBe(true)
  })
})
