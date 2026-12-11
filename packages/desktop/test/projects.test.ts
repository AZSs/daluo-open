import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { 最近项目上限, 记入最近, 解析最近, 序列化最近, 窗口标题, 项目名 } from '../src/projects.ts'

describe('[AC-19] 最近项目（D-09）', () => {
  it('★ 新项目放首位；重复出现的**不重复**、只移到首位', () => {
    expect(记入最近(['/a', '/b'], '/c')).toEqual(['/c', '/a', '/b'])
    expect(记入最近(['/a', '/b'], '/b')).toEqual(['/b', '/a'])
  })

  it('★ 已经在首位 ⇒ 列表**完全不变**（不搅乱顺序）', () => {
    expect(记入最近(['/a', '/b'], '/a')).toEqual(['/a', '/b'])
  })

  it('★ 超过上限就截断，且**新的一定留着**', () => {
    const 旧 = Array.from({ length: 最近项目上限 }, (_, i) => `/p${String(i)}`)
    const 新 = 记入最近(旧, '/new')
    expect(新).toHaveLength(最近项目上限)
    expect(新[0]).toBe('/new')
    expect(新).not.toContain(`/p${String(最近项目上限 - 1)}`)
  })

  it('★ 空根不记（拖了个空白字符串进来不该污染列表）', () => {
    expect(记入最近(['/a'], '   ')).toEqual(['/a'])
  })

  it('★ 读不回来就当空：坏 JSON / 不是数组 / 混着非字符串', () => {
    expect(解析最近(undefined)).toEqual([])
    expect(解析最近('{')).toEqual([])
    expect(解析最近('{"a":1}')).toEqual([])
    expect(解析最近('["/a", 3, null, "/b"]')).toEqual(['/a', '/b'])
  })

  it('★ 往返：写出去再读回来是同一个列表', () => {
    const l = ['/a', '/b', '/c']
    expect(解析最近(序列化最近(l))).toEqual(l)
  })

  it('★ 项目名取末段目录；根目录没有名字 ⇒ 用产品名（不产出「 — 大罗」）', () => {
    expect(项目名('/Users/me/repo')).toBe('repo')
    expect(项目名('/Users/me/repo/')).toBe('repo')
    expect(项目名('/')).toBe('大罗')
  })

  it('★ 窗口标题：有项目就带名字；没有就只有产品名', () => {
    expect(窗口标题('repo')).toBe('repo — 大罗')
    expect(窗口标题('')).toBe('大罗')
    expect(窗口标题(null)).toBe('大罗')
    expect(窗口标题(undefined)).toBe('大罗')
    expect(窗口标题('大罗')).toBe('大罗')
  })
})

/**
 * `V-09` AC-5：**最近项目只保留本机仍存在的目录**——但检查必须发生在用户点开时。
 *
 * 远端根、被删目录留在菜单里，点开会以本地 host 打开一个错误工作区；点的那一下过滤并明确报错。
 * **不能在启动时 stat 路径**：最近项目可能在 `~/Documents` / `~/Desktop`，会无端触发 macOS TCC 授权。
 */
describe('[AC-5] 最近项目：过滤本机不存在的目录（用户点开时）', () => {
  it('★ 只留存在且非空的项（远端根/被删目录不进菜单）', async () => {
    const { 过滤仍存在 } = await import('../src/projects.ts')
    const 存在 = (p: string): boolean => p === '/本机/a' || p === '/本机/b'
    expect(过滤仍存在(['/本机/a', '/远端/不存在', '  ', '/本机/b'], 存在)).toEqual(['/本机/a', '/本机/b'])
    expect(过滤仍存在([], 存在)).toEqual([])
  })

  it('★ 启动读取最近项目不得检查路径存在（否则会在 ~/Documents 触发 TCC）', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
    const 起 = main.indexOf('const 读最近 =')
    const 止 = main.indexOf('let 最近列表 =', 起)
    expect(起).toBeGreaterThan(0)
    expect(止).toBeGreaterThan(起)
    const 读块 = main.slice(起, 止)
    expect(读块, '启动只读 JSON；存在性检查移到切到项目那一下').not.toContain('过滤仍存在')
    expect(读块).not.toContain('existsSync(路径)')
    expect(main).toContain('过滤仍存在(最近列表)')
    expect(main).toContain('if (!existsSync(根))')
  })
})
