import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { recordRepair } from '@daluo/core/internal'

import { EXIT } from '../src/exit-codes.ts'
import { runLogCommand } from '../src/log.ts'

/**
 * `daluo log --repairs`（`spec/repair-observability.md`，`G8-25`）：修复账本的**观测出口**。
 *
 * 「会话被修过」这件事，光有账不够 —— 得有个命令能问出来，否则又是一个没有消费方的原语
 * （与 `G3-10` 落 `daluo log` 的理由同款）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-repairs-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Captured {
  out: string[]
  err: string[]
  code: number
}
async function run(argv: string[], cwd: string): Promise<Captured> {
  const out: string[] = []
  const err: string[] = []
  const code = await runLogCommand(['log', ...argv], { out: (l) => out.push(l), err: (l) => err.push(l), cwd })
  return { out, err, code }
}

const HEADER = '{"$daluoFormat":1}\n'

describe('daluo log --repairs', () => {
  it('★ 有账 ⇒ 逐条打印；无账 ⇒ 明说「无修复记录」（退出码 0）；与 --lines 同给 ⇒ 输入错误', async () => {
    const root = await tempDir()
    const file = join(root, 's-1.jsonl')
    await writeFile(file, HEADER, 'utf8')

    const 空 = await run(['--repairs', file], root)
    expect(空.code).toBe(EXIT.ok)
    expect(空.out.join('\n'), '没修过要明说，而不是给一段空白').toContain('无修复记录')

    await recordRepair(file, { at: '2026-01-01T00:00:00.000Z', kind: 'torn-tail-repaired', line: 4, droppedBytes: 33, reason: 'boom' })
    await recordRepair(file, { at: '2026-01-02T00:00:00.000Z', kind: 'torn-tail-repaired', line: 9, droppedBytes: 12, reason: 'bang' })

    const 有账 = await run(['--repairs', file], root)
    expect(有账.code).toBe(EXIT.ok)
    const 账行 = 有账.out.filter((l) => l.includes('torn-tail-repaired'))
    expect(账行, '两条账要逐条打印').toHaveLength(2)
    expect(账行.join('\n')).toContain('33')
    expect(账行.join('\n')).toContain('boom')

    // `--repairs` 与 `--lines` 语义互斥：静默取其一 = 脚本拿到「不是它要的那段」却无从察觉（本仓禁止）
    const 冲突 = await run(['--repairs', '--lines', '5', file], root)
    expect(冲突.code).toBe(EXIT.input)
    expect(冲突.err.join('\n')).toContain('--repairs')
  })

  it('★ 账本损坏 ⇒ 退出码 4（EXIT.corrupt），错误走 stderr', async () => {
    const root = await tempDir()
    const file = join(root, 'bad.jsonl')
    await writeFile(file, HEADER, 'utf8')
    await writeFile(`${file}.repairs`, '{oops\n', 'utf8')

    const r = await run(['--repairs', file], root)
    expect(r.code).toBe(EXIT.corrupt)
    expect(r.err.join('\n')).toMatch(/corrupt repair ledger/)
  })
})
