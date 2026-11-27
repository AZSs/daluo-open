import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

import { MIN_文件, 判违规, 文本违规, 语法违规, type 违规 } from '../../../../scripts/check-lint.ts'

/**
 * **lint / format 闸**（`P1-n`，spec/lint-gate.md）。
 *
 * 判据：①三条 AST 规则真抓（var / 显式 any / 未使用局部声明）；②两条 format 规则真抓
 * （行尾空白 / 行首 tab / 缺尾换行）；③基线只挡**新增**（存量入账 ⇒ 绿，新塞一条 ⇒ 红）；
 * ④真跑脚本：违规夹具 exit 1 且点名 `文件:行`，干净夹具 exit 0，受检面不足 exit 2。
 */

const 脚本 = join(dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))))), 'scripts', 'check-lint.ts')
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

function 临时仓(文件数: number): string {
  const 根 = mkdtempSync(join(tmpdir(), 'daluo-lint-'))
  清理.push(根)
  mkdirSync(join(根, 'packages', 'core', 'src'), { recursive: true })
  for (let i = 0; i < 文件数; i += 1) writeFileSync(join(根, 'packages', 'core', 'src', `f${i}.ts`), `export const v${i} = ${i}\n`)
  return 根
}

function 跑(根: string, 参数: string[] = []): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [脚本, ...参数], { cwd: 根, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

describe('AST 规则（真抓三类退化）', () => {
  it('★ var / 显式 any / 未使用局部声明', () => {
    const 违规s = 语法违规('x.ts', 'var x: any\nconst unused = 1\nexport const ok = 2\n')
    expect(违规s.map((v) => v.rule).sort()).toEqual(['no-explicit-any', 'no-unused-local', 'no-var'])
    expect(违规s.find((v) => v.rule === 'no-unused-local')?.detail).toContain('unused')
    // 导出声明 / 下划线前缀不报（约定俗成的「有意不读」）
    expect(语法违规('x.ts', 'export const used = 1\nconst _ignored = 2\n')).toEqual([])
  })
})

describe('format 规则', () => {
  it('★ 行尾空白 / 行首 tab / 缺尾换行', () => {
    const 文本 = (原文: string): 违规[] => 文本违规('', 'x.ts', 原文, 原文.split('\n'))
    const 违规s = 文本('\tconst a = 1  \nconst b = 2')
    expect(违规s.map((v) => v.rule).sort()).toEqual(['needs-final-newline', 'no-tab-indent', 'no-trailing-whitespace'])
    expect(文本('const a = 1\n')).toEqual([])
  })
})

describe('基线只挡新增', () => {
  const 全: 违规[] = [
    { file: 'a.ts', line: 1, rule: 'no-var', detail: '' },
    { file: 'a.ts', line: 2, rule: 'no-var', detail: '' },
    { file: 'b.ts', line: 3, rule: 'no-explicit-any', detail: '' },
  ]
  it('★ 存量配额内不报；超出配额报新增；消失的条目列为可收敛', () => {
    const 基线 = new Map([['no-var a.ts', 1], ['no-explicit-any b.ts', 1], ['no-var gone.ts', 1]])
    const { 新增, 过期 } = 判违规(全, 基线)
    expect(新增.map((v) => `${v.rule} ${v.file}:${v.line}`)).toEqual(['no-var a.ts:2'])
    expect(过期).toEqual(['no-var gone.ts'])
  })
})

describe('真跑脚本（退出码 + 点名）', () => {
  it('★ 违规夹具 ⇒ exit 1 且点名 文件:行 与规则', () => {
    const 根 = 临时仓(MIN_文件)
    writeFileSync(join(根, 'packages', 'core', 'src', 'bad.ts'), 'var x: any\nconst unused = 1\n')
    const r = 跑(根)
    expect(r.code).toBe(1)
    expect(r.out).toContain('bad.ts:1')
    expect(r.out).toContain('no-var')
    expect(r.out).toContain('no-explicit-any')
    expect(r.out).toContain('no-unused-local')
  })

  it('★ 干净夹具 ⇒ exit 0；受检面不足下限 ⇒ exit 2（闸自己坏了）', () => {
    根: {
      const 根 = 临时仓(MIN_文件)
      expect(跑(根).code).toBe(0)
    }
    const 小 = 临时仓(2)
    const r = 跑(小)
    expect(r.code, '空集上的通过不是检查通过').toBe(2)
    expect(r.out).toContain('低于下限')
  })

  it('★ 存量入基线后 ⇒ 绿；再塞一条新违规 ⇒ 红（棘轮语义）', () => {
    const 根 = 临时仓(MIN_文件)
    writeFileSync(join(根, 'packages', 'core', 'src', 'bad.ts'), 'var x: any\n')
    expect(跑(根, ['--write-baseline']).code).toBe(0)
    expect(跑(根).code, '存量已在基线').toBe(0)
    writeFileSync(join(根, 'packages', 'core', 'src', 'bad.ts'), 'var x: any\nvar y = 2\n')
    const r = 跑(根)
    expect(r.code).toBe(1)
    expect(r.out).toContain('bad.ts:2')
  })
})
