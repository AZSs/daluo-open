import type { EventLog } from './event-log.ts'
import { foldToLlmMessages } from '../agent/to-llm.ts'
import type { ChatMessage } from '../llm/client.ts'

/**
 * 会话压缩摘要**尾部指令**（spec/compaction.md 演进 + spec/llm-transport.md 缓存节）。
 *
 * **为什么是「尾部一条指令」而不是「另拼一份摘要 prompt」**：摘要的输入是**整份会话历史**——
 * 它是整个会话里最贵的一段，而压缩恰恰在上下文最长时触发。上游 dsh 的做法是**复用 provider 的
 * 暖前缀**（`compaction-basic/src/summarizer.ts`：把与主请求相同的消息再发一次，只在尾部追加一条
 * 指令）。旧写法（新 system + 把历史拍平成文本的新 user）**必然 0 命中**，等于在最贵的那一刻按全价
 * 再买一遍上下文。
 *
 * 本仓实测（exampleai → deepseek-v4-flash，见 TODO.md 缓存那节）：同前缀 + 尾部追加 ⇒ 命中 **67%**；
 * 工具循环的第二轮 ⇒ 命中 **98.6%**；而**前缀中间改一个词** ⇒ 命中 **0**。
 *
 * **调用方必须照传与主请求相同的 `tools`**：工具 schema 在 token 流的前部，一旦不同就从那里起全部失效
 * （靠本指令约束模型不要调用工具）；万一模型仍发起调用 ⇒ 拿不到正文 ⇒ 回落 `ruleSummary`
 * （见 `compactSession`，摘要永远不会成为会话的新故障点）。
 */
export const SUMMARY_INSTRUCTION = [
  '以上是本次会话的完整记录（含工具调用与结果）。现在把它压缩成一份结构化摘要。',
  '**只输出摘要正文**：不要调用任何工具，不要写分析草稿，不要加开场白或结尾客套。',
  '逐项保留下列要素（缺哪项就写「（无）」，不要编造）：',
  '1. 首要请求/目标（Primary Request）',
  '2. 关键技术概念（Key Technical Concepts）',
  '3. 涉及文件 + 关键代码段（Files and Code Sections，尽量 verbatim）',
  '4. 错误与修正（Errors and Fixes，尤其用户纠正过的方法）',
  '5. 问题解决过程要点（Problem Solving）',
  '6. 全部用户消息（All User Messages，逐条列全，防意图漂移——不含工具结果）',
  '7. 待办任务（Pending Tasks）',
  '8. 当前进行中工作（Current Work）',
  '9. 可选的下一步（Optional Next Step，尽量贴近最近原话）',
  '拿不准的细节宁可略去，也不要编造。',
].join('\n')

/** 从 LLM 返回的 content 提取摘要正文（剥掉可能的 analysis/草稿围栏，仅取最终正文）。 */
export function extractSummary(raw: string): string {
  const trimmed = raw.trim()
  // 对齐上游：剥掉 <analysis>…</analysis> 草稿块，只留最终正文
  return trimmed.replace(/<analysis>[\s\S]*?<\/analysis>/gi, '').trim()
}

/**
 * 从**日志**装配一次摘要请求（`/compact` 这类「不在请求路径里」的调用方用）。
 *
 * **与 `request-step.ts` 那条路的关系**：那里拿的是**正要发出去**的 `chatMessages`——含本轮刚注入的
 * 动态 context 块、工具结果图、`reasoning_content` 这些**只活在内存里**的东西，所以它的暖前缀复用最完整。
 * 这里只能拿日志里有的：最近一条 `prompt/system` 的正文（`spec/web-ui.md` 决策 49：那是「这一轮真发出去
 * 的那份」，不是按同样输入再算一遍的第二真相）+ fold 投影。**不带工具面**（`LlmToolDef` 在
 * `request-step` 里私有装配，日志里只有指纹）——少了它，这次请求的前缀缓存命中率低一截，
 * 但**摘要正文读的是历史，不受影响**。日志里没有 `prompt/system`（外部导入的会话）就不带 system 那一行：
 * **不编一份出来**。
 */
export function summaryRequestMessages(log: EventLog): ChatMessage[] {
  const 系统 = 最近系统提示(log)
  return [
    ...(系统 === undefined ? [] : [{ role: 'system' as const, content: 系统 }]),
    ...foldToLlmMessages(log.state),
    { role: 'user' as const, content: SUMMARY_INSTRUCTION },
  ]
}

/** 摘要请求的剩余窗口**安全余量**（token）：max_tokens 之外的协议/账号开销。 */
export const SUMMARY_WINDOW_SAFETY_TOKENS = 1_024

/** 剩余窗口**窄于**它才夹紧 `max_tokens`（正常路径保持旧决策：不硬编码上限）。 */
export const SUMMARY_MAX_TOKENS_CLAMP_BELOW = 8_192

/**
 * 摘要请求该传多少 `max_tokens`（2026-10-31，上游 kimi `68a283894`）。
 *
 * 返回三态（口径见 `spec/compaction.md` 2026-10-31 演进节）：
 * - `undefined`：剩余充裕 ⇒ **不设上限**（旧决策：截断会把关键路径逼回 ruleSummary，正常路径不碰）；
 * - `number`：剩余窄于 8K ⇒ 夹紧到剩余（不夹紧 ⇒ provider 默认上限可能超剩余 ⇒ 400 ⇒ 静默降级）；
 * - `0`：剩余连一次像样的摘要（< 256 token）都放不下 ⇒ **别发**这次请求，直接走规则兜底。
 */
export function 摘要maxTokens(剩余窗口Tokens: number): number | undefined {
  if (!Number.isFinite(剩余窗口Tokens)) return undefined
  if (剩余窗口Tokens < 256) return 0
  if (剩余窗口Tokens < SUMMARY_MAX_TOKENS_CLAMP_BELOW) return Math.floor(剩余窗口Tokens)
  return undefined
}

/** 最近一条 `prompt/system` 的正文（只在内容变化时记 ⇒ 尾部那条就是当前在用的那份）。 */
function 最近系统提示(log: EventLog): string | undefined {
  const events = log.snapshot()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i]
    if (e !== undefined && e.type === 'prompt/system' && typeof e.content === 'string') return e.content
  }
  return undefined
}
