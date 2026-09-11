/**
 * 议会裁决内核（spec/council.md 决策 3-6）：**纯函数**——零 I/O、零 Date、
 * 给定输入输出唯一。这是整个 council 可测试性的前提（对齐 Tianshu `council-plan.ts:1-2`）。
 *
 * 三条不变量：
 * 1. **无静默丢弃**：每条 addition/risk/challenge/alternative 恰好产生 1 条决策
 * 2. **三值裁决**：`accepted | rejected | deferred`——**没有 merged 这个位置**
 *    （「禁止折中平均」的数据结构层保证：A 与 B 的 detail 永不会被拼成中间态）
 * 3. **冲突是无向的**：`(A,B)` 与 `(B,A)` 同 key，按无序对去重
 *
 * `deferred ≠ 删除`：暂缓的条目仍在 decisions 里留痕，只是不进 mergedItems。
 */
import { z } from 'zod'

// ── 席位产出 schema（spec 决策 2：结构化才能裁决）──

export const PlanItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  /** 涉及文件（席位用只读工具定位后结构化输出）。 */
  files: z.array(z.string()).optional(),
})

export const SeatRiskSchema = z.object({
  claim: z.string(),
  severity: z.enum(['low', 'medium', 'high']),
  mitigation: z.string(),
  /** 关联条目 id；缺省 = 泛化风险（不参与 id 相关性匹配）。 */
  itemId: z.string().optional(),
})

export const SeatChallengeSchema = z.object({
  text: z.string(),
  /** blocking = 否决级：未化解前拒绝产出可执行计划。缺省 advisory。 */
  severity: z.enum(['advisory', 'blocking']).optional(),
  /** 针对的条目 id；缺省 = 全局质疑。 */
  itemId: z.string().optional(),
})

export const SeatAlternativeSchema = z.object({
  proposal: z.string(),
  recommend: z.boolean(),
  rationale: z.string(),
  targetItemId: z.string().optional(),
})

export const SeatContributionSchema = z.object({
  authority: z.string().min(1),
  summary: z.string(),
  additions: z.array(PlanItemSchema).default([]),
  risks: z.array(SeatRiskSchema).default([]),
  challenges: z.array(SeatChallengeSchema).default([]),
  alternatives: z.array(SeatAlternativeSchema).default([]),
})

export type PlanItem = z.infer<typeof PlanItemSchema>
export type SeatRisk = z.infer<typeof SeatRiskSchema>
export type SeatChallenge = z.infer<typeof SeatChallengeSchema>
export type SeatAlternative = z.infer<typeof SeatAlternativeSchema>
export type SeatContribution = z.infer<typeof SeatContributionSchema>

/** 待审草案。 */
export interface CouncilDraft {
  objective: string
  items: PlanItem[]
}

/** 三值裁决——**不存在第四个值**（如 merged/blended）。 */
export type SeatVerdict = 'accepted' | 'rejected' | 'deferred'

export interface CouncilDecision {
  /** 决策 id（可追溯：`<authority>:<kind>:<n>`）。 */
  id: string
  /** 提案席位 authority（问责血缘）。 */
  source: string
  kind: 'addition' | 'risk' | 'challenge' | 'alternative'
  title: string
  rationale: string
  verdict: SeatVerdict
  /** 关联冲突 key（若该决策登记了冲突）。 */
  conflictWith?: string
}

export interface CouncilConflict {
  description: string
  left: string
  right: string
  /** 无序对稳定 key——r2 席位针对它表态。 */
  key: string
  status: 'open' | 'resolved' | 'persisted'
  /** blocking 冲突：未 resolved 前拒绝产出可执行产物。 */
  severity?: 'blocking'
  /** 冲突针对的条目 id。 */
  itemId?: string
  /** resolved 时的化解依据。 */
  resolution?: string
}

export interface CouncilAggregate {
  mergedItems: PlanItem[]
  decisions: CouncilDecision[]
  conflicts: CouncilConflict[]
}

/**
 * 无序对稳定 key（spec 决策 4）：排序后拼接再哈希——保证 `(A,B)` 与 `(B,A)` 同 key。
 * 冲突是**无向**的：谁先谁后不该产生两条冲突。
 */
