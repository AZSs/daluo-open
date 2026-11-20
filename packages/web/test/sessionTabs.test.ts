import { describe, expect, it } from 'vitest'

import { 关闭后激活, 加页签, 关页签, 页签上限, 存页签, 读页签, 页签存储键 } from '../src/sessionTabs.ts'
import type { StorageLike } from '../src/dock.ts'

/** 会话页签（P1-73 子项的纯状态）：打开/关闭/落点/持久化。 */
function 假存储(初始: Record<string, string> = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map(Object.entries(初始))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) },
  }
}

describe('会话页签', () => {
  it('打开：去重、保持原位置、非法名忽略、超出上限丢最旧', () => {
    expect(加页签([], 's-a.jsonl')).toEqual(['s-a.jsonl'])
    expect(加页签(['s-a.jsonl'], 's-a.jsonl')).toEqual(['s-a.jsonl'])
    expect(加页签(['s-a.jsonl', 's-b.jsonl'], 's-a.jsonl')).toEqual(['s-a.jsonl', 's-b.jsonl'])
    expect(加页签([], '../x.jsonl')).toEqual([])
    expect(加页签([], 'noext')).toEqual([])
    let list: string[] = []
    for (let i = 0; i < 页签上限 + 2; i += 1) list = 加页签(list, `s-${String(i)}.jsonl`)
    expect(list).toHaveLength(页签上限)
    expect(list[0]).toBe('s-2.jsonl')
  })

  it('★ 关闭后的落点：关非当前不变；关当前取右邻，没有右邻取左邻，空了回 null', () => {
    expect(关闭后激活(['a.jsonl', 'b.jsonl'], 'b.jsonl', 'a.jsonl')).toBe('a.jsonl')
    expect(关闭后激活(['a.jsonl', 'b.jsonl', 'c.jsonl'], 'b.jsonl', 'b.jsonl')).toBe('c.jsonl')
    expect(关闭后激活(['a.jsonl', 'b.jsonl'], 'b.jsonl', 'b.jsonl')).toBe('a.jsonl')
    expect(关闭后激活(['a.jsonl'], 'a.jsonl', 'a.jsonl')).toBeNull()
    expect(关页签(['a.jsonl', 'b.jsonl'], 'a.jsonl')).toEqual(['b.jsonl'])
  })

  it('持久化：坏 JSON/非法项丢掉；存后能读回', () => {
    expect(读页签(null)).toEqual([])
    const 坏 = 假存储({ [页签存储键]: 'not json' })
    expect(读页签(坏)).toEqual([])
    const 混合 = 假存储({ [页签存储键]: JSON.stringify(['s-a.jsonl', 'x', 's-a.jsonl', 's-b.jsonl']) })
    expect(读页签(混合)).toEqual(['s-a.jsonl', 's-b.jsonl'])
    const 存 = 假存储()
    存页签(存, ['s-a.jsonl'])
    expect(读页签(存)).toEqual(['s-a.jsonl'])
  })
})
