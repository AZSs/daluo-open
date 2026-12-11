/**
 * 会话事件日志 EventLog v1（spec: spec/event-log.md）。
 * 组装「append→落盘→fold」闭环：单会话 append-only，append 即落盘、内存态增量 fold、
 * 崩溃后 restore 全量重放回到同态。
 * 内存 current 是进程内运行态（CLAUDE.md 原则①豁免：可丢弃），但须与全量重放等价——测试证明。
 */
import { resolve } from 'node:path'

import { appendEvent, assertEventSize, assertFreshCreateTarget, fileIdentity, loadEventsDetailed, repairTornTailRecorded, type IgnoredEventInfo } from './storage/jsonl.ts'
import type { FileIdentity } from './storage/jsonl.ts'
import type { TornTailInfo } from './storage/jsonl.ts'
import { emptySession, foldEvent, foldSession } from './fold.ts'
import { SessionEvent } from './event/schema.ts'
import type { SessionEvent as SessionEventType } from './event/schema.ts'
import type { FoldedSession } from './fold.ts'
import { isMemoryLogRef, MEMORY_LOG_PREFIX } from './log-ref.ts'
import { byKey, holdsKey } from '../workspace/keyed-serial.ts'
import { withFileLock } from '../workspace/file-lock.ts'

/**
 * 这条 tool-call 的**结果**已经在哪一条事件里（issue #18）：只给报错用，返回该 `tool/result` 的 seq。
 *
 * 为什么不把 seq 记进投影的 `ToolCallState`：那是公开的 fold 形状（`snapshot`/SDK 都看得见），
 * 为一个错误信息加字段等于让所有读侧多背一份元数据；而这条只在**拒收路径**上跑一次（O(n) 无所谓），
 * 从已 append 的事件里找第一条即可。找不到（内存态与事件数组不同步）时调用方只说「已在日志里」。
 *
 * 为什么是**模块级函数**而不是类里的私有方法：`extension-surface.test.ts` 的结构闸钉着
 * `EventLog.prototype` 的成员**恰好**是 `{append, nextSeq, snapshot, state}`（「日志面只有追加 + 读」），
 * 而 TS 的 `private` 只是编译期的——它照样出现在原型上。错误文案的辅助函数不该去动那条判据。
 */
function 已落结果seq(events: readonly SessionEventType[], toolCallId: string): number | undefined {
  for (const event of events) {
    if (event.type === 'tool/result' && event.toolCallId === toolCallId) return event.seq
  }
  return undefined
}

/**
 * 会话日志的**写入闸**：`append` 的全部检查与落盘都在「这份日志」的队里跑。
 *
 * 为什么必须有：`append` 的检查是「读 `lastSeq` → 比 → 落盘 → 推进 `lastSeq`」，中间有 `await`。
 * 两个并发 append 都在 `await` 之前读到同一个 `lastSeq` ⇒ 两边都通过 `seq === lastSeq+1`
 * ⇒ 同一份日志里出现两条相同 seq（issue #14）。
 *
 * **文件会话也没有兜底**（实测，别信「身份校验会挡住」）：`appendEvent` 的磁盘身份校验比的是
 * 自己 `open` 之后 `stat` 到的 size，而两个并发写者都在**任一写入落盘之前** stat ⇒ 两边都比中。
 * 于是一份正常文件会话（identity 已设）并发同 seq 两条 append ⇒ 两条都成功、磁盘成 `[1,2,2]`、
 * 下次 `restore` 直接抛「corrupt session log … seq 非单调」——日志被写坏、会话打不开。
 *
 * **分键是规范化路径，不是实例**（issue #27）：争用面是「同一份日志文件」，而同一个文件在**同一个
 * 进程里可以被造出多个实例**——`EventLog.restore` 两次、`create` + `restore`、服务端每个请求各
 * `restore` 一次（`runningLogs` 没命中时）。按实例分键挡不住这条：两个实例各自读盘、各自通过校验、
 * 各自落盘 ⇒ 服务端两条并发 `POST /queue` 就把会话写成 `[1,2,3,3]` 然后 `[corrupt]`。
 * 所以键取 `队列键(file)`（内存会话按标签，文件会话按 `resolve` 后的绝对路径），实现复用
 * `workspace/keyed-serial.ts` 的 `byKey`（进程内、按 key 排队、空闲回收、**可重入**）。
 *
 * 为什么不能是实例字段或私有方法：`extension-surface.test.ts` 的结构闸钉着 `EventLog.prototype`
 * 的成员恰好是 `{append, nextSeq, snapshot, state}`（TS 的 `private` 仍上原型）。
 */
