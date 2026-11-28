import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient, runAsHost } from '@daluo/core'
import { backgroundRegistry, resetBackgroundRegistry } from '@daluo/core/internal'
import { LOCAL_PRINCIPAL } from '../src/auth.ts'
import { createRouteTable } from '../src/routes.ts'
import { createFetchHandler, type FetchHandler } from '../src/server-handle.ts'
import { json } from '../src/http-primitives.ts'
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

async function 起(): Promise<{ base: string; cookie: string; hostOwner: string; close: () => Promise<void> }> {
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
  return { base: `http://127.0.0.1:${port}`, cookie, hostOwner: h.hostOwner, close: async () => { await new Promise<void>((r) => { h.close(() => { r() }) }) } }
}

const 列表 = async (s: { base: string; cookie: string }): Promise<{ taskId: string; status: string }[]> =>
  ((await (await fetch(`${s.base}/tasks`, { headers: { cookie: s.cookie } })).json()) as { tasks: { taskId: string; status: string }[] }).tasks

describe('[AC-43] 多 host：任务按归属隔离', () => {
  it('★ `list({owner})` **正向**：A 看得见自己那条（只断言"B 看不见"会让过滤方向反了也绿）', async () => {
    const A = await 起()
    try {
      const { taskId } = runAsHost('host-of-A2', () => backgroundRegistry().spawn('sleep 5'))
      expect(backgroundRegistry().list({ owner: 'host-of-A2' }).map((t) => t.taskId)).toContain(taskId)
      expect(backgroundRegistry().list({ owner: 'host-of-别人' }).map((t) => t.taskId)).not.toContain(taskId)
    } finally {
      await A.close()
    }
  })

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
      /**
       * **用 await 得动的 `dispose()`**（审查指出上一版是假绿：`close()` 的收尾是 fire-and-forget，
       * 断言早于收尾就可能读到还没变的状态）。`dispose` 会 `await` 到资源真收完。
       */
      // **用各自真实的 hostOwner**（审查点：用假 id 等于没测「自己的」）
      const 甲 = runAsHost(A.hostOwner, () => backgroundRegistry().spawn('sleep 5'))
      const 乙 = runAsHost(B.hostOwner, () => backgroundRegistry().spawn('sleep 5'))
      // A 的 host 收尾：只应停「自己的 + 无归属的」⇒ 甲被收、乙不动
      await new Promise<void>((r) => { A.close().then(() => { r() }, () => { r() }) })
      /**
       * **在整个宽限窗口里持续观察**（审查教的两点）：
       * ① 只看一眼会假绿 —— 停中要先发 TERM，状态**滞后**变（`running` → `stopped` 在 exit 后）；
       * ② 要断言「B 的任务**一秒钟内从未**离开 running」，否则"什么都没发生"也能混过去。
       */
      const 截止 = Date.now() + 1200
      let 乙被停过 = false
      while (Date.now() < 截止) {
        if (backgroundRegistry().get(乙.taskId)?.status !== 'running') 乙被停过 = true
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(乙被停过, '★ 关 A 期间 B 的任务不许有任何一刻被停').toBe(false)
      // **正向**：A 自己那条确实被收（否则「谁都不收」也能满足上面那条）
      // **正向**：A 自己那条必须已被判定收尾（不能靠「谁都不收」满足上面那条）
      expect(backgroundRegistry().get(甲.taskId)?.status, '★ A 自己的那条要被收掉').not.toBe('running')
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

  it('★ **无归属**的任务：谁先关谁收（否则它会一直挂住，把进程吊住）', async () => {
    const A = await 起()
    try {
      // 不在任何 host 作用域里起 ⇒ owner === undefined
      const { taskId } = backgroundRegistry().spawn('sleep 5')
      expect(backgroundRegistry().get(taskId)?.owner).toBeUndefined()
      await new Promise<void>((r) => { A.close().then(() => { r() }, () => { r() }) })
      const 截止 = Date.now() + 2000
      while (Date.now() < 截止 && backgroundRegistry().get(taskId)?.status === 'running') {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(backgroundRegistry().get(taskId)?.status, '★ 无归属的必须被先关的那个 host 收走').toBe('stopped')
    } finally {
      await A.close()
    }
  })

  it('★ 不给 owner 时行为与从前一致（CLI / 单窗口）', () => {
    backgroundRegistry().spawn('sleep 5')
    const r = backgroundRegistry().shutdown()
    expect(r.pending).toBe(1)
    expect(backgroundRegistry().list()).toHaveLength(1)
  })
})

/**
 * **[AC-44] 归属必须在**真实请求路径**上成立（审查指出上一批是"假绿"：只用直调 `runAsHost` 模拟）**：
 * 走 `createFetchHandler`（= 生产同一条路），证明：
 * ① 请求里起的任务归属 = **那个 handler 的 hostOwner**（不是常量、不是 undefined）；
 * ② 两个 host **并发交错**时各记各的（这条钉住 ALS，而不是模块级 `let`）；
 * ③ 静默串味：`/tasks/clear` 不许清掉别人的终态条目。
 */
describe('[AC-44] 真实请求路径上的归属', () => {
  const 造处理器 = (hostOwner: string, 任务们: string[]): FetchHandler => {
    const routes = createRouteTable([
      {
        method: 'POST',
        path: '/spawn-test',
        auth: 'public',
        run: async () => {
          // 真实路径：请求里调工具 ⇒ 工具里调 spawn。这里直接调 spawn，等价于「请求作用域内起任务」。
          const { taskId } = backgroundRegistry().spawn('sleep 5')
          任务们.push(taskId)
          return json(200, { taskId })
        },
      },
      {
        method: 'POST',
        path: '/spawn-concurrent',
        auth: 'public',
        run: async () => {
          // 先 await 一次（模拟真实请求里的 IO），再起任务 —— 模块级 `let` 会在这里被另一个 host 覆盖。
          await new Promise((r) => setTimeout(r, 15))
          const { taskId } = backgroundRegistry().spawn('sleep 5')
          任务们.push(taskId)
          return json(200, { taskId })
        },
      },
    ])
    return createFetchHandler({
      routes,
      staticMounts: [],
      verifier: async () => ({ principal: LOCAL_PRINCIPAL, via: 'local' }),
      hostOwner,
      serveStatic: async () => json(404, { error: 'no static' }),
    })
  }

  const 请求 = async (h: FetchHandler, path: string): Promise<void> => {
    const r = await h.fetch(new Request(`http://127.0.0.1${path}`, { method: 'POST', headers: { host: '127.0.0.1' } }))
    expect(r.status).toBe(200)
  }

  it('★ 请求里起的任务 ⇒ 归属 = 那个 handler 的 hostOwner（不是 undefined、不是常量）', async () => {
    const 起的: string[] = []
    const h = 造处理器('host-甲', 起的)
    await 请求(h, '/spawn-test')
    expect(backgroundRegistry().get(起的[0]!)?.owner).toBe('host-甲')
  })

  it('★ 两个 host **并发交错** ⇒ 各记各的（模块级 let 会串味）', async () => {
    const 甲: string[] = []
    const 乙: string[] = []
    const h甲 = 造处理器('host-甲', 甲)
    const h乙 = 造处理器('host-乙', 乙)
    // 真并发：两条请求同时进，中间都 await 过
    await Promise.all([请求(h甲, '/spawn-concurrent'), 请求(h乙, '/spawn-concurrent')])
    expect(backgroundRegistry().get(甲[0]!)?.owner).toBe('host-甲')
    expect(backgroundRegistry().get(乙[0]!)?.owner).toBe('host-乙')
  })

  it('★ `adopt` 也记归属（前台超时续跑走这条路，漏了就变无归属）', async () => {
    // **真子进程**：`adopt` 要接 stdout/stderr/exit，假对象撑不住（第一次写假对象就炸 `child.on`）。
    const { spawn } = await import('node:child_process')
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'pipe' })
    try {
      const { taskId } = runAsHost('host-丙', () => backgroundRegistry().adopt({ command: 'node -e …', child }))
      expect(backgroundRegistry().get(taskId)?.owner).toBe('host-丙')
      backgroundRegistry().stop(taskId)
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('★ `clearFinished({owner})` **不许**清掉别人的终态条目（否则完成通知静默丢）', () => {
    const 甲 = runAsHost('host-甲', () => backgroundRegistry().spawn('echo a'))
    const 乙 = runAsHost('host-乙', () => backgroundRegistry().spawn('echo b'))
    // 造两条终态（不真跑：直接把状态改掉）
    for (const id of [甲.taskId, 乙.taskId]) {
      const t = backgroundRegistry().get(id)
      if (t !== undefined) Object.assign(t, { status: 'completed' })
    }
    const cleared = backgroundRegistry().clearFinished({ owner: 'host-乙' })
    expect(cleared).toBe(1)
    expect(backgroundRegistry().get(甲.taskId), '★ 甲的那条必须还在').toBeDefined()
    expect(backgroundRegistry().get(乙.taskId)).toBeUndefined()
  })
})

describe('[AC-44] 无归属的可见性 与 /task-stop 越界', () => {
  it('★ 无归属的任务**两边都看得见**（谁也都能看见，才不会变成哑谜）', () => {
    const { taskId } = backgroundRegistry().spawn('sleep 5')
    expect(backgroundRegistry().list({ owner: 'host-任意甲' }).map((t) => t.taskId)).toContain(taskId)
    expect(backgroundRegistry().list({ owner: 'host-任意乙' }).map((t) => t.taskId)).toContain(taskId)
  })

  it('★ `/task-stop` **不能停别人的**（能看见的才允许操作，同一个口径）', async () => {
    const A = await 起()
    const B = await 起()
    try {
      const { taskId } = runAsHost(A.hostOwner, () => backgroundRegistry().spawn('sleep 5'))
      const 停 = async (s: { base: string; cookie: string }): Promise<{ status: number; body: unknown }> => {
        const r = await fetch(`${s.base}/task-stop`, {
          method: 'POST',
          headers: { cookie: s.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ taskId }),
        })
        return { status: r.status, body: await r.json() }
      }
      const 乙试 = await 停(B)
      expect(乙试.status, '★ B 停 A 的任务必须被拒（404，不是 200）').toBe(404)
      expect(backgroundRegistry().get(taskId)?.status, '★ 而且任务必须还在跑').toBe('running')
      const 甲试 = await 停(A)
      expect(甲试.status).toBe(200)
    } finally {
      await A.close(); await B.close()
    }
  })
})

describe('[AC-44] 清空：无归属的能清、别人的不能清', () => {
  const 造终态 = (owner?: string): string => {
    const { taskId } = owner === undefined ? backgroundRegistry().spawn('echo x') : runAsHost(owner, () => backgroundRegistry().spawn('echo x'))
    const t = backgroundRegistry().get(taskId)
    if (t !== undefined) Object.assign(t, { status: 'completed' })
    return taskId
  }

  it('★ 无归属的终态条目：任何 host 都能清掉（否则它永远挂在那儿，数字降不下来）', () => {
    const id = 造终态()
    expect(backgroundRegistry().clearFinished({ owner: 'host-随便谁' })).toBeGreaterThanOrEqual(1)
    expect(backgroundRegistry().get(id)).toBeUndefined()
  })

  it('★ `POST /tasks/clear` 走**真端点**：只清自己窗口的终态，别人那条留着', async () => {
    const A = await 起()
    const B = await 起()
    try {
      const 甲 = 造终态(A.hostOwner)
      const 乙 = 造终态(B.hostOwner)
      const r = await fetch(`${A.base}/tasks/clear`, { method: 'POST', headers: { cookie: A.cookie } })
      expect(r.status).toBe(200)
      expect(backgroundRegistry().get(甲), '★ A 自己的终态该被清').toBeUndefined()
      expect(backgroundRegistry().get(乙), '★ B 的终态不许被 A 清掉（清掉就丢了完成通知）').toBeDefined()
    } finally {
      await A.close(); await B.close()
    }
  })
})

/**
 * **[AC-48] 子代理也按 host 隔离（`D-18` 收口）**：与后台任务同一块面板、同一类串味。
 * 判据钉三处：看得见 / 停得掉 / 清得掉 —— 都只对自己窗口的那一份。
 */
describe('[AC-48] 子代理按 host 隔离', () => {
  it('★ `list({owner})`：自己的看得见，别人的看不见（无归属的两边都看得见）', async () => {
    const { asyncAgentRegistry } = await import('@daluo/core/internal')
    const 甲 = runAsHost('host-甲', () => asyncAgentRegistry().spawn(async (signal) => {
      await new Promise<void>((r) => { signal.addEventListener('abort', () => { r() }) })
      return { status: 'completed' as const, reply: 'done' }
    }, 'agent-甲', '甲的活'))
    expect(asyncAgentRegistry().list({ owner: 'host-甲' }).map((t) => t.agentId)).toContain(甲.agentId)
    expect(asyncAgentRegistry().list({ owner: 'host-乙' }).map((t) => t.agentId)).not.toContain(甲.agentId)
    asyncAgentRegistry().stop?.(甲.agentId)
  })

  it('★ `clearFinished({owner})` 不许清掉别人的终态子代理', async () => {
    const { asyncAgentRegistry } = await import('@daluo/core/internal')
    const 甲 = runAsHost('host-甲', () => asyncAgentRegistry().spawn(async () => ({ status: 'completed' as const, reply: 'ok' }), 'agent-清甲', 'x'))
    const 乙 = runAsHost('host-乙', () => asyncAgentRegistry().spawn(async () => ({ status: 'completed' as const, reply: 'ok' }), 'agent-清乙', 'y'))
    // 等它们跑完（终态才可清）
    const 截止 = Date.now() + 3000
    while (Date.now() < 截止 && [甲.agentId, 乙.agentId].some((id) => asyncAgentRegistry().get(id)?.status === 'running')) {
      await new Promise((r) => setTimeout(r, 25))
    }
    const 清 = asyncAgentRegistry().clearFinished({ owner: 'host-乙' })
    expect(清).toBeGreaterThanOrEqual(1)
    expect(asyncAgentRegistry().get(甲.agentId), '★ 甲的终态子代理必须还在').toBeDefined()
    expect(asyncAgentRegistry().get(乙.agentId)).toBeUndefined()
  })

  it('★ `POST /tasks/clear` 的子代理那一路也只清自己的（与后台任务同一条纪律）', async () => {
    const { asyncAgentRegistry } = await import('@daluo/core/internal')
    const A = await 起()
    const B = await 起()
    try {
      const 甲 = runAsHost(A.hostOwner, () => asyncAgentRegistry().spawn(async () => ({ status: 'completed' as const, reply: 'a' }), 'agent-清A', 'A'))
      const 乙 = runAsHost(B.hostOwner, () => asyncAgentRegistry().spawn(async () => ({ status: 'completed' as const, reply: 'b' }), 'agent-清B', 'B'))
      const 截止 = Date.now() + 3000
      while (Date.now() < 截止 && [甲.agentId, 乙.agentId].some((id) => asyncAgentRegistry().get(id)?.status === 'running')) {
        await new Promise((r) => setTimeout(r, 25))
      }
      const r = await fetch(`${A.base}/tasks/clear`, { method: 'POST', headers: { cookie: A.cookie } })
      expect(r.status).toBe(200)
      expect(asyncAgentRegistry().get(甲.agentId), '★ A 自己的终态子代理该被清').toBeUndefined()
      expect(asyncAgentRegistry().get(乙.agentId), '★ B 的**不许**被 A 清掉').toBeDefined()
    } finally {
      await A.close(); await B.close()
    }
  })

  it('★ `/subagents/stop` 不能停别人的（404，且任务还活着）', async () => {
    const { asyncAgentRegistry } = await import('@daluo/core/internal')
    const A = await 起()
    const B = await 起()
    try {
      const 甲 = runAsHost(A.hostOwner, () => asyncAgentRegistry().spawn(async (signal) => {
        await new Promise<void>((r) => { signal.addEventListener('abort', () => { r() }) })
        return { status: 'completed' as const, reply: 'done' }
      }, 'agent-跨窗', '跨窗'))
      const 停 = async (s: { base: string; cookie: string }): Promise<number> => {
        const r = await fetch(`${s.base}/subagents/stop`, {
          method: 'POST',
          headers: { cookie: s.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ agentId: 甲.agentId }),
        })
        return r.status
      }
      expect(await 停(B), '★ B 停 A 的子代理必须被拒').toBe(404)
      expect(asyncAgentRegistry().get(甲.agentId)?.status).toBe('running')
      expect(await 停(A), '★ A 自己能停').toBe(200)
    } finally {
      await A.close(); await B.close()
    }
  })
})
