import { describe, expect, it } from 'vitest'

import { pathOfInput, relToRoot } from '../../src/core/tree.ts'

/**
 * 工具行「看文件」的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据把 `icons-core` + `classify-core` +
 * `tree-core` 一起切出来再 `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：①只认**结构化入参**（path / file_path / notebook_path + line / start_line / offset），
 * **不从正文猜路径**；②绝对路径 → 工作区相对（不在工作区内就原样交给服务端路径门去拒）。
 */
describe('片④续：工具行的「看文件」纯函数', () => {
  it('★ 工具行的「看文件」：只认结构化入参，行号取整、缺行号给 0', () => {
    expect(pathOfInput({ path: '/w/a.ts', line: 12 })).toEqual({ path: '/w/a.ts', line: 12 })
    expect(pathOfInput({ file_path: '/w/b.py' }), '没有行号 ⇒ 0（不假装知道）').toEqual({ path: '/w/b.py', line: 0 })
    expect(pathOfInput({ command: 'cat /etc/passwd' }), '**不从正文猜路径**').toBe(null)
    expect(pathOfInput({ path: '' })).toBe(null)
    expect(pathOfInput(null)).toBe(null)
    expect(pathOfInput({ path: 'x', offset: 3.7 }), '行号取整').toEqual({ path: 'x', line: 3 })
    expect(relToRoot('/w/sub/a.ts', '/w')).toBe('sub/a.ts')
    expect(relToRoot('/w', '/w')).toBe('')
    expect(relToRoot('/elsewhere/a.ts', '/w'), '不在工作区内就原样交给服务端路径门去拒').toBe('/elsewhere/a.ts')
  })
})
