import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  measureSync,
  configureSlowProbe,
  resetSlowProbe,
  slowProbeThresholdMs,
  SLOW_OP_DEFAULT_THRESHOLD_MS,
  type SlowOpRecord,
} from '../../src/perf/slow.ts'

/**
 * 慢操作探针（`G8-31`，`spec/perf-probe.md`）。
 *
 * 为什么单测它：这条判据的全部价值在「**默认零开销**」四个字上 —— 一个会偷偷调 `Date.now()` 的探针
 * 就是它要观测的那个问题。所以第一条判据直接拿 `Date.now` 的调用次数当证据。
 */
afterEach(() => {
  vi.restoreAllMocks()
  resetSlowProbe()
})

/** 真花掉 ms 的同步忙等（不用定时器——探针只测同步段）。 */
function busy(ms: number): number {
  const end = Date.now() + ms
  let n = 0
  while (Date.now() < end) n += 1
  return n
}

describe('measureSync：默认零开销', () => {
  it('★ 缺省（Infinity）⇒ 不记录，且**一次 Date.now 都不调**（零开销不是口号）', () => {
    const spy = vi.spyOn(Date, 'now')
    const got: SlowOpRecord[] = []
    const out = measureSync('x', () => 42)
    expect(out, '返回值原样透传').toBe(42)
    expect(got).toEqual([])
    expect(slowProbeThresholdMs()).toBe(SLOW_OP_DEFAULT_THRESHOLD_MS)
    expect(spy, '默认路径连时钟都不读').not.toHaveBeenCalled()
  })
})

describe('measureSync：只在真慢时才付代价', () => {
  it('★ 超阈 ⇒ 记一条（label / ms / 第一帧**非本文件**的调用者）；没超阈 ⇒ 一条都不记', () => {
    const got: SlowOpRecord[] = []
    configureSlowProbe({ thresholdMs: 20, sink: (r) => got.push(r) })
    measureSync('fast', () => 1)
    expect(got, '没超阈 ⇒ 不记').toEqual([])
    measureSync('slow', () => busy(35))
    expect(got).toHaveLength(1)
    expect(got[0]!.label).toBe('slow')
    expect(got[0]!.ms).toBeGreaterThanOrEqual(20)
    // 调用者必须指向**外面**。注意这里**不**断言「就是本测试文件」：vitest 会内联测试体，
    // 于是栈上的第一帧外部位置可能落在 runner 里 —— 那是**测试环境**的形态，不是产品形态。
    // 可判定且有意义的不变量是：读得出位置、且**不在探针自己里面**（否则报警等于没报）。
    expect(got[0]!.caller).toMatch(/:\d+:\d+$/)
    expect(got[0]!.caller).not.toContain('perf/slow.')
  })

  it('★ 重入守卫：sink 里再调 measureSync **不递归**（否则「日志慢 ⇒ 写日志 ⇒ 再测」自激）', () => {
    const got: SlowOpRecord[] = []
    configureSlowProbe({
      thresholdMs: 10,
      sink: (r) => {
        got.push(r)
        measureSync('nested', () => busy(20)) // 真慢，但应被守卫挡下
      },
    })
    measureSync('outer', () => busy(20))
    expect(got.map((r) => r.label), '只有外层那一条').toEqual(['outer'])
  })

  it('★ 坏配置不当 0：NaN / 0 / 负数 ⇒ 回落到「不测」（配错了应该什么都不报）', () => {
    for (const bad of [Number.NaN, 0, -5, Number.POSITIVE_INFINITY]) {
      resetSlowProbe()
      const got: SlowOpRecord[] = []
      configureSlowProbe({ thresholdMs: bad, sink: (r) => got.push(r) })
      expect(slowProbeThresholdMs()).toBe(SLOW_OP_DEFAULT_THRESHOLD_MS)
      measureSync('x', () => busy(5))
      expect(got).toEqual([])
    }
  })
})
