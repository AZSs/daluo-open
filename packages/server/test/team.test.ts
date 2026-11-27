import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { EventLog, asyncAgentRegistry, backgroundRegistry, resetAsyncAgentRegistry, resetBackgroundRegistry, sessionsDirOf } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 模块 13 的 HTTP 面（spec/web-ui.md 模块 13）：
 * `/team`（读）、`/team/claim`（唯一写）、`/subagents` + `/subagents/stop`、`/tasks/clear`。
 *
 * 判据是**页面真正依赖的形状**：团队读面要能立刻画出成员/任务/告警；认领成功与语义拒绝
 * （revision 过期 → 409 且带 `code`）都要如实；清空要真的把 registry 条目删掉（不是只清 UI）。
 */
const dirs: string[] = []
afterEach(async () => {
  resetAsyncAgentRegistry()
  resetBackgroundRegistry()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' })
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

/** 在服务端的会话目录里造一份带团队事件的会话（判据从磁盘读，不经内存）。 */
async function seedTeamSession(cwd: string): Promise<string> {
  const name = 's-team-panel.jsonl'
  const log = await EventLog.create(join(sessionsDirOf(cwd), name))
  const teamId = 's-team-panel'
  // 首条事件之前 fold 里没有 sessionId（makeAnnotator 读不到），故显式给 seq/sessionId/ts。
  let seq = 0
  const append = async (ev: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: teamId, seq, ts: new Date().toISOString(), ...ev } as never)
  }
  await append({ type: 'session/created' })
  // 成员首现必须是 provisioning（fold 校验），激活/失败是**后续事件**（全量快照带 phase 跃迁）。
  const member = (id: string, name: string, description: string, phase: 'provisioning' | 'active' | 'failed', error?: string): Record<string, unknown> => ({
    type: 'team/member',
    teamId,
    member: { id, name, description, context: 'fresh', kind: 'temp', phase, ...(error === undefined ? {} : { error }) },
  })
  await append(member('mem-1', 'web-infra', 'Web 基建', 'provisioning'))
  await append(member('mem-2', 'web-settings', '设置面板', 'provisioning'))
  await append(member('mem-1', 'web-infra', 'Web 基建', 'active'))
  await append(member('mem-2', 'web-settings', '设置面板', 'failed', '启动异常'))
  await append({ type: 'team/task', teamId, task: { id: 'task-1', subject: '模块 12', description: '', status: 'completed', ownerName: 'web-infra', blockedBy: [], writeScopes: [], obligations: [], revision: 1 } })
  await append({ type: 'team/task', teamId, task: { id: 'task-2', subject: '模块 13', description: '', status: 'pending', blockedBy: [], writeScopes: ['packages/web/src'], obligations: [], revision: 1 } })
  return name
}

const get = async (h: { base: string; cookie: string }, path: string): Promise<Response> =>
  fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })

