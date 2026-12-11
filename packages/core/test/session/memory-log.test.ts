import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, appendEventLocked, withEventLogWriteLock } from '../../src/session/event-log.ts'
import { claimWriterLock, writerLockFile } from '../../src/session/writer-lock.ts'
import { emptySession } from '../../src/session/fold.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 内存会话日志（`spec/embedding-sdk.md`，`G9-14`）。
 *
 * 要钉死的性质：**内存日志与文件日志是同一份 `EventLog`，只换了存储** —— runtime schema 校验、
 * seq 单调、sessionId 一致、孤儿 `tool/result` 拒收、fold 投影、`onAppend` 外发全部同一行代码；
 * **只有「落盘 + 磁盘身份校验 + 写者锁」这三件事在内存档是 no-op**。
 *
 * 标签字面量按契约写死在这里（不 import 造标签的 helper）：先红要能看到**真行为差异** ——
 * 实现前 `restore('memory:s1')` 会把它当相对路径、在 cwd 里真的造出一个名为 `memory:s1` 的文件。
 */

const MEMORY_LABEL = 'memory:s1'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-memlog-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const created = (seq: number): SessionEvent => ({
  sessionId: 's1',
  seq,
  ts: '2026-10-08T00:00:00.000Z',
  type: 'session/created',
})
const user = (seq: number, content: string): SessionEvent => ({
  sessionId: 's1',
  seq,
  ts: '2026-10-08T00:00:01.000Z',
  type: 'message/user',
  content,
})

describe('EventLog.restore 认内存标签', () => {
  it('★ restore("memory:s1") 给出内存空会话：state=emptySession、snapshot 空、file 是标签', async () => {
    const log = await EventLog.restore(MEMORY_LABEL)
    expect(log.file).toBe(MEMORY_LABEL)
    expect(log.state).toEqual(emptySession())
    expect(log.snapshot()).toEqual([])
  })

  it('★ 内存会话不落盘：append 之后盘上没有任何名为该标签的文件（临时目录也不留东西）', async () => {
    const dir = await tempDir()
    const log = await EventLog.restore(MEMORY_LABEL)
    await log.append(created(1))
    await log.append(user(2, 'hi'))

    expect(log.snapshot()).toHaveLength(2)
    // 标签不是路径：cwd 下（restore 会按相对路径解析）与临时目录里都不该有它。
    expect(existsSync(MEMORY_LABEL)).toBe(false)
    expect(existsSync(join(dir, MEMORY_LABEL))).toBe(false)
    expect(await readdir(dir)).toEqual([])
  })
})

describe('内存日志守既有不变式（只换存储，不换语义）', () => {
  it('★ seq 不单调 ⇒ 拒收', async () => {
    const log = await EventLog.restore(MEMORY_LABEL)
    await log.append(created(1))
    await expect(log.append(user(3, '跳号'))).rejects.toThrow(/seq 不单调/)
    expect(log.snapshot()).toHaveLength(1)
  })

  it('★ sessionId 不一致 ⇒ 拒收', async () => {
    const log = await EventLog.restore(MEMORY_LABEL)
    await log.append(created(1))
    await expect(
      log.append({ ...user(2, 'x'), sessionId: 'other' }),
    ).rejects.toThrow(/sessionId 不一致/)
    expect(log.snapshot()).toHaveLength(1)
  })

  it('★ 孤儿 tool/result ⇒ 拒收', async () => {
    const log = await EventLog.restore(MEMORY_LABEL)
    await log.append(created(1))
    await expect(
      log.append({
        sessionId: 's1',
        seq: 2,
        ts: '2026-10-08T00:00:01.000Z',
        type: 'tool/result',
        toolCallId: '不存在',
        output: 'x',
      }),
    ).rejects.toThrow(/孤儿 result 拒收/)
    expect(log.snapshot()).toHaveLength(1)
  })

  it('★ onAppend 只在「新写入成功」后外发；被拒收的那条不外发', async () => {
    const seen: SessionEvent[] = []
    const log = await EventLog.restore(MEMORY_LABEL, { onAppend: (e) => seen.push(e) })
    await log.append(created(1))
    await log.append(user(2, 'hi'))
    await expect(log.append(user(4, '跳号'))).rejects.toThrow(/seq 不单调/)
    expect(seen.map((e) => e.seq)).toEqual([1, 2])
  })

  it('内存日志的 state 随 fold 推进（与文件档同一份 fold）', async () => {
    const log = await EventLog.restore(MEMORY_LABEL)
    await log.append(created(1))
    await log.append(user(2, '你好'))
    expect(log.snapshot()).toHaveLength(2)
    expect(JSON.stringify(log.state)).toContain('你好')
  })
})

describe('内存标签不落任何文件锁（GitHub #118 复审）', () => {
  it('★ withEventLogWriteLock / appendEventLocked 对 memory: 只走进程内锁，回调期间无 memory:*.lock', async () => {
    const label = 'memory:no-file-lock'
    const 锁文件 = join(process.cwd(), `${label}.lock`)
    let 回调期间见锁 = false
    await withEventLogWriteLock(label, async () => {
      回调期间见锁 = existsSync(锁文件)
    })
    expect(回调期间见锁, '内存日志不许创建跨进程 file-lock').toBe(false)
    expect(existsSync(锁文件)).toBe(false)

    const log = await EventLog.createInMemory(label)
    await appendEventLocked(log, { sessionId: 's-mem', ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    expect(log.snapshot().map((event) => event.seq)).toEqual([1])
    expect(existsSync(锁文件)).toBe(false)
  })
})

describe('写者锁对内存标签是 no-op', () => {
  it('★ claimWriterLock("memory:s1") 不在盘上落锁，且释放函数可调用', async () => {
    const dir = await tempDir()
    const 领取 = claimWriterLock(MEMORY_LABEL)
    expect(领取.ok).toBe(true)
    const release = 领取.ok ? 领取.release : () => undefined
    expect(existsSync(writerLockFile(MEMORY_LABEL))).toBe(false)
    expect(existsSync(join(dir, writerLockFile(MEMORY_LABEL)))).toBe(false)
    expect(() => release()).not.toThrow()
  })
})

/**
 * 「同一 AgentSession 跨多次 run 共享 seq、订阅者跨 run 都收得到」的实现机制：
 * 内存会话没有磁盘这份共同真相，`restore(标签)` 想两次拿到同一份就只能靠进程内登记。
 * 两条判据把两个 API 的边界钉开：`createInMemory` 永远给**新的一份**（`create` 的对偶），
 * 认领（`adoptInMemoryLog`，工厂每次 run 前调）之后 `restore` 才返回**同一实例**。
 */
describe('标签登记', () => {
  it('★ createInMemory 不登记：两次各造各的，restore(同标签) 仍是空会话', async () => {
    const label = 'memory:pure-1'
    const a = await EventLog.createInMemory(label)
    await a.append(created(1))
    expect(a.snapshot()).toHaveLength(1)

    const b = await EventLog.restore(label)
    expect(b).not.toBe(a) // 各造各的（无共享即无串扰）
    expect(b.snapshot()).toEqual([])
  })

  it('★ 认领之后 restore(同标签) 拿到同一份：seq 承接、不重号', async () => {
    const label = 'memory:adopt-1'
    const opened = await EventLog.createInMemory(label)
    EventLog.adoptInMemoryLog(label, opened)
    await opened.append(created(1))

    const restored = await EventLog.restore(label)
    expect(restored).toBe(opened) // 同一实例（不是读出来的第二份）
    await restored.append(user(2, 'hi'))
    expect(restored.snapshot()).toHaveLength(2)
  })
})