function 队列键(file: string): string {
  // 内存标签原样（它就是「会话身份」）；文件路径取绝对路径——`./a.jsonl` 与 `/abs/a.jsonl`
  // 是同一份文件，键必须相同。符号链接不做解析（append 路径上不引入同步 fs 调用）：不同拼写
  // 指向同一实体时退化成「两把闸」，但磁盘身份校验会 fail loud，不会静默写坏（边界，如实记）。
  return isMemoryLogRef(file) ? file : resolve(file)
}

/**
 * 在**这份日志**的写入闸里跑 `work`：与 `append` 共用同一把闸（按规范化路径分键，**跨实例共享**）。
 *
 * 用途：`append` 只保证「落盘那一步」原子，而「读状态 → 按状态算事件 → append」整段是**读改写**——
 * 两个请求各读一次旧态，各自算出「该写什么」，seq 与投影都会打架。把整段包进来才是原子的。
 * **可重入**：`work` 里再 `append` 会就地执行（见 `keyed-serial.ts` 的 `已持有`），不会自己等自己。
 *
 * 边界：进程内。跨进程并发由 `session/writer-lock.ts` 的写者锁 + 磁盘身份校验兜（fail loud）。
 */
export function withLogLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  return byKey(队列键(file), work)
}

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
   * 「这份日志还没落过盘」——`create` 造出来的实例为 true，**首个事件写成后**置 false（issue #23）。
   *
   * 为什么不能只靠 `create` 那一刻查一次磁盘：两个进程同时 `create` 同一路径时**两边都会看到「不存在」**，
   * 于是两边都往下写、各写一次版本头（磁盘上就多出一行非事件记录）。真正把并发判掉的是首次 append 的
   * `wx+`（O_CREAT|O_EXCL，见 `storage/jsonl.ts` 的 `openForAppend`）：内核只会让一个赢，输的那个报
   * 「已存在」。写成之后本标记清掉——文件已经在，后续走普通 append（否则第二次 append 又去独占建）。
   */
  private 待建: boolean

  /**
   * **本次进程新写入**的事件的回调（`G9-02` 结构化输出的实时事件流接缝，`spec/cli-structured-output.md` §3）。
   *
   * 为什么挂在 `append` 上：它是**唯一**的落盘咽喉（所有 `log.append` 都汇到这里，包括各 scheduler step
   * 与 compaction / inbox / lifecycle 的直写）——挂这里才可能做到「**流 ≡ 日志**」。
   * 三条口径：① 只在**成功落盘之后**触发（被拒收的那条不触发，否则流里会出现日志里没有的事件）；
   * ② `restore` 的**重放历史不触发**（历史不是「新写入」）；③ 触发顺序 = 落盘顺序。
   */
  private readonly onAppend?: (event: SessionEventType) => void

  /**
   * 恢复时**被跳过的**「本版本不认识、但自己声明了 `ignorable: true`」的事件（`G1-04` 自审 L5）。
   *
   * 为什么收在实例上而不是只走 `onIgnored` 回调：旧契约把「不静默丢」押在**调用方记得传回调**上，
   * 实测 47 处 `EventLog.restore` 只有 6 处接了（有用户当场看着的入口接得齐，汇总视图那一侧没有）——
   * 于是「日志比代码新」在 `daluo ls` / `daluo usage` / `lifecycle.ts` 这些读侧不可见。
   * 现在**默认收集**，回调只是「想立刻处理」的附加通道。
   */
  readonly ignored: readonly IgnoredEventInfo[]

  private constructor(
    file: string,
    events: SessionEventType[],
    current: FoldedSession,
    lastSeq: number,
    identity?: FileIdentity,
    onAppend?: (event: SessionEventType) => void,
    ignored: readonly IgnoredEventInfo[] = [],
    /** `create` 出来、还**没落过盘**（见字段 `待建`）。`restore` 恒为 false。 */
    待建 = false,
  ) {
    this.file = file
    this.events = events
    this.current = current
    this.lastSeq = lastSeq
    this.identity = identity
    this.onAppend = onAppend
    this.ignored = ignored
    this.待建 = 待建
  }

  /**
   * 空会话（events=[], current=emptySession()）：「**新建**一份日志」，首个 append 须 seq 1。
   *
   * `create` 撞上已有日志 ⇒ 抛（issue #23）。此前它不碰磁盘、也不查，于是
   * 「对一个健康日志 `create` 再 append」会把 seq 从 1 重写——`restore` 读回来是「seq 从 1 重来」的
   * 脏日志，而调用方那侧一切「成功」。两个 create **并发**的情况另有 `wx+` 独占建兜（见 `append`）。
   */
  static async create(file: string, opts: { onAppend?: (event: SessionEventType) => void } = {}): Promise<EventLog> {
    // 内存会话没有盘可撞（`restore` 那侧同一条豁免）。
    if (!isMemoryLogRef(file)) await assertFreshCreateTarget(file)
    return new EventLog(file, [], emptySession(), 0, undefined, opts.onAppend, [], true)
  }

  /**
   * 下一个可用 seq（**唯一来源**——调用方别再算 `snapshot().length + 1`：跳过事件后那会撞号）。
   *
   * **取号不是预留**（issue #14）：这个数字是 `lastSeq + 1` 的**同步快照**，方法本身无法等锁
   * （它返回 `number`，不能 `await`）。所以并发调用方会**拿到同一个号**——但撞号不会再静默写进日志：
   * `append` 已串行化，第二条到队里时 `lastSeq` 已推进，会当场抛「seq 不单调」。
   *
   * 并发写的正确用法是**一次一条**：`for (const e of 列表) await log.append({ ...e, seq: log.nextSeq() })`
   * （`await` 之后取号，才看得到上一条推进的 `lastSeq`）。别把 `nextSeq()` 的结果跨 `await` 带出去。
   */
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
      /** 未知但标了 `ignorable` 的事件被跳过时的回调（P0-6）——**附加通道**：跳过的事实同时进 `log.ignored`。 */
      onIgnored?: (info: IgnoredEventInfo) => void
      /** 本次进程**新写入**的事件回调（见字段注释）；重放历史不触发。 */
      onAppend?: (event: SessionEventType) => void
    } = {},
  ): Promise<EventLog> {
    // 内存会话（spec/embedding-sdk.md）：没有磁盘可读——认标签。已登记（某个会话在跑）就返回**那一份**
    // （同一份会话 = 同一条 seq 流：这是「订一次、跨多次 run 都收得到且 seq 承接」的机制）；
    // 未登记则现造一份（不登记：各造各的，无共享即无串扰）。
    if (isMemoryLogRef(file)) return EventLog.inMemoryLogs.get(file) ?? EventLog.createInMemory(file, opts)
    /**
     * **整段进写闸**（2026-12-04 外部审计 `session-truth.md` 第 2、3 条）：读事件 → 截残行 → 取身份
     * 与 `append` 共用同一把按路径分的锁，否则两个具体的病：
     *
     * ① 并发写者刚 `fsync` 的事件可能落在「我读到的事件列表」之后、`repairTornTail` 之前，
     *    于是截断按**旧**行号切，把它一起截掉——写者以为落了盘，真相里却没有（静默丢事件）；
     * ② 读事件与取身份之间有写入 ⇒ 我拿着**旧**身份接手新内容，之后自己的第一笔 `append` 会以
     *    旧 size 比预期身份，把「文件被改过」误报成用户手改（fail loud 错报）或反过来放过真改动。
     *
     * 残余（如实记）：若写者在**残行修复之前**就 `append` 成功（残行还在、身份又对得上），修复仍会把
     * 它的行一起截掉。这种顺序在旧实现里同样存在且更宽；彻底堵要给残行修复加「文件头/尾指纹」比对，
     * 不在本笔射程（见 `TODO.md` U-39 的残余条目）。
     */
    return byKey(队列键(file), async () => {
      let truncated: TornTailInfo | undefined
      // 跳过的事实由 `loadEventsDetailed` **默认收集**并随返回值给出（见字段注释）：这里只透传 + 冻结，
      // 回调降级为附加通道（调用方想当场提示才传）。
      const { events, lastSeenSeq, ignored } = await loadEventsDetailed(file, {
        onTruncated: (info) => {
          truncated = info
        },
        ...(opts.onIgnored !== undefined ? { onIgnored: opts.onIgnored } : {}),
      })
      if (truncated) {
        await repairTornTailRecorded(file, truncated) // 截掉残行 + 留账（G8-25）；不静默
        opts.onTruncated?.(truncated)
      }
      // 身份在**截断之后**取（截断会改 size/mtime；先取身份等于接手一个已经过期的身份）。
      return new EventLog(
        file,
        events.map(deepFreeze),
        foldSession(events),
        lastSeenSeq,
        await fileIdentity(file),
        opts.onAppend,
        Object.freeze(ignored),
      )
    })
  }

  /** 当前 fold 态（进程内运行态，可丢弃；与全量重放等价的证明见测试）。 */
  get state(): FoldedSession {
    return this.current
  }

  /** 全量事件只读视图（供等价测试/归档/回放）：**冻结的浅拷贝数组**（元素本身也已深冻结，见 deepFreeze）。 */
  snapshot(): readonly SessionEventType[] {
    return Object.freeze([...this.events])
  }

  /**
   * append 一个完整事件（调用方负责构造正确 seq/sessionId）：
   * ① runtime schema 校验（SessionEvent.parse）——脏事件（类型断言绕过编译期、type 不在 union）
   *    先被拒，未落盘（自审补：原仅靠 fold 的编译期 never，脏 type 会落盘后 throw 分叉磁盘/内存）；
   * ② seq === lastSeq+1（单调）、sessionId 与首个事件一致（防串 session）；
   * ③ tool/result 的配对前置校验（O(1)）：既查「有没有这条调用」（孤儿拒收），也查「它是不是
   *    已经有结果了」（同一次调用只允许一条结果，见 issue #18）。保证 fold 永不拒已落盘事件，
   *    即 current === foldSession(events) 恒成立。
   * 通过后：先落盘（appendEvent fsync）后投影（增量 foldEvent）。
   *
   * **整体串行**（issue #14）：下面所有步骤（含两次 `await`）都排在这份日志的写入队里跑
   * （见 `队列键` / `withLogLock`）。于是「读 `lastSeq` → 校验 → 推进」对同一份日志永远是原子的：
   * 并发 append 只能一个成一个败，判据是「同 seq 的第二条必须抛」，不是「两条都写进去」。
   *
   * **跨实例也串行**（issue #27）：队按**规范化文件路径**分，不按实例——同一份文件被 `restore` 成两个
   * 实例时，它们共用一把闸。要用「读状态 → 算事件 → append」的整段原子性，用 `withLogLock` 包起来。
   */
  async append(event: SessionEventType): Promise<void> {
    return byKey(队列键(this.file), async () => {
      // ① 单事件体积上限（G3-34）→ runtime schema 校验（zod 单一来源，运行时执行）
      const parsed = SessionEvent.safeParse(assertEventSize(event))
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
      /**
       * `tool/intent` 的配对**前置**校验（issue #67）：与 `tool/result` 对称，孤儿 intent 在**落盘前**拒收。
       * 为什么必须有：append 是「先落盘、后投影」，fold 若拒一条已落盘事件，那条就在磁盘上却进不了内存态；
       * 下一次 `restore` 重放到同一处再失败 ⇒ **整份会话日志永久打不开**（这条校验把失败挡在落盘之前）。
       */
      if (event.type === 'tool/intent') {
        const target = this.current.toolCalls.get(event.toolCallId)
        if (target === undefined) {
          throw new Error(
            `EventLog: tool/intent 找不到对应 tool-call '${event.toolCallId}'（孤儿 intent 拒收——与 tool/result 同一条配对校验）`,
          )
        }
      }
      if (event.type === 'tool/result') {
        const target = this.current.toolCalls.get(event.toolCallId)
        if (target === undefined) {
          throw new Error(
            `EventLog: tool/result 找不到对应 tool-call '${event.toolCallId}'（孤儿 result 拒收）`,
          )
        }
        /**
         * **同一次调用只允许一条结果**（issue #18）：`has(id)` 只证明调用存在，不证明**还没有结果**。
         * 放行第二条的后果不是崩溃而是**静默**：日志里留两条（真相两条），`fold` 的
         * `target.output = event.output` 用后一条覆盖前一条 ⇒ 前一条结果永远不会被任何模型/读侧看到，
         * 也没有任何报告。第一条里常常正是失败原因（错误信息）——丢掉它，回放会看到一个「成功」的会话。
         * 想覆盖就先自己解决：要么写到新的 toolCallId，要么另开会话重跑。
         */
        if ('output' in target) {
          const 已有seq = 已落结果seq(this.events, event.toolCallId)
          throw new Error(
            `EventLog: tool-call '${event.toolCallId}' 已经有结果（${已有seq === undefined ? '已在日志里' : `seq=${已有seq}`}）` +
              `——同一次调用只能有一条 tool/result，再写一条会让前一条永久读不到（覆盖不是本仓的语义）`,
          )
        }
      }
      // 先落盘后投影（禁 result-sourced）。
      // 传预期身份：文件被外部动过 → fail loud（不静默重建、不丢历史、不分叉）。
      // 内存会话（spec/embedding-sdk.md）：没有盘可落、也没有磁盘身份——**只有这一步**是 no-op。
      if (!isMemoryLogRef(this.file)) {
        // `create` 的第一笔走独占建（issue #23：并发 create 只有一个能落盘）；写成后清标记。
        const 新建 = this.待建
        this.identity = await appendEvent(this.file, event, this.identity, 新建 ? { 新建: true } : {})
        this.待建 = false
      }
      this.events.push(deepFreeze(event))
      this.lastSeq = event.seq
      this.current = foldEvent(this.current, event)
      // 落盘 + 投影都成了才外发（G9-02）：拒收/抛错的那条走到这之前就已返回，不会进流。
      this.onAppend?.(event)
    })
  }

  /**
   * 进程内的**内存会话登记表**（spec/embedding-sdk.md，`G9-14`）。
   *
   * 为什么需要它：文件会话的「同一份会话」由**路径**指认（`restore(路径)` 读回同一份日志）；内存会话
   * 没有磁盘这份共同真相，`restore(标签)` 想两次拿到**同一个实例**就只能靠进程内认。这正是
   * 「同一 `AgentSession` 跨多次 run 共享 seq / 订阅者跨 run 都收得到」的实现机制。
   *
   * 生命周期（如实记）：**不自动回收**（本片没有 dispose API）——条目数与「进程内创建过的内存会话数」
   * 同阶；长期高频造会话的宿主若要回收，属后续演进（见 spec 演进节）。未登记的标签不留条目。
   */
  private static readonly inMemoryLogs = new Map<string, EventLog>()

  /**
   * 造一份**内存**会话日志：同一份 `EventLog`，只把「落盘 + 磁盘身份」换成 no-op——
   * schema 校验 / seq 单调 / sessionId 一致 / 孤儿 tool/result 拒收 / fold 投影 / `onAppend` 外发
   * **全部同一行代码**（`append` 里只有那一次 `appendEvent` 被跳过）。
   *
   * **不登记**（调用方要的是「一份新的空会话」，`create` 的对偶）；要「同一标签同一份」用
   * `adoptInMemoryLog`，或直接 `restore(标签)`（登记过的标签会返回登记的那一份）。
   *
   * **标签必须是内存标签**（`memory:` 前缀，issue #14 顺带堵的路）：此前传裸标签不会报错——
   * `isMemoryLogRef` 为假 ⇒ `append` 走**文件分支**，于是这个函数名里写着 InMemory 的东西
   * 在当前工作目录里**悄悄落了一个文件**（而且因为没有磁盘身份，并发 append 还写进了重复 seq）。
   * 「前缀写错 ⇒ 悄悄落盘、内存档其实没被测到」在本仓已经踩过一次（见
   * `test/session/storage/event-size.test.ts` 里那条判据的注释），所以在 API 上 fail loud，不靠调用方记得。
   */
  static async createInMemory(
    label: string,
    opts: { onAppend?: (event: SessionEventType) => void } = {},
  ): Promise<EventLog> {
    if (!isMemoryLogRef(label)) {
      throw new Error(
        `EventLog: createInMemory 的标签必须是内存标签（'${MEMORY_LOG_PREFIX}<id>'），收到 '${label}'` +
          '——裸字符串会被当成**文件路径**写盘，那不是内存会话',
      )
    }
    return new EventLog(label, [], emptySession(), 0, undefined, opts.onAppend)
  }

  /**
   * 让 `log` **成为**标签当前指认的那一份（`restore(标签)` 之后都返回它）。
   *
   * 工厂（`createAgentSession`）在每次 `run()` 前调它一次：于是本次 run 的 `EventLog.restore(标签)`
   * 一定落到**这个会话自己的**日志上（seq 承接、订阅者跨 run 都收得到）。
   * 同标签重复认领是**覆盖**（后认领者胜）——缺省标签是 `memory:<uuid>` 天然唯一，显式撞标签
   * 属用法错误（同「拿同一个文件开两个会话」），但行为至少是**确定**的：各自成流、谁在跑谁的算。
   */
  static adoptInMemoryLog(label: string, log: EventLog): void {
    EventLog.inMemoryLogs.set(label, log)
  }
}

