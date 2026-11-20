import { describe, expect, it } from 'vitest'

import { 追加助手, 追加用户, 旁路标题 } from '../src/sideChat.ts'

/** 旁路对话（P1-73）纯状态：追加/空文本/空回复占位/标题截断。 */
describe('旁路对话状态', () => {
  it('追加用户：空文本忽略；保留顺序与时间', () => {
    expect(追加用户([], '   ')).toEqual([])
    const a = 追加用户([], '第一问', 1)
    const b = 追加用户(a, '第二问', 2)
    expect(b.map((m) => [m.role, m.text, m.at])).toEqual([['user', '第一问', 1], ['user', '第二问', 2]])
  })

  it('追加助手：空/缺回复给如实占位（不假装说了话）', () => {
    expect(追加助手([], undefined, 3)).toEqual([{ role: 'assistant', text: '（模型没有返回正文）', at: 3 }])
    expect(追加助手([], '   ', 4)[0]!.text).toBe('（模型没有返回正文）')
    expect(追加助手([], '答', 5)[0]!.text).toBe('答')
  })

  it('标题：无主会话标题回缺省；过长截断', () => {
    expect(旁路标题(undefined)).toBe('旁路对话')
    expect(旁路标题('   ')).toBe('旁路对话')
    expect(旁路标题('检查 TODO', 18)).toBe('旁路 · 检查 TODO')
    expect(旁路标题('这是一个非常非常长的主会话标题需要截断', 8)).toBe('旁路 · 这是一个非常非常…')
  })
})
