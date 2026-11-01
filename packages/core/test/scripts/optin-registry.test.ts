import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { 旋钮们, type 旋钮记载 } from '../../../../scripts/config-registry.ts'
import {
  默认关闭的面, evaluateOptInRegistry, selfTest, 旋钮表标记的默认关子系统, 旋钮面们, type OptIn记载,
} from '../../../../scripts/optin-registry.ts'

/**
 * **默认关闭的面**登记表（`TODO.md` 的 `G10-31`：*默认关闭子系统形成生产死代码 —— opt-in 路径缺生产证据*）。
 *
 * 要害不在「把默认打开」也不在「删掉」，而在**把账做实**：每个 opt-in 面都要写清
 * 「开了才有什么 / 谁在跑它 / 证据到什么档位 / 等到什么才该回来补证据」。判据负责让这张表**不能塌**：
 * 双向穷尽（旋钮表标了就必须登记、登记了就必须真标）、不许空表态、弱证据必须给触发条件、落点必须存在。
 */
const 仓根 = fileURLToPath(new URL('../../../../', import.meta.url))

describe('默认关闭的面：登记表 + 双向穷尽（G10-31）', () => {
  it('★ 当前树上干净：双向穷尽 + 无空表态 + 弱证据都有触发条件 + 落点都在', () => {
    const 违规 = evaluateOptInRegistry({ 表: 默认关闭的面, 旋钮: 旋钮们, 仓根 })
    expect(违规, `登记表有问题：\n${违规.map((v) => `${v.kind}：${v.detail}`).join('\n')}`).toEqual([])
  })

  it('★ 双向穷尽：旋钮表**新标**一个默认关闭的子系统 ⇒ 没登记就红', () => {
    const 假旋钮: 旋钮记载[] = [...旋钮们, { 名: 'DALUO_NEW_SUBSYS', 用途: 'x', 缺省: '关', 落点: 'spec/tools.md', 默认关的子系统: true }]
    const 违规 = evaluateOptInRegistry({ 表: 默认关闭的面, 旋钮: 假旋钮, 仓根 })
    expect(违规.map((v) => v.detail).join('\n')).toContain('DALUO_NEW_SUBSYS')
    expect(违规.some((v) => v.kind === '未登记')).toBe(true)
  })

  it('★ 反向穷尽：表里登记了、但旋钮表没标 ⇒ 也红（防表里凭空多一条）', () => {
    const 假旋钮 = 旋钮们.filter((k) => k.名 !== 'DALUO_GOAL')
    const 违规 = evaluateOptInRegistry({ 表: 默认关闭的面, 旋钮: 假旋钮, 仓根 })
    expect(违规.some((v) => v.kind === '登记了但旋钮表没标' && v.detail.includes('DALUO_GOAL'))).toBe(true)
  })

  it('★ 弱证据**必须**给触发条件（否则就是「没说清什么算补上」）', () => {
    const 表: OptIn记载[] = [{ 面: 'DALUO_X', 开了才有什么: 'x', 消费方: 'y', 证据: '只有 mock', 落点: 'spec/tools.md' }]
    const 旋钮: 旋钮记载[] = [{ 名: 'DALUO_X', 用途: 'x', 缺省: '关', 落点: 'spec/tools.md', 默认关的子系统: true }]
    const 违规 = evaluateOptInRegistry({ 表, 旋钮, 仓根 })
    expect(违规.some((v) => v.kind === '缺触发条件')).toBe(true)
    // 给了触发条件就过（正控）
    expect(evaluateOptInRegistry({ 表: [{ ...表[0]!, 触发条件: '等到 x' }], 旋钮, 仓根 })).toEqual([])
  })

  it('★ 落点必须存在（指向一份真契约，不是编个路径）', () => {
    const 表: OptIn记载[] = [{ 面: 'DALUO_X', 开了才有什么: 'x', 消费方: 'y', 证据: '只有测试证据', 落点: 'spec/不存在的文件.md', 触发条件: 'z' }]
    const 旋钮: 旋钮记载[] = [{ 名: 'DALUO_X', 用途: 'x', 缺省: '关', 落点: 'spec/tools.md', 默认关的子系统: true }]
    expect(evaluateOptInRegistry({ 表, 旋钮, 仓根 }).some((v) => v.kind === '落点不存在')).toBe(true)
  })

  it('★ 闸自证 + 扫描面下限 + 如实记「本仓尚未发布」', () => {
    expect(selfTest()).toEqual({ ok: true })
    // 扫描面下限：两类都非空，且条目够多（表塌成空集时「无违规」是真命题，不是检查通过）
    expect(默认关闭的面.length).toBeGreaterThanOrEqual(6)
    expect(旋钮面们().length).toBeGreaterThan(0)
    expect(默认关闭的面.length).toBeGreaterThan(旋钮面们().length)
    expect(旋钮表标记的默认关子系统().length).toBe(旋钮面们().length)
    // 本仓**尚未发布**（G10-16 的裁定）⇒ 不该出现「生产已验证」；哪天有了，把表与这条判据一起改（有意留的摩擦力）
    expect(默认关闭的面.filter((e) => e.证据 === '生产已验证')).toEqual([])
  })
})
