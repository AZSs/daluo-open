import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { 带锁运行, 锁占用错误 } from '../../src/workspace/file-lock.ts'
import { 进程启动标识, 进程状态 } from '../../src/agent/proc-info.ts'

/**
 * 跨进程文件锁（`G2-56`，spec/tech-stack.md 演进节）。
 *
 * 判据钉三句：①同一把锁上的任务**串行**（第二个等第一个跑完）；②等不到就**明确报错**
 * （不静默降级成「无锁跑」——那正是要防的）；③**陈旧锁**（持有者已死）会被接管，而
 * **读不出持有者**的锁**不接管**（宁可等，也不误删活锁）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-lock-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

describe('文件锁（G2-56）', () => {
  it('★ 同一把锁上的两件事**串行**：第二个等第一个跑完（顺序可见）', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    const 序: string[] = []
    const 一 = 带锁运行(锁, async () => {
      序.push('一:起')
      await new Promise((r) => setTimeout(r, 120))
      序.push('一:完')
    })
    const 二 = 带锁运行(锁, async () => {
      序.push('二:起')
      await new Promise((r) => setTimeout(r, 10))
      序.push('二:完')
    })
    await Promise.all([一, 二])
    expect(序).toEqual(['一:起', '一:完', '二:起', '二:完'])
  })

  it('★ 跑完就放锁（文件没了）；任务抛错也放锁（finally）', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    await 带锁运行(锁, async () => {})
    expect(existsSync(锁)).toBe(false)
    await expect(带锁运行(锁, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(existsSync(锁), '抛错也要放锁，否则后面的人永远等不到').toBe(false)
  })

  it('★ 等不到锁 ⇒ 抛 `锁占用错误`（**不**静默无锁跑），文案点出持有者与等了多久', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    // 先占住（用一个长任务），再让第二个只等 100ms
    const 占住 = 带锁运行(锁, async () => { await new Promise((r) => setTimeout(r, 500)) })
    await new Promise((r) => setTimeout(r, 50)) // 等它真的拿到锁
    const err = await 带锁运行(锁, async () => '不该跑到', { 等多久毫秒: 100 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(锁占用错误)
    expect(String((err as Error).message)).toContain(`pid ${process.pid}`)
    expect(String((err as Error).message)).toContain('等了 100ms')
    await 占住
  })

  it('★ **陈旧锁**（持有者 pid 已死）⇒ 接管并出声；**读不出持有者**的锁 ⇒ 不接管（宁可等）', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    // 陈旧：写一个不存在的 pid（999999999 远大于 pid_max）
    writeFileSync(锁, JSON.stringify({ pid: 999_999_999, token: 'dead', at: '2026-01-01T00:00:00.000Z' }), 'utf8')
    const 行s: string[] = []
    await 带锁运行(锁, async () => {}, { on接管: (l) => 行s.push(l) })
    expect(行s.join('')).toContain('接管一把陈旧锁')
    expect(existsSync(锁)).toBe(false)
    expect(existsSync(`${锁}.takeover`), '接管位也必须释放').toBe(false)

    // 读不出持有者（坏内容）⇒ 不接管：只等到超时
    const 坏 = join(tempDir(), 'y.lock')
    writeFileSync(坏, '不是 JSON', 'utf8')
    const err = await 带锁运行(坏, async () => '不该跑到', { 等多久毫秒: 100 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(锁占用错误)
    expect(readFileSync(坏, 'utf8'), '不接管 ⇒ 那个文件一个字节都不动').toBe('不是 JSON')
  })

  it('★ 损坏锁超过 10s ⇒ 按崩溃残留接管（不会被一个半截文件永久锁死）', async () => {
    const 锁 = join(tempDir(), 'old-bad.lock')
    writeFileSync(锁, '不是 JSON', 'utf8')
    const old = new Date(Date.now() - 20_000)
    utimesSync(锁, old, old)
    const 行s: string[] = []
    await 带锁运行(锁, async () => {}, { 等多久毫秒: 500, on接管: (l) => 行s.push(l) })
    expect(行s.join('')).toContain('接管一个损坏的陈旧锁')
    expect(existsSync(锁)).toBe(false)
    expect(existsSync(`${锁}.takeover`), '接管位也必须释放').toBe(false)
  })

  it('★ 只删**自己那把**：任务跑的时候锁被别人换成自己的 token ⇒ 不收尾（不误删活锁）', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    await 带锁运行(锁, async () => {
      // 模拟「我们跑着的时候，锁被别人接管重写」（正常流程不会发生，这里直接验 finally 的判定）
      writeFileSync(锁, JSON.stringify({ pid: process.pid, token: '别人', at: new Date().toISOString() }), 'utf8')
    })
    expect(existsSync(锁), 'token 不是我们的 ⇒ 不许删').toBe(true)
  })

  it('★ 判活 EPERM（进程存在但无权限）⇒ 不接管；宁可等超时，也不误删活锁', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    writeFileSync(锁, JSON.stringify({ pid: 4242, token: 'live', at: '2026-01-01T00:00:00.000Z' }), 'utf8')
    const spy = vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('EPERM') as NodeJS.ErrnoException
      e.code = 'EPERM'
      throw e
    })
    try {
      const err = await 带锁运行(锁, async () => '不该跑到', { 等多久毫秒: 100 }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(锁占用错误)
      expect(existsSync(锁), '不接管 ⇒ 锁文件还在').toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('★ 进程状态 unknown（EINVAL）也**不接管**：只有确定 dead 才删锁', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    writeFileSync(锁, JSON.stringify({ pid: 4242, token: 'unknown-live', at: '2026-01-01T00:00:00.000Z' }), 'utf8')
    const spy = vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('EINVAL') as NodeJS.ErrnoException
      e.code = 'EINVAL'
      throw e
    })
    try {
      const err = await 带锁运行(锁, async () => '不该跑到', { 等多久毫秒: 100 }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(锁占用错误)
      expect(existsSync(锁), 'unknown 不是 dead ⇒ 锁文件必须还在').toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('★ 进程启动标识可用；pid 活着但启动标识变了 ⇒ 按复用的陈旧锁接管', async () => {
    expect(进程启动标识(process.pid), '当前进程必须取得到启动标识').toBeTruthy()
    const 当前 = 进程启动标识(process.pid)!
    const 锁 = join(tempDir(), 'pid-reused.lock')
    writeFileSync(锁, JSON.stringify({ pid: process.pid, token: 'old', proc: '另一个进程的启动标识', at: new Date().toISOString() }), 'utf8')
    const 行s: string[] = []
    await 带锁运行(锁, async () => {}, { 等多久毫秒: 300, on接管: (l) => 行s.push(l) })
    expect(行s.join('')).toContain('pid')
    expect(行s.join('')).toContain('复用')
    expect(existsSync(锁)).toBe(false)
    // 对照：启动标识正确的同 pid 锁仍被视为活锁（只有 pid 一致不够，启动标识用来排除复用）
    writeFileSync(锁, JSON.stringify({ pid: process.pid, token: 'live', proc: 当前, at: new Date().toISOString() }), 'utf8')
    const err = await 带锁运行(锁, async () => '不该跑到', { 等多久毫秒: 100 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(锁占用错误)
  })

  it('★ 8 个并发调用真正互斥（maxActive=1）', async () => {
    const 锁 = join(tempDir(), 'x.lock')
    let active = 0
    let max = 0
    await Promise.all(Array.from({ length: 8 }, () => 带锁运行(锁, async () => {
      active += 1
      max = Math.max(max, active)
      await new Promise((r) => setTimeout(r, 20))
      active -= 1
    })))
    expect(max).toBe(1)
  })
})

describe('进程状态（三态）', () => {
  it('alive / dead / EPERM⇒alive / 其它⇒unknown', () => {
    expect(进程状态(process.pid)).toBe('alive')
    expect(进程状态(999_999_999)).toBe('dead')

    const eperm = vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('EPERM') as NodeJS.ErrnoException
      e.code = 'EPERM'
      throw e
    })
    try {
      expect(进程状态(4242), 'EPERM = 进程存在，绝不能当死').toBe('alive')
    } finally {
      eperm.mockRestore()
    }

    const 未知 = vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('EINVAL') as NodeJS.ErrnoException
      e.code = 'EINVAL'
      throw e
    })
    try {
      expect(进程状态(4242), '判不了就 unknown，不接管').toBe('unknown')
    } finally {
      未知.mockRestore()
    }
  })
})
