/**
 * daluo ls（spec/b1-cli.md）：会话列表——列 .daluo/sessions/*.jsonl 的历史会话。
 * listSessions 是纯函数（收 sessionsDir 参数，不碰 cwd/exit）：摘要经 EventLog.restore fold 态取
 * （真用核心，非空壳重造解析）；单会话损坏（restore throw）标 corrupt 不中断整表。
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { EventLog, isTextPart, sessionTitleOf } from '@daluo/core'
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
 * 列会话：遍历 sessionsDir 下 *.jsonl，restore 取 fold 态；按 lastActive desc。损坏单会话不中断。
 *
 * 归档语义（spec/session-lifecycle.md 决策 4）：**缺省排除 `archived: true`** 的会话
 * （旧会话不再永远混在列表里）；`includeArchived` 显式取回（`daluo ls --archived`）。
 * 损坏会话拿不到投影 → 无从判断归档，维持现状列出（不因新增字段改变容错行为）。
 */
export async function listSessions(
  sessionsDir: string,
  opts: { includeArchived?: boolean } = {},
): Promise<SessionMeta[]> {
  let files: string[]
  try {
    files = (await readdir(sessionsDir)).filter((f) => f.endsWith('.jsonl'))
  } catch {
    return [] // sessions 目录不存在 → 无会话
  }
  const metas = await Promise.all(files.map(async (name): Promise<SessionMeta | undefined> => {
    const path = join(sessionsDir, name)
    let lastActiveMs = 0
    try {
      lastActiveMs = (await stat(path)).mtimeMs
    } catch {
      return undefined // stat 竞态（文件消失）——跳过
    }
    try {
      // 崩溃残行（G3）：容忍末行截断——会话仍可列出/续跑，不因写一半而整条标 corrupt。
      const log = await EventLog.restore(path, { onTruncated: () => undefined })
      const last = log.state.messages[log.state.messages.length - 1]
      return {
        file: name,
        sessionId: log.state.sessionId,
        events: log.snapshot().length,
        lastActiveMs,
        lastMessage: summarize(last),
        title: sessionTitleOf(log.state, log.snapshot()), // 同服务端口径：用户名字优先，否则首条用户消息派生
        archived: log.state.archived,
        ...(log.state.forkedFrom !== undefined ? { forkedFrom: log.state.forkedFrom } : {}),
      }
    } catch {
      return { file: name, events: 0, lastActiveMs, corrupt: true } // 损坏标注，不炸整表
    }
  }))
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
    process.stdout.write(`${m.file}  ${title}${id}  ${m.events} 事件  ${when}${summary}${corrupt}\n`)
  }
  // 续跑指引（G5）：直接给出可复制的命令——`--resume` 可直接吃 basename（resolveResumeTarget 补前缀）
  const latest = metas.find((m) => !m.corrupt)
  process.stdout.write(
    `\n续跑：daluo chat --resume ${latest ? latest.file : '<会话文件>'}\n`,
  )
}
