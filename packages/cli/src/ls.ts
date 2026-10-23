/**
 * daluo ls（spec/b1-cli.md）：会话列表——列 .daluo/sessions/*.jsonl 的历史会话。
 * listSessions 是纯函数（收 sessionsDir 参数，不碰 cwd/exit）：摘要经 replayFile 的 fold 态取
 * （真用核心，非空壳重造解析）；单会话损坏（replay throw）标 corrupt 不中断整表。
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { isTextPart, replayFile, sessionTitleOf } from '@daluo/core/internal'
import { 是会话日志名 } from '@daluo/core/internal'
import { DerivedIndex } from '@daluo/core/internal'
import type { IgnoredEventInfo } from '@daluo/core/internal'
import { formatIgnored } from './usage.ts'
import type { SessionMessage } from '@daluo/core'

export interface SessionMeta {
  /** logFile basename（供 daluo chat --resume 续跑）。 */
  file: string
  sessionId?: string
  /** 事件数（EventLog snapshot 长度）。 */
  events: number
  /** 最后活动（mtime）。 */
  lastActiveMs: number
  /** fold 态末条消息摘要（user 原句或 assistant 文本）。 */
  lastMessage?: string
  /** 会话显示名（session/renamed 投影；有 title 优先显示——spec/session-lifecycle.md 决策 4）。 */
  title?: string
  /** 归档位（session/archived 投影；缺省 false——列表**缺省排除**归档会话）。 */
  archived?: boolean
  /**
   * 出生记录（`session/created.forkedFrom`；spec/session-tree.md）——供 `daluo session tree/children`
   * 派生跨会话树。**结构上满足 `SessionLineage`**，故不必为树再造一份枚举。
   */
  forkedFrom?: { sessionId: string; file: string; seq: number }
  /** 会话日志损坏（restore throw）——仍列出但标注。 */
  corrupt?: boolean
}

/** 从 fold 态消息取摘要文本（user content 或 assistant 的 text parts 拼接）。 */
export function summarize(message: SessionMessage | undefined): string | undefined {
  if (!message) return undefined
  if (message.role === 'user') return message.content
  return message.content.filter(isTextPart).map((p) => p.text).join('')
}

/**
 * 列会话：遍历 sessionsDir 下 *.jsonl，replayFile 取 fold 态；按 lastActive desc。损坏单会话不中断。
 *
 * 归档语义（spec/session-lifecycle.md 决策 4）：**缺省排除 `archived: true`** 的会话
 * （旧会话不再永远混在列表里）；`includeArchived` 显式取回（`daluo ls --archived`）。
 * 损坏会话拿不到投影 → 无从判断归档，维持现状列出（不因新增字段改变容错行为）。
 */
export async function listSessions(
  sessionsDir: string,
  opts: { includeArchived?: boolean; indexFile?: string } = {},
): Promise<SessionMeta[]> {
  let files: string[]
  try {
    files = (await readdir(sessionsDir)).filter((f) => 是会话日志名(f))
  } catch {
    return [] // sessions 目录不存在 → 无会话
  }
  // 派生索引（`G3-45`）：**只有 (size, mtime) 都一模一样**才敢直接用缓存 —— 会话日志是 append-only，
  // 任何一次追加都会同时改这两样。对不上就重新 fold 那一份，并把新结果写回去。
  // 索引不可用（`node:sqlite` 缺失 / 目录不可写 / 库不属于本应用）⇒ **回落全量 fold**（今天的行为）。
  const index = opts.indexFile === undefined ? undefined : new DerivedIndex(opts.indexFile)
  const 缓存 = new Map<string, { meta: SessionMeta; size: number; mtimeMs: number }>()
  if (index !== undefined) {
    try {
      for (const row of await index.readSessionMeta()) {
        try {
          缓存.set(row.file, { meta: JSON.parse(row.payload) as SessionMeta, size: row.size, mtimeMs: row.mtimeMs })
        } catch {
          // 单行 payload 读坏 ⇒ 只丢这一行（其余照用；下次 fold 会把它写回来）
        }
      }
    } catch {
      缓存.clear() // 边界错误（库属于别的应用）⇒ 当没有索引；下面照样 fold 出正确结果
    }
  }
  const 待写回: { file: string; size: number; mtimeMs: number; payload: string }[] = []
  const metas = await Promise.all(files.map(async (name): Promise<SessionMeta | undefined> => {
    const path = join(sessionsDir, name)
    let lastActiveMs = 0
    let size = 0
    try {
      const st = await stat(path)
      lastActiveMs = st.mtimeMs
      size = st.size
    } catch {
      return undefined // stat 竞态（文件消失）——跳过
    }
    const 命中 = 缓存.get(name)
    if (命中 !== undefined && 命中.size === size && 命中.mtimeMs === lastActiveMs) {
      return { ...命中.meta, file: name, lastActiveMs } // mtime 现取（就是它当键用的那个值）
    }
    try {
      // 只读：走 replayFile——末行残行只**报**不**修**（此前 EventLog.restore 会截断 + 写修复账；spec/session-replay.md 决策 3）。
      const { events, state, truncated, ignored } = await replayFile(path)
      const last = state.messages[state.messages.length - 1]
      const meta: SessionMeta = {
        file: name,
        sessionId: state.sessionId,
        events: events.length,
        lastActiveMs,
        lastMessage: summarize(last),
        title: sessionTitleOf(state, events), // 同服务端口径：用户名字优先，否则首条用户消息派生
        archived: state.archived,
        ...(state.forkedFrom !== undefined ? { forkedFrom: state.forkedFrom } : {}), ...(truncated !== undefined ? { truncated: true } : {}), ...(ignored.length > 0 ? { ignored } : {}),
      }
      待写回.push({ file: name, size, mtimeMs: lastActiveMs, payload: JSON.stringify(meta) })
      return meta
    } catch {
      return { file: name, events: 0, lastActiveMs, corrupt: true } // 损坏标注，不炸整表
    }
  }))
  if (index !== undefined) {
    await index.writeSessionMeta(待写回, files)
    index.close()
  }
  return metas
    .filter((m): m is SessionMeta => m !== undefined)
    .filter((m) => opts.includeArchived === true || !m.archived) // 缺省排除归档（决策 4）
    .sort((a, b) => b.lastActiveMs - a.lastActiveMs)
}

