import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { 重算账本, 校验声明 } from '../../../../scripts/check-ledger.ts'

/**
 * **TODO 账本自洽闸**（`G10-42`）：本仓对每个注册表都有守卫，唯独账本自己没有 —— 而它恰恰最容易漂。
 * 两次实测事故（`G10-39` 计入总数却没落到清单 / `G8-30` 撞号）都是「只有照法重算才会现形」。
 */
describe('重算账本：按行数，不认声称的数字', () => {
  it('★ 分族计数 + 勾选数 + S 批 + P0（P0 只计勾选，不进总条目）', () => {
    const 计数 = 重算账本(
      '- [x] **G1-01 a**\n- [ ] **G1-02 b**\n- [x] **G3-01 c**\n- [x] **S-01 d**\n- [ ] **S-02 e**\n- [x] **P0-01 f**\n',
    )
    expect(计数.族).toMatchObject({ G1: 2, G3: 1 })
    expect(计数.族勾选).toMatchObject({ G1: 1, G3: 1 })
    expect(计数.S).toBe(2)
    expect(计数.S勾选).toBe(1)
    expect(计数.P0勾选).toBe(1)
    expect(计数.重复id).toEqual([])
  })

  it('★ id 撞号当场现形（`G8-30` 那次事故的形态）', () => {
    expect(重算账本('- [x] **G8-30 成本**\n- [ ] **G8-30 批边界**\n').重复id).toEqual(['G8-30'])
  })
})

describe('校验声明：基线 / 七条工作流 / 主题分布三处都要与按行重算一致', () => {
  const 图 = (总: number, 完成: number, 合计 = 2): string =>
    `- 总条目：**${总}**\n- 已完成：**${完成}**\n`
    + '| ① x | 0 | G3 0 + G8 0 + G10 0 |\n| ② x | 2 | G1 1 + G2 1 |\n| ③ x | 0 | G4 0 |\n'
    + '| ④ x | 0 | G5 0 |\n| ⑤ x | 0 | G6 0 + S 批 0 |\n| ⑥ x | 0 | G7 0 |\n| ⑦ x | 0 | G9 0 |\n'
    + `| **合计** | **${合计}** | |\n`
    + '| a | G1 | 1 |\n| b | G2 | 1 |\n| c | G3 | 0 |\n| d | G4 | 0 |\n| e | G5 | 0 |\n'
    + '| f | G6 | 0 |\n| g | G7 | 0 |\n| h | G8 | 0 |\n| i | G9 | 0 |\n| j | G10 | 0 |\n'
  const 账本 = 重算账本('- [x] **G1-01 a**\n- [ ] **G2-01 b**\n')

  it('对得上 ⇒ 零违规（正控：不许当「永远红的闸」）', () => {
    expect(校验声明(账本, 图(2, 1))).toEqual([])
  })

  it('★ 总条目漂 1 ⇒ 报（`G10-39` 漏落那次的形态）；已完成漂 1 也报', () => {
    expect(校验声明(账本, 图(3, 1)).some((v) => v.kind === 'count-mismatch')).toBe(true)
    expect(校验声明(账本, 图(2, 2)).some((v) => v.kind === 'count-mismatch')).toBe(true)
  })

  it('★ 表格之间对不上也报：合计 ≠ 七行之和 / 主题分布 ≠ 族行数', () => {
    expect(校验声明(账本, 图(2, 1, 99)).some((v) => v.detail.includes('合计'))).toBe(true)
    const 主题错 = 图(2, 1).replace('| a | G1 | 1 |', '| a | G1 | 7 |')
    expect(校验声明(账本, 主题错).some((v) => v.detail.includes('主题分布 G1'))).toBe(true)
  })
})

describe('闸真跑（子进程 = 唯一能验「闸会红」的方式）', () => {
  it('当前树 ⇒ 退出码 0', () => {
    const 出 = execFileSync('node', [join(process.cwd(), 'scripts', 'check-ledger.ts')], { cwd: process.cwd(), encoding: 'utf8' })
    expect(出).toContain('TODO 账本自洽')
  })
})
