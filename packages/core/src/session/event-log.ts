/**
 * 会话事件日志 EventLog v1（spec: spec/event-log.md）。
 * 组装「append→落盘→fold」闭环：单会话 append-only，append 即落盘、内存态增量 fold、
 * 崩溃后 restore 全量重放回到同态。
 * 内存 current 是进程内运行态（CLAUDE.md 原则①豁免：可丢弃），但须与全量重放等价——测试证明。
 */
import { appendEvent, fileIdentity, loadEvents, repairTornTail } from './storage/jsonl.ts'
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

  private constructor(file: string, events: SessionEventType[], current: FoldedSession, identity?: FileIdentity) {
    this.file = file
    this.events = events
    this.current = current
    this.identity = identity
  }

  /** 空会话（events=[], current=emptySession()）；首个 append 须 seq 1。 */
  static async create(file: string): Promise<EventLog> {
    return new EventLog(file, [], emptySession())
  }

  /**
   * 从磁盘恢复：loadEvents(file) → fold 全量 → 同态；空文件/不存在 → 空会话。
   *
   * 崩溃可恢复（spec/agent-complete.md G3）：末行 torn tail（写一半）容忍截断并 `onTruncated` 告知，
   * 随后**物理截掉残行**——否则残行会在下次 append 时变成「中间损坏行」，使会话下次启动彻底不可读。
   * 中间行损坏仍 fail loud。
   */
  static async restore(file: string, opts: { onTruncated?: (info: TornTailInfo) => void } = {}): Promise<EventLog> {
    let truncated: TornTailInfo | undefined
    const events = await loadEvents(file, {
      onTruncated: (info) => {
        truncated = info
      },
    })
    if (truncated) {
      await repairTornTail(file) // 截掉残行，避免污染后续 append
      opts.onTruncated?.(truncated)
    }
    return new EventLog(file, events, foldSession(events), await fileIdentity(file))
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
    const lastSeq = this.events.length === 0 ? 0 : this.events[this.events.length - 1]!.seq
    if (event.seq !== lastSeq + 1) {
      throw new Error(
        `EventLog: seq 不单调（lastSeq=${lastSeq}，收到 ${event.seq}，须 === ${lastSeq + 1}）`,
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
    this.current = foldEvent(this.current, event)
  }
}
