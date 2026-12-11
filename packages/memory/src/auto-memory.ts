import { appendEventLocked } from '@daluo/core/internal'
/**
 * 自动记忆提取（对齐 claudecode extractMemories + sirius auto_memory）：turn-end 单次 LLM 提取四类记忆。
 * 复用 run 的 llm（非 forked agent）；输入「会话文本 + 提取判据 + 现有记忆（防重复）」，输出结构化记忆 JSON。
 * LLM 失败/解析失败 → 返回 []（调用方静默，不阻断主循环）。
 */
import { z } from 'zod'

import type { LlmClient, LlmUsage } from '@daluo/core/internal'
import { parseStructured, splitQueryTerms } from '@daluo/core/internal'
import type { SessionMessage } from '@daluo/core/internal'
import type { EventLog } from '@daluo/core/internal'
import type { MemoryFact, MemoryType } from './memory.ts'
import { MEMORY_TYPES } from './memory.ts'
import { buildEvidencePack, renderEvidencePack, verifyEvidence, type EvidenceItem, type EvidenceRef, type ToolEvidenceInput } from './evidence.ts'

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
  /**
   * **适用条件**（`P0-7`）：这条经验在什么条件下成立/该被想起。结构性必填（`essence-gate` 会拒空）。
   */
  condition?: string
  /** **证据引用**（`P0-7`）：`{id, quote}`，quote 必须逐字来自本场证据包（`evidence.ts` 机器校验）。 */
  evidence?: readonly EvidenceRef[]
}

/**
 * 一次提取的完整产出：记忆 + **这次调用自己的账**（`P1-39` 步一）。
 *
 * 为什么不是直接返回 `ExtractedMemory[]`：那样调用方拿不到 usage，而它正是本条要修的东西
 * （旁路调用的成本不可观测）。把账**与产物绑在同一个返回值**上，调用方就无法「忘了记」。
 */
/**
 * 一次提取的**输出形态**——决定 `memory/extract` 里写 `emptyResult` 还是 `failedClosed`。
 *
 * **为什么要分**（2026-10-23 真日志取证）：`[]` 是**三种不同事实的同一个值**——
 * ①模型合法地答了空数组（prompt 明写「没有值得记住的就输出 []」）；②解析不出来；
 * ③数组非空但每一项都不合 schema。写侧此前把任何 `[]` 都记成 `failedClosed`，
 * 于是 85 份真日志的 74 次提取里 17 次（23%）背着「fail-closed」——而拿真端点探了 14 次，
 * **0 次解析失败**（8 次空数组 / 6 次有产出）。诊断字段报了个不存在的问题，比没有还坏。
 */
export type ExtractShape = 'parsed' | 'empty' | 'unusable'

/**
 * 形状 → `memory/extract` 上的标志位（**写侧唯一映射**，`runner` 只负责把结果摊进事件）。
 *
 * 只有 `unusable` / `empty` 写标志位；`parsed`（有产出）与「判完都拒了」都不写——后者的证据是
 * `rejected` 非空，不需要再加一个标志。**同一件事不许有两种写法**：旧代码用「候选为空」这个值
 * 同时表达「模型说没什么好记」与「输出废了」，才让 17 次空数组背上了 fail-closed 的罪名。
 */
export function extractFlags(形状: ExtractShape): { failedClosed?: true; emptyResult?: true } {
  if (形状 === 'unusable') return { failedClosed: true }
  if (形状 === 'empty') return { emptyResult: true }
  return {}
}

export interface ExtractOutcome {
  memories: ExtractedMemory[]
  /** 这次输出是什么形态（`parsed` = 至少解析出 1 条可用候选；过没过闸是下一步的事）。 */
  形状: ExtractShape
  /** 提取器输出里**没有用户依据**、被就地摘掉的候选（见 `无用户依据`；调用方并进 `rejected` 留痕）。 */
  dropped?: { key: string; reason: string }[]
  /** provider 未回 ⇒ 不写（「没拿到」与「用了 0」是两回事）。 */
  usage?: LlmUsage
  /** 这次提取实际用的模型（可以是独立的 `autoExtract.llm`）。 */
  model?: string
}

/**
 * 会话消息 → 文本（user/assistant 逐行）。
 *
 * **动态上下文块不算「用户说过的话」**（`source === 'context'`）：`fold` 把 `context/injected`
 * （日期 + 技能清单 + 工作区状态，每轮上千字）投影成 `role: 'user'` 的消息。不过滤的话，
 * 提取器会把它当成用户发言去打标——「今天是 2026-11-11」「本机有 150 个技能」这类东西
 * 就会被当成值得长期保留的记忆候选送进闸。同一族缺陷在自动召回的 query 上已经踩过一次
 * （`spec/a4-memory.md` 演进 ③-b），那里是「召回读错了输入」，这里是「学习读错了输入」。
 *
 * **assistant 行带「不是依据」的标签**（2026-11-12）：助手的话留在输入里只作**上下文**
 * （这轮到底发生了什么），不能当记忆的依据。此前的形态下 `source:auto` 把模型自己的回答
 * 抽成了记忆（`release-verification-caveat`，`origin:{kind:'session', seq:7}`），下一轮又
 * 召回它、模型再复述——自我强化回路。结构性兜底在 `无用户依据`（提示词只是软的）。
 */
