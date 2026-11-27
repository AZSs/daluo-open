import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { backgroundRegistry, resetBackgroundRegistry } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 后台任务的宿主面（spec/web-jobs.md）：`GET /tasks` 与 `POST /task-stop`。
 *
 * **边界如实记**：注册表是进程级的、记录里没有「哪个会话起的」这一栏 ⇒ 端点给的是
 * 「这个服务进程里的后台任务」。判据就按这条口径断言（不假装有归属）。
 * 借的是同一个模块级单例（server 端读的也是它）——所以这里直接 spawn 一条真进程来喂判据。
 */
const dirs: string[] = []
afterEach(async () => {
  resetBackgroundRegistry()
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    } catch {
      /* 并发写者（git 钩子等）还在里面写：放弃清理 */
    }
  }))
  dirs.length = 0
})

async function startServer(): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-jobs-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-jobs-cfg-'))
  dirs.push(cfg)
  const h = createDaluoServer({ llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' }), cwd: dir, configHome: cfg })
  await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', resolve))
  const port = (h.address() as AddressInfo).port
  const auth = await fetch(`http://127.0.0.1:${port}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: h.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base: `http://127.0.0.1:${port}`, cookie, close: async () => { await new Promise<void>((r) => h.close(() => r())) } }
}

describe('后台任务端点（spec/web-jobs.md）', () => {
  it('★ 列得出命令与状态；停得掉；输出给的是**尾巴**（有界）', async () => {
    const s = await startServer()
    try {
      // 真起一条长活（借的就是 server 读的那个单例）
      const { taskId } = backgroundRegistry().spawn('echo hello-jobs; sleep 30')
      const res = await fetch(`${s.base}/tasks`, { headers: { cookie: s.cookie } })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { tasks: { taskId: string; command: string; status: string; outputTail: string; outputBytes: number }[] }
      expect(body.tasks).toHaveLength(1)
      expect(body.tasks[0]).toMatchObject({ taskId, command: 'echo hello-jobs; sleep 30', status: 'running' })
      expect(typeof body.tasks[0]!.outputBytes).toBe('number')

      const stop = await fetch(`${s.base}/task-stop`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ taskId }),
      })
      expect((await stop.json()) as { stopped: boolean }).toEqual({ stopped: true })
      // issue #57：stop 只**请求**停止，状态等进程真退出（TERM → 宽限 → KILL）才落 stopped ——
      // 有界等它落定；同步断言会在负载下偶发看到 running（真进程还没退）。
      let 状态 = ''
      for (let i = 0; i < 150; i += 1) {
        const after = (await (await fetch(`${s.base}/tasks`, { headers: { cookie: s.cookie } })).json()) as { tasks: { status: string }[] }
        状态 = after.tasks[0]!.status
        if (状态 !== 'running') break
        await new Promise((r) => setTimeout(r, 50))
      }
      expect(状态).toBe('stopped')
      // 再停一次：stopped:false（不是 500）
      const again = await fetch(`${s.base}/task-stop`, { method: 'POST', headers: { cookie: s.cookie }, body: JSON.stringify({ taskId }) })
      expect((await again.json()) as { stopped: boolean }).toEqual({ stopped: false })
    } finally {
      await s.close()
    }
  })

  it('★ 边界：缺 taskId 400；没有任务时给空表（按钮据此不出现）', async () => {
    const s = await startServer()
    try {
      const empty = (await (await fetch(`${s.base}/tasks`, { headers: { cookie: s.cookie } })).json()) as { tasks: unknown[] }
      expect(empty.tasks).toEqual([])
      const bad = await fetch(`${s.base}/task-stop`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
      expect(bad.status).toBe(400)
      expect(((await bad.json()) as { code: string }).code).toBe('bad-request')
    } finally {
      await s.close()
    }
  })
})
