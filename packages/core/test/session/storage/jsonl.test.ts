import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

  it('中间损坏行（其后仍有内容）：load throw（fail loud，不静默吞）', async () => {
    const file = join(await tempDir(), 'bad.jsonl')
    // 注意：损坏行后**必须有后续内容**才算「中间」——否则那是 torn tail（末行容忍，见 torn-tail.test.ts）
    await writeFile(
      file,
      '{"$daluoFormat":1}\n' + JSON.stringify(createdEvent) + '\n' + '{"broken": ' + '\n' +
        JSON.stringify({ sessionId: 's1', seq: 2, ts: '2026-09-10T02:00:00.000Z', type: 'message/user', content: '后续' }) + '\n',
      'utf8',
    )

    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
  })

  it('文件尾 torn tail（JSON 写一半）：容忍截断 + onTruncated 信号（spec/jsonl-store.md 演进）', async () => {
    const file = join(await tempDir(), 'torn.jsonl')
    await writeFile(
      file,
      '{"$daluoFormat":1}\n' + JSON.stringify(createdEvent) + '\n{"sessionId":',
      'utf8',
    )

    // 崩溃残行不再让整个会话弃档：保留前面已落盘的事件，并经回调告知（不静默）
    const onTruncated = vi.fn()
    const events = await loadEvents(file, { onTruncated })
    expect(events).toHaveLength(1)
    expect(events[0]!.type).toBe('session/created')
    expect(onTruncated).toHaveBeenCalledTimes(1)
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

describe('父目录缺失自愈（真实组队审查暴露的 ENOENT）', () => {
  it('append 到父目录不存在的路径 → 自动补建目录后写入成功（不抛 ENOENT）', async () => {
    const base = await mkdtemp(join(tmpdir(), 'daluo-jsonl-mkdir-'))
    dirs.push(base)
    const file = join(base, 'no-such-dir', 'nested', 'peer.jsonl')
    // 前置：父目录确实不存在
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    await appendEvent(file, {
      sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created',
    })
    // 自愈：目录被补建，事件真落盘且可读回
    const loaded = await loadEvents(file)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.type).toBe('session/created')
  })

  it('父目录已存在时行为不变（不多余副作用）', async () => {
    const base = await mkdtemp(join(tmpdir(), 'daluo-jsonl-existing-'))
    dirs.push(base)
    const file = join(base, 's.jsonl')
    await appendEvent(file, {
      sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created',
    })
    await appendEvent(file, {
      sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: 'hi',
    })
    expect(await loadEvents(file)).toHaveLength(2)
  })
})

describe('日志文件被外部非法替换 → fail loud（防内存/磁盘分叉）', () => {
  it('显式传身份：文件被外部替换 → 拒（不静默重建、不丢历史）', async () => {
    const base = await mkdtemp(join(tmpdir(), 'daluo-trunc-detect-'))
    dirs.push(base)
    const file = join(base, 's.jsonl')
    const id1 = await appendEvent(file, { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    const id2 = await appendEvent(file, { sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: '第一条' }, id1)

    // 外部删除（模拟 rm -rf 目录 / 日志被清）
    await rm(file, { force: true })

    // 继续 append（传上一轮身份）：必须 fail loud
    // 此前会静默从零重建 → 内存 3 条 vs 磁盘 1 条，前两条永久丢失
    await expect(
      appendEvent(file, { sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:02.000Z', type: 'message/user', content: '删除后写的' }, id2),
    ).rejects.toThrow(/已被外部改动/i)
  })

  it('不传身份 → 保持旧行为（不校验，兼容既有调用方）', async () => {
    const base = await mkdtemp(join(tmpdir(), 'daluo-trunc-compat-'))
    dirs.push(base)
    const file = join(base, 's.jsonl')
    await appendEvent(file, { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    await rm(file, { force: true })
    // 无 expected → 照旧重建（本层不强制；强制在 EventLog 层）
    await appendEvent(file, { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    expect(await loadEvents(file)).toHaveLength(1)
  })

  it('**单进程正常续写不受影响**（无外部改动时逐条 append 照常）', async () => {
    const base = await mkdtemp(join(tmpdir(), 'daluo-trunc-ok-'))
    dirs.push(base)
    const file = join(base, 's.jsonl')
    for (let seq = 1; seq <= 4; seq++) {
      await appendEvent(file, {
        sessionId: 's1', seq, ts: `2026-09-07T00:00:0${seq}.000Z`,
        ...(seq === 1 ? { type: 'session/created' as const } : { type: 'message/user' as const, content: `m${seq}` }),
      })
    }
    expect(await loadEvents(file)).toHaveLength(4)
  })
})

describe('loadEvents 校验 seq 单调唯一（审计 B10）', () => {
  it('seq 重复/回退的日志 → 拒（此前「能读不能续写」）', async () => {
    const base = await mkdtemp(join(tmpdir(), 'daluo-seq-check-'))
    dirs.push(base)
    const file = join(base, 's.jsonl')
    // 人工造坏日志：seq 1,2,1,2（并发写坏的真实形态）
    const rows = [
      { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' },
      { sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: 'a' },
      { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:02.000Z', type: 'message/user', content: 'b' },
    ]
    await writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    await expect(loadEvents(file)).rejects.toThrow(/seq/i)
  })

  it('正常递增日志照常读（不误伤）', async () => {
    const base = await mkdtemp(join(tmpdir(), 'daluo-seq-ok-'))
    dirs.push(base)
    const file = join(base, 's.jsonl')
    await appendEvent(file, { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    await appendEvent(file, { sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: 'hi' })
    expect(await loadEvents(file)).toHaveLength(2)
  })
})
