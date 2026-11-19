import { describe, expect, it } from 'vitest'

import { applyEssenceGate, type MemoryCandidate } from '../src/essence-gate.ts'

/**
 * 知识准入闸（spec/a4-memory.md 演进「essence gate」，G4-01 / E§2#8）。
 *
 * 缺陷对象：自动提取把 LLM 的原始产出**直接写进长期记忆**——事件性描述（「改了 X 文件」「上次这么错的」）
 * 与拍脑袋的总结照样入库，而记忆是「写进去就永远在」。参考实现 Tianshu `memory/essence-gate.ts:1-19`：
 * 一次廉价 LLM 调用统一裁决（admit/reject/supersede），**并且**有一条**结构性硬闸**——
 * `admit` 必须带非空 `transferableTo`（回答得了「这条知识可迁移到哪」），LLM 说了不算；
 * LLM 不可用/超时/输出不可解析 ⇒ **fail-closed**（不写，宁缺毋滥，**绝不回退正则直写**）。
 */

/** 缺省候选：带齐 `P0-7` 的结构字段（condition + 证据引用）——本文件测的是**其余**结构规则。 */
const 候选 = (over: Partial<MemoryCandidate> = {}): MemoryCandidate => ({
  key: 'k',
  content: '正文',
  memoryType: 'project',
  confidence: 0.6,
  action: 'admit',
  transferableTo: ['其它项目'],
  condition: '同类任务时',
  evidence: [{ id: 'u1', quote: '这是一条证据原文的连续子串' }],
  ...over,
})

describe('结构性硬闸（LLM 说了不算的那部分）', () => {
  it('admit 带非空 transferableTo ⇒ 放行（并把它留下来，供审计）', () => {
    const { admitted, rejected } = applyEssenceGate([候选({ transferableTo: ['别的仓库', '同类任务'] })])
    expect(rejected).toHaveLength(0)
    expect(admitted).toHaveLength(1)
    expect(admitted[0]!.transferableTo).toEqual(['别的仓库', '同类任务'])
  })

  it('★ admit 但答不出「可迁移到哪」⇒ **降级为 reject**（LLM 说 admit 不算数）', () => {
    for (const 坏 of [undefined, [], ['', '  ']]) {
      const { admitted, rejected } = applyEssenceGate([候选({ transferableTo: 坏 })])
      expect(admitted, JSON.stringify(坏)).toHaveLength(0)
      expect(rejected[0]!.reason).toContain('可迁移')
    }
  })

  it('★ 理由要能回灌（说清为什么被丢，而不是无声无息）', () => {
    const r1 = applyEssenceGate([候选({ transferableTo: [] })]).rejected[0]!
    expect(r1.key).toBe('k')
    expect(r1.reason.length).toBeGreaterThan(0)
  })

  it('reject 的候选不进 admit（LLM 明确不要的，理由原样留下）', () => {
    const { admitted, rejected } = applyEssenceGate([候选({ action: 'reject', reason: '事件性描述' })])
    expect(admitted).toHaveLength(0)
    expect(rejected[0]!.reason).toBe('事件性描述')
  })

  it('★ supersede ⇒ 放行**且**带着被取代的 key（写路径据此封口旧条目，不删正文）', () => {
    const { admitted } = applyEssenceGate([候选({ action: 'supersede', supersedesKey: 'test-cmd', transferableTo: ['本仓'] })])
    expect(admitted[0]!.supersedesKey).toBe('test-cmd')
  })

  it('★ supersede 但没给被取代的 key ⇒ 降级为 reject（说不清取代谁 = 说不清自己在改什么）', () => {
    const { admitted, rejected } = applyEssenceGate([候选({ action: 'supersede', supersedesKey: undefined })])
    expect(admitted).toHaveLength(0)
    expect(rejected[0]!.reason).toContain('取代')
  })

  it('supersede 取代**自己**（同 key）⇒ 降级为 reject（那是重复写，不是取代）', () => {
    const { admitted } = applyEssenceGate([候选({ key: 'a', action: 'supersede', supersedesKey: 'a' })])
    expect(admitted).toHaveLength(0)
  })

  it('正文为空/全空白 ⇒ 拒（不许写空记忆）', () => {
    expect(applyEssenceGate([候选({ content: '   ' })]).admitted).toHaveLength(0)
  })

  it('多条混在一起 ⇒ 逐条独立裁决（一条坏不连坐）', () => {
    const { admitted, rejected } = applyEssenceGate([
      候选({ key: 'ok1' }),
      候选({ key: 'bad', transferableTo: [] }),
      候选({ key: 'ok2', transferableTo: ['X'] }),
    ])
    expect(admitted.map((m) => m.key)).toEqual(['ok1', 'ok2'])
    expect(rejected.map((r) => r.key)).toEqual(['bad'])
  })

  // —— `P0-7`：证据结构是结构性硬闸（LLM 说了不算；逐字校验在 extractor 的 `verifyEvidence`）——
  it('★ 缺「适用条件」⇒ 降级 reject（说不清何时成立的不是知识）', () => {
    const { admitted, rejected } = applyEssenceGate([候选({ condition: undefined })])
    expect(admitted).toHaveLength(0)
    expect(rejected[0]!.reason).toContain('适用条件')
  })

  it('★ 没有证据引用 ⇒ reject；引用太短/太长 ⇒ reject', () => {
    const 无 = applyEssenceGate([候选({ evidence: [] })])
    expect(无.admitted).toHaveLength(0)
    expect(无.rejected[0]!.reason).toContain('证据引用')
    const 短 = applyEssenceGate([候选({ evidence: [{ id: 'u1', quote: '太短' }] })])
    expect(短.rejected[0]!.reason).toContain('太短')
    const 长 = applyEssenceGate([候选({ evidence: [{ id: 'u1', quote: 'x'.repeat(300) }] })])
    expect(长.rejected[0]!.reason).toContain('太长')
    const 多 = applyEssenceGate([候选({ evidence: Array.from({ length: 4 }, (_, i) => ({ id: `u${i + 1}`, quote: '这是一条证据原文的连续子串' })) })])
    expect(多.rejected[0]!.reason).toContain('最多 3 条')
  })

  it('★ 过闸的 admit 把 condition/evidence 原样留下（写路径要一起入库，供审计复核）', () => {
    const condition = '同类任务或同类改动时'
    const evidence = [{ id: 'u1', quote: '这是一条证据原文的连续子串' }]
    const { admitted } = applyEssenceGate([候选({ condition, evidence })])
    expect(admitted[0]!.condition).toBe(condition)
    expect(admitted[0]!.evidence).toEqual(evidence)
  })

  it('闸是纯函数：不改入参（判据直喂真形状）', () => {
    const 输入 = [候选({ transferableTo: ['A'] })]
    const 快照 = JSON.stringify(输入)
    applyEssenceGate(输入)
    expect(JSON.stringify(输入)).toBe(快照)
  })
})
