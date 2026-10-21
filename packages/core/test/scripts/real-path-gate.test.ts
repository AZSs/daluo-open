import { describe, expect, it } from 'vitest'

import { MIN_域数, 判定, selfTest as 自检, type 违规 } from '../../../../scripts/check-real-paths.ts'
import { 形态闭集, 域们, 域闭集, type 域记载 } from '../../../../scripts/real-path-registry.ts'

/**
 * **关键技术域 ⟺ 真跑测试**登记表 + 闸（`TODO.md` 的 `P1-79`）。
 *
 * 要害不在「证明覆盖率高」（那要靠人读测试），而在**不许有域默默只有 mock**：
 * 每个关键域要么给出真跑证据（文件 + 只有真跑才会出现的信号），要么承认只能 mock
 * 并写清挡住什么 / 什么时候能解。判据负责让这张表**不能塌**，并证明闸对七类违规都会红。
 */

/** 有好有坏的一套基准表（每个域都表态，第一条可被改坏）。 */
function 基准表(): 域记载[] {
  return 域闭集.map((域) => ({
    域,
    形态: '真跑' as const,
    证据: 'packages/core/test/a.test.ts',
    信号: ['node-pty'],
    真跑什么: 'x',
  }))
}

/** 假文件系统：只有一张带真跑信号的测试文件。 */
const 假文件 = (p: string): string | undefined => (p === 'packages/core/test/a.test.ts' ? "require('node-pty')\n" : undefined)

const 有 = (vs: 违规[], k: 违规['kind']): boolean => vs.some((v) => v.kind === k)

describe('关键技术域真跑登记表：双向穷尽 + 证据信号（P1-79）', () => {
  it('★ 当前树上干净：每个关键域都表过态，证据文件在、信号真出现', () => {
    const 违规 = 判定(域们)
    expect(违规, `登记表有问题：\n${违规.map((v) => `${v.kind}：${v.detail}`).join('\n')}`).toEqual([])
  })

  it('★ 面下限：空表上的「双向穷尽」是真命题，不是检查通过', () => {
    expect(域闭集.length).toBeGreaterThanOrEqual(MIN_域数)
    expect(域们.length).toBeGreaterThanOrEqual(MIN_域数)
  })

  it('★ 闭集外的域 ⇒ unknown-domain（加域必须同时改闭集与登记表）', () => {
    const 表 = [...基准表(), { ...基准表()[0]!, 域: '新加的域' as never }]
    expect(有(判定(表, 假文件), 'unknown-domain')).toBe(true)
  })

  it('★ 同一域登记两条 ⇒ duplicate-domain（一个域只留最强的一条证据）', () => {
    const 表 = [...基准表(), 基准表()[0]!]
    expect(有(判定(表, 假文件), 'duplicate-domain')).toBe(true)
  })

  it('★ 某个域没表态 ⇒ uncovered-domain —— 沉默本身就是隐瞒', () => {
    const 违规 = 判定(基准表().slice(1), 假文件)
    expect(有(违规, 'uncovered-domain')).toBe(true)
    expect(违规.find((v) => v.kind === 'uncovered-domain')?.detail).toContain(域闭集[0]!)
  })

  it('★ 证据文件不存在 ⇒ missing-evidence（指针不许指向虚空）', () => {
    const 表 = [{ ...基准表()[0]!, 证据: 'packages/core/test/没有这个文件.test.ts' }, ...基准表().slice(1)]
    expect(有(判定(表, 假文件), 'missing-evidence')).toBe(true)
  })

  it('★ 证据文件里没有真跑信号 ⇒ no-signal（挡住「拿纯 mock 文件冒充真跑」）', () => {
    const 表 = [{ ...基准表()[0]!, 信号: ['bwrap'] }, ...基准表().slice(1)]
    expect(有(判定(表, 假文件), 'no-signal')).toBe(true)
  })

  it('★ 空表态：真跑什么留空 / 信号为空 / 形态不在闭集 ⇒ empty-claim', () => {
    const 余 = 基准表().slice(1)
    expect(有(判定([{ ...基准表()[0]!, 真跑什么: '   ' }, ...余], 假文件), 'empty-claim')).toBe(true)
    expect(有(判定([{ ...基准表()[0]!, 信号: [] }, ...余], 假文件), 'empty-claim')).toBe(true)
    expect(有(判定([{ ...基准表()[0]!, 形态: '半真跑' as never }, ...余], 假文件), 'empty-claim')).toBe(true)
    // 正控：基准表本身没有空表态
    expect(有(判定(基准表(), 假文件), 'empty-claim')).toBe(false)
  })

  it('★ 缺口说明只属于「只能mock」：承认 mock 不写触发条件 ⇒ 红；真跑却填缺口 ⇒ 也红', () => {
    const 余 = 基准表().slice(1)
    expect(有(判定([{ ...基准表()[0]!, 形态: '只能mock' }, ...余], 假文件), 'mismatched-gap')).toBe(true)
    expect(
      有(判定([{ ...基准表()[0]!, 缺口: { 挡住的: 'a', 触发条件: 'b' } }, ...余], 假文件), 'mismatched-gap'),
      '「真跑」却带着缺口说明 —— 它自己也没把握',
    ).toBe(true)
    // 正控：合法填法不红
    const 合法mock: 域记载 = { ...基准表()[0]!, 形态: '只能mock', 缺口: { 挡住的: 'a', 触发条件: 'b' } }
    expect(有(判定([合法mock, ...余], 假文件), 'mismatched-gap')).toBe(false)
  })

  it('★ 闸自证通过：每种违规都真红过、合法样本不红', () => {
    expect(自检()).toBeUndefined()
  })

  it('★ 登记表自身的形态都落在闭集里（防止有人绕开闭集写别的形态）', () => {
    for (const e of 域们) {
      expect(形态闭集).toContain(e.形态)
      expect(e.信号.length).toBeGreaterThan(0)
      expect(e.真跑什么.trim()).not.toBe('')
    }
  })
})
