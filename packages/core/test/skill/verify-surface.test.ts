import { describe, expect, it } from 'vitest'

import { 端类型Of, 端类型文案 } from '../../src/skill/surface.ts'

/**
 * 改动 → 该驱动的端（`spec/verify.md` AC-4）。
 *
 * 判据一律用**精确数组**：`toContain` 会掩盖「desktop 的 main.ts 被同时判成 terminal」这类多余驱动。
 */

describe('[AC-4] 端类型判定', () => {
  it('[AC-4] 前端/样式 ⇒ 仅 web；CLI ⇒ 仅 terminal；desktop 的 main.ts ⇒ 仅 desktop；普通库 ⇒ library', () => {
    expect(端类型Of(['packages/web/src/components/Thread.tsx']).surfaces).toEqual(['web'])
    expect(端类型Of(['packages/cli/src/tui/screen.ts']).surfaces).toEqual(['terminal'])
    expect(端类型Of(['packages/desktop/src/main.ts']).surfaces).toEqual(['desktop'])
    expect(端类型Of(['packages/core/src/skill/hooks.ts']).surfaces).toEqual(['library'])
  })

  it('[AC-4] 测试/夹具/dist 改动不驱动运行时：只剩测试时判 SKIP', () => {
    expect(端类型Of(['packages/cli/test/chat.test.ts', 'packages/web/test/a.test.tsx', 'packages/web/dist/index.html']).skippable).toBe(true)
    // 产品源码 + 测试：只按产品源码判面
    expect(端类型Of(['packages/web/src/a.tsx', 'packages/web/test/a.test.tsx']).surfaces).toEqual(['web'])
  })

  it('[AC-4] 纯文档/纯类型声明 ⇒ skippable（结论应是 SKIP，不是硬跑一轮）', () => {
    const plan = 端类型Of(['docs/guide.md', 'packages/core/src/types.d.ts'])
    expect(plan.skippable).toBe(true)
    expect(端类型文案(plan)).toContain('SKIP')
  })

  it('[AC-4] 一个改动同时碰多端 ⇒ 按 web → terminal → desktop 排序，不合并', () => {
    const plan = 端类型Of(['packages/desktop/src/main.ts', 'packages/cli/src/chat.ts', 'packages/web/src/a.tsx'])
    expect(plan.surfaces).toEqual(['web', 'terminal', 'desktop'])
    expect(端类型文案(plan)).toBe('web + terminal + desktop')
  })

  it('[AC-4] scripts/*.ts 是终端入口（本仓用 node 直跑），不是 library', () => {
    expect(端类型Of(['scripts/tool.ts']).surfaces).toEqual(['terminal'])
  })

  it('[AC-4] desktop 的 renderer 既是 web 又属桌面壳：两端都列出', () => {
    expect(端类型Of(['packages/desktop/src/renderer/app.tsx']).surfaces).toEqual(['web', 'desktop'])
  })
})
