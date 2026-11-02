import { describe, expect, it } from 'vitest'

import { createWatchBus } from '../../src/watch/bus.ts'
import type { WatchObservedFrame } from '../../src/watch/types.ts'

/**
 * 订阅扇出的判据：一页一个订阅者，一条 `/watch` 扇出给所有已开页。
 *
 * 钉：①帧按订阅顺序送达；②退订后不再收（页关掉还收帧 = 白跑 effect）；③一个订阅者抛错
 * 不连累别的页；④重复退订安全。
 */
const frame = (seq: number): WatchObservedFrame => ({
  kind: 'change',
  event: { seq, taskId: 's1', path: 'a.ts', kind: 'change', at: seq },
})

describe('watch bus：扇出与退订', () => {
  it('★ 两个订阅者都收到；退订一个后另一个照收', () => {
    const bus = createWatchBus()
    const a: number[] = []
    const b: number[] = []
    const offA = bus.subscribe((observed) => a.push(observed.kind === 'change' ? observed.event.seq : -1))
    bus.subscribe((observed) => b.push(observed.kind === 'change' ? observed.event.seq : -1))
    expect(bus.listenerCount()).toBe(2)
    bus.publish(frame(1))
    offA()
    offA() // 重复退订安全
    expect(bus.listenerCount()).toBe(1)
    bus.publish(frame(2))
    expect(a).toEqual([1])
    expect(b).toEqual([1, 2])
  })

  it('★ 一个订阅者抛错不打断其它订阅者（一个页炸了不连累别的页）', () => {
    const bus = createWatchBus()
    const seen: number[] = []
    bus.subscribe(() => {
      throw new Error('render boom')
    })
    bus.subscribe((observed) => seen.push(observed.kind === 'change' ? observed.event.seq : -1))
    expect(() => bus.publish(frame(3))).not.toThrow()
    expect(seen).toEqual([3])
  })
})
