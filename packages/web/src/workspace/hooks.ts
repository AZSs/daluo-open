/**
 * 工作区菜单 + 项目选择器的**接线状态**（旧页 `page.js:1424-1496 / 3498-3549 / 3750-3790` 的编排）。
 *
 * 只做「状态 + 事件 + 一处浏览器跳转」，不画 DOM——画由 `views.tsx` 的两个纯呈现组件做：
 * 接线方把 `menu` / `picker` 摊给它们，把 `trigger` 摊给侧栏的工作区行（`#wsgroup`）。
 *
 * 与旧页的**差异只有一条**（如实记）：旧页失败用全局 `note()` 吐司；React 侧侧栏没有吐司挂点 ⇒
 * 失败就地显示在同一块（菜单提示行 / picker 页脚），**文案逐字保留**。
 * `location.reload()` 只在**这一层**出现（`data.ts` 的纯函数只回 `reload: true`）：切换成功
 * = 旧页 `page.js:1479/3546` 的整页重载（换工作区 = 所有列表/文件树/检索面都跟着变，最省状态也最不易出
 * 「界面说切了、底下没切」）。
 *
 * 键鼠行为按旧页：`#wsgroup` 点击 / Enter / Space 开合菜单（`page.js:3777-3778`）；picker 的 Esc 关、
 * 点外面关（capture，浮层里面不关，`page.js:3784-3789`）。**旧页没有焦点回触发器**，这里也不加
 * （不发明旧页没有的行为；要加是接线方的可选项，见报告）。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'

import { workspaceApi, type WorkspaceApi } from './api.ts'
import { activeWorkspaceRoot, chooseDir, loadDirs, loadMenu, switchToRoot, unregisterRoot } from './data.ts'
import type { DirListing, WorkspaceMenuRow } from './model.ts'
import type { WorkspaceMenuProps, WorkspacePickerProps } from './views.tsx'

export interface WorkspaceSwitcherOptions {
  /** 侧栏当前工作区根（`state.activeRoot`）：菜单「浏览目录…」从这里起翻；拿不到就问 `GET /workspace`。 */
  activeRoot?: string | null
  /** 判据注入用；缺省走真 HTTP（`workspaceApi`）。 */
  api?: WorkspaceApi
  /** 登记表变了之后的通知（旧页 page.js:1459 会顺手 `loadSessions()` 重画侧栏）；接线方接 `store.loadSessions()`。 */
  onChanged?: () => void
  /** 切换成功的落地动作；缺省 `location.reload()`（测试可注入以断言「该不该重载」）。 */
  reload?: () => void
}

export interface WorkspaceSwitcherTrigger {
  role: 'button'
  tabIndex: number
  'aria-haspopup': 'menu'
  'aria-expanded': boolean
  onClick: () => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
}

export interface WorkspaceSwitcher {
  /** 侧栏工作区行（`#wsgroup`）摊开的属性：点击/Enter/Space 开合菜单。 */
  trigger: WorkspaceSwitcherTrigger
  menu: WorkspaceMenuProps
  picker: WorkspacePickerProps
}

