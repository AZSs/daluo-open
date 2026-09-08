import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { appendEvent, loadEvents, serializeEvent } from '../../../src/session/storage/jsonl.ts'
import { foldSession } from '../../../src/session/fold.ts'
import type { SessionEvent } from '../../../src/session/event/schema.ts'

/** JSONL 事件日志存储层 v1 — 纯文件读写（spec: spec/jsonl-store.md）。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-jsonl-'))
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
  ts: '2026-09-07T00:00:00.000Z',
  type: 'session/created',
}

describe('serializeEvent', () => {
  it('把事件序列化成一行 JSONL（末尾带换行）', () => {
    expect(serializeEvent(createdEvent)).toBe(JSON.stringify(createdEvent) + '\n')
  })
})

describe('appendEvent / loadEvents', () => {
  it('append 到新文件：文件自动建并带版本头，load 回原事件', async () => {
    const file = join(await tempDir(), 's1.jsonl')
    await appendEvent(file, createdEvent)

    const text = await readFile(file, 'utf8')
    expect(text.startsWith('{"$daluoFormat":1}\n')).toBe(true)

    await expect(loadEvents(file)).resolves.toEqual([createdEvent])
  })

  it('连续 append 多条：load 有序全回', async () => {
    const file = join(await tempDir(), 's1.jsonl')
    const events: SessionEvent[] = [
      createdEvent,
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/user',
        content: 'hi',
      },
      {
        sessionId: 's1',
        seq: 3,
        ts: '2026-09-07T00:00:02.000Z',
        type: 'message/assistant',
        content: [{ type: 'text', text: 'hello' }],
      },
    ]
    for (const event of events) await appendEvent(file, event)

    await expect(loadEvents(file)).resolves.toEqual(events)
  })

  it('文件不存在：load 返回空数组（视为新会话）', async () => {
    const file = join(await tempDir(), 'nope.jsonl')
    await expect(loadEvents(file)).resolves.toEqual([])
  })

  it('中间损坏行：load throw（fail loud，不静默吞）', async () => {
    const file = join(await tempDir(), 'bad.jsonl')
    await writeFile(
      file,
      '{"$daluoFormat":1}\n' + JSON.stringify(createdEvent) + '\n' + '{"broken": ' + '\n',
      'utf8',
    )

    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
  })

  it('文件尾 torn tail（JSON 写一半）：load throw', async () => {
    const file = join(await tempDir(), 'torn.jsonl')
    await writeFile(file, '{"$daluoFormat":1}\n{"sessionId":', 'utf8')

    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
  })

  it('格式版本高于当前：load throw「需升级」', async () => {
    const file = join(await tempDir(), 'future.jsonl')
    await writeFile(file, '{"$daluoFormat":99}\n', 'utf8')

    await expect(loadEvents(file)).rejects.toThrow(/需升级/)
  })

  it('0 字节空文件（崩溃残留）append 时补写版本头', async () => {
    const file = join(await tempDir(), 'empty.jsonl')
    await writeFile(file, '', 'utf8') // 模拟上次回滚 truncate 后残留的空文件

    await appendEvent(file, createdEvent)

    const text = await readFile(file, 'utf8')
    expect(text.startsWith('{"$daluoFormat":1}\n')).toBe(true)
    await expect(loadEvents(file)).resolves.toEqual([createdEvent])
  })

  it('无版本头老文件：load 从首行当事件宽容回退（spec 决策 1）', async () => {
    const file = join(await tempDir(), 'old.jsonl')
    // 老文件/手写：无 $daluoFormat 头，直接事件行
    await writeFile(file, JSON.stringify(createdEvent) + '\n', 'utf8')

    await expect(loadEvents(file)).resolves.toEqual([createdEvent])
  })

  it('round-trip：append → load → fold 结果与内存 fold 一致', async () => {
    const file = join(await tempDir(), 's1.jsonl')
    const events: SessionEvent[] = [
      createdEvent,
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/user',
        content: 'hi',
      },
      {
        sessionId: 's1',
        seq: 3,
        ts: '2026-09-07T00:00:02.000Z',
        type: 'message/assistant',
        content: [{ type: 'text', text: 'hello' }],
      },
    ]
    for (const event of events) await appendEvent(file, event)

    const loaded = await loadEvents(file)
    expect(foldSession(loaded)).toEqual(foldSession(events))
  })
})
