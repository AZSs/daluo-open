import { describe, expect, it } from 'vitest'

import { TokenEstimator } from '../../src/session/token-estimator.ts'

describe('TokenEstimator（usage 自校准）', () => {
  it('默认 0.25（4 字符/token）估算', () => {
    const e = new TokenEstimator()
    expect(e.estimateChars(100)).toBe(25)
    expect(e.tokensPerChar).toBeCloseTo(0.25)
  })

  it('observe 实测高比值 → EMA 平滑抬升', () => {
    const e = new TokenEstimator()
    e.observe(100, 50) // 实测 0.5
    expect(e.tokensPerChar).toBeCloseTo(0.25 * 0.7 + 0.5 * 0.3, 5)
    e.observe(100, 100) // 继续高
    expect(e.tokensPerChar).toBeGreaterThan(0.3)
  })

  it('比值夹取 + 无效观测忽略', () => {
    const e = new TokenEstimator()
    e.observe(100, 1000) // 实测 10 → 夹到 1
    expect(e.tokensPerChar).toBeLessThanOrEqual(1)
    e.observe(0, 5) // chars=0 忽略
    e.observe(5, 0) // tokens=0 忽略
    expect(e.tokensPerChar).toBeGreaterThan(0)
  })
})
