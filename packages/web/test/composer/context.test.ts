/**
 * 上下文/用量芯片（`composer/context.ts`）判据：分子两条来源**分得清**——
 * 实测取最近一次 `message/assistant` 的 `usage.promptTokens`，估算兜底取 `/tokens`（文案加 `~`）；
 * 分母（窗口）取不到就**不画芯片**，不猜一个数出来（旧 `page.js:2932-2934`）。
 */
import { describe, expect, it } from 'vitest'

import { contextChip, latestPromptTokens, snapshotTokens } from '../../src/composer/context.ts'
import { fakeEvent } from './fixtures.ts'

describe('latestPromptTokens', () => {
  it('取最近一次带 usage 的 assistant 事件（多个时取最后一个）', () => {
    const events = [
      fakeEvent({ type: 'message/assistant', seq: 1, usage: { promptTokens: 1000 } }),
      fakeEvent({ type: 'tool/result', seq: 2 }),
      fakeEvent({ type: 'message/assistant', seq: 3, usage: { promptTokens: 4200 } }),
    ]
    expect(latestPromptTokens(events)).toBe(4200)
  })

  it('没有 assistant / 没有 usage ⇒ null（不当作 0）', () => {
    expect(latestPromptTokens([])).toBeNull()
    expect(latestPromptTokens([fakeEvent({ type: 'message/user', seq: 1, content: 'hi' })])).toBeNull()
    expect(latestPromptTokens([fakeEvent({ type: 'message/assistant', seq: 1 })])).toBeNull()
    expect(latestPromptTokens([fakeEvent({ type: 'message/assistant', seq: 1, usage: { promptTokens: 'x' } })])).toBeNull()
  })
})

describe('snapshotTokens', () => {
  it('只认 {totalTokens:number}', () => {
    expect(snapshotTokens({ totalTokens: 1234 })).toBe(1234)
    expect(snapshotTokens({ totalTokens: 0 })).toBe(0)
  })

  it('形状不对/负数 ⇒ null（估算缺失不是 0）', () => {
    expect(snapshotTokens(null)).toBeNull()
    expect(snapshotTokens({})).toBeNull()
    expect(snapshotTokens({ totalTokens: -1 })).toBeNull()
    expect(snapshotTokens({ totalTokens: '12' })).toBeNull()
  })
})

describe('contextChip：实测与估算分得清', () => {
  it('有实测时用实测，文案不带 `~`', () => {
    const chip = contextChip({
      events: [fakeEvent({ type: 'message/assistant', seq: 1, usage: { promptTokens: 5000 } })],
      window: 10_000,
      estimate: 999_999,
    })
    expect(chip?.text).toBe('上下文 50%')
    expect(chip?.percent).toBe(50)
    expect(chip?.estimated).toBe(false)
    expect(chip?.title).toContain('最近一次请求的上下文')
    expect(chip?.title).toContain('5K')
    expect(chip?.title).toContain('窗口 10K')
  })

  it('没有实测时用估算兜底，数字前加 `~`（那个数是估的）', () => {
    const chip = contextChip({ events: [], window: 10_000, estimate: 2500 })
    expect(chip?.text).toBe('上下文 ~25%')
    expect(chip?.estimated).toBe(true)
    expect(chip?.title).toContain('估算')
  })

  it('分子分母缺一个就不画（null）', () => {
    expect(contextChip({ events: [], window: 10_000, estimate: null })).toBeNull()
    expect(contextChip({ events: [], window: null, estimate: 2500 })).toBeNull()
    expect(contextChip({ events: [], window: 0, estimate: 2500 })).toBeNull()
  })

  it('超过窗口封顶 100%（别印 137%）', () => {
    const chip = contextChip({
      events: [fakeEvent({ type: 'message/assistant', seq: 1, usage: { promptTokens: 20_000 } })],
      window: 10_000,
      estimate: null,
    })
    expect(chip?.percent).toBe(100)
    expect(chip?.text).toBe('上下文 100%')
  })
})
