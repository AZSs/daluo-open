/**
 * 右栏开合 / 全屏 / 宽度的**组件外状态**（`useSyncExternalStore` 的 store）。
 *
 * 为什么放在组件外：`Dock` 的导出接口是**无 props** 的 `Dock()`，而打开它的入口在会话头
 * （旧页 `#files`）——那个按钮不属于 dock 的子树。把三件状态放这里，页面任意处
 * `import { toggleDock } from './dock/Dock.tsx'`（或旧式 `#files` 按钮，`Dock` 会自动接线）
 * 都能驱动同一份状态；Dock 组件只订阅。
 *
 * 持久化规则与旧页一致：开合/全屏每次显式动作都写 localStorage；宽度**松手/按键盘时才写**
 * （拖动过程中不写，避免每帧一次 setItem）。隐私模式下写失败静默（布局操作不能崩）。
 */
import { useSyncExternalStore } from 'react'

import {
  readDockFull,
  readDockOpen,
  readDockWidth,
  writeDockFull,
  writeDockOpen,
  writeDockWidth,
  type DockStorage,
} from './storage.ts'

export interface DockUiState {
  open: boolean
  full: boolean
  /** 用户想要的宽度（布局空间 px；0 = 没存过 ⇒ 交给 `dockPresentation` 的缺省 352）。 */
  width: number
}

function browserStorage(): DockStorage | null {
  // 用 `window` 而不是裸 `localStorage`：Node 22 在没开 --localstorage-file 时，**访问**
  // 全局 localStorage 就会打实验性告警；这是页面代码，window 不存在就根本没有存储面。
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

const listeners = new Set<() => void>()
let cached: DockUiState | null = null

function initialState(): DockUiState {
  const storage = browserStorage()
  return {
    open: readDockOpen(storage),
    full: readDockFull(storage),
    width: readDockWidth(storage),
  }
}

/** 当前状态（首次访问时从 localStorage 读；SSR/Node 下没有 localStorage ⇒ 全关 + 缺省宽度）。 */
export function getDockUi(): DockUiState {
  if (cached === null) cached = initialState()
  return cached
}

function emit(next: DockUiState): void {
  cached = next
  for (const listener of listeners) listener()
}

export function subscribeDockUi(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 订阅开合状态的小 hook。会话头那枚 `#files`（`components/SessionHead.tsx` 的
 * `dockOpen` / `onToggleDock` 两个口）用它取 `open`——别在 App 里复制一份状态，
 * 真源只有这一个 store。
 */
export function useDockUi(): DockUiState {
  return useSyncExternalStore(subscribeDockUi, getDockUi, getDockUi)
}

export function setDockOpen(open: boolean): void {
  const current = getDockUi()
  if (current.open !== open) emit({ ...current, open })
  // 旧页每次显式动作都写 localStorage（即便值没变）——这里保留同一口径，避免外部清掉后状态分叉。
  writeDockOpen(browserStorage(), open)
}

export function toggleDock(): void {
  setDockOpen(!getDockUi().open)
}

export function setDockFull(full: boolean): void {
  const current = getDockUi()
  if (current.full !== full) emit({ ...current, full })
  writeDockFull(browserStorage(), full)
}

/** `persist=false` 用于拖动过程中的逐帧更新；松手时再 `persist=true` 落一次。 */
export function setDockWidth(width: number, persist: boolean): void {
  const current = getDockUi()
  if (current.width !== width) emit({ ...current, width })
  if (persist) writeDockWidth(browserStorage(), width)
}
