import { describe, expect, it } from 'vitest'

import { 分块, 回合收尾 } from '../src/threadGroups.ts'

type 行 = { readonly role: 'user' | 'assistant'; readonly id: string }
const u = (id: string): 行 => ({ role: 'user', id })
const a = (id: string): 行 => ({ role: 'assistant', id })

describe('分块', () => {
  it('同一轮的多条助手消息合并成一个块（保持顺序）', () => {
    const blocks = 分块([u('1'), a('a1'), a('a2'), a('a3')])
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'assistant'])
    const 第二 = blocks[1]
    expect(第二?.kind === 'assistant' ? 第二.parts.map((p) => p.id) : []).toEqual(['a1', 'a2', 'a3'])
  })

  it('用户消息不合并：连发两条就是两条，各自成块', () => {
    const blocks = 分块([u('1'), u('2')])
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'user'])
  })

  it('多轮之间互不粘：用户消息把助手块隔开', () => {
    const blocks = 分块([u('1'), a('a1'), u('2'), a('a2'), a('a3')])
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'assistant', 'user', 'assistant'])
    const 末尾 = blocks.at(-1)
    expect(末尾?.kind === 'assistant' ? 末尾.parts.length : 0).toBe(2)
  })

  it('流式开场只有助手（没有用户消息）也能成块', () => {
    const blocks = 分块([a('a1')])
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.kind).toBe('assistant')
  })

  it('空输入返回空数组', () => {
    expect(分块([])).toEqual([])
  })
})

describe('回合收尾', () => {
  it('跑完了的最后一块才盖「已完成」', () => {
    expect(回合收尾(false, undefined)).toBe(true)
  })

  it('★ 还在跑（busy）时最后一块不盖——否则会出现「已完成」+「思考中」同屏', () => {
    expect(回合收尾(true, undefined)).toBe(false)
  })

  it('后面跟着用户消息 ⇒ 这一轮必然已收尾，跑不跑都盖', () => {
    const blocks = 分块([u('1'), a('a1'), u('2')])
    const 用户块 = blocks[2]
    expect(回合收尾(false, 用户块)).toBe(true)
    expect(回合收尾(true, 用户块)).toBe(true)
  })
})
