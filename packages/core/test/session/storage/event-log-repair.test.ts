import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import { loadEvents, readRepairs, repairLedgerPathOf } from '../../../src/session/storage/jsonl.ts'

/**
 * 修复账本的**集成**面（`spec/repair-observability.md`，`G8-25`）：`EventLog.restore` 是修复的
 * **唯一调用点**（全仓 43 处 `EventLog.restore`，含 `server.ts` 17 处 + `cli/src/usage.ts:39` +
 * `cli/src/ls.ts:69` 那些 `onTruncated: () => undefined`）——所以「一处修、全局有账」是这片的核心主张。
 *
 * 同时钉住它的反面：**读侧不得变成写侧**（`spec/session-log-inspect.md` 的口径）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-repair-int-'))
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

describe('EventLog.restore 与修复账本', () => {
  it('★ 遇 torn tail：文件被截断 且 账本出现一条 —— 即便调用方传的是 () => undefined（不静默）', async () => {
    const file = join(await tempDir(), 't.jsonl')
    const 完好 = HEADER + created() + userMsg(2, '你好')
    await writeFile(file, 完好 + '{"sessionId":"s1","seq":3,"ts":"2026-10', 'utf8')

    // server 侧 17 处与 CLI 两处就是这个形状：把截断信息直接丢掉
    const log = await EventLog.restore(file, { onTruncated: () => undefined })

    expect(log.snapshot()).toHaveLength(2)
    const notes = await readRepairs(file)
    expect(notes, '丢了回调也不能丢了事实').toHaveLength(1)
    expect(notes[0]).toMatchObject({ kind: 'torn-tail-repaired', line: 4 })
    expect(notes[0]!.droppedBytes).toBeGreaterThan(0)
    expect(await readFile(file, 'utf8'), '残行必须真被截掉（否则下次 append 变中间损坏行）').toBe(完好)
  })

  it('★ 纯读（loadEvents）不写账：文件未动、账本不出现（读侧无写副作用）', async () => {
    const file = join(await tempDir(), 'r.jsonl')
    const 原文 = HEADER + created() + '{"sessionId":"s1","seq":2,'
    await writeFile(file, 原文, 'utf8')

    expect(await loadEvents(file)).toHaveLength(1)

    expect(await readFile(file, 'utf8'), '检视/检索这条路一个字都不该写').toBe(原文)
    await expect(stat(repairLedgerPathOf(file)), '读侧不该留下账本').rejects.toThrow()
  })

  it('干净会话 EventLog.restore ⇒ 无账本（没修就没账）', async () => {
    const file = join(await tempDir(), 'c.jsonl')
    await writeFile(file, HEADER + created(), 'utf8')

    await EventLog.restore(file)

    await expect(stat(repairLedgerPathOf(file))).rejects.toThrow()
    await expect(readRepairs(file)).resolves.toEqual([])
  })

  /**
   * **残行带结尾换行**（issue #33）：同一个损坏，只因为多一个 `\n` 就从「可自动恢复」变成
   * 「下一次 append 后永久不可读」。旧实现把「文件以换行结尾」当成「没有残行」，
   * 于是这条既没截、也没留账；下一笔 append 追在它后面 ⇒ 它变成中间损坏行。
   *
   * 判据必须**两次 restore 都绿**：只测第一次会看到一个「被忽略并继续」的假修复。
   */
  it('★ 末行非法 JSON 但带结尾换行 ⇒ 同样截断 + 留账，后续 append 后仍可读（issue #33）', async () => {
    const file = join(await tempDir(), 'nl.jsonl')
    const 完好 = HEADER + created() + userMsg(2, '你好')
    const 残行 = '{"sessionId":"s1","seq":3,\n'
    await writeFile(file, 完好 + 残行, 'utf8')

    const log = await EventLog.restore(file, { onTruncated: () => undefined })
    expect(log.snapshot()).toHaveLength(2)
    expect(await readFile(file, 'utf8'), '带换行的残行也必须真被截掉').toBe(完好)
    const notes = await readRepairs(file)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ kind: 'torn-tail-repaired', line: 4 })

    // 关键的后半段：修复之后这些写入照常落盘，下一次 restore 不能再判 corrupt
    const 再写 = await EventLog.restore(file)
    await 再写.append({
      sessionId: 's1',
      seq: 再写.nextSeq(),
      ts: '2026-09-10T03:00:00.000Z',
      type: 'message/user',
      content: '继续',
    })
    const 第三次 = await EventLog.restore(file)
    expect(第三次.snapshot()).toHaveLength(3)
  })
})
