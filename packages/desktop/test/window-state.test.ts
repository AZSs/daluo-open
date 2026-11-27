import { describe, expect, it } from 'vitest'

import { 收敛到可见屏, 解析窗口状态, 序列化窗口状态, 窗口状态文件 } from '../src/window-state.ts'

/** 一块屏幕（macOS 的 workArea：不含菜单栏/程序坞）。 */
const 屏 = (x: number, y: number, width: number, height: number): { x: number; y: number; width: number; height: number } => ({ x, y, width, height })

describe('[AC-11] 窗口状态：解析与序列化（D-04）', () => {
  it('★ 缺省 / 坏 JSON / 字段缺失 ⇒ undefined（读不懂就当没有，不许拿半个状态去摆窗口）', () => {
    expect(解析窗口状态(undefined)).toBeUndefined()
    expect(解析窗口状态('')).toBeUndefined()
    expect(解析窗口状态('{')).toBeUndefined()
    expect(解析窗口状态('{}')).toBeUndefined()
    expect(解析窗口状态('{"width":800}')).toBeUndefined() // 缺 height
    expect(解析窗口状态('{"width":"800","height":600}')).toBeUndefined() // 类型不对
    expect(解析窗口状态('{"width":NaN,"height":600}')).toBeUndefined()
  })

  it('★ 合法状态读得回；序列化后能再读回（往返）', () => {
    const 原 = { x: 100, y: 60, width: 1280, height: 800, maximized: true }
    const 文 = 序列化窗口状态(原)
    expect(解析窗口状态(文)).toEqual(原)
  })

  it('★ 尺寸有个下限（0 或负数会让窗口变成一条线，macOS 上再也拖不回来）', () => {
    expect(解析窗口状态('{"width":0,"height":600}')).toBeUndefined()
    expect(解析窗口状态('{"width":-100,"height":600}')).toBeUndefined()
  })

  it('★ 状态文件落在应用数据目录下的固定名字（不是 cwd，cwd 会随每次启动变）', () => {
    expect(窗口状态文件('/data/daluo')).toBe('/data/daluo/window-state.json')
  })
})

describe('[AC-12] 窗口状态：换显示器后不许把窗口摆到屏幕外（D-04）', () => {
  const 主屏 = 屏(0, 0, 1512, 900)

  it('★ 完全在屏幕外（比如外接屏拔了）⇒ 收回到**某块**可见屏里', () => {
    const 外接 = 屏(3000, 0, 1920, 1080)
    const 状态 = { x: 3200, y: 100, width: 1200, height: 700, maximized: false }
    // 外接屏还在 ⇒ 停在它上面是对的（不该无理由搬到主屏）
    const 结果 = 收敛到可见屏(状态, [主屏, 外接])
    expect(结果.x).toBeGreaterThanOrEqual(外接.x)
    expect(结果.x + 结果.width).toBeLessThanOrEqual(外接.x + 外接.width)
    // 拔掉外接屏之后 ⇒ 必须收回到主屏
    const 只有主屏 = 收敛到可见屏(状态, [主屏])
    expect(只有主屏.x, '★ 窗口摆到屏幕外 = 用户再也看不到它（只能靠系统「移到屏幕」抢救）').toBeGreaterThanOrEqual(主屏.x)
    expect(只有主屏.x + 只有主屏.width).toBeLessThanOrEqual(主屏.x + 主屏.width)
    expect(只有主屏.y + 只有主屏.height).toBeLessThanOrEqual(主屏.y + 主屏.height)
  })

  it('★ 部分在外 ⇒ 平移回来，**不缩尺寸**（缩了等于替他改窗口大小）', () => {
    const 状态 = { x: 1400, y: 800, width: 800, height: 600, maximized: false }
    const 结果 = 收敛到可见屏(状态, [主屏])
    expect(结果.width, '尺寸不该被改').toBe(800)
    expect(结果.height).toBe(600)
    expect(结果.x + 结果.width).toBeLessThanOrEqual(主屏.x + 主屏.width)
    expect(结果.y + 结果.height).toBeLessThanOrEqual(主屏.y + 主屏.height)
  })

  it('★ 窗口比屏幕还大 ⇒ 收到屏幕大小（否则标题栏跑到屏幕外，拖不动）', () => {
    const 状态 = { x: 0, y: 0, width: 4000, height: 3000, maximized: false }
    const 结果 = 收敛到可见屏(状态, [主屏])
    expect(结果.width).toBeLessThanOrEqual(主屏.width)
    expect(结果.height).toBeLessThanOrEqual(主屏.height)
  })

  it('★ 本来就合法 ⇒ 原样返回（不许无缘无故挪别人的窗口）', () => {
    const 状态 = { x: 100, y: 60, width: 1200, height: 700, maximized: false }
    expect(收敛到可见屏(状态, [主屏])).toEqual(状态)
  })

  it('★ 一个屏幕都读不到（显示器全拔/headless）⇒ 给个安全缺省，不是掷异常', () => {
    const 结果 = 收敛到可见屏({ x: 100, y: 60, width: 1200, height: 700, maximized: false }, [])
    expect(结果.width).toBeGreaterThan(0)
    expect(结果.height).toBeGreaterThan(0)
  })
})
