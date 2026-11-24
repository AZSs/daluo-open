import { describe, expect, it } from 'vitest'

import { pathOfInput, relToRoot, 窗口包含行, 首个加载窗口 } from '../src/openFile.ts'

/**
 * 工具行「看文件」→ 打开右栏预览并定位行（GitHub issue #89 的 Web 部分）。
 *
 * 这里钉纯函数（本仓 Web 判据的既有形态：组件只负责画，判定都在可单测的函数里）：
 * ① 从**结构化入参**取路径/行号（不从正文猜——旧实现 `pathOfInput` 同款纪律）；
 * ② 绝对路径 → 工作区相对（`/file?path=` 收的是相对路径）；
 * ③ 目标行落在首次加载窗口内（不从第 1 行起翻 400 行）。
 */
describe('工具入参 → 打开目标（issue #89）', () => {
  it('★ 认结构化路径字段与行号字段；取不到返回 null（不猜）', () => {
    expect(pathOfInput({ path: '/repo/a.ts', line: 12 })).toEqual({ path: '/repo/a.ts', line: 12 })
    expect(pathOfInput({ file_path: 'b.ts', start_line: 3 })).toEqual({ path: 'b.ts', line: 3 })
    expect(pathOfInput({ filePath: 'c.ts', startLine: 7 })).toEqual({ path: 'c.ts', line: 7 })
    expect(pathOfInput({ notebook_path: 'd.ipynb' })).toEqual({ path: 'd.ipynb', line: 0 })
    expect(pathOfInput({ path: 'e.ts', offset: 5 })).toEqual({ path: 'e.ts', line: 5 })
    expect(pathOfInput({ command: 'cat /repo/a.ts' }), '不猜正文里的路径').toBeNull()
    expect(pathOfInput({ path: '' })).toBeNull()
    expect(pathOfInput(null)).toBeNull()
  })

  it('★ 行号只收正整数（小数向下取整；0/负数/字符串忽略）', () => {
    expect(pathOfInput({ path: 'a.ts', line: 12.9 })?.line).toBe(12)
    expect(pathOfInput({ path: 'a.ts', line: 0 })?.line).toBe(0)
    expect(pathOfInput({ path: 'a.ts', line: '12' })?.line).toBe(0)
  })

  it('★ 绝对路径 → 工作区相对；不在根内原样返回（交给服务端路径门拒）', () => {
    expect(relToRoot('/repo/packages/a.ts', '/repo')).toBe('packages/a.ts')
    expect(relToRoot('/repo/packages/a.ts', '/repo/')).toBe('packages/a.ts')
    expect(relToRoot('/other/a.ts', '/repo')).toBe('/other/a.ts')
    expect(relToRoot('packages/a.ts', '/repo'), '本来就是相对路径：原样').toBe('packages/a.ts')
    expect(relToRoot('/repo/a.ts', '')).toBe('/repo/a.ts')
  })

  it('★ 首个窗口 = 目标行往前留 1/4 页（目标行必在窗口内）；边界行不越界', () => {
    expect(首个加载窗口(1, 400)).toBe(1)
    expect(首个加载窗口(1200, 400)).toBe(1100)
    expect(首个加载窗口(1200, 400) + 400 - 1).toBeGreaterThanOrEqual(1200)
    expect(首个加载窗口(0, 400)).toBe(1)
    expect(首个加载窗口(9999, 400)).toBe(9899)
  })

  it('★ 窗口包含行：闭区间且容错空窗口', () => {
    expect(窗口包含行(1100, 400, 1200)).toBe(true)
    expect(窗口包含行(1100, 400, 1099)).toBe(false)
    expect(窗口包含行(1100, 0, 1100)).toBe(false)
  })
})
