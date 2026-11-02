/**
 * 模型座（`composer/models.ts`）判据：芯片文案、两级菜单的行表、点一行交给 `store.switchModel` 的参数、
 * 以及「向上开」的落点换算（页面根 `zoom: var(--ui-scale)` ⇒ rect 要除回布局空间）。
 */
import { describe, expect, it } from 'vitest'

import {
  hasModelRow,
  modelMenuRootValue,
  modelMenuRows,
  modelMenuStyle,
  modelSeatLabel,
  pickModelRow,
  toLayoutRect,
  windowBadge,
} from '../../src/composer/models.ts'
import { fakeGroup } from './fixtures.ts'

const 目录 = [
  fakeGroup({
    id: 'zhipu',
    name: '智谱',
    active: true,
    models: [
      { name: 'glm-5.3', contextWindowTokens: '200000' },
      { name: 'glm-4.6', contextWindowTokens: '128000' },
    ],
  }),
  fakeGroup({
    id: 'minimax',
    name: 'MiniMax',
    failure: '连不上',
    models: [{ name: 'MiniMax-M3', contextWindowTokens: '1000000' }],
  }),
]

describe('windowBadge', () => {
  it('整千整百万用紧凑写法，否则原样', () => {
    expect(windowBadge('1000000')).toBe('1M')
    expect(windowBadge(200_000)).toBe('200K')
    expect(windowBadge('128000')).toBe('128K')
    expect(windowBadge('8000')).toBe('8K')
    expect(windowBadge('1500')).toBe('1500') // 不是整千：原样（别四舍五入成 1.5K 的假精确）
  })

  it('空/非法/非正 ⇒ 空串（不印一个假徽章）', () => {
    expect(windowBadge('')).toBe('')
    expect(windowBadge('abc')).toBe('')
    expect(windowBadge(0)).toBe('')
    expect(windowBadge(-1)).toBe('')
  })
})

describe('modelSeatLabel（芯片文案）', () => {
  it('活动组里的模型：名字 + 窗口徽章，不写提供方', () => {
    expect(modelSeatLabel(目录, 'glm-5.3')).toBe('glm-5.3（200K）')
  })

  it('只在非活动组里：补出提供方名（同名模型可能出现在多家）', () => {
    expect(modelSeatLabel(目录, 'MiniMax-M3')).toBe('MiniMax-M3（1M） · MiniMax')
  })

  it('目录里找不到该模型：只写名字（不编提供方）', () => {
    expect(modelSeatLabel(目录, 'unknown-model')).toBe('unknown-model')
  })

  it('还没有当前模型：写「模型」占位', () => {
    expect(modelSeatLabel([], null)).toBe('模型')
    expect(modelSeatLabel(目录, null)).toBe('模型')
  })
})

describe('modelMenuRows：分组 + 失败如实 + 当前项 ✓ + 过滤', () => {
  it('失败行在前、分组标题带（当前）、当前模型打勾', () => {
    const rows = modelMenuRows(目录, '', 'glm-5.3')
    expect(rows.map((row) => row.kind)).toEqual(['head', 'model', 'model', 'warn', 'head', 'model'])
    const warn = rows[0]
    expect(warn?.kind).toBe('head')
    const failure = rows[3]
    expect(failure).toEqual({ kind: 'warn', provider: 'MiniMax', text: 'MiniMax 目录取不到：连不上' })
    const current = rows[1]
    expect(current).toMatchObject({ kind: 'model', model: 'glm-5.3', checked: true, badge: '200K' })
    const other = rows[2]
    expect(other).toMatchObject({ kind: 'model', model: 'glm-4.6', checked: false, badge: '128K' })
    expect(rows[4]).toMatchObject({ kind: 'head', text: 'MiniMax', active: false })
  })

  it('过滤按模型名（不区分大小写、子串）；空组整组收起', () => {
    const rows = modelMenuRows(目录, 'MINIMAX', 'glm-5.3')
    expect(rows.map((row) => row.kind)).toEqual(['warn', 'head', 'model'])
    expect(rows[2]).toMatchObject({ model: 'MiniMax-M3', providerId: 'minimax', providerName: 'MiniMax' })
  })

  it('过滤没命中任何模型：分组标题收起，但失败行仍如实摆着（旧页同款：warn 先于过滤入表）', () => {
    expect(modelMenuRows(目录, 'zzz', null)).toEqual([{ kind: 'warn', provider: 'MiniMax', text: 'MiniMax 目录取不到：连不上' }])
    expect(hasModelRow(modelMenuRows(目录, 'zzz', null))).toBe(false)
    expect(modelMenuRows([], 'zzz', null)).toEqual([])
  })

  it('目录为空：没有可画的行（画空态）', () => {
    expect(hasModelRow(modelMenuRows([], '', null))).toBe(false)
  })

  it('根 pane 的当前值 = 芯片文案（同一个来源）', () => {
    expect(modelMenuRootValue(目录, 'glm-5.3')).toBe(modelSeatLabel(目录, 'glm-5.3'))
  })
})

describe('pickModelRow：点一行要交给 store.switchModel 的三个参数', () => {
  it('模型行给出 provider id / 名 / 模型名', () => {
    const rows = modelMenuRows(目录, 'glm-4', null)
    const row = rows.find((candidate) => candidate.kind === 'model')
    expect(row).toBeDefined()
    expect(pickModelRow(row ?? { kind: 'warn', provider: '', text: '' })).toEqual({
      provider: 'zhipu',
      providerName: '智谱',
      model: 'glm-4.6',
    })
  })

  it('分组标题/失败行不可点', () => {
    expect(pickModelRow({ kind: 'head', provider: '智谱', text: '智谱（当前）', active: true })).toBeNull()
    expect(pickModelRow({ kind: 'warn', provider: 'MiniMax', text: 'x' })).toBeNull()
  })
})

describe('落点换算：视觉坐标 → 布局空间', () => {
  it('toLayoutRect 除以当前缩放', () => {
    expect(toLayoutRect({ left: 200, top: 400, right: 300, bottom: 440 }, 2)).toEqual({
      left: 100,
      top: 200,
      right: 150,
      bottom: 220,
    })
  })

  it('非法缩放按 1 处理（不把菜单推到屏幕外）', () => {
    expect(toLayoutRect({ left: 10, top: 20, right: 30, bottom: 40 }, 0).left).toBe(10)
    expect(toLayoutRect({ left: 10, top: 20, right: 30, bottom: 40 }, Number.NaN).top).toBe(20)
  })

  it('模型菜单向上开：bottom = 布局视口高 - 按钮 top + 6，宽度 320', () => {
    // scale=2：按钮视觉 top=700 ⇒ 布局 top=350；视口 1000 ⇒ 布局视口 500
    const style = modelMenuStyle({ left: 100, top: 700, right: 220, bottom: 740 }, 1000, 2)
    expect(style).toEqual({ left: 50, bottom: 156, width: 320 })
  })

  it('贴左边时不出现负 left', () => {
    const style = modelMenuStyle({ left: -20, top: 700, right: 40, bottom: 740 }, 1000, 1)
    expect(style.left).toBe(0)
  })
})
