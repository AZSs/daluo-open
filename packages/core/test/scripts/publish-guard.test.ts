import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { 判定发布防护, 自检 } from '../../../../scripts/check-publish-guard.ts'

/**
 * issue #72：9 个包没有 `private`（只有 cli/core 带 publishConfig）⇒ 一次手滑的 `npm publish`
 * 会把内部协议层/上游 fork 发到公共 registry。判据：非 private 包必须有 publishConfig（registry+access）
 * 与 LICENSE；其余一律 private（npm 自己会拒发布）。
 */
describe('发布防护（issue #72）', () => {
  it('★ 内建自检：合法样本不红、违规样本必红', () => {
    expect(自检()).toBeUndefined()
  })

  it('★ 判定：private 一律通过；非 private 缺 registry/access/LICENSE 各报一条', () => {
    expect(判定发布防护([{ 目录: 'a', manifest: { name: '@t/a', private: true }, 有License: false }])).toEqual([])
    expect(判定发布防护([{
      目录: 'b',
      manifest: { name: '@t/b', publishConfig: { registry: 'https://registry.npmjs.org/', access: 'public' } },
      有License: true,
    }])).toEqual([])
    const 问题 = 判定发布防护([{ 目录: 'c', manifest: { name: '@t/c' }, 有License: false }])
    expect(问题.some((p) => p.detail.includes('publishConfig.registry'))).toBe(true)
    expect(问题.some((p) => p.detail.includes('access'))).toBe(true)
    expect(问题.some((p) => p.detail.includes('LICENSE'))).toBe(true)
  })

  it('★ 真实仓：全部非 private 包都合规（内部包已 `"private": true`）', () => {
    const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
    const 条目s = readdirSync(join(仓根, 'packages'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const dir = join(仓根, 'packages', d.name)
        const manifestPath = join(dir, 'package.json')
        if (!existsSync(manifestPath)) return undefined
        return { 目录: d.name, manifest: JSON.parse(readFileSync(manifestPath, 'utf8')) as never, 有License: existsSync(join(dir, 'LICENSE')) }
      })
      .filter((x): x is { 目录: string; manifest: never; 有License: boolean } => x !== undefined)
    expect(条目s.length).toBeGreaterThanOrEqual(10)
    expect(判定发布防护(条目s)).toEqual([])
  })
})
