/**
 * 页面状态层（`spec/web-frontend.md` 决策 3）。
 *
 * 旧页面是「模块级变量 + DOM 即状态」；React 版把**可观察状态**收进一个 store：
 * `subscribe`/`getSnapshot` 给 `useSyncExternalStore` 用，写入口是几个 async 方法。
 * **真相仍只在服务端事件日志里**：这里存的 events 是 `/events` 的镜像（按 seq 去重、有序），
 * 列表/运行态/偏好都随时可从服务端重取；store 里没有任何「日志之外的真相」。
 */
import { ApiError, getJson, postBytes, postJson, sessionExportUrl } from '../lib/api.ts'
import { projectAsk } from './ask.ts'
import type {
  Ev,
  ModelGroup,
  PendingAsk,
  Prefs,
  QueueItem,
  RefHit,
  SessionGroup,
  SessionRow,
  SessionsPayload,
  SettingsPayload,
  UploadReceipt,
} from '../lib/types.ts'

const SESSION_KEY = 'daluo.session'

export interface Note {
  id: number
  text: string
  /** 附注级别：错误用 red（不自动消失，用户手动关；与旧页面 note 同款）。 */
  tone: 'info' | 'error'
}

export interface State {
  /** 首屏数据到位（列表 + 偏好都问过一次）。 */
  ready: boolean
  note: Note | null
  sessions: SessionGroup[]
  activeRoot: string | null
  sessionsRevision: string | null
  showArchived: boolean
  /** 当前在看的会话（null = 空态）。 */
  session: { root: string; name: string } | null
  /** 这条是「刚发出、日志文件还没落盘」的新会话（不让 Composer 去问 /queue、/tokens —— 必然 404）。 */
  freshSession: boolean
  events: Ev[]
  running: boolean
  /** 当前待审批/待回答的那条（`ask/requested`，答完清空）。 */
  ask: PendingAsk | null
  pendingUser: string | null
  queue: QueueItem[]
  prefs: Prefs
  models: ModelGroup[]
  /** 当前会话用的模型（`GET /models` 的 current）；目录取不到就是 null（不编造标签）。 */
  currentModel: string | null
  defaultModel: string | null
  /** 当前会话/提供方的上下文窗口（取不到为 null，不画芯片）。 */
  contextWindow: number | null
  /** 服务端配置档（`GET /settings` 的 profile）。 */
  profile: string | null
  settingsFile: string | null
}

const 默认偏好: Prefs = {
  theme: 'light',
  fontSize: 14,
  scale: 'auto',
  sendWhileBusy: 'queued',
  processDisplay: 'fold',
  goalMode: false,
}

function readStoredSession(): { root: string; name: string } | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (raw === null) return null
    const parsed = (JSON.parse(raw) as { root?: unknown; name?: unknown })
    if (typeof parsed.name !== 'string' || typeof parsed.root !== 'string') return null
    return { root: parsed.root, name: parsed.name }
  } catch {
    return null
  }
}

class WebStore {
  private state: State = {
    ready: false,
    note: null,
    sessions: [],
    activeRoot: null,
    sessionsRevision: null,
    showArchived: false,
    session: null,
    freshSession: false,
    events: [],
    running: false,
    ask: null,
    pendingUser: null,
    queue: [],
    prefs: 默认偏好,
    models: [],
    currentModel: null,
    defaultModel: null,
    contextWindow: null,
    profile: null,
    settingsFile: null,
  }

  private listeners = new Set<() => void>()
  private events = new Map<number, Ev>()
  private es: EventSource | null = null
  /** 这条是「刚发出、文件还没落盘」的新会话（见 openSession 的 opts.fresh）。 */
  private fresh = false
  private noteSeq = 0
  private noteTimer: ReturnType<typeof setTimeout> | null = null

  // ── React 接缝 ────────────────────────────────────────────────────────────
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getSnapshot = (): State => this.state

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  // ── 提示条（旧页面 note：一切失败都要有出口）──────────────────────────────
  note(text: string, tone: 'info' | 'error' = 'info'): void {
    this.noteSeq += 1
    const note = { id: this.noteSeq, text, tone }
    if (this.noteTimer !== null) clearTimeout(this.noteTimer)
    this.noteTimer = tone === 'error' ? null : setTimeout(() => this.dismissNote(note.id), 6000)
    this.set({ note })
  }

