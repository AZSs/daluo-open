import { appendEventLocked } from './event-log.ts'
/**
 * 会话生命周期 core 助手（spec: spec/session-lifecycle.md 决策 3）：rename / archive / fork。
 *
 * **为什么在 core 而不是 CLI**：校验要有单一来源——「空 title 拒」「--at 越界拒」「fork 必须重写
 * sessionId」这些规则若散在 CLI/HTTP/未来入口各写一份，必漂移（同一仓库教训：workspace 私有
 * 参数解析器吞位置参数）。CLI 是薄壳：解析参数 + 可读报错 + exit code；语义校验全在这。
 * HTTP 端点与 M1-4 的分页 API 同批（spec Out of Scope）。
 */
import { basename } from 'node:path'

import { EventLog } from './event-log.ts'
import { headSummaryText } from './branch-summary.ts'
import { appendEvents, fileIdentity, loadRawRecords } from './storage/jsonl.ts'
import type { SessionEvent as SessionEventType } from './event/schema.ts'

/**
 * 生命周期操作的**用户级错误**（参数/目标不对：空 title、--at 越界、源是空会话、目标已存在…）。
 * CLI 据此映射 exit 2（区别于意外 IO 失败）——校验本身仍单一来源在 core，CLI 只认类型不重复判。
 */
export class LifecycleUserError extends Error {}

/**
 * 事件的「下一个 seq」（seq 从 1 起单调 +1，长度即末条 seq——loadEvents 已保证密度）。
 * 导出供 inbox 助手复用（单一口径；各写一份必漂移）。
 */
export function nextSeq(log: EventLog): number {
  return log.nextSeq()
}

/** 会话 sessionId（无 session/created 的空会话没有可操作的身份——fail loud）。导出同 nextSeq。 */
export function requireSessionId(log: EventLog, who: string): string {
  const sessionId = log.state.sessionId
  if (!sessionId) {
    throw new LifecycleUserError(`${who}: 日志无 sessionId（空会话没有${who === 'forkSession' ? '可 fork 的前缀' : '可操作的身份'}）`)
  }
  return sessionId
}

/**
 * 确保日志里有一个会话（**空日志先落一条 `session/created`**），返回生效的 sessionId。
 *
 * 两个调用方**必须**共用这一条规矩——否则「空会话」在两处会有两种含义：
 * - runner 新会话开跑（此后所有事件都以这个身份落盘）；
 * - CLI/TUI 的 `/model` 在**还没说过话**时切模型：它要先有会话身份才写得下 `session/model-changed`
 *   （否则由 `requireSessionId` fail loud，用户看到的是「切不了模型」这种查不出原因的假故障）。
 *
 * **已有事件就一个都不写**（幂等）：续跑会话的 sessionId 取自历史，不覆盖（防串 session）。
 * 判据用「有事件 ⟺ 有 sessionId」——事件的 `sessionId` 是 schema 必填，空会话是唯一没有身份的状态。
 */
export async function ensureSession(log: EventLog, sessionId: string): Promise<string> {
  const 现有 = log.state.sessionId
  if (现有 !== undefined) return 现有
  await appendEventLocked(log, { sessionId, ts: new Date().toISOString(), type: 'session/created' })
  return sessionId
}

/**
 * 用户手动开/关计划模式（spec/plan-mode.md 演进节 2026-11-05：Web 模块 18）：append `plan/mode`。
 *
 * 与模型工具 `enter_plan_mode` / `exit_plan_mode` 共用**同一条事件**（两条写入口，一个投影）。
 * 载体负责「跑中不许切」：该事件在下一次请求装配时才被读，跑中切会让同一 run 前后判据不一致。
 */
export async function setPlanMode(log: EventLog, active: boolean): Promise<void> {
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, 'setPlanMode'),
    ts: new Date().toISOString(),
    type: 'plan/mode',
    active,
  })
}

/**
 * 改名：append 一条 `session/renamed`（title 非空——空 title 是用户错误，fail loud 不静默，
 * 否则「改名失败但命令成功退出」会骗过调用方）。
 */
export async function renameSession(log: EventLog, title: string, opts: { source?: 'user' | 'auto' } = {}): Promise<void> {
  if (title.trim() === '') {
    throw new LifecycleUserError('renameSession: title 不能为空（空改名是用户错误，fail loud 不静默）')
  }
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, 'renameSession'),
    ts: new Date().toISOString(),
    type: 'session/renamed',
    title,
    // 缺省不写 = `'user'`（旧日志与所有既有调用方零迁移）
    ...(opts.source === undefined ? {} : { source: opts.source }),
  })
}

