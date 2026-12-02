import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

import { 时长预警行 } from '../src/budget-notice.ts'

/**
 * 时长预算预警的 CLI 出口（`spec/budget-duration-observability.md`，2026-12-02）：一行 stderr，说清「用了几成、还剩多久、
 * 到点在回合边界停不中途打断」。纯函数 + 源码级接线（`daluo run` 真的把这个回调交给了 runner）。
 */
describe('时长预算预警的 CLI 提示行（spec/budget-duration-observability.md）', () => {
  it('[AC-7] ★ 一行说清：百分比、已用 / 预算 / 剩余、到点在回合边界停不中途打断、外部硬超时留余量', () => {
    const 行 = 时长预警行({ limitMs: 600_000, elapsedMs: 500_000, remainingMs: 100_000, threshold: 0.8 })
    expect(行).toContain('80%')
    expect(行).toContain('已用 8 分 20 秒 / 预算 10 分 0 秒')
    expect(行).toContain('剩 1 分 40 秒')
    expect(行).toContain('回合边界')
    expect(行).toContain('不会中途打断')
    expect(行).toContain('20–30%')
    expect(行.split('\n')).toHaveLength(1) // 一行
  })

  it('[AC-7] ★ 接线（源码级）：daluo run 把 onBudgetWarning 交给 runner，并走 时长预警行（库里会印、命令不传 = 假绿）', async () => {
    const src = await readFile(new URL('../src/run.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/onBudgetWarning: \(warning\) => console\.error\(时长预警行\(warning\)\)/)
  })
})
