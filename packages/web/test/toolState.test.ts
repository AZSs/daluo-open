import { describe, expect, it } from 'vitest'

import { 显示态, 状态文案 } from '../src/toolState.ts'

/**
 * **[AC-64] 工具显示态（`D-29`）**：重启后会话最后一条是 `tool/intent` 无 `tool/result`
 * （进程被杀在工具半路）。照 `state === 'running'` 渲染会**永远显示「进行中」**，
 * 用户看到的是"发了没反应"（真实现场：`s-1795869461263` 的 seq=76）。
 */
describe('[AC-64] 进行中 vs 中断', () => {
  it('★ 投影说 running，但这一轮没在跑 ⇒ **中断**（不是进行中）', () => {
    expect(显示态('running', false)).toBe('interrupted')
    expect(状态文案('interrupted')).toBe('中断')
  })

  it('★ 真的在跑 ⇒ 进行中', () => {
    expect(显示态('running', true)).toBe('running')
    expect(状态文案('running')).toBe('进行中')
  })

  it('★ 完成 / 失败不受影响', () => {
    expect(显示态('done', false)).toBe('ok')
    expect(显示态('error', false)).toBe('err')
    expect(显示态('error', true)).toBe('err')
  })

  it('★ 文案只有四个（不许出现第五种含糊态）', () => {
    const 全 = ['ok', 'err', 'running', 'interrupted'] as const
    expect(全.map(状态文案)).toEqual(['完成', '失败', '进行中', '中断'])
  })
})
