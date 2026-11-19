import { describe, expect, it } from 'vitest'

import { applyLiveFrame, EMPTY_LIVE, type LiveDeltaState } from '../src/liveFrames.ts'

/**
 * issue #69：网页流式增量走 `/live`（过程态、可丢、不落日志），落定正文走 `/events`（日志投影）。
 * 这里钉「帧怎么折成 liveText / dropped」——这是页面与判据共用的唯一一份。
 */
describe('live 帧折叠（issue #69）', () => {
  const 折 = (帧s: unknown[], 初: LiveDeltaState = EMPTY_LIVE): LiveDeltaState =>
    帧s.reduce<LiveDeltaState>((状态, 帧) => applyLiveFrame(帧, 状态), 初)

  it('★ 正文 delta 逐段追加', () => {
    expect(折([{ delta: '你' }, { delta: '好' }]).text).toBe('你好')
  })

  it('★ done 帧带上 dropped 计数（页面据此提示「以最终消息为准」）', () => {
    const 末 = 折([{ delta: '答' }, { done: true, dropped: 3 }])
    expect(末.text).toBe('答') // 最终正文本以 /events 投影为准，这里不清（清由 message/assistant 事件做）
    expect(末.dropped).toBe(3)
  })

  it('思维链 / 命令过程帧不进正文，未知/坏形状不抛', () => {
    expect(折([{ reasoning: '想…' }, { 命令: { 文本: 'npm test' } }, null, 42, { delta: 7 }]).text).toBe('')
    expect(折([{ delta: 'a' }, { reasoning: 'x' }]).text).toBe('a')
  })
})
