import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import type { SessionEvent } from '../../../src/session/event/schema.ts'
import { loadEventLines } from '../../../src/session/storage/log-io.ts'
import {
  loadEvents,
  loadEventsDetailed,
  readTailEvents,
  serializeEvent,
  versionHeaderLine,
} from '../../../src/session/storage/jsonl.ts'
import { parseVersionHeader, requireRecord, stripBOM } from '../../../src/session/storage/jsonl-lines.ts'

/**
 * **读侧四种塌陷**（issue #15 / #16 / #21 / #26）。
 *
 * 这一组的共同点：文件里的字节是**写出来的**（不是崩溃残行），但读侧把它解释错了 ——
 * 要么静默放行（造出一个错的会话），要么塌成 `TypeError`（使用者以为代码有 bug）。
 * 四条都在「读入口的第一道关」上，所以判据都长一个样：**同样的输入，改成合法形态就必须读得通**。
 * 那是阴性断言的前提（只测「坏的红了」不测「好的绿着」，等于钉住一个可能本来就坏掉的入口）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-guards-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const S = 's1'
const TS = '2026-11-13T00:00:00.000Z'

function created(seq: number): SessionEvent {
  return { sessionId: S, seq, ts: TS, type: 'session/created' }
}

/** 写一个日志文件（`lines` 已含换行）；返回路径。 */
async function writeLog(name: string, body: string): Promise<string> {
  const file = join(await tempDir(), name)
  await writeFile(file, body)
  return file
}

/** 跑一段预期会抛的东西，把错误**当 `Error` 取出来**（要断言「不是 TypeError」就得看构造器名）。 */
async function 捕获(fn: () => Promise<unknown>): Promise<Error> {
  try {
    await fn()
  } catch (error) {
    return error as Error
  }
  throw new Error('预期抛错，但没有抛')
}

describe('#15 首条 seq 必须是 1', () => {
  it('截头日志（首条 seq=5）当场红，错在 EventLog.restore 这一个真入口上', async () => {
    const file = await writeLog('head-cut.jsonl', versionHeaderLine() + serializeEvent(created(5)) + serializeEvent(created(6)))
    await expect(loadEventsDetailed(file)).rejects.toThrow(/首条事件 seq 必须是 1（收到 5）/)
    // 用户真正走的那条路（restore 是最容易把「读回来的会话」当真的一处）
    await expect(EventLog.restore(file)).rejects.toThrow(/首条事件 seq 必须是 1/)
  })

  it('同一条日志，seq 从 1 起就读得通（阴性断言的前提）', async () => {
    const file = await writeLog('head-ok.jsonl', versionHeaderLine() + serializeEvent(created(1)) + serializeEvent(created(2)))
    expect((await loadEvents(file)).map((e) => e.seq)).toEqual([1, 2])
  })
})

describe('#16 版本头判据要认形状，不看单个字段', () => {
  it('首事件恰好带 $daluoFormat 时不被当版本头吞掉', async () => {
    const 首事件 = JSON.stringify({ ...created(1), $daluoFormat: 1 })
    const file = await writeLog('event-with-field.jsonl', 首事件 + '\n' + serializeEvent(created(2)))
    const r = await loadEventsDetailed(file)
    // 判据原来写的是 `typeof $daluoFormat === 'number'` ⇒ 这里只剩 [2]，首轮**静默消失**
    expect(r.events.map((e) => e.seq)).toEqual([1, 2])
    expect(r.lastSeenSeq).toBe(2)
  })

  it('真版本头仍认得（含「版本头加字段」的未来形态），非整数/非数/带 type 的一律不算', () => {
    expect(parseVersionHeader(versionHeaderLine().trim())).toBe(1)
    expect(parseVersionHeader(JSON.stringify({ $daluoFormat: 1, writtenBy: 'future-build' }))).toBe(1)
    expect(parseVersionHeader(JSON.stringify({ $daluoFormat: 1.5 }))).toBeUndefined()
    expect(parseVersionHeader(JSON.stringify({ $daluoFormat: 0 }))).toBeUndefined()
    expect(parseVersionHeader(JSON.stringify({ $daluoFormat: '1' }))).toBeUndefined()
    expect(parseVersionHeader(JSON.stringify({ $daluoFormat: 1, type: 'session/created' }))).toBeUndefined()
  })

  it('超版本头仍然具名拒绝（收窄判据没有把这道防线一起收掉）', async () => {
    const file = await writeLog('future.jsonl', JSON.stringify({ $daluoFormat: 2 }) + '\n' + serializeEvent(created(1)))
    await expect(loadEvents(file)).rejects.toThrow(/has format version 2.*需升级/)
  })
})

