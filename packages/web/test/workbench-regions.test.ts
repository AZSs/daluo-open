import { describe, expect, it, vi } from 'vitest'

import { 创建布局存储, 落盘延迟ms } from '../src/workbench/layoutStore.ts'
import { 判定落点, 过拖动阈值, type 工作台几何 } from '../src/workbench/regions/drop.ts'
import { 布局动作, 定位面板, 规范化, 移除面板, 缺省布局 } from '../src/workbench/regions/model.ts'
import { 保存布局, 清除布局, 读取布局, 布局键 } from '../src/workbench/regions/persist.ts'
import { 取面板定义, 注册表完整 } from '../src/workbench/regions/registry.ts'
import { 面板ids, type 布局 } from '../src/workbench/regions/types.ts'

/** 注入式存储：与 `dock.ts` 的既有测试同款（不碰真 localStorage）。 */
const 假存储 = () => {
  const map = new Map<string, string>()
  return {
    map,
    storage: {
      getItem: (键: string) => map.get(键) ?? null,
      setItem: (键: string, 值: string) => {
        map.set(键, 值)
      },
      removeItem: (键: string) => {
        map.delete(键)
      },
    },
  }
}

/** 右栏有两组（上下各一）：用真实动作搭出来，不手搓结构。 */
const 建双组 = (): 布局 => {
  let 布局 = 布局动作(缺省布局(), { type: 'move', panels: ['diff'], target: { region: 'right' } })
  布局 = 布局动作(布局, { type: 'move', panels: ['rewind'], target: { region: 'right', split: 'after' } })
  return 布局
}

/** 四块面板全在左栏的合法布局（不造 live∩hidden 冲突）。 */
const 左栏四块 = (): 布局 => ({
  ...缺省布局(),
  left: { ...缺省布局().left, panels: ['files', 'term', 'diff', 'rewind'] },
  bottom: { ...缺省布局().bottom, groups: [] },
  hidden: {},
})

const 边界 = { left: 0, top: 0, right: 1000, bottom: 800 }

/** 右栏隐藏时只剩入口条：AC-2 的前提。 */
const 隐藏右栏几何 = (): 工作台几何 => ({
  bounds: 边界,
  regions: [
    { region: 'right', rect: { left: 960, top: 0, right: 1000, bottom: 800 }, groups: [] },
    { region: 'left', rect: { left: 0, top: 0, right: 272, bottom: 800 }, cards: [{ panel: 'files', 中线: 100 }] },
  ],
  entries: [{ region: 'right', rect: { left: 960, top: 0, right: 1000, bottom: 800 } }],
})

const 右栏几何 = (面板: readonly string[]): 工作台几何 => ({
  bounds: 边界,
  regions: [
    {
      region: 'right',
      rect: { left: 600, top: 0, right: 1000, bottom: 800 },
      groups: [
        {
          id: 'g1',
          rect: { left: 600, top: 0, right: 1000, bottom: 800 },
          标签条: { left: 600, top: 0, right: 1000, bottom: 30 },
          标签: 面板.map((id, 索引) => ({ panel: id as 布局['right']['groups'][number]['active'], 中线: 650 + 索引 * 50 })),
        },
      ],
    },
  ],
})

const 右栏双组几何 = (): 工作台几何 => ({
  bounds: 边界,
  regions: [
    {
      region: 'right',
      rect: { left: 600, top: 0, right: 1000, bottom: 800 },
      groups: [
        { id: 'g1', rect: { left: 600, top: 0, right: 1000, bottom: 400 } },
        { id: 'g2', rect: { left: 600, top: 400, right: 1000, bottom: 800 } },
      ],
    },
  ],
})

