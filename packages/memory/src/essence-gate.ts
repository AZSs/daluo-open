/**
 * 知识准入闸（essence gate，spec/a4-memory.md 演进，G4-01 / E§2#8）。
 *
 * **缺陷对象**：自动提取把 LLM 的原始产出**直接写进长期记忆**——事件性描述（「改了 X 文件」
 * 「上次这么错的」）与拍脑袋的总结照样入库，而记忆是**写进去就永远在**（占的是未来每一次召回的上下文）。
 *
 * **参考实现**：Tianshu `memory/essence-gate.ts:1-19`——一次廉价 LLM 调用统一裁决
 * （`admit`/`reject`/`supersede`），**并且**有一条**结构性硬闸**：`admit` 必须带非空 `transferableTo`
 * （回答得了「这条知识**可迁移到哪**」），**LLM 说了不算**；LLM 不可用/超时/输出不可解析 ⇒
 * **fail-closed**（不写、宁缺毋滥，**绝不回退到正则直写**）。
 *
 * **本模块的边界**：只做**纯函数**那半（结构性硬闸 + 逐条裁决），LLM 调用与解析在
 * `agent/auto-memory.ts`（那里已有既成的 prompt/解析链）——闸的规则要能被判据直接喂真形状跑。
 * fail-closed 的**外层**由调用方保证：解析失败 ⇒ 候选列表为空 ⇒ 一条都不写（见 `runner.ts` 的自动提取段）。
 */

/** 一个记忆候选（LLM 提取 + 自裁的产物；`action` 是它自己的裁决意见）。 */
export interface MemoryCandidate {
  key: string
  content: string
  memoryType: string
  confidence: number
  /** LLM 的裁决意见：`admit` 入库 / `reject` 丢弃 / `supersede` 取代既有条目。 */
  action: 'admit' | 'reject' | 'supersede'
  /**
   * **可迁移到哪**（结构性硬闸的必填项）：这条知识换个任务/换个文件还成立吗？成立在哪？
   * 答不出来 ⇒ 它不是「知识」而是「这次的事」，不配长期占用上下文。
   */
  transferableTo?: readonly string[]
  /** `supersede` 时被取代的既有 key。 */
  supersedesKey?: string
  /** 裁决理由（reject 时给调用方/审计看）。 */
  reason?: string
  /** **适用条件**（`P0-7` 结构性必填）：说不清何时成立的不是知识。 */
  condition?: string
  /** **证据引用**（`P0-7` 结构性必填；逐字校验在 `evidence.ts`——那里有证据包）。 */
  evidence?: readonly { id: string; quote: string }[]
}

export interface GatedMemory {
  key: string
  content: string
  memoryType: string
  confidence: number
  action: 'admit' | 'supersede'
  transferableTo: readonly string[]
  supersedesKey?: string
  /** 过闸后**随记忆一起入库**的适用条件与证据（审计/复核要能回答「凭什么」）。 */
  condition: string
  evidence: readonly { id: string; quote: string }[]
}

export interface GatedRejection {
  key: string
  reason: string
}

/**
 * 逐条过闸（**纯函数**）：LLM 的 `admit` 只是**意见**，结构性硬闸才是决定——
 * 过不了就**降级为 reject 并说明理由**（理由要能回灌给调用方/用户，不是无声丢弃）。
 *
 * 三条结构规则：
 * ①`admit`/`supersede` 必须有**非空** `transferableTo`（`['', '  ']` 这种糊弄不算）；
 * ②`supersede` 必须给出被取代的 key，且**不能是自己**（同 key 再写是「更新」，不是取代）；
 * ③正文不能是空白（空记忆没有意义，只会占召回位）。
 */
export function applyEssenceGate(candidates: readonly MemoryCandidate[]): {
  admitted: GatedMemory[]
  rejected: GatedRejection[]
} {
  const admitted: GatedMemory[] = []
  const rejected: GatedRejection[] = []
  for (const 候选 of candidates) {
    const 拒 = 结构性拒绝(候选)
    if (拒 !== undefined) {
      rejected.push({ key: 候选.key, reason: 拒 })
      continue
    }
    admitted.push({
      key: 候选.key,
      content: 候选.content,
      memoryType: 候选.memoryType,
      confidence: 候选.confidence,
      action: 候选.action === 'supersede' ? 'supersede' : 'admit',
      transferableTo: 候选.transferableTo!,
      ...(候选.action === 'supersede' ? { supersedesKey: 候选.supersedesKey! } : {}),
      condition: 候选.condition!.trim(),
      evidence: 候选.evidence!,
    })
  }
  return { admitted, rejected }
}

/** 结构性拒绝的原因（无 = 过闸）。 */
function 结构性拒绝(候选: MemoryCandidate): string | undefined {
  if (候选.content.trim() === '') return '拒绝：正文为空（空记忆只会占召回位）'
  if (候选.action === 'reject') return 候选.reason ?? '拒绝：LLM 判定为不入库'
  const 可迁移 = (候选.transferableTo ?? []).filter((s) => s.trim() !== '')
  if (可迁移.length === 0) {
    return '拒绝：答不出「可迁移到哪」——事件性描述与拍脑袋的总结不配长期占用上下文（结构性硬闸）'
  }
  // `P0-7`：**适用条件**与**证据引用**是结构性硬闸（LLM 说了不算；逐字校验在 extractor 里做）
  if (候选.condition === undefined || 候选.condition.trim() === '') {
    return '拒绝：缺「适用条件」（condition）——说不清「什么情况下成立」的不是可迁移的知识'
  }
  const 引用 = 候选.evidence ?? []
  if (引用.length === 0) {
    return '拒绝：没有证据引用——每条经验必须引 1–3 条证据原文（quote 必须逐字来自证据）'
  }
  if (引用.length > 3) return `拒绝：证据引用最多 3 条（收到 ${引用.length} 条）`
  for (const ref of 引用) {
    const quote = (ref.quote ?? '').trim()
    if (ref.id.trim() === '') return '拒绝：证据引用缺 id（必须指向具体证据条目）'
    if (quote.length < 8) return `拒绝：证据引用太短（${quote.length} 字 < 8）——短到无法核对`
    if (quote.length > 240) return `拒绝：证据引用太长（${quote.length} 字 > 240）——请只摘关键句`
  }
  if (候选.action === 'supersede') {
    if (候选.supersedesKey === undefined || 候选.supersedesKey.trim() === '') {
      return '拒绝：supersede 必须说清取代哪个 key（说不清取代谁 = 说不清自己在改什么）'
    }
    if (候选.supersedesKey === 候选.key) return '拒绝：supersede 的 key 与自身相同——那是「更新」，不是取代'
  }
  return undefined
}
