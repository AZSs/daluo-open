import { describe, expect, it } from 'vitest'

import { probeVerdict } from '../../src/core/version.ts'

/**
 * 变更条探针判定的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 的「变更条」那一条；旧判据按 `version-core` 标记切
 * `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 四档 same/changed/gone/unknown：探不到不谎报（探针失败 ≠ 文件变更；版本没拿到 ≠ 变更）。
 */
describe('变更条：探针判定（version-core）', () => {
  it('★ 探针判定是纯函数：same/changed/gone/unknown 四档，探不到不谎报', () => {
    expect(probeVerdict(200, 5, 5)).toBe('same')
    expect(probeVerdict(200, 6, 5)).toBe('changed')
    expect(probeVerdict(404, undefined, 5)).toBe('gone')
    expect(probeVerdict(500, 5, 5), '探针失败 ≠ 文件变更（不吓人）').toBe('unknown')
    expect(probeVerdict(200, undefined, 5), '版本没拿到 ≠ 变更').toBe('unknown')
    expect(probeVerdict(200, 5, undefined), '没记到打开时的版本 ⇒ 不比对（首帧没回 version 时不出条）').toBe('unknown')
  })
})
