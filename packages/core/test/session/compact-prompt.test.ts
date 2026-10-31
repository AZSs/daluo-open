import { describe, expect, it } from 'vitest'

import {
  SUMMARY_MAX_TOKENS_CLAMP_BELOW,
  SUMMARY_WINDOW_SAFETY_TOKENS,
  摘要maxTokens,
} from '../../src/session/compact-prompt.ts'

/**
 * 压缩摘要请求的 **max_tokens 按剩余窗口夹紧**（2026-10-31，P2 小加固，上游 kimi `68a283894`）。
 *
 * 缺陷对象：摘要请求此前**不传** `max_tokens`（一个**有据**的旧决策：怕截断把关键路径逼回
 * ruleSummary）。但那条决策漏了另一头：接近窗口上限时 provider 按默认上限生成可能**超过剩余
 * 上下文** ⇒ 400 ⇒ 静默回落规则摘要——恰在最需要智能摘要时降级，且白付一次请求。
 *
 * 口径（两段式，正常路径逐字不变）：剩余充裕 ⇒ **不设上限**（保留旧决策）；剩余窄于 8K ⇒
 * 夹紧到剩余；剩余连一次像样的摘要都放不下 ⇒ **别发**（`0`），直接走规则兜底。
 */

describe('摘要 max_tokens 夹紧（2026-10-31）', () => {
  it('★ 剩余充裕 ⇒ undefined（正常路径不硬编码上限，旧决策保留）', () => {
    expect(摘要maxTokens(120_000)).toBeUndefined()
    expect(摘要maxTokens(SUMMARY_MAX_TOKENS_CLAMP_BELOW)).toBeUndefined()
  })

  it('★ 剩余窄于阈值 ⇒ 夹紧到剩余（不是固定上限）', () => {
    expect(摘要maxTokens(4_676)).toBe(4_676)
    expect(摘要maxTokens(SUMMARY_MAX_TOKENS_CLAMP_BELOW - 1)).toBe(SUMMARY_MAX_TOKENS_CLAMP_BELOW - 1)
  })

  it('★ 剩余放不下一次像样的摘要 ⇒ 0（别发必 400 的请求，直接规则兜底）', () => {
    expect(摘要maxTokens(0)).toBe(0)
    expect(摘要maxTokens(-50)).toBe(0)
    expect(摘要maxTokens(100)).toBe(0) // < 256：摘要短到没意义，不如省这次调用
  })

  it('安全余量是正数（max_tokens 之外还要留 prompt 之外的开销）', () => {
    expect(SUMMARY_WINDOW_SAFETY_TOKENS).toBeGreaterThan(0)
  })
})
