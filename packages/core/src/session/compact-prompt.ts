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
