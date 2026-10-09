import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  DEFAULT_EVENT_MAX_BYTES,
  EventTooLargeError,
  EVENT_MAX_BYTES_BY_TYPE,
  PAYLOAD_EVENT_MAX_BYTES,
  appendEvents,
  assertEventSize,
  eventMaxBytes,
  serializeEvent,
} from '../../../src/session/storage/jsonl.ts'
import { EventLog } from '../../../src/session/event-log.ts'
import { MEMORY_LOG_PREFIX } from '../../../src/session/log-ref.ts'
import type { SessionEvent } from '../../../src/session/event/schema.ts'

/** 单事件体积上限（spec/event-size-limit.md，G3-34 + 同源 P0-29）。 */

/**
 * spec 定的两档上限 —— 判据里用**字面量**，不取被测常量。
 * 理由：若取自被测实现，实现错了（或先红桩返回 0）时**构造阶段就崩**（`repeat(-151)` 之类），
 * 红得不是断言失败 —— 那样「判据抓住了实现」这件事就无法证明。
 */
const 控制上限 = 64 * 1024
const 载荷上限 = 2 * 1024 * 1024

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-event-size-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const createdEvent: SessionEvent = {
  sessionId: 's1',
  seq: 1,
  ts: '2026-10-09T00:00:00.000Z',
  type: 'session/created',
}

/** 判据自己的口径实现（**独立于被测实现**：直接由 serializeEvent 现算）。 */
function 行字节(event: SessionEvent): number {
  return Buffer.byteLength(serializeEvent(event), 'utf8') - 1
}

/** 可放大的事件类型（各有一个字符串载荷字段，用来把事件凑到指定字节数）。 */
type 可放大类型 = 'tool/result' | 'goal/set' | 'prompt/system'

function 载荷事件(type: 可放大类型, payload: string, seq: number): SessionEvent {
  const 公共 = { sessionId: 's1', seq, ts: '2026-10-09T00:00:00.000Z' } as const
  switch (type) {
    case 'tool/result':
      return { ...公共, type, toolCallId: 'c1', output: payload }
    case 'goal/set':
      return { ...公共, type, goalId: 'g1', objective: payload, status: 'active' }
    case 'prompt/system':
      return { ...公共, type, content: payload }
  }
}

/**
 * 造一个「落盘那一行」字节数**恰好** = target 的事件（ASCII 载荷斜率 1 ⇒ 一次算出）。
 * 构造后**自证**（构造错会让边界判据失真，必须当场炸而不是悄悄错）。
 */
function 造(target: number, type: 可放大类型 = 'tool/result', seq = 1): SessionEvent {
  const 空长 = 行字节(载荷事件(type, '', seq))
  const e = 载荷事件(type, 'x'.repeat(target - 空长), seq)
  if (行字节(e) !== target) throw new Error(`构造自证失败：期望 ${target}，实得 ${行字节(e)}`)
  return e
}

describe('单事件体积上限：上限表（spec/event-size-limit.md）', () => {
  it('★ 按类型可覆盖：载荷型 2 MiB、控制型 64 KiB、未知类型落默认', () => {
    expect(DEFAULT_EVENT_MAX_BYTES).toBe(控制上限)
    expect(PAYLOAD_EVENT_MAX_BYTES).toBe(载荷上限)
    // 载荷型（内容长度由用户/模型数据决定）→ 覆盖表
    expect(eventMaxBytes('tool/result')).toBe(载荷上限)
    expect(eventMaxBytes('prompt/system')).toBe(载荷上限)
    expect(EVENT_MAX_BYTES_BY_TYPE['tool/result']).toBe(载荷上限)
    expect(EVENT_MAX_BYTES_BY_TYPE['prompt/system']).toBe(载荷上限)
    // 控制型（结构化元数据）→ 默认
    expect(eventMaxBytes('goal/set')).toBe(控制上限)
    expect(eventMaxBytes('plan/mode')).toBe(控制上限)
    // 未知类型（未来的新事件）→ 落默认（安全方向：漏入表 = 收紧，不是放宽）
    expect(eventMaxBytes('never/heard-of')).toBe(控制上限)
  })

  it('表里每个覆盖值都是载荷型上限（没有第二个数字悄悄混进来）', () => {
    for (const [type, limit] of Object.entries(EVENT_MAX_BYTES_BY_TYPE)) {
      expect(limit, `${type} 的覆盖值`).toBe(载荷上限)
    }
  })
})