describe('工作台多区域：位置树与回程地址', () => {
  it('[AC-1] ★ 缺省布局：左 272 / rail 320 / 右底隐藏，每个面板要么 live 要么有回程', () => {
    const 布局 = 缺省布局()
    expect(布局.left).toMatchObject({ visible: true, width: 272 })
    expect(布局.rail).toMatchObject({ mode: 'hidden', lastMode: 'expanded', width: 320 })
    expect(布局.right).toMatchObject({ visible: false, groups: [] })
    expect(布局.bottom).toMatchObject({ visible: false, expanded: false })
    for (const id of 面板ids) expect(定位面板(布局, id) ?? 布局.hidden[id]).toBeTruthy()
    expect(注册表完整()).toBe(true)
  })

  it('[AC-2] ★ 拖到隐藏右栏的入口条：判定给 right，提交后建组并显形', () => {
    const 落点 = 判定落点({ x: 980, y: 400 }, 隐藏右栏几何(), ['diff'])
    expect(落点).toEqual({ region: 'right' })
    const 布局 = 布局动作(缺省布局(), { type: 'move', panels: ['diff'], target: 落点! })
    expect(布局.right.visible).toBe(true)
    expect(布局.right.groups).toHaveLength(1)
    expect(布局.right.groups[0]!.active).toBe('diff')
    expect(定位面板(布局, 'diff')).toEqual({ region: 'right', groupId: 布局.right.groups[0]!.id, index: 0 })
  })

  it('[AC-3] ★ 标签条中线决定插入索引，并接上 move 验证最终顺序', () => {
    let 布局 = 布局动作(缺省布局(), { type: 'move', panels: ['diff'], target: { region: 'right' } })
    布局 = 布局动作(布局, { type: 'move', panels: ['term'], target: { region: 'right', index: 1 } })
    expect(布局.right.groups[0]!.panels).toEqual(['diff', 'term'])

    const 几何 = 右栏几何(['diff', 'term'])
    expect(判定落点({ x: 699, y: 10 }, 几何, ['rewind'])).toEqual({ region: 'right', groupId: 'g1', index: 1 })
    const 下一 = 布局动作(布局, { type: 'move', panels: ['rewind'], target: 判定落点({ x: 699, y: 10 }, 几何, ['rewind'])! })
    expect(下一.right.groups[0]!.panels).toEqual(['diff', 'rewind', 'term'])
  })

  it('[AC-4] ★ 索引按移除前的空隙算，移除后不偏移一格', () => {
    const 下一 = 布局动作(左栏四块(), { type: 'move', panels: ['term'], target: { region: 'left', index: 3 } })
    expect(下一.left.panels).toEqual(['files', 'diff', 'term', 'rewind'])
  })

  it('[AC-5] ★ 已两组时外缘只选现有组，且比例保持（不是被重置成 0.5）', () => {
    expect(判定落点({ x: 800, y: 3 }, 右栏双组几何(), ['files'])).toEqual({ region: 'right', groupId: 'g1' })
    expect(判定落点({ x: 800, y: 797 }, 右栏双组几何(), ['files'])).toEqual({ region: 'right', groupId: 'g2' })

    let 布局 = 布局动作(建双组(), { type: 'resize', region: 'right', ratio: 0.3 })
    expect(布局.right.ratio).toBe(0.3)
    布局 = 布局动作(布局, { type: 'move', panels: ['files'], target: { region: 'right', split: 'after' } })
    expect(布局.right.groups).toHaveLength(2)
    expect(布局.right.ratio).toBe(0.3)
  })

  it('[AC-6] ★ 反序重开仍还原原顺序；隐藏留卡片、关闭删卡片', () => {
    let 布局 = 左栏四块()
    布局 = 布局动作(布局, { type: 'move', panels: ['diff'], target: { region: 'right' } })
    布局 = 布局动作(布局, { type: 'move', panels: ['rewind'], target: { region: 'right', index: 1 } })
    expect(布局.left.panels).toEqual(['files', 'term'])

    布局 = 布局动作(布局, { type: 'hide', panels: ['files'] })
    布局 = 布局动作(布局, { type: 'hide', panels: ['term'] })
    expect(布局.left.panels).toEqual([])
    expect(布局.cards.files).toBeDefined()

    布局 = 布局动作(布局, { type: 'open', panel: 'term' })
    expect(布局.left.panels).toEqual(['term'])
    布局 = 布局动作(布局, { type: 'open', panel: 'files' })
    expect(布局.left.panels).toEqual(['files', 'term'])

    expect(移除面板(布局, ['files']).cards.files).toBeUndefined()
  })

  it('[AC-7] ★ 区域变空即收敛隐藏，但尺寸保留', () => {
    let 布局 = 布局动作(建双组(), { type: 'resize', region: 'right', size: 520 })
    expect(布局.right.size).toBe(520)
    布局 = 布局动作(布局, { type: 'move', panels: ['diff'], target: { region: 'left' } })
    布局 = 布局动作(布局, { type: 'move', panels: ['rewind'], target: { region: 'left' } })
    expect(布局.right.groups).toHaveLength(0)
    expect(布局.right.visible).toBe(false)
    expect(布局.right.size).toBe(520)
  })

  it('[AC-8] ★ 空区域：会话内保持打开，保存后再读回则收敛为隐藏', () => {
    let 布局 = 布局动作(缺省布局(), { type: 'region', region: 'right', visible: true })
    布局 = 布局动作(布局, { type: 'region', region: 'bottom', visible: true })
    expect(布局.right.visible).toBe(true)

    const { storage } = 假存储()
    expect(保存布局(布局, storage)).toBe(true)
    expect(读取布局(storage).right.visible).toBe(false)
  })
})

