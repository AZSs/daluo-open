import { describe, expect, it } from 'vitest'

import {
  DOCK_STORAGE_KEYS,
  readDockFull,
  readDockOpen,
  readDockWidth,
  writeDockFull,
  writeDockOpen,
  writeDockWidth,
  type DockStorage,
} from '../../src/dock/storage.ts'

/**
 * 三把钥匙的语义（旧页 `setDock` / `setDockFull` / `setupDockResize` 逐字）：
 * - 布尔只认 `'1'`（老页写 `'1'`/`'0'`，别把 `'0'` 当 truthy）；
 * - 宽度没存过 / 坏值 ⇒ 0（= 交给 dockPresentation 的缺省 352，不在读层定上限）；
 * - 隐私模式下读写抛异常不能把布局操作带崩。
 */
function memoryStorage(seed: Record<string, string> = {}): DockStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
  }
}

describe('右栏布局的 localStorage 语义', () => {
  it('★ 钥匙名与旧页一致', () => {
    expect(DOCK_STORAGE_KEYS).toEqual({ open: 'daluo.dock', full: 'daluo.dockFull', width: 'daluo.dockW' })
  })

  it('★ 没存过 ⇒ 关/并排/宽度未知（0）', () => {
    const storage = memoryStorage()
    expect(readDockOpen(storage)).toBe(false)
    expect(readDockFull(storage)).toBe(false)
    expect(readDockWidth(storage)).toBe(0)
    expect(readDockOpen(null)).toBe(false)
    expect(readDockWidth(null)).toBe(0)
  })

  it('★ 写入用 0/1，读回原值', () => {
    const storage = memoryStorage()
    writeDockOpen(storage, true)
    writeDockFull(storage, true)
    writeDockWidth(storage, 352.6)
    expect(storage.data.get('daluo.dock')).toBe('1')
    expect(storage.data.get('daluo.dockFull')).toBe('1')
    expect(storage.data.get('daluo.dockW'), '宽度存整数').toBe('353')
    expect(readDockOpen(storage)).toBe(true)
    expect(readDockFull(storage)).toBe(true)
    expect(readDockWidth(storage)).toBe(353)
    writeDockOpen(storage, false)
    writeDockFull(storage, false)
    expect(storage.data.get('daluo.dock')).toBe('0')
    expect(storage.data.get('daluo.dockFull')).toBe('0')
    expect(readDockOpen(storage)).toBe(false)
    expect(readDockFull(storage)).toBe(false)
  })

  it("★ '0' 不当真值（旧页只认 '1'）", () => {
    const storage = memoryStorage({ 'daluo.dock': '0', 'daluo.dockFull': '0', 'daluo.dockW': '0' })
    expect(readDockOpen(storage)).toBe(false)
    expect(readDockFull(storage)).toBe(false)
    expect(readDockWidth(storage)).toBe(0)
  })

  it('★ 坏宽度值 ⇒ 0（缺省交给 dockPresentation，不在读层猜）', () => {
    expect(readDockWidth(memoryStorage({ 'daluo.dockW': 'abc' }))).toBe(0)
    expect(readDockWidth(memoryStorage({ 'daluo.dockW': '-5' }))).toBe(0)
    expect(readDockWidth(memoryStorage({ 'daluo.dockW': '352px' })), 'parseInt 取前段数字').toBe(352)
  })

  it('★ 存储抛异常（隐私模式）⇒ 读回缺省、写不抛', () => {
    const broken: DockStorage = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    expect(readDockOpen(broken)).toBe(false)
    expect(readDockWidth(broken)).toBe(0)
    expect(() => writeDockOpen(broken, true)).not.toThrow()
    expect(() => writeDockWidth(broken, 400)).not.toThrow()
  })
})