/**
 * 切会话模型：append 一条 `session/model-changed`（spec/session-model.md 决策 1）。
 *
 * **与 `renameSession`/`setArchived` 同族——只是写一条事件**：改设置默认、换客户端那两件是调用方的事
 * （HTTP 端的 `POST /session-model` 与 TUI 的 `/model` 各自做，`.model` 的派生规则只有 fold 一处）。
 * 空模型名 fail loud（与空 title 同口径）：写下去会让「某条事件生效的模型」变成空串，那是脏数据不是状态。
 */
export async function setSessionModel(log: EventLog, model: string, provider?: string): Promise<void> {
  if (model.trim() === '') {
    throw new LifecycleUserError('setSessionModel: model 不能为空（空模型名是用户错误，fail loud 不静默）')
  }
  // `provider` 是**可选**的：不传 = 只换模型（老调用点与「同一提供方内换模型」的语义都没变）。
  // 传了 = 这轮起连**连接**也换（跨提供方切模型）——只落 id，baseUrl/密钥从不进会话日志。
  if (provider !== undefined && provider.trim() === '') {
    throw new LifecycleUserError('setSessionModel: provider 不能是空串（给了就得是有效 id；不想换提供方就别传）')
  }
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, 'setSessionModel'),
    ts: new Date().toISOString(),
    type: 'session/model-changed',
    model,
    ...(provider !== undefined ? { provider } : {}),
  })
}

/**
 * 归档 / 取回归档：append 一条 `session/archived`（单类型带布尔——unarchive 是同一状态位的
 * 翻转，对齐 goal/set 的 upsert 先例）。**不移动、不改动文件本身**——「显式取回」就是再写一条 false。
 */
export async function setArchived(log: EventLog, archived: boolean): Promise<void> {
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, 'setArchived'),
    ts: new Date().toISOString(),
    type: 'session/archived',
    archived,
  })
}

/**
 * 前缀的**自洽边界**：前缀里出现的每个 tool-call 都必须在该前缀内有对应的 `tool/result`。
 * 返回全部自洽的 seq（升序）。缺省/full 前缀天然自洽（无悬空调用时每条 seq 都是边界）。
 *
 * **为什么要有这条**：`--at` 落在「工具正在跑」的位置上，fork 出来的会话会带一个**没有结果的
 * 工具调用**——用户视角是「从半句话接着走」。上游那个 verb 的 JSDoc 明写
 * "Fork one cold-readable **completed-turn** prefix into a new Session"
 * （`.scratch/dsh-latest/packages/api/session-controller/src/types.ts:301`）。
 */
export function selfContainedBoundaries(events: readonly SessionEventType[]): number[] {
  const boundaries: number[] = []
  const open = new Set<string>()
  for (const event of events) {
    if (event.type === 'message/assistant') {
      for (const part of event.content) {
        if (part.type === 'tool-call') open.add(part.toolCallId)
      }
    } else if (event.type === 'tool/result') {
      open.delete(event.toolCallId)
    }
    if (open.size === 0) boundaries.push(event.seq)
  }
  return boundaries
}

export interface SummarizeUpToOptions {
  /** 源日志文件（**只读**：摘要到此不销毁源，同 fork 的纪律）。 */
  sourceFile: string
  /**
   * 摘要覆盖源的 `[1..upToSeq]`——必须是**回合边界**（前缀里每个 tool-call 都有 `tool/result`），
   * 否则新会话会带一个「被摘要替代了、结果却还在后面」的调用。
   */
  upToSeq: number
  /** 新日志文件（完整路径；不得已存在——不覆盖既有会话）。 */
  newFile: string
  /** 摘要文本（缺省用确定性的 `headSummaryText` 渲染；给了就用给的）。 */
  summary?: string
  /** created / compaction 的 ts（缺省当前时刻；测试注入固定值）。 */
  now?: () => string
}

export interface SummarizeUpToResult {
  /** 新会话（`[前文摘要]` + 源 `[upToSeq+1..]` 原样）。 */
  file: string
  /** 摘要字符数（0 不会发生——空摘要被拒）。 */
  summaryChars: number
  /** 复制过来的**消息**条数（人话：保留了几条对话）。 */
  keptMessages: number
}

