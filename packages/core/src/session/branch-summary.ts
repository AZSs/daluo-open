/**
 * 分支摘要（spec: spec/session-tree.md 决策 2）——**确定性**渲染「被放弃路径」的文本。
 *
 * 「回退不是删除」（H#29）：从 seq N 分叉后，源在 N 之后走的那段是**另一条路**；没有它，
 * 新分支不知道「之前探索过什么」。本模块把那段渲染成人可读的文本，作为 `forkSession` 的
 * `branchSummary` 入参注入新会话（详见 `session/lifecycle.ts`）。
 *
 * **为什么是确定性渲染而不是在这里调 LLM**：① 上游 pi 本来就把「生成」与「树/分支原语」分开
 * （`branch-summarization.ts:219` 的 `generateBranchSummary` 是另一个组件，`branchWithSummary`
 * 只收摘要字符串）；② LLM 摘要要接线凭证/模型/预算三样，属另一个组件（spec Out of Scope）；
 * ③ 确定性 ⇒ 可重放、可测。
 */
import type { SessionEvent } from './event/schema.ts'

/** 文本上限（字符）。超了保留**末尾**（最近发生的最相关），并**如实标注**省略了多少。 */
export const BRANCH_SUMMARY_MAX_CHARS = 2000

/** 压空白（换行折叠成空格、去首尾）——摘要是一段话，不必保留原始换行。 */
function collapse(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

/**
 * 渲染源日志 `[atSeq+1 .. 末条]`（**被放弃路径**）为可读文本。没有可放弃内容 ⇒ `''`
 * （调用方据此**不注入**——`atSeq` 已是源末条时不该硬安一条空摘要）。
 *
 * 只收「这段路上发生过什么」：`message/user` 原句、`message/assistant` 的 **text 块**、
 * 以及**工具名**（`tool/result` 与 `assistant/delta` 之类不收——那是过程态/产物，不是探索本身）。
 */
export function branchSummaryText(events: readonly SessionEvent[], atSeq: number): string {
  const lines: string[] = []
  for (const event of events) {
    if (event.seq <= atSeq) continue
    switch (event.type) {
      case 'message/user': {
        const text = collapse(event.content)
        if (text !== '') lines.push(`用户：${text}`)
        break
      }
      case 'message/assistant': {
        for (const part of event.content) {
          if (part.type === 'text') {
            const text = collapse(part.text)
            if (text !== '') lines.push(`助手：${text}`)
          } else if (part.type === 'tool-call') {
            lines.push(`调用工具：${part.toolName}`)
          }
        }
        break
      }
      default:
        break // 其余事件不吃（reasoning 是思维链、tool/result 是产物、元数据是状态位）
    }
  }
  const text = lines.join('\n')
  if (text.length <= BRANCH_SUMMARY_MAX_CHARS) return text
  const omitted = text.length - BRANCH_SUMMARY_MAX_CHARS
  return `…（省略被放弃路径的前 ${omitted} 字符）\n${text.slice(-BRANCH_SUMMARY_MAX_CHARS)}`
}
