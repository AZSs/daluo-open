import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { claimWriterLock, claimWriterLockOrThrow, liveWriterPid, writerLockFile } from '../../src/session/writer-lock.ts'

/**
 * 写者锁（`spec/session-lifecycle.md` 演进「跨进程写者」，issue #25）。
 *
 * 修前 `claimWriterLock` 只是一次 `writeFileSync`（缺省 `w`）：第二个写者**覆盖**第一个的锁，
 * 第一个释放时又**无条件** `rmSync` —— 于是第二个还在写、第三个进程却看到「没有写者」。
 * 那正是「锁在，但语义是最后写入者胜」，比没有锁更坏（它让调用方以为自己拿到了保护）。
 *
 * 判据分三层：**领取是原子的**（第二个拿到 `ok:false` + 持有者 pid）、**释放认主**（不删别人的锁）、
 * **死锁可接管**（崩过一次不该把会话锁死）。每条都配阳性前提，否则「永远返回 ok:false」也会全绿。
 */

const dirs: string[] = []
async function tempLog(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wlock-'))
  dirs.push(dir)
  return join(dir, 's1.jsonl')
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('claimWriterLock：原子领取（issue #25）', () => {
  it('阳性前提：无人持有时拿得到，且锁文件里带 pid 与 token', async () => {
    const log = await tempLog()
    const 领取 = claimWriterLock(log)
    expect(领取.ok).toBe(true)
    const 内容 = JSON.parse(readFileSync(writerLockFile(log), 'utf8')) as { pid?: number; token?: string }
    expect(内容.pid).toBe(process.pid)
    expect(typeof 内容.token).toBe('string')
    expect(liveWriterPid(log)).toBe(process.pid)
  })

  it('★ 第二个写者拿不到，且**如实报持有者 pid**（不是静默覆盖）', async () => {
    const log = await tempLog()
    const 第一 = claimWriterLock(log)
    expect(第一.ok).toBe(true)
    const 第二 = claimWriterLock(log)
    expect(第二.ok).toBe(false)
    if (!第二.ok) expect(第二.pid).toBe(process.pid)
    // 覆盖判定：锁里还是**第一份**的内容（第二份没写进来）
    expect(liveWriterPid(log)).toBe(process.pid)
    if (第一.ok) 第一.release()
  })

  it('★ 释放之后下一个人能拿到（锁不是一次性的）', async () => {
    const log = await tempLog()
    const 第一 = claimWriterLock(log)
    if (第一.ok) 第一.release()
    expect(existsSync(writerLockFile(log))).toBe(false)
    const 第二 = claimWriterLock(log)
    expect(第二.ok).toBe(true)
    if (第二.ok) 第二.release()
  })
})

describe('释放认主：不删别人的锁（issue #25）', () => {
  it('★ 锁被换成别人的 token 之后，我这边的 release 不许动它', async () => {
    const log = await tempLog()
    const 我的 = claimWriterLock(log)
    expect(我的.ok).toBe(true)
    // 模拟「我的锁被判定为陈旧并清掉、随后别人重新领取」：token 变了，pid 也可能不同
    const 别人的 = JSON.stringify({ pid: 1, token: 'token-属于别人', startedAt: new Date().toISOString() })
    writeFileSync(writerLockFile(log), 别人的, 'utf8')
    if (我的.ok) 我的.release()
    expect(existsSync(writerLockFile(log)), 'release 把别人的锁删了 ⇒ 第三个进程会以为没人写').toBe(true)
    expect(readFileSync(writerLockFile(log), 'utf8')).toBe(别人的)
  })

  it('token 还是我的 ⇒ 正常删掉（认主不是「一律不删」）', async () => {
    const log = await tempLog()
    const 我的 = claimWriterLock(log)
    if (我的.ok) 我的.release()
    expect(existsSync(writerLockFile(log))).toBe(false)
  })

  it('release 幂等：第二次调用不改任何东西（锁已被别人持有也不碰）', async () => {
    const log = await tempLog()
    const 我的 = claimWriterLock(log)
    if (我的.ok) 我的.release()
    const 别人的 = JSON.stringify({ pid: 1, token: 'another', startedAt: new Date().toISOString() })
    writeFileSync(writerLockFile(log), 别人的, 'utf8')
    if (我的.ok) 我的.release()
    expect(readFileSync(writerLockFile(log), 'utf8')).toBe(别人的)
  })
})

describe('陈旧锁可接管（崩过一次不该把会话锁死）', () => {
  it('★ 锁里是死 pid ⇒ liveWriterPid 报「没人写」并清掉，claim 能拿到', async () => {
    const log = await tempLog()
    // 999999 这个 pid 在本机不存在（pid 上限远小于它）；kill(999999, 0) → ESRCH
    writeFileSync(
      writerLockFile(log),
      JSON.stringify({ pid: 999999, token: 'dead', startedAt: new Date().toISOString() }),
      'utf8',
    )
    expect(liveWriterPid(log), '死进程的锁当没有').toBeUndefined()
    expect(existsSync(writerLockFile(log)), '顺手把陈旧锁清掉，否则崩过一次就永远写不了').toBe(false)
    const 领取 = claimWriterLock(log)
    expect(领取.ok).toBe(true)
    if (领取.ok) 领取.release()
  })

  it('★ 坏锁文件（不是 JSON）不让会话永远写不进去：当陈旧锁清掉后能领取', async () => {
    const log = await tempLog()
    writeFileSync(writerLockFile(log), 'not-json', 'utf8')
    expect(liveWriterPid(log), '读不出 pid ⇒ 判不出活人').toBeUndefined()
    // 只判「当没有」不够：`liveWriterPid` 不认它，而 claim 若不把它清掉，就会每次都撞 EEXIST
    // ⇒ 这份会话从此再也写不进去（且拒绝理由报的还是「自己被别人占着」）。故这里钉住「能拿到」。
    const 领取 = claimWriterLock(log)
    expect(领取.ok).toBe(true)
    if (领取.ok) 领取.release()
  })
})

describe('claimWriterLockOrThrow：把「有人在写」变成入口处的一次抛错', () => {
  it('阳性前提：没人持锁 ⇒ 返回 release，且真能释放', async () => {
    const log = await tempLog()
    const release = claimWriterLockOrThrow(log)
    expect(liveWriterPid(log)).toBe(process.pid)
    release()
    expect(existsSync(writerLockFile(log))).toBe(false)
  })

  it('★ 有活着的写者 ⇒ 抛可读文案（含对方 pid），且**不夺锁**', async () => {
    const log = await tempLog()
    const 第一 = claimWriterLock(log)
    expect(第一.ok).toBe(true)
    expect(() => claimWriterLockOrThrow(log)).toThrow(/pid \d+/) // 文案里有 pid，用户才知道等谁
    expect(existsSync(writerLockFile(log)), '抛错的一方不许把对方的锁拿走').toBe(true)
    if (第一.ok) 第一.release()
  })
})

describe('内存会话不需要锁（没有盘也就没有跨进程写者）', () => {
  it('内存标签恒拿到，且不建任何文件', async () => {
    const 标签 = 'memory:writer-lock-test'
    const 领取 = claimWriterLock(标签)
    expect(领取.ok).toBe(true)
    expect(existsSync(writerLockFile(标签))).toBe(false)
    if (领取.ok) 领取.release()
  })
})
