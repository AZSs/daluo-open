/**
 * 「现在在跑哪个工具、跑了多久」（spec/tui.md 刀85）。
 *
 * 这里判的是**读数本身**：取哪一条、算出来的毫秒对不对、什么情形下**不给**（口径与
 * 「没量到就不显示」一致——给一个停在 `0ms` 的数字比不给更糟，它看起来像卡死）。
 * 壳侧那个定时器（`useRunningTool`）只有真帧判得动，由 e2e 覆盖。
 */
import { describe, expect, it } from 'vitest'

import { liveReadout, runningToolReadout } from '../src/tui/live-readout.ts'
import { emptyTui, pushToolCall, resolveTool, type TuiModel } from '../src/tui/screen.ts'

const 起 = 1_000_000

function 一个跑着的工具(): TuiModel {
  return pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'npm test', at: 起 })
}

/**
 * **「本轮已经跑了多久」**（刀86）：一次请求里屏上真正在动的只有「正文在流」那几秒，
 * 模型首 token 之前、工具跑完等下一轮、core 内部重试——这三段 `busy` 但没有 running 工具行，
 * 屏上只有静态的「运行中」。这个读数就是那几段唯一的心搏。
 *
 * `now` 由调用方给 ⇒ 判据可算（不用等真时钟，也不会 flaky）。
 */
describe('本轮已跑多久（刀86）', () => {
  const 起 = 1_000_000

  it('★ 忙 + 有起点 ⇒ 报差额；闲/没起点 ⇒ 不给字段', () => {
    expect(liveReadout({ model: emptyTui(), busy: true, 起 }, 起 + 12_000)).toEqual({ elapsed: 12_000 })
    expect(liveReadout({ model: emptyTui(), busy: false, 起 }, 起 + 12_000), '闲下来就交给「上轮 3.4s」').toEqual({})
    expect(liveReadout({ model: emptyTui(), busy: true }, 起 + 12_000), '没有起点就不给（不猜）').toEqual({})
  })

  it('★ 等模型与跑工具可以同时出现（工具在跑时两个数都该有）', () => {
    const m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: '', at: 起 + 2000 })
    expect(liveReadout({ model: m, busy: true, 起 }, 起 + 12_000)).toEqual({
      running: { name: 'bash', ms: 10_000 },
      elapsed: 12_000,
    })
  })

  it('★ 时钟回拨（`now < 起`）⇒ 不给，不印负数', () => {
    expect(liveReadout({ model: emptyTui(), busy: true, 起 }, 起 - 5000)).toEqual({})
  })
})

describe('运行中工具的耗时读数（刀85）', () => {
  it('★ 跑着的工具报「名字 + 已跑多久」，毫秒按 `now - 开始` 算', () => {
    const m = 一个跑着的工具()
    expect(runningToolReadout(m, 起 + 3400)).toEqual({ name: 'bash', ms: 3400 })
    expect(runningToolReadout(m, 起), '刚起 ⇒ 0ms（不是 undefined：它确实在跑）').toEqual({ name: 'bash', ms: 0 })
  })

  it('★ 多条并行时取**最后一条**（屏上最靠下、也是最近起的那个）', () => {
    let m = 一个跑着的工具()
    m = pushToolCall(m, { toolCallId: 'c2', toolName: 'read_file', summary: 'a.ts', at: 起 + 500 })
    expect(runningToolReadout(m, 起 + 2000)).toEqual({ name: 'read_file', ms: 1500 })
  })

  it('★ 工具结束（ok/fail）⇒ 读数消失（跑完还挂一个耗时，用户会以为它还在跑）', () => {
    const 完 = resolveTool(一个跑着的工具(), 'c1', true, 'PASS')
    expect(runningToolReadout(完, 起 + 3400)).toBeUndefined()
    const 败 = resolveTool(一个跑着的工具(), 'c1', false, 'boom')
    expect(runningToolReadout(败, 起 + 3400)).toBeUndefined()
  })

  it('★ 没有开始时间 ⇒ 不给（旧数据/别的宿主：宁可不说，也不给一个假的 0ms）', () => {
    const 无时间 = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: '' })
    expect(runningToolReadout(无时间, 起)).toBeUndefined()
  })

  it('★ 时间戳在未来（时钟回拨）⇒ 不给，不印负数', () => {
    const m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: '', at: 起 + 5000 })
    expect(runningToolReadout(m, 起)).toBeUndefined()
  })

  it('空会话 ⇒ 不给（这一格不是常驻读数）', () => {
    expect(runningToolReadout(emptyTui(), 起)).toBeUndefined()
  })
})