describe('#21 合法 JSON 但不是对象 → 具名损坏错误', () => {
  it('首行 null 报「哪份日志第几行坏了」，而不是 TypeError', async () => {
    const file = await writeLog('null-first.jsonl', 'null\n')
    const err = await 捕获(() => loadEvents(file))
    expect(err).toBeInstanceOf(Error)
    expect(err.name).not.toBe('TypeError')
    expect(err.message).toMatch(/corrupt session log at .*null-first\.jsonl:1: 该行是合法 JSON 但不是对象（null）/)
  })

  it('中间行 null / 数组也照样红', async () => {
    const 中间null = await writeLog('null-mid.jsonl', versionHeaderLine() + serializeEvent(created(1)) + 'null\n' + serializeEvent(created(2)))
    await expect(loadEvents(中间null)).rejects.toThrow(/:3: 该行是合法 JSON 但不是对象（null）/)
    const 数组行 = await writeLog('array.jsonl', versionHeaderLine() + '[1,2]\n')
    await expect(loadEvents(数组行)).rejects.toThrow(/该行是合法 JSON 但不是对象（数组）/)
  })

  it('末行的 null 不被当成 torn tail 容忍（它不是「写一半」，是一整行脏数据）', async () => {
    const file = await writeLog('null-tail.jsonl', versionHeaderLine() + serializeEvent(created(1)) + 'null\n')
    await expect(loadEvents(file)).rejects.toThrow(/不是对象（null）/)
  })

  it('requireRecord 的纯函数契约（两个方向）', () => {
    expect(requireRecord({ a: 1 }, 'p')).toEqual({ a: 1 })
    for (const bad of [null, [], 3, 'x', true]) {
      expect(() => requireRecord(bad, 'corrupt session log at f:9')).toThrow(/corrupt session log at f:9: 该行是合法 JSON 但不是对象/)
    }
  })
})

describe('#26 UTF-8 BOM', () => {
  it('会话日志开头的 BOM 不再让健康日志被判损坏', async () => {
    const file = await writeLog('bom.jsonl', '\uFEFF' + versionHeaderLine() + serializeEvent(created(1)) + serializeEvent(created(2)))
    expect((await loadEvents(file)).map((e) => e.seq)).toEqual([1, 2])
    // 尾部读走的是另一条路径（按字节切行），BOM 也要在它那儿剥
    expect((await readTailEvents(file, 5)).map((e) => e.seq)).toEqual([1, 2])
  })

  it('记忆/工作区日志共用同一套守卫（BOM + null 都挡住）', async () => {
    const ok = await writeLog('memory-bom.jsonl', '\uFEFF' + versionHeaderLine() + '{"type":"memory/saved","seq":1}\n')
    expect(await loadEventLines(ok, (raw) => raw, { label: 'memory' })).toHaveLength(1)
    const bad = await writeLog('memory-null.jsonl', versionHeaderLine() + 'null\n')
    await expect(loadEventLines(bad, (raw) => raw, { label: 'memory' })).rejects.toThrow(
      /corrupt memory log at .*memory-null\.jsonl:2: 该行是合法 JSON 但不是对象（null）/,
    )
  })

  it('stripBOM 只剥文件首行的一个标记（载荷正文里的 U+FEFF 不碰）', () => {
    expect(stripBOM('\uFEFF{}')).toBe('{}')
    expect(stripBOM('{}')).toBe('{}')
    expect(stripBOM('a\uFEFFb')).toBe('a\uFEFFb')
  })
})

describe('尾部读（readTailEvents）同样挡住这四种塌陷', () => {
  it('末行 null 不被当 torn tail 丢弃并静默返回前面几条', async () => {
    const file = await writeLog('tail-null.jsonl', versionHeaderLine() + serializeEvent(created(1)) + 'null\n')
    await expect(readTailEvents(file, 5)).rejects.toThrow(/不是对象（null）/)
  })

  it('首事件带 $daluoFormat 时尾部读也不少那一条', async () => {
    const 首事件 = JSON.stringify({ ...created(1), $daluoFormat: 1 })
    const file = await writeLog('tail-field.jsonl', 首事件 + '\n' + serializeEvent(created(2)))
    expect((await readTailEvents(file, 5)).map((e) => e.seq)).toEqual([1, 2])
  })
})
