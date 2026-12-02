/**
 * 输入区的 API（模块 15）：`@` 引用候选 + 输入队列。
 *
 * - `@` 候选（`GET /refs?query=`）：服务端真遍历工作区；候选只带路径，`@path` 是留在提示词里的提及
 *   （`spec/file-reference.md`），不塞文件内容。
 * - 输入队列（`GET/POST /queue`）：队列是日志里的事实（`spec/input-queue.md`），
 *   `pending = queued − removed − delivered`；页面只渲染 fold 投影，不维护影子队列。
 */
import { JSON_POST, 请求 } from './apiHttp.ts'
import type { ThreadInboxData } from './api.ts'

/**
 * `@` 引用候选（`GET /refs?query=`，服务端真遍历工作区、20 条上限、50k 截断如实报）。
 * 候选只带路径：`@path` 是留在提示词里的提及，不塞文件内容（`spec/file-reference.md`）。
 */
export interface RefCandidate {
  readonly path: string
  readonly kind: 'file' | 'directory'
}

export interface RefCandidates {
  readonly candidates: readonly RefCandidate[]
  readonly truncated: boolean
}

export function fetchRefs(query: string): Promise<RefCandidates> {
  return 请求<RefCandidates>(`/refs?query=${encodeURIComponent(query)}`)
}

/**
 * 可斜杠触发的技能（`GET /skills`，`spec/builtin-skills.md` §2）：只回名字与一行描述——
 * 菜单是补全，不是能力面；正文按需由模型加载。
 */
export interface SkillMenuItem {
  readonly name: string
  readonly description: string
}

export function fetchSkills(): Promise<{ skills: readonly SkillMenuItem[] }> {
  return 请求<{ skills: readonly SkillMenuItem[] }>('/skills')
}

/**
 * 输入队列（`GET/POST /queue`，`spec/input-queue.md`）。队列是**日志里的事实**：
 * `pending = queued − removed − delivered`，读的是 fold 态；页面不维护影子队列。
 */
export interface QueueReply {
  readonly id?: string
  readonly op?: string
  readonly pending: readonly ThreadInboxData[]
}

/** `op:'add'`：入队（缺省 `queued` = 这一轮跑完当新一回合输入）。 */
export function enqueueInput(session: string, content: string, placement?: 'queued' | 'steering'): Promise<QueueReply> {
  return 请求<QueueReply>('/queue', JSON_POST({ session, op: 'add', content, ...(placement === undefined ? {} : { placement }) }))
}

/** `op:'edit'`：改还没投递的那条（已投递/已移除 → 服务端 400 原话）。 */
export function editQueued(session: string, id: string, content: string): Promise<QueueReply> {
  return 请求<QueueReply>('/queue', JSON_POST({ session, op: 'edit', id, content }))
}

/** `op:'remove'`：移出队列（不删历史，只标记不再待发）。 */
export function removeQueued(session: string, id: string): Promise<QueueReply> {
  return 请求<QueueReply>('/queue', JSON_POST({ session, op: 'remove', id }))
}

/** `op:'steer'`：改档（`steering` = 下一轮 request 前插进去 / `queued` = 这一轮跑完再当输入）。 */
export function steerQueued(session: string, id: string, placement: 'queued' | 'steering'): Promise<QueueReply> {
  return 请求<QueueReply>('/queue', JSON_POST({ session, op: 'steer', id, placement }))
}