/**
 * **「摘要到此」**（`spec/session-tree.md` 演进；`TODO.md` 的 `G3-15` 最后一格）：
 * 把源 `[1..upToSeq]` 摘成一条摘要、`[upToSeq+1..]` **原样保留**，产物是**新会话**（源不动）。
 *
 * 为什么不新增事件类型：产物 = `session/created` + **既有的** `compaction/summary`
 * （`keepMessages: 0` —— 此刻还没有消息 ⇒ 投影恰好是「只有摘要」）+ 逐条复制后段。
 * 于是新会话的 fold 就是 `[前文摘要] + 之后的原文`，与既有压缩同一套投影纪律
 * （前缀里被折叠掉的 tool-call 一并进 `shadowedToolCallIds`）。
 *
 * **出处留在事件上**（`summarizedSource`）：那份新会话必须说得出「这段摘要是从哪来的」。
 */
export async function summarizeUpToSession(opts: SummarizeUpToOptions): Promise<SummarizeUpToResult> {
  const source = await EventLog.restore(opts.sourceFile)
  const events = source.snapshot()
  const first = events[0]
  if (first === undefined) throw new LifecycleUserError(`summarizeUpToSession: 源日志 "${opts.sourceFile}" 是空会话`)
  const lastSeq = events[events.length - 1]!.seq
  if (!Number.isInteger(opts.upToSeq) || opts.upToSeq < 1 || opts.upToSeq > lastSeq) {
    throw new LifecycleUserError(`summarizeUpToSession: --to ${opts.upToSeq} 越界（源日志 seq 范围 [1, ${lastSeq}]）`)
  }
  const boundaries = selfContainedBoundaries(events)
  if (!boundaries.includes(opts.upToSeq)) {
    const before = [...boundaries].reverse().find((seq) => seq < opts.upToSeq)
    const after = boundaries.find((seq) => seq > opts.upToSeq)
    throw new LifecycleUserError(
      `summarizeUpToSession: --to ${opts.upToSeq} 落在回合中间（该处有工具调用尚未拿到结果）——摘要锚点必须落在回合边界上` +
        `（上游口径 "completed-turn prefix"）。最近的合法锚点：` +
        `${before === undefined ? '前方无（只能从更早的边界起）' : before} / ${after === undefined ? '后方无（源到此为止）' : after}`,
    )
  }
  const summary = (opts.summary ?? headSummaryText(events, opts.upToSeq)).trim()
  if (summary === '') {
    throw new LifecycleUserError(
      `summarizeUpToSession: seq ${opts.upToSeq} 之前没有可摘要的对话（摘出来是空的）——换个 --to，或干脆用 fork`,
    )
  }
  if ((await fileIdentity(opts.newFile)) !== undefined) {
    throw new LifecycleUserError(`summarizeUpToSession: 目标文件 "${opts.newFile}" 已存在（不覆盖既有会话）`)
  }
  const sessionId = basename(opts.newFile).replace(/\.jsonl$/, '')
  if (sessionId === '') throw new LifecycleUserError(`summarizeUpToSession: 目标文件名无法作为会话 id：${opts.newFile}`)

  // 前缀里的 tool-call 一律被摘要替代（与既有压缩同款纪律：投影里清掉这些调用）
  const shadowed: string[] = []
  for (const e of events) {
    if (e.seq > opts.upToSeq) continue
    if (e.type !== 'message/assistant') continue
    for (const part of e.content) if (part.type === 'tool-call') shadowed.push(part.toolCallId)
  }
  // 后段逐条复制：只重写 sessionId / seq（其余字段逐字节不动 —— 与 fork 的复制纪律一致）
  const tail = events.filter((e) => e.seq > opts.upToSeq).map((e, i) => ({ ...e, sessionId, seq: i + 3 }))
  const ts = opts.now ? opts.now() : new Date().toISOString()
  await appendEvents(opts.newFile, [
    { sessionId, seq: 1, ts, type: 'session/created' },
    {
      sessionId, seq: 2, ts, type: 'compaction/summary',
      summary, keepMessages: 0, shadowedToolCallIds: shadowed,
      summarizedSource: { sessionId: first.sessionId, file: basename(opts.sourceFile), upToSeq: opts.upToSeq },
    },
    ...tail,
  ])
  await EventLog.restore(opts.newFile) // 读回即校验（seq 链 / schema / 重放）
  return {
    file: opts.newFile,
    summaryChars: summary.length,
    keptMessages: tail.filter((e) => e.type === 'message/user' || e.type === 'message/assistant').length,
  }
}

