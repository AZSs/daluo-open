import { describe, expect, it } from 'vitest'

import {
  buildEvidencePack,
  renderEvidencePack,
  verifyEvidence,
  QUOTE_MAX_CHARS,
  QUOTE_MIN_CHARS,
} from '../src/evidence.ts'

/**
 * **证据包 + 引用校验**（`P0-7`，spec/a4-memory.md 演进「证据结构」）。
 *
 * 判据：①证据包只收「能当依据的」（用户原话 + 工具输出；动态上下文块与助手发言不算）；
 * ②`quote` 必须是证据原文的**连续子串**——伪造/改写/跨条拼接一律拒（这是「凭什么记」的机器判据）；
 * ③用户/反馈类必须引到用户原话；④长度与条数有界（太短无法核对、太长等于整段抄）。
 */

const 用户 = (text: string) => ({ role: 'user' as const, content: text })
const 助手 = (text: string) => ({ role: 'assistant' as const, content: [{ type: 'text' as const, text }] })

describe('buildEvidencePack：只收「能当依据的」', () => {
  it('★ 用户原话进包（u1,u2…），工具输出进包（t1…），动态上下文块与助手发言不进', () => {
    const items = buildEvidencePack({
      messages: [
        用户('以后装依赖都走 pnpm'),
        { role: 'user', content: '[context:date]\n当前日期：2026-11-19', source: 'context' },
        助手('好的，我记住了'),
        用户('构建用 npm run build'),
      ],
      toolResults: [{ toolCallId: 'c1', toolName: 'bash', text: 'pnpm install ok' }],
    })
    expect(items.map((i) => i.id)).toEqual(['u1', 'u2', 't1'])
    expect(items[0]).toMatchObject({ kind: 'user', text: '以后装依赖都走 pnpm' })
    expect(items[1]).toMatchObject({ kind: 'user', text: '构建用 npm run build' })
    expect(items[2]).toMatchObject({ kind: 'tool', label: '工具输出（bash）' })
    expect(items.map((i) => i.text).join('\n')).not.toContain('当前日期')
    expect(renderEvidencePack(items)).toContain('[u1] 用户:')
  })

  it('超过上限时截断并如实标注（引用范围只到包里的文本）', () => {
    const items = buildEvidencePack({ messages: [用户('长'.repeat(5_000))] })
    expect(items[0]!.text).toContain('已截断')
    expect(items[0]!.text.length).toBeLessThan(5_000)
  })
})

describe('verifyEvidence：引用必须逐字来自证据', () => {
  const items = buildEvidencePack({
    messages: [用户('以后装依赖都走 pnpm，不要用 npm')],
    toolResults: [{ toolCallId: 'c1', toolName: 'bash', text: 'pnpm install 成功，npm 未使用' }],
  })

  it('★ 合法引用（连续子串）⇒ 通过', () => {
    expect(verifyEvidence([{ id: 'u1', quote: '以后装依赖都走 pnpm' }], items, 'project')).toBeUndefined()
  })

  it('★ 伪造 quote（不在原文里）⇒ 拒；改写/拼接也拒', () => {
    expect(verifyEvidence([{ id: 'u1', quote: '以后装依赖都用 yarn 吧' }], items, 'project')).toContain('不是证据原文')
    expect(verifyEvidence([{ id: 'u1', quote: '以后装依赖 都走 pnpm' }], items, 'project')).toContain('不是证据原文')
    // 跨条拼接：前半来自 u1、后半来自 t1 ⇒ 不是任何一条的连续子串
    expect(verifyEvidence([{ id: 'u1', quote: '以后装依赖都走 pnpm，pnpm install 成功' }], items, 'project')).toContain('不是证据原文')
  })

  it('★ 未知 id / 空引用 / 条数越界 ⇒ 拒', () => {
    expect(verifyEvidence([{ id: 'u9', quote: '以后装依赖都走 pnpm' }], items, 'project')).toContain('不在本次证据包')
    expect(verifyEvidence([], items, 'project')).toContain('没有证据引用')
    const 多条 = Array.from({ length: 4 }, () => ({ id: 'u1', quote: '以后装依赖都走 pnpm' }))
    expect(verifyEvidence(多条, items, 'project')).toContain('最多 3 条')
  })

  it('★ 长度有界：太短（<8）无法核对；太长（>240）等于整段抄', () => {
    expect(verifyEvidence([{ id: 'u1', quote: '走 pnpm' }], items, 'project')).toContain('太短')
    const 超长 = buildEvidencePack({ messages: [用户('x'.repeat(500))] })
    expect(verifyEvidence([{ id: 'u1', quote: 'x'.repeat(QUOTE_MAX_CHARS + 1) }], 超长, 'project')).toContain('太长')
    expect(QUOTE_MIN_CHARS).toBe(8)
  })

  it('★ 用户/反馈类必须引到用户原话（只靠工具输出拒）', () => {
    expect(verifyEvidence([{ id: 't1', quote: 'pnpm install 成功' }], items, 'user')).toContain('用户原话')
    expect(verifyEvidence([{ id: 't1', quote: 'pnpm install 成功' }], items, 'project')).toBeUndefined()
  })
})
