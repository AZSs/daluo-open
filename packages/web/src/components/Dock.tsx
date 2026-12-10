import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'

import { Icon, type 图标名 } from '../icons.tsx'
import { 用外点与Esc关闭 } from '../useDismissPopover.ts'

import { fetchGitFacts, openExternal, type GitFacts } from '../api.ts'
import { 取桌面桥 } from '../desktopBridge.ts'
import { switchWorkspace } from '../envApi.ts'
import { 回到首页 } from '../workspaceNavigation.ts'
import {
  保存浮出,
  保存浮出固定,
  保存浮出矩形,
  保存面板宽,
  夹取宽,
  改动字母,
  读取浮出,
  读取浮出固定,
  读取浮出矩形,
  读取面板宽,
  面板默认宽,
  面板最大宽,
  面板最小宽,
  type 浮出矩形,
  type 面板tab,
} from '../dock.ts'
import { ChangesTab } from './dock/ChangesTab.tsx'
import { RewindPanel } from './dock/RewindPanel.tsx'
import { FilesTab } from './dock/FilesTab.tsx'
import { TerminalTab } from './dock/TerminalTab.tsx'
import { EnvironmentCard } from './dock/EnvironmentCard.tsx'
import { ModPaneView, useModsFrame } from './ModBand.tsx'
import { ModCommandsView } from './ModCommands.tsx'

interface DockProps {
  readonly collapsed: boolean
  readonly onToggle: () => void
  /** 每次自增 = 「打开变更页签」请求（回合改动卡的「查看变更」）；0/不变 = 不动作。 */
  readonly changesSignal?: number
  /** 每次自增 = 「打开文件页签」请求（决策 103：顶栏分段控件选「编辑」）；0/不变 = 不动作。 */
  readonly filesSignal?: number
  /** 激活页签的**类型**上报（顶栏据此判断「编辑」是否亮着）；类型名是内部概念，只以字符串给出。 */
  readonly onTabKind?: (kind: string) => void
  /** 活动工作区根（App 从 sessions 的 active 组取；预览端点只收相对路径，`/git` 的 facts 在非 git 项目里没有 root）。 */
  readonly workspaceRoot?: string
  /** 工具卡「看文件」的一次性请求（issue #89）：切到「文件」页签并让预览定位行。 */
  readonly openFileSignal?: { readonly path: string; readonly line: number; readonly rel?: string; readonly nonce: number } | null
  /** 「开始」页的「会话数据诊断」：打开轨迹页（App 的 view 切换）。 */
  readonly onOpenTrajectory?: () => void
  /** 「开始」页的「更多工具」：打开命令面板。 */
  readonly onOpenPalette?: () => void
  /** 当前会话文件名（回退面板以它为锚点；null = 还没选会话）。 */
  readonly session?: string | null
  /** 回退成功后切到新会话（App 的 openSession）。 */
  readonly onOpenSession?: (name: string) => void
  /** 当前是否在会话视图（提示词命令的交付依赖它，AC-44）。 */
  readonly inConversation?: boolean
}

/** Dock 页签类型：三种面板 + **「开始」启动页**（对齐用户 2026-11-20 截图）。 */
type 页签类型 = 面板tab | 'start' | 'rewind' | 'mod' | 'cmd'
const 类型标签: Record<页签类型, string> = { start: '开始', files: '文件', term: '终端', diff: '变更', rewind: '回退', mod: '面板', cmd: '命令' }

/** 一个 Dock 页签（动态列表：可新增/关闭；同一类型允许多个）。 */
interface 页签 {
  id: string
  type: 页签类型
}

const 缺省页签s: readonly 页签[] = [
  { id: 'start', type: 'start' },
  { id: 'files', type: 'files' },
  { id: 'term', type: 'term' },
  { id: 'diff', type: 'diff' },
]

const 页签存储键 = 'daluo.dock.tabs.v3'
const 激活存储键 = 'daluo.dock.active.v3'