export function useWorkspaceSwitcher(options: WorkspaceSwitcherOptions = {}): WorkspaceSwitcher {
  const { activeRoot, api: injected, onChanged, reload } = options
  const api = injected ?? workspaceApi
  const [menuOpen, setMenuOpen] = useState(false)
  const [rows, setRows] = useState<WorkspaceMenuRow[]>([])
  const [menuNote, setMenuNote] = useState('')
  const [menuLoading, setMenuLoading] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [listing, setListing] = useState<DirListing | null>(null)
  const [pickerNote, setPickerNote] = useState('')
  const [pickerBusy, setPickerBusy] = useState(false)
  const boxRef = useRef<HTMLDivElement | null>(null)
  /** 每次换根成功后的落地：等价旧页 `location.reload()`。窗口重载是浏览器行为，测试注入替身。 */
  const reloadPage = useCallback((): void => {
    if (reload !== undefined) {
      reload()
      return
    }
    window.location.reload()
  }, [reload])

  const refreshMenu = useCallback((): void => {
    setMenuLoading(true)
    setMenuNote('')
    void loadMenu(api).then((result) => {
      setRows(result.rows)
      setMenuNote(result.note)
      setMenuLoading(false)
    })
  }, [api])

  const closeMenu = useCallback((): void => {
    setMenuOpen(false)
    setRows([])
    setMenuNote('')
  }, [])

  const openMenu = useCallback((): void => {
    setMenuOpen(true)
    setRows([])
    refreshMenu()
  }, [refreshMenu])

  const toggleMenu = useCallback((): void => {
    if (menuOpen) closeMenu()
    else openMenu()
  }, [closeMenu, menuOpen, openMenu])

  const switchTo = useCallback(
    (root: string): void => {
      closeMenu()
      void switchToRoot(api, root).then((outcome) => {
        if (outcome.ok) {
          reloadPage()
          return
        }
        // 旧页这里是吐司（page.js:1480）；这里就地显示在菜单里（否则菜单已收起，用户看不到失败原因）
        setRows([])
        setMenuNote(outcome.note)
        setMenuOpen(true)
      })
    },
    [api, closeMenu, reloadPage],
  )

  const unregister = useCallback(
    (row: WorkspaceMenuRow): void => {
      void unregisterRoot(api, row.workspaceId).then((outcome) => {
        if (!outcome.ok) {
          setMenuNote(outcome.note)
          return
        }
        refreshMenu()
        onChanged?.()
      })
    },
    [api, onChanged, refreshMenu],
  )

  const loadFirst = useCallback(
    async (path: string): Promise<void> => {
      setPickerBusy(true)
      setPickerNote('读取中…')
      const result = await loadDirs(api, path)
      // 失败时保留上一次的目录（旧页 loadPicker 失败只改提示行，不清列表）——但首层失败时 listing 仍是 null
      if (result.listing !== null) setListing(result.listing)
      setPickerNote(result.note)
      setPickerBusy(false)
    },
    [api],
  )

  const browse = useCallback((): void => {
    setMenuOpen(false)
    setPickerOpen(true)
    setListing(null)
    setPickerNote('读取中…')
    // 起点：当前根；侧栏还没拿到根（`activeRoot` 为空）才问一次 `GET /workspace`
    void (async () => {
      const start = activeRoot !== undefined && activeRoot !== null && activeRoot !== '' ? activeRoot : await activeWorkspaceRoot(api)
      await loadFirst(start)
    })()
  }, [activeRoot, api, loadFirst])

  const enter = useCallback(
    (path: string): void => {
      setPickerBusy(true)
      setPickerNote('读取中…')
      void loadDirs(api, path).then((result) => {
        if (result.listing !== null) setListing(result.listing)
        setPickerNote(result.note)
        setPickerBusy(false)
      })
    },
    [api],
  )

  const choose = useCallback((): void => {
    if (listing === null) return
    setPickerBusy(true)
    setPickerNote('切换中…')
    void chooseDir(api, listing.path).then((outcome) => {
      if (outcome.ok) {
        reloadPage()
        return
      }
      setPickerNote(outcome.note)
      setPickerBusy(false)
    })
  }, [api, listing, reloadPage])

  const closePicker = useCallback((): void => {
    setPickerOpen(false)
    setPickerNote('')
    setPickerBusy(false)
  }, [])

  // Esc 关 + 点外面关（capture：浮层里面不关，否则点「选中此目录」等于没点）——旧页 page.js:3784-3789
  useEffect(() => {
    if (!pickerOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closePicker()
    }
    const onClick = (event: MouseEvent): void => {
      const box = boxRef.current
      if (box !== null && event.target instanceof Node && box.contains(event.target)) return
      closePicker()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('click', onClick, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('click', onClick, true)
    }
  }, [closePicker, pickerOpen])

  return {
    trigger: {
      role: 'button',
      tabIndex: 0,
      'aria-haspopup': 'menu',
      'aria-expanded': menuOpen,
      onClick: toggleMenu,
      onKeyDown: (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggleMenu()
        }
      },
    },
    menu: {
      open: menuOpen,
      rows,
      note: menuNote,
      loading: menuLoading,
      onSwitch: switchTo,
      onUnregister: unregister,
      onBrowse: browse,
      onClose: closeMenu,
    },
    picker: {
      open: pickerOpen,
      listing,
      note: pickerNote,
      busy: pickerBusy,
      onEnter: enter,
      onUp: enter,
      onChoose: choose,
      onClose: closePicker,
      boxRef,
    },
  }
}
