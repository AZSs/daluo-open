import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { 判定体积, 读tracked, 自检, type 体积账本 } from '../../../../scripts/check-tracked-budget.ts'

/**
 * issue #72：`.scratch/` 占 tracked 体积约 68%，而现有清理机制都不看「目录总量」。判据：全仓总量 +
 * 分项目录上限（`git ls-files` 的真 tracked 文件），超限时指出该清哪个目录。
 */
describe('tracked 体积闸（issue #72）', () => {
  it('★ 内建自检：合法样本不红、违规样本必红', () => {
    expect(自检()).toBeUndefined()
  })

  it('★ 判定：总量/分项各自独立报，超限带 scope 名', () => {
    const 账本: 体积账本 = { redline: { totalBytes: 1_000 }, scopes: { '.scratch/': 100 } }
    expect(判定体积([{ 路径: 'a.ts', bytes: 10 }], 账本)).toEqual([])
    const 问题 = 判定体积([{ 路径: '.scratch/x.bin', bytes: 2_000 }], 账本)
    expect(问题.map((p) => p.kind).sort()).toEqual(['scope-over', 'total-over'])
    expect(问题.find((p) => p.kind === 'scope-over')?.scope).toBe('.scratch/')
  })

  it('★ 模式账：`spec/*-history.md` 单独一本账，不再算进 `spec/` 正文', () => {
    const 账本: 体积账本 = {
      redline: { totalBytes: 1_000_000 },
      scopes: { 'spec/': 100 },
      patterns: { 'spec/*-history.md': 50 },
    }
    // 正文 80 + history 40：正文在 100 内、history 在 50 内 ⇒ 两本都过（history **不**算进正文那本）
    expect(判定体积([{ 路径: 'spec/a.md', bytes: 80 }, { 路径: 'spec/x-history.md', bytes: 40 }], 账本)).toEqual([])
    // history 再加 20 ⇒ 只报模式账，不连带正文账
    const 问题 = 判定体积([{ 路径: 'spec/a.md', bytes: 80 }, { 路径: 'spec/x-history.md', bytes: 60 }], 账本)
    expect(问题.map((p) => [p.kind, p.scope])).toEqual([['pattern-over', 'spec/*-history.md']])
    // 别的目录的同名文件不算（`*` 只在同一层内展开）
    expect(判定体积([{ 路径: 'packages/core/x-history.md', bytes: 60 }], 账本)).toEqual([])
  })

  it('★ 真实仓：当前 tracked 体积在账本上限内（上限只降不升）', () => {
    const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
    const 账本 = JSON.parse(readFileSync(join(仓根, 'scripts', 'tracked-budget.json'), 'utf8')) as 体积账本
    expect(判定体积(读tracked(仓根), 账本)).toEqual([])
  })

  it('★ 负控：往 `.scratch/` 再加 10MB 会超限（账本上限留 ~5MB 余量）', () => {
    const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
    const 账本 = JSON.parse(readFileSync(join(仓根, 'scripts', 'tracked-budget.json'), 'utf8')) as 体积账本
    const 条目s = 读tracked(仓根)
    条目s.push({ 路径: '.scratch/新增调研.bin', bytes: 10 * 1024 * 1024 })
    const 问题 = 判定体积(条目s, 账本)
    expect(问题.some((p) => p.kind === 'scope-over' && p.scope === '.scratch/')).toBe(true)
  })
})