function 读取页签s(): 页签[] {
  try {
    const raw = JSON.parse(localStorage.getItem(页签存储键) ?? 'null') as unknown
    if (!Array.isArray(raw) || raw.length === 0) return [...缺省页签s]
    const 出: 页签[] = []
    for (const item of raw) {
      if (typeof item !== 'object' || item === null) continue
      const 记 = item as Record<string, unknown>
      if (typeof 记.id !== 'string') continue
      if (记.type !== 'start' && 记.type !== 'files' && 记.type !== 'term' && 记.type !== 'diff' && 记.type !== 'rewind' && 记.type !== 'mod' && 记.type !== 'cmd') continue
      出.push({ id: 记.id, type: 记.type })
    }
    return 出.length === 0 ? [...缺省页签s] : 出
  } catch {
    return [...缺省页签s]
  }
}

function 保存页签s(页签s: readonly 页签[]): void {
  try {
    localStorage.setItem(页签存储键, JSON.stringify(页签s))
  } catch {
    // 隐私模式：只在本页生效
  }
}

function 读取激活(): string | null {
  try {
    return localStorage.getItem(激活存储键)
  } catch {
    return null
  }
}

function 保存激活(id: string): void {
  try {
    localStorage.setItem(激活存储键, id)
  } catch {
    // 隐私模式：只在本页生效
  }
}

/**
 * 页签图标（2026-12-07 统一到 `icons.tsx` 的 16px / 1.5 描边）。
 * 原来这里是一组 24 视框 / 1.7–1.8 描边的内联 SVG，与顶栏的 16/1.5 那套混用 ——
 * 同一屏里两套粗细，页签栏看起来比顶栏「重」一号。
 */
function TabIcon({ tab }: { readonly tab: 页签类型 }) {
  if (tab === 'rewind') return <Icon name="undo" />
  if (tab === 'start') return <Icon name="spark" />
  if (tab === 'files') return <Icon name="file" className="sm" />
  if (tab === 'cmd') return <Icon name="terminal" />
  if (tab === 'term') return <Icon name="terminal" />
  return <Icon name="diff" />
}

/** 收起后的 44px rail：按**类型**给出入口（同一类型多页签时打开第一个；没有就新建）。 */
function Rail({ 页签s, onExpand }: { readonly 页签s: readonly 页签[]; onExpand: (tab: 页签类型) => void }) {
  const 类型s = [...new Set(页签s.map((页签) => 页签.type))]
  return (
    <aside className="dock rail" data-dsh-surface="details">
      {类型s.map((type) => (
        <button key={type} className="rbtn" title={类型标签[type]} aria-label={类型标签[type]} onClick={() => { onExpand(type) }}>
          <TabIcon tab={type} />
        </button>
      ))}
      <span className="spacer" />
      <button className="rbtn" title="展开面板" aria-label="展开面板" onClick={() => { onExpand(页签s[0]?.type ?? 'files') }}>
        <Icon name="dockExpand" />
      </button>
    </aside>
  )
}

const 宽键提示 = `${String(面板最小宽)}–${String(面板最大宽)} px · 双击复位 ${String(面板默认宽)}`

/** 视口尺寸取一次就够（变化走 resize 监听重新夹取）。 */
function 视口(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1440, height: 900 }
  return { width: window.innerWidth, height: window.innerHeight }
}

/**
 * Dock 的「开始」启动页（模块 23 帧 04 定稿）：**环境条 + 两个动作分组**。
 *
 * 原来这里是「环境卡 + 一枚品牌图标 + 6 张带图标/标题/副标题的大卡片」—— 7 个视觉块**没有优先级差异**，
 * 「诊断」这类低频入口和「文件」抢同样的注意力。改成：环境条是唯一强调块，其余按**工作区 / 诊断**
 * 分两组、每行 34px 的清单（图标 + 名称 + 右侧一句说明），扫视成本从「读 6 张卡」降到「扫 5 行」。
 *
 * 每个入口都接**真动作**（没有假的 affordance）：文件/变更切页签、新建终端、浏览器新标签打开当前页面、
 * 会话数据诊断走轨迹页、更多工具开命令面板。浏览器里 ⌘P/⌘T/⌃` 是保留键（页面抢不到），所以这里
 * **不印快捷键提示**——印了就是假的。
 */
