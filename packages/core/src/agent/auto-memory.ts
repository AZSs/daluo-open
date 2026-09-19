/**
 * 自动记忆提取（对齐 claudecode extractMemories + sirius auto_memory）：turn-end 单次 LLM 提取四类记忆。
 * 复用 run 的 llm（非 forked agent）；输入「会话文本 + 提取判据 + 现有记忆（防重复）」，输出结构化记忆 JSON。
 * LLM 失败/解析失败 → 返回 []（调用方静默，不阻断主循环）。
 */
import { z } from 'zod'

import type { LlmClient } from '../llm/client.ts'
import { parseStructured } from '../llm/structured.ts'
import type { SessionMessage } from '../session/fold.ts'
import type { MemoryFact, MemoryType } from '../memory/memory.ts'
import { MEMORY_TYPES } from '../memory/memory.ts'

export interface ExtractedMemory {
  key: string
  content: string
  memoryType: MemoryType
  confidence: number
}

/** 会话消息 → 文本（user/assistant 逐行）。 */
function messagesToText(messages: readonly SessionMessage[]): string {
  const lines: string[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      lines.push(`user: ${m.content}`)
    } else {
      const text = m.content
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('')
      if (text.trim()) lines.push(`assistant: ${text}`)
    }
  }
  return lines.join('\n')
}

/** 现有记忆 → 清单（防重复：key [type]: content）。 */
function factsToManifest(facts: readonly MemoryFact[]): string {
  if (facts.length === 0) return '（无）'
  return facts.map((f) => `- ${f.key} [${f.memoryType}]: ${f.content}`).join('\n')
}

/** 提取 prompt（对齐 claudecode：opener + 四类 + WHAT_NOT_TO_SAVE + 结构化输出）。 */
function buildExtractPrompt(messages: readonly SessionMessage[], existingFacts: readonly MemoryFact[]): string {
  return [
    '你是记忆提取器。分析下面最近的会话内容，提取值得长期保留的记忆（最多 4 条），输出 JSON 数组。',
    '',
    '## 会话内容',
    '```',
    messagesToText(messages),
    '```',
    '',
    '## 现有记忆（检查后更新而非重复新增）',
    '```',
    factsToManifest(existingFacts),
    '```',
    '',
    '## 记忆类型 memoryType',
    '- user：用户角色/偏好/背景/知识',
    '- feedback：用户给的指导（纠正或确认），正文带「规则 + Why 原因 + How to apply 何时生效」',
    '- project：进行中的工作/目标/决策（相对日期转绝对日期）',
    '- reference：外部资源指针（如「bug 在 Linear INGEST 跟踪」）',
    '',
    '## 不存（从代码/git/CLAUDE.md 可派生的）',
    '代码模式、架构、文件结构、git 历史、调试配方、已在 CLAUDE.md 的约定、临时任务细节。',
    '',
    '只输出 JSON 数组（无 markdown 代码块），每项：{"key":"语义键","content":"正文","memoryType":"user|feedback|project|reference","confidence":0-1}。没有值得记住的就输出 []。',
  ].join('\n')
}

/**
 * 单条记忆的 schema（R12）：**逐项**校验，坏项丢、好项留——这是本函数原有的语义
 * （注释原话「非法 memoryType 过滤（LLM 错）」），所以**不能**改用 `z.array(ITEM)`：
 * zod 的数组校验是一票否决，一项坏会导致整批记忆全丢（那是行为倒退）。
 *
 * `confidence` 用 `.catch(0.5)`：改前的写法是"越界就取 0.5"，`.catch` 恰好表达同一件事
 * （越界不丢这条，退回缺省）——比"越界即否决整项"更符合原意。
 */
const MEMORY_ITEM = z.object({
  key: z.string().trim().min(1),
  content: z.string().trim().min(1),
  memoryType: z.enum(MEMORY_TYPES).optional(),
  confidence: z.number().min(0).max(1).catch(0.5).optional(),
})

/**
 * 解析 LLM 输出为记忆列表（失败/非法 → []，**静默**——要不要吞掉是调用方的事，
 * 所以这里用不抛的 `parseStructured` 而不是 `completeStructured`）。
 * 围栏剥离走 `stripJsonFence`：**全仓唯一实现**（此前这里与 guardian 各写了一遍一字不差的两行）。
 */
function parseExtracted(text: string): ExtractedMemory[] {
  const 数组 = parseStructured(text, z.array(z.unknown()))
  if (!数组.ok) return []
  const out: ExtractedMemory[] = []
  for (const item of 数组.value) {
    const 项 = MEMORY_ITEM.safeParse(item)
    if (!项.success) continue // 坏项丢掉，好项照收
    out.push({
      key: 项.data.key,
      content: 项.data.content,
      memoryType: 项.data.memoryType ?? 'project',
      confidence: 项.data.confidence ?? 0.5,
    })
  }
  return out.slice(0, 4)
}

/**
 * 从会话提取记忆（LLM 失败 → 抛错，由调用方静默捕获）。
 *
 * `signal`：**用户中断必须能停掉这一次调用**（2026-09-16 真跑查实）——它此前不接 signal，
 * 于是「停止」之后还会再跑一次完整的 LLM 调用（既花 token，又把页面/终端吊在"运行中"）。
 */
export async function extractMemories(input: {
  llm: LlmClient
  messages: readonly SessionMessage[]
  existingFacts: readonly MemoryFact[]
  signal?: AbortSignal
}): Promise<ExtractedMemory[]> {
  const prompt = buildExtractPrompt(input.messages, input.existingFacts)
  const res = await input.llm.complete([{ role: 'user', content: prompt }], input.signal ? { signal: input.signal } : {})
  return parseExtracted(res.content)
}
