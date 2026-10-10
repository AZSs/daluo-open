import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import {
  appendEvent,
  readRepairs,
  recordRepair,
  repairLedgerPathOf,
} from '../../../src/session/storage/jsonl.ts'

/**
 * 旁路写失败**端到端**降级（`spec/side-channel-fail-safe.md`，`G3-32` / `G8-24`）——两半都要钉：
 *
 * - **正向**（修的那半）：修复账本（旁路）写不进去 ⇒ `EventLog.restore` **照常返回**，
 *   会话完整恢复，只多一条 warn。修前：`EISDIR` 抛出 ⇒ **一次续跑因为一份旁路账本而失败**。
 * - **反向**（不许退让的那半）：会话日志（真相）写不进去 ⇒ **仍然抛**，不许被 seam 吞成静默。
 *
 * 故障注入用**目录占位**（把 `<file>.repairs` 建成目录 ⇒ `EISDIR`），不 mock 模块。
 * 「不抛」类判据写成 `捕获(...) → expect(错误).toBeUndefined()`：真抛出来是崩出来的红，不是断言。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sidech-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  vi.restoreAllMocks()
})

const HEADER = '{"$daluoFormat":1}\n'
const created = (seq = 1): string =>
  JSON.stringify({ sessionId: 's1', seq, ts: '2026-09-10T01:00:00.000Z', type: 'session/created' }) + '\n'

async function 捕获<T>(fn: () => Promise<T>): Promise<{ 错误: unknown; 值: T | undefined }> {
  try {
    return { 错误: undefined, 值: await fn() }
  } catch (错误) {
    return { 错误, 值: undefined }
  }
}

/** 收集 console.warn 的支架（生产路径用缺省出口，判据要能看见它）。 */
function 收集warn(): string[] {
  const 袋子: string[] = []
  vi.spyOn(console, 'warn').mockImplementation((...参数: unknown[]) => {
    袋子.push(参数.map((p) => String(p)).join(' '))
  })
  return 袋子
}

describe('旁路降级 vs 真相 fail loud（同一故障，两种语义）', () => {
  it('★ 真相写失败仍 fail loud：会话日志写不进去 ⇒ 抛（不许被旁路 seam 吞）', async () => {
    const 路径 = join(await tempDir(), 'log.jsonl')
    await mkdir(路径) // 同路径占成目录 ⇒ 写它必 EISDIR

    const 事件 = {
      sessionId: 's1',
      seq: 1,
      ts: '2026-09-10T01:00:00.000Z',
      type: 'session/created',
    } as unknown as Parameters<typeof appendEvent>[1]

    收集warn()
    const 结果 = await 捕获(() => appendEvent(路径, 事件))
    expect(结果.错误, '真相写失败必须抛 —— 事件即真相，写不进去就不能假装成功').toBeDefined()
  })

  it('★ 旁路写失败降级：`recordRepair` 写不进去 ⇒ 不抛 + 一条 warn（含 repair-ledger）', async () => {
    const sessionFile = join(await tempDir(), 's.jsonl')
    await mkdir(repairLedgerPathOf(sessionFile)) // 账本路径占成目录 ⇒ EISDIR（不是 ENOENT，故走不到自愈）

    const warn = 收集warn()
    const 结果 = await 捕获(() =>
      recordRepair(sessionFile, {
        at: '2026-10-10T00:00:00.000Z',
        kind: 'torn-tail-repaired',
        line: 4,
        droppedBytes: 12,
        reason: 'Unexpected end of JSON input',
      }),
    )

    expect(结果.错误, '旁路记录器绝不抛').toBeUndefined()
    expect(warn.some((行) => 行.includes('repair-ledger'))).toBe(true)
    expect(warn.some((行) => 行.includes('[side-channel]'))).toBe(true)
  })

  it('★ 修账写失败 ⇒ `EventLog.restore` 仍成功：会话完整恢复，只多一条 warn', async () => {
    const file = join(await tempDir(), 't.jsonl')
    const 完好 = HEADER + created()
    await writeFile(file, 完好 + '{"sessionId":"s1","seq":2,"ts":"2026-10', 'utf8') // 末行写一半
    await mkdir(repairLedgerPathOf(file)) // 账本写不进去

    const warn = 收集warn()
    const 结果 = await 捕获(() => EventLog.restore(file, { onTruncated: () => undefined }))

    expect(结果.错误, '一份旁路账本写不进去，不该让整次续跑失败').toBeUndefined()
    expect(结果.值?.snapshot(), '会话必须完整恢复（截掉残行后剩 1 条）').toHaveLength(1)
    expect(await readFile(file, 'utf8'), '残行仍必须真被截掉').toBe(完好)
    expect(warn.some((行) => 行.includes('repair-ledger'))).toBe(true)
  })

  it('账本写得进去 ⇒ 不吵、账本恰一条（降级只在失败时出声）', async () => {
    const sessionFile = join(await tempDir(), 'ok.jsonl')
    const warn = 收集warn()
    await recordRepair(sessionFile, {
      at: '2026-10-10T00:00:00.000Z',
      kind: 'torn-tail-repaired',
      line: 4,
      droppedBytes: 7,
      reason: 'x',
    })
    expect(warn).toHaveLength(0)
    await expect(readRepairs(sessionFile)).resolves.toHaveLength(1)
    await expect(stat(repairLedgerPathOf(sessionFile))).resolves.toBeTruthy()
  })
})