/** 截断到 maxLen（字符串，中文按字）。 */
export function truncate(text: string, maxLen: number): string {
  return text.length <= maxLen ? text : `${text.slice(0, maxLen)}…`
}

/** 打印会话列表（薄壳；纯逻辑在 listSessions）。 */
export async function printSessions(promise: Promise<SessionMeta[]>): Promise<void> {
  const metas = await promise
  if (metas.length === 0) {
    process.stdout.write('无历史会话（.daluo/sessions 空）。用 daluo run 或 daluo chat 开始第一个会话。\n')
    return
  }
  for (const m of metas) {
    const when = new Date(m.lastActiveMs).toISOString().replace('T', ' ').slice(0, 16)
    const id = m.sessionId ?? '-'
    // 有 title 优先显示 title（决策 4：列表的首要标识是人起的名字，文件名仍在前供 --resume 复制）
    const title = m.title ? `「${truncate(m.title, 40)}」  ` : ''
    const summary = m.lastMessage ? `  「${truncate(m.lastMessage, 60)}」` : ''
    const corrupt = m.corrupt ? '  [corrupt]' : ''
    const torn = m.truncated ? '  [torn-tail]' : ''
    // 被跳过的「本版本不认识的」事件（`G1-04` 自审 L5）：跳过是对的，但列表必须让使用者看见「这份日志比代码新」。
    // 标记文案由 `formatIgnored` 单点定义（`daluo usage` 与这里**同一份**表达式）。
    const ignored = m.ignored !== undefined ? formatIgnored(m.ignored) : ''
    process.stdout.write(`${m.file}  ${title}${id}  ${m.events} 事件  ${when}${summary}${corrupt}${torn}${ignored}\n`)
  }
  // 续跑指引（G5）：直接给出可复制的命令——`--resume` 可直接吃 basename（resolveResumeTarget 补前缀）
  const latest = metas.find((m) => !m.corrupt)
  process.stdout.write(
    `\n续跑：daluo chat --resume ${latest ? latest.file : '<会话文件>'}\n`,
  )
}

/**
 * `SessionMeta` 的补充分片（TS 接口声明合并，`G3-38`）。
 *
 * **为什么追加在文件末尾**：本文件被多处按 `file:line` 引用（`ls.ts:12-33` 的 `SessionMeta` 面、
 * `ls.ts:49/51/55/69/78` 的既成行号…）⇒ 在文件**中部**插入的任何一行都会让那些引用**静默指错**。
 * 接口合并让新字段只长在文件尾部，引用行号**一字不动**。
 *
 * `truncated`：末行物理残行被忽略（`replayFile` 的 `truncated`）。残行**不是损坏**
 * （可恢复、事件照常列出），但**必须让使用者知道**（列表标 `[torn-tail]`）——
 * 否则摘要/用量在残行上静默算漏（`spec/corruption-policy.md` 决策 3）。
 */
export interface SessionMeta {
  truncated?: boolean
  /**
   * 被跳过的「本版本不认识、但自己声明了 `ignorable: true`」的事件（`G1-04` 自审 L5）。
   * 跳过是**正确**行为（不 fail loud），但「这份日志比代码新」必须在列表上看得见——否则
   * 事件数与摘要会静默少算，而使用者会以为那就是全部。
   */
  ignored?: readonly IgnoredEventInfo[]
}
