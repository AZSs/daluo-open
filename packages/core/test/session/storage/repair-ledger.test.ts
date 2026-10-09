import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  readRepairs,
  recordRepair,
  repairLedgerPathOf,
  repairTornTail,
  repairTornTailRecorded,
} from '../../../src/session/storage/jsonl.ts'

/**
 * 崩溃修复的可观测性（`spec/repair-observability.md`，`G8-25`）：修复账本。
 *
 * 要钉的性质有四条：
 * - **真修复才写账**（干净文件零痕迹）；
 * - **字段如实**（kind / line / droppedBytes / at / reason）；
 * - **命名安全**（后缀不落 `.jsonl`，6 处会话枚举不受影响）；
 * - **账本损坏 fail loud**（审计材料不许静默当成「没修过」）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-repair-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const HEADER = '{"$daluoFormat":1}\n'
function created(seq = 1): string {
  return JSON.stringify({ sessionId: 's1', seq, ts: '2026-09-10T01:00:00.000Z', type: 'session/created' }) + '\n'
}
function userMsg(seq: number, content: string): string {
  return JSON.stringify({ sessionId: 's1', seq, ts: '2026-09-10T02:00:00.000Z', type: 'message/user', content }) + '\n'
}

describe('修复账本（spec/repair-observability.md）', () => {
  it('★ 干净文件零痕迹：没有残行可截 ⇒ 不写账、不建账本文件', async () => {
    const file = join(await tempDir(), 'clean.jsonl')
    await writeFile(file, HEADER + created() + userMsg(2, '你好'), 'utf8') // 以换行结尾，无残行

    await repairTornTailRecorded(file, { file, line: 3, reason: '不该发生' }, 1_700_000_000_000)

    await expect(stat(repairLedgerPathOf(file)), '没真修过就不该冒出账本').rejects.toThrow()
    await expect(readRepairs(file)).resolves.toEqual([])
    expect(await readFile(file, 'utf8'), '干净文件一个字都不该动').toBe(HEADER + created() + userMsg(2, '你好'))
  })

  it('★ 真修复 ⇒ 账本恰一条，字段如实（kind / line / droppedBytes / at / reason）', async () => {
    const file = join(await tempDir(), 'torn.jsonl')
    const 残行 = '{"sessionId":"s1","seq":3,"ts":"2026-10'
    await writeFile(file, HEADER + created() + 残行, 'utf8') // 无结尾换行 = 典型 torn tail

    const at = 1_700_000_000_000
    await repairTornTailRecorded(file, { file, line: 3, reason: 'Unexpected end of JSON input' }, at)

    const notes = await readRepairs(file)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ kind: 'torn-tail-repaired', line: 3 })
    expect(notes[0]!.droppedBytes, '如实记截了多少字节').toBe(Buffer.byteLength(残行, 'utf8'))
    expect(notes[0]!.at).toBe(new Date(at).toISOString())
    expect(notes[0]!.reason).toContain('JSON')
    // 修复真发生了（否则残行会在下次 append 时变成中间损坏行）
    expect(await readFile(file, 'utf8')).toBe(HEADER + created())
  })

  it('账本 append-only：写两条 ⇒ 读回两条、顺序 = 写入顺序', async () => {
    const file = join(await tempDir(), 'two.jsonl')
    await recordRepair(file, { at: '2026-01-01T00:00:00.000Z', kind: 'torn-tail-repaired', line: 3, droppedBytes: 10, reason: 'a' })
    await recordRepair(file, { at: '2026-01-02T00:00:00.000Z', kind: 'torn-tail-repaired', line: 9, droppedBytes: 20, reason: 'b' })

    const notes = await readRepairs(file)
    expect(notes.map((n) => n.line)).toEqual([3, 9])
    expect(notes[1]!.droppedBytes).toBe(20)
    expect(notes[1]!.reason).toBe('b')
  })

  it('账本不存在 ⇒ readRepairs 得 []（没修过就是空账，不是错误）', async () => {
    const file = join(await tempDir(), 'none.jsonl')
    await expect(readRepairs(file)).resolves.toEqual([])
  })

  it('★ 命名安全：账本后缀不落 `.jsonl` ⇒ 会话枚举（endsWith(".jsonl")）数不到它', async () => {
    const dir = await tempDir()
    const file = join(dir, 's-1.jsonl')
    await writeFile(file, HEADER + created(), 'utf8')
    await recordRepair(file, { at: '2026-01-01T00:00:00.000Z', kind: 'torn-tail-repaired', line: 3, droppedBytes: 5, reason: 'x' })

    expect(repairLedgerPathOf(file)).toBe(`${file}.repairs`)
    const 会话 = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
    expect(会话, '账本若以 .jsonl 结尾，daluo ls 会多出一个假会话').toEqual(['s-1.jsonl'])
  })

  it('★ 账本行损坏 ⇒ fail loud（审计材料不许被静默当成「没修过」）', async () => {
    const file = join(await tempDir(), 'bad.jsonl')
    await writeFile(`${file}.repairs`, '{"at":"2026-01-01T00:00:00.000Z","kind":"torn-tail-repaired",\n', 'utf8')

    await expect(readRepairs(file)).rejects.toThrow(/corrupt repair ledger/)
  })

  it('repairTornTail 本体行为不变：无残行 ⇒ 逐字节不变；有残行 ⇒ 截到最后一个换行', async () => {
    const dir = await tempDir()
    const clean = join(dir, 'clean.jsonl')
    const 原文 = HEADER + created() + userMsg(2, '你好')
    await writeFile(clean, 原文, 'utf8')
    await repairTornTail(clean)
    expect(await readFile(clean, 'utf8')).toBe(原文)

    const torn = join(dir, 'torn.jsonl')
    await writeFile(torn, HEADER + created() + '{"a":', 'utf8')
    await repairTornTail(torn)
    expect(await readFile(torn, 'utf8')).toBe(HEADER + created())
  })
})
