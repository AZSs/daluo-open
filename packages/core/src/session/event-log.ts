/**
 * 会话事件日志 EventLog v1（spec: spec/event-log.md）。
 * 组装「append→落盘→fold」闭环：单会话 append-only，append 即落盘、内存态增量 fold、
 * 崩溃后 restore 全量重放回到同态。
 * 内存 current 是进程内运行态（CLAUDE.md 原则①豁免：可丢弃），但须与全量重放等价——测试证明。
 */
import { appendEvent, fileIdentity, loadEventsDetailed, repairTornTail, type IgnoredEventInfo } from './storage/jsonl.ts'
import type { FileIdentity } from './storage/jsonl.ts'
import type { TornTailInfo } from './storage/jsonl.ts'
import { emptySession, foldEvent, foldSession } from './fold.ts'
import { SessionEvent } from './event/schema.ts'
import type { SessionEvent as SessionEventType } from './event/schema.ts'
import type { FoldedSession } from './fold.ts'

export class EventLog {
  readonly file: string
  private readonly events: SessionEventType[]
  private current: FoldedSession
  /**
   * 磁盘上这份日志的文件身份（dev+ino+size）——每次 append 前校验，**不符即拒**。
   *
   * 防「文件被外部删除/替换后继续 append」造成的**内存态与磁盘态静默分叉**
   * （实证：内存 3 条 vs 磁盘 1 条，前两条永久丢失且无检测）。见 storage/jsonl.ts FileIdentity。
   */
  private identity: FileIdentity | undefined
  /**
   * 「见到过」的最大 seq（P0-6）：由恢复时的 `loadEventsDetailed.lastSeenSeq` 初始化，每次 append 后推进。
   *
   * **为什么不能按 `events.length` 推**：被跳过的 `ignorable` 事件**占着 seq**（它在磁盘上，只是本版本不认），
   * 若按长度推会造出重复 seq ⇒ 下次读日志报「seq 非单调」，会话「能读不能续写」。
   * 分配下一个 seq **一律走 `nextSeq()`**（单一来源）。
   */
  private lastSeq: number

  /**
   * **本次进程新写入**的事件的回调（`G9-02` 结构化输出的实时事件流接缝，`spec/cli-structured-output.md` §3）。
   *
   * 为什么挂在 `append` 上：它是**唯一**的落盘咽喉（所有 `log.append` 都汇到这里，包括各 scheduler step
   * 与 compaction / inbox / lifecycle 的直写）——挂这里才可能做到「**流 ≡ 日志**」。
   * 三条口径：① 只在**成功落盘之后**触发（被拒收的那条不触发，否则流里会出现日志里没有的事件）；
   * ② `restore` 的**重放历史不触发**（历史不是「新写入」）；③ 触发顺序 = 落盘顺序。
   */
  private readonly onAppend?: (event: SessionEventType) => void

  private constructor(
    file: string,
    events: SessionEventType[],
    current: FoldedSession,
    lastSeq: number,
    identity?: FileIdentity,
    onAppend?: (event: SessionEventType) => void,
  ) {
    this.file = file
    this.events = events
    this.current = current
    this.lastSeq = lastSeq
    this.identity = identity
    this.onAppend = onAppend
  }

  /** 空会话（events=[], current=emptySession()）；首个 append 须 seq 1。 */
  static async create(file: string, opts: { onAppend?: (event: SessionEventType) => void } = {}): Promise<EventLog> {
    return new EventLog(file, [], emptySession(), 0, undefined, opts.onAppend)
  }

  /** 下一个可用 seq（**唯一来源**——调用方别再算 `snapshot().length + 1`：跳过事件后那会撞号）。 */
  nextSeq(): number {
    return this.lastSeq + 1
  }

