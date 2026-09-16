import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { EventLog, sessionsDirOf } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话行的状态（`spec/web-ui.md` 决策 18）：`waiting`（等你拍板，从**日志**判，任何根都准）
 * 与 `running`（本进程在跑，只有活动根问得出）。
 *
 * **两个来源刻意不同**，判据也分开钉：①waiting 要能跨根（它就是日志的事实）；
 * ②running 必须与运行态那张表**键对得上**——路径形态（realpath vs join）曾经在本仓咬过一次
 * （`/var/...` 与 `/private/var/...`），所以这条判据是"真跑一次看它到底亮不亮"。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-status-'))
  dirs.push(dir)
  return dir
}

async function startServer(cwd: string, llm?: LlmClient): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const client = llm ?? new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm: client, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

interface Row { name: string; waiting?: true; running?: true }
async function rows(h: { base: string; cookie: string }): Promise<Row[]> {
  const r = await fetch(`${h.base}/sessions`, { headers: { cookie: h.cookie } })
  return ((await r.json()) as { sessions: Row[] }).sessions
}

/** 造事件的小工具：seq/ts/sessionId 是契约必填（同 `server.test.ts` 的做法）。 */
function eventFactory(sessionId: string): { append: (log: EventLog, ev: Record<string, unknown>) => Promise<void>; next: () => number } {
  let seq = 0
  return {
    next: () => seq,
    append: async (log, ev) => {
      seq += 1
      await log.append({ sessionId, seq, ts: new Date().toISOString(), ...ev } as never)
    },
  }
}

/** 写一个只有 user 消息的会话（无 ask、无运行态）——用来钉"缺项不占位"。 */
async function seedPlain(cwd: string, name: string): Promise<void> {
  const log = await EventLog.create(join(sessionsDirOf(cwd), name))
  const f = eventFactory(name)
  await f.append(log, { type: 'message/user', content: '随便问问' })
}

/** 写一个**有待应答审批**的会话（requested 没有 answered）——waiting 就该亮。 */
async function seedWaiting(cwd: string, name: string): Promise<void> {
  const log = await EventLog.create(join(sessionsDirOf(cwd), name))
  const f = eventFactory(name)
  await f.append(log, { type: 'message/user', content: '帮我删点东西' })
  await f.append(log, { type: 'ask/requested', id: 'ask-1', kind: 'permission', question: '要跑 rm 吗？' })
}

describe('存量会话里说话 = 续跑它（不另开会话）', () => {
  it('★ 同一个 logFile 发两次：只**一个**会话文件、sessionId 不变、两条 user 消息都在里面', async () => {
    // 这条不变量是用户实测反馈的 bug 的另一半：页面此前无条件新建文件名，于是在旧会话里提问会另开会话。
    // 服务端这边本来就对（runner 用日志自己的 sessionId），但没有判据钉着——补上，别让它悄悄退化。
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    const h = await startServer(root)
    try {
      const post = (prompt: string) => fetch(`${h.base}/chat`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, logFile: 'again.jsonl', stream: true }),
      })
      expect((await post('第一句')).status).toBe(200)
      const file = join(sessionsDirOf(root), 'again.jsonl')
      const afterFirst = (await EventLog.restore(file)).state.sessionId
      expect(afterFirst, '第一次请求会给这个会话一个 id').toBeTruthy()
      expect((await post('第二句')).status).toBe(200)

      const all = await rows(h)
      const same = all.filter((r) => r.name === 'again.jsonl')
      expect(same.length, '两次发送只该有一个文件').toBe(1)
      expect(all.filter((r) => r.name !== 'again.jsonl').length, '不该多出别的会话文件').toBe(0)

      const log = await EventLog.restore(file)
      const users = log.snapshot().filter((e) => e.type === 'message/user').map((e) => (e as { content?: string }).content)
      expect(users).toEqual(['第一句', '第二句'])
      expect(log.state.sessionId, '**第二次请求不该改写 sessionId**（续跑沿用日志自己那个）').toBe(afterFirst)
      // 会话只被 create 一次（第二次是续跑，不该再写一个 session/created）
      expect(log.snapshot().filter((e) => e.type === 'session/created').length).toBe(1)
    } finally {
      await h.close()
    }
  }, 60_000)
})

describe('会话行状态', () => {
  it('★ 没有状态就不给键（缺项不占位：不写 waiting:false 这种假事实）', async () => {
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    await seedPlain(root, 'plain.jsonl')
    const h = await startServer(root)
    try {
      const r = (await rows(h)).find((x) => x.name === 'plain.jsonl')!
      expect(r).toBeTruthy()
      expect('waiting' in r).toBe(false)
      expect('running' in r).toBe(false)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 有待应答审批 ⇒ waiting:true（**从日志判**，所以任何根都准）', async () => {
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    await seedWaiting(root, 'waiting.jsonl')
    await seedPlain(root, 'plain.jsonl')
    const h = await startServer(root)
    try {
      const all = await rows(h)
      expect(all.find((x) => x.name === 'waiting.jsonl')!.waiting).toBe(true)
      expect(all.find((x) => x.name === 'plain.jsonl')!).not.toHaveProperty('waiting')
      // 分组端点同样（waiting 与根无关；running 只对活动根给）
      const grouped = await (await fetch(`${h.base}/sessions?grouped=1`, { headers: { cookie: h.cookie } })).json() as {
        groups: Array<{ active: boolean; sessions: Row[] }>
      }
      const activeGroup = grouped.groups.find((g) => g.active)!
      expect(activeGroup.sessions.find((x) => x.name === 'waiting.jsonl')!.waiting).toBe(true)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 跑着的会话 ⇒ running:true；跑完就没了（键要与运行态那张表对得上）', async () => {
    const root = await tempDir()
    await mkdir(sessionsDirOf(root), { recursive: true })
    let releaseGate: () => void = () => {}
    const gate = new Promise<void>((r) => { releaseGate = r })
    let markStarted: () => void = () => {}
    const started = new Promise<void>((r) => { markStarted = r })
    const impl = (async () => {
      markStarted()
      await gate
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const h = await startServer(root, new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl))
    try {
      const chatP = fetch(`${h.base}/chat`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: '慢慢来', logFile: 'running.jsonl', sessionId: 's1' }),
      })
      await started
      const during = (await rows(h)).find((x) => x.name === 'running.jsonl')!
      expect(during.running, '跑着的时候侧栏该亮"运行中"').toBe(true)
      releaseGate()
      await chatP
      const after = (await rows(h)).find((x) => x.name === 'running.jsonl')!
      expect('running' in after, '跑完就该灭').toBe(false)
    } finally {
      await h.close()
    }
  }, 60_000)
})
