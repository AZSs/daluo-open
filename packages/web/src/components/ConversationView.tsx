import { useEffect, useRef, useState } from 'react'

import { answerAsk, fetchRunning, setSessionProfile, type AnswerBody, type ThreadImageData } from '../api.ts'
import { goalAction, setPlanMode } from '../goalApi.ts'
import { 解析目标命令 } from '../goalCommand.ts'
import { editQueued, enqueueInput, removeQueued, steerQueued } from '../sessionInput.ts'
import { fetchReadPosition, saveReadPosition } from '../api.ts'
import { 值得上报, 恢复可见数, 该上报, 锚点seq } from '../readPosition.ts'
import { useTaskPanels } from '../useTaskPanels.ts'
import type { PanelKind } from '../taskPanels.ts'
import type { ThreadState } from '../useThread.ts'
import { PermissionBar, type ExpiredAsk } from './AskCards.tsx'
import { PanelChips, TaskPanelPopover } from './TaskPanels.tsx'
import { Composer, type ComposerHandle } from './Composer.tsx'
import { PluginSlot, 页面槽位 } from '../pluginClient/slots.tsx'
import { ModBand } from './ModBand.tsx'
import { GoalBar } from './GoalBar.tsx'
import { PlanBar } from './PlanCard.tsx'
import { AttachmentDropOverlay, useFileDrop } from './AttachmentDrop.tsx'
import { QueueDock } from './QueueDock.tsx'
import { Thread } from './Thread.tsx'
import { TopBar } from './TopBar.tsx'
import { TeammateChat } from './TeammateChat.tsx'

interface ConversationViewProps {
  readonly title: string
  /** 会话日志名（`/answer` 的路径门参数）；null = 还没选中会话。 */
  readonly session: string | null
  readonly thread: ThreadState
  readonly onToggleTheme: () => void
  readonly onSend: (text: string, images?: readonly { readonly path: string }[]) => Promise<void>
  readonly onStop: () => void
  readonly onBack: () => void
  /** 顶栏「轨迹」入口（整页轨迹视图）。 */
  readonly onTrajectory: () => void
  /** 顶栏「旁路对话」入口（P1-73 SideChat）。 */
  readonly onSideChat?: () => void
  /** **导出会话**（`D-26`）：顶栏 ↗。没给就不画那枚按钮。 */
  readonly onExport?: () => void
  /** **更多**（`D-26`）：顶栏 ⋯，开命令面板。没给就不画。 */
  readonly onMore?: () => void

  /** 回合改动卡「查看变更」→ 打开右栏「改动」tab（App 负责 dock 的开/切）。 */
  readonly onViewChanges?: () => void
  /** 工具卡「看文件」→ 打开右栏「文件」页签并定位行（issue #89；App 负责 dock 的开/切）。 */
  readonly onOpenFile?: (path: string, line: number) => void
  /** 消息级分叉（模块 14）：App 负责调服务端、切会话、弹「已分叉」弹窗。 */
  readonly onFork?: (target: { readonly at: number; readonly quote: string; readonly round: number; readonly ts?: string; readonly kind: 'user' | 'assistant' }) => Promise<void>
  /** 模块 20：从这条用户消息之前分叉 + 重发同一 prompt（App 负责新会话与自动发送）。 */
  readonly onReanswer?: (target: { readonly seq: number; readonly text: string; readonly ts?: string; readonly images?: readonly ThreadImageData[] }) => Promise<void>
  /** 模块 22：搜索命中跳转带的 seq（Thread 滚到那条并高亮）。 */
  readonly focusSeq?: number
}

/** 历史分页的步长：一次多露 12 个回合（原型 02 的「载入更早的 40 条」按条数展示，这里按回合）。 */
const 页大小 = 12

