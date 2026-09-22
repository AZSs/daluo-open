import { describe, expect, it } from 'vitest'

import {
  createTurnHeartbeat,
  DEFAULT_TURN_HEARTBEAT,
  type HeartbeatScheduler,
} from '../../src/agent/turn-heartbeat.ts'

/**
 * turn 心跳与硬顶（`spec/turn-heartbeat.md`；`P0-03` 第四件，对齐 tianshu `turn-heartbeat.ts:1-40`）。
 *
 * 本件要治的**盲区**：turn 边界的 await「既不 tick 心跳也不复检 abort signal」——
 * 所以心跳必须是**定时器驱动**的（判据里给它一个不会 tick 的假时钟推进就能证明）。
 */

/** 手动推进的假时钟 + 假定时器（同 stall-watchdog 的判据口径）。 */
function fakeScheduler(): { scheduler: HeartbeatScheduler; advance: (ms: number) => void } {
  let t = 0
  const fns: (() => void)[] = []
  return {
    scheduler: {
      now: () => t,
      setInterval: (fn) => {
        fns.push(fn)
        return fns.length
      },
      clearInterval: (h) => {
        fns[(h as number) - 1] = () => {}
      },
    },
    advance: (ms) => {
      t += ms
      for (const fn of [...fns]) fn()
    },
  }
}

const 迷你 = { silentMs: 100, hardStallMs: 300 }

describe('★ turn 心跳与硬顶（P0-03 第四件）', () => {
  it('★ 非协作 await 也抓得住：**一次 tick 都不给**，照样先提示后硬顶', () => {
    const fake = fakeScheduler()
    const silent: number[] = []
    const hard: number[] = []
    const hb = createTurnHeartbeat({
      config: 迷你,
      scheduler: fake.scheduler,
      onSilent: (i) => silent.push(i.silentMs),
      onHardStall: (i) => hard.push(i.hardStallMs),
    })
    hb.start()
    fake.advance(100) // 第一次判：到 silent 阈值
    expect(silent.length).toBe(1)
    expect(hard, '提示不等于中止').toEqual([])
    fake.advance(100)
    fake.advance(100) // 累计 300 ⇒ 硬顶
    expect(hard.length).toBe(1)
  })

  it('★ 硬顶**只触发一次**（中止是动作，重复发没有意义）', () => {
    const fake = fakeScheduler()
    const hard: number[] = []
    const hb = createTurnHeartbeat({
      config: 迷你,
      scheduler: fake.scheduler,
      onSilent: () => {},
      onHardStall: (i) => hard.push(i.hardStallMs),
    })
    hb.start()
    for (let i = 0; i < 6; i += 1) fake.advance(100)
    expect(hard.length, '再久也只发一次').toBe(1)
    expect(hb.state().hardStalled).toBe(true)
  })

  it('★ 硬顶**不因 tick 重新武装**：一次 turn 只一次（中止是单向动作，重复发没有意义）', () => {
    const fake = fakeScheduler()
    const hard: number[] = []
    const hb = createTurnHeartbeat({
      config: 迷你,
      scheduler: fake.scheduler,
      onSilent: () => {},
      onHardStall: () => hard.push(1),
    })
    hb.start()
    for (let i = 0; i < 4; i += 1) fake.advance(100) // 到硬顶
    expect(hard.length).toBe(1)
    hb.tick() // 「又有进展了」——但中止已经发生，不该再来一次
    for (let i = 0; i < 6; i += 1) fake.advance(100)
    expect(hard.length, '一次 turn 只一次').toBe(1)
    expect(hb.state().hardStalled).toBe(true)
  })

  it('★ 提示有界：同一段静默只提示一次；`tick()` 之后重新武装', () => {
    const fake = fakeScheduler()
    const silent: number[] = []
    const hb = createTurnHeartbeat({
      config: 迷你,
      scheduler: fake.scheduler,
      onSilent: () => silent.push(1),
      onHardStall: () => {},
    })
    hb.start()
    fake.advance(100)
    fake.advance(100)
    expect(silent.length, '连续静默期间不刷屏').toBe(1)
    hb.tick() // 有进展 ⇒ 重新武装
    fake.advance(100)
    expect(silent.length).toBe(2)
  })

  it('★ 一直有 tick ⇒ 既不提示也不硬顶（慢 ≠ 死）', () => {
    const fake = fakeScheduler()
    const silent: number[] = []
    const hard: number[] = []
    const hb = createTurnHeartbeat({
      config: 迷你,
      scheduler: fake.scheduler,
      onSilent: () => silent.push(1),
      onHardStall: () => hard.push(1),
    })
    hb.start()
    for (let i = 0; i < 20; i += 1) {
      fake.advance(50)
      hb.tick()
    }
    expect([silent.length, hard.length]).toEqual([0, 0])
  })

  it('★ stop() 幂等且此后**一次都不回调**', () => {
    const fake = fakeScheduler()
    const silent: number[] = []
    const hard: number[] = []
    const hb = createTurnHeartbeat({
      config: 迷你,
      scheduler: fake.scheduler,
      onSilent: () => silent.push(1),
      onHardStall: () => hard.push(1),
    })
    hb.start()
    hb.stop()
    hb.stop()
    for (let i = 0; i < 10; i += 1) fake.advance(100)
    expect([silent.length, hard.length], '停了就不该再有任何回调').toEqual([0, 0])
  })

  it('★ 配置 fail loud：hardStallMs 必须 > silentMs（否则两条轴没有意义）', () => {
    const fake = fakeScheduler()
    const 造 = (config: { silentMs: number; hardStallMs: number }): unknown =>
      createTurnHeartbeat({ config, scheduler: fake.scheduler, onSilent: () => {}, onHardStall: () => {} })
    expect(() => 造({ silentMs: 100, hardStallMs: 100 })).toThrow()
    expect(() => 造({ silentMs: 100, hardStallMs: 50 })).toThrow()
    expect(() => 造({ silentMs: 0, hardStallMs: 100 })).toThrow()
    expect(() => 造({ silentMs: 100, hardStallMs: Number.NaN })).toThrow()
    expect(DEFAULT_TURN_HEARTBEAT.hardStallMs).toBeGreaterThan(DEFAULT_TURN_HEARTBEAT.silentMs)
  })
})
