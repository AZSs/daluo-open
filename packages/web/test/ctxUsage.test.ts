import { describe, expect, it } from 'vitest'

import { 上下文档位, 解析上下文百分比 } from '../src/ctxUsage.ts'

/**
 * 上下文环形图（输入卡 `ctx` 读数，2026-11-20 用户口径：文字改成圆圈环形图）。
 * 判据：解析（容错/钳位）+ 颜色档（80/95 两个边界）。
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
  it('无读数 none / 正常 normal / ≥80 warn / ≥95 danger（边界含等号）', () => {
    expect(上下文档位(null)).toBe('none')
    expect(上下文档位(0)).toBe('normal')
    expect(上下文档位(79.9)).toBe('normal')
    expect(上下文档位(80)).toBe('warn')
    expect(上下文档位(94.9)).toBe('warn')
    expect(上下文档位(95)).toBe('danger')
    expect(上下文档位(100)).toBe('danger')
  })
})