function messagesToText(messages: readonly SessionMessage[]): string {
  const lines: string[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      if (m.source === 'context') continue
      lines.push(`user: ${m.content}`)
    } else {
      const text = m.content
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('')
      if (text.trim()) lines.push(`assistant（助手自己说的，不是记忆依据）: ${text}`)
    }
  }
  return lines.join('\n')
}

/** 现有记忆 → 清单（防重复：key [type]: content）。 */
function factsToManifest(facts: readonly MemoryFact[]): string {
  if (facts.length === 0) return '（无）'
  return facts.map((f) => `- ${f.key} [${f.memoryType}]: ${f.content}`).join('\n')
}

/**
 * 提取 prompt（对齐 claudecode：opener + 四类 + WHAT_NOT_TO_SAVE + 结构化输出）。
 *
 * `P0-7` 起证据是**编号的**（`[u1]`/`[t1]`）：模型必须按 id + 逐字 quote 引用，写前由
 * `verifyEvidence` 机械核对（quote 必须是该条证据文本的连续子串）。助手的话仍只作上下文
 * ——它是自我强化回路的入口，不是依据。
 */
function buildExtractPrompt(
  messages: readonly SessionMessage[],
  existingFacts: readonly MemoryFact[],
  evidence: readonly EvidenceItem[],
): string {
  const 助手 = messages
    .filter((m) => m.role === 'assistant')
    .map((m) => (m.content as { type: string; text?: string }[]).filter((p) => p.type === 'text').map((p) => p.text ?? '').join(''))
    .filter((t) => t.trim() !== '')
    .map((t) => `assistant（只作上下文，不是记忆依据）: ${t}`)
    .join('\n')
  return [
    '你是记忆提取器。分析下面最近的会话内容，提取值得长期保留的记忆（最多 4 条），输出 JSON 数组。',
    '',
    '## 证据（可引用的**全部**依据；引用必须逐字来自对应条目）',
    '```',
    renderEvidencePack(evidence),
    '```',
    '',
    '**只有 `[uN]` 用户条目是用户说过的话**；`[tN]` 是工具输出（可作技术结论的依据）；',
    '助手自己的陈述/总结只能当上下文，**不能当记忆的依据**——只由助手的话支撑的候选请 action=reject。',
    '',
    '## 助手发言（上下文）',
    '```',
    助手 === '' ? '（无）' : 助手,
    '```',
    '',
    '## 证据引用规则（写前机器校验，引不对会被拒）',
    '- 每条 admit/supersede 必须给 `condition`（适用条件，非空）与 `evidence`（1–3 条 `{id, quote}`）。',
    '- `quote` 必须是该 id 证据文本的**连续子串**，8–240 字；不要改写、不要拼接两处。',
    '- user / feedback 类必须引到至少一条 `[uN]`（不能只靠工具输出替用户说话）。',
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
    '{"key":"语义键","content":"正文（做法/结论）","memoryType":"user|feedback|project|reference","confidence":0-1,',
    ' "condition":"适用条件（什么情况下这条成立/该被想起）",',
    ' "evidence":[{"id":"u1","quote":"逐字抄自该证据的关键句"}],',
    ' "action":"admit|reject|supersede","transferableTo":["这条知识还能用在哪些别的任务/文件"],',
    ' "supersedesKey":"（仅 supersede）被取代的既有 key","reason":"（仅 reject/supersede）一句话理由"}。',
    '**action=admit 必须给出非空 transferableTo**：答不出「可迁移到哪」的（事件性描述、这次改了什么、',
    '拍脑袋的总结）请直接 action=reject 并写 reason——闸会把没有 transferableTo 的 admit 降级为拒绝。',
    '与既有条目冲突时用 action=supersede + supersedesKey（不要另起一个 key 并排写）。没有值得记住的就输出 []。',
  ].join('\n')
}

/**
 * 候选**有没有用户依据**（纯函数）：正文的词元得在「用户真正说过的话」里出现过。
 *
 * 为什么需要这道**结构性**闸，而不是只靠 prompt 里一句「不要用助手的话」：提示词是软的，
 * 而这条回路的代价是**自我强化**——模型自己的推测被抽成记忆，下一轮自动召回它，模型于是
 * 把它当既有事实复述，再被抽一次。真实日志里已经这么长出来过一条
 * （`release-verification-caveat`，`source:auto`）。所以判据落在输出上：与用户发言
 * **零词汇重合**的候选，不论模型觉得多值得记，都拿不出「用户说过」的证据。
 *
 * 拆词元口径与召回打分同一份（`splitQueryTerms`：latin 词 ≥2 字母、CJK 整段 + 双字 bigram），
 * 不产单字 ⇒ 「的/了」这类虚词不会把闸混过去。
 */