/**
 * **锁内取号 + append**（GitHub #118 复审）：所有「seq: log.nextSeq() → append」的直写点都必须走这里。
 * 取号与落盘不在同一临界区时，同文件 live `/queue` 的锁内 append 会先推进 lastSeq，runner 再落旧号 ⇒
 * 「seq 不单调」整轮失败。`withLogLock` 可重入，已持有锁的调用方也可安全使用。
 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type EventWithoutSeq = DistributiveOmit<SessionEventType, 'seq'>

export function withEventLogWriteLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  // 内存标签没有盘、也没有跨进程写者：只走进程内 log 锁，绝不落 `memory:*.lock`。
  if (isMemoryLogRef(file)) return withLogLock(file, work)
  // 调用方已持 log 锁（公开 API 仍允许）：就地执行，绝不能在 log→file 方向再抢 file-lock。
  if (holdsKey(队列键(file))) return work()
  // 固定锁序：跨进程 file-lock → 进程内 log 锁。所有写入口都从这里进，避免 A→B / B→A 死锁。
  return withFileLock(file, () => withLogLock(file, work))
}

export function appendEventLocked(log: EventLog, event: EventWithoutSeq): Promise<number> {
  return withEventLogWriteLock(log.file, async () => {
    const seq = log.nextSeq()
    await log.append({ ...event, seq } as SessionEventType)
    return seq
  })
}

/**
 * 深冻结：把事件（含嵌套对象与数组元素）整体变成**运行时不可改** —— 「事件只读观察」的执行机制
 * （`spec/extension-surface.md`，`G9-16`）：扩展面只有两个 —— 事件（只读观察）与决策点（可改执行）。
 *
 * 为什么是**深**的：事件是嵌套结构（`payload.parts[]`、`abandoned{…}`…），只冻顶层等于只读契约只兑现一半
 * —— 观察者改一个深层字段照样把内存日志真相改掉。为什么冻在**入口**：`onAppend` 外发的、`snapshot()`
 * 交出的、`fold` 之后 `state` 共享到的，都是**同一个对象** ⇒ 入口冻一次，三条路一起只读（单一真相）。
 * 冻结**就地且幂等** ⇒ 调用方 `append` 之后自己也改不动了：**进日志即真相**。
 *
 * 开销 O(事件大小) × 每事件一次，远小于同一行上面的 `appendEvent`（JSON.stringify + fsync）。
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  Object.freeze(value)
  for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key])
  return value
}
