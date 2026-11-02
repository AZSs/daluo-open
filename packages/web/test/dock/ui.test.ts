import { beforeAll, describe, expect, it } from 'vitest'

/**
 * 组件外布局状态的读写（`Dock` 无 props 的支点）：
 * 首次访问从 localStorage 读三把钥匙；开关/全屏显式写；拖动过程中不写、松手才写。
 * Node 里没有 localStorage ⇒ 测试自己塞一个假的，再 **动态 import**（模块首次取状态发生在
 * `getDockUi()` 调用时，所以 fake 必须先就位）。
 */
const data = new Map<string, string>()

beforeAll(() => {
  ;(globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (key: string): string | null => data.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        data.set(key, value)
      },
    },
  }
})

describe('右栏布局状态（localStorage 持久化）', () => {
  it('★ 首次读取 / 相互切换 / 宽度分「拖动中不写、松手写」', async () => {
    data.clear()
    data.set('daluo.dock', '1')
    data.set('daluo.dockFull', '1')
    data.set('daluo.dockW', '420')
    const ui = await import('../../src/dock/ui.ts')

    expect(ui.getDockUi()).toEqual({ open: true, full: true, width: 420 })

    // 开合：显式动作立刻落盘
    ui.toggleDock()
    expect(ui.getDockUi().open).toBe(false)
    expect(data.get('daluo.dock')).toBe('0')
    ui.setDockOpen(true)
    expect(data.get('daluo.dock')).toBe('1')
    expect(ui.getDockUi().open).toBe(true)

    // 占满：显式动作立刻落盘
    ui.setDockFull(false)
    expect(data.get('daluo.dockFull')).toBe('0')
    expect(ui.getDockUi().full).toBe(false)

    // 宽度：拖动过程 persist=false 只改内存；松手 persist=true 才写
    ui.setDockWidth(500, false)
    expect(ui.getDockUi().width).toBe(500)
    expect(data.get('daluo.dockW')).toBe('420')
    ui.setDockWidth(512, true)
    expect(data.get('daluo.dockW')).toBe('512')
    ui.setDockWidth(512.4, true)
    expect(data.get('daluo.dockW'), '落盘取整').toBe('512')
  })
})
