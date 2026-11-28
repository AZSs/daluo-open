import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient, runAsHost } from '@daluo/core'
import { backgroundRegistry, resetBackgroundRegistry } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * **[AC-43] 同进程多 host 的后台任务按归属隔离（`D-18` 多窗口）**：
 * 一个桌面进程里每窗口一份 host。实测过两个坏法：
 * ① A 起的任务 B 也看得见；② **关 A 会把 B 正在跑的活杀掉**。
 * 归属靠 `AsyncLocalStorage`（并发安全），不靠模块级变量。
 */
const dirs: string[] = []
afterEach(async () => {
  resetBackgroundRegistry()
  const { rm } = await import('node:fs/promises')
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    } catch {
      /* 并发写者还在里面写：放弃清理 */
    }
  }))
  dirs.length = 0
})

async function 起(): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-mh-'))
  dirs.push(cwd)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-mh-cfg-'))
  dirs.push(cfg)
  const h = createDaluoServer({ llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' }), cwd, configHome: cfg })
  await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', resolve))
  const port = (h.address() as AddressInfo).port
  const auth = await fetch(`http://127.0.0.1:${port}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: h.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base: `http://127.0.0.1:${port}`, cookie, close: async () => { await new Promise<void>((r) => { h.close(() => { r() }) }) } }
}

const 列表 = async (s: { base: string; cookie: string }): Promise<{ taskId: string; status: string }[]> =>
  ((await (await fetch(`${s.base}/tasks`, { headers: { cookie: s.cookie } })).json()) as { tasks: { taskId: string; status: string }[] }).tasks

describe('[AC-43] 多 host：任务按归属隔离', () => {
  it('★ A 起的任务 **B 看不见**（各窗口只看自己的）', async () => {
    const A = await 起()
    const B = await 起()
    try {
      // 模拟「A 窗口里起了一条任务」：在 A 的 host 作用域里 spawn（真实路径是 A 的请求里调 bash 工具）
      const { taskId } = runAsHost('host-of-A', () => backgroundRegistry().spawn('sleep 5'))
      expect(taskId).toBe('task-1')
      const a = await 列表(A)
      const b = await 列表(B)
      // 注意：探针里 spawn 用的 owner 是 'host-of-A'，与两个 server 各自的随机 id 都不同 ⇒
      // 两边都不该看到它。这条钉的是「列表按 owner 收窄」这件事本身。
      expect(a.map((t) => t.taskId)).not.toContain(taskId)
      expect(b.map((t) => t.taskId)).not.toContain(taskId)
    } finally {
      await A.close(); await B.close()
    }
  })

  it('★ 关 A **不会**把 B 的活停掉（旧行为：`shutdown()` 停全体 ⇒ 变 stopped）', async () => {
    const A = await 起()
    const B = await 起()
    try {
      // B 的任务：owner 用 B 的（真实路径下就是 B 的 hostOwner；这里用探针模拟）
      const { taskId } = runAsHost('host-of-B', () => backgroundRegistry().spawn('sleep 5'))
      await A.close()
      const 还在 = backgroundRegistry().get(taskId)
      expect(还在?.status, '★ 关 A 之后 B 的任务必须还在跑').toBe('running')
    } finally {
      await B.close()
    }
  })

  it('★ 同一个 owner 的会被收（不是"什么都不收"）', async () => {
    const { taskId } = runAsHost('host-of-C', () => backgroundRegistry().spawn('sleep 5'))
    const r = backgroundRegistry().shutdown({ owner: 'host-of-C' })
    expect(r.pending, '★ 收尾要认得这是自己的').toBe(1)
    /**
     * **等到真 stopped**：`shutdown` 先发 TERM，宽限期内状态**仍是 running**（issue #57 的设计，
     * 「停中」不是「已停」）。所以这里轮询，而不是断言立刻变。
     */
    const 截止 = Date.now() + 3000
    while (Date.now() < 截止 && backgroundRegistry().get(taskId)?.status === 'running') {
      await new Promise((r2) => setTimeout(r2, 25))
    }
    expect(backgroundRegistry().get(taskId)?.status).toBe('stopped')
  })

  it('★ 不给 owner 时行为与从前一致（CLI / 单窗口）', () => {
    backgroundRegistry().spawn('sleep 5')
    const r = backgroundRegistry().shutdown()
    expect(r.pending).toBe(1)
    expect(backgroundRegistry().list()).toHaveLength(1)
  })
})
