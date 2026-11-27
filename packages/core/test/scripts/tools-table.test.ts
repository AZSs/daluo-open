import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

import { MIN_工具行, 解析工具表 } from '../../../../scripts/check-tools-table.ts'

/**
 * **工具表一致性闸**（`P2`，spec/tools.md「工具清单」）：表与 `assembleTools` 实际集合逐行一致。
 * 判据：①真仓绿；②幽灵行（表有、装配没有）⇒ exit 1 点名；③漏行（装配有、表没有）⇒ exit 1 点名；
 * ④表缺失/行数不足 ⇒ exit 2（闸自身失效，不是"通过"）。
 */

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const 闸 = join(仓根, 'scripts', 'check-tools-table.ts')
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})
function 临时根(): string {
  const 根 = mkdtempSync(join(tmpdir(), 'daluo-toolstable-'))
  清理.push(根)
  mkdirSync(join(根, 'spec'), { recursive: true })
  writeFileSync(join(根, 'spec', 'tools.md'), readFileSync(join(仓根, 'spec', 'tools.md'), 'utf8'))
  return 根
}
function 跑(根: string): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, [闸], { cwd: 根, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

describe('解析工具表（纯函数）', () => {
  it('★ 只认「## 工具清单」段，readOnly 只接受 true/false', () => {
    const md = '## 别的\n| x | true | n |\n## 工具清单\n| 工具 | readOnly | 说明 |\n|---|---|---|\n| `read_file` | true | 读 |\n| bash | false | 跑 |\n## 后面\n| ghost | true | 不算 |\n'
    expect(解析工具表(md).map((r) => [r.name, r.readOnly])).toEqual([['read_file', true], ['bash', false]])
    expect(() => 解析工具表('## 工具清单\n| x | maybe | n |\n')).toThrow(/readOnly/)
  })
})

describe('真跑闸', () => {
  it('★ 真仓一致 ⇒ exit 0；幽灵行 ⇒ exit 1 并点名；漏一行 ⇒ exit 1 并点名', () => {
    expect(跑(仓根).code, '真仓表与装配必须一致').toBe(0)

    const 幽灵 = 临时根()
    writeFileSync(join(幽灵, 'spec', 'tools.md'), readFileSync(join(幽灵, 'spec', 'tools.md'), 'utf8').replace('\n## 演进：编排类工具面', '\n| `ghost_tool` | false | 幽灵 |\n\n## 演进：编排类工具面'))
    const r1 = 跑(幽灵)
    expect(r1.code).toBe(1)
    expect(r1.out).toContain('ghost_tool')

    const 漏 = 临时根()
    const md = readFileSync(join(漏, 'spec', 'tools.md'), 'utf8')
    writeFileSync(join(漏, 'spec', 'tools.md'), md.replace(/^\|\s*`monitor`[^\n]*\n/m, ''))
    const r2 = 跑(漏)
    expect(r2.code).toBe(1)
    expect(r2.out).toContain('monitor')
  })

  it('★ 表缺失 / 行数不足 ⇒ exit 2（闸失效不是通过）', () => {
    const 空 = mkdtempSync(join(tmpdir(), 'daluo-toolstable-empty-'))
    清理.push(空)
    expect(跑(空).code).toBe(2)
    const 少 = 临时根()
    writeFileSync(join(少, 'spec', 'tools.md'), '## 工具清单\n| 工具 | readOnly | 说明 |\n|---|---|---|\n| `read_file` | true | 读 |\n')
    const r = 跑(少)
    expect(r.code).toBe(2)
    expect(r.out, `下限 ${MIN_工具行}`).toContain('下限')
  })
})