export interface ForkSessionOptions {
  /** 源日志文件（完整路径）。 */
  sourceFile: string
  /**
   * fork 截断点（源 seq；缺省 = 源末条，即 fork 整个会话）。越界 fail loud。
   * 显式给了就必须落在**回合边界**上（前缀内每个 tool-call 都有对应 `tool/result`）——
   * 上游口径 "completed-turn prefix"（`types.ts:301`）；不合法时报错并列出两侧最近的合法锚点。
   * 省略时不校验：fork 整个会话是**忠实复制**，源自己停在半工具调用上不是切割点的问题。
   */
  atSeq?: number
  /** 新日志文件（完整路径；不得已存在——fork 不覆盖既有会话）。 */
  newFile: string
  /**
   * **被放弃路径**的摘要文本（spec/session-tree.md 决策 2）。给了、且 `atSeq < 源末条` 时，
   * 作为新会话的**最后一条**事件（`session/branch-summary`）注入——新分支据此知道「另一条路走过什么」。
   *
   * 生成是**调用方**的事（`branchSummaryText` 给了确定性渲染；LLM 版另说）——对齐上游
   * `branchWithSummary(fromId, summary, …)` 把摘要当入参。缺省不注入 ⇒ 既有 fork 行为逐字不变。
   */
  branchSummary?: string
  /** 出生记录的 ts（缺省当前时刻；测试注入固定值）。 */
  now?: () => string
}

/**
 * fork = 复制源前缀 `[1..atSeq]` + **重写 sessionId** + 追加出生记录（spec 决策 2）。
 *
 * **为什么必须重写 sessionId（而不是逐字复制）**：`EventLog.append` 校验「sessionId 与首个事件
 * 一致」（防串 session）——前缀带旧 id、后续带新 id 会被拒；而保持旧 id 则两份**活跃**日志共享
 * 同一身份，ls / 搜索索引 / 续跑的身份语义全部崩坏。sessionId 是身份不是内容。
 *
 * 落盘走**批量 append 原语**（单次写入 + 单次 fsync）——逐条 append 是每事件一次 fsync，
 * 3000 事件会话的 fork 慢到不可用。中断的后果是「一个没有 forked 事件的半截合法会话」
 * （前缀重写后自洽、可 restore 可续跑），符合 append-only 纪律，不做回滚。
 */
