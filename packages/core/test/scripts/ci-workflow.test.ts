import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * issue #55：仓库没有 CI，全部门禁只在 `.husky/pre-commit` ⇒ `git commit --no-verify` 一次绕过。
 * 这条判据盯住 workflow **还在、且跑的是本地同一条链**（删掉/换成正向假绿都当场红）。
 */
describe('仓库级 CI（issue #55）', () => {
  const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
  const 文本 = readFileSync(join(仓根, '.github', 'workflows', 'check.yml'), 'utf8')

  it('★ 触发面：push master + pull_request（PR 上能看到结论）', () => {
    expect(文本).toMatch(/pull_request:/)
    expect(文本).toMatch(/branches:\s*\[master\]/)
  })

  it('★ 跑的是本地同一条链：npm ci → npm run build → npm run check', () => {
    expect(文本).toMatch(/run:\s*npm ci/)
    expect(文本, 'web 产物是 serve 判据的依赖，必须先 build').toMatch(/run:\s*npm run build/)
    expect(文本).toMatch(/run:\s*npm run check/)
    // 顺序：ci 在 build 前、build 在 check 前（写反会用到旧/空的 node_modules 或空的 web dist）。
    // **只看 `- run:` 行**：文件头注释里也提到这些命令，用全文 indexOf 会被注释带偏（自审抓到）。
    const 步骤 = 文本.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- run:')).join('\n')
    expect(步骤.indexOf('npm ci')).toBeLessThan(步骤.indexOf('npm run build'))
    expect(步骤.indexOf('npm run build')).toBeLessThan(步骤.indexOf('npm run check'))
  })
})
