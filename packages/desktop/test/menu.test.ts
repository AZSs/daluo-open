import { describe, expect, it } from 'vitest'

import { 构造菜单, type 菜单动作 } from '../src/menu.ts'

const 动作: 菜单动作 = {
  关于: () => undefined,
  设置: () => undefined,
  打开工作目录: () => undefined,
  新窗口: () => undefined,
  连远程: () => undefined,
  打开最近: () => undefined,
  打开日志目录: () => undefined,
  在Finder中显示: () => undefined,
  重新加载: () => undefined,
  开发者工具: () => undefined,
  退出: () => undefined,
  放大: () => undefined,
  缩小: () => undefined,
  实际大小: () => undefined,
  全屏: () => undefined,
}

describe('[AC-13] 应用菜单（D-04）', () => {
  it('★ 菜单是**中文**的（Electron 默认菜单是英文，且没有大罗自己的项）', () => {
    const 文 = JSON.stringify(构造菜单(动作))
    expect(文).toContain('关于大罗')
    expect(文).toContain('打开工作目录')
    expect(文).toContain('设置')
    expect(文).toContain('开发者工具')
    expect(文).not.toContain('Toggle Developer Tools') // 英文默认项不该漏进来
  })

  it('★ 每个自定义项**都有 click**（摆了但点不动的菜单项比没有更糟）', () => {
    const 走 = (项们: readonly 未知项[]): void => {
      for (const 项 of 项们) {
        if (Array.isArray(项.submenu)) 走(项.submenu)
        if (项.自定义 === true) expect(typeof 项.click, `「${String(项.label)}」没有 click`).toBe('function')
      }
    }
    走(构造菜单(动作) as unknown as 未知项[])
  })

  it('★ 关键快捷键都在（⌘, / ⌘O / ⌘R / ⌥⌘I / ⌘± / ⌃⌘F / ⌘Q）', () => {
    const 文 = JSON.stringify(构造菜单(动作))
    for (const 键 of ['Cmd+,', 'Cmd+N', 'Cmd+O', 'Cmd+R', 'Alt+Cmd+I', 'Cmd+Plus', 'Cmd+-', 'Cmd+0', 'Ctrl+Cmd+F', 'Cmd+Q', 'Alt+Cmd+R']) {
      expect(文, `缺 ${键}`).toContain(键)
    }
  })

  it('★ 复制/粘贴/撤销这类**走 role 不自己实现**（自己实现会把 macOS 的编辑行为做漏）', () => {
    const 文 = JSON.stringify(构造菜单(动作))
    for (const r of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) expect(文).toContain(`"${r}"`)
  })

  it('★ 最近项目：空列表给一条**不可点**的占位（不许整块消失）', () => {
    const 文 = JSON.stringify(构造菜单(动作, []))
    expect(文).toContain('最近项目')
    expect(文).toContain('（还没有）')
    expect(文).toContain('"enabled":false')
  })

  it('★ 最近项目：点进去调的是**那一个根**（不是恒调同一个）', () => {
    const 收: string[] = []
    const 动作2 = { ...动作, 打开最近: (根: string) => { 收.push(根) } }
    // **递归找**（「最近项目」嵌在「文件」菜单里，只搜顶层会找不到 —— 我第一版就这么错了）
    const 找 = (项们: readonly 未知项[]): 未知项 | undefined => {
      for (const 项 of 项们) {
        if (项.label === '最近项目') return 项
        if (Array.isArray(项.submenu)) {
          const 命中 = 找(项.submenu)
          if (命中 !== undefined) return 命中
        }
      }
      return undefined
    }
    const 项 = 找(构造菜单(动作2, ['/a', '/b']) as unknown as 未知项[])
    const 子们 = (项?.submenu ?? []) as unknown as { label?: string; click?: () => void }[]
    expect(子们.map((s) => s.label)).toEqual(['/a', '/b'])
    for (const s of 子们) s.click?.()
    expect(收).toEqual(['/a', '/b'])
  })

  it('★ 远程清单：空时给一条**不可点**的占位（别整块消失）', () => {
    const 文 = JSON.stringify(构造菜单(动作, [], []))
    expect(文).toContain('远程')
    expect(文).toContain('（在 remotes.json 里加一台）')
    expect(文).toContain('"enabled":false')
  })

  it('★ 远程清单：点某一条 ⇒ 调的是**那一条**（不是恒调第一条）', () => {
    const 收: string[] = []
    const 动作2 = { ...动作, 连远程: (条: { 名称: string }) => { 收.push(条.名称) } }
    const 找 = (项们: readonly 未知项[]): 未知项 | undefined => {
      for (const 项 of 项们) {
        if (项.label === '远程') return 项
        if (Array.isArray(项.submenu)) { const 命中 = 找(项.submenu); if (命中 !== undefined) return 命中 }
      }
      return undefined
    }
    const 项 = 找(构造菜单(动作2, [], [{ 名称: '甲机' }, { 名称: '乙机' }]) as unknown as 未知项[])
    const 子们 = (项?.submenu ?? []) as unknown as { label?: string; click?: () => void }[]
    expect(子们.map((s) => s.label)).toEqual(['甲机', '乙机'])
    for (const s of 子们) s.click?.()
    expect(收).toEqual(['甲机', '乙机'])
  })

  it('★ 调用动作会真的调到（模板是纯函数，动作是注入的）', () => {
    let 次数 = 0
    const 记 = { ...动作, 打开工作目录: () => { 次数 += 1 } }
    const 找 = (项们: readonly 未知项[]): 未知项 | undefined => {
      for (const 项 of 项们) {
        if ((项.label ?? '').startsWith('打开工作目录')) return 项
        if (Array.isArray(项.submenu)) {
          const 命中 = 找(项.submenu)
          if (命中 !== undefined) return 命中
        }
      }
      return undefined
    }
    const 项 = 找(构造菜单(记) as unknown as 未知项[])
    expect(项).toBeDefined()
    ;(项 as unknown as { click: () => void }).click()
    expect(次数).toBe(1)
  })
})

/** 只用于结构化断言的形状（不引 Electron 类型，判据不依赖 Electron 运行时）。 */
interface 未知项 {
  label?: string
  role?: string
  accelerator?: string
  click?: () => void
  自定义?: boolean
  submenu?: 未知项[]
}