  /**
   * 从磁盘恢复：loadEvents(file) → fold 全量 → 同态；空文件/不存在 → 空会话。
   *
   * 崩溃可恢复（spec/agent-complete.md G3）：末行 torn tail（写一半）容忍截断并 `onTruncated` 告知，
   * 随后**物理截掉残行**——否则残行会在下次 append 时变成「中间损坏行」，使会话下次启动彻底不可读。
   * 中间行损坏仍 fail loud。
   */
  static async restore(
    file: string,
    opts: {
      onTruncated?: (info: TornTailInfo) => void
      /** 未知但标了 `ignorable` 的事件被跳过时的回调（P0-6）——不给就等于静默丢，本仓不允许。 */
      onIgnored?: (info: IgnoredEventInfo) => void
      /** 本次进程**新写入**的事件回调（见字段注释）；重放历史不触发。 */
      onAppend?: (event: SessionEventType) => void
    } = {},
  ): Promise<EventLog> {
    let truncated: TornTailInfo | undefined
    const { events, lastSeenSeq } = await loadEventsDetailed(file, {
      onTruncated: (info) => {
        truncated = info
      },
      ...(opts.onIgnored ? { onIgnored: opts.onIgnored } : {}),
    })
    if (truncated) {
      await repairTornTail(file) // 截掉残行，避免污染后续 append
      opts.onTruncated?.(truncated)
    }
    return new EventLog(file, events, foldSession(events), lastSeenSeq, await fileIdentity(file), opts.onAppend)
  }

  /** 当前 fold 态（进程内运行态，可丢弃；与全量重放等价的证明见测试）。 */
  get state(): FoldedSession {
    return this.current
  }

  /** 全量事件只读视图（供等价测试/归档/回放）。 */
  snapshot(): readonly SessionEventType[] {
    return this.events
  }

  /**
   * append 一个完整事件（调用方负责构造正确 seq/sessionId）：
   * ① runtime schema 校验（SessionEvent.parse）——脏事件（类型断言绕过编译期、type 不在 union）
   *    先被拒，未落盘（自审补：原仅靠 fold 的编译期 never，脏 type 会落盘后 throw 分叉磁盘/内存）；
   * ② seq === lastSeq+1（单调）、sessionId 与首个事件一致（防串 session）；
   * ③ 孤儿 tool/result 前置 O(1) 校验。保证 fold 永不拒已落盘事件，即 current === foldSession(events) 恒成立。
   * 通过后：先落盘（appendEvent fsync）后投影（增量 foldEvent）。
   */
  async append(event: SessionEventType): Promise<void> {
    // ① runtime schema 校验（zod 单一来源，运行时执行）
    const parsed = SessionEvent.safeParse(event)
    if (!parsed.success) {
      throw new Error(`EventLog: 事件 schema 校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`)
    }
    // 按 lastSeq（含被跳过的 ignorable 事件的 seq）比，不按数组末条——见字段注释。
    if (event.seq !== this.lastSeq + 1) {
      throw new Error(
        `EventLog: seq 不单调（lastSeq=${this.lastSeq}，收到 ${event.seq}，须 === ${this.lastSeq + 1}）`,
      )
    }
    const first = this.events[0]
    if (first !== undefined && event.sessionId !== first.sessionId) {
      throw new Error(
        `EventLog: sessionId 不一致（${first.sessionId} vs ${event.sessionId}）`,
      )
    }
    if (event.type === 'tool/result' && !this.current.toolCalls.has(event.toolCallId)) {
      throw new Error(
        `EventLog: tool/result 找不到对应 tool-call '${event.toolCallId}'（孤儿 result 拒收）`,
      )
    }
    // 先落盘后投影（禁 result-sourced）。
    // 传预期身份：文件被外部动过 → fail loud（不静默重建、不丢历史、不分叉）。
    this.identity = await appendEvent(this.file, event, this.identity)
    this.events.push(event)
    this.lastSeq = event.seq
    this.current = foldEvent(this.current, event)
    // 落盘 + 投影都成了才外发（G9-02）：拒收/抛错的那条走到这之前就已返回，不会进流。
    this.onAppend?.(event)
  }
}
