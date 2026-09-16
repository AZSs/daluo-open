import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, pendingInputs } from '@daluo/core/internal'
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

  it('用法/用户错 → exit 2 且都有一行可读说明', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run([])).toBe(2)
    expect(h.err.join('\n')).toContain('用法')
    expect(await h.run(['add', name])).toBe(2)                  // 缺文本
    expect(await h.run(['add', name, '   '])).toBe(2)           // 空文本（core 拒）
    expect(h.err.join('\n')).toContain('不能为空')
    expect(await h.run(['rm', name, 'in-nope'])).toBe(2)        // 未知 id
    expect(h.err.join('\n')).toContain('不在队列里')
    expect(await h.run(['bogus', name])).toBe(2)
  })

  it('usage 文本列出全部子命令；formatInboxItem 截断长文本', () => {
    const usage = queueUsage()
    for (const sub of ['add', 'ls', 'rm', 'steer']) expect(usage).toContain(sub)
    expect(formatInboxItem({ id: 'in-1', content: 'x'.repeat(80), placement: 'queued' })).toContain('…')
    expect(formatInboxItem({ id: 'in-1', content: '短', placement: 'steering' })).toBe('in-1  [插话]  短')
  })
})
