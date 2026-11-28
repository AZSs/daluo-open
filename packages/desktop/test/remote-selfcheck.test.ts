import { describe, expect, it } from 'vitest'

import { 判定远端根 } from '../../../scripts/remote-selfcheck.ts'

/**
 * **[AC-53] 远端自检的判定（`D-19`）**：核心那条不能只看「HTTP 200」——
 * **本机也有一份 `/workspaces`**，读到的根若是本机 cwd，说明请求打到了本机服务
 * （隧道没建 / 端口指错），这时"通过"是假的。
 */
describe('[AC-53] 远端自检：读到本机 cwd 必须判失败', () => {
  it('★ 读到远端路径 ⇒ 通', () => {
    const r = 判定远端根('/home/me/remote-repo', '/Users/me/local-repo')
    expect(r.ok).toBe(true)
    expect(r.步骤).toBe('无')
    expect(r.远端根).toBe('/home/me/remote-repo')
  })

  it('★ 读到的就是本机 cwd ⇒ **失败**（假通过的典型形态）', () => {
    const r = 判定远端根('/Users/me/local-repo', '/Users/me/local-repo')
    expect(r.ok).toBe(false)
    expect(r.步骤).toBe('读工作区')
    expect(r.说明).toContain('隧道或端口指错')
  })

  it('★ 没有 active / 空串 ⇒ 读工作区失败（不是"默认成功"）', () => {
    expect(判定远端根(undefined, '/x').ok).toBe(false)
    expect(判定远端根('   ', '/x').ok).toBe(false)
  })
})
