import { describe, expect, it } from 'vitest'

import { 上下文百分比, 上下文绝对量, 上下文档位, 紧凑token, 解析上下文百分比 } from '../src/ctxUsage.ts'

/**
 * 上下文环形图（输入卡 `ctx` 读数，2026-11-20 用户口径：文字改成圆圈环形图）。
 * 判据：解析（容错/钳位）+ 颜色档（80/90 两个边界，帧 10 修订）。
 */
describe('解析上下文百分比', () => {
  it('从既有文案里取数；缺读数/坏读数回 null（不猜）', () => {
    expect(解析上下文百分比('ctx 42%')).toBe(42)
    expect(解析上下文百分比('ctx 0%')).toBe(0)
    expect(解析上下文百分比('ctx 12.5%')).toBe(12.5)
    expect(解析上下文百分比('ctx —')).toBeNull()
    expect(解析上下文百分比('ctx')).toBeNull()
    expect(解析上下文百分比('')).toBeNull()
  })

  it('越界钳到 0–100（后端异常读数不该把环画到满/负）', () => {
    expect(解析上下文百分比('ctx 140%')).toBe(100)
    expect(解析上下文百分比('ctx -5%')).toBe(0) // 负读数钳到 0（环不能画成负弧）
    expect(解析上下文百分比('ctx 5%')).toBe(5)
  })
})

describe('颜色档', () => {
  it('无读数 none / 正常 normal / ≥80 warn / ≥90 danger（边界含等号）', () => {
    expect(上下文档位(null)).toBe('none')
    expect(上下文档位(0)).toBe('normal')
    expect(上下文档位(79.9)).toBe('normal')
    expect(上下文档位(80)).toBe('warn')
    expect(上下文档位(89.9)).toBe('warn')
    expect(上下文档位(90)).toBe('danger')
    // 帧 10 的示例读数：62 中性 / 82 琥珀 / 94 红
    expect(上下文档位(94)).toBe('danger')
    expect(上下文档位(100)).toBe('danger')
  })
})

/**
 * **帧 08 ⑥：上下文环补绝对量**（`62% · 620k / 1M`）。
 * 数据来自最后一条 `context/report`；没有 window 就不编分母，只留 `ctx —`。
 */
describe('上下文水位读数（帧 08）', () => {
  it('★ 百分比 = tokens / window；没有 window 不猜', () => {
    expect(上下文百分比({ tokens: 620000, window: 1000000 })).toBe(62)
    expect(上下文百分比({ tokens: 26974, window: 1000000 })).toBeCloseTo(2.6974, 3)
    expect(上下文百分比({ tokens: 1000 })).toBeNull()
    expect(上下文百分比({ tokens: 1000, window: 0 })).toBeNull()
    // 越界钳位（水位可能因不同口径略高于 window）
    expect(上下文百分比({ tokens: 1200000, window: 1000000 })).toBe(100)
  })

  it('★ 紧凑 token：620000 → 620k、1000000 → 1M、26974 → 27k、999 原样', () => {
    expect(紧凑token(620000)).toBe('620k')
    expect(紧凑token(1000000)).toBe('1M')
    expect(紧凑token(26974)).toBe('27k')
    expect(紧凑token(9696)).toBe('9.7k')
    expect(紧凑token(999)).toBe('999')
  })

  it('★ 绝对量 = `已用 / 上限`；无 window ⇒ null（不写半截读数）', () => {
    expect(上下文绝对量({ tokens: 620000, window: 1000000 })).toBe('620k / 1M')
    expect(上下文绝对量({ tokens: 26974, window: 1000000 })).toBe('27k / 1M')
    expect(上下文绝对量({ tokens: 26974 })).toBeNull()
  })
})
