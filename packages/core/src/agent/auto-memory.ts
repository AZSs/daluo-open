/**
 * 自动记忆提取（对齐 claudecode extractMemories + sirius auto_memory）：turn-end 单次 LLM 提取四类记忆。
 * 复用 run 的 llm（非 forked agent）；输入「会话文本 + 提取判据 + 现有记忆（防重复）」，输出结构化记忆 JSON。
 * LLM 失败/解析失败 → 返回 []（调用方静默，不阻断主循环）。
 */
import { z } from 'zod'

import type { LlmClient, LlmUsage } from '../llm/client.ts'
import { parseStructured } from '../llm/structured.ts'
import type { SessionMessage } from '../session/fold.ts'
import type { EventLog } from '../session/event-log.ts'
import type { MemoryFact, MemoryType } from '../memory/memory.ts'
import { MEMORY_TYPES } from '../memory/memory.ts'

export interface ExtractedMemory {
  key: string
  content: string
  memoryType: MemoryType
  confidence: number
  /** LLM 的裁决意见（G4-01；缺省 admit）——**过闸与否由 `applyEssenceGate` 决定**，这里只是它的输入。 */
  action: 'admit' | 'reject' | 'supersede'
  transferableTo?: readonly string[]
  supersedesKey?: string
  reason?: string
}

/**
 * 一次提取的完整产出：记忆 + **这次调用自己的账**（`P1-39` 步一）。
 *
 * 为什么不是直接返回 `ExtractedMemory[]`：那样调用方拿不到 usage，而它正是本条要修的东西
 * （旁路调用的成本不可观测）。把账**与产物绑在同一个返回值**上，调用方就无法「忘了记」。
 */
export interface ExtractOutcome {
  memories: ExtractedMemory[]
  /** provider 未回 ⇒ 不写（「没拿到」与「用了 0」是两回事）。 */
  usage?: LlmUsage
  /** 这次提取实际用的模型（可以是独立的 `autoExtract.llm`）。 */
  model?: string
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
    '只输出 JSON 数组（无 markdown 代码块），每项：',
    '{"key":"语义键","content":"正文","memoryType":"user|feedback|project|reference","confidence":0-1,',
    ' "action":"admit|reject|supersede","transferableTo":["这条知识还能用在哪些别的任务/文件"],',
    ' "supersedesKey":"（仅 supersede）被取代的既有 key","reason":"（仅 reject/supersede）一句话理由"}。',
    '**action=admit 必须给出非空 transferableTo**：答不出「可迁移到哪」的（事件性描述、这次改了什么、',
    '拍脑袋的总结）请直接 action=reject 并写 reason——闸会把没有 transferableTo 的 admit 降级为拒绝。',
    '与既有条目冲突时用 action=supersede + supersedesKey（不要另起一个 key 并排写）。没有值得记住的就输出 []。',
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
  // 准入闸要的裁决字段（G4-01）：坏值逐项兜底（`.catch`）而不是一票否决整条——
  // 缺 `action` 按 `admit` 处理（宁可交给结构性硬闸判，也不在这里静默丢）。
  action: z.enum(['admit', 'reject', 'supersede']).catch('admit').optional(),
  transferableTo: z.array(z.string()).catch([]).optional(),
  supersedesKey: z.string().optional(),
  reason: z.string().optional(),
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
      action: 项.data.action ?? 'admit',
      ...(项.data.transferableTo !== undefined ? { transferableTo: 项.data.transferableTo } : {}),
      ...(项.data.supersedesKey !== undefined ? { supersedesKey: 项.data.supersedesKey } : {}),
      ...(项.data.reason !== undefined ? { reason: 项.data.reason } : {}),
    })
  }
  return out.slice(0, 4)
}

/**
 * 从会话提取记忆（LLM 失败 → 抛错，由调用方静默捕获）。
 *
 * `signal`：**用户中断必须能停掉这一次调用**（2026-09-16 真跑查实）——它此前不接 signal，
 * 于是「停止」之后还会再跑一次完整的 LLM 调用（既花 token，又把页面/终端吊在"运行中"）。
 *
 * **返回 usage/model**（`P1-39` 步一，2026-10-21）：这次提取是一次**旁路 LLM 调用**，
 * 它的 token 账此前不存在于任何日志里 ⇒ `daluo usage` 系统性少算它。同族的 `verify/verdict`
 * 早就带 `usage`，这里补齐。**结构上它必然 0 命中主前缀缓存**：请求是
 * `[{role:'user', content: 拍平的整个会话}]` 一条拼好的 prompt，与主请求的消息序列不同前缀
 * —— 所以这笔账尤其需要可见（复用暖前缀是下一步，得先有账才知道值不值）。
 */
export async function extractMemories(input: {
  llm: LlmClient
  messages: readonly SessionMessage[]
  existingFacts: readonly MemoryFact[]
  signal?: AbortSignal
}): Promise<ExtractOutcome> {
  const prompt = buildExtractPrompt(input.messages, input.existingFacts)
  // 调用级要结构化（`spec/llm-transport.md` 演进「response_format 开关」）：这次产物本来就只要那个
  // JSON 数组。发不发由配置的 `responseFormatMode` 定（`off` 压过这里）；prompt 里写着「输出 JSON 数组」
  // ⇒ 上游「必须含 json 字样」的前置天然满足。
  const res = await input.llm.complete([{ role: 'user', content: prompt }], {
    ...(input.signal ? { signal: input.signal } : {}),
    responseFormat: 'json_object',
  })
  return {
    memories: parseExtracted(res.content),
    ...(res.usage === undefined ? {} : { usage: res.usage }),
    ...(typeof input.llm.model === 'string' && input.llm.model !== '' ? { model: input.llm.model } : {}),
  }
}

/**
 * 提取失败**留痕**（评审 P2「自动提取失败默认不可见」）：落一条只有诊断意义的 `memory/extract`。
 *
 * 为什么不能继续空 catch：`extractMemories` 抛错（网络/HTTP/超时/中断）与「解析失败」
 * （`failedClosed`）是两种失败，而二者与「这一轮确实没值得记的」在日志里**长得一样**——
 * 事后复盘答不出「这次为什么一条都没记住」。
 *
 * 为什么自己吞错：自动提取是**旁路增强**，它连审计都落不下去（磁盘满/只读）时也不该把主循环拉下水。
 * 抽到这里而不是写在 runner 的 catch 里：runner 有 800 行预算的棘轮（治本优先于入账）。
 */
export async function recordExtractFailure(log: EventLog, sessionId: string, error: unknown): Promise<void> {
  try {
    await log.append({
      sessionId,
      seq: log.nextSeq(),
      ts: new Date().toISOString(),
      type: 'memory/extract',
      ignorable: true,
      admitted: [],
      rejected: [],
      error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    })
  } catch {
    // 审计也失败了：不阻断 run（旁路增强不能把主循环拉下水）。
  }
}
