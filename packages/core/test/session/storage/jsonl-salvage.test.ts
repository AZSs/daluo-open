import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { readEventsSalvage } from '../../../src/session/storage/jsonl-salvage.ts'
import { checksumOf } from '../../../src/session/storage/jsonl-lines.ts'

/**
 * **抢救读**（2026-11-25，`daluo log --salvage`）。
 *
 * 为什么单独一个入口：真相读（`loadEventsDetailed` / `readTailEvents`）遇到中间坏行必须 fail loud——
 * 那是纪律。于是「日志坏了」成了死路（本机 144 份里 15 份校验和不匹配，既读不到内容也查不出原因）。
 * 抢救读是**只读、显式、带报告**的第二条路：坏行跳过、逐条说清第几行为什么，**绝不改盘**。
 */
const dirs: string[] = []
async function tempFile(lines: string[]): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-salvage-'))
  dirs.push(d)
  const f = join(d, 's.jsonl')
  await writeFile(f, `${lines.join('\n')}\n`, 'utf8')
  return f
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

const 事件 = (seq: number, content = `第 ${seq} 条`): Record<string, unknown> => ({ sessionId: 's1', seq, ts: '2026-11-25T00:00:00.000Z', type: 'message/user', content })
const 行 = (e: Record<string, unknown>): string => JSON.stringify({ ...e, $sha256: checksumOf(e) })

describe('readEventsSalvage（只读抢救读）', () => {
  it('★ 干净文件：全读出来、零跳过（与真相读同结果）', async () => {
    const f = await tempFile(['{"$daluoFormat":1}', 行(事件(1)), 行(事件(2))])
    const r = await readEventsSalvage(f)
    expect(r.events.map((e) => e.seq)).toEqual([1, 2])
    expect(r.skipped).toEqual([])
    expect(r.version).toBe(1)
  })

  it('★ 校验和不匹配：跳过那一行、给**绝对行号**与原因，其余照读', async () => {
    const 坏 = 事件(2)
    const 坏行 = JSON.stringify({ ...坏, content: '被改过了', $sha256: checksumOf(坏) })
    const f = await tempFile(['{"$daluoFormat":1}', 行(事件(1)), 坏行, 行(事件(3))])
    const r = await readEventsSalvage(f)
    expect(r.events.map((e) => e.seq)).toEqual([1, 3])
    expect(r.skipped).toHaveLength(1)
    expect(r.skipped[0]!.line, '第 3 行（版本头算第 1 行）').toBe(3)
    expect(r.skipped[0]!.reason).toContain('校验和不匹配')
  })

  it('★ 中间坏行 / 非对象行 / schema 非法：各自一条原因，都不抛', async () => {
    const f = await tempFile([
      '{"$daluoFormat":1}',
      行(事件(1)),
      'not json',
      'null',
      JSON.stringify({ ...事件(4), type: 'no/such-type', $sha256: checksumOf({ ...事件(4), type: 'no/such-type' }) }),
      JSON.stringify({ sessionId: 's1', seq: 5, ts: 'x', type: 'message/user', $sha256: checksumOf({ sessionId: 's1', seq: 5, ts: 'x', type: 'message/user' }) }),
    ])
    const r = await readEventsSalvage(f)
    expect(r.events.map((e) => e.seq)).toEqual([1])
    expect(r.skipped.map((s) => s.line)).toEqual([3, 4, 5, 6])
    expect(r.skipped[0]!.reason).toContain('JSON 解析失败')
    expect(r.skipped[2]!.reason).toContain('不认识的事件类型')
    expect(r.skipped[3]!.reason).toContain('schema 校验失败')
  })

  it('★ 只读：抢救之后文件字节一个都不变', async () => {
    const f = await tempFile(['{"$daluoFormat":1}', 行(事件(1)), '{bad'])
    const 前 = await readFile(f)
    await readEventsSalvage(f)
    expect(await readFile(f)).toEqual(前)
  })

  it('★ 文件不存在 → 空结果（不抛，与真相读同口径）', async () => {
    const r = await readEventsSalvage('/nonexistent/x.jsonl')
    expect(r).toEqual({ events: [], skipped: [] })
  })

  it('★ 版本比代码新：整份读不了，如实给一行原因（而不是假装读完）', async () => {
    const f = await tempFile(['{"$daluoFormat":999}', 行(事件(1))])
    const r = await readEventsSalvage(f)
    expect(r.events).toEqual([])
    expect(r.skipped[0]!.reason).toContain('需升级')
  })
})
