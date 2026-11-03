import { useEffect, useState } from 'react'

import { ConversationView } from './components/ConversationView.tsx'
import { Dock } from './components/Dock.tsx'
import { EmptyView } from './components/EmptyView.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { defaultSessionTitle } from './data.ts'

type View = 'conv' | 'empty'
type Theme = 'light' | 'dark'

/** 应用外壳：左栏 + 中列（会话页 / 新建会话）+ 右栏。 */
const 查询 = new URLSearchParams(location.search)
const 初始主题: Theme = 查询.get('theme') === 'dark' ? 'dark' : 'light'
const 初始视图: View = 查询.get('view') === 'empty' ? 'empty' : 'conv'

export function App() {
  const [theme, setTheme] = useState<Theme>(初始主题)
  const [view, setView] = useState<View>(初始视图)
  const [activeId, setActiveId] = useState<string | null>('m1')
  const [title, setTitle] = useState(defaultSessionTitle)
  const [extraUser, setExtraUser] = useState<readonly string[]>([])
  const [dockOpen, setDockOpen] = useState(true)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  const toggleTheme = (): void => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'))
  }

  const newChat = (): void => {
    setView('empty')
    setActiveId(null)
  }

  const sendFromEmpty = (text: string): void => {
    setView('conv')
    setTitle(text.length > 24 ? `${text.slice(0, 24)}…` : text)
    setExtraUser((current) => [...current, text])
  }

  return (
    <div className="app">
      <Sidebar
        activeId={activeId}
        onNewChat={newChat}
        onSelect={(id, nextTitle) => {
          setView('conv')
          setActiveId(id)
          setTitle(nextTitle)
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

      {dockOpen ? <Dock onCollapse={() => setDockOpen(false)} /> : null}
    </div>
  )
}