describe('工作台多区域：反序列化边界', () => {
  it('[AC-9] ★ version 不是 1 时整包丢弃回默认，不部分恢复', () => {
    expect(规范化({ version: 2, left: { visible: false, width: 400, panels: ['term'] } })).toEqual(缺省布局())
  })

  it('[AC-10] ★ 越界尺寸与比例被夹紧、NaN 取缺省，不抛', () => {
    const 布局 = 规范化({ version: 1, left: { width: 999, ratio: 1.5 }, right: { size: 10 }, bottom: {} })
    expect(布局.left.width).toBe(400)
    expect(布局.left.ratio).toBe(0.85)
    expect(布局.right.size).toBe(320)
    expect(布局.bottom.size).toBe(240)
    expect(布局.cards.term.height).toBe(240)
    expect(规范化({ version: 1, left: { width: Number.NaN } }).left.width).toBe(272)
  })

  it('[AC-11] ★ 未知 id 丢弃、重复只留第一个，其余已注册面板不受影响', () => {
    const 布局 = 规范化({ version: 1, left: { panels: ['files', 'bogus', 'files', 'term'] } })
    expect(布局.left.panels).toEqual(['files', 'term'])
    expect(布局.hidden.diff).toEqual({ region: 'right' })
    expect(布局.hidden.rewind).toEqual({ region: 'right' })
  })

  it('[AC-12] ★ 保存再读回等价；storage 抛错不抛异常、回缺省', () => {
    const { storage } = 假存储()
    const 布局 = 规范化(布局动作(缺省布局(), { type: 'move', panels: ['diff'], target: { region: 'right' } }))
    expect(保存布局(布局, storage)).toBe(true)
    expect(storage.getItem(布局键)).not.toBeNull()
    expect(读取布局(storage)).toEqual(布局)

    const 坏存储 = {
      getItem: () => {
        throw new Error('nope')
      },
      setItem: () => {
        throw new Error('nope')
      },
      removeItem: () => {
        throw new Error('nope')
      },
    }
    expect(保存布局(布局, 坏存储)).toBe(false)
    expect(读取布局(坏存储)).toEqual(缺省布局())
    expect(清除布局(坏存储)).toBe(false)
  })

  it('[AC-13] ★ 锁定只拦移动与改尺寸；语义未变的动作返回入参同一引用', () => {
    const 布局 = 布局动作(缺省布局(), { type: 'move', panels: ['diff'], target: { region: 'right' } })
    const 组id = 布局.right.groups[0]!.id

    expect(布局动作(布局, { type: 'move', panels: ['files'], target: { region: 'right' } }, true)).toBe(布局)
    expect(布局动作(布局, { type: 'resize', region: 'left', size: 300 }, true)).toBe(布局)
    expect(布局动作(布局, { type: 'hide', panels: ['files'] }, true)).not.toBe(布局)

    // no-op 的三条真实路径（不是 locked 早退）：激活已在激活的面板、同值 resize、同值 card。
    expect(布局动作(布局, { type: 'activate', groupId: 组id, panel: 'diff' })).toBe(布局)
    expect(布局动作(布局, { type: 'resize', region: 'left', size: 布局.left.width })).toBe(布局)
    expect(布局动作(布局, { type: 'card', panel: 'files', collapsed: false })).toBe(布局)
  })

  it('[AC-14] ★ 折叠卡排到展开卡之后（规范化与派发两条路径都生效）；摘要纯函数可测', () => {
    let 布局 = 布局动作(缺省布局(), { type: 'move', panels: ['term'], target: { region: 'left', index: 1 } })
    布局 = 布局动作(布局, { type: 'card', panel: 'files', collapsed: true })
    expect(布局.left.panels).toEqual(['sessions', 'term', 'files'])

    const 载入 = 规范化({ version: 1, left: { panels: ['files', 'term'] }, cards: { files: { collapsed: true } } })
    expect(载入.left.panels).toEqual(['term', 'files'])

    expect(取面板定义('diff')?.摘要?.({ 增行: 3, 删行: 1 })?.text).toBe('+3 −1')
    expect(取面板定义('term')?.摘要?.({ 终端运行中: true })?.text).toBe('运行中')
    expect(取面板定义('files')?.摘要?.({})).toBeNull()
  })

  it('[AC-15] ★ 位移不到 6px 不算拖动，达到才算', () => {
    expect(过拖动阈值({ x: 0, y: 0 }, { x: 3, y: 3 })).toBe(false)
    expect(过拖动阈值({ x: 0, y: 0 }, { x: 6, y: 0 })).toBe(true)
  })
})

