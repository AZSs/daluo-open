/**
 * 页面外壳（`spec/web-frontend.md` 决策 2：**不引路由**，三段式布局与旧页面逐块对应）。
 *
 * 结构与 class/id **沿用旧页面**（`packages/server/src/ui/html.ts`）：`page.css` 是逐字搬过来的
 * 令牌与布局层，id 对不上就等于重写一遍样式——迁移的判据是「同一份样式、换渲染层」，不是重画。
 * 这一版完成 P0 主链路：侧栏列表 / 会话流 / composer / 会话头 / 提示行；右栏与设置按批次补。
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'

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
import { buildStreamModel } from './stream/stream-model.ts'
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
    // 只写**字号**；行高增量（--daluo-content-font-delta）由 token 层的 dsh 公式派生
    // `calc(var(--daluo-content-font-size,14px) - 14px)`——与 dsh theme presenter 同口径：
    // 行高 = 基线 22px + 同一个 delta（旧页面同款，比例行高会把中文长段落拉散）。
    root.style.setProperty('--daluo-content-font-size', `${prefs.fontSize}px`)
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

  // 空态判据与 Stream 同源（`model.turns.length === 0 && pendingUser === null`）：旧页给 `#conv`
  // 打 `data-hero="1"` 让 composer 与 hero 一起垂直居中（`page.js:5103`）。只有 session 元事件的
  // 空会话 events 非空但 turns 为空，仍算空态——所以不能拿 `events.length === 0` 顶替。
  const heroEmpty = useMemo(() => {
    if (state.pendingUser !== null) return false
    return buildStreamModel(state.events).turns.length === 0
  }, [state.events, state.pendingUser])

  // 跳到检索命中的那一条（旧页 addSeq：滚到质心 + flash；`page.js:289-302`）。
  // 只在 focusSeq 真的变了时滚一次；跳到会话的第一次渲染时节点可能还没挂，用 rAF 等一帧。
  useEffect(() => {
    if (focusSeq === null) return
    const frame = requestAnimationFrame(() => {
      const node = document.querySelector(`#stream [data-seq="${focusSeq}"]`)
      if (node === null) return
      node.scrollIntoView({ block: 'center' })
      node.classList.add('flash')
      window.setTimeout(() => node.classList.remove('flash'), 1700)
    })
    return () => cancelAnimationFrame(frame)
  }, [focusSeq])

  return (
    <main>
      <Sidebar
        groups={state.sessions}
        activeRoot={state.activeRoot}
        session={state.session}
        showArchived={state.showArchived}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenHit={(hit) => {
          // 旧页 `subscribe(hit.file, hit.seq)`：/search 只搜活动根，hit.file 是该根下的 `.jsonl` basename。
          if (state.activeRoot !== null) store.openSession(state.activeRoot, hit.file)
          setFocusSeq(hit.seq)
        }}
      />
      <section id="conv" data-hero={heroEmpty && view === 'events' ? '1' : undefined}>
        <SessionHead
          session={state.session}
          dockOpen={dock.open}
          onToggleDock={toggleDock}
          view={view}
          onView={setView}
        />
        {/* 会话体三段（dsh ConversationRoot.module.css：`.body` / `.scrollBody` / `.viewArea`）。
            **滚动器 = `.scrollbody`**，消息列 `#stream` 只负责居中（max-width 845）；输入区是
            `.composerseat`（dsh 同名，`position:sticky;bottom:0`）——滚到顶时它仍贴底、正文从它底下
            淡出。TurnRail 挂在 `.convbody` 上（绝对定位，不随内容滚走）。 */}
        <div className="convbody">
          <div className="scrollbody" data-conversation-scroll="">
            <div className="viewArea streamwrap">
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
                      workspaceName={
                        state.activeRoot === null ? null : (state.activeRoot.split('/').filter(Boolean).pop() ?? null)
                      }
                      onOpenWorkspace={() => {
                        // 旧页 chip 就是「用头部那个控件」：等价于点一下侧栏 `#wsgroup`（trigger 自带开合）。
                        document.getElementById('wsgroup')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
                      }}
                    />
                    {state.note !== null && !settingsOpen ? (
                      <div className={`note${state.note.tone === 'error' ? ' err' : ''}`} key={state.note.id}>
                        {state.note.text}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </div>
            <div className="composerseat" data-composer-seat="">
              {/* key = ask.id：换一条请求就重置输入态（上一条的草稿/勾选不带进下一条）。 */}
              <AskBar key={state.ask?.id ?? 'none'} ask={state.ask} running={state.running} />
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
              {/* dsh 的统计 dock 在输入卡片**下方**（`InputBar` root 的 .dock，12px 间距、4px 顶距） */}
              <SessionStats events={state.events} />
            </div>
          </div>
          {view === 'trajectory' ? null : <TurnRail events={state.events} onJumpSeq={setFocusSeq} />}
        </div>
      </section>
      <Dock />
      <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  )
}
