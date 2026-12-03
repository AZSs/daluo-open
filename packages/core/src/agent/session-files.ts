/**
 * 会话归属文件（spec/web-git.md 演进节）：**这件工具只许动「本会话自己写出来的文件」**。
 *
 * 为什么需要它（三家实读，见 TODO.md）：
 * - Tianshu 的 `git` 工具 commit 只暂存**会话归属**的文件（`ownedFiles`/`sessionModifiedFiles`），
 *   没有归属且无已暂存就拒——**这是它们的授权所在**（不是弹窗、也不是提示词自律）；
 * - codex 没有界面写按钮，提交靠模型跑 shell + 系统提示软规则（「Do not `git commit` … unless
 *   explicitly requested」）+ 通用审批门；
 * - dsh 的变更面是纯只读，模型侧连 git 工具都没有。
 * 我们跟 Tianshu 那一档：**授权做成结构性的**（不能把用户手改的文件、或别的会话的改动顺手带进提交）。
 *
 * **为什么不另立一份状态**：改动的真相在**会话事件日志**里（成功的 write/edit/multiedit 调用），
 * 从事件推导 ⇒ 重放/续跑一致，不引入会漂移的第二份记录（本仓老规矩）。
 * **为什么不是 per-run 的 `fileState`**：那样「写完这一轮必须同一轮提交」——正常用法是写几轮再提交，
 * 按 run 收窄会逼模型把改动挤成一坨。
 */
import type { SessionEvent } from '../session/event/schema.ts'
import { EDIT, MULTIEDIT, WRITE_FILE, 规范工具名 } from './tools/names.ts'

/** 只读入参（只读我们关心的字段）：判据可以喂**真事件形状**（`SessionEvent` 解析过的对象）。 */
export type SessionEventLike = SessionEvent | { type?: string; content?: unknown; toolCallId?: string; output?: unknown }

/**
 * 会产生文件写入的工具名（与 file-gate 的 write 语义一致）。
 * **名字取自 `names.ts`**（工具名单一来源的结构门拦过我一次：这里起初写的是字面量）。
 */
export const MUTATING_TOOLS: ReadonlySet<string> = new Set([WRITE_FILE, EDIT, MULTIEDIT])

/** 事件里我们读得到的字段（结构化最小面，便于判据直接喂真形状）。 */
interface ToolCallPart {
  type?: string
  toolCallId?: string
  toolName?: string
  input?: unknown
}

/** 结果事件里「失败」的形状（dispatch 的 finish 把错误包成 `{error}`；工具自报 error 也走这条）。 */
function isFailure(output: unknown): boolean {
  return output !== null && typeof output === 'object' && 'error' in (output as Record<string, unknown>)
}

/** 从一次工具调用的入参里取它写的路径（write/edit 是 `path`；multiedit 是 `edits[].path`）。 */
function pathsOfInput(toolName: string, input: unknown): string[] {
  if (input === null || typeof input !== 'object') return []
  const rec = input as Record<string, unknown>
  if (toolName === MULTIEDIT) {
    const edits = Array.isArray(rec.edits) ? rec.edits : []
    return edits
      .map((e) => (e !== null && typeof e === 'object' ? (e as Record<string, unknown>).path : undefined))
      .filter((p): p is string => typeof p === 'string' && p !== '')
  }
  const path = rec.path
  return typeof path === 'string' && path !== '' ? [path] : []
}

/**
 * **本会话写过的文件**（纯函数，喂真事件形状给判据）。
 *
 * 只认**成功**的写类调用：日志里失败的调用（路径被拒/沙箱拒/工具报错）不算归属——
 * 否则模型「试了一下没写成」的文件也会被允许提交。
 */
export function sessionWrittenPaths(events: readonly SessionEventLike[]): string[] {
  /** toolCallId → 该次调用的输出（用于判成没成）。 */
  const outputs = new Map<string, unknown>()
  for (const event of events) {
    const e = event as { type?: string; toolCallId?: string; output?: unknown }
    if (e.type === 'tool/result' && typeof e.toolCallId === 'string') outputs.set(e.toolCallId, e.output)
  }
  const paths = new Set<string>()
  for (const event of events) {
    const e = event as { type?: string; content?: unknown }
    if (e.type !== 'message/assistant' || !Array.isArray(e.content)) continue
    for (const part of e.content as ToolCallPart[]) {
      if (part.type !== 'tool-call' || typeof part.toolName !== 'string' || typeof part.toolCallId !== 'string') continue
      if (!MUTATING_TOOLS.has(规范工具名(part.toolName))) continue
      const output = outputs.get(part.toolCallId)
      if (output === undefined || isFailure(output)) continue // 没结果（在飞/被打断）或失败 ⇒ 不算
      for (const p of pathsOfInput(part.toolName, part.input)) paths.add(p)
    }
  }
  return [...paths].sort()
}
