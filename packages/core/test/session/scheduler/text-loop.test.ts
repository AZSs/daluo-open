import { describe, expect, it } from 'vitest'

import { detectTextLoop, type FoldedTextRun } from '../../../src/session/scheduler/steps/text-loop.ts'

/** textLoop 检测纯函数（spec/scheduler.md 决策 4：不靠真 LLM，读 fold 态判重复）。 */

describe('detectTextLoop', () => {
  it('重复同一段文本 → 命中（triggerCount=3）', () => {
    const runs: FoldedTextRun[] = [
      { text: '我觉得可以先写一个工具', step: 1 },
      { text: '我觉得可以先写一个工具', step: 2 },
      { text: '我觉得可以先写一个工具', step: 3 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(true)
  })

  it('文本各异 → 未命中', () => {
    const runs: FoldedTextRun[] = [
      { text: '第一步', step: 1 },
      { text: '第二步', step: 2 },
      { text: '第三步', step: 3 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(false)
  })

  it('不足 triggerCount 条 → 未命中（不能太早误报）', () => {
    const runs: FoldedTextRun[] = [
      { text: '同一个', step: 1 },
      { text: '同一个', step: 2 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(false)
  })

  it('尾部重复但更早出现过不同文本 → 命中（连续最近 N 条）', () => {
    const runs: FoldedTextRun[] = [
      { text: '开头不同', step: 1 },
      { text: '死循环了', step: 2 },
      { text: '死循环了', step: 3 },
      { text: '死循环了', step: 4 },
    ]
    expect(detectTextLoop(runs, 3)).toBe(true)
  })

  it('triggerCount < 2 → 恒未命中（1 无循环语义）', () => {
    const runs: FoldedTextRun[] = [{ text: '只有一条', step: 1 }]
    expect(detectTextLoop(runs, 1)).toBe(false)
    expect(detectTextLoop(runs, 0)).toBe(false)
  })

  it('runs 为空 → 未命中（不崩溃）', () => {
    expect(detectTextLoop([], 3)).toBe(false)
  })
})