export function 无用户依据(content: string, userText: string): boolean {
  const 用户 = userText.toLowerCase()
  if (用户.trim() === '') return true // 用户一句实质的话都没有 ⇒ 抽出来的都不算「用户的记忆」
  return !splitQueryTerms(content.toLowerCase()).some((t) => 用户.includes(t))
}

/** 只取用户真正说过的话（与 `messagesToText` 同一口径：排除动态上下文块）。 */
function userTextOf(messages: readonly SessionMessage[]): string {
  return messages
    .filter((m) => m.role === 'user' && m.source !== 'context')
    .map((m) => m.content)
    .join('\n')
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
  // `P0-7`：结构与引用字段（可选进 schema ⇒ 缺了走结构闸的**可读拒绝**，而不是在解析层静默丢掉）
  condition: z.string().trim().min(1).optional(),
  evidence: z.array(z.object({ id: z.string().trim().min(1), quote: z.string() })).optional(),
})

/**
 * 解析 LLM 输出为记忆列表 + **输出形态**（解析不出来不抛，返回 `unusable`——要不要吞掉是调用方的事，
 * 所以这里用不抛的 `parseStructured` 而不是 `completeStructured`）。
 * 围栏剥离走 `stripJsonFence`：**全仓唯一实现**（此前这里与 guardian 各写了一遍一字不差的两行）。
 */
function parseExtracted(text: string): { memories: ExtractedMemory[]; 形状: ExtractShape } {
  const 数组 = parseStructured(text, z.array(z.unknown()))
  if (!数组.ok) return { memories: [], 形状: 'unusable' }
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
      ...(项.data.condition !== undefined ? { condition: 项.data.condition } : {}),
      ...(项.data.evidence !== undefined ? { evidence: 项.data.evidence } : {}),
    })
  }
  // **空数组要分两种**（见 `ExtractShape`）：`[]` 是模型给的结论，`[{坏项}…]` 是输出废了。
  // 只看 `out.length === 0` 会把这两件事塌成一件——真日志里 17 次假警报就是这么来的。
  const 形状: ExtractShape = out.length > 0 ? 'parsed' : 数组.value.length === 0 ? 'empty' : 'unusable'
  return { memories: out.slice(0, 4), 形状 }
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
  /** 工具输出证据（`P0-7`）：边界从 fold 态取最近几条；直接调用方可不给（则只有用户原话证据）。 */
  toolResults?: readonly ToolEvidenceInput[]
  signal?: AbortSignal
}): Promise<ExtractOutcome> {
  const evidence = buildEvidencePack({
    messages: input.messages,
    ...(input.toolResults !== undefined ? { toolResults: input.toolResults } : {}),
  })
  const prompt = buildExtractPrompt(input.messages, input.existingFacts, evidence)
  // 调用级要结构化（`spec/llm-transport.md` 演进「response_format 开关」）：这次产物本来就只要那个
  // JSON 数组。发不发由配置的 `responseFormatMode` 定（`off` 压过这里）；prompt 里写着「输出 JSON 数组」
  // ⇒ 上游「必须含 json 字样」的前置天然满足。
  const res = await input.llm.complete([{ role: 'user', content: prompt }], {
    ...(input.signal ? { signal: input.signal } : {}),
    responseFormat: 'json_object',
  })
  const 解析 = parseExtracted(res.content)
  // **用户依据闸**（自我强化回路的兜底，见 `无用户依据`）：过不去的就地摘掉，但**留痕**
  // ——`dropped` 由调用方并进 `memory/extract` 的 `rejected`，「为什么没记住」事后要能答。
  const 用户说过 = userTextOf(input.messages)
  const dropped: { key: string; reason: string }[] = []
  const 有依据: ExtractedMemory[] = []
  for (const m of 解析.memories) {
    // `reject` 候选不必过证据校验（它本来就不入库），理由已由 LLM 给
    if (m.action === 'reject') {
      有依据.push(m)
      continue
    }
    if (无用户依据(m.content, 用户说过)) {
      dropped.push({ key: m.key, reason: '用户没说过（只由助手自己的话支撑，记下来会变成自我复述）' })
      continue
    }
    /**
     * **引用校验**（`P0-7`）：`quote` 必须是证据原文的连续子串——这是「凭什么记」的机器判据。
     * 不合格的候选**就地摘掉并留痕**（`dropped` 并进 `memory/extract.rejected`），不静默入库。
     */
    if (m.condition === undefined || m.condition.trim() === '') {
      dropped.push({ key: m.key, reason: '证据引用不通过：缺「适用条件」（condition）——说不清何时成立的不是知识' })
      continue
    }
    const 引用问题 = verifyEvidence(m.evidence, evidence, m.memoryType)
    if (引用问题 !== undefined) {
      dropped.push({ key: m.key, reason: `证据引用不通过：${引用问题}` })
      continue
    }
    有依据.push(m)
  }
  return {
    memories: 有依据,
    形状: 解析.形状,
    ...(dropped.length > 0 ? { dropped } : {}),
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
    await appendEventLocked(log, {
      sessionId,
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
