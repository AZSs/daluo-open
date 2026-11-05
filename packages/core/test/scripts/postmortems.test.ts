import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { evaluatePostmortems, 六段, 抽标记, 复盘目录, 取节, type 违规 } from '../../../../scripts/postmortem-corpus.ts'

/**
 * **事故复盘语料**判定（体例见 `spec/postmortem.md`；`TODO.md` 的 `G8-20` / `G10-11`）。
 *
 * 要害：失败叙事一旦立了体例，最容易的腐烂方式就是**悄悄缺一段 / 时间线不再带证据**。
 * 判据让这四件事不能塌：六段齐全、编号连续、每条时间线**恰一个**证据标记、标记**逐条可机验**。
 *
 * 注意：`evaluatePostmortems(仓根)` 的第一条判据跑在**真仓**上 —— 真 0001 引的是真提交，
 * 所以「提交可机验」那条路径由它正控（临时样本仓不是 git 仓，只用来造坏样本）。
 */
const 仓根 = fileURLToPath(new URL('../../../../', import.meta.url))

const 临时: string[] = []
afterEach(() => {
  for (const d of 临时.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** 造一个临时仓（自带 `spec/postmortem.md`，好让样本里的 file 证据可验）。 */
function 造仓(文件们: Record<string, string>): string {
  const 根 = mkdtempSync(join(tmpdir(), 'daluo-pm-'))
  临时.push(根)
  mkdirSync(join(根, 复盘目录), { recursive: true })
  mkdirSync(join(根, 'spec'), { recursive: true })
  writeFileSync(join(根, 'spec', 'postmortem.md'), '# 体例\n\n样例行\n更多行\n')
  for (const [名, 文] of Object.entries(文件们)) writeFileSync(join(根, 复盘目录, 名), 文)
  return 根
}

/** 一份最小的合格复盘（可逐项替换成坏样本）。 */
function 复核(改: Partial<Record<'主管' | '影响' | '时间线' | '根因' | '护栏' | '教训', string>> = {}): string {
  const 段 = (名: string, 文: string): string => `## ${名}\n\n${文}\n\n`
  return [
    '# Postmortem 9999 — 样本\n\n',
    段('Executive summary', 改.主管 ?? '一句话。'),
    段('Impact', 改.影响 ?? '影响。'),
    段('Timeline', 改.时间线 ?? '- 某时刻某事件 [证据: file spec/postmortem.md:1]'),
    段('Root cause', 改.根因 ?? '根因。'),
    段('Guardrails added', 改.护栏 ?? '护栏。'),
    段('Lessons', 改.教训 ?? '教训。'),
  ].join('')
}

function 类(违规: readonly 违规[]): string[] {
  return 违规.map((v) => v.kind)
}

describe('事故复盘：体例不能腐烂（G8-20 / G10-11）', () => {
  it('★ 当前语料干净：六段齐 + 编号连续 + 每条时间线恰一个可机验证据（含真提交）', () => {
    const 违规 = evaluatePostmortems(仓根)
    expect(违规, `复盘语料有问题：\n${违规.map((v) => `${v.kind}：${v.detail}`).join('\n')}`).toEqual([])
  })

  it('★ 语料非空（下限 1 篇）：没有目录 / 没有复盘 ⇒ 红', () => {
    const 空 = mkdtempSync(join(tmpdir(), 'daluo-pm-'))
    临时.push(空)
    expect(类(evaluatePostmortems(空))).toContain('语料为空')
    expect(类(evaluatePostmortems(造仓({})))).toContain('语料为空')
  })

  it('★ 六段必须齐全：少一段就红（逐段都测一次）', () => {
    for (const 段 of 六段) {
      const 文 = 复核().replace(`## ${段}\n\n`, '')
      expect(类(evaluatePostmortems(造仓({ '0001-x.md': 文 }))), `删掉「${段}」应当红`).toContain('缺段')
    }
  })

  it('★ 每条时间线**恰一个**证据标记：零个是「无证据」，两个是「多个证据」', () => {
    const 无 = 复核({ 时间线: '- 某时刻某事件（没有任何证据）' })
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 无 })))).toContain('时间线无证据')
    const 多 = 复核({ 时间线: '- 某事件 [证据: file spec/postmortem.md:1] [证据: file spec/postmortem.md:2]' })
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 多 })))).toContain('时间线多个证据')
  })

  it('★ 证据必须**可机验**：编造的 hash / 不存在的文件 / 越界行号 都红', () => {
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 复核({ 时间线: '- 某事件 [证据: commit deadbee]' }) })))).toContain('证据不可验')
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 复核({ 时间线: '- 某事件 [证据: file spec/并不存在的文件.md:1]' }) })))).toContain('证据不可验')
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 复核({ 时间线: '- 某事件 [证据: file spec/postmortem.md:999999]' }) })))).toContain('证据不可验')
    // 正控（临时仓侧）：真文件 + 界内行号 ⇒ 过
    expect(evaluatePostmortems(造仓({ '0001-x.md': 复核() }))).toEqual([])
  })

  it('★ 「证据缺失」必须写理由；日志证据必须真的指到那一 seq', () => {
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 复核({ 时间线: '- 某事件 [证据缺失: ]' }) })))).toContain('空理由')
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 复核({ 时间线: '- 某事件 [证据缺失: 没有]' }) })))).toContain('空理由')
    expect(evaluatePostmortems(造仓({ '0001-x.md': 复核({ 时间线: '- 某事件 [证据缺失: 原始日志未留档，只有提交可查]' }) }))).toEqual([])
    expect(类(evaluatePostmortems(造仓({ '0001-x.md': 复核({ 时间线: '- 某事件 [证据: log postmortem/logs/x.jsonl#7]' }) })))).toContain('证据不可验')
  })

  it('★ 编号必须从 0001 起连续', () => {
    expect(类(evaluatePostmortems(造仓({ '0002-x.md': 复核() })))).toContain('编号不连续')
  })

  it('★ 真语料的每条时间线确实带标记（正控，防判定与体例各说各话）', () => {
    const 文 = readFileSync(join(仓根, 复盘目录, '0001-compaction-window-zero-writes.md'), 'utf8')
    const 时间线 = 取节(文, 'Timeline').filter((l) => l.文本.startsWith('- '))
    expect(时间线.length).toBeGreaterThanOrEqual(6)
    for (const l of 时间线) expect(抽标记(l.文本).length, l.文本.slice(0, 40)).toBe(1)
  })
})
