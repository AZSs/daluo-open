import { describe, expect, it } from 'vitest'

import { 端类型Of, 端类型文案 } from '../../src/skill/surface.ts'

/**
 * 改动 → 该驱动的端（`spec/verify.md` AC-4）。
 *
 * 判据的实质：**不默认按 web 驱动**（那会给出与改动无关的「证据」），纯文档改动要能得出 SKIP。
 */

describe('[AC-4] 端类型判定', () => {
  it('[AC-4] 前端/样式改动 ⇒ web；CLI ⇒ terminal；桌面 ⇒ desktop；普通库 ⇒ library', () => {
    expect(端类型Of(['packages/web/src/components/Thread.tsx']).surfaces).toEqual(['web'])
    expect(端类型Of(['packages/cli/src/tui/screen.ts']).surfaces).toEqual(['terminal'])
    expect(端类型Of(['packages/desktop/src/main.ts']).surfaces).toContain('desktop')
    expect(端类型Of(['packages/core/src/skill/hooks.ts']).surfaces).toEqual(['library'])
  })

  it('[AC-4] 纯文档/纯类型声明 ⇒ skippable（结论应是 SKIP，不是硬跑一轮）', () => {
    const plan = 端类型Of(['docs/guide.md', 'packages/core/src/types.d.ts'])
    expect(plan.skippable).toBe(true)
    expect(端类型文案(plan)).toContain('SKIP')
  })

  it('[AC-4] 一个改动同时碰多端 ⇒ 都列出来（不合并成「按 web 看」）', () => {
    const plan = 端类型Of(['packages/web/src/a.tsx', 'packages/cli/src/chat.ts'])
    expect(plan.surfaces).toEqual(['web', 'terminal'])
    expect(端类型文案(plan)).toBe('web + terminal')
  })

  it('[AC-4] 判不准的路径不默认成 web（宁可 library）', () => {
    expect(端类型Of(['scripts/tool.ts']).surfaces).toEqual(['library'])
  })
})
