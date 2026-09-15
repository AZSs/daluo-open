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
import { appendEvents, fileIdentity } from './storage/jsonl.ts'
import type { SessionEvent as SessionEventType } from './event/schema.ts'

/**
 * 生命周期操作的**用户级错误**（参数/目标不对：空 title、--at 越界、源是空会话、目标已存在…）。
 * CLI 据此映射 exit 2（区别于意外 IO 失败）——校验本身仍单一来源在 core，CLI 只认类型不重复判。
 */
export class LifecycleUserError extends Error {}

/** 事件的「下一个 seq」（seq 从 1 起单调 +1，长度即末条 seq——loadEvents 已保证密度）。 */
function nextSeq(log: EventLog): number {
  return log.snapshot().length + 1
}

/** 会话 sessionId（无 session/created 的空会话没有可操作的身份——fail loud）。 */
function requireSessionId(log: EventLog, who: string): string {
  const sessionId = log.state.sessionId
  if (!sessionId) {
    throw new LifecycleUserError(`${who}: 日志无 sessionId（空会话没有${who === 'forkSession' ? '可 fork 的前缀' : '可操作的身份'}）`)
  }
  return sessionId
}

/**
 * 改名：append 一条 `session/renamed`（title 非空——空 title 是用户错误，fail loud 不静默，
 * 否则「改名失败但命令成功退出」会骗过调用方）。
 */
export async function renameSession(log: EventLog, title: string): Promise<void> {
  if (title.trim() === '') {
    throw new LifecycleUserError('renameSession: title 不能为空（空改名是用户错误，fail loud 不静默）')
  }
  await log.append({
    sessionId: requireSessionId(log, 'renameSession'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'session/renamed',
    title,
  })
}

/**
 * 归档 / 取回归档：append 一条 `session/archived`（单类型带布尔——unarchive 是同一状态位的
 * 翻转，对齐 goal/set 的 upsert 先例）。**不移动、不改动文件本身**——「显式取回」就是再写一条 false。
 */
export async function setArchived(log: EventLog, archived: boolean): Promise<void> {
  await log.append({
    sessionId: requireSessionId(log, 'setArchived'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'session/archived',
    archived,
  })
}

export interface ForkSessionOptions {
  /** 源日志文件（完整路径）。 */
  sourceFile: string
  /** fork 截断点（源 seq；缺省 = 源末条，即 fork 整个会话）。越界 fail loud。 */
  atSeq?: number
  /** 新日志文件（完整路径；不得已存在——fork 不覆盖既有会话）。 */
  newFile: string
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
  if ((await fileIdentity(opts.newFile)) !== undefined) {
    throw new LifecycleUserError(`forkSession: 目标文件 "${opts.newFile}" 已存在（fork 不覆盖既有会话）`)
  }
  // 新会话 id：主会话约定 `s-<ts>`（与 `s-<ts>.jsonl` 文件名同源——run.ts / makeNewSessionLogFile）。
  const sessionId = `s-${Date.now()}`
  // 前缀按源 seq 选（密度由 loadEvents 保证，seq<=atSeq 即前 atSeq 条）；逐事件重写 sessionId，
  // 其余字段逐字不动（spread 保序保留全部专有字段）。
  const prefix: SessionEventType[] = events
    .filter((e) => e.seq <= atSeq)
    .map((e) => ({ ...e, sessionId }))
  // 出生记录：seq = 前缀末条 seq + 1（走新会话自己的 seq 链）。
  const forked: SessionEventType = {
    sessionId,
    seq: atSeq + 1,
    ts: opts.now ? opts.now() : new Date().toISOString(),
    type: 'session/forked',
    origin: { file: basename(opts.sourceFile), seq: atSeq, sessionId: first.sessionId },
  }
  await appendEvents(opts.newFile, [...prefix, forked])
  // restore 而非手工构造：读回即校验（seq 链 / schema / 重放），且带回文件身份供后续 append。
  return EventLog.restore(opts.newFile)
}