function DockStart({
  去,
  新建终端,
  打开浏览器,
  打开轨迹,
  打开命令面板,
}: {
  readonly 去: (类型: 页签类型) => void
  readonly 新建终端: () => void
  readonly 打开浏览器: () => void
  readonly 打开轨迹?: () => void
  readonly 打开命令面板?: () => void
}) {
  type 行 = { readonly 图标: 图标名; readonly 名称: string; readonly 说明: string; readonly 动作?: () => void }
  const 工作区: readonly 行[] = [
    { 图标: 'folder', 名称: '文件', 说明: '浏览与打开', 动作: () => { 去('files') } },
    { 图标: 'diff', 名称: '变更', 说明: '逐文件看 diff', 动作: () => { 去('diff') } },
    { 图标: 'terminal', 名称: '终端', 说明: '开一个真 PTY', 动作: 新建终端 },
    { 图标: 'browser', 名称: '浏览器', 说明: '新标签打开本页', 动作: 打开浏览器 },
  ]
  const 诊断: readonly 行[] = [
    { 图标: 'trajectory', 名称: '会话轨迹', 说明: '当前会话', ...(打开轨迹 === undefined ? {} : { 动作: 打开轨迹 }) },
    { 图标: 'grid', 名称: '更多工具', 说明: '命令面板', ...(打开命令面板 === undefined ? {} : { 动作: 打开命令面板 }) },
  ]
  const 清单 = (行s: readonly 行[]): JSX.Element => (
    <div className="ds-list">
      {行s.map((行) => (
        <button className="ds-row" key={行.名称} disabled={行.动作 === undefined} onClick={() => { 行.动作?.() }}>
          <Icon name={行.图标} />
          <span className="ds-name">{行.名称}</span>
          <span className="ds-desc">{行.说明}</span>
        </button>
      ))}
    </div>
  )
  /**
   * **桌面端专属分组**（模块 23 帧 11）：这三条能力都来自 Electron 桥。
   * web 端没有桥 ⇒ 整组不画（不摆一排禁用按钮当空壳）；远端窗口的本机 Finder / 目录选择
   * 指向的是错的机器 ⇒ 同样不画。
   */
  const 桥 = typeof window === 'undefined' ? null : 取桌面桥(window)
  const 本地桌面 = 桥 !== null && 桥.平台 === 'darwin' && 桥.远程 !== true
  const [桌面错误, set桌面错误] = useState<string | null>(null)
  const 切目录 = async (): Promise<void> => {
    if (桥 === null) return
    set桌面错误(null)
    const 选中 = await 桥.pickDirectory()
    if (选中 === null) return
    try {
      await switchWorkspace(选中)
      回到首页()
    } catch (error) {
      set桌面错误(error instanceof Error ? error.message : String(error))
    }
  }
  const 找Finder = async (): Promise<void> => {
    set桌面错误(null)
    try {
      await openExternal({ target: 'finder' })
    } catch (error) {
      set桌面错误(error instanceof Error ? error.message : String(error))
    }
  }
  const 开新窗 = (): void => {
    set桌面错误(null)
    void 桥?.新窗口?.().then((ok) => {
      if (ok !== true) set桌面错误('这个版本的桌面壳不支持新窗口')
    })
  }
  const 桌面行: readonly 行[] = [
    { 图标: 'folder', 名称: '切换工作目录', 说明: '原生选择', 动作: () => { void 切目录() } },
    { 图标: 'external', 名称: '在 Finder 中显示', 说明: '当前项目', 动作: () => { void 找Finder() } },
    ...(桥?.新窗口 === undefined ? [] : [{ 图标: 'window' as const, 名称: '新窗口', 说明: '开另一个项目', 动作: 开新窗 }]),
  ]
  return (
    <div className="ds-wrap">
      <EnvironmentCard />
      <div className="ds-group">
        <h4>工作区</h4>
        {清单(工作区)}
      </div>
      <div className="ds-group">
        <h4>诊断</h4>
        {清单(诊断)}
      </div>
      {本地桌面 ? (
        <div className="ds-group">
          <h4>桌面端专属</h4>
          {清单(桌面行)}
        </div>
      ) : null}
      {桌面错误 === null ? null : <div className="ds-error">{桌面错误}</div>}
      <div className="ds-note">这些入口都接真动作；浏览器原生保留键（⌘P / ⌘T / ⌃`）在网页里抢不到，故不印快捷键。</div>
    </div>
  )
}

/**
 * 右栏（模块 10）：文件预览 / 真 diff / xterm 终端 / 拖拽调宽 / 收起 rail / 浮出。
 *
 * **2026-11-20 用户口径**：不要「三栏/双栏/单栏」布局切换，**只要页签的新增与关闭**。
 * 所以这里是一个单栏的**动态页签**面板：`+` 选类型新增、页签上 `×` 关闭（关最后一个 = 收起右栏）。
 * 页签列表与激活项记 localStorage（坏值回落缺省三页签）。
 */
export function Dock({ collapsed, onToggle, changesSignal, filesSignal, onTabKind, openFileSignal = null, onOpenTrajectory, onOpenPalette, session = null, onOpenSession, workspaceRoot, inConversation = false }: DockProps) {
  const [页签s, set页签s] = useState<readonly 页签[]>(() => 读取页签s())
  const [激活id, set激活id] = useState<string>(() => {
    const 存 = 读取激活()
    const 列表 = 读取页签s()
    return 存 !== null && 列表.some((页签) => 页签.id === 存) ? 存 : (列表[0]?.id ?? 'files')
  })
  const [width, setWidth] = useState<number>(() => 读取面板宽())
  const [float, setFloat] = useState<boolean>(() => 读取浮出())
  const [固定, set固定] = useState<boolean>(() => 读取浮出固定())
  const [rect, setRect] = useState<浮出矩形>(() => 读取浮出矩形())
  const [facts, setFacts] = useState<GitFacts | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [termStats, setTermStats] = useState({ running: 0, total: 0 })
  const [terminalSignal, setTerminalSignal] = useState(0)
  const [新增菜单, set新增菜单] = useState(false)
  /** 桌面端 mod 面板：状态带在输入框上方，**面板进右栏页签**（对齐 wave/CC）。 */
  const { frame: modsFrame, 事件: mod事件, 跑命令 } = useModsFrame()
  const mod自动开过 = useRef(false)
  const 新增菜单容器 = useRef<HTMLSpanElement>(null)
  const 关新增菜单 = useCallback(() => { set新增菜单(false) }, [])
  用外点与Esc关闭({ 打开: 新增菜单, 关闭: 关新增菜单, 容器: 新增菜单容器 })
  const 新增序号 = useRef(0)

  // `$.ui.open`：mod 显式请求开/聚焦面板（与「有 pane 就自动开」并存）
  useEffect(() => {
    const 处理 = (): void => {
      if (!页签s.some((页签) => 页签.type === 'mod')) {
        const next: readonly 页签[] = [...页签s, { id: 'mod', type: 'mod' }]
        set页签s(next)
        保存页签s(next)
      }
      set激活id('mod')
      保存激活('mod')
    }
    window.addEventListener('daluo:mods-open', 处理)
    return () => window.removeEventListener('daluo:mods-open', 处理)
  }, [页签s])

  useEffect(() => {
    const 数量 = modsFrame?.panes?.length ?? 0
    if (数量 === 0 || mod自动开过.current) return
    mod自动开过.current = true
    if (!页签s.some((页签) => 页签.type === 'mod')) {
      const next: readonly 页签[] = [...页签s, { id: 'mod', type: 'mod' }]
      set页签s(next)
      保存页签s(next)
    }
    set激活id('mod')
    保存激活('mod')
  }, [modsFrame, 页签s])

  const 激活页签 = 页签s.find((页签) => 页签.id === 激活id) ?? 页签s[0]
  const tab: 页签类型 = 激活页签?.type ?? 'files'
  // 把当前页签类型报给 App：顶栏「应用 / 编辑」的亮灭就靠它（决策 103）。
  useEffect(() => { onTabKind?.(tab) }, [tab, onTabKind])

  const 落盘页签 = useCallback((next: readonly 页签[], active: string | null): void => {
    set页签s(next)
    if (active !== null && next.some((页签) => 页签.id === active)) {
      set激活id(active)
      保存激活(active)
    }
    保存页签s(next)
  }, [])

  /** 切到某个**类型**：有该类型页签就激活第一个；没有就新建一个。 */
  const 切到类型 = useCallback((type: 页签类型): void => {
    const 命中 = 页签s.find((页签) => 页签.type === type)
    if (命中 !== undefined) {
      set激活id(命中.id)
      保存激活(命中.id)
      return
    }
    新增序号.current += 1
    const 新页签: 页签 = { id: `${type}-${String(Date.now())}-${String(新增序号.current)}`, type }
    落盘页签([...页签s, 新页签], 新页签.id)
  }, [页签s, 落盘页签])

  const 新增页签 = useCallback((type: 页签类型): void => {
    新增序号.current += 1
    const 新页签: 页签 = { id: `${type}-${String(Date.now())}-${String(新增序号.current)}`, type }
    落盘页签([...页签s, 新页签], 新页签.id)
    set新增菜单(false)
  }, [页签s, 落盘页签])

  const 关闭页签 = useCallback((id: string): void => {
    const 位置 = 页签s.findIndex((页签) => 页签.id === id)
    if (位置 < 0) return
    const 剩余 = 页签s.filter((页签) => 页签.id !== id)
    if (剩余.length === 0) {
      退出浮出()
      onToggle()
      return
    }
    const 下一个激活 = id === 激活id ? (剩余[Math.min(位置, 剩余.length - 1)]?.id ?? null) : 激活id
    落盘页签(剩余, 下一个激活)
  }, [页签s, 激活id, 落盘页签, onToggle])

  // 回合改动卡「查看变更」：只切/建变更页签；展开由 App 的 setDockOpen 负责。
  useEffect(() => {
    if ((openFileSignal?.nonce ?? 0) > 0) 切到类型('files')
  }, [openFileSignal, 切到类型])
  useEffect(() => {
    if ((changesSignal ?? 0) > 0) 切到类型('diff')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesSignal])

  // 顶栏分段控件选「编辑」：只切/建文件页签；展开由 App 的 setDockOpen 负责（与上一条同一套分工）。
  useEffect(() => {
    if ((filesSignal ?? 0) > 0) 切到类型('files')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesSignal])

  const drag = useRef<{ startX: number; startW: number } | null>(null)
  const floatDrag = useRef<{ dx: number; dy: number } | null>(null)
  const floatResize = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null)
  const latestWidth = useRef(width)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rectSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const loadGit = useCallback(async (): Promise<void> => {
    try {
      const result = await fetchGitFacts()
      setFacts(result)
      setGitError(null)
    } catch (cause) {
      setGitError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void loadGit()
    const timer = setInterval(() => { void loadGit() }, 10_000)
    return () => { clearInterval(timer) }
  }, [loadGit])

  // 浮层跟着视口走：窗口变小/转屏后不把标题栏留在屏幕外（夹取逻辑与持久化同一套）。
  useEffect(() => {
    if (!float) return
    const onResize = (): void => {
      setRect((current) => 保存浮出矩形(undefined, current, 视口()))
    }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [float])

  useEffect(() => () => {
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    if (rectSaveTimer.current !== null) clearTimeout(rectSaveTimer.current)
  }, [])

  const changed = useMemo(() => {
    const map = new Map<string, string>()
    for (const file of facts?.changed ?? []) map.set(file.path, 改动字母(file))
    return map
  }, [facts])

  const startDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { startX: event.clientX, startW: width }
    document.body.classList.add('dock-resizing')
  }

  /** 落盘防抖：拖拽中每 300ms 记一次（pointerup 丢失时也不会丢记忆）。 */
  const 记宽度 = (): void => {
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      保存面板宽(undefined, latestWidth.current)
    }, 300)
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current === null) return
    const next = 夹取宽(drag.current.startW + (drag.current.startX - event.clientX))
    latestWidth.current = next
    setWidth(next)
    记宽度()
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current === null) return
    drag.current = null
    document.body.classList.remove('dock-resizing')
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    saveTimer.current = null
    保存面板宽(undefined, latestWidth.current)
  }

  const resetWidth = (): void => {
    latestWidth.current = 面板默认宽
    setWidth(保存面板宽(undefined, 面板默认宽))
  }

  // ── 浮出：拖动标题栏 / 拖右下角缩放 / 收回右栏 / 固定到右栏 / 关闭 ──────────
  const 记浮出矩形 = (next: 浮出矩形): void => {
    setRect(next)
    if (rectSaveTimer.current !== null) clearTimeout(rectSaveTimer.current)
    rectSaveTimer.current = setTimeout(() => {
      rectSaveTimer.current = null
      保存浮出矩形(undefined, next, 视口())
    }, 300)
  }

  const startFloatDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || 固定) return
    if ((event.target as HTMLElement).closest('button') !== null) return
    event.currentTarget.setPointerCapture(event.pointerId)
    floatDrag.current = { dx: event.clientX - rect.x, dy: event.clientY - rect.y }
  }

  const moveFloatDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (floatDrag.current === null) return
    记浮出矩形({ ...rect, x: event.clientX - floatDrag.current.dx, y: event.clientY - floatDrag.current.dy })
  }

  const endFloatDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (floatDrag.current === null) return
    floatDrag.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    保存浮出矩形(undefined, rect, 视口())
  }

  const startFloatResize = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0 || 固定) return
    event.currentTarget.setPointerCapture(event.pointerId)
    floatResize.current = { startX: event.clientX, startY: event.clientY, startW: rect.width, startH: rect.height }
  }

  const moveFloatResize = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (floatResize.current === null) return
    记浮出矩形({
      ...rect,
      width: floatResize.current.startW + (event.clientX - floatResize.current.startX),
      height: floatResize.current.startH + (event.clientY - floatResize.current.startY),
    })
  }

  const endFloatResize = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (floatResize.current === null) return
    floatResize.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    保存浮出矩形(undefined, rect, 视口())
  }

  const 切浮出 = (on: boolean): void => {
    if (on) {
      const next = 保存浮出矩形(undefined, rect, 视口())
      setRect(next)
      setFloat(保存浮出(undefined, true))
    } else {
      setFloat(保存浮出(undefined, false))
      保存浮出矩形(undefined, rect, 视口())
    }
  }

  /** 固定到右栏：吸附右缘 + 全高，禁拖禁缩；再点一下取消固定回浮动。 */
  const 切固定 = (on: boolean): void => {
    set固定(保存浮出固定(undefined, on))
    if (on) {
      setFloat(保存浮出(undefined, true))
    }
  }

  /** 收回/关闭都要「退出浮出并取消固定」，别让下次展开又是个浮层。 */
  const 退出浮出 = (): void => {
    set固定(保存浮出固定(undefined, false))
    保存浮出(undefined, false)
    setFloat(false)
    保存浮出矩形(undefined, rect, 视口())
  }

  const 收起 = (): void => {
    退出浮出()
    onToggle()
  }

  const 页签内容 = (which: 页签类型) => {
    if (which === 'start') {
      return (
        <div className="dock-body start">
          <DockStart
            去={(类型) => { 切到类型(类型) }}
            新建终端={() => {
              切到类型('term')
              setTerminalSignal((value) => value + 1)
            }}
            打开浏览器={() => {
              window.open(location.href, '_blank', 'noopener,noreferrer')
            }}
            {...(onOpenTrajectory === undefined ? {} : { 打开轨迹: onOpenTrajectory })}
            {...(onOpenPalette === undefined ? {} : { 打开命令面板: onOpenPalette })}
          />
        </div>
      )
    }
    if (which === 'rewind') {
      return <RewindPanel session={session} {...(onOpenSession === undefined ? {} : { onReverted: onOpenSession })} />
    }
    if (which === 'mod') {
      return (
        <div className="dock-body mod">
          <ModPaneView frame={modsFrame} onEvent={mod事件} />
        </div>
      )
    }
    if (which === 'cmd') {
      return (
        <div className="dock-body mod">
          <ModCommandsView frame={modsFrame} onRun={跑命令} 会话视图={inConversation ?? false} />
        </div>
      )
    }
    if (which === 'files') {
      return (
        <div className="dock-body files">
          <FilesTab
            width={width}
            changed={changed}
            refreshKey={refreshKey}
            root={workspaceRoot ?? facts?.root ?? ''}
            openTarget={openFileSignal === null
              ? null
              : { path: openFileSignal.path, line: openFileSignal.line, ...(openFileSignal.rel === undefined ? {} : { rel: openFileSignal.rel }), nonce: openFileSignal.nonce }}
          />
        </div>
      )
    }
    if (which === 'term') {
      return (
        <div className="dock-body term">
          <TerminalTab onStats={setTermStats} createSignal={terminalSignal} />
        </div>
      )
    }
    return (
      <div className="dock-body changes">
        <ChangesTab
          facts={facts}
          factsError={gitError}
          refreshKey={refreshKey}
          onRefresh={() => { setRefreshKey((value) => value + 1); void loadGit() }}
        />
      </div>
    )
  }

  if (collapsed) {
    return <Rail 页签s={页签s} onExpand={(type) => { 切到类型(type); onToggle() }} />
  }

  const 面板 = (
    <aside
      className={float ? (固定 ? 'dock dock-float fixed' : 'dock dock-float') : 'dock'}
      style={float
        ? (固定
            ? { right: 8, top: 8, bottom: 8, width: rect.width }
            : { left: rect.x, top: rect.y, width: rect.width, height: rect.height })
        : { width, flex: `0 0 ${String(width)}px` }}
    >
      {float ? (
        <div
          className="dock-float-bar"
          title={固定 ? '已固定到右栏（禁拖禁缩；点 ⇥ 取消固定）' : '拖动浮层（双击收回右栏）'}
          onPointerDown={startFloatDrag}
          onPointerMove={moveFloatDrag}
          onPointerUp={endFloatDrag}
          onPointerCancel={endFloatDrag}
          onDoubleClick={() => { 切浮出(false) }}
        >
          <span className="grip">⠿</span>
          <span className="float-title">面板 · {类型标签[tab]}</span>
          <span className={固定 ? 'float-tag on' : 'float-tag'}>{固定 ? '已固定' : '浮出'}</span>
          <span className="grow" />
          <button className="icon-btn" title="收回右栏" aria-label="收回右栏" onClick={退出浮出}>⤓</button>
          <button
            className={固定 ? 'icon-btn on' : 'icon-btn'}
            title={固定 ? '取消固定（回浮动）' : '固定到右栏'}
            aria-label={固定 ? '取消固定' : '固定到右栏'}
            aria-pressed={固定}
            onClick={() => { 切固定(!固定) }}
          >⇥</button>
          <button className="icon-btn" title="关闭（收起到 rail）" aria-label="关闭面板" onClick={收起}>✕</button>
        </div>
      ) : (
        <div
          className="dock-resize"
          title={宽键提示}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右栏宽度"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={resetWidth}
        />
      )}

      <div className="dock-tabs">
        {页签s.map((页签) => (
          <button
            key={页签.id}
            className={页签.id === 激活id ? 'dock-tab active' : 'dock-tab'}
            title={`${类型标签[页签.type]}（${页签.id}）`}
            onClick={() => { set激活id(页签.id); 保存激活(页签.id) }}
          >
            <span className="dock-tab-label">{类型标签[页签.type]}</span>
            <span
              className="dock-tab-x"
              role="button"
              aria-label={`关闭${类型标签[页签.type]}页签`}
              title="关闭页签"
              onClick={(event) => { event.stopPropagation(); 关闭页签(页签.id) }}
            >×</span>
          </button>
        ))}
        <span className="dock-add-wrap" ref={新增菜单容器}>
          <button
            className="dock-tab add"
            title="新增页签"
            aria-label="新增页签"
            aria-expanded={新增菜单}
            onClick={() => { set新增菜单((value) => !value) }}
          >＋</button>
          {新增菜单 ? (
            <span className="dock-add-menu">
              {(['start', 'files', 'term', 'diff', 'rewind', 'mod', 'cmd'] as const).map((type) => (
                <button key={type} className="dock-add-item" onClick={() => { 新增页签(type) }}>
                  <TabIcon tab={type} />{类型标签[type]}
                </button>
              ))}
            </span>
          ) : null}
        </span>
        <span className="grow" />
        {float ? null : (
          <>
            <button className="icon-btn" title="浮出面板" aria-label="浮出面板" onClick={() => { 切浮出(true) }}>
              <Icon name="dockFloat" />
            </button>
            <button className="icon-btn" title="收起面板" aria-label="收起面板" onClick={收起}>
              <Icon name="dockExpand" />
            </button>
          </>
        )}
      </div>

      {/* 视图修饰类用**视图名**：变更页签是 `changes`，不是 `diff`（`diff` 是内容类，同名会被
          遗留的 `.diff { max-height: 46% }` 命中 —— 决策 97 / `spec/web-ui-history.md` 演进）。 */}
      <div className={`dock-body-wrap ${tab === 'diff' ? 'changes' : tab}`}>{页签内容(tab)}</div>

      <div className="dock-footer">
        <button className="status-line" title={facts?.root ?? '工作区'} onClick={() => { 切到类型('diff') }}>
          <span className="dot" style={{ background: 'var(--green)' }} />
          {facts?.branch === undefined ? (gitError === null ? '工作区已连接' : 'git 读不到') : facts.branch}
          {facts !== null && (facts.ahead ?? 0) > 0 ? <span className="dim">↑{facts.ahead}</span> : null}
          {facts !== null && (facts.behind ?? 0) > 0 ? <span className="dim">↓{facts.behind}</span> : null}
        </button>
        <span className="grow" />
        <button className="ft-r" title="打开变更" onClick={() => { 切到类型('diff') }}>
          {facts === null ? '' : `${String(facts.changed.length)} 个改动`}
        </button>
        <button className="ft-r" title="打开终端" onClick={() => { 切到类型('term') }}>
          {termStats.running} 个终端运行中
        </button>
        <button className="ft-r" title="新建终端" onClick={() => { 切到类型('term'); setTerminalSignal((value) => value + 1) }}>＋</button>
      </div>

      {float && !固定 ? (
        <span
          className="dock-float-grip"
          title="拖动缩放浮层"
          onPointerDown={startFloatResize}
          onPointerMove={moveFloatResize}
          onPointerUp={endFloatResize}
          onPointerCancel={endFloatResize}
        />
      ) : null}
    </aside>
  )

  return 面板
}
