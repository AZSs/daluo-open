/**
 * dock 布局状态的 localStorage 读写（旧页三把钥匙，语义逐字对齐）：
 *
 * - `daluo.dock`：`'1'` = 右栏开着（旧 `setDock`）；
 * - `daluo.dockFull`：`'1'` = 用户要求占满（旧 `setDockFull`；窄窗自动占满**不写**这里）；
 * - `daluo.dockW`：拖动/键盘调出来的宽度（布局空间 px；旧 `setupDockResize`）。
 *
 * 三条纪律：
 * ① **宽度的真相是布局空间**（`offsetWidth`），不是 computed style；② 隐私模式下 `localStorage`
 * 读写会抛，一律吞掉（旧页每处都包了 try/catch：记不住就算了，不能让布局操作崩）；③ 存的是
 * 「想要的宽度」，实际宽度每次按窗口形态由 `geometry.dockLayoutOf` 重新夹取。
 */

export const DOCK_STORAGE_KEYS = {
  open: 'daluo.dock',
  full: 'daluo.dockFull',
  width: 'daluo.dockW',
} as const

/** 只用到这三件事的存储面（测试传假对象，浏览器传 `localStorage`）。 */
export interface DockStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function read(storage: DockStorage | null, key: string): string | null {
  if (storage === null) return null
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function write(storage: DockStorage | null, key: string, value: string): void {
  if (storage === null) return
  try {
    storage.setItem(key, value)
  } catch {
    // 隐私模式 / 配额满：布局选择记不住，不影响这次操作
  }
}

export function readDockOpen(storage: DockStorage | null): boolean {
  return read(storage, DOCK_STORAGE_KEYS.open) === '1'
}

export function readDockFull(storage: DockStorage | null): boolean {
  return read(storage, DOCK_STORAGE_KEYS.full) === '1'
}

/** 没存过 / 坏值 ⇒ 0（= 交给 Dock 层按 dsh 实测缺省 45vw 落；核心 352 只兜坏值，不在这里定上限）。 */
export function readDockWidth(storage: DockStorage | null): number {
  const raw = read(storage, DOCK_STORAGE_KEYS.width)
  if (raw === null) return 0
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export function writeDockOpen(storage: DockStorage | null, open: boolean): void {
  write(storage, DOCK_STORAGE_KEYS.open, open ? '1' : '0')
}

export function writeDockFull(storage: DockStorage | null, full: boolean): void {
  write(storage, DOCK_STORAGE_KEYS.full, full ? '1' : '0')
}

export function writeDockWidth(storage: DockStorage | null, px: number): void {
  write(storage, DOCK_STORAGE_KEYS.width, String(Math.round(px)))
}
