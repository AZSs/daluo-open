import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { appendEvent, appendEvents, eventChecksum, loadEvents, serializeEvent } from '../../../src/session/storage/jsonl.ts'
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

// Windows 没有 POSIX 权限位（stat 恒报 0666 那档），这条判据只在 POSIX 上成立。
describe.skipIf(process.platform === 'win32')('落盘权限：真相日志与旁路账本都用 0600 建文件', () => {
  it('appendEvent 新建的日志是 0600（不是吃 umask 的 0644）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'session.jsonl')
    await appendEvent(file, createdEvent)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  })
})

describe('serializeEvent', () => {
  it('把事件序列化成一行 JSONL（末尾带换行）+ 行级 sha256 前 16 位', () => {
    expect(serializeEvent(createdEvent)).toBe(JSON.stringify({ ...createdEvent, $sha256: eventChecksum(createdEvent) }) + '\n')
  })
})

describe('行级校验和（G3-07）', () => {
  it('append 自动带 $sha256；load 校验通过并剥掉存储字段（事件本身不变）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await appendEvent(file, createdEvent)
    const line = (await readFile(file, 'utf8')).trim().split('\n')[1]
    const raw = JSON.parse(line!) as Record<string, unknown>
    expect(raw['$sha256']).toBe(eventChecksum(createdEvent))
    await expect(loadEvents(file)).resolves.toEqual([createdEvent])
  })

  it('老日志没有 $sha256 → 照读（零迁移）', async () => {
    const file = join(await tempDir(), 'old.jsonl')
    await writeFile(file, JSON.stringify(createdEvent) + '\n', 'utf8')
    await expect(loadEvents(file)).resolves.toEqual([createdEvent])
  })

  it('★ 内容被外部改过但 JSON 仍合法 → fail loud（这正是 CRC/只查 JSON 防不住的形态）', async () => {
    const file = join(await tempDir(), 'tampered.jsonl')
    await appendEvent(file, createdEvent)
    const text = await readFile(file, 'utf8')
    const tampered = text.replace('"type":"session/created"', '"type":"message/user"')
    await writeFile(file, tampered, 'utf8')
    await expect(loadEvents(file)).rejects.toThrow(/事件校验和不匹配/)
  })

  it('$sha256 本身被改坏 → fail loud（不是静默当无校验）', async () => {
    const file = join(await tempDir(), 'badsum.jsonl')
    await appendEvent(file, createdEvent)
    const raw = JSON.parse((await readFile(file, 'utf8')).trim().split('\n')[1]!) as Record<string, unknown>
    raw['$sha256'] = '0'.repeat(16)
    await writeFile(file, JSON.stringify(raw) + '\n', 'utf8')
    await expect(loadEvents(file)).rejects.toThrow(/\$sha256 不是字符串|事件校验和不匹配/)
  })

  it('批量 append 同样带校验和（fork 前缀不绕过完整性）', async () => {
    const file = join(await tempDir(), 'batch.jsonl')
    await appendEvents(file, [createdEvent, { sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: 'x' }])
    const lines = (await readFile(file, 'utf8')).trim().split('\n').slice(1)
    expect(lines).toHaveLength(2)
    for (const line of lines) {
      const raw = JSON.parse(line) as Record<string, unknown>
      expect(typeof raw['$sha256']).toBe('string')
    }
    await expect(loadEvents(file)).resolves.toHaveLength(2)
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

/** 批量 append 原语（spec/session-lifecycle.md 决策 2：fork 前缀单次写入 + 单次 fsync）。 */
describe('appendEvents（批量）', () => {
  it('单次写入 + 单次 fsync（逐条 append 是每事件一次 fsync，3000 事件会话 fork 慢到不可用）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'fork.jsonl')
    const events: SessionEvent[] = Array.from({ length: 5 }, (_, i): SessionEvent =>
      i === 0
        ? { sessionId: 's-new', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' }
        : { sessionId: 's-new', seq: i + 1, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `m${i}` })
    // node 不直接导出 FileHandle 类：从实例偷原型（spy 挂在原型上能数到所有句柄的调用）
    const probe = await open(join(dir, 'probe'), 'a+')
    const proto = Object.getPrototypeOf(probe) as {
      sync: () => Promise<void>
      write: (data: string | Uint8Array) => Promise<unknown>
    }
    await probe.close()
    const syncSpy = vi.spyOn(proto, 'sync')
    const writeSpy = vi.spyOn(proto, 'write')
    let syncCalls = 0
    let writeCalls = 0
    try {
      await appendEvents(file, events)
      // 计数须在 mockRestore 前取（restore 会清零 mock 状态）
      syncCalls = syncSpy.mock.calls.length
      writeCalls = writeSpy.mock.calls.length
    } finally {
      syncSpy.mockRestore()
      writeSpy.mockRestore()
    }
    expect(syncCalls).toBe(1) // 整批一次 fsync
    expect(writeCalls).toBe(1) // 版本头 + 5 条事件合成一次 write
    await expect(loadEvents(file)).resolves.toEqual(events)
  })

  it('空文件自动带版本头（与单条 append 同纪律）', async () => {
    const file = join(await tempDir(), 'fork.jsonl')
    await appendEvents(file, [createdEvent])
    const text = await readFile(file, 'utf8')
    expect(text.startsWith('{"$daluoFormat":1}\n')).toBe(true)
  })

  it('torn tail 之后批量写：先补换行把残行隔开（新事件自成一整行，不被残行拼坏）', async () => {
    const file = join(await tempDir(), 'torn.jsonl')
    // 末行写一半（无结尾换行）
    await writeFile(file, '{"$daluoFormat":1}\n' + JSON.stringify(createdEvent) + '\n{"sessionId":', 'utf8')
    const next: SessionEvent = {
      sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: 'fork 之后',
    }
    await appendEvents(file, [next])
    // 纪律与单条 append 相同：残行与新事件之间有换行隔开（残行随后成中间行、load 会 fail loud，
    // 那是既有的「先 restore 修复再续写」流程管的事）——这里只钉住「新事件没被写坏」
    const text = await readFile(file, 'utf8')
    expect(text.endsWith('\n' + serializeEvent(next))).toBe(true)
  })

  it('expected 身份不符 → fail loud（与单条 append 同防线）', async () => {
    const file = join(await tempDir(), 'id.jsonl')
    await appendEvents(file, [createdEvent])
    const stale = { dev: 1, ino: 1, size: 1 } // 伪造的过期身份
    const next: SessionEvent = {
      sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: 'x',
    }
    await expect(appendEvents(file, [next], stale)).rejects.toThrow(/已被外部改动/)
  })

  it('空批是 no-op（返回当前身份，不写头不 fsync）', async () => {
    const file = join(await tempDir(), 'noop.jsonl')
    await expect(appendEvents(file, [])).resolves.toBeUndefined()
    await expect(loadEvents(file)).resolves.toEqual([])
  })
})

/**
 * 批量写的**写前校验**（issue #24）：批内任一条不合法 ⇒ 整批拒收，一个字节都不写。
 *
 * 为什么要有这组：`EventLog.append` 有 schema/seq 校验，而 `appendEvents` 是「成批已知合法」的快捷
 * 通道，此前**只过体积上限**。于是「seq 乱序 / 跳号 / 从 0 起」的一批会原样落盘，坏在**下次 restore**——
 * 那时代码早离开现场，日志已经坏了。每条判据都同时钉「拒了」和「磁盘没被碰」，
 * 并配一条阳性（合法批照常写通），否则「永远 reject」也能让这组全绿。
 */
describe('appendEvents 写前校验：不合法的批一个字节都不写（issue #24）', () => {
  const 用户 = (seq: number, content = 'x'): SessionEvent => ({
    sessionId: 's1', seq, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content,
  })

  it('★ 批内 seq 不连续（跳号）⇒ 拒，文件从未创建', async () => {
    const file = join(await tempDir(), 'gap.jsonl')
    await expect(appendEvents(file, [createdEvent, 用户(3)])).rejects.toThrow(/批内 seq 不连续/)
    await expect(stat(file)).rejects.toThrow() // 整批 reject ⇒ 一个字节都没写
  })

  it('★ 批内 seq 重复 ⇒ 拒（重复 seq 是最容易「看起来正常」的坏批）', async () => {
    const file = join(await tempDir(), 'dup.jsonl')
    await expect(appendEvents(file, [createdEvent, 用户(1)])).rejects.toThrow(/批内 seq 不连续/)
    await expect(stat(file)).rejects.toThrow()
  })

  it('★ 空文件上首批不从 1 起 ⇒ 拒（先有空洞就会一直带下去）', async () => {
    const file = join(await tempDir(), 'from3.jsonl')
    await expect(appendEvents(file, [用户(3)])).rejects.toThrow(/须从 1 起/)
    await expect(stat(file)).rejects.toThrow()
  })

  it('★ 与文件不衔接（已有日志到 seq 1，这批从 5 起）⇒ 拒，且**已有字节一个不动**', async () => {
    const file = join(await tempDir(), 'join.jsonl')
    await appendEvent(file, createdEvent)
    const 前 = await readFile(file, 'utf8')
    await expect(appendEvents(file, [用户(5)])).rejects.toThrow(/不衔接/)
    expect(await readFile(file, 'utf8')).toBe(前)
  })

  it('★ 不合契约的事件（缺 sessionId）⇒ 拒，文件从未创建', async () => {
    const file = join(await tempDir(), 'schema.jsonl')
    const 缺字段 = { seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' } as unknown as SessionEvent
    await expect(appendEvents(file, [缺字段])).rejects.toThrow(/不合契约/)
    await expect(stat(file)).rejects.toThrow()
  })

  it('阳性前提：合法批照常写通，且**跨批**衔接（第二批从文件最大 seq + 1 起）', async () => {
    const file = join(await tempDir(), 'ok.jsonl')
    await appendEvents(file, [createdEvent, 用户(2)])
    await appendEvents(file, [用户(3), 用户(4)])
    await expect(loadEvents(file)).resolves.toHaveLength(4)
  })
})
