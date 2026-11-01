import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  MIN_盲区点, MIN_测试文件, 列测试文件, 判定, 抽盲区点, 相对文件, selfTest as 自检, type 盲区点,
} from '../../../../scripts/check-blind-spots.ts'
import { 归一形态, 盲区类闭集, 盲区们, 认领形态 } from '../../../../scripts/blind-spot-registry.ts'

/**
 * **测试盲区**登记表 + 闸（`TODO.md` 的 `G10-19` 平台与网络 / `G10-20` 冒烟 key-gated）。
 *
 * 要害不在「把跳过的测试补上」（本机补不了：需要别的平台 / 真 key），而在**把账做实**：
 * 每个条件跳过点都要有一条登记写清「挡住什么 / 为什么此刻挡 / 触发条件」，且**双向穷尽**。
 * 判据负责让这张表**不能塌**，并证明闸对五类违规都会红。
 */
const 仓根 = fileURLToPath(new URL('../../../../', import.meta.url))

/** 现扫一遍受检面（判据与闸读同一份真相）。 */
function 扫现状(): 盲区点[] {
  return 列测试文件(仓根).flatMap((f) => 抽盲区点(f, readFileSync(f, 'utf8'), 仓根))
}

describe('测试盲区：登记表 + 双向穷尽（G10-19 / G10-20）', () => {
  it('★ 当前树上干净：双向穷尽 + 无空表态 + 落点都在 + 冒烟没进闸链', () => {
    const 点们 = 扫现状()
    const 违规 = 判定(点们, 盲区们, 仓根)
    expect(违规, `登记表有问题：\n${违规.map((v) => `${v.kind}：${v.detail}`).join('\n')}`).toEqual([])
  })

  it('★ 扫描面下限：空集上的「零违规」是真命题，不是检查通过', () => {
    const 文件 = 相对文件(仓根)
    const 点们 = 扫现状()
    expect(文件.length).toBeGreaterThanOrEqual(MIN_测试文件)
    expect(点们.length).toBeGreaterThanOrEqual(MIN_盲区点)
    expect(盲区们.length).toBeGreaterThanOrEqual(6)
    expect(认领形态().length).toBeGreaterThan(盲区们.length)
  })

  it('★ P1 未登记：测试里新加一个没登记的跳过形态 ⇒ 红', () => {
    const 点们 = 扫现状()
    const 违规 = 判定([...点们, { 文件: 'x.test.ts', 行: 1, 形态: '!hasDocker()' }], 盲区们, 仓根)
    expect(违规.some((v) => v.kind === 'unregistered-skip' && v.detail.includes('!hasDocker()'))).toBe(true)
  })

  it('★ P2 僵尸认领：某形态在测试里消失 ⇒ 红（盲区没了，回来销账）', () => {
    const 违规 = 判定([], 盲区们, 仓根)
    const 僵尸 = 违规.filter((v) => v.kind === 'stale-entry')
    expect(僵尸.length).toBe(认领形态().length)
    expect(僵尸.some((v) => v.detail.includes('!hasKey'))).toBe(true)
  })

  it('★ P3 空表态与闭集：`触发条件` 留空 / `类` 不在闭集 ⇒ 红', () => {
    const 点们 = 扫现状()
    const 空 = [{ ...盲区们[0]!, 触发条件: '  ' }]
    expect(判定(点们, 空, 仓根).some((v) => v.kind === 'empty-claim')).toBe(true)
    const 野类 = [{ ...盲区们[0]!, 类: '野类' as never }]
    expect(判定(点们, 野类, 仓根).some((v) => v.kind === 'empty-claim')).toBe(true)
    // 正控：登记表原样喂进去没有空表态
    expect(判定(点们, 盲区们, 仓根).some((v) => v.kind === 'empty-claim')).toBe(false)
  })

  it('★ P4 落点必须存在（指向一份真契约，不是编个路径）', () => {
    const 点们 = 扫现状()
    const 坏 = [{ ...盲区们[0]!, 落点: 'spec/不存在的文件.md' }]
    expect(判定(点们, 坏, 仓根).some((v) => v.kind === 'missing-spec')).toBe(true)
  })

  it('★ P5 冒烟不许当闸：check 链里出现 smoke ⇒ 红（当前链干净，是回退守卫）', () => {
    const 点们 = 扫现状()
    expect(判定(点们, 盲区们, 仓根, 'npm run check:smoke && npm test').some((v) => v.kind === 'smoke-as-gate')).toBe(true)
    // 正控：真实 check 链（读盘）里没有 smoke
    expect(判定(点们, 盲区们, 仓根).some((v) => v.kind === 'smoke-as-gate')).toBe(false)
  })

  it('★ AST 抽取不误报注释：注释里的 `skipIf` 不算跳过点', () => {
    const 注释 = '// 对齐 `describe.skipIf(!isDarwin())` 的惯例\nconst x = 1\n'
    expect(抽盲区点('packages/core/test/x.test.ts', 注释, 仓根)).toEqual([])
    const 真点 = "describe.skipIf(!hasKey)('smoke', () => {})\nfunction f(ctx: { skip(): void }) { if (1) return ctx.skip() }\n"
    expect(抽盲区点('packages/core/test/x.test.ts', 真点, 仓根).map((d) => d.形态)).toEqual(['!hasKey', 'ctx.skip()'])
  })

  it('★ 闸自证 + 闭集：登记条目的类都在闭集里，形态归一化是纯函数', () => {
    expect(自检()).toBeUndefined()
    for (const e of 盲区们) {
      expect(盲区类闭集).toContain(e.类)
      expect(e.条件形态.length).toBeGreaterThan(0)
      for (const f of e.条件形态) {
        expect(归一形态(f)).not.toBe('')
        expect(归一形态(归一形态(f))).toBe(归一形态(f)) // 归一化幂等（对账口径的唯一性）
      }
    }
  })
})
