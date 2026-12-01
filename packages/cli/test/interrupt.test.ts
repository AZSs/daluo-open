import { describe, expect, it, vi } from 'vitest'

import { InterruptController } from '../src/interrupt.ts'

/**
 * 主会话中断控制器（spec/agent-complete.md G1）：一次 SIGINT 中断当前 turn，两次退出。
 *
 * 关键契约：**signal 每 turn 必须换新**——AbortSignal 一旦 aborted 不可复用，
 * 若跨 turn 共用同一 signal，第一次中断后所有后续 turn 都会「一开始就处于 aborted」而空跑。
 */

describe('InterruptController', () => {
  it('首次 SIGINT → 中断当前 turn（signal aborted），不退出', () => {
    const exit = vi.fn()
    const ctrl = new InterruptController({ exit })
    const s = ctrl.beginTurn()

    expect(s.aborted).toBe(false)
    ctrl.handleSigint()
    expect(s.aborted).toBe(true) // 当前 turn 被中断
    expect(exit).not.toHaveBeenCalled() // 未退出
  })

  it('abort()：只收进行中的轮，幂等、不退出（$.turn.abort 的宿主口）', () => {
    const exit = vi.fn()
    const onInterrupt = vi.fn()
    const ctrl = new InterruptController({ exit, onInterrupt })

    expect(ctrl.abort('idle'), '空闲时 no-op').toBe(false)

    const s = ctrl.beginTurn()
    expect(ctrl.abort('mod-abort')).toBe(true)
    expect(s.aborted).toBe(true)
    expect(s.reason).toBe('mod-abort')
    expect(onInterrupt).toHaveBeenCalledTimes(1)

    expect(ctrl.abort('again'), '同一轮重复调用幂等').toBe(false)
    expect(onInterrupt).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()
  })

  it('turn 进行中第二次 SIGINT → 退出', () => {
    const exit = vi.fn()
    const ctrl = new InterruptController({ exit })
    ctrl.beginTurn()

    ctrl.handleSigint() // 中断 turn
    ctrl.handleSigint() // 再按 → 退出
    expect(exit).toHaveBeenCalledTimes(1)
  })

  it('空闲（无进行中 turn）按 SIGINT → 直接退出', () => {
    const exit = vi.fn()
    const ctrl = new InterruptController({ exit })
    ctrl.handleSigint()
    expect(exit).toHaveBeenCalledTimes(1)
  })

  it('中断后开新 turn → 新 signal 未 aborted（不可复用旧的）', () => {
    const ctrl = new InterruptController({ exit: vi.fn() })
    const s1 = ctrl.beginTurn()
    ctrl.handleSigint()
    expect(s1.aborted).toBe(true)

    const s2 = ctrl.beginTurn() // 新 turn
    expect(s2).not.toBe(s1) // 必须是新对象
    expect(s2.aborted).toBe(false) // 新 turn 不应一开始就 aborted
  })

  it('turn 结束后按 SIGINT → 退出（不误判为「中断 turn」）', () => {
    const exit = vi.fn()
    const ctrl = new InterruptController({ exit })
    ctrl.beginTurn()
    ctrl.endTurn()

    ctrl.handleSigint()
    expect(exit).toHaveBeenCalledTimes(1) // 空闲态 → 退出
  })

  it('endTurn 幂等；重复 endTurn 不影响计数', () => {
    const exit = vi.fn()
    const ctrl = new InterruptController({ exit })
    ctrl.beginTurn()
    ctrl.endTurn()
    ctrl.endTurn()
    ctrl.handleSigint()
    expect(exit).toHaveBeenCalledTimes(1)
  })

  it('中断后可再次中断新 turn（信号链不粘）', () => {
    const exit = vi.fn()
    const ctrl = new InterruptController({ exit })
    ctrl.beginTurn()
    ctrl.handleSigint()
    ctrl.endTurn()

    const s2 = ctrl.beginTurn()
    ctrl.handleSigint()
    expect(s2.aborted).toBe(true) // 第二次中断同样生效
    expect(exit).not.toHaveBeenCalled() // 每次只中断，未退出
  })

  it('onInterrupt 回调在中断时触发（供 UI 提示「已中断」）', () => {
    const onInterrupt = vi.fn()
    const ctrl = new InterruptController({ exit: vi.fn(), onInterrupt })
    ctrl.beginTurn()
    ctrl.handleSigint()
    expect(onInterrupt).toHaveBeenCalledTimes(1)
  })

  it('空闲退出时不触发 onInterrupt', () => {
    const onInterrupt = vi.fn()
    const ctrl = new InterruptController({ exit: vi.fn(), onInterrupt })
    ctrl.handleSigint()
    expect(onInterrupt).not.toHaveBeenCalled()
  })

  it('signal 透传 abort 原因（供上层区分「用户中断」）', () => {
    const ctrl = new InterruptController({ exit: vi.fn() })
    const s = ctrl.beginTurn()
    ctrl.handleSigint()
    expect(s.reason).toBeDefined() // 非 undefined → 上层可辨识中断
  })
})
