import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { MIN_接线点, 校验接线, 自检, 接线点们, 禁止出现 } from '../../../../scripts/check-desktop-wiring.ts'

/**
 * **[AC-30] 桌面壳接线门（U-32）**：纯函数层判据再全，也管不到「接线还在不在」——
 * 审查者实测**把 `will-navigate` + `setWindowOpenHandler` 整段删掉，70 条判据仍然全绿**。
 * 这条闸只回答一个很窄的问题：那些"必须有"的接线点在不在。
 */
describe('[AC-30] 桌面壳接线门：接线点存在性（U-32）', () => {
  const 全文 = (): string => 接线点们.flatMap((p) => [...p.必须含]).join('\n')

  it('★ 闸自检：好样本绿；缺一段 / 出现禁用项 / 读不到 都必须被抓到', () => {
    expect(自检(), '★ 自检不过 = 闸自己坏了').toBe(true)
  })

  it('★ 缺任何一个接线点 ⇒ `missing` 并点名（点名要含文件与那一段文本）', () => {
    const 目标 = 接线点们[0]!
    const 片段 = 目标.必须含[0]!
    const v = 校验接线((f) => (f === 目标.文件 ? 全文().replace(片段, '') : 全文()))
    expect(v.some((x) => x.kind === 'missing')).toBe(true)
    expect(v.map((x) => x.detail).join('\n')).toContain(片段)
  })

  it('★ 一票否决真的生效（`nodeIntegration: true` / `sandbox: false` / 死通道 / 暴露 ipcRenderer）', () => {
    for (const 禁 of 禁止出现) {
      const v = 校验接线((f) => (f === 禁.文件 ? `${全文()}\n${禁.文本}` : 全文()))
      expect(v.some((x) => x.kind === 'forbidden'), `没抓到 ${禁.文本}`).toBe(true)
    }
  })

  it('★ 清单下限：少于下限 ⇒ `unreadable`（空扫永远绿不算通过）', () => {
    expect(接线点们.length).toBeGreaterThanOrEqual(MIN_接线点)
  })

  it('★ 真跑本仓 ⇒ exit 0（接线点都在）', () => {
    const 码 = (() => {
      try {
        execFileSync('node', ['scripts/check-desktop-wiring.ts'], { cwd: process.cwd(), stdio: 'pipe' })
        return 0
      } catch (e) {
        return (e as { status?: number }).status ?? -1
      }
    })()
    expect(码, '★ 真仓接线点缺失 —— 去补接线或改清单（但先想清楚是哪种）').toBe(0)
  })

  it('★ `--fault` ⇒ exit 1（`check:gates` 的 G2 靠它证明这闸真能红）', () => {
    const 码 = (() => {
      try {
        execFileSync('node', [join(process.cwd(), 'scripts/check-desktop-wiring.ts'), '--fault'], { cwd: process.cwd(), stdio: 'pipe' })
        return 0
      } catch (e) {
        return (e as { status?: number }).status ?? -1
      }
    })()
    expect(码, '★ 注入后必须红 —— 否则 G2 报「red-missing」').toBe(1)
  })

  it('★ 闸门失效与抓住人分得开：读不到文件 ⇒ exit 2，不是 1', () => {
    const 码 = (() => {
      try {
        // **必须给绝对路径**：`cwd: '/tmp'` 下相对路径 `scripts/...` 不存在，node 自己就 exit 1 ——
        // 那测的是「脚本找不到」，不是「闸门失效」。
        execFileSync('node', [join(process.cwd(), 'scripts/check-desktop-wiring.ts')], { cwd: '/tmp', stdio: 'pipe' })
        return 0
      } catch (e) {
        return (e as { status?: number }).status ?? -1
      }
    })()
    expect(码, '★ 在 /tmp 里跑（文件读不到）应当是 2「闸门失效」').toBe(2)
  })
})
