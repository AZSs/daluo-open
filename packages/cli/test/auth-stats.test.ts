import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core/internal'
import { runAuthStatsCommand } from '../src/auth-stats.ts'
import { EXIT } from '../src/exit-codes.ts'

/**
 * `daluo auth stats`（`P1-l`，spec/permission-response.md 演进「裁决统计」）：扫最近 N 份会话日志，
 * 纯派生各工具询问率并给建议；`--json` 给机器读；坏参数 exit 42；没有日志 ⇒ 如实说没有。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 造会话(cwd: string): Promise<void> {
  const dir = join(cwd, '.daluo', 'sessions')
  await mkdir(dir, { recursive: true })
  const log = await EventLog.create(join(dir, 's-1.jsonl'))
  const ts = '2026-11-19T00:00:00.000Z'
  const 加 = async (e: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts, ...e } as never)
  }
  await 加({ type: 'session/created' })
  for (let i = 1; i <= 6; i += 1) {
    await 加({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: `c${i}`, toolName: 'bash', input: {} }] })
  }
  for (let i = 1; i <= 5; i += 1) {
    await 加({ type: 'ask/requested', id: `a${i}`, kind: 'permission', question: 'q', toolName: 'bash' })
  }
  for (let i = 1; i <= 4; i += 1) await 加({ type: 'ask/answered', id: `a${i}`, allow: true, reason: 'user' })
  await 加({ type: 'ask/answered', id: 'a5', allow: false, reason: 'user' })
}

describe('runAuthStatsCommand', () => {
  it('★ 给定 5 ask / 1 deny 的日志 ⇒ 输出该工具的询问率与计数', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-authstats-'))
    dirs.push(cwd)
    await 造会话(cwd)
    const r = await runAuthStatsCommand({ args: [], cwd })
    expect(r.exitCode).toBe(EXIT.ok)
    expect(r.out).toContain('bash')
    expect(r.out).toContain('83.3%')
    expect(r.out).toContain('建议')
  })

  it('★ --json 给机器读（sessions + stats 结构）', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-authstats-json-'))
    dirs.push(cwd)
    await 造会话(cwd)
    const r = await runAuthStatsCommand({ args: ['--json'], cwd })
    const 解析 = JSON.parse(r.out) as { sessions: number; stats: { tool: string; calls: number; asks: number; denies: number; askRate: number }[] }
    expect(解析.sessions).toBe(1)
    expect(解析.stats[0]).toMatchObject({ tool: 'bash', calls: 6, asks: 5, denies: 1 })
    expect(解析.stats[0]!.askRate).toBeCloseTo(5 / 6, 5)
  })

  it('坏参数 exit 42；没有会话目录 ⇒ 如实说没有（不是错误）', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-authstats-empty-'))
    dirs.push(cwd)
    expect((await runAuthStatsCommand({ args: ['--wat'], cwd })).exitCode).toBe(EXIT.input)
    expect((await runAuthStatsCommand({ args: ['--limit', '0'], cwd })).exitCode).toBe(EXIT.input)
    const 空 = await runAuthStatsCommand({ args: [], cwd })
    expect(空.exitCode).toBe(EXIT.ok)
    expect(空.out).toContain('没有可统计')
  })
})