describe('单事件体积上限：口径（决策 1）', () => {
  it('口径 = 落盘那一行的**内容**字节（含 $sha256、不含末尾换行）', () => {
    const e = 造(1000)
    const 行 = serializeEvent(e)
    expect(行.endsWith('\n')).toBe(true)
    expect(行字节(e)).toBe(Buffer.byteLength(行, 'utf8') - 1)
    expect(行字节(e)).toBe(1000)
    // $sha256 确实计入（不含它算出来的长度更小）
    expect(Buffer.byteLength(JSON.stringify(e), 'utf8')).toBeLessThan(行字节(e))
  })

  it('口径是**字节**不是字符：中文 1 字符 = 3 字节，字符数远小于上限也会超', () => {
    const 中文 = '好'.repeat(22000) // 22000 字符 = 66000 字节 > 64 KiB（65536）
    expect(中文.length).toBe(22000)
    expect(Buffer.byteLength(中文, 'utf8')).toBe(66000)
    const e = 载荷事件('goal/set', 中文, 1)
    expect(() => assertEventSize(e)).toThrow(EventTooLargeError)
  })
})

describe('单事件体积上限：判定（决策 2/5）', () => {
  it('★ 零误报：实测最大量级的事件（31 KiB prompt/system、17 KiB tool/result）不被误伤', () => {
    expect(() => assertEventSize(造(31373, 'prompt/system'))).not.toThrow()
    expect(() => assertEventSize(造(17413, 'tool/result'))).not.toThrow()
  })

  it('边界：恰好等于上限 → 通过；超 1 字节 → 抛', () => {
    expect(() => assertEventSize(造(控制上限, 'goal/set'))).not.toThrow()
    expect(() => assertEventSize(造(控制上限 + 1, 'goal/set'))).toThrow(EventTooLargeError)
  })

  it('★ 两档是真的不同：同一份 payload 在控制型被拒、在载荷型通过', () => {
    const 大小 = 128 * 1024 // > 64 KiB（控制型）、< 2 MiB（载荷型）
    expect(() => assertEventSize(造(大小, 'tool/result'))).not.toThrow()
    expect(() => assertEventSize(造(大小, 'goal/set'))).toThrow(EventTooLargeError)
  })

  it('assertEventSize 是 fluent 的：通过时原样返回该事件', () => {
    const e = 造(500, 'goal/set')
    expect(assertEventSize(e)).toBe(e)
  })

  it('超限错误如实报告 type / 实际字节 / 上限', () => {
    const e = 造(控制上限 + 123, 'goal/set')
    try {
      assertEventSize(e)
      expect.unreachable('应当抛 EventTooLargeError')
    } catch (err) {
      const m = (err as Error).message
      expect(m).toContain('goal/set')
      expect(m).toContain(String(控制上限 + 123))
      expect(m).toContain(String(控制上限))
    }
  })

  it('错误可捕获：instanceof + name（消费方能据此映射成 4xx 并如实报告）', () => {
    try {
      assertEventSize(造(载荷上限 + 1, 'tool/result'))
      expect.unreachable('应当抛')
    } catch (err) {
      expect(err).toBeInstanceOf(EventTooLargeError)
      expect((err as Error).name).toBe('EventTooLargeError')
    }
  })
})

describe('单事件体积上限：两个入队面（决策 5/6）', () => {
  it('★ EventLog.append 超限 ⇒ 抛 + 文件大小不变 + 内存不前进', async () => {
    const file = join(await tempDir(), 's.jsonl')
    const log = await EventLog.restore(file)
    await log.append(createdEvent)
    const 大小前 = (await stat(file)).size
    const 长度前 = log.snapshot().length
    const 态前 = JSON.stringify(log.state)

    const 大 = 造(控制上限 + 1, 'goal/set', 2)
    await expect(log.append(大)).rejects.toThrow(EventTooLargeError)

    expect((await stat(file)).size).toBe(大小前)
    expect(log.snapshot().length).toBe(长度前)
    expect(JSON.stringify(log.state)).toBe(态前)
  })

  it('批量路径（appendEvents，fork 用）同样受检，且一个字节都不写', async () => {
    const file = join(await tempDir(), 'b.jsonl')
    const 大 = 造(控制上限 + 1, 'goal/set', 2)
    await expect(appendEvents(file, [createdEvent, 大])).rejects.toThrow(EventTooLargeError)
    await expect(stat(file)).rejects.toThrow() // 整批 reject ⇒ 文件从未创建
  })

  it('★ 内存会话（createInMemory）超限同样抛，且**不落盘**：两条档同一行判定', async () => {
    const 标签 = MEMORY_LOG_PREFIX + 'event-size-test'
    const log = await EventLog.createInMemory(标签)
    await log.append(createdEvent)
    await expect(log.append(造(控制上限 + 1, 'goal/set', 2))).rejects.toThrow(EventTooLargeError)
    expect(log.snapshot().length).toBe(1)
    // 内存标签既不会去读它、也不会往它写（log-ref.ts 的保留命名空间）。
    // 这一条同时防「标签前缀写错 ⇒ 悄悄落盘、内存档其实没被测到」——本判据第一版就踩了这个坑。
    await expect(stat(标签)).rejects.toThrow()
  })
})
