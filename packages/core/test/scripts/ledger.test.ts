import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { 重算账本, 校验声明, 校验复核表 } from '../../../../scripts/check-ledger.ts'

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

describe('校验复核表：四张定性表要与 P1 条目逐条对上（`P5`）', () => {
  const 账本 = '- [ ] **P1-01 a**\n- [ ] **P1-02 b**\n- [ ] **P1-03 c**\n'
  /** 三张表各判 1 条 + 空的「待人工判断」；额外行插在最后一张表里。声称 0 的那张**不给行**。 */
  const 图 = (一: number, 二: number, 三: number, 额外 = ''): string =>
    '## P1 族全族复核\n'
    + `### 已实现（${一} 条）\n${一 > 0 ? '| P1-01 a | 证据 |\n' : ''}`
    + `### 部分实现（${二} 条）\n${二 > 0 ? '| P1-02 b | 证据 |\n' : ''}`
    + `### 真未实现（${三} 条）\n| P1-03 c | 证据 |\n`
    + `### 待人工判断（0 条 + 1 条横切说明）\n${额外}`

  it('对得上 ⇒ 零违规（正控：不许当「永远红的闸」）', () => {
    expect(校验复核表(账本, 图(1, 1, 1))).toEqual([])
  })

  it('★ 声明数与表内行数不符 ⇒ 报（2026-10-21 那次「表头数字漂」的形态）', () => {
    expect(校验复核表(账本, 图(2, 1, 1)).some((v) => v.detail.includes('「已实现」标题声称 2'))).toBe(true)
  })

  it('★ 有条目在四张表里一行都没有 ⇒ 报（数量自洽 ≠ 每条都判了）', () => {
    const 错 = 校验复核表(账本, 图(1, 0, 1))
    expect(错.some((v) => v.detail.includes('没有复核判决') && v.detail.includes('P1-02'))).toBe(true)
  })

  it('★ 同一编号判两次 ⇒ 报（每个编号只能有一次判决）', () => {
    expect(校验复核表(账本, 图(1, 1, 1, '| P1-01 又来一次 | x |\n')).some((v) => v.kind === 'duplicate-id')).toBe(true)
  })

  it('★ 横切行 `P1-84/85 之外…` 不算独立条目（否则 P1-84 会被数两次）', () => {
    const 四 = '- [ ] **P1-01 a**\n- [ ] **P1-84 b**\n- [ ] **P1-85 c**\n'
    const 图四 = '## P1 族全族复核\n### 已实现（2 条）\n| P1-01 a | x |\n| P1-84 b | x |\n| P1-85 c | x |\n'
      + '### 部分实现（0 条）\n### 真未实现（0 条）\n'
      + '### 待人工判断（1 条 + 1 条横切说明）\n| P1-69 s | x |\n| P1-84/85 之外的「会话级热切」 | x |\n'
    const 错 = 校验复核表(四, 图四)
    // 只有 P1-69 是「多出来的编号」（TODO 里没有）；横切行不该被当成 P1-84
    expect(错.filter((v) => v.detail.includes('TODO.md 没有这条')).map((v) => v.detail)).toEqual([
      '复核表里有 P1-69，但 TODO.md 没有这条 —— 编号写错或条目已删',
    ])
    expect(错.some((v) => v.kind === 'duplicate-id')).toBe(false)
  })

  it('★ 复核节整段没了 ⇒ 报（不是「没东西可查 ⇒ 通过」）', () => {
    const 错 = 校验复核表(账本, '### 已实现（0 条）\n')
    // 四张表各一条「没找到」，外加「这三个条目一条都没判」——不是静默通过
    expect(错.filter((v) => v.detail.includes('没找到「###')).length).toBe(4)
    expect(错.some((v) => v.detail.includes('没有复核判决'))).toBe(true)
  })

  it('TODO 里没有 P1 条目 ⇒ 不判（闸的扫描面跟着条目走）', () => {
    expect(校验复核表('- [ ] **G1-01 a**\n', '')).toEqual([])
  })
})

describe('闸真跑（子进程 = 唯一能验「闸会红」的方式）', () => {
  it('当前树 ⇒ 退出码 0', () => {
    const 出 = execFileSync('node', [join(process.cwd(), 'scripts', 'check-ledger.ts')], { cwd: process.cwd(), encoding: 'utf8' })
    expect(出).toContain('TODO 账本自洽')
  })
})
