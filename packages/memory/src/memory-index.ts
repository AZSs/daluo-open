/**
 * 记忆**索引**（自动注入的常驻目录）——「一行一条 key」，正文仍走词法 top-N + `recall` 工具。
 *
 * **为什么要有它**（`spec/a4-memory-history.md`「语义召回已撤回」）：自动注入只给本轮词法命中的
 * 那几条，**库里的长尾对模型完全不可见**——模型没有任何输入能提示它「还有一条相关的约定在库里」，
 * 于是永远不会去调 `recall`。词法打分的天然盲区（换个词就零命中）不是靠加向量能救的，是靠**让
 * 模型知道有什么**。索引就是那份「有什么」：便宜（只要 key，不要正文）、稳定（条目不变文本就不变，
 * 整个 context 块逐字去重 ⇒ 一个会话通常只注入一次）、且不引入任何外部依赖。
 *
 * **口径对齐 wave-agent 的 `MEMORY.md` 形状**：索引常驻、正文按需读。差别只在我们的 key 天生
 * 就是描述性的（`release-verification-caveat`），所以连摘要都可以省——省下来的是预算。
 *
 * **渲染归引擎**：`memoryType` / `source` 是记忆包的词汇，内核（core）不该知道「project 怎么显示、
 * 哪种来源要打标」。所以这里出**成品文本**，core 只负责「什么时候把这段推进 context 块」。
 */
import { formatMemoryAge, 语义时间 } from '@daluo/core/internal'
import { isCurrentFact, personaVisible, type MemoryFact, type MemoryType, type PersonaFilter } from './memory.ts'

/**
 * 索引最多列几行（超出写「还有 N 条」——**不静默丢**，模型至少要能判断规模）。
 *
 * 这是**兜底**而不是主控：真正掌预算的是 `MEMORY_INDEX_MAX_CHARS`（key 长度差异很大，
 * 按行数限会在长 key 的库上直接撞 `MAX_CONTEXT_BLOCK_CHARS = 4000` 的整块截断，而那个截断
 * 砍在「还有 N 条」之前，模型只看到「块被截断了」、不知道少了什么）。
 */
export const MEMORY_INDEX_MAX_LINES = 200
/** 索引文本的字符预算（主控；与 `MAX_CONTEXT_BLOCK_CHARS` 留出余量）。 */
export const MEMORY_INDEX_MAX_CHARS = 3000
/** 每行 key 后面附多少正文字符（0 = 只列 key；留给调用方按预算调）。 */
export const MEMORY_INDEX_SUMMARY_CHARS = 0

/**
 * 类型分层的次序：**跨任务适用的排前面**。
 *
 * 为什么不是纯时间倒序（2026-11-12 真实库读数推翻的朴素假设）：107 条只列得下 42 条（39%），
 * 而 **`user` 类型 29 条只列到 7 条（24%）** —— 被挤掉的 22 条全是「不管问什么都该遵守」的
 * 偏好（中文简洁、输出格式、闲聊怎么接、设计分歧先讨论）。它们恰恰是词法召回**也**拿不到的
 * 那一类：用户的提问里不会出现「简洁」「表格」「散文」这些词 ⇒ 索引是它们唯一的入口。
 * 而 `project`/`reference` 多半是随任务过期的实现细节，模型问到时还能靠正文召回或 `recall` 取。
 *
 * 组内仍按时间倒序：偏好变了会写一条**新的** `user` 记忆，新的自然排前面（不破坏「最近改过」）。
 */
const 类型序: Record<MemoryType, number> = { user: 0, feedback: 1, project: 2, reference: 3 }

export interface MemoryIndexOptions {
  /** 最多列几行（缺省 `MEMORY_INDEX_MAX_LINES`）。 */
  最多行?: number
  /** 每行附多少正文摘要字符（缺省 `MEMORY_INDEX_SUMMARY_CHARS` = 0，只列 key）。 */
  摘要字数?: number
  /** 文本字符预算（缺省 `MEMORY_INDEX_MAX_CHARS`；先到先截，剩余写进「还有 N 条」）。 */
  字符预算?: number
  /** 渲染时钟（判据注入固定值，避免「今天/昨天」随跑的时间漂移成假红）。 */
  now?: number
  /** 人格隔离（与召回同口径：缺省人格只列公共记忆）。 */
  personaFilter?: PersonaFilter
}

/**
 * 把事实库渲染成索引文本（**纯函数**）。空库 → `''`（调用方据此不推空块）。
 *
 * 排序 = **类型分层**（`user` → `feedback` → `project` → `reference`），组内按语义时间倒序。
 * 为什么不是纯时间倒序：见 `类型序` 的说明 —— 那是 2026-11-12 真实库读数推翻的朴素假设。
 */
export function renderMemoryIndex(facts: readonly MemoryFact[], opts: MemoryIndexOptions = {}): string {
  const 活 = facts.filter((f) => isCurrentFact(f) && personaVisible(f, opts.personaFilter))
  if (活.length === 0) return ''
  const 序 = [...活].sort(
    (a, b) => (类型序[a.memoryType] ?? 9) - (类型序[b.memoryType] ?? 9) || 语义时间(b) - 语义时间(a) || b.seq - a.seq,
  )
  const 最多 = opts.最多行 ?? MEMORY_INDEX_MAX_LINES
  const 摘要 = opts.摘要字数 ?? MEMORY_INDEX_SUMMARY_CHARS
  const 预算 = opts.字符预算 ?? MEMORY_INDEX_MAX_CHARS
  const now = opts.now ?? Date.now()
  const 行 = [`记忆索引（共 ${序.length} 条，偏好优先、同类最近的在前；正文用记忆检索工具按关键词查）：`]
  let 已用 = 行[0]!.length
  余下: for (const f of 序) {
    if (行.length - 1 >= 最多) break
    const 本行 = 索引行(f, 摘要, now)
    if (已用 + 本行.length + 1 > 预算) break 余下
    行.push(本行)
    已用 += 本行.length + 1
  }
  const 剩余 = 序.length - (行.length - 1)
  if (剩余 > 0) 行.push(`…还有 ${剩余} 条更早的未列出（用记忆检索工具按关键词查）`)
  return 行.join('\n')
}

/** 单行形态：`- [auto] key（project·3 天前）：摘要…`（manual 不打来源标，缺时间就不显示年龄）。 */
function 索引行(f: MemoryFact, 摘要字数: number, now: number): string {
  // 来源标只标**机器渠道**：`manual` 是用户自己写的，不需要提示不可信；其余三种都是模型/后台
  // 推出来的（`source:auto` 曾把模型自己的回答抽成记忆，下一轮又注入回去复述——那个自我强化
  // 回路在索引里至少要让模型看见「这条不是用户说的」）。
  const 源 = f.source === 'manual' ? '' : `[${f.source}] `
  const 年龄 = formatMemoryAge(语义时间(f), now)
  const 类型 = 年龄 === undefined ? f.memoryType : `${f.memoryType}·${年龄}`
  const 尾 = 摘要字数 > 0 && f.content.trim() !== '' ? `：${f.content.trim().slice(0, 摘要字数)}` : ''
  return `- ${源}${f.key}（${类型}）${尾}`
}
