import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, claimWriterLock, liveWriterPid, pendingInputs } from '@daluo/core/internal'
import { resolveResumeTarget } from '../src/args.ts'
import { formatInboxItem, runQueueCommand, queueUsage } from '../src/queue.ts'

/** daluo queue（spec/input-queue.md 决策 3）：薄壳——真文件往返 + 可读报错 + 稳定 exit code。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-queue-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Harness { cwd: string; out: string[]; err: string[]; run: (argv: string[]) => Promise<number> }
async function harness(): Promise<Harness> {
  const dir = await tempDir()
  const out: string[] = []
  const err: string[] = []
  return { cwd: dir, out, err, run: (argv) => runQueueCommand(argv, { out: (l) => out.push(l), err: (l) => err.push(l), cwd: dir }) }
}

async function seed(h: Harness, name = 's-100.jsonl'): Promise<string> {
  const log = await EventLog.restore(resolve(resolveResumeTarget(name, h.cwd)))
  await log.append({ sessionId: 's-100', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
  return name
}

describe('daluo queue：真文件往返', () => {
  it('★ add（缺省排队）→ ls 列出 → steer 改档 → rm 移出', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['add', name, '先别动那个文件'])).toBe(0)
    expect(h.out.join('\n')).toContain('排队')
    const id = h.out.join('\n').match(/in-[a-z0-9-]+/)![0]!

    h.out.length = 0
    await h.run(['ls', name])
    expect(h.out.join('\n')).toContain('先别动那个文件')
    expect(h.out.join('\n')).toContain('[排队]')

    // add --steer
    h.out.length = 0
    expect(await h.run(['add', name, '顺便看下 b.ts', '--steer'])).toBe(0)
    expect(h.out.join('\n')).toContain('插话')
    h.out.length = 0
    await h.run(['ls', name])
    expect(h.out.filter((l) => l.includes('[插话]'))).toHaveLength(1)

    // steer 把排队项改成插话
    h.out.length = 0
    expect(await h.run(['steer', name, id])).toBe(0)
    h.out.length = 0
    await h.run(['ls', name])
    expect(h.out.filter((l) => l.includes('[插话]'))).toHaveLength(2)

    // rm 移出 → 只剩插话那条
    expect(await h.run(['rm', name, id])).toBe(0)
    h.out.length = 0
    await h.run(['ls', name])
    expect(h.out.join('\n')).not.toContain('先别动那个文件')
    // 日志里留痕（不删历史）
    const log = await EventLog.restore(resolveResumeTarget(name, h.cwd))
    expect(log.snapshot().some((e) => e.type === 'inbox/removed')).toBe(true)
    expect(pendingInputs(log)).toHaveLength(1)
  })

  it('★ 空队列 → 明确一句话（不是空输出）', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['ls', name])).toBe(0)
    expect(h.out.join('\n')).toContain('队列为空')
  })

  it('用法/用户错 → exit 42 且都有一行可读说明', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run([])).toBe(42)
    expect(h.err.join('\n')).toContain('用法')
    expect(await h.run(['add', name])).toBe(42)                  // 缺文本
    expect(await h.run(['add', name, '   '])).toBe(42)           // 空文本（core 拒）
    expect(h.err.join('\n')).toContain('不能为空')
    expect(await h.run(['rm', name, 'in-nope'])).toBe(42)        // 未知 id
    expect(h.err.join('\n')).toContain('不在队列里')
    expect(await h.run(['bogus', name])).toBe(42)
  })

  it('usage 文本列出全部子命令；formatInboxItem 截断长文本', () => {
    const usage = queueUsage()
    for (const sub of ['add', 'ls', 'rm', 'steer']) expect(usage).toContain(sub)
    expect(formatInboxItem({ id: 'in-1', content: 'x'.repeat(80), placement: 'queued' })).toContain('…')
    expect(formatInboxItem({ id: 'in-1', content: '短', placement: 'steering' })).toBe('in-1  [插话]  短')
  })
})

describe('跨进程写者（spec/session-lifecycle.md 演进）：有人在写就拒绝，而不是写下去把对方撞死', () => {
  it('★ 会话正被另一个进程写 → add 如实拒绝（exit 42）、**日志没被动过**；写者走了就能加', async () => {
    const h = await harness()
    const name = await seed(h)
    const file = resolve(resolveResolveTargetSafe(name, h.cwd))
    // 模拟「另一个进程正在写这个会话」（真实现里由 AgentRunner 在 run 期间持锁）
    const 领取 = claimWriterLock(file, process.pid)
    if (!领取.ok) throw new Error(`夹具没拿到锁：${String(领取.pid)}`)
    const 释放 = 领取.release
    try {
      const 前 = await readFile(file, 'utf8')
      const 码 = await h.run(['add', name, '排队一句'])
      expect(码, '明确拒绝（用户级错误，exit 42）').toBe(42)
      expect(h.err.join('\n'), '错误里要说清是谁在写').toContain(`pid ${process.pid}`)
      expect(await readFile(file, 'utf8'), '**拒绝时不许动日志**（写下去会把跑着的那轮撞死）').toBe(前)
    } finally {
      释放()
    }
    // 写者走了 → 正常可加（阳性对照：不是「永远拒绝」）
    expect(await h.run(['add', name, '写者走了之后'])).toBe(0)
    expect((await readFile(file, 'utf8'))).toContain('写者走了之后')
  })

  it('★ 陈旧锁（进程已死）当没有，并顺手清掉——一次崩溃不该把会话永久锁死', async () => {
    const h = await harness()
    const name = await seed(h)
    const file = resolve(resolveResolveTargetSafe(name, h.cwd))
    await claimWriterLockFileDirect(file)
    expect(liveWriterPid(file), '死 pid 的锁 = 没有写者').toBeUndefined()
    expect(await h.run(['add', name, '照样能加'])).toBe(0)
  })
})

function resolveResolveTargetSafe(name: string, cwd: string): string {
  // `resolveResumeTarget` 已经给出落盘路径；`resolve` 只是把它归一成平台形状（POSIX 上恒等）。
  return resolve(resolveResumeTarget(name, cwd))
}

async function claimWriterLockFileDirect(file: string): Promise<void> {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(`${file}.writer`, JSON.stringify({ pid: 999999, startedAt: '2026-09-16T00:00:00.000Z' }))
}