  dismissNote(id?: number): void {
    if (this.noteTimer !== null) {
      clearTimeout(this.noteTimer)
      this.noteTimer = null
    }
    if (id !== undefined && this.state.note?.id !== id) return
    this.set({ note: null })
  }

  // ── 首屏 ─────────────────────────────────────────────────────────────────
  async init(): Promise<void> {
    const stored = readStoredSession()
    await Promise.all([this.loadPrefs(), this.loadSessions()])
    if (stored !== null) {
      this.openSession(stored.root, stored.name)
    }
    this.set({ ready: true })
  }

  async loadPrefs(): Promise<void> {
    try {
      const payload = await getJson<SettingsPayload>('/settings')
      this.set({
        prefs: { ...默认偏好, ...(payload.values ?? {}) },
        profile: payload.profile ?? null,
        settingsFile: payload.file ?? null,
      })
    } catch (error) {
      // 偏好问不到就用缺省画（与旧页面同口径：不拦页面）
      this.note(`读取界面偏好失败：${errorText(error)}`, 'error')
    }
  }

  async setPref(patch: Partial<Prefs>): Promise<void> {
    try {
      const payload = await postJson<SettingsPayload>('/settings', patch)
      this.set({ prefs: { ...this.state.prefs, ...(payload.values ?? {}) } })
    } catch (error) {
      this.note(`设置没存上：${errorText(error)}`, 'error')
    }
  }

  // ── 会话列表 ──────────────────────────────────────────────────────────────
  async loadSessions(): Promise<void> {
    const archived = this.state.showArchived ? '&archived=1' : ''
    const revision =
      this.state.sessionsRevision !== null && !this.state.showArchived ? `&revision=${this.state.sessionsRevision}` : ''
    try {
      const payload = await getJson<SessionsPayload>(`/sessions?grouped=1${archived}${revision}`)
      if (payload.unchanged === true) return
      this.set({
        sessions: payload.groups ?? [],
        activeRoot: payload.active ?? this.state.activeRoot,
        sessionsRevision: payload.revision ?? this.state.sessionsRevision,
      })
    } catch (error) {
      this.note(`会话列表加载失败：${errorText(error)}`, 'error')
    }
  }

  toggleArchived(): void {
    this.set({ showArchived: !this.state.showArchived, sessionsRevision: null })
    void this.loadSessions()
  }

