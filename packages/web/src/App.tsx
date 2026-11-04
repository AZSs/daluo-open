import { useCallback, useEffect, useState } from 'react'

import { deleteSession, fetchSessions, interruptSession, renameSession, sendPrompt, setSessionOrder, type SessionGroupInfo, type SessionRow } from './api.ts'
import { CommandPalette } from './components/CommandPalette.tsx'
import { ConversationView } from './components/ConversationView.tsx'
import { Dock } from './components/Dock.tsx'
import { EmptyView } from './components/EmptyView.tsx'
import { SettingsPage } from './components/SettingsPage.tsx'
import { TrajectoryPage } from './components/TrajectoryPage.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { relativeTime } from './time.ts'
import { useThread } from './useThread.ts'
import type { 面板条目 } from './commands.ts'

type View = 'conv' | 'empty' | 'settings' | 'trajectory'
type Theme = 'light' | 'dark'

const 查询 = new URLSearchParams(location.search)
const 初始主题: Theme = 查询.get('theme') === 'dark' ? 'dark' : 'light'
const 初始视图: View = 查询.get('view') === 'settings'
  ? 'settings'
  : 查询.get('view') === 'trajectory' ? 'trajectory' : 查询.get('view') === 'empty' ? 'empty' : 'conv'
const 初始会话 = 查询.get('session')

