import { useCallback, useEffect, useMemo, useState } from 'react'

import { archiveSession, deleteSession, fetchSessions, forkSession, interruptSession, renameSession, setSessionLabels, setSessionOrder, switchWorkspace, type SessionGroupInfo, type SessionRow, type ThreadImageData } from './api.ts'
import { createSession, sendPrompt } from './chatSendApi.ts'
import { 发送首句 } from './emptySessionSend.ts'
import { 取桌面桥 } from './desktopBridge.ts'
import { ackReminder, fetchReminders, type ReminderData } from './api.ts'
import { 首个待提醒 } from './reminderBanner.ts'
import { ReminderBanner } from './components/ReminderBanner.tsx'
import { 解析目标命令 } from './goalCommand.ts'
import type { SearchHitData } from './searchApi.ts'
import { 分叉锚在之前, 重试去向 } from './retrySend.ts'
import { CommandPalette } from './components/CommandPalette.tsx'
import { ConversationView } from './components/ConversationView.tsx'
import type { 顶栏视图 } from './components/TopBar.tsx'
import { Dock } from './components/Dock.tsx'
import { EmptyView } from './components/EmptyView.tsx'
import { ForkDoneDialog, type ForkDoneInfo } from './components/ForkDoneDialog.tsx'
import { SettingsPage } from './components/SettingsPage.tsx'
import { TrajectoryPage } from './components/TrajectoryPage.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { TitleBar } from './components/TitleBar.tsx'
import { SessionTabs } from './components/SessionTabs.tsx'
import { SideChat } from './components/SideChat.tsx'
import { relativeTime } from './time.ts'
import { useThread } from './useThread.ts'
import { 关闭后激活, 加页签, 关页签, 存页签, 页签存储键, 读页签 } from './sessionTabs.ts'
import type { 面板条目 } from './commands.ts'

type View = 'conv' | 'empty' | 'settings' | 'trajectory'
type Theme = 'light' | 'dark'

const 查询 = new URLSearchParams(location.search)
const 初始主题: Theme = 查询.get('theme') === 'dark' ? 'dark' : 'light'
const 初始视图: View = 查询.get('view') === 'settings'
  ? 'settings'
  : 查询.get('view') === 'trajectory' ? 'trajectory' : 查询.get('view') === 'empty' ? 'empty' : 'conv'
const 初始会话 = 查询.get('session')
/** 模块 22：搜索命中跳转带的 seq（滚到那条消息并高亮）。 */
const 初始焦点 = (() => { const raw = 查询.get('seq'); const value = raw === null ? Number.NaN : Number(raw); return Number.isInteger(value) && value > 0 ? value : undefined })()

