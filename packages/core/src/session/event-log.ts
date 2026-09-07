/**
 * 会话事件日志 EventLog v1（spec: spec/event-log.md）。
 * 组装「append→落盘→fold」闭环：单会话 append-only，append 即落盘、内存态增量 fold、
 * 崩溃后 restore 全量重放回到同态。
 * 内存 current 是进程内运行态（CLAUDE.md 原则①豁免：可丢弃），但须与全量重放等价——测试证明。
 */
import { appendEvent, loadEvents } from './storage/jsonl.ts'
import { emptySession, foldEvent, foldSession } from './fold.ts'
import type { SessionEvent } from './event/schema.ts'
import type { FoldedSession } from './fold.ts'

export class EventLog {
  readonly file: string
  private readonly events: SessionEvent[]
  private current: FoldedSession

  private constructor(file: string, events: SessionEvent[], current: FoldedSession) {
    this.file = file
    this.events = events
    this.current = current
  }

  /** 空会话（events=[], current=emptySession()）；首个 append 须 seq 1。 */
  static async create(file: string): Promise<EventLog> {
    return new EventLog(file, [], emptySession())
  }

  /** 从磁盘恢复：loadEvents(file) → fold 全量 → 同态；空文件/不存在 → 空会话。 */
  static async restore(file: string): Promise<EventLog> {
    const events = await loadEvents(file)
    return new EventLog(file, events, foldSession(events))
  }

  /** 当前 fold 态（进程内运行态，可丢弃；与全量重放等价的证明见测试）。 */
  get state(): FoldedSession {
    return this.current
  }

  /** 全量事件只读视图（供等价测试/归档/回放）。 */
  snapshot(): readonly SessionEvent[] {
    return this.events
  }

  /**
   * append 一个完整事件（调用方负责构造正确 seq/sessionId）：
   * 校验 seq === lastSeq+1（单调）、sessionId 与首个事件一致（防串 session）；
   * 并把 fold 唯一的运行时失败点——孤儿 tool/result（找不到对应 tool-call，fold.ts 会 throw）——
   * 前置成 O(1) 校验：`current.toolCalls` 缺该 id 即拒收。未知 type 已被 fold 的 never 收窄
   * 拦在编译期，到不了运行时。保证 fold 永不拒已落盘事件，即 current === foldSession(events) 恒成立。
   * 通过后：先落盘（appendEvent fsync）后投影（增量 foldEvent）。
   */
  async append(event: SessionEvent): Promise<void> {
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
    await appendEvent(this.file, event)
    this.events.push(event)
    this.current = foldEvent(this.current, event)
  }
}
