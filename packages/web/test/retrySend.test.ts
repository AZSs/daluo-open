import { describe, expect, it } from 'vitest'

import { 分叉锚在之前, 重试去向 } from '../src/retrySend.ts'
import type { ThreadTurnData } from '../src/api.ts'

const turn = (seq: number, role: 'user' | 'assistant', text: string, source?: 'context'): ThreadTurnData => ({
  seq, role, text, reasoning: '', toolCalls: [], ...(source === undefined ? {} : { source }),
})

/** 模块 20：失败重试的去向（直接重发 vs 改走重答）与分叉锚点。 */
describe('重试去向（失败重试）', () => {
  it('★ 最后一条 user 是本 prompt 且后面没有回答 ⇒ 重答（不重复发问）', () => {
    const turns = [turn(1, 'user', '第一个问题'), turn(2, 'assistant', '答'), turn(3, 'user', '第二个问题')]
    expect(重试去向(turns, '第二个问题')).toBe('reanswer')
  })

  it('最后一条 user 后面已有回答 / 不是本 prompt / 没有 user ⇒ 直接重发', () => {
    expect(重试去向([turn(1, 'user', '问题'), turn(2, 'assistant', '答')], '问题')).toBe('resend')
    expect(重试去向([turn(1, 'user', '别的')], '问题')).toBe('resend')
    expect(重试去向([], '问题')).toBe('resend')
    expect(重试去向([turn(1, 'user', '  '), turn(2, 'user', '问题')], '问题')).toBe('reanswer') // 空白 user 跳过
  })

  it('context 注入不算真实用户消息', () => {
    expect(重试去向([turn(1, 'user', '问题'), turn(2, 'user', '[context:date] 2026', 'context')], '问题')).toBe('reanswer')
  })
})

describe('分叉锚点（重答）', () => {
  it('取 seq 之前最近一条；没有更早就从 1 起', () => {
    const turns = [{ seq: 1 }, { seq: 3 }, { seq: 7 }]
    expect(分叉锚在之前(turns, 7)).toBe(3)
    expect(分叉锚在之前(turns, 1)).toBe(1)
    expect(分叉锚在之前([], 5)).toBe(1)
  })
})
