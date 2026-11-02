/**
 * 页面外壳（`spec/web-frontend.md` 决策 2：**不引路由**，三段式布局与旧页面逐块对应）。
 *
 * 结构与 class/id **沿用旧页面**（`packages/server/src/ui/html.ts`）：`page.css` 是逐字搬过来的
 * 令牌与布局层，id 对不上就等于重写一遍样式——迁移的判据是「同一份样式、换渲染层」，不是重画。
 * 这一版完成 P0 主链路：侧栏列表 / 会话流 / composer / 会话头 / 提示行；右栏与设置按批次补。
 */
import { useEffect, useState, type ReactNode } from 'react'

import { AskBar } from './components/AskBar.tsx'
import { Composer } from './components/Composer.tsx'
import { SessionHead } from './components/SessionHead.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { JumpToBottom, SessionStats, Stream, TodoDock, TurnRail } from './components/Stream.tsx'
import { Dock, toggleDock, useDockUi } from './dock/Dock.tsx'
import { SettingsPanel } from './settings/SettingsPanel.tsx'
import { AccessChip } from './access/AccessChip.tsx'
import { TrajectoryView, type TrajViewMode } from './traj/TrajectoryView.tsx'
import { resolveUiScale } from './core/ui-scale.ts'
import { store } from './state/store.ts'
import { useStore } from './state/useStore.ts'
import type { Prefs } from './lib/types.ts'

/** 偏好落地（主题 / 字号 / 缩放）：与旧 `applyPrefs` 同一组 CSS 变量，接缝只有 5 个。 */
function useApplyPrefs(prefs: Prefs): void {
  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = (): void => {
      root.dataset.theme = prefs.theme === 'system' ? (media.matches ? 'dark' : 'light') : prefs.theme
    }
    applyTheme()
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [prefs.theme])

  useEffect(() => {
    const root = document.documentElement
    // 字号与行高**一起走**：行高 = 基线 22px + 同一个 delta（旧页面同款，比例行高会把中文长段落拉散）
    root.style.setProperty('--daluo-content-font-size', `${prefs.fontSize}px`)
    root.style.setProperty('--daluo-content-font-delta', `${prefs.fontSize - 14}px`)
  }, [prefs.fontSize])

  useEffect(() => {
    const root = document.documentElement
    const apply = (): void => {
      const scale = resolveUiScale(prefs.scale, window.innerWidth, window.innerHeight) as number
      root.style.setProperty('--ui-scale', String(scale))
    }
    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [prefs.scale])
}

/** 首次进入：拉列表 + 偏好，并恢复上次在看的会话（localStorage `daluo.session`）。 */
function useBootstrap(): void {
  useEffect(() => {
    void store.init()
  }, [])
}

export function App(): ReactNode {
  const state = useStore()
  const [settingsOpen, setSettingsOpen] = useState(false)
  // 「最近一次跳转命中的 seq」= 旧页 lastJumpSeq：刚跳过去的回合格外不能马上被折起来
  const [focusSeq, setFocusSeq] = useState<number | null>(null)
  const dock = useDockUi()
  const [view, setView] = useState<TrajViewMode>('events')
  useBootstrap()
  useApplyPrefs(state.prefs)

  return (
    <main>
      <Sidebar
        groups={state.sessions}
        activeRoot={state.activeRoot}
        session={state.session}
        showArchived={state.showArchived}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <section id="conv">
        <SessionHead
          session={state.session}
          dockOpen={dock.open}
          onToggleDock={toggleDock}
          view={view}
          onView={setView}
        />
        <div className="streamwrap">
          <div id="stream" className={view === 'trajectory' ? 'traj-mode' : undefined}>
            {view === 'trajectory' ? (
              <TrajectoryView session={state.session} />
            ) : (
              <>
                <Stream
                  events={state.events}
                  pendingUser={state.pendingUser}
                  running={state.running}
                  session={state.session?.name ?? null}
                  processDisplay={state.prefs.processDisplay}
                  focusSeq={focusSeq}
                />
                {state.note !== null && !settingsOpen ? (
                  <div className={`note${state.note.tone === 'error' ? ' err' : ''}`} key={state.note.id}>
                    {state.note.text}
                  </div>
                ) : null}
              </>
            )}
          </div>
          {view === 'trajectory' ? null : <TurnRail events={state.events} onJumpSeq={setFocusSeq} />}
        </div>
        <AskBar ask={state.ask} running={state.running} />
        <Composer
          prefs={state.prefs}
          running={state.running}
          queueCount={state.queue.length}
          hasSession={state.session !== null}
          onOpenSettings={() => setSettingsOpen(true)}
          toolsSlot={
            <AccessChip
              session={state.session?.name ?? null}
              events={state.events}
              envProfile={state.profile}
              onNote={(text, tone) => store.note(text, tone)}
            />
          }
        />
      </section>
      <Dock />
      <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  )
}
