import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

import { MIN_声明数, 判锚点, 找声明, 找锚点 } from '../../../../scripts/check-readme-anchors.ts'

/**
 * **README 数字必带口径锚点**（`P1-q`，spec/eval-harness.md 演进）。
 *
 * 判据：①带单位数字声明被识别（fenced code/表格/章节链接行除外）；②锚点分类正确
 * （npm 脚本 / node 文件 / 裸文件 / `文件:行` / shell）；③无锚点、脚本不存在、文件:行越界都红；
 * ④例外表必须带 reason 才豁免；⑤真仓 README 全绿（≥6 条声明）且夹具删锚点 ⇒ 真跑 exit 1。
 */

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const 闸 = join(仓根, 'scripts', 'check-readme-anchors.ts')
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

function 临时根(): string {
  const 根 = mkdtempSync(join(tmpdir(), 'daluo-readme-'))
  清理.push(根)
  mkdirSync(join(根, 'docs'), { recursive: true })
  writeFileSync(join(根, 'package.json'), JSON.stringify({ scripts: { 'check:benchmark': 'node scripts/check-benchmark.ts' } }))
  writeFileSync(join(根, 'docs', 'x.md'), '# x\n')
  return 根
}
function 跑(根: string, 参数: string[] = []): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, [闸, ...参数], { cwd: 根, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

describe('找声明 / 找锚点（纯函数）', () => {
  it('★ 识别带单位数字；跳过 fenced code、表格、章节链接列表项', () => {
    const 文本 = ['体积约 51M', '```', '样例 999M', '```', '| 1 | 版本 22.18 |', '- [第 1 章](docs/chapters/01.html)', '章节 5 章'].join('\n')
    expect(找声明(文本).map((d) => d.text)).toEqual(['体积约 51M', '章节 5 章'])
  })

  it('★ 锚点分类：npm / node / 裸文件 / 文件:行 / shell', () => {
    const 锚点s = 找锚点('`npm run check:benchmark` `node scripts/x.ts` `docs/a.json` `src/a.ts:12` `ls docs/*.html | wc -l`')
    expect(锚点s.map((a) => a.kind).sort()).toEqual(['file', 'file-line', 'node', 'npm', 'shell'])
  })
})

describe('判锚点（纯逻辑）', () => {
  const 文本 = [
    '体积约 51M（复算：`npm run check:benchmark`）',
    '事件 48 种（口径：`docs/x.md:1`）',
    '章节 5 章（复算：`ls docs/chapters/*.html | wc -l`）',
  ].join('\n')
  it('★ 全部有锚点且目标存在 ⇒ 无问题；删掉一条锚点 ⇒ 点名；脚本/文件:行失效 ⇒ 点名', () => {
    const 根 = 临时根()
    expect(判锚点({ 文本, 例外: [], cwd: 根 })).toEqual([])
    const 无锚 = 文本.split('\n')[0]!.replace(/（复算：.*）/, '')
    expect(判锚点({ 文本: 无锚 + '\n' + 文本.split('\n').slice(1).join('\n'), 例外: [], cwd: 根 }).join('|')).toContain('没有口径锚点')
    expect(判锚点({ 文本: '体积约 51M（复算：`npm run nope`）\n事件 48 种（口径：`docs/x.md:1`）\n章节 5 章（复算：`ls docs/*.html | wc -l`）', 例外: [], cwd: 根 }).join('|')).toContain('没有这条脚本')
    expect(判锚点({ 文本: '事件 48 种（口径：`docs/x.md:99`）\n章节 5 章（复算：`ls docs/*.html | wc -l`）\n体积约 51M（复算：`npm run check:benchmark`）', 例外: [], cwd: 根 }).join('|')).toContain('行号越界')
  })

  it('★ 例外表按 match 豁免（reason 由读取侧强制）', () => {
    expect(判锚点({ 文本: '体积约 51M', 例外: [{ match: '体积约 51M', reason: '版本号示例值，非仓内可复算声明' }], cwd: 临时根() })).toEqual([])
  })
})

describe('真跑闸', () => {
  it('★ 真仓 README 全绿（≥6 条声明都有可核验锚点）', () => {
    const r = 跑(仓根)
    expect(r.code).toBe(0)
    expect(r.out).toContain('数字锚点闸通过')
  })

  it('★ 夹具：删掉最后一条声明的锚点 ⇒ exit 1 且点名；锚点文件不存在 ⇒ exit 1', () => {
    const 根 = 临时根()
    writeFileSync(join(根, 'README.md'), ['# t', '', '章节 5 章（复算：`ls docs/chapters/*.html | wc -l`）', '事件 48 种（口径：`docs/x.md:1`）', '体积约 51M'].join('\n'))
    const 红 = 跑(根)
    expect(红.code).toBe(1)
    expect(红.out).toContain('没有口径锚点')
    writeFileSync(join(根, 'README.md'), ['# t', '', '章节 5 章（复算：`ls docs/chapters/*.html | wc -l`）', '事件 48 种（口径：`docs/nope.md:1`）', '体积约 51M（复算：`npm run check:benchmark`）'].join('\n'))
    const 红2 = 跑(根)
    expect(红2.code).toBe(1)
    expect(红2.out).toContain('文件不存在')
    // 声明数低于下限 ⇒ 闸失效 exit 2（不是「通过」）
    writeFileSync(join(根, 'README.md'), '# t\n\n只有一条 51M（复算：`npm run check:benchmark`）\n')
    const 少 = 跑(根)
    expect(少.code).toBe(2)
    expect(少.out, `下限 ${MIN_声明数}`).toContain('下限')
  })
})
