import { describe, expect, it } from 'vitest'

import {
  aggregateCouncil,
  checkQuorum,
  stableConflictKey,
  type CouncilDraft,
  type SeatContribution,
} from '../../src/agent/council/plan.ts'

/**
 * 议会裁决内核（spec/council.md 决策 3-6）：**纯函数**——零 I/O、零 Date、
 * 给定输入输出唯一。这是整个 council 可测试性的前提。
 */

const draft: CouncilDraft = {
  objective: '给 agent 加一个缓存层',
  items: [{ id: 'it-1', title: '缓存层', detail: '用 LRU 缓存 LLM 调用' }],
}

const seat = (over: Partial<SeatContribution> & { authority: string }): SeatContribution => ({
  summary: `${over.authority} 的意见`,
  additions: [],
  risks: [],
  challenges: [],
  alternatives: [],
  ...over,
})

describe('stableConflictKey（无序对去重）', () => {
  it('(A,B) 与 (B,A) 同 key——冲突是无向的', () => {
    expect(stableConflictKey('alpha', 'beta')).toBe(stableConflictKey('beta', 'alpha'))
  })

  it('不同内容不同 key', () => {
    expect(stableConflictKey('a', 'b')).not.toBe(stableConflictKey('a', 'c'))
  })
})

describe('aggregateCouncil：确定性', () => {
  it('同输入 fold 两次结果相同（纯函数）', () => {
    const contribs = [
      seat({ authority: 'exp', additions: [{ id: 'it-2', title: 'T', detail: 'D' }] }),
      seat({ authority: 'con', risks: [{ claim: '性能', severity: 'high', mitigation: '压测' }] }),
    ]
    const a = aggregateCouncil(draft, contribs)
    const b = aggregateCouncil(draft, contribs)
    expect(a).toEqual(b)
  })

  it('**无静默丢弃**：每条 addition/risk/challenge/alternative 恰好 1 条决策', () => {
    const contribs = [
      seat({
        authority: 'x',
        additions: [{ id: 'a1', title: 'T1', detail: 'D1' }, { id: 'a2', title: 'T2', detail: 'D2' }],
        risks: [{ claim: 'R1', severity: 'high', mitigation: 'M1' }, { claim: 'R2', severity: 'low', mitigation: 'M2' }],
        challenges: [{ text: 'C1', severity: 'advisory' }, { text: 'C2' }],
        alternatives: [
          { proposal: 'ALT1', recommend: true, rationale: 'r' },
          { proposal: 'ALT2', recommend: false, rationale: 'r' },
        ],
      }),
    ]
    const r = aggregateCouncil(draft, contribs)
    // 2 add + 2 risk + 2 challenge + 2 alt = 8 条决策，一条不少
    expect(r.decisions).toHaveLength(8)
  })
})

describe('三类冲突来源（spec 决策 4：纯结构化比对，零关键词匹配）', () => {
  it('来源①：addition id 碰撞且 detail 不同 → 登记冲突，deferred', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', additions: [{ id: 'it-2', title: 'T', detail: '方案甲' }] }),
      seat({ authority: 'b', additions: [{ id: 'it-2', title: 'T', detail: '方案乙' }] }),
    ])
    expect(r.conflicts.some((c) => c.description.includes('Addition conflict'))).toBe(true)
    // 语义：**先到者 accepted**（它确实进了表）；后到者 id 撞 + detail 异 → deferred + 登记冲突
    const decisions = r.decisions.filter((d) => d.kind === 'addition')
    expect(decisions[0]!.verdict).toBe('accepted')
    expect(decisions[1]!.verdict).toBe('deferred')
    expect(decisions[1]!.conflictWith).toBeTruthy()
    // mergedItems 里该 id 只有一份（无重复入表）
    expect(r.mergedItems.filter((i) => i.id === 'it-2')).toHaveLength(1)
  })

  it('来源①：id 碰撞但 detail **相同** → deferred 但**不算冲突**', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', additions: [{ id: 'it-2', title: 'T', detail: '同一个方案' }] }),
      seat({ authority: 'b', additions: [{ id: 'it-2', title: 'T', detail: '同一个方案' }] }),
    ])
    expect(r.conflicts).toHaveLength(0)
  })

  it('来源②：high 风险 vs 同一 itemId 上的推荐备选 → 冲突', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', risks: [{ claim: '会拖慢启动', severity: 'high', mitigation: 'M', itemId: 'it-1' }] }),
      seat({ authority: 'b', alternatives: [{ proposal: '换方案', recommend: true, rationale: 'r', targetItemId: 'it-1' }] }),
    ])
    expect(r.conflicts.some((c) => c.description.includes('Risk vs alternative'))).toBe(true)
  })

  it('来源②：medium 风险不触发（只 high）', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', risks: [{ claim: '小问题', severity: 'medium', mitigation: 'M', itemId: 'it-1' }] }),
      seat({ authority: 'b', alternatives: [{ proposal: '换', recommend: true, rationale: 'r', targetItemId: 'it-1' }] }),
    ])
    expect(r.conflicts).toHaveLength(0)
  })

  it('来源③：blocking challenge → 登记为 severity=blocking 的冲突', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'con', challenges: [{ text: '数据一致性没解决', severity: 'blocking' }] }),
    ])
    const blocking = r.conflicts.filter((c) => c.severity === 'blocking')
    expect(blocking).toHaveLength(1)
    expect(blocking[0]!.status).toBe('open') // 初始 open
  })

  it('**空 id 显式拦截**（否则 includes 匹配永真）', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', additions: [{ id: '', title: 'T', detail: 'D' }] }),
    ])
    expect(r.decisions[0]).toMatchObject({ verdict: 'rejected' })
    expect(r.decisions[0]!.rationale).toMatch(/empty|空/i)
  })

  it('冲突按无序对去重：同一对只登记一次', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', additions: [{ id: 'it-2', title: 'T', detail: '甲' }] }),
      seat({ authority: 'b', additions: [{ id: 'it-2', title: 'T', detail: '乙' }] }),
    ])
    expect(r.conflicts).toHaveLength(1)
  })

  it('**同一对内容被登记两次也只留一条**（去重真被触发）', () => {
    // 构造真重复：两个席位各提一条**同文** blocking challenge，且都用同一 draft.objective
    // 作冲突右值 → left/right 完全相同 → 无序对 key 相同 → 必须去重
    const same = { text: '数据一致性没解决', severity: 'blocking' as const }
    const r = aggregateCouncil(draft, [
      seat({ authority: 'x', challenges: [same] }),
      seat({ authority: 'y', challenges: [same] }),
    ])
    // left 相同、right 都是 draft.objective → 同 key；去重后只剩 1 条
    expect(r.conflicts).toHaveLength(1)
    // 但**决策**仍是两条（无静默丢弃——两条 challenge 各自留痕）
    expect(r.decisions.filter((d) => d.kind === 'challenge')).toHaveLength(2)
  })
})

