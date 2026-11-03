import { useCallback, useEffect, useState } from 'react'

import { deleteSession, fetchSessions, renameSession, setSessionOrder, type SessionGroupInfo, type SessionRow } from './api.ts'
import { ConversationView } from './components/ConversationView.tsx'
import { Dock } from './components/Dock.tsx'
import { EmptyView } from './components/EmptyView.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { defaultSessionTitle } from './data.ts'

type View = 'conv' | 'empty'
type Theme = 'light' | 'dark'

const 查询 = new URLSearchParams(location.search)
const 初始主题: Theme = 查询.get('theme') === 'dark' ? 'dark' : 'light'
const 初始视图: View = 查询.get('view') === 'empty' ? 'empty' : 'conv'
const 初始会话 = 查询.get('session')

/** 应用外壳：左栏（真实会话列表）+ 中列（会话页 / 新建会话）+ 右栏。 */
export function App() {
  const [theme, setTheme] = useState<Theme>(初始主题)
  const [view, setView] = useState<View>(初始视图)
  const [groups, setGroups] = useState<readonly SessionGroupInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeName, setActiveName] = useState<string | null>(null)
  const [title, setTitle] = useState(defaultSessionTitle)
  const [extraUser, setExtraUser] = useState<readonly string[]>([])
  const [dockOpen, setDockOpen] = useState(true)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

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
            break
          }
        }
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const toggleTheme = (): void => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'))
  }

  const newChat = (): void => {
    setView('empty')
    setActiveName(null)
    history.replaceState(null, '', '/')
  }

  const select = (row: SessionRow): void => {
    setView('conv')
    setActiveName(row.name)
    setTitle(row.title ?? row.name)
    history.replaceState(null, '', `/?session=${encodeURIComponent(row.name)}`)
  }

  const sendFromEmpty = (text: string): void => {
    setView('conv')
    setTitle(text.length > 24 ? `${text.slice(0, 24)}…` : text)
    setExtraUser((current) => [...current, text])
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
          if (activeName === row.name) {
            setActiveName(null)
            setView('empty')
            history.replaceState(null, '', '/')
          }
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
      />

      <main className="main">
        {view === 'conv' ? (
          <ConversationView
            title={title}
            extraUser={extraUser}
            onToggleTheme={toggleTheme}
            onSend={(text) => {
              setExtraUser((current) => [...current, text])
            }}
          />
        ) : (
          <EmptyView onToggleTheme={toggleTheme} onSend={sendFromEmpty} />
        )}
      </main>

      <Dock collapsed={!dockOpen} onToggle={() => setDockOpen((open) => !open)} />
    </div>
  )
}