describe('GET /team（团队读面）', () => {
  it('★ 从会话日志折出成员 + 任务板 + 计数；状态是派生的（active→idle、failed→failed）', async () => {
    const cwd = await tempDir('daluo-team-http-')
    const name = await seedTeamSession(cwd)
    const h = await startServer(cwd)
    try {
      const res = await get(h, `/team?session=${encodeURIComponent(name)}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        session: string
        teamId: string
        running: boolean
        members: { name: string; status: string }[]
        tasks: { tasks: { id: string; ready: boolean }[]; total: number }
        counts: { pending: number; in_progress: number; completed: number }
        warnings: unknown[]
        failures: string[]
      }
      expect(body.session).toBe(name)
      expect(body.teamId).toBe('s-team-panel')
      expect(body.running).toBe(false)
      expect(body.members.map((m) => [m.name, m.status])).toEqual([['web-infra', 'idle'], ['web-settings', 'failed']])
      expect(body.tasks.total).toBe(2)
      expect(body.tasks.tasks.find((t) => t.id === 'task-2')?.ready).toBe(true)
      expect(body.counts).toEqual({ pending: 1, in_progress: 0, completed: 1 })
      expect(body.warnings).toEqual([])
      expect(body.failures).toEqual([])
    } finally {
      await h.close()
    }
  })

  it('★ 边界：拼错的会话名 404；非法 status 400；缺 session 400', async () => {
    const cwd = await tempDir('daluo-team-http-')
    const name = await seedTeamSession(cwd)
    const h = await startServer(cwd)
    try {
      expect((await get(h, '/team?session=nope.jsonl')).status).toBe(404)
      expect((await get(h, `/team?session=${encodeURIComponent(name)}&status=deleted`)).status).toBe(400)
      expect((await get(h, '/team')).status).toBe(400)
    } finally {
      await h.close()
    }
  })
})

describe('POST /team/claim（认领，唯一的写操作）', () => {
  it('★ 认领成功 = 任务板落一条新 revision 的事件；同一 revision 再认领 = 409 + 语义码', async () => {
    const cwd = await tempDir('daluo-team-http-')
    const name = await seedTeamSession(cwd)
    const h = await startServer(cwd)
    try {
      const claim = async (expectedRevision: number): Promise<Response> =>
        fetch(`${h.base}/team/claim`, {
          method: 'POST',
          headers: { cookie: h.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ session: name, taskId: 'task-2', expectedRevision }),
        })
      const ok = await claim(1)
      expect(ok.status).toBe(200)
      expect((await ok.json()) as { task: unknown }).toMatchObject({
        task: { id: 'task-2', status: 'in_progress', ownerName: 'lead', revision: 2 },
      })
      // 页面拿着旧 revision 再点一次：必须 409 + code，前端据此提示「刷新后再试」
      const stale = await claim(1)
      const staleText = await stale.text()
      expect(stale.status, staleText).toBe(409)
      // code 落在封闭词表（TEAM_* 是 core 领域码，不进 Web 响应）；stale 布尔供页面提示「刷新后再试」
      expect(JSON.parse(staleText) as { code: string; stale?: true }).toMatchObject({ code: 'conflict', stale: true })
      // 面板重新读 → 认领后的事实
      const panel = (await (await get(h, `/team?session=${encodeURIComponent(name)}`)).json()) as {
        tasks: { tasks: { id: string; status: string; ownerName?: string; revision: number }[] }
      }
      expect(panel.tasks.tasks.find((t) => t.id === 'task-2')).toMatchObject({ status: 'in_progress', ownerName: 'lead', revision: 2 })
    } finally {
      await h.close()
    }
  })

  it('★ 边界：缺字段 400；未知任务 404；未知会话 404', async () => {
    const cwd = await tempDir('daluo-team-http-')
    const name = await seedTeamSession(cwd)
    const h = await startServer(cwd)
    try {
      const post = async (body: unknown): Promise<Response> =>
        fetch(`${h.base}/team/claim`, {
          method: 'POST',
          headers: { cookie: h.cookie, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      expect((await post({ session: name, taskId: 'task-2' })).status).toBe(400)
      expect((await post({ session: name, taskId: 'task-99', expectedRevision: 1 })).status).toBe(404)
      expect((await post({ session: 'nope.jsonl', taskId: 'task-2', expectedRevision: 1 })).status).toBe(404)
    } finally {
      await h.close()
    }
  })
})

describe('GET /subagents + POST /subagents/stop（子智能体面板）', () => {
  it('★ 标题用 label、时长来自 startedAt；停掉后状态变「已停止」（统一词表）', async () => {
    const cwd = await tempDir('daluo-subagents-')
    const h = await startServer(cwd)
    try {
      // 真登记一只跑到外部释放的子代理（run 挂着等，不占 CPU）
      let release: () => void = () => {}
      const gate = new Promise<void>((r) => { release = r })
      const { agentId } = asyncAgentRegistry().spawn(
        async (signal) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
            void gate.then(() => { resolve() })
          })
          return { status: 'completed', reply: '收工' }
        },
        'agent-module13',
        '模块 13 实现：Web 面板',
      )
      const res = await get(h, '/subagents')
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        agents: { agentId: string; label?: string; taskStatus: string; statusText: string; elapsedMs: number; startedAt: string }[]
      }
      expect(body.agents).toHaveLength(1)
      expect(body.agents[0]).toMatchObject({ agentId, label: '模块 13 实现：Web 面板', taskStatus: 'running', statusText: '运行中' })
      expect(body.agents[0]!.elapsedMs).toBeGreaterThanOrEqual(0)
      expect(Date.parse(body.agents[0]!.startedAt)).toBeGreaterThan(0)

      const stop = await fetch(`${h.base}/subagents/stop`, {
        method: 'POST',
        headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ agentId }),
      })
      expect(stop.status).toBe(200)
      expect((await stop.json()) as { stopped: boolean }).toEqual({ stopped: true })
      const after = (await (await get(h, '/subagents')).json()) as { agents: { taskStatus: string; statusText: string }[] }
      expect(after.agents[0]).toMatchObject({ taskStatus: 'cancelled', statusText: '已停止' })

      // 未知 agentId：404（页面据此提示，而不是静默成功）
      const missing = await fetch(`${h.base}/subagents/stop`, {
        method: 'POST',
        headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: 'agent-nope' }),
      })
      expect(missing.status).toBe(404)
      release()
    } finally {
      await h.close()
    }
  })
})

describe('POST /tasks/clear（后台任务「清空」）', () => {
  it('★ 只清终态条目：运行中的不动，清掉的条数如实返回', async () => {
    const cwd = await tempDir('daluo-tasks-clear-')
    const h = await startServer(cwd)
    try {
      backgroundRegistry().spawn('echo finished-soon')
      const running = backgroundRegistry().spawn('sleep 30')
      // 等第一条真跑完（registry 由子进程回调改状态）
      await new Promise<void>((resolve) => {
        const tick = (): void => {
          const done = backgroundRegistry().list().some((t) => t.taskId !== running.taskId && t.status !== 'running')
          if (done) resolve()
          else setTimeout(tick, 20)
        }
        tick()
      })
      const clear = await fetch(`${h.base}/tasks/clear`, { method: 'POST', headers: { cookie: h.cookie } })
      expect(clear.status).toBe(200)
      expect((await clear.json()) as { cleared: number }).toEqual({ cleared: 1 })
      const tasks = (await (await get(h, '/tasks')).json()) as { tasks: { taskId: string; statusText: string }[] }
      expect(tasks.tasks.map((t) => t.taskId)).toEqual([running.taskId])
      expect(tasks.tasks[0]!.statusText).toBe('运行中')
      backgroundRegistry().stop(running.taskId)
    } finally {
      await h.close()
    }
  })
})