export function stableConflictKey(left: string, right: string): string {
  const [a, b] = [left, right].slice().sort()
  // 简易稳定哈希（FNV-1a 32 位）——纯函数、无依赖、同输入同输出。
  let h = 2166136261
  const s = `${a}\u0000${b}`
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

/** 空/纯空白判定（防 `includes('')` 永真——spec 决策 4 的防退化设计）。 */
function isBlank(s: string | undefined): boolean {
  return s === undefined || s.trim() === ''
}

/**
 * 聚合各席位产出为裁决结果。
 *
 * 冲突三来源（纯结构化比对，**零关键词匹配**）：
 * ① addition id 碰撞且 detail 不同
 * ② high 风险 vs 同一 itemId 上的推荐备选
 * ③ blocking challenge（登记为 severity:'blocking' 的冲突）
 */
export function aggregateCouncil(
  draft: CouncilDraft,
  contributions: readonly SeatContribution[],
): CouncilAggregate {
  const mergedItems: PlanItem[] = draft.items.map((i) => ({ ...i }))
  const decisions: CouncilDecision[] = []
  const conflicts: CouncilConflict[] = []
  const seenConflictKeys = new Set<string>()

  /** 登记冲突（按无序对去重）。 */
  const addConflict = (c: Omit<CouncilConflict, 'key' | 'status'> & { keySeed?: string }): string => {
    const key = stableConflictKey(c.left, c.right)
    if (seenConflictKeys.has(key)) return key // 同一对只登记一次
    seenConflictKeys.add(key)
    conflicts.push({ description: c.description, left: c.left, right: c.right, key, status: 'open', ...(c.severity ? { severity: c.severity } : {}), ...(c.itemId ? { itemId: c.itemId } : {}) })
    return key
  }

  // 先收集全部备选（供来源②匹配——需跨席位可见）
  const allAlternatives = contributions.flatMap((c) =>
    c.alternatives.map((alt) => ({ authority: c.authority, alt })),
  )

  for (const c of contributions) {
    // ── additions ──
    c.additions.forEach((add, n) => {
      const id = `${c.authority}:addition:${n}`
      if (isBlank(add.id)) {
        // 空 id 显式拦截（否则 includes 匹配永真）
        decisions.push({ id, source: c.authority, kind: 'addition', title: add.title || '(untitled)', rationale: 'empty item id — rejected (blank id would match-all downstream)', verdict: 'rejected' })
        return
      }
      const existing = mergedItems.find((i) => i.id === add.id)
      if (existing === undefined) {
        const item = { ...add, proposedBy: c.authority } as PlanItem & { proposedBy?: string }
        mergedItems.push(item)
        decisions.push({ id, source: c.authority, kind: 'addition', title: add.title, rationale: 'new item', verdict: 'accepted' })
        return
      }
      if (existing.detail === add.detail) {
        // 完全重复 → deferred（不重复入表），不算冲突
        decisions.push({ id, source: c.authority, kind: 'addition', title: add.title, rationale: `duplicate of existing item ${add.id}`, verdict: 'deferred' })
        return
      }
      // id 碰撞 + detail 不同 → 冲突（精确相等比较，绝不用 includes）
      const key = addConflict({ description: `Addition conflict on ${add.id}`, left: existing.detail, right: add.detail, itemId: add.id })
      decisions.push({ id, source: c.authority, kind: 'addition', title: add.title, rationale: `id ${add.id} collides with differing detail`, verdict: 'deferred', conflictWith: key })
    })

    // ── risks ──（恒 accepted —— 风险只留痕，不裁决内容）
    c.risks.forEach((risk, n) => {
      const id = `${c.authority}:risk:${n}`
      let conflictWith: string | undefined
      // 来源②：high 风险 vs 同一 itemId 上的**推荐**备选
      if (!isBlank(risk.itemId) && risk.severity === 'high') {
        const rival = allAlternatives.find((x) => x.alt.recommend && !isBlank(x.alt.targetItemId) && x.alt.targetItemId === risk.itemId)
        if (rival) {
          conflictWith = addConflict({ description: `Risk vs alternative on ${risk.itemId}`, left: risk.claim, right: rival.alt.proposal, itemId: risk.itemId })
        }
      }
      decisions.push({ id, source: c.authority, kind: 'risk', title: `Risk: ${risk.claim.slice(0, 80)}`, rationale: risk.mitigation, verdict: 'accepted', ...(conflictWith ? { conflictWith } : {}) })
    })

    // ── challenges ──（恒 deferred —— 开放问题待裁）
    c.challenges.forEach((ch, n) => {
      const id = `${c.authority}:challenge:${n}`
      let conflictWith: string | undefined
      if (ch.severity === 'blocking') {
        // 来源③：blocking 登记为冲突（key 含席位+序号——同文否决来自不同席位是两条独立冲突）
        const key = addConflict({ description: `Blocking challenge from ${c.authority}`, left: ch.text, right: draft.objective, severity: 'blocking' })
        conflictWith = key
      }
      decisions.push({ id, source: c.authority, kind: 'challenge', title: `Challenge: ${ch.text.slice(0, 80)}`, rationale: ch.text, verdict: 'deferred', ...(conflictWith ? { conflictWith } : {}) })
    })

    // ── alternatives ──
    c.alternatives.forEach((alt, n) => {
      const id = `${c.authority}:alternative:${n}`
      decisions.push({ id, source: c.authority, kind: 'alternative', title: alt.proposal.slice(0, 80), rationale: alt.rationale, verdict: alt.recommend ? 'accepted' : 'rejected' })
    })
  }

  return { mergedItems, decisions, conflicts }
}

/**
 * blocking 冲突中仍未化解的（spec 决策 7：未 resolved 前拒绝产出可执行产物）。
 * `open` 与 `persisted` 都是硬拦——只有 `resolved` 放行。
 */
export function unresolvedBlockingConflicts(agg: CouncilAggregate): CouncilConflict[] {
  return agg.conflicts.filter((c) => c.severity === 'blocking' && c.status !== 'resolved')
}

/**
 * 法定人数（spec 决策 8）：有效席位 ≥ ⌈2/3⌉ 才成会。
 *
 * **fail-loud 而非静默降级**——「没意见」与「没解析出来」必须可区分：
 * 解析失败的席位不该被当成「弃权」悄悄扣掉分母。
 */
export function checkQuorum(validSeats: number, totalSeats: number): boolean {
  if (totalSeats <= 0) return false
  return validSeats >= Math.ceil((totalSeats * 2) / 3)
}


// ── 两阶段扇出（spec 决策 5）─────────────────────────────────────────────

/** r2 席位的表态——**只表态，不重出全稿**（带宽裁剪）。 */
export interface SeatRebuttal {
  conflictKey: string
  stance: 'concede' | 'hold' | 'revise'
  argument: string
}

/**
 * 是否扇出 r2（**合取条件**）：`maxRounds ≥ 2` **且** r1 产生了至少一条冲突。
 *
 * 无冲突则**零额外扇出**——退化为单轮。这是成本控制的关键：绝大多数方案没有真冲突，
 * 不该为此多跑一轮全员 LLM 调用（对齐 Tianshu `council-orchestrator.ts:372-375`）。
 */
export function shouldConveneRound2(agg: CouncilAggregate, maxRounds: number | undefined): boolean {
  const rounds = maxRounds ?? 1 // 缺省保守：不扇
  return rounds >= 2 && agg.conflicts.length > 0
}

/** r2 prompt 的输入。 */
export interface RebuttalPromptInput {
  objective: string
  /** 本席位自己的 r1 摘要。 */
  self: { authority: string; summary: string }
  /** **其他**席位的 r1 摘要（交叉质询的关键——r2 能看见彼此）。 */
  peers: readonly { authority: string; summary: string }[]
  conflicts: readonly CouncilConflict[]
}

/**
 * 构造 r2 席位的 prompt。
 *
 * **交叉可见是「辩论」与「各说各话」的唯一区别**（对齐 Tianshu
 * `council-orchestrator.ts:384-387` 的「V1 回收交叉质询」）——成本只是一次字符串拼接。
 * 但只给**摘要**，不给彼此的原始产出（带宽裁剪）。
 */
export function buildRebuttalPrompt(input: RebuttalPromptInput): string {
  const parts: string[] = []
  parts.push(`【待审方案】\n${input.objective}`)
  // 空摘要的席位不进上下文（不塞垃圾）
  const visiblePeers = input.peers.filter((p) => !isBlank(p.summary))
  if (visiblePeers.length > 0) {
    parts.push(`【其它席位的第一轮意见】\n${visiblePeers.map((p) => `- ${p.authority}：${p.summary}`).join('\n')}`)
  }
  if (input.conflicts.length > 0) {
    parts.push(
      `【待表态的冲突】\n${input.conflicts.map((c) => `- [${c.key}] ${c.description}\n  左：${c.left}\n  右：${c.right}`).join('\n')}`,
    )
  }
  parts.push(
    `请针对上述冲突逐条表态，**不要重出完整方案**，只输出 rebuttals：\n` +
      `{ "rebuttals": [{ "conflictKey": "<上表中的 key>", "stance": "concede|hold|revise", "argument": "<理由>" }] }\n` +
      `stance 语义：concede=对方有理我让步；hold=我坚持（冲突转 persisted）；revise=我修订（冲突可化解）。`,
  )
  return parts.join('\n\n')
}

/**
 * 用 r2 的表态收敛冲突（spec 决策 5/6）。
 *
 * - `concede` / `revise` → `resolved`（带上化解依据）
 * - `hold` → `persisted`（**仍是硬拦**，不是 resolved）
 * - **无表态的冲突保持 `open`**（不因没人理就自动通过）
 *
 * **只追加、不改写**：化解依据追加进条目 detail（加 `[r2 收敛]` 前缀），原 detail 保留。
 * 这是「禁止折中平均」的第二层保证——收敛是注记，不是把 A 和 B 拼成中间态。
 */
export function resolveConflictsWithRebuttals(
  agg: CouncilAggregate,
  rebuttals: readonly SeatRebuttal[],
): CouncilAggregate {
  // **顺序无关**（议会审计 blocking）：按 conflictKey 分组后**整体判定**，不用 Map 覆盖。
  // 语义（对齐 Tianshu `council-plan.ts:250-262`）：**任一 concede/revise 即 resolved**——
  // 有人让步说明冲突可化解；hold 只代表某一方仍坚持，不该压过化解。
  // 此前用 Map（后者覆盖前者）会让「否决能否放行」取决于成员答复到达顺序——不可接受。
  const byKey = new Map<string, typeof rebuttals[number][]>()
  for (const r of rebuttals) {
    const list = byKey.get(r.conflictKey) ?? []
    list.push(r)
    byKey.set(r.conflictKey, list)
  }
  const conflicts = agg.conflicts.map((c) => {
    const rs = byKey.get(c.key)
    if (rs === undefined || rs.length === 0) return { ...c } // 无表态 → 保持 open
    const concession = rs.find((r) => r.stance !== 'hold') // 任一让步（concede/revise）
    if (concession !== undefined) {
      return { ...c, status: 'resolved' as const, resolution: concession.argument }
    }
    return { ...c, status: 'persisted' as const } // 全部 hold → 真僵持
  })

  // 已化解的冲突 → 把化解依据**追加**到相关条目（不改写）
  const resolutionByItem = new Map<string, string>()
  for (const c of conflicts) {
    if (c.status === 'resolved' && !isBlank(c.itemId) && c.resolution) {
      resolutionByItem.set(c.itemId!, c.resolution)
    }
  }
  const mergedItems =
    resolutionByItem.size === 0
      ? agg.mergedItems
      : agg.mergedItems.map((item) => {
          const res = resolutionByItem.get(item.id)
          return res === undefined ? { ...item } : { ...item, detail: `${item.detail}\n[r2 收敛] ${res}` }
        })

  return { ...agg, conflicts, mergedItems }
}
