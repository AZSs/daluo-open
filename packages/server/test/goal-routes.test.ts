import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 目标 / 计划模式的用户写入口（`spec/web-ui.md` 模块 18；`spec/goal-ops.md`、`spec/plan-mode.md`）。
 * 只有一条真相：append `goal/set` / `goal/cleared` / `plan/mode`；`/thread` 的 fold 投影是唯一读面。
 */
const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Handle {
  readonly base: string
  readonly cookie: string
  readonly dir: string
  readonly close: () => Promise<void>
}

async function startServer(): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-goal-routes-'))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  await mkdir(join(dir, '.daluo', 'sessions'), { recursive: true })
  await writeFile(
    join(dir, '.daluo', 'sessions', 's-goal.jsonl'),
    [
      JSON.stringify({ $daluoFormat: 1 }),
      JSON.stringify({ sessionId: 's-goal', seq: 1, ts: '2026-11-05T00:00:00.000Z', type: 'session/created' }),
      JSON.stringify({ sessionId: 's-goal', seq: 2, ts: '2026-11-05T00:00:01.000Z', type: 'message/user', content: '做一件事' }),
    ].join('\n') + '\n',
  )
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://goal.test/v1', apiKey: 'k', model: 'm' }, fetchImpl)
  const server = createDaluoServer({ llm, cwd: dir, configHome: dir, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    dir,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

async function post(h: Handle, path: string, body: unknown): Promise<{ status: number; body: { goal?: { objective?: string; status?: string } | null; planMode?: boolean; error?: string } }> {
  const res = await fetch(`${h.base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as { goal?: { objective?: string; status?: string } | null; planMode?: boolean; error?: string } }
}

async function 读线程(h: Handle): Promise<{ goal?: { objective: string; status: string }; planMode: boolean }> {
  const res = await fetch(`${h.base}/thread?session=s-goal.jsonl`, { headers: { cookie: h.cookie } })
  return (await res.json()) as { goal?: { objective: string; status: string }; planMode: boolean }
}

describe('POST /goal（目标写入口）', () => {
  it('★ set → 建目标 active；pause/resume 改状态；再 set 覆盖并回 active；clear 墓碑', async () => {
    const h = await startServer()
    try {
      const 第一 = await post(h, '/goal', { session: 's-goal.jsonl', op: 'set', objective: '用一句话说明这个工作区' })
      expect(第一.status).toBe(200)
      expect(第一.body.goal).toMatchObject({ objective: '用一句话说明这个工作区', status: 'active' })

      const 暂停 = await post(h, '/goal', { session: 's-goal.jsonl', op: 'pause' })
      expect(暂停.status).toBe(200)
      expect(暂停.body.goal?.status).toBe('paused')
      expect((await 读线程(h)).goal?.status).toBe('paused') // 读面也是 fold 投影

      const 恢复 = await post(h, '/goal', { session: 's-goal.jsonl', op: 'resume' })
      expect(恢复.body.goal?.status).toBe('active')

      const 覆盖 = await post(h, '/goal', { session: 's-goal.jsonl', op: 'set', objective: '换个目标' })
      expect(覆盖.body.goal).toMatchObject({ objective: '换个目标', status: 'active' })

      const 清 = await post(h, '/goal', { session: 's-goal.jsonl', op: 'clear' })
      expect(清.status).toBe(200)
      expect(清.body.goal).toBeNull()
      expect((await 读线程(h)).goal).toBeUndefined()
      const log = await readFile(join(h.dir, '.daluo', 'sessions', 's-goal.jsonl'), 'utf8')
      expect(log).toContain('goal/cleared') // 墓碑在日志里
      expect(log).toContain('goal/set')
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 失败不写半截：空 objective / 非法 op / 没有目标时 pause / 未知会话', async () => {
    const h = await startServer()
    try {
      expect((await post(h, '/goal', { session: 's-goal.jsonl', op: 'set', objective: '  ' })).status).toBe(400)
      expect((await post(h, '/goal', { session: 's-goal.jsonl', op: 'wat' })).status).toBe(400)
      expect((await post(h, '/goal', { session: 's-goal.jsonl', op: 'pause' })).status).toBe(400) // 没有目标
      expect((await post(h, '/goal', { session: 'nope.jsonl', op: 'set', objective: 'x' })).status).toBe(404)
      expect((await 读线程(h)).goal).toBeUndefined() // 没有目标被建出来
    } finally {
      await h.close()
    }
  }, 30_000)
})

describe('POST /plan-mode（计划模式开关）', () => {
  it('★ active true/false 真进 fold（/thread 读得到）；非布尔 400', async () => {
    const h = await startServer()
    try {
      expect((await post(h, '/plan-mode', { session: 's-goal.jsonl', active: true })).body.planMode).toBe(true)
      expect((await 读线程(h)).planMode).toBe(true)
      expect((await post(h, '/plan-mode', { session: 's-goal.jsonl', active: false })).body.planMode).toBe(false)
      expect((await 读线程(h)).planMode).toBe(false)
      expect((await post(h, '/plan-mode', { session: 's-goal.jsonl', active: 'yes' })).status).toBe(400)
    } finally {
      await h.close()
    }
  }, 30_000)
})