/** 会话页：顶栏 + 真会话流（`/thread` 投影 + `/events` 跟随）+ 输入卡 + 断线/失败/载入态。 */
export function ConversationView({ title, session, thread, onToggleTheme, onSend, onStop, onBack, onTrajectory, onSideChat, onExport, onMore, onViewChanges, onOpenFile, onFork, onReanswer, focusSeq }: ConversationViewProps) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  /**
   * `$.prompt.*`（AC-33）：`fill` 填草稿、`submit` 提交。**监听器不能因每次敲键重挂**，
   * 所以用 ref 拿最新草稿（submit 单独来时没有自带文本）；消费由服务端 `?prompt=1` 读后即清。
   */
  const draftRef = useRef('')
  useEffect(() => { draftRef.current = draft }, [draft])
  useEffect(() => {
    const 处理 = (e: Event): void => {
      const req = (e as CustomEvent<{ kind?: unknown; text?: unknown }>).detail
      if (req === null || typeof req !== 'object') return
      if (req.kind === 'fill') {
        setDraft(typeof req.text === 'string' ? req.text : '')
        return
      }
      if (req.kind !== 'submit') return
      const text = (typeof req.text === 'string' ? req.text : draftRef.current).trim()
      if (text === '') return
      setDraft('')
      setSending(true)
      void onSend(text).finally(() => { setSending(false) })
    }
    window.addEventListener('daluo:mods-prompt', 处理)
    return () => window.removeEventListener('daluo:mods-prompt', 处理)
  }, [onSend])
  // 拖拽投递：整个会话页都是投递区；文件交给输入卡（附件状态只在那边存一份）。
  const composerRef = useRef<ComposerHandle>(null)
  const drop = useFileDrop(
    (files) => { composerRef.current?.addFiles(files) },
    // 桌面载体能拿到真实路径 ⇒ 插路径（不复制文件）；浏览器载体走不到这里（桥为 null）
    (paths) => { composerRef.current?.addPaths(paths) },
  )
  // 服务端口径的「真在跑」：拉 `/running` 得到。**不信本地那次请求的 Promise**——请求一断
  // （页面刷新、网络抖动、服务端重启）就永远收不掉「思考中」，2026-11-04 用户踩到过。
  const [running, setRunning] = useState(false)
  /**
   * **每调用**的运行快照（`D-29` 修正 / `U-33` P1-1）：服务端 `/running` 交付「此刻在跑的
   * toolCallId 集合 + 该快照的日志 seq 水位」。工具行据此逐条判「进行中 / 中断」——
   * 会话级 `busy` 判不出"这条旧调用早就不在了"。
   */
  const [在跑调用, set在跑调用] = useState<ReadonlySet<string>>(() => new Set())
  const [水位, set水位] = useState<number | undefined>(undefined)
  /** 服务端口径的运行阶段（`post` = 只剩记忆提取/上下文上报）；undefined = 老服务端。 */
  const [阶段, set阶段] = useState<'model' | 'tools' | 'post' | undefined>(undefined)
  const [seconds, setSeconds] = useState(0)
  const busy = sending || running
  const [visible, setVisible] = useState(页大小)
  /**
   * **读位**（`D-17`）：进会话时从服务端取回「上次读到哪儿」并恢复可见回合数；
   * 用户展开更早/切会话时**节流上报**回去（服务端存，换机器跟着走）。
   * 只在**值变了**且**过了节流间隔**才发 —— 停着不动不许一直 POST。
   */
  const 上次上报 = useRef<{ 毫秒: number; 位: { seq: number; visible: number } | null }>({ 毫秒: 0, 位: null })
  useEffect(() => {
    if (session === null || session === '') return
    let 作废 = false
    void fetchReadPosition(session)
      .then((r) => {
        if (作废 || r.position === null) return
        setVisible((当前) => 恢复可见数(r.position, thread.view?.turns.length ?? 0, 页大小) ?? 当前)
      })
      .catch(() => {
        // 取不到读位只影响「记不记得住上次」——不该让会话打不开
      })
    return () => { 作废 = true }
  }, [session, thread.view?.turns.length])
  useEffect(() => {
    if (session === null || session === '') return
    const 回合们 = thread.view?.turns ?? []
    const 锚 = 锚点seq(回合们.map((t) => t.seq), visible)
    if (锚 === null) return
    const 现在 = { seq: 锚, visible }
    const 状态 = 上次上报.current
    if (!值得上报(状态.位, 现在) || !该上报(状态.毫秒, Date.now())) return
    上次上报.current = { 毫秒: Date.now(), 位: 现在 }
    void saveReadPosition(session, 现在.seq, 现在.visible).catch(() => {
      // 上报失败不打扰用户；下次值变时会再试
    })
  }, [session, visible, thread.view?.turns])
  // 模块 22：搜索命中可能落在「还没加载的早期回合」——先把窗口放到全量，再让 Thread 滚过去。
  useEffect(() => {
    const 数据 = thread.view
    if (focusSeq === undefined || 数据 === null) return
    setVisible((current) => Math.max(current, 数据.turns.length))
  }, [focusSeq, thread.view])
  // 409（来晚了/回合已结束）的确认留痕：用户定稿「过期卡留在消息流里可追溯」。
  const [expired, setExpired] = useState<readonly ExpiredAsk[]>([])
  const [profileError, setProfileError] = useState<string | null>(null)
  // 队列操作失败的服务端原话（卡片里就地显示，不换通用文案）。
  const [queueError, setQueueError] = useState<string | null>(null)
  /** 模块 19：正在对话的团队成员名（null = 抽屉关着）。 */
  const [teammate, setTeammate] = useState<string | null>(null)
  /** 目标 / 计划模式的瞬时回执（设定、暂停、恢复、清除、失败原话）。 */
  const [toast, setToast] = useState<string | null>(null)
  /** 上一次 toast 的定时器：不清掉旧 timer，后一个 toast 会被前一个提前收走。 */
  const toastTimer = useRef<number | null>(null)
  const 提示 = (text: string): void => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    setToast(text)
    toastTimer.current = window.setTimeout(() => { setToast(null) }, 2600)
  }
  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
  }, [])
  // 模块 13：顶栏三个读数 + 弹层（团队 / 子智能体 / 后台任务）。数据轮询在 hook 里（4s）。
  const panels = useTaskPanels(session)
  const [panel, setPanel] = useState<PanelKind | null>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  const reloadRef = useRef(thread.reload)
  reloadRef.current = thread.reload
  const lastTurns = useRef(0)

  useEffect(() => {
    const el = threadRef.current
    if (el === null) return
    const count = thread.view?.turns.length ?? 0
    if (count <= lastTurns.current && thread.liveText === '') return
    lastTurns.current = count
    el.scrollTop = el.scrollHeight
  }, [thread.view, thread.liveText])

  useEffect(() => {
    if (!busy) return
    const id = setInterval(() => {
      setSeconds((value) => value + 1)
    }, 1000)
    return () => {
      clearInterval(id)
    }
  }, [busy])

  // 轮询服务端的真实运行态：进入页面时若已在跑（别处发起）也能显示「运行中」，
  // 跑完了无论本地请求有没有回来都会收掉，并重取一次投影把最后一条消息补上。
  useEffect(() => {
    if (session === null) {
      setRunning(false)
      set在跑调用(new Set())
      set水位(undefined)
      set阶段(undefined)
      return
    }
    // 换了会话 ⇒ 上一份集合/水位立刻作废（拿别的会话的 id 去判本会话，比"不知道"更糟）
    set在跑调用(new Set())
    set水位(undefined)
    set阶段(undefined)
    let alive = true
    const 查 = async (): Promise<void> => {
      try {
        const state = await fetchRunning(session)
        if (!alive) return
        set在跑调用(new Set(state.toolCallIds ?? []))
        set水位(state.seq)
        set阶段(state.phase)
        setRunning((was) => {
          if (was && !state.running) void reloadRef.current()
          return state.running
        })
        if (!state.running) setSending(false)
      } catch {
        // 查询失败不改状态：下个 tick 再试（不把「不知道」当成「没在跑」）
      }
    }
    void 查()
    const id = setInterval(() => { void 查() }, 2000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [session])

  const submit = (text: string, images?: readonly { readonly path: string }[]): void => {
    const trimmed = text.trim()
    if (trimmed === '') return
    const 目标命令 = 解析目标命令(trimmed)
    if (目标命令 !== null) {
      setDraft('')
      if (session === null) {
        提示('先发一句话建会话，再设目标')
        return
      }
      if (目标命令.kind === 'usage') {
        提示('用法：/goal <目标>')
        return
      }
      setSending(true)
      void goalAction(session, 'set', 目标命令.objective)
        .then(async () => {
          await thread.reload()
          提示('目标已设定')
        })
        .catch((error: unknown) => { 提示(error instanceof Error ? error.message : String(error)) })
        .finally(() => { setSending(false) })
      return
    }
    setDraft('')
    setSeconds(0)
    setSending(true)
    void onSend(trimmed, images).finally(() => {
      setSending(false)
    })
  }

  /** 目标操作（暂停/恢复/清除）：写一次事件再重取 `/thread`，不在前端维护影子状态。 */
  const 目标操作 = (op: 'pause' | 'resume' | 'clear'): void => {
    if (session === null) return
    void goalAction(session, op)
      .then(async () => {
        await thread.reload()
        提示(op === 'pause' ? '目标已暂停' : op === 'resume' ? '目标已恢复' : '已清除目标')
      })
      .catch((error: unknown) => { 提示(error instanceof Error ? error.message : String(error)) })
  }

  /** 计划模式开关：跑中禁用（plan/mode 下次请求装配时才读，跑中切会让同一 run 前后判据不一致）。 */
  const 切计划 = (): void => {
    if (session === null) return
    const 目标 = thread.view?.planMode !== true
    void setPlanMode(session, 目标)
      .then(async () => {
        await thread.reload()
        提示(目标 ? '计划模式已开启（只读）' : '计划模式已关闭')
      })
      .catch((error: unknown) => { 提示(error instanceof Error ? error.message : String(error)) })
  }

  /** 队列操作统一收口：失败把服务端原话留在卡片里；成功后重取 fold 投影（不维护影子队列）。 */
  const 队列 = async (run: () => Promise<void>): Promise<void> => {
    setQueueError(null)
    try {
      await run()
      await thread.reload()
    } catch (error) {
      setQueueError(error instanceof Error ? error.message : String(error))
    }
  }

  /** 运行中 Enter：草稿入队（缺省 `queued`），清空输入卡。 */
  const 入队 = (text: string): void => {
    if (session === null) return
    const content = text.trim()
    if (content === '') return
    setDraft('')
    void 队列(async () => {
      await enqueueInput(session, content)
    })
  }

  /** ⌘/Ctrl+Enter：把排队项全部改档为插话发送（`steering`，下一轮 request 前逐条投递）。 */
  const 插话全部 = (): void => {
    if (session === null) return
    const pending = thread.view?.inbox.pending ?? []
    if (pending.length === 0) return
    void 队列(async () => {
      for (const item of pending) {
        if (item.placement !== 'steering') await steerQueued(session, item.id, 'steering')
      }
    })
  }

  const 重连 = (): void => {
    void thread.reload()
  }

  // 409 之后该 ask 仍会留在投影里（日志里没有 answered）——本地已判失效的不再弹卡，只留灰色留痕。
  const expiredIds = new Set(expired.map((record) => record.id))
  const asks = (thread.view?.asks.pending ?? []).filter((ask) => !expiredIds.has(ask.id))
  const permissions = asks.filter((ask) => ask.kind === 'permission')
  const questions = asks.filter((ask) => ask.kind === 'question')
  const permission = permissions[0]
  const 切档 = (profile: 'read-only' | 'workspace' | 'danger-full'): void => {
    if (session === null) return
    void setSessionProfile(session, profile)
      .then(async () => { setProfileError(null); await thread.reload() })
      .catch((cause: unknown) => { setProfileError(cause instanceof Error ? cause.message : String(cause)) })
  }

  const 应答 = async (body: AnswerBody): Promise<void> => {
    if (session === null) return
    const ask = asks.find((item) => item.id === body.id)
    try {
      await answerAsk(session, body)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      if (ask !== undefined) {
        setExpired((current) => [...current, { id: ask.id, kind: ask.kind, question: ask.question, reason, atMs: Date.now() }])
      }
    } finally {
      await thread.reload()
    }
  }

  return (
    <div className="view" style={{ display: 'flex' }} {...drop.handlers}>
      <TopBar
        title={title}
        running={busy}
        {...(onExport === undefined ? {} : { onShare: onExport })}
        {...(onMore === undefined ? {} : { onMore })}
        onToggleTheme={onToggleTheme}
        onTrajectory={onTrajectory}
        {...(onSideChat === undefined ? {} : { onSideChat })}
        panels={
          <PanelChips
            team={panels.team}
            agents={panels.agents}
            jobs={panels.jobs}
            open={panel}
            onOpen={(kind) => { setPanel((current) => (current === kind ? null : kind)) }}
          />
        }
      />
      {panel === null || session === null ? null : (
        <TaskPanelPopover
          kind={panel}
          panel={panels}
          session={session}
          onClose={() => { setPanel(null) }}
          onOpenMember={(name) => { setTeammate(name); setPanel(null) }}
        />
      )}

      <div className="thread" ref={threadRef} data-dsh-part="scrollport">
        {thread.stream === 'closed' && thread.view !== null ? (
          <div className="conn-banner">
            <span className="warn">⚠</span>
            <span>与事件流的连接断开，自动重连中…</span>
            <button className="btn" onClick={重连}>立即重连</button>
          </div>
        ) : null}
        <div className="thread-inner">
          <Thread
            view={thread.view}
            loading={thread.loading}
            error={thread.error}
            liveText={thread.liveText}
            liveDropped={thread.liveDropped}
            visible={visible}
            onLoadEarlier={() => { setVisible((value) => value + 页大小) }}
            onRetry={() => { void thread.reload() }}
            onBack={onBack}
            questions={questions}
            expired={expired}
            onAnswer={应答}
            busy={busy}
            运行快照={{ 会话在跑: running, 在跑调用, ...(水位 === undefined ? {} : { 水位 }), ...(阶段 === undefined ? {} : { 阶段 }) }}
            onViewChanges={onViewChanges}
            onOpenFile={onOpenFile}
            onFork={onFork}
            onReanswer={onReanswer}
            focusSeq={focusSeq}
          />
        </div>
      </div>

      <div className="composer-wrap" data-dsh-surface="composer">
        {toast === null ? null : <div className="goal-toast">{toast}</div>}
        {thread.view?.goal === undefined ? null : (
          <GoalBar
            goal={thread.view.goal}
            busy={busy}
            onPause={() => { 目标操作('pause') }}
            onResume={() => { 目标操作('resume') }}
            onClear={() => { 目标操作('clear') }}
          />
        )}
        {/* 执行计划常驻条（决策 91）：目标 → 计划 → 待确认，同一条带上，讨论/打断同一视野 */}
        {thread.view === null ? null : <PlanBar todos={thread.view.todos} />}
        {permission === undefined ? null : (
          <PermissionBar ask={permission} count={permissions.length} onAnswer={应答} />
        )}

        {session === null ? null : (
          <QueueDock
            pending={thread.view?.inbox.pending ?? []}
            onEdit={async (id, content) => { await 队列(async () => { await editQueued(session, id, content) }) }}
            onRemove={async (id) => { await 队列(async () => { await removeQueued(session, id) }) }}
            onSteer={async (id) => { await 队列(async () => { await steerQueued(session, id, 'steering') }) }}
          />
        )}
        {/* 队列操作的失败原话：独立于卡片（待发项被清空时卡片会消失，错误不能跟着消失） */}
        {queueError === null ? null : <div className="q-error standalone">{queueError}</div>}

        {busy ? (
          <div className="composer-status">
            <span className="g g-run">◌</span> 运行中 · {seconds}s
            <span style={{ marginLeft: 'auto' }}>
              {permissions.length > 1 ? `还有 ${String(permissions.length)} 个等待确认` : ''}
              {(thread.view?.inbox.pending.length ?? 0) === 0 ? null : ` · 排队 ${String(thread.view?.inbox.pending.length)} 条`}
            </span>
          </div>
        ) : null}

        {/* 插件 mod 带（`X-03`）：与 TUI 的输入框上方状态带同位置 */}
        <ModBand />

        <PluginSlot name={页面槽位.输入卡Dock} />

        <Composer
          ref={composerRef}
          value={draft}
          onChange={setDraft}
          contextLabel="ctx —"
          session={session ?? undefined}
          profile={thread.view?.profile}
          onProfile={切档}
          busy={busy}
          onSend={submit}
          onQueue={入队}
          onInterjectAll={插话全部}
          planMode={thread.view?.planMode === true}
          planDisabled={busy}
          onTogglePlan={切计划}
          onStop={() => {
            setSending(false)
            onStop()
          }}
        />
      </div>
      {drop.dragging ? <AttachmentDropOverlay /> : null}
      {teammate === null || session === null ? null : (
        <TeammateChat session={session} name={teammate} onClose={() => { setTeammate(null) }} />
      )}
    </div>
  )
}
