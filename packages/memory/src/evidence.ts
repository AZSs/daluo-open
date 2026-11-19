/**
 * **证据包 + 引用校验**（`P0-7`，spec/a4-memory.md 演进「证据结构」）。
 *
 * 问题：自动沉淀把 LLM 的产出直接写进长期记忆——「适用条件」与「凭什么」都只活在 prompt 里，
 * 写进去的是一段自由文本。模型可以把自己的推测写成看似有据的结论，事后无从核。若存的做法是：
 * 每条经验必须给「适用条件 / 做法 / 证据」，且 **quote 必须是证据原文的连续子串**（可机械核）。
 *
 * 本模块把这句话落成三件事：
 * 1. `buildEvidencePack`：把**能当依据的东西**编号（`[u1]` 用户原话、`[t1]` 工具输出）——动态上下文块
 *    （`source:'context'`，日期/技能清单）**不算**证据（系统注入的，不是用户说的）；助手的话也不算
 *    （自我强化回路的教训，见 `auto-memory.ts` 的 `无用户依据`）。
 * 2. `verifyEvidence`：候选的每条 `{id, quote}` 必须 ①id 在包里 ②quote 是该条证据文本的**连续子串**
 *    ③长度在 `QUOTE_MIN..QUOTE_MAX`（太短等于没引、太长等于整段抄）④用户/反馈类必须引到用户原话。
 * 3. 纯函数：判据可直接喂真形状跑，不依赖 LLM。
 *
 * **边界（如实记）**：证据目前只有「用户原话 + 工具输出」两类；**文件版本哈希**（引用源码时绑定
 * 具体版本）不在本片——等真出现「记忆引用了源码、而源码已改」的现场再做（触发条件写进 spec）。
 */
import type { SessionMessage } from '@daluo/core/internal'

/** 一条证据（`id` 进 prompt 与候选引用；`text` 是**唯一的引用范围**）。 */
export interface EvidenceItem {
  id: string
  kind: 'user' | 'tool'
  /** 展示名（工具输出带工具名；用户原话不带）。 */
  label: string
  text: string
}

/** 候选里的一条引用（`quote` 必须是 `items` 中该 id 的 `text` 的连续子串）。 */
export interface EvidenceRef {
  id: string
  quote: string
}

/** 引用长度的下限/上限（字符）：低于下限等于没引，高于上限等于整段抄。 */
export const QUOTE_MIN_CHARS = 8
export const QUOTE_MAX_CHARS = 240
/** 单条证据进 prompt 的文本上限（避免一条巨型工具输出把提取 prompt 撑爆）。 */
export const EVIDENCE_ITEM_MAX_CHARS = 2_000
/** 证据包上限：用户消息取最近 N 条、工具结果取最近 M 条（确定性：同输入同包）。 */
export const EVIDENCE_MAX_USER_ITEMS = 10
export const EVIDENCE_MAX_TOOL_ITEMS = 4

/** 工具输出证据的输入形态（边界从 fold 态取：toolCallId + 工具名 + 序列化后的正文）。 */
export interface ToolEvidenceInput {
  toolCallId: string
  toolName: string
  text: string
}

function 截断(text: string): { text: string; truncated: boolean } {
  const t = text.trim()
  return t.length <= EVIDENCE_ITEM_MAX_CHARS
    ? { text: t, truncated: false }
    : { text: t.slice(0, EVIDENCE_ITEM_MAX_CHARS), truncated: true }
}

/**
 * 建证据包：**确定性**（同输入同 id/同文本）、**只收能当依据的**（用户原话 + 工具输出）。
 *
 * 截断时在文本末尾**如实标注**（「已截断」），并让 quote 校验只对包里的文本生效——
 * 模型引到被截断的部分外就会被拒（这是「引用必须真实」的代价，宁可拒也不放宽）。
 */
export function buildEvidencePack(input: {
  messages: readonly SessionMessage[]
  toolResults?: readonly ToolEvidenceInput[]
}): EvidenceItem[] {
  const items: EvidenceItem[] = []
  const users = input.messages.filter((m) => m.role === 'user' && m.source !== 'context').slice(-EVIDENCE_MAX_USER_ITEMS)
  users.forEach((m, i) => {
    // 用户消息正文可能是纯串，也可能是 content 分片（带图/文本块）——只取文本部分
    const 原文 = typeof m.content === 'string'
      ? m.content
      : m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
    const { text, truncated } = 截断(原文)
    items.push({ id: `u${i + 1}`, kind: 'user', label: '用户', text: truncated ? `${text}…（已截断）` : text })
  })
  const tools = (input.toolResults ?? []).slice(-EVIDENCE_MAX_TOOL_ITEMS)
  tools.forEach((t, i) => {
    const { text, truncated } = 截断(t.text)
    items.push({ id: `t${i + 1}`, kind: 'tool', label: `工具输出（${t.toolName}）`, text: truncated ? `${text}…（已截断）` : text })
  })
  return items
}

/** 证据包的 prompt 形态（`[u1] 用户: …` 逐条；「引用范围」写清，避免模型引到包外文本）。 */
export function renderEvidencePack(items: readonly EvidenceItem[]): string {
  if (items.length === 0) return '（无可用证据）'
  return items.map((it) => `[${it.id}] ${it.label}: ${it.text}`).join('\n\n')
}

/** 需要**用户原话**支撑的记忆类型（用户/反馈类：只由工具输出支撑等于替用户说话）。 */
const 用户类: ReadonlySet<string> = new Set(['user', 'feedback'])

/**
 * 校验一组引用（纯函数）。返回拒绝原因（undefined = 通过）。
 *
 * @param memoryType 用于「用户/反馈类必须引到用户原话」这条额外结构规则。
 */
export function verifyEvidence(
  evidence: readonly EvidenceRef[] | undefined,
  items: readonly EvidenceItem[],
  memoryType: string,
): string | undefined {
  if (evidence === undefined || evidence.length === 0) {
    return '没有证据引用（每条经验必须引 1–3 条证据原文）'
  }
  if (evidence.length > 3) return `证据引用最多 3 条（收到 ${evidence.length} 条）`
  const byId = new Map(items.map((it) => [it.id, it]))
  let 有用户引用 = false
  for (const ref of evidence) {
    const item = byId.get(ref.id)
    if (item === undefined) return `证据 id '${ref.id}' 不在本次证据包里（只能引 [${items.map((i) => i.id).join('][') || '无'}]）`
    const quote = ref.quote.trim()
    if (quote.length < QUOTE_MIN_CHARS) return `引用太短（${quote.length} 字 < ${QUOTE_MIN_CHARS}）：短到无法核对`
    if (quote.length > QUOTE_MAX_CHARS) return `引用太长（${quote.length} 字 > ${QUOTE_MAX_CHARS}）：请只摘关键句`
    if (!item.text.includes(quote)) return `引用不是证据原文的连续子串（${ref.id}）：quote 必须逐字抄自对应证据`
    if (item.kind === 'user') 有用户引用 = true
  }
  if (用户类.has(memoryType) && !有用户引用) return `${memoryType} 类记忆必须引到用户原话（不能只靠工具输出）`
  return undefined
}