/** 应用外壳：左栏（真实会话列表）+ 中列（真会话流 / 新建会话）+ 右栏。 */
export function App() {
  const [theme, setTheme] = useState<Theme>(初始主题)
  const [view, setView] = useState<View>(初始视图)
  const [groups, setGroups] = useState<readonly SessionGroupInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeName, setActiveName] = useState<string | null>(初始会话)
  /** 打开过的会话页签（P1-73 子项）：身份 = 会话文件名，持久化在 localStorage。 */
  const [页签s, set页签s] = useState<readonly string[]>(() => {
    const 浏览器storage = typeof localStorage === 'undefined' ? null : localStorage
    const 初始 = 读页签(浏览器storage)
    return 初始会话 === null ? 初始 : 加页签(初始, 初始会话)
  })
  useEffect(() => {
    存页签(typeof localStorage === 'undefined' ? null : localStorage, 页签s)
  }, [页签s])
  /** 页签标题：会话清单里的 title（还没有清单时退回文件名）。 */
  const 页签标题表 = useMemo(
    () => new Map(groups.flatMap((group) => group.sessions.map((row) => [row.name, row.title ?? row.name] as const))),
    [groups],
  )
  const [title, setTitle] = useState('新会话')
  const [dockOpen, setDockOpen] = useState(true)
  /** 旁路对话面板（P1-73 SideChat）：独立于主会话，不写主日志。 */
  const [sideChatOpen, setSideChatOpen] = useState(false)
  // 回合改动卡「查看变更」：自增一次 = 打开右栏并切到「变更」页签（Dock 监听这个信号）
  const [changesSignal, setChangesSignal] = useState(0)
  // 顶栏「编辑」：自增一次 = 打开右栏并切到「文件」页签（决策 103；Dock 监听这个信号）
  const [filesSignal, setFilesSignal] = useState(0)
  /** 右栏当前页签类型（Dock 上报）。顶栏「应用 / 编辑」的亮灭由「右栏是否开着且停在『文件』」决定。 */
  const [dockKind, setDockKind] = useState('files')
  /**
   * 顶栏两态（决策 103）：**编辑 = 右栏开着且停在「文件」**，其余都算「应用」（只看会话）。
   * 为什么不另立一个模式变量：右栏的开合与当前页签才是真源，多一个变量迟早对不上
   * （用户点右栏的「变更」页签时，顶栏必须自己跟着灭）。
   */
  const 顶栏选中: 顶栏视图 = dockOpen && dockKind === 'files' ? '编辑' : '应用'
  const 切顶栏视图 = useCallback((next: 顶栏视图): void => {
    if (next === '编辑') {
      setDockOpen(true)
      setFilesSignal((value) => value + 1)
      return
    }
    // 「应用」= 收起右栏，回到只看会话（页签不关，再展开还在）
    setDockOpen(false)
  }, [])
  /** 工具卡「看文件」：带路径+行号的一次性打开请求（Dock 监听并切到「文件」页签；issue #89）。 */
  const [openFileSignal, setOpenFileSignal] = useState<{ readonly path: string; readonly line: number; readonly rel?: string; readonly nonce: number } | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  /**
   * 模块 20：最近一次失败的发送 payload（只存内存；成功/取消后清掉）。
   * `会话`（`U-33` P1-2）：**空态首句失败时**建出来的那个会话——重试只往它里面发，
   * **绝不再 createSession**（旧行为会再建一个，第一个成孤儿）。
   */
  const [retry, setRetry] = useState<{ readonly text: string; readonly images?: readonly { readonly path: string }[]; readonly 会话?: string } | null>(null)
  const [retrying, setRetrying] = useState(false)
  /** 模块 20：一次性提示（重答成功等）；与错误横幅共用一个位置。 */
  const [notice, setNotice] = useState<string | null>(null)
  /**
   * **定时提醒**（`D-16`）：30s 拉一次 `/reminders`（本地端点，代价极小）。
   * 到点**只显示横幅、不自动跑** —— 横幅上只有「知道了」，没有「开始执行」。
   */
  const [提醒条, set提醒条] = useState<ReminderData | undefined>(undefined)
  useEffect(() => {
    let 停 = false
    const 拉 = async (): Promise<void> => {
      try {
        const r = await fetchReminders()
        if (!停) set提醒条(首个待提醒(r.due))
      } catch {
        // 取不到提醒只影响"到点提不提醒"，不该弹错误
      }
    }
    void 拉()
    const 定时 = window.setInterval(() => { void 拉() }, 30_000)
    return () => { 停 = true; window.clearInterval(定时) }
  }, [])
  const [palette, setPalette] = useState(false)
  // 分叉完成的落点/来源（模块 14）：切到新会话后弹一次说明；「回到源会话」要能跳回去。
  const [forkDone, setForkDone] = useState<ForkDoneInfo | null>(null)
  const thread = useThread(activeName, (帧) => {
    if (帧.kind === '打开文件' || 帧.kind === '交付文件') {
      setDockOpen(true)
      // 交付文件与「打开文件」走**同一条**预览通道：差别只在语义（一个是定位、一个是产物）。
      const line = 帧.kind === '打开文件' ? 帧.line : 0
      setOpenFileSignal({ path: 帧.path, line, ...(帧.rel === undefined ? {} : { rel: 帧.rel }), nonce: Date.now() })
      return
    }
    setNotice(
      帧.丢的是 === '交付文件'
        ? `有 ${String(帧.dropped)} 条交付请求因界面不可见被丢弃（产物仍在工作区里，可在文件页签手动打开）`
        : `有 ${String(帧.dropped)} 条打开文件请求因界面不可见被丢弃（可在文件页签手动打开）`,
    )
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  /**
   * **首屏就绪广播**（启动动画插件等它）：`boot-screen.js` 监听 `document` 的 `daluo:page-ready`，
   * 收不到就只等 45s 兜底才放行——真实浏览器里第一次打开会长时间停在启动画面上。
   * 放在 App 挂载后一个 tick：React 已把首屏提交，这里只负责「说一声」，不阻塞渲染。
   */
  useEffect(() => {
    ;(window as { __DALUO_PAGE_READY__?: boolean }).__DALUO_PAGE_READY__ = true
    // 重试三次：启动动画的脚本是插件注入的，挂载顺序不保证它已经 `addEventListener`（实测首帧就绪事件
    // 可能早于它的监听 ⇒ 只等 45s 兜底）。事件幂等（插件 `{once:true}`），多派发没有副作用。
    const timers = [0, 400, 1500].map((ms) => setTimeout(() => {
      document.dispatchEvent(new CustomEvent('daluo:page-ready'))
    }, ms))
    return () => { for (const timer of timers) clearTimeout(timer) }
  }, [])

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
      // `archived=1`：连归档会话一起取，侧栏自己分「主列表 / 已归档 N」（不另要第二条真相）。
      const response = await fetchSessions({ archived: true })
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
    // 归档会话不在主列表里：没有活跃会话时不要悄悄打开一个「看不见的」会话。
    const row = group?.sessions.find((item) => item.archived !== true)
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
    set页签s((list) => 加页签(list, name))
    setTitle(nextTitle ?? name)
    history.replaceState(null, '', `/?session=${encodeURIComponent(name)}`)
  }

  const newChat = (): void => {
    setView('empty')
    setActiveName(null)
    setTitle('新会话')
    history.replaceState(null, '', '/')
  }

  // 桌面桥只在 Electron 壳里存在（浏览器里是 null）——按钮与动作都跟着它走，Web 端零变化。
  const 桌面 = 取桌面桥(typeof window === 'undefined' ? undefined : window)

  /** 桌面独有：系统目录选择器选工作区，选完切根并重载（与跨工作区点会话同一条收尾）。 */
  const openFolder = (): void => {
    if (桌面 === null) return
    setSendError(null)
    void 桌面.pickDirectory()
      .then(async (目录) => {
        if (目录 === null) return
        await switchWorkspace(目录)
        location.href = '/'
      })
      .catch((error: unknown) => { setSendError(error instanceof Error ? error.message : String(error)) })
  }

  /** 关页签：关的是当前 → 落到相邻页签；全关了就回新建会话。 */
  const 关闭页签 = (name: string): void => {
    const 下一个 = 关闭后激活(页签s, name, activeName)
    set页签s((list) => 关页签(list, name))
    if (下一个 === null) {
      newChat()
      return
    }
    if (name === activeName) openSession(下一个)
  }

  const select = (row: SessionRow): void => {
    openSession(row.name, row.title ?? row.name)
  }

  /**
   * 点开会话（跨工作区自动切根）：本工作区直接开；别的工作区的行 = 先 POST /workspace 切根，
   * 成功后重载到 ?session=（服务端 /thread 只认活动根，不切根就 404）。
   * 跑中切根服务端 409（拆资源）——照转原话，不悄悄排队。
   */
  const selectRow = (row: SessionRow, group: SessionGroupInfo): void => {
    if (group.active) {
      select(row)
      return
    }
    setSendError(null)
    void switchWorkspace(group.root)
      .then(() => {
        location.href = `/?session=${encodeURIComponent(row.name)}`
      })
      .catch((error: unknown) => {
        setSendError(error instanceof Error ? error.message : String(error))
      })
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

  /**
   * 消息级分叉：调 `/sessions/fork` → 刷新列表 → 切到新会话 → 弹说明。
   * 失败原话不在这里吞：`Thread` 接住并挂在被点的那条消息下面（照服务端原文）。
   */
  const forkFromMessage = async (target: { readonly at: number; readonly quote: string; readonly round: number; readonly ts?: string; readonly kind: 'user' | 'assistant' }): Promise<void> => {
    if (activeName === null) return
    const source = activeName
    const sourceTitle = title
    const result = await forkSession(source, target.at)
    // 先切到新会话再 reload：URL 变了，reload 才会把**派生标题**填进 topbar（否则顶栏显示文件名）。
    openSession(result.session)
    await reload()
    setForkDone({
      session: result.session,
      source,
      sourceTitle,
      at: target.at,
      round: target.round,
      quote: target.quote.length > 160 ? `${target.quote.slice(0, 160)}…` : target.quote,
      ts: target.ts,
      kind: target.kind,
    })
  }

  /** 模块 22：点开内容命中——本工作区直接带 seq 打开；别的工作区先切根再打开。 */
  const 打开搜索命中 = (hit: SearchHitData): void => {
    const url = `/?session=${encodeURIComponent(hit.file)}&seq=${String(hit.seq)}`
    const group = groups.find((item) => item.root === hit.root)
    if (group?.active === true) {
      location.href = url
      return
    }
    setSendError(null)
    void switchWorkspace(hit.root)
      .then(() => { location.href = url })
      .catch((error: unknown) => { setSendError(error instanceof Error ? error.message : String(error)) })
  }

  /**
   * 发一条输入（`指定会话` = 重试时显式指定的那个会话，见 `retry.会话`）。
   * 不传就发当前会话——与从前逐字一致。
   */
  const send = async (text: string, images?: readonly { readonly path: string }[], 指定会话?: string): Promise<void> => {
    const 目标 = 指定会话 ?? activeName
    if (目标 === null) return
    setSendError(null)
    try {
      await sendPrompt(text, 目标, 指定会话 === undefined ? thread.view?.sessionId : undefined, images)
      setRetry(null)
      setNotice(null)
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error))
      setRetry({ text, ...(images === undefined ? {} : { images }) })
    } finally {
      await thread.reload()
      await reload()
    }
  }

  const sendFromEmpty = async (
    text: string,
    images?: readonly { readonly path: string }[],
    planMode?: boolean,
  ): Promise<void> => {
    // `/goal` 是客户端拦截的命令：还没有会话就没有日志可写，先明说，不把它当聊天发出去。
    if (解析目标命令(text) !== null) {
      setSendError('还没有会话：先发一句话建会话，再设目标。')
      return
    }
    setSendError(null)
    /*
     * **先建会话、立刻开标签**（`D-27`）：`/chat` 会阻塞到整轮结束才给 `logFile`，
     * 照原来的写法，界面在跑完之前一直停在空态（用户看到"没反应"）。
     *
     * 失败处理（`U-33` P1-2）：**不回滚会话**（可能已经落了用户那句话，关掉等于把用户打的字藏起来），
     * 而是把会话记进 `retry.会话`，重试只往它里面发——**不再 createSession**。
     */
    const 结果 = await 发送首句({
      createSession,
      openSession,
      sendPrompt: (t, logFile, pm) => sendPrompt(t, logFile, undefined, images, pm),
    }, text, null, planMode)
    if (结果.ok) {
      setRetry(null)
      setNotice(null)
      await reload()
      return
    }
    setSendError(结果.error ?? '发送失败')
    setRetry({ text, ...(images === undefined ? {} : { images }), 会话: 结果.会话 })
    // 会话清单要刷新：这个会话是**留着**的（侧栏与页签里都看得到），重试会接着用它
    await reload()
  }

  /** 分叉锚点：这条用户消息**之前**最近一条事件的 seq（没有更早的就从 session/created=1 起）。 */
  /**
   * 模块 20「重答」：从这条用户消息之前分叉 → 新会话 → 自动重发同一 prompt（+图片）。
   * append-only 不能原地改写，所以源会话原样保留；新会话如实标「重答自 <源会话>」。
   */
  const reanswer = async (target: { readonly seq: number; readonly text: string; readonly ts?: string; readonly images?: readonly ThreadImageData[] }, 指定源?: string): Promise<void> => {
    const source = 指定源 ?? activeName
    if (source === null) return
    const at = 分叉锚在之前(thread.view?.turns ?? [], target.seq)
    const result = await forkSession(source, at)
    openSession(result.session)
    await reload()
    const 图 = target.images?.map((image) => ({ path: image.path }))
    setSendError(null)
    setRetry(null)
    try {
      await sendPrompt(target.text, result.session, undefined, 图)
      setNotice(`已重答：新会话 ${result.session}（源会话 ${source} 保留）`)
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error))
      setRetry({ text: target.text, ...(图 === undefined ? {} : { images: 图 }) })
    } finally {
      await thread.reload()
      await reload()
    }
  }

  /**
   * 模块 20「重试」：重发最近一次失败的 payload。
   * 若失败前已经落了 user 消息（最后一条 user 就是本 prompt 且后面没有回答），改走「重答」——
   * 直接重发会得到同一问题两条 user 消息。
   */
  const retrySend = async (): Promise<void> => {
    const payload = retry
    if (payload === null) return
    setRetrying(true)
    setSendError(null)
    setNotice(null)
    try {
      /*
       * **失败时记住的会话优先**（`U-33` P1-2）：空态首句失败后重试只往那个会话发，
       * **绝不再 createSession**（旧行为会再建一个，第一个成孤儿）。
       */
      const 目标会话 = payload.会话 ?? activeName
      if (目标会话 === null) {
        await sendFromEmpty(payload.text, payload.images)
        return
      }
      if (目标会话 !== activeName) openSession(目标会话)
      const turns = 目标会话 === activeName ? (thread.view?.turns ?? []) : []
      const lastUser = [...turns].reverse().find((turn) => turn.role === 'user' && turn.source !== 'context' && turn.text.trim() !== '')
      if (重试去向(turns, payload.text) === 'reanswer' && lastUser !== undefined) {
        await reanswer({ seq: lastUser.seq, text: lastUser.text, ...(lastUser.images === undefined ? {} : { images: lastUser.images }) }, 目标会话)
        return
      }
      await send(payload.text, payload.images, 目标会话)
    } finally {
      setRetrying(false)
    }
  }

  // 设置是整页视图：会话列表与 dock 都不渲染（左上角「← 返回」退回会话），与参考一致。
  if (view === 'settings') {
    return (
      <div className="desk">
        <TitleBar />
        <div className="app" data-dsh-surface="root">
          <SettingsPage
            onClose={() => { setView(activeName === null ? 'empty' : 'conv') }}
            onTheme={setTheme}
          />
        </div>
      </div>
    )
  }

  // 轨迹也是整页视图（会话列表与 dock 都不渲染；左上「← 返回」回会话）——与设置同一套整页规矩。
  if (view === 'trajectory') {
    return (
      <div className="desk">
        <TitleBar />
        <div className="app" data-dsh-surface="root">
          <TrajectoryPage
            session={activeName}
            title={title}
            onBack={() => { setView(activeName === null ? 'empty' : 'conv') }}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="desk">
      <TitleBar />
      <div className="app" data-dsh-surface="root">
        <Sidebar
        groups={groups}
        activeName={activeName}
        loading={loading}
        loadError={loadError}
        onNewChat={newChat}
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
        onArchive={async (row, archived) => {
          await archiveSession(row.name, archived)
          await reload()
        }}
        onLabels={async (row, labels) => {
          await setSessionLabels(row.name, labels)
          await reload()
        }}
        onReload={async () => {
          await reload()
        }}
        onOpenSettings={() => { setView('settings') }}
        onSelect={selectRow}
        onOpenSearchHit={打开搜索命中}
      />

      <main className="main" data-dsh-surface="conversation">
        <SessionTabs
          tabs={页签s}
          active={activeName}
          titles={页签标题表}
          onSelect={(name) => { openSession(name) }}
          onClose={关闭页签}
          onNew={newChat}
        />
        <ReminderBanner
          条={提醒条}
          现在={new Date()}
          onAck={(id) => {
            set提醒条(undefined)
            void ackReminder(id).catch(() => {
              // 确认失败：下次轮询还会再提醒一次（宁可重复，不可漏）
            })
          }}
        />
        {sendError === null && retry === null && notice === null ? null : (
          <div className={`conn-banner${sendError === null ? ' ok' : ''}`} style={{ margin: '10px auto 0', maxWidth: '812px' }}>
            <span className={sendError === null ? 'ok' : 'warn'}>{sendError === null ? '✓' : '⚠'}</span>
            <span>{sendError ?? notice ?? '上一次发送失败：可以直接重试。'}</span>
            {retry === null ? null : (
              <button className="btn" disabled={retrying} onClick={() => { void retrySend() }}>{retrying ? '重试中…' : '重试'}</button>
            )}
            <button className="btn" onClick={() => { setSendError(null); setRetry(null); setNotice(null) }}>知道了</button>
          </div>
        )}
        {view === 'conv' ? (
          <ConversationView
            key={activeName ?? 'none'}
            view={顶栏选中}
            onView={切顶栏视图}
            session={activeName}
            thread={thread}
            onToggleTheme={toggleTheme}
            onSend={send}
            onStop={() => {
              if (activeName !== null) void interruptSession(activeName)
            }}
            onBack={newChat}
            onFork={forkFromMessage}
            onReanswer={reanswer}
            focusSeq={初始焦点}
            onTrajectory={() => { setView('trajectory') }}
            /*
             * **更多 / 分享**（`D-26`）：这两枚按钮之前是**空壳**（有图标、有 title、
             * 点了什么都不发生）。现在：⋯ = 命令面板（复用 ⌘K 那套），↗ = 导出会话 JSONL。
             */
            onMore={() => { setPalette(true) }}
            {...(activeName === null ? {} : {
              onExport: () => {
                // 用浏览器原生下载（服务端 `/sessions/export?session=<名字>` 已存在），
                // 不在前端拼文件内容 —— 会话可能几百 MB，必须走流。
                const a = document.createElement('a')
                a.href = `/sessions/export?session=${encodeURIComponent(activeName)}`
                a.rel = 'noopener'
                a.click()
              },
            })}
            {...(activeName === null ? {} : { onSideChat: () => { setSideChatOpen(true) } })}
            onViewChanges={() => { setDockOpen(true); setChangesSignal((value) => value + 1) }}
            onOpenFile={(path, line) => {
              setDockOpen(true)
              setOpenFileSignal({ path, line, nonce: Date.now() })
            }}
          />
        ) : (
          <EmptyView
            view={顶栏选中}
            onView={切顶栏视图}
            onToggleTheme={toggleTheme}
            onSend={(text, images, planMode) => { void sendFromEmpty(text, images, planMode) }}
          />
        )}
      </main>

      <SideChat open={sideChatOpen && activeName !== null} mainTitle={title} onClose={() => { setSideChatOpen(false) }} />

      {palette ? <CommandPalette items={paletteItems} onClose={() => { setPalette(false) }} /> : null}
      <Dock
        collapsed={!dockOpen}
        inConversation={view === 'conv'}
        changesSignal={changesSignal}
        filesSignal={filesSignal}
        onTabKind={setDockKind}
        openFileSignal={openFileSignal}
        workspaceRoot={groups.find((group) => group.active)?.root ?? groups[0]?.root ?? ''}
        onToggle={() => setDockOpen((open) => !open)}
        onOpenTrajectory={() => { setView('trajectory') }}
        onOpenPalette={() => { setPalette(true) }}
        session={activeName}
        onOpenSession={(name) => { openSession(name) }}
      />
      {forkDone === null ? null : (
        <ForkDoneDialog
          info={forkDone}
          onClose={() => { setForkDone(null) }}
          onBackToSource={() => {
            openSession(forkDone.source, forkDone.sourceTitle)
            setForkDone(null)
          }}
        />
      )}
      </div>
    </div>
  )
}
