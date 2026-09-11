import { describe, expect, it } from 'vitest'

import {
  resolveConflictsWithRebuttals,
  shouldConveneRound2,
  buildRebuttalPrompt,
  type CouncilAggregate,
  type SeatContribution,
} from '../../src/agent/council/plan.ts'

/**
 * 两阶段扇出（spec/council.md 决策 5）：r1 全员盲出 → **仅当有冲突且轮数允许**才扇 r2；
 * r2 只输出 rebuttals（不重出全稿），且**能看到彼此 r1 的摘要**（交叉质询的关键）。
 */

const agg = (conflicts: CouncilAggregate['conflicts']): CouncilAggregate => ({
  mergedItems: [],
  decisions: [],
  conflicts,
})

const conflict = (key: string, extra: Partial<CouncilAggregate['conflicts'][number]> = {}) => ({
  description: `冲突 ${key}`,
  left: 'A',
  right: 'B',
  key,
  status: 'open' as const,
  ...extra,
})

describe('shouldConveneRound2（合取条件，spec 决策 5）', () => {
  it('有冲突 且 maxRounds≥2 → 扇 r2', () => {
    expect(shouldConveneRound2(agg([conflict('k1')]), 2)).toBe(true)
  })

  it('**无冲突 → 零额外扇出**（退化为单轮，不浪费成员调用）', () => {
    expect(shouldConveneRound2(agg([]), 2)).toBe(false)
  })

  it('maxRounds=1 → 不扇（哪怕有冲突）', () => {
    expect(shouldConveneRound2(agg([conflict('k1')]), 1)).toBe(false)
  })

  it('maxRounds 缺省视为 1（保守——不扇）', () => {
    expect(shouldConveneRound2(agg([conflict('k1')]), undefined)).toBe(false)
  })
})

describe('buildRebuttalPrompt（r2 的输入：交叉可见是「辩论」与「各说各话」的唯一区别）', () => {
  const seats = [
    { authority: 'exp', summary: '我建议激进方案' },
    { authority: 'con', summary: '我担心性能' },
  ]

  it('r2 席位能看到**其他席位**的 r1 摘要（交叉质询）', () => {
    const p = buildRebuttalPrompt({
      objective: '加缓存',
      self: { authority: 'exp', summary: '我建议激进方案' },
      peers: seats.filter((s) => s.authority !== 'exp'),
      conflicts: [conflict('k1')],
    })
    expect(p).toContain('我担心性能') // 看得到对方
    expect(p).toContain('冲突 k1') // 看得到冲突
  })

  it('**不把自己的 r1 摘要**重复塞进去（省带宽）', () => {
    const p = buildRebuttalPrompt({
      objective: '加缓存',
      self: { authority: 'exp', summary: '我建议激进方案' },
      peers: seats.filter((s) => s.authority !== 'exp'),
      conflicts: [conflict('k1')],
    })
    // 自己的摘要不该出现在「其它席位」区
    expect(p).not.toContain('【其它席位】')
  })

  it('要求只输出 rebuttals（不重出全稿）——带宽裁剪', () => {
    const p = buildRebuttalPrompt({
      objective: '加缓存',
      self: { authority: 'exp', summary: 's' },
      peers: [],
      conflicts: [conflict('k1')],
    })
    expect(p).toMatch(/rebuttal|表态/i)
    expect(p).toMatch(/concede|hold|revise/)
  })

  it('空摘要的席位不进 peers（不塞垃圾上下文）', () => {
    const p = buildRebuttalPrompt({
      objective: 'o',
      self: { authority: 'exp', summary: 's' },
      peers: [
        { authority: 'quiet', summary: '   ' },
        { authority: 'loud', summary: '有话说' },
      ],
      conflicts: [conflict('k1')],
    })
    expect(p).toContain('有话说')
    expect(p).not.toContain('quiet')
  })
})

describe('resolveConflictsWithRebuttals（收敛：只追加注记，不改写原条目）', () => {
  it('concede / revise → 该冲突 resolved，带化解依据', () => {
    const before = agg([conflict('k1')])
    const after = resolveConflictsWithRebuttals(before, [
      { conflictKey: 'k1', stance: 'concede', argument: '你说得对，我撤回' },
    ])
    const c = after.conflicts.find((x) => x.key === 'k1')!
    expect(c.status).toBe('resolved')
    expect(c.resolution).toContain('你说得对')
  })

  it('hold → status 变 persisted（仍是硬拦，不是 resolved）', () => {
    const after = resolveConflictsWithRebuttals(agg([conflict('k1')]), [
      { conflictKey: 'k1', stance: 'hold', argument: '我坚持' },
    ])
    expect(after.conflicts[0]!.status).toBe('persisted')
  })

  it('**无表态的冲突保持 open**（不因没人理就自动通过）', () => {
    const after = resolveConflictsWithRebuttals(agg([conflict('k1')]), [])
    expect(after.conflicts[0]!.status).toBe('open')
  })

  it('表态针对不存在的 conflictKey → 忽略（不凭空造冲突）', () => {
    const after = resolveConflictsWithRebuttals(agg([conflict('k1')]), [
      { conflictKey: 'nope', stance: 'concede', argument: 'x' },
    ])
    expect(after.conflicts).toHaveLength(1)
    expect(after.conflicts[0]!.status).toBe('open')
  })

  it('**不改写原条目**：收敛只追加注记（禁折中平均的第二层）', () => {
    const before: CouncilAggregate = {
      mergedItems: [{ id: 'it-1', title: 'T', detail: '原始方案' }],
      decisions: [],
      conflicts: [conflict('k1', { itemId: 'it-1' })],
    }
    const after = resolveConflictsWithRebuttals(before, [
      { conflictKey: 'k1', stance: 'revise', argument: '改为分阶段上线' },
    ])
    // 原 detail 仍在（前缀保留），化解依据是**追加**的
    expect(after.mergedItems[0]!.detail).toContain('原始方案')
    expect(after.mergedItems[0]!.detail).toContain('改为分阶段上线')
    expect(after.mergedItems[0]!.detail).toMatch(/\[r2 收敛\]/)
  })
})

describe('收敛的**顺序无关性**（议会审计 blocking challenge）', () => {
  const mk = (): CouncilAggregate => ({
    mergedItems: [],
    decisions: [],
    conflicts: [{ description: 'd', left: 'L', right: 'R', key: 'k1', status: 'open', severity: 'blocking' }],
  })
  const hold = { conflictKey: 'k1', stance: 'hold' as const, argument: '坚持' }
  const concede = { conflictKey: 'k1', stance: 'concede' as const, argument: '让步' }

  it('[hold, concede] 与 [concede, hold] 收敛出**同一状态**', () => {
    const a = resolveConflictsWithRebuttals(mk(), [hold, concede]).conflicts[0]!.status
    const b = resolveConflictsWithRebuttals(mk(), [concede, hold]).conflicts[0]!.status
    expect(a).toBe(b)
  })

  it('任一 concede/revise 即 resolved（对齐 Tianshu：让步优先于坚持）', () => {
    // 语义：有人让步说明冲突可化解；hold 只代表某一方仍坚持，不该压过化解
    expect(resolveConflictsWithRebuttals(mk(), [hold, concede]).conflicts[0]!.status).toBe('resolved')
    expect(resolveConflictsWithRebuttals(mk(), [concede, hold]).conflicts[0]!.status).toBe('resolved')
  })

  it('全部 hold → persisted（没人让步才是真僵持）', () => {
    expect(resolveConflictsWithRebuttals(mk(), [hold, { ...hold, argument: '也坚持' }]).conflicts[0]!.status).toBe('persisted')
  })
})
