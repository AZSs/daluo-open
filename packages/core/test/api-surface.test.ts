import { describe, expect, it } from 'vitest'

import { buildSnapshot, computeSurface, diffSurfaces, readSnapshot } from '../../../scripts/api-surface.ts'

/**
 * 公开面快照（能力差距审计 A3 后半；参考 codex 的手写清单 + 漂移测试，但改为**编译器生成**）。
 *
 * 要锁死的性质：①`packages/core/src/index.ts` 的导出面**任何变化**都必须在
 * `api-surface.json` 里留下显式 diff（改名 / 改 kind / 增删都算）；
 * ②编译器视角与运行时视角**互证**（TS 枚举的 value+both 必须等于 `import` 后
 * `Object.keys()` 的条数）——两者不一致说明有一侧在说谎。
 */
describe('公开面快照', () => {
  it('★ index.ts 的导出面与提交的快照一致（变化必须是一次可评审的 diff）', () => {
    const actual = buildSnapshot()
    const expected = readSnapshot()
    const diff = diffSurfaces(expected.exports, actual.exports)
    expect(
      diff,
      `公开面变了（${diff.length} 处）。若是有意的：跑 \`npm run api:surface\` 更新快照，并把这次 diff 写进提交说明。\n${diff.join('\n')}`,
    ).toEqual([])
    expect(actual.count).toBe(expected.count)
  }, 30_000) // 显式放宽：本用例起一次 TS compiler（单跑 ~0.7–2.3s），全量并发下会超 5s 默认上限（真被拦过一次）

  it('★ 编译器视角 ↔ 运行时视角互证：value + both 必须等于真实 import 的导出条数', async () => {
    const entries = computeSurface()
    const compilerValueCount = entries.filter((e) => e.kind !== 'type').length
    const runtime = await import('../src/index.ts')
    const runtimeCount = Object.keys(runtime).length
    expect(compilerValueCount).toBe(runtimeCount)
  }, 30_000)

  it('快照覆盖运行时看不见的类型导出，并区分 kind', () => {
    const entries = computeSurface()
    const types = entries.filter((e) => e.kind === 'type').map((e) => e.name)
    // 纯类型（interface / type alias）：`Object.keys()` 里没有，只有编译器枚举得到
    expect(types.length).toBeGreaterThan(50)
    expect(types).toContain('RunInput')
    // zod 单一来源的符号：同名既是值（schema 常量）又是类型（z.infer）→ kind=both
    const both = entries.filter((e) => e.kind === 'both').map((e) => e.name)
    expect(both).toContain('SessionEvent')
  }, 30_000)

  it('diffSurfaces 能报出增删改三种变化（快照机制本身要可靠）', () => {
    const base = [{ name: 'A', kind: 'value' as const }, { name: 'B', kind: 'type' as const }]
    const changed = [{ name: 'B', kind: 'both' as const }, { name: 'C', kind: 'value' as const }]
    const diff = diffSurfaces(base, changed)
    expect(diff.join('\n')).toContain('- 删除：A')
    expect(diff.join('\n')).toContain('~ 种类变化：B')
    expect(diff.join('\n')).toContain('+ 新增：C')
  })
})