/** 应用外壳：左栏（真实会话列表）+ 中列（真会话流 / 新建会话）+ 右栏。 */
export function App() {
  const [theme, setTheme] = useState<Theme>(初始主题)
  const [view, setView] = useState<View>(初始视图)
  const [groups, setGroups] = useState<readonly SessionGroupInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeName, setActiveName] = useState<string | null>(初始会话)
  const [title, setTitle] = useState('新会话')
  const [dockOpen, setDockOpen] = useState(true)
  // 回合改动卡「查看变更」：自增一次 = 打开右栏并切到「改动」tab（Dock 监听这个信号）
  const [changesSignal, setChangesSignal] = useState(0)
  const [sendError, setSendError] = useState<string | null>(null)
  const [palette, setPalette] = useState(false)
  const thread = useThread(activeName)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  // ⌘K / Ctrl+K = 命令面板（再按一次关掉）；⌘, = 设置（侧栏那枚 kbd 得真能用）。
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPalette((open) => !open)
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === ',') {
        event.preventDefault()
        setView('settings')
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 't') {
        event.preventDefault()
        setView('trajectory')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const response = await fetchSessions()
      setGroups(response.groups)
      setLoadError(null)
      const wanted = new URLSearchParams(location.search).get('session') ?? 初始会话
      if (wanted !== null) {
        for (const group of response.groups) {
          const row = group.sessions.find((item) => item.name === wanted)
          if (row !== undefined) {
            setActiveName(row.name)
            setTitle(row.title ?? row.name)
            return
          }
        }
        // 深链指向不存在的会话：交给 `/thread` 的 404 显示「会话读取失败」，不悄悄换成别的会话。
        setActiveName(wanted)
        setTitle(wanted)
        return
      }
      setTitle((current) => current)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  // 没有深链时默认打开第一个会话（活动工作区优先）——不再用静态样例冒充真会话。
  useEffect(() => {
    if (loading || view !== 'conv' || activeName !== null) return
    if (new URLSearchParams(location.search).get('session') !== null) return
    const group = groups.find((item) => item.active) ?? groups[0]
    const row = group?.sessions[0]
    if (row === undefined) return
    setActiveName(row.name)
    setTitle(row.title ?? row.name)
    history.replaceState(null, '', `/?session=${encodeURIComponent(row.name)}`)
  }, [loading, groups, view, activeName])

  const toggleTheme = (): void => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'))
  }

  const openSession = (name: string, nextTitle?: string): void => {
    setView('conv')
    setActiveName(name)
    setTitle(nextTitle ?? name)
    history.replaceState(null, '', `/?session=${encodeURIComponent(name)}`)
  }

  const newChat = (): void => {
    setView('empty')
    setActiveName(null)
    setTitle('新会话')
    history.replaceState(null, '', '/')
  }

  const select = (row: SessionRow): void => {
    openSession(row.name, row.title ?? row.name)
  }

  // 命令面板条目：动作在前（全局命令），会话按侧栏顺序在后；不做拼音/模糊，够用即止。
  const 现在 = Date.now()
  const paletteItems: readonly 面板条目[] = [
    { id: 'action:new', group: '动作', label: '新会话', hint: '⌘N', keywords: 'new chat', run: newChat },
    { id: 'action:settings', group: '动作', label: '打开设置', hint: '⌘,', keywords: 'settings 提供方 模型 外观', run: () => { setView('settings') } },
    { id: 'action:trajectory', group: '动作', label: '打开轨迹', hint: '⌘T', keywords: 'trajectory 轨迹 时间线 用量 tokens', run: () => { setView('trajectory') } },
    { id: 'action:theme', group: '动作', label: theme === 'dark' ? '切换到浅色主题' : '切换到深色主题', hint: '主题', keywords: 'theme dark light', run: () => { setTheme(theme === 'dark' ? 'light' : 'dark') } },
    { id: 'action:reload', group: '动作', label: '刷新会话列表', hint: 'R', keywords: 'refresh reload', run: () => { void reload() } },
    ...groups.flatMap((group) => group.sessions.map((row) => ({
      id: `session:${row.name}`,
      group: '会话' as const,
      label: row.title ?? row.name,
      hint: relativeTime(row.lastActiveMs, 现在),
      keywords: `${row.name} ${group.name}`,
      run: () => { setView('conv'); select(row) },
    }))).slice(0, 80),
  ]

  const send = async (text: string): Promise<void> => {
    if (activeName === null) return
    setSendError(null)
    try {
      await sendPrompt(text, activeName, thread.view?.sessionId)
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error))
    } finally {
      await thread.reload()
      await reload()
    }
  }

  const sendFromEmpty = async (text: string): Promise<void> => {
    setSendError(null)
    try {
      const result = await sendPrompt(text)
      openSession(result.logFile, text.length > 24 ? `${text.slice(0, 24)}…` : text)
      await reload()
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error))
    }
  }

  // 设置是整页视图：会话列表与 dock 都不渲染（左上角「← 返回」退回会话），与参考一致。
  if (view === 'settings') {
    return (
      <div className="app">
        <SettingsPage
          onClose={() => { setView(activeName === null ? 'empty' : 'conv') }}
          session={activeName}
          onTheme={setTheme}
        />
      </div>
    )
  }

  // 轨迹也是整页视图（会话列表与 dock 都不渲染；左上「← 返回」回会话）——与设置同一套整页规矩。
  if (view === 'trajectory') {
    return (
      <div className="app">
        <TrajectoryPage
          session={activeName}
          title={title}
          onBack={() => { setView(activeName === null ? 'empty' : 'conv') }}
        />
      </div>
    )
  }

  return (
    <div className="app">
      <Sidebar
        groups={groups}
        activeName={activeName}
        loading={loading}
        loadError={loadError}
        onNewChat={newChat}
        onSelect={select}
        onRename={async (row, nextTitle) => {
          await renameSession(row.name, nextTitle)
          if (activeName === row.name) setTitle(nextTitle)
          await reload()
        }}
        onDelete={async (row) => {
          await deleteSession(row.name)
          if (activeName === row.name) newChat()
          await reload()
        }}
        onPin={async (row) => {
          const names = groups.flatMap((group) => group.sessions.map((item) => item.name))
          await setSessionOrder([row.name, ...names.filter((name) => name !== row.name)])
          await reload()
        }}
        onReload={async () => {
          await reload()
        }}
        onOpenSettings={() => { setView('settings') }}
      />

      <main className="main">
        {sendError === null ? null : (
          <div className="conn-banner" style={{ margin: '10px auto 0', maxWidth: '812px' }}>
            <span className="warn">⚠</span>
            <span>{sendError}</span>
            <button className="btn" onClick={() => { setSendError(null) }}>知道了</button>
          </div>
        )}
        {view === 'conv' ? (
          <ConversationView
            key={activeName ?? 'none'}
            title={title}
            session={activeName}
            thread={thread}
            onToggleTheme={toggleTheme}
            onSend={send}
            onStop={() => {
              if (activeName !== null) void interruptSession(activeName)
            }}
            onBack={newChat}
            onTrajectory={() => { setView('trajectory') }}
            onViewChanges={() => { setDockOpen(true); setChangesSignal((value) => value + 1) }}
          />
        ) : (
          <EmptyView onToggleTheme={toggleTheme} onSend={(text) => { void sendFromEmpty(text) }} />
        )}
      </main>

      {palette ? <CommandPalette items={paletteItems} onClose={() => { setPalette(false) }} /> : null}
      <Dock collapsed={!dockOpen} changesSignal={changesSignal} onToggle={() => setDockOpen((open) => !open)} />
    </div>
  )
}