export async function forkSession(opts: ForkSessionOptions): Promise<EventLog> {
  const source = await EventLog.restore(opts.sourceFile)
  const events = source.snapshot()
  const first = events[0]
  if (first === undefined) {
    throw new LifecycleUserError(`forkSession: 源日志 "${opts.sourceFile}" 是空会话（无可 fork 的前缀）`)
  }
  const lastSeq = events[events.length - 1]!.seq
  const atSeq = opts.atSeq ?? lastSeq
  if (!Number.isInteger(atSeq) || atSeq < 1 || atSeq > lastSeq) {
    throw new LifecycleUserError(`forkSession: --at ${opts.atSeq} 越界（源日志 seq 范围 [1, ${lastSeq}]）`)
  }
  // **锚点必须落在回合边界上**（上游 "completed-turn prefix"）——但只校验**显式给的**锚点：
  // 省略 atSeq 是「fork 整个会话」，那是忠实复制，源自己若停在半工具调用上，复制它不引入新问题；
  // 「切割点」才是 completed-turn 约束的对象。不合法时**列出最近的合法锚点**（可行动，不让调用方猜）。
  if (opts.atSeq !== undefined) {
    const boundaries = selfContainedBoundaries(events)
    if (!boundaries.includes(atSeq)) {
      const before = [...boundaries].reverse().find((seq) => seq < atSeq)
      const after = boundaries.find((seq) => seq > atSeq)
      throw new LifecycleUserError(
        `forkSession: --at ${atSeq} 落在回合中间（该处有工具调用尚未拿到结果）——锚点必须落在回合边界上` +
          `（上游口径 "completed-turn prefix"）。最近的合法锚点：` +
          `${before === undefined ? '前方无（只能从更早的边界起）' : before} / ${after === undefined ? '后方无（源到此为止）' : after}`,
      )
    }
  }
  if ((await fileIdentity(opts.newFile)) !== undefined) {
    throw new LifecycleUserError(`forkSession: 目标文件 "${opts.newFile}" 已存在（fork 不覆盖既有会话）`)
  }
  // **身份 = 新文件名**（`s-<ts>.jsonl` → `s-<ts>`）：与主路径同一约定（`run.ts` 也是
  // `sessionId: \`s-${Date.now()}\`` 配 `s-<ts>.jsonl`），于是「名字唯一 ⇒ 身份唯一」是一件事。
  // 旧设计在这里另铸 `s-${Date.now()}`、CLI 又另走撞名避让 ⇒ 同一毫秒两次 fork 会得到**同一身份**。
  const sessionId = basename(opts.newFile).replace(/\.jsonl$/, '')
  if (sessionId === '') {
    throw new LifecycleUserError(`forkSession: 目标文件名无法作为会话 id：${opts.newFile}`)
  }
  // 出生记录 = 首事件（spec 决策 2）：新会话**从事件 1 起就自描述**，
  // 于是复制中途失败留下的半截日志也仍说得出自己是 fork（旧设计把出生记录追加在末尾，中断后来源静默消失）。
  const created: SessionEventType = {
    sessionId,
    seq: 1,
    ts: opts.now ? opts.now() : new Date().toISOString(),
    type: 'session/created',
    forkedFrom: { file: basename(opts.sourceFile), seq: atSeq, sessionId: first.sessionId },
  }
  // 复制源 `[2..atSeq]`——**跳过源的 `session/created`**（那是源会话的身份声明，不是我们的），
  // 逐事件只重写 `sessionId`。因跳过 1 条而重编号恰好与源逐条对齐（源 2..atSeq → 新 2..atSeq），
  // 于是「除 sessionId 外逐字段一致」可以逐条对拍。
  //
  // **复制取原始记录、不取 parse 后的 typed 事件**（2026-10-15）：`SessionEvent.parse` 会把契约不认识的
  // 字段剥掉（zod 缺省 strip）⇒ 拿 typed 事件重新序列化 = 用旧版 fork 新版写的日志时**静默丢字段**。
  // fork 的语义是「复制前缀」，那就连本版读不懂的字节一起复制（`loadRawRecords` 与 `restore` 同一套校验：
  // 版本头 / 校验和 / seq 单调 / 未知类型 / schema 一条不少）。
  const records = await loadRawRecords(opts.sourceFile)
  const copied = records
    .filter((record) => {
      const seq = record['seq']
      return typeof seq === 'number' && seq >= 2 && seq <= atSeq
    })
    .map((record) => {
      // 旧校验和必须剔除：`appendEvents` 会按**新**内容重算 `$sha256`（留着它等于把新行标成旧指纹）。
      const { $sha256: _旧校验和, ...rest } = record
      return { ...rest, sessionId }
    })
  // 分支摘要（spec/session-tree.md 决策 2）：**只在源于切割点之后还有内容时**才有「被放弃路径」。
  // 注入位置 = **复制前缀之后**（新会话的最后一条，seq = atSeq+1）——于是「源 [2..atSeq] 与源逐条对齐」
  // 这条既有判据（决策 2 判据①）**原样成立**（摘要只是尾部多一条），且语义对：摘要出现在「你接着走之前」。
  const summary = opts.branchSummary?.trim() ?? ''
  const trailing: SessionEventType[] =
    summary !== '' && atSeq < lastSeq
      ? [{
          sessionId,
          seq: atSeq + 1,
          ts: opts.now ? opts.now() : new Date().toISOString(),
          type: 'session/branch-summary',
          summary,
          abandoned: { sessionId: first.sessionId, file: basename(opts.sourceFile), fromSeq: atSeq },
        }]
      : []
  // `copied` 的类型层是「原始记录 + 重写的 sessionId」：它**已经**过 `loadRawRecords` 的同一套校验
  // （含 schema），只是类型上还带着本版契约不认识的字段 ⇒ 这里的断言表达的是「校验已过 + 可能多字段」，
  // 不是绕过检查（`appendEvents` 仍逐条过体积上限并重算 `$sha256`）。
  await appendEvents(opts.newFile, [created, ...(copied as unknown as SessionEventType[]), ...trailing])
  // restore 而非手工构造：读回即校验（seq 链 / schema / 重放），且带回文件身份供后续 append。
  return EventLog.restore(opts.newFile)
}