describe('三值裁决（spec 决策 6：没有 merged 这个位置）', () => {
  it('新 id 的 addition → accepted 且进 mergedItems', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', additions: [{ id: 'it-9', title: '新条目', detail: 'D' }] }),
    ])
    expect(r.decisions[0]).toMatchObject({ verdict: 'accepted' })
    expect(r.mergedItems.map((i) => i.id)).toContain('it-9')
  })

  it('risk 恒 accepted（留痕）；challenge 恒 deferred（开放问题）', () => {
    const r = aggregateCouncil(draft, [
      seat({
        authority: 'a',
        risks: [{ claim: 'R', severity: 'low', mitigation: 'M' }],
        challenges: [{ text: 'C' }],
      }),
    ])
    expect(r.decisions.find((d) => d.kind === 'risk')!.verdict).toBe('accepted')
    expect(r.decisions.find((d) => d.kind === 'challenge')!.verdict).toBe('deferred')
  })

  it('alternative：recommend ? accepted : rejected', () => {
    const r = aggregateCouncil(draft, [
      seat({
        authority: 'a',
        alternatives: [
          { proposal: '推荐', recommend: true, rationale: 'r' },
          { proposal: '不推荐', recommend: false, rationale: 'r' },
        ],
      }),
    ])
    const alts = r.decisions.filter((d) => d.kind === 'alternative')
    expect(alts[0]!.verdict).toBe('accepted')
    expect(alts[1]!.verdict).toBe('rejected')
  })

  it('decision 的 verdict 只有三值（类型层无 merged）', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', additions: [{ id: 'x', title: 'T', detail: 'D' }] }),
    ])
    for (const d of r.decisions) {
      expect(['accepted', 'rejected', 'deferred']).toContain(d.verdict)
    }
  })

  it('**不变量**：mergedItems 里的条目 detail 不会被拼接成中间态（禁折中平均）', () => {
    const r = aggregateCouncil(draft, [
      seat({ authority: 'a', additions: [{ id: 'it-2', title: 'T', detail: '方案甲' }] }),
      seat({ authority: 'b', additions: [{ id: 'it-2', title: 'T', detail: '方案乙' }] }),
    ])
    // 冲突未化解时 it-2 不进表；即便进表也是原文，不是"甲+乙"的混合
    for (const item of r.mergedItems) {
      expect(item.detail === '方案甲' || item.detail === '方案乙' || item.detail === '用 LRU 缓存 LLM 调用').toBe(true)
    }
  })
})

describe('法定人数（spec 决策 8：fail-loud，不静默降级）', () => {
  it('有效席位 ≥ ⌈2/3⌉ → 通过', () => {
    expect(checkQuorum(3, 3)).toBe(true) // 3/3
    expect(checkQuorum(2, 3)).toBe(true) // 2/3
  })

  it('低于 2/3 → 拒（"没意见"与"没解析出来"必须可区分）', () => {
    expect(checkQuorum(1, 3)).toBe(false)
    expect(checkQuorum(0, 3)).toBe(false)
  })

  it('total=0 → 拒（不能空会通过）', () => {
    expect(checkQuorum(0, 0)).toBe(false)
  })
})