  // ── 当前会话 ──────────────────────────────────────────────────────────────
  /**
   * 打开一条会话。
   *
   * `opts.fresh`：**刚发出的新会话**——日志文件由 `/chat` 创建，此刻还不存在；
   * 这时候去问 `/queue` / `/tokens` 只会拿到 404（浏览器控制台一片红，用户以为坏了）。
   * 所以新建会话这一路先不问，等第一帧事件到达（文件已落盘）再回到正常节奏。
   */
  openSession(root: string, name: string, opts?: { fresh?: boolean }): void {
    this.closeStream()
    this.events.clear()
    this.fresh = opts?.fresh === true
    this.set({
      session: { root, name },
      freshSession: this.fresh,
      events: [],
      running: false,
      ask: null,
      pendingUser: null,
      queue: [],
    })
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ root, name }))
    } catch {
      // localStorage 不可用（隐私模式）：只影响「记住上次」，不拦页面
    }
    this.openStream(name)
    void this.loadRunning(name)
    if (!this.fresh) void this.loadQueue(name)
    void this.loadModels(name)
    if (!this.fresh) void this.loadContextWindow(name)
  }

  /** 空态（新建会话还没落盘）：列表照旧，会话流清空。 */
  newSession(): void {
    this.closeStream()
    this.events.clear()
    this.fresh = false
    this.set({ session: null, freshSession: false, events: [], running: false, ask: null, pendingUser: null, queue: [] })
    try {
      localStorage.removeItem(SESSION_KEY)
    } catch {
      // 同上：只影响「记住上次」
    }
  }

  closeStream(): void {
    if (this.es !== null) {
      this.es.close()
      this.es = null
    }
  }

  private openStream(name: string): void {
    const es = new EventSource(`/events?session=${encodeURIComponent(name)}`)
    this.es = es
    // 连上就一次拉回「此刻的队列/运行态」：Last-Event-ID 只补事件，运行态是另一条路（spec/b3-server.md）
    es.onopen = () => {
      if (!this.fresh) void this.loadQueue(name)
      void this.loadRunning(name)
    }
    es.onmessage = (message) => {
      let event: Ev
      try {
        event = JSON.parse(message.data) as Ev
      } catch {
        return // 坏帧丢弃（与旧页面同口径；不吞成形似事件）
      }
      this.pushEvent(event)
    }
    es.addEventListener('note', (message) => {
      const data = (message as MessageEvent).data
      if (typeof data === 'string') this.note(data)
    })
    // onerror 空实现：EventSource 自己会重连（断网恢复后带 Last-Event-ID 补齐）
  }

  private pushEvent(event: Ev): void {
    const 首帧 = this.fresh
    this.fresh = false
    if (首帧) {
      // 第一帧到达 ⇒ 日志文件已落盘：补上新建会话时跳过的那两条（队列 / 上下文窗口）。
      const 会话名 = this.state.session?.name
      if (会话名 !== undefined) {
        void this.loadQueue(会话名)
        void this.loadContextWindow(会话名)
      }
    }
    if (this.events.has(event.seq)) return
    this.events.set(event.seq, event)
    const events = [...this.events.values()].sort((a, b) => a.seq - b.seq)
    const patch: Partial<State> = { events, ...(首帧 ? { freshSession: false } : {}) }
    if (event.type === 'message/user' && typeof event.content === 'string' && event.content === this.state.pendingUser) {
      patch.pendingUser = null
    }
    if (event.type === 'ask/requested') {
      // 收窄规则在 `state/ask.ts`（纯函数，单测钉住字段）：这里只把事件交给它。
      patch.ask = projectAsk(event)
    }
    if (event.type === 'ask/answered' && this.state.ask !== null && String(event.id ?? '') === this.state.ask.id) {
      patch.ask = null
    }
    if (event.type === 'message/assistant' || event.type === 'tool/result') this.set(patch)
    else this.set(patch)
  }

  async loadRunning(name: string): Promise<void> {
    try {
      const payload = await getJson<{ running?: boolean }>(`/running?session=${encodeURIComponent(name)}`)
      if (this.state.session?.name !== name) return
      this.set({ running: payload.running === true })
    } catch {
      // 问不到就不订（运行态是辅助面，失败不刷错误条——否则断网时满屏红）
    }
  }

  async loadQueue(name: string): Promise<void> {
    try {
      const payload = await getJson<{ pending?: QueueItem[] }>(`/queue?session=${encodeURIComponent(name)}`)
      if (this.state.session?.name !== name) return
      this.set({ queue: payload.pending ?? [] })
    } catch {
      // 同上：队列是辅助面
    }
  }

  async loadModels(name?: string): Promise<void> {
    try {
      const query = name === undefined ? '' : `?session=${encodeURIComponent(name)}`
      const payload = await getJson<{
        groups?: ModelGroup[]
        current?: string
        default?: string
      }>(`/models${query}`)
      this.set({
        models: payload.groups ?? [],
        currentModel: typeof payload.current === 'string' ? payload.current : this.state.currentModel,
        defaultModel: typeof payload.default === 'string' ? payload.default : this.state.defaultModel,
      })
    } catch {
      // 模型目录拿不到 = 不画模型芯片，不拦页面
    }
  }

  /**
   * 分叉一条会话（`POST /sessions/fork`）：建成即切过去（分支的意义就是在新的那条上继续走），
   * 源会话原样保留；列表随后刷新把它显出来。
   */
  async fork(name: string): Promise<void> {
    const root = this.state.session?.root ?? this.state.activeRoot
    try {
      const result = await postJson<{ session?: string }>('/sessions/fork', { session: name })
      if (typeof result.session === 'string') {
        if (root !== null) await this.openSession(root, result.session)
        this.note(`已分支：${result.session}（源会话原样保留）`)
      }
      await this.loadSessions()
    } catch (error) {
      this.note(`分支没建成：${errorText(error)}`, 'error')
    }
  }

  /** 会话导出的下载链接（派生自当前会话名；`<a download>` 用它，不拼字符串）。 */
  exportUrl(name: string): string {
    return sessionExportUrl(name)
  }

  /** 侧栏/会话头要显示的标题：`GET /sessions` 的派生 title 优先，拿不到才退文件名。 */
  titleOf(name: string): string {
    for (const group of this.state.sessions) {
      for (const row of group.sessions) {
        if (row.name === name) return row.title ?? row.name.replace(/^s-/, '').replace(/\.jsonl$/, '')
      }
    }
    return name.replace(/^s-/, '').replace(/\.jsonl$/, '')
  }

  /**
   * 一次队列操作（`POST /queue`：`{op:'add'|'edit'|'remove'|'take'|'move'|'steer', ...}`）。
   * 服务端为准：改完**重读**待发列表，不做乐观更新（旧页面的同一条纪律）。
   */
  async queueOp(payload: Record<string, unknown>): Promise<void> {
    const session = this.state.session
    if (session === null) return
    try {
      const result = await postJson<{ pending?: QueueItem[] }>('/queue', { session: session.name, ...payload })
      if (this.state.session?.name !== session.name) return
      this.set({ queue: result.pending ?? [] })
    } catch (error) {
      this.note(`队列操作失败：${errorText(error)}`, 'error')
    }
  }

  /** `GET /refs?query=`：@ 引用与文件搜索共用的命中（读失败 = 空列表，不编造）。 */
  async searchRefs(query: string): Promise<RefHit[]> {
    try {
      // 服务端回的是 `{ candidates, truncated }`（`refs.ts` 的 CandidateList）：键读错会静默恒空
      const payload = await getJson<{ candidates?: RefHit[] }>(`/refs?query=${encodeURIComponent(query)}`)
      return payload.candidates ?? []
    } catch {
      return []
    }
  }

  /** `POST /upload?name=<文件名>`（二进制体）：返回落盘路径，composer 把它插进 @ 引用。 */
  async uploadFile(file: File): Promise<UploadReceipt | null> {
    try {
      return await postBytes<UploadReceipt>(`/upload?name=${encodeURIComponent(file.name)}`, file)
    } catch (error) {
      this.note(`上传失败：${errorText(error)}`, 'error')
      return null
    }
  }

  /**
   * 会话内切模型（`POST /session-model`）：**一个选择同时给 provider 与 model**。
   * 服务端回 `found` 说「在不在目录里」，但它**不据此拒绝**——照旧如实回报、不猜（旧页面同口径）。
   */
  async switchModel(provider: string | undefined, providerName: string | undefined, model: string): Promise<void> {
    if (model === '') return
    const session = this.state.session
    try {
      const result = await postJson<{
        provider?: string
        model?: string
        found?: boolean | null
        defaultSaved?: boolean
      }>('/session-model', {
        model,
        ...(provider === undefined ? {} : { provider }),
        ...(session === null ? {} : { session: session.name }),
      })
      const 在不在目录 =
        result.found === false
          ? '——目录里没有它：仍已切好，但下一次请求若上游不认会当场报错'
          : result.found === null
            ? '——目录取不到，**没验过**'
            : ''
      this.note(
        `已切到 ${result.provider !== undefined ? `${providerName ?? result.provider} / ` : ''}${result.model ?? model}（${
          session === null ? '作为新会话的默认' : '本会话'
        }；下一个请求生效）${在不在目录}${result.defaultSaved === false ? '；默认没存上（选择已在会话日志里）' : ''}`,
      )
      await this.loadModels(session?.name)
    } catch (error) {
      this.note(`切模型失败：${errorText(error)}`, 'error')
    }
  }

  async loadContextWindow(name: string): Promise<void> {
    try {
      const payload = await getJson<{
        provider?: { contextWindowTokens?: number } | null
        contextWindowTokens?: number
      }>(`/provider?session=${encodeURIComponent(name)}`)
      const window = payload.contextWindowTokens ?? payload.provider?.contextWindowTokens
      if (this.state.session?.name !== name) return
      this.set({ contextWindow: typeof window === 'number' && window > 0 ? window : null })
    } catch {
      this.set({ contextWindow: null })
    }
  }

  // ── 发送 / 中断 ───────────────────────────────────────────────────────────
  async send(raw: string): Promise<boolean> {
    const prompt = raw.trim()
    if (prompt === '') return false
    // 运行中**一律**进队列：`/chat` 在跑着的时候会 409（旧页 `page.js:4995` 的原话）。
    // pref 只决定默认 placement（排队 / 下一次 request 前插话），不决定走不走队列。
    if (this.state.running) {
      await this.queueOp({
        op: 'add',
        content: prompt,
        placement: this.state.prefs.sendWhileBusy === 'steering' ? 'steering' : 'queued',
      })
      return true
    }
    const isNew = this.state.session === null
    const root = this.state.session?.root ?? this.state.activeRoot
    if (root === null) {
      this.note('还不知道工作区根：先等首屏加载完', 'error')
      return false
    }
    const name = isNew ? `s-${Date.now()}.jsonl` : this.state.session!.name
    if (isNew) this.openSession(root, name, { fresh: true })
    this.set({ pendingUser: prompt, running: true })
    try {
      await postJson<{ interrupted?: boolean; error?: string }>('/chat', {
        prompt,
        logFile: name,
        ...(isNew ? { sessionId: name.replace(/\.jsonl$/, '') } : {}),
        stream: true,
      })
      if (!同一日志(this.state.session?.name, name)) {
        // 发出去之后服务端可能建了带别的 id 的日志（续跑以日志自身 sessionId 为准）：回列表重新对齐
        void this.loadSessions()
      }
      // 正常结束什么都不写：回复本身就在事件流里（旧页面同口径）
    } catch (error) {
      // 发送失败 ⇒ 把乐观气泡摘掉（它根本没出去，留着就是撒谎）
      this.set({ pendingUser: null })
      this.note(`发送失败：${errorText(error)}`, 'error')
      this.set({ running: false })
      return false
    } finally {
      if (isNew || 同一日志(this.state.session?.name, name)) this.set({ running: false })
      void this.loadSessions()
    }
    return true
  }

  /** 进待发队列（`POST /queue` 认 `content`，不是 `text`——旧页 `enqueueFromComposer` 同款字段名）。 */
  async enqueue(text: string, placement: 'queued' | 'steering' = 'queued'): Promise<void> {
    await this.queueOp({ op: 'add', content: text, placement })
  }

  /** 审批/提问应答：页面不解释选项语义，只把服务端认得的字段原样送回去。 */
  async answer(payload: Record<string, unknown>): Promise<void> {
    const session = this.state.session
    if (session === null) return
    try {
      await postJson('/answer', { session: session.name, ...payload })
    } catch (error) {
      this.note(`应答未被接受：${errorText(error)}`, 'error')
    }
  }

  async stop(): Promise<void> {
    const session = this.state.session
    if (session === null) return
    try {
      await postJson('/interrupt', { session: session.name })
    } catch (error) {
      this.note(`停止没生效：${errorText(error)}`, 'error')
    } finally {
      // 运行态归真相：问服务端（停止可能已经没在跑）
      void this.loadRunning(session.name)
    }
  }

  // ── 会话动作 ──────────────────────────────────────────────────────────────
  async archive(name: string, archived: boolean): Promise<void> {
    try {
      await postJson('/sessions/archive', { session: name, archived })
      await this.loadSessions()
    } catch (error) {
      this.note(`归档失败：${errorText(error)}`, 'error')
    }
  }

  async rename(name: string, title: string): Promise<void> {
    try {
      await postJson('/sessions/rename', { session: name, title })
      await this.loadSessions()
    } catch (error) {
      this.note(`改名失败：${errorText(error)}`, 'error')
    }
  }

  async remove(name: string): Promise<void> {
    try {
      await postJson('/sessions/delete', { session: name })
      if (this.state.session?.name === name) this.newSession()
      await this.loadSessions()
    } catch (error) {
      this.note(`删除失败：${errorText(error)}`, 'error')
    }
  }

  /** 列表里所有根拍平（平铺视图用；根信息靠每行的 root 分组携带）。 */
  flatRows(): { row: SessionRow; root: string; groupName: string }[] {
    const rows: { row: SessionRow; root: string; groupName: string }[] = []
    for (const group of this.state.sessions) {
      for (const row of group.sessions) rows.push({ row, root: group.root, groupName: group.name })
    }
    rows.sort((a, b) => b.row.lastActiveMs - a.row.lastActiveMs)
    return rows
  }
}

/**
 * 两个「日志名」是不是同一条会话。
 *
 * 服务端的会话名**带 `.jsonl`**（`SessionSummary.name` 就是文件名，`server.ts:630/663-672` 用
 * `join(dir, name)`）；而 `/chat` 的 `sessionId` 是**去扩展名**的 id。这一层比较必须两种形态都认，
 * 否则对既有会话恒 false（真跑缺陷：`send` 的 finally 不落 `running=false`，页面停在运行态）。
 */
function 同一日志(current: string | undefined, name: string): boolean {
  if (current === undefined) return false
  const strip = (value: string): string => value.replace(/\.jsonl$/u, '')
  return current === name || strip(current) === strip(name)
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return error instanceof Error ? error.message : String(error)
}

export const store = new WebStore()