describe('工作台多区域：数据契约与区域覆盖', () => {
  it('契约：live 唯一、hidden 与 live 互斥、组上限 2、active 合法、cards 完整', () => {
    const 布局 = 规范化({
      version: 1,
      right: {
        groups: [
          { id: 'a', panels: ['files'] },
          { id: 'b', panels: ['term'] },
          { id: 'c', panels: ['diff'] },
        ],
      },
      hidden: { files: { region: 'left', index: 0 } },
    })
    expect(布局.right.groups).toHaveLength(2)
    expect(布局.right.groups[1]!.panels).toEqual(['term', 'diff'])
    // live 与 hidden 互斥：files 已经在 right 的组里，回程地址必须被清掉
    expect(布局.hidden.files).toBeUndefined()
    for (const 组 of 布局.right.groups) expect(组.panels).toContain(组.active)
    for (const id of 面板ids) expect(布局.cards[id]).toBeDefined()
  })

  it('rail 与 bottom：移动、模式、隐藏与重开都有位置语义', () => {
    let 布局 = 布局动作(缺省布局(), { type: 'move', panels: ['diff'], target: { region: 'rail', index: 0 } })
    expect(定位面板(布局, 'diff')).toEqual({ region: 'rail', index: 0 })
    布局 = 布局动作(布局, { type: 'railMode', mode: 'compact' })
    expect(布局.rail).toMatchObject({ mode: 'compact', lastMode: 'compact' })
    布局 = 布局动作(布局, { type: 'hide', panels: ['diff'] })
    expect(布局.rail.panels).toEqual([])
    布局 = 布局动作(布局, { type: 'open', panel: 'diff' })
    expect(布局.rail.panels).toEqual(['diff'])
    expect(布局.rail.mode).toBe('compact')

    布局 = 布局动作(布局, { type: 'bottomExpanded', expanded: true })
    expect(布局.bottom).toMatchObject({ visible: true, expanded: true })
  })

  it('落点 index 为 NaN 时按末尾处理（splice(NaN) 会静默插到 0）', () => {
    const 布局 = 左栏四块()
    const 下一 = 布局动作(布局, { type: 'move', panels: ['term'], target: { region: 'left', index: Number.NaN } })
    expect(下一.left.panels).toEqual(['files', 'diff', 'rewind', 'term'])
  })

  it('apply 是整树替换入口，必须过规范化：越界尺寸、超两组、缺 cards 都被纠正', () => {
    const 坏 = {
      version: 1,
      left: { width: 9999, panels: ['files'] },
      right: {
        size: 1,
        groups: [
          { id: 'a', panels: ['diff'] },
          { id: 'b', panels: ['term'] },
          { id: 'c', panels: ['rewind'] },
        ],
      },
      cards: {},
      hidden: {},
    } as unknown as 布局
    const 布局 = 布局动作(缺省布局(), { type: 'apply', layout: 坏 })
    expect(布局.left.width).toBe(400)
    expect(布局.right.size).toBe(320)
    expect(布局.right.groups).toHaveLength(2)
    for (const id of 面板ids) expect(布局.cards[id]).toBeDefined()
  })

  it('[AC-16] ★ 200ms 内连续改动只落盘一次；边界 flush 立即落盘且幂等', () => {
    vi.useFakeTimers()
    try {
      const 落盘s: 布局[] = []
      const 存储 = 创建布局存储({
        落盘: (布局) => {
          落盘s.push(布局)
          return true
        },
      })
      const 甲 = 缺省布局()
      const 乙 = 布局动作(甲, { type: 'region', region: 'right', visible: true })
      存储.保存(甲)
      存储.保存(乙)
      expect(落盘s).toHaveLength(0)
      vi.advanceTimersByTime(落盘延迟ms - 1)
      expect(落盘s).toHaveLength(0)
      vi.advanceTimersByTime(1)
      expect(落盘s).toHaveLength(1)
      expect(落盘s[0]).toBe(乙)
      expect(存储.待写()).toBe(false)

      // 页面隐藏/卸载时调的就是这一条：不等定时器。
      存储.保存(甲)
      expect(存储.立即落盘()).toBe(true)
      expect(落盘s).toHaveLength(2)
      expect(落盘s[1]).toBe(甲)
      expect(存储.立即落盘()).toBe(true)
      expect(落盘s).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
