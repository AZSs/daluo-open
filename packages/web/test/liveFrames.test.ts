import { describe, expect, it } from 'vitest'

import { applyLiveFrame, EMPTY_LIVE, 解析界面帧, type LiveDeltaState } from '../src/liveFrames.ts'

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

describe('界面请求帧（issue #89）', () => {
  it('★ 打开文件帧：路径 + 行号（非法行号归 0）；陌生/坏形状不猜', async () => {
    const { 解析界面帧 } = await import('../src/liveFrames.ts')
    expect(解析界面帧({ ui: { kind: '打开文件', path: '/p/a.ts', line: 7 } })).toEqual({ kind: '打开文件', path: '/p/a.ts', line: 7 })
    expect(解析界面帧({ ui: { kind: '打开文件', path: '/p/a.ts', rel: 'a.ts', line: 7 } })).toEqual({ kind: '打开文件', path: '/p/a.ts', rel: 'a.ts', line: 7 })
    expect(解析界面帧({ ui: { kind: '打开文件', path: '/p/a.ts', line: 'x' } })).toEqual({ kind: '打开文件', path: '/p/a.ts', line: 0 })
    expect(解析界面帧({ ui: { kind: '打开文件' } })).toBeNull()
    expect(解析界面帧({ ui: { kind: '别的' } })).toBeNull()
    expect(解析界面帧({ delta: 'x' })).toBeNull()
  })

  it('★ 排队溢出帧：uiDropped 要能被页面如实提示', async () => {
    const { 解析界面帧 } = await import('../src/liveFrames.ts')
    expect(解析界面帧({ uiDropped: 3 })).toEqual({ kind: '丢弃', dropped: 3, 丢的是: '打开文件' })
    expect(解析界面帧({ uiDropped: 0 })).toBeNull()
  })
})


/** `T-02`：交付文件帧（与「打开文件」分开的语义；坏形状不猜）。 */
describe('交付文件帧（T-02）', () => {
  it('★ 解析成 {kind: 交付文件, path, rel?, size}；陌生形状仍返回 null', () => {
    expect(解析界面帧({ ui: { kind: '交付文件', path: '/p/out.md', rel: 'out.md', size: 2048 } }))
      .toEqual({ kind: '交付文件', path: '/p/out.md', rel: 'out.md', size: 2048 })
    expect(解析界面帧({ ui: { kind: '交付文件', path: '/p/out.md' } }))
      .toEqual({ kind: '交付文件', path: '/p/out.md', size: 0 })
    expect(解析界面帧({ ui: { kind: '交付文件', path: '/p/out.md', size: 'x' } }))
      .toEqual({ kind: '交付文件', path: '/p/out.md', size: 0 })
    expect(解析界面帧({ ui: { kind: '交付文件' } })).toBeNull()
    expect(解析界面帧({ ui: { kind: '别的', path: '/p/x' } })).toBeNull()
  })
})

/** 审查 P1-2：丢弃计数必须说清「丢的是哪一种」（共用一个 FIFO 会让交付被打开文件挤掉）。 */
describe('丢弃帧带种类（T-02 审查 P1）', () => {
  it('★ `uiDroppedKind` 如实透出；缺省按「打开文件」', () => {
    expect(解析界面帧({ uiDropped: 3, uiDroppedKind: '交付文件' })).toEqual({ kind: '丢弃', dropped: 3, 丢的是: '交付文件' })
    expect(解析界面帧({ uiDropped: 2 })).toEqual({ kind: '丢弃', dropped: 2, 丢的是: '打开文件' })
    expect(解析界面帧({ uiDropped: 1, uiDroppedKind: '怪值' })).toEqual({ kind: '丢弃', dropped: 1, 丢的是: '打开文件' })
  })
})
