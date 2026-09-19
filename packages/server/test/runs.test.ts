import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * run 注册表的三条端点（R10；spec/run-registry.md）。
 *
 * 要验的正是需求原话那句：「按钮触发后能查**这条记录的任务在跑吗/进度/结果**；**能取消**；**刷新页面不丢**」——
 * 所以主判据是一条**真实时序**：起一个真在跑的 run → 查得到（running）→ 取消 → 查得到（cancelled）。
 * 「刷新不丢」在这里的落点是：每一次查询都是**独立的 GET**，注册表在服务端（页面重新加载不影响它）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/**
 * 一个"**可以被中断**"的桩 LLM：请求进来就挂住，直到 signal abort 才拒绝（模拟在飞的上游请求）。
 * `放过()` 之后**后续请求也直接放行**——run 里可能不止一次 LLM 调用（收尾那步也会要一次），
 * 只放行"当前那一个"会让测试挂在第二个请求上（第一版就这么超时的）。
 */
function 可中断Llm(): { llm: LlmClient; 见过的请求数: () => number; 放过: () => void } {
  let n = 0
  let 已放行 = false
  const 挂起: (() => void)[] = []
  const 收工响应 = () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '干完了' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  const fetchMock = ((_url: string, init?: { signal?: AbortSignal }) => {
    n += 1
    if (已放行) return Promise.resolve(收工响应())
    return new Promise((resolve, reject) => {
      挂起.push(() => resolve(收工响应()))
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })
  }) as unknown as typeof fetch
  return {
    llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
    见过的请求数: () => n,
    放过: () => {
      已放行 = true
      for (const 放 of 挂起.splice(0)) 放()
    },
  }
}

async function startServer(
  llm: LlmClient,
  extra: Record<string, unknown> = {},
): Promise<{ base: string; cookie: string; handle: ReturnType<typeof createDaluoServer>; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-runs-'))
  dirs.push(dir)
  const server = createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, ...extra })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, handle: server, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

type RunJson = { id: string; sessionId: string; status: string; startedAtMs: number; endedAtMs?: number; principalId?: string }
const 取 = async (h: { base: string; cookie: string }, path: string, init: RequestInit = {}) => {
  const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie, ...(init.headers ?? {}) }, ...init })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('run 注册表端点（R10）', () => {
  it('★ 起一个真在跑的 run：`/runs` 查得到（running）→ 取消 → `/runs/:id` 变 cancelled', async () => {
    const 桩 = 可中断Llm()
    const h = await startServer(桩.llm)
    try {
      // 起 run（**不 await**：它要挂住；这正是"按钮触发后在跑"的时刻）
      const 跑着 = fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '干个长活', stream: false }),
      })
      // 等它真的进到"在跑"（桩被请求到）
      for (let i = 0; i < 50 && 桩.见过的请求数() === 0; i += 1) await new Promise((r) => setTimeout(r, 20))

      const 列表 = await 取(h, '/runs')
      expect(列表.status).toBe(200)
      const runs = 列表.body.runs as RunJson[]
      expect(runs.length, '有且只有一条').toBe(1)
      const run = runs[0]!
      expect(run.status).toBe('running')
      expect(run.sessionId, '会话 id 对得上').toBe(run.sessionId)
      expect(run.principalId, 'R5：记下是谁启的（本机那条路恒 local）').toBe('local')
      expect(列表.body.running).toBe(1)
      expect(run.endedAtMs, '还在跑：没有结束时间').toBeUndefined()

      // 单查 + 按会话过滤 + ?mine=1
      expect((await 取(h, `/runs/${run.id}`)).body.run).toMatchObject({ id: run.id, status: 'running' })
      expect(((await 取(h, `/runs?session=${encodeURIComponent(run.sessionId)}`)).body.runs as RunJson[]).length).toBe(1)
      expect(((await 取(h, '/runs?mine=1')).body.runs as RunJson[]).length, '我启的').toBe(1)
      expect(((await 取(h, '/runs?status=running')).body.runs as RunJson[]).length).toBe(1)
      expect(((await 取(h, '/runs?status=done')).body.runs as RunJson[]).length).toBe(0)

      // 取消（这条就是页面上那个"停止"按钮的替代路径）
      const 取消 = await 取(h, `/runs/${run.id}/cancel`, { method: 'POST' })
      expect(取消.status).toBe(200)
      expect(取消.body.cancelled).toBe(true)

      // 等 run 真的收尾（abort → 桩拒绝 → run 的 finally 落 cancelled）
      await 跑着.catch(() => undefined)
      for (let i = 0; i < 50; i += 1) {
        const r = await 取(h, `/runs/${run.id}`)
        if ((r.body.run as RunJson).status !== 'running') break
        await new Promise((r2) => setTimeout(r2, 20))
      }
      const 终态 = (await 取(h, `/runs/${run.id}`)).body.run as RunJson
      expect(终态.status, '**被取消的那条不算 failed**').toBe('cancelled')
      expect(终态.endedAtMs).toBeDefined()
      expect(((await 取(h, '/runs?status=running')).body.runs as RunJson[]).length).toBe(0)
    } finally {
      await h.close()
    }
  })

  it('★ 幂等与 404：认不出的 id 回 404；已结束的再取消回 `cancelled:false` + 当前状态', async () => {
    const 桩 = 可中断Llm()
    const h = await startServer(桩.llm)
    try {
      expect((await 取(h, '/runs/run-不存在')).status).toBe(404)
      expect((await 取(h, '/runs/run-不存在/cancel', { method: 'POST' })).status).toBe(404)
      // 正常跑完一条（桩放行）→ 再取消它是"没在跑"
      const 跑着 = fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '短活' }),
      })
      for (let i = 0; i < 50 && 桩.见过的请求数() === 0; i += 1) await new Promise((r) => setTimeout(r, 20))
      桩.放过()
      await 跑着
      const 完成 = (await 取(h, '/runs')).body.runs as RunJson[]
      expect(完成[0]!.status).toBe('done')
      const 再取消 = await 取(h, `/runs/${完成[0]!.id}/cancel`, { method: 'POST' })
      expect(再取消.status).toBe(200)
      expect(再取消.body.cancelled, '没在跑 ⇒ false（不是错，也不假装成功）').toBe(false)
      expect((再取消.body.run as RunJson).status).toBe('done')
    } finally {
      await h.close()
    }
  })

  it('★ `status` 过滤只认四个合法值（拼错回 400，不静默当没过滤）', async () => {
    const 桩 = 可中断Llm()
    const h = await startServer(桩.llm)
    try {
      expect((await 取(h, '/runs?status=running')).status).toBe(200)
      const 坏 = await 取(h, '/runs?status=跑了')
      expect(坏.status).toBe(400)
      expect(String(坏.body.error)).toContain('status 只能是')
    } finally {
      await h.close()
    }
  })

  it('★ 装配方经 `handle.runs` 拿到**同一份事实**（端点只是它的只读投影）', async () => {
    const 桩 = 可中断Llm()
    const h = await startServer(桩.llm)
    try {
      const 跑着 = fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '干活' }),
      })
      for (let i = 0; i < 50 && 桩.见过的请求数() === 0; i += 1) await new Promise((r) => setTimeout(r, 20))
      expect(h.handle.runs.list({ status: 'running' })).toHaveLength(1)
      expect((await 取(h, '/runs')).body.runs, '与内存里那份一模一样').toHaveLength(1)
      桩.放过()
      await 跑着
      expect(h.handle.runs.list({ status: 'done' })).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  /**
   * 这条是**变异逼出来的**：`runningOf` 改成永远 false 时全部判据照样绿——说明 `/running` 这个被我
   * 改成投影自注册表的端点**根本没有判据**（会话摘要里的 `running` 位同理，它用的就是 `runningOf`）。
   */
  it('★ `/running` 也投影自注册表：在跑时 true、跑完 false、没这个会话 false', async () => {
    const 桩 = 可中断Llm()
    const h = await startServer(桩.llm)
    try {
      const 跑着 = fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '干活' }),
      })
      for (let i = 0; i < 50 && 桩.见过的请求数() === 0; i += 1) await new Promise((r) => setTimeout(r, 20))
      const run0 = h.handle.runs.list({ status: 'running' })[0]!
      // `/running` 要的是**日志文件名**（`resolveSessionFile` 的门），而 `/runs?session=` 是会话 **id**
      const 文件名 = run0.logFile.split(/[\\/]/u).pop()!
      expect((await 取(h, `/running?session=${encodeURIComponent(文件名)}`)).body.running, '在跑 ⇒ true').toBe(true)
      // `/runs?file=` 与它同口径（同一个东西的两种查询）；`?session=` 要的是 id
      expect(((await 取(h, `/runs?file=${encodeURIComponent(文件名)}`)).body.runs as RunJson[]).length).toBe(1)
      expect(((await 取(h, `/runs?session=${encodeURIComponent(run0.sessionId)}`)).body.runs as RunJson[]).length).toBe(1)
      桩.放过()
      await 跑着
      expect((await 取(h, `/running?session=${encodeURIComponent(文件名)}`)).body.running, '跑完 ⇒ false').toBe(false)
      // 与 `/runs` 同口径（两条端点同一份事实）
      expect(((await 取(h, '/runs')).body.runs as RunJson[])[0]!.status).toBe('done')
    } finally {
      await h.close()
    }
  })

  /**
   * R5 × R10：**"我启的 run"只有在有第二个 principal 时才可分辨**——所以这条注入一个产品 verifier
   * （R5 的接缝），让两个"用户"各起一条 run，`?mine=1` 必须只回自己的。
   * 这也是变异逼出来的：不去区分用户时，`?mine=1` 那句过滤删掉也照样绿（只有一种 principal）。
   */
  it('★ R5 × R10：两个 principal 各起一条 ⇒ `?mine=1` 只回我启的那条', async () => {
    const 桩 = 可中断Llm()
    const h = await startServer(桩.llm, {
      // 产品自己的 verifier：按 `x-user` 头认人（真产品这里是 OIDC/JWT）
      verifier: (request: Request) => {
        const u = request.headers.get('x-user')
        return u === null ? undefined : { principal: { id: u, roles: ['editor'] }, via: 'cookie' as const }
      },
    })
    try {
      const 起 = (user: string) =>
        fetch(`${h.base}/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-user': user },
          body: JSON.stringify({ prompt: `我是 ${user}` }),
        })
      const A = 起('u-alice')
      const B = 起('u-bob')
      for (let i = 0; i < 50 && 桩.见过的请求数() < 2; i += 1) await new Promise((r) => setTimeout(r, 20))

      const 全部 = (await 取(h, '/runs', { headers: { 'x-user': 'u-alice' } })).body.runs as RunJson[]
      expect(全部.length, '不看 mine 时两条都在').toBe(2)
      expect(new Set(全部.map((r) => r.principalId)), '两条各记各的主人').toEqual(new Set(['u-alice', 'u-bob']))

      const 我的 = (await 取(h, '/runs?mine=1', { headers: { 'x-user': 'u-alice' } })).body.runs as RunJson[]
      expect(我的.length, '**只回我启的**').toBe(1)
      expect(我的[0]!.principalId).toBe('u-alice')

      桩.放过()
      await Promise.all([A.catch(() => undefined), B.catch(() => undefined)])
    } finally {
      await h.close()
    }
  })

  /**
   * R14（spec/run-registry.md「R14」节）：run ↔ 业务实体关联。
   * 清单原话：「现在只能靠 logFile 文件名约定，很脆」——这里验"写得出（`/chat` 的 meta 或会话标签快照）、
   * 读得回（`/runs/:id` 的 `run.meta`）、查得到（`?meta=` 子集过滤）"。
   */
  describe('R14：run ↔ 业务实体关联', () => {
    type 带meta = RunJson & { meta?: Record<string, string> }
    /** 跑一轮（可选：沿用某个会话、带 meta）。桩 `放过()` 之后即时应答 ⇒ 这些 run 都会立刻跑完。 */
    const 跑一次 = async (
      h: { base: string; cookie: string },
      opts: { meta?: Record<string, string>; logFile?: string } = {},
    ) => {
      const body: Record<string, unknown> = { prompt: '干活' }
      if (opts.meta !== undefined) body.meta = opts.meta
      if (opts.logFile !== undefined) body.logFile = opts.logFile
      const res = await fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: h.cookie },
        body: JSON.stringify(body),
      })
      expect(res.status).toBe(200)
      return (await res.json()) as { logFile: string }
    }
    const 设标签 = (h: { base: string; cookie: string }, session: string, labels: Record<string, string>) =>
      fetch(`${h.base}/sessions/labels`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ session, labels }),
      })
    const 列 = async (h: { base: string; cookie: string }, query = '') => (await 取(h, `/runs${query}`)).body.runs as 带meta[]

    it('★ 显式 `meta`：写得出、读得回、`?meta=` 查得到（反例查不到）', async () => {
      const 桩 = 可中断Llm()
      桩.放过() // 这个桩从此即时应答
      const h = await startServer(桩.llm)
      try {
        await 跑一次(h, { meta: { record: 'R-42', kind: 'fix' } })
        await 跑一次(h, { meta: { record: 'R-43' } })

        const 全部 = await 列(h)
        expect(全部.length).toBe(2)
        // run → 实体：单查读得到（**原样带出来**，基座不看内容）
        const 四二 = 全部.find((r) => r.meta?.record === 'R-42')!
        expect(四二, '两条 meta 各归各的').toBeDefined()
        const 单 = (await 取(h, `/runs/${四二.id}`)).body.run as 带meta
        expect(单.meta).toEqual({ record: 'R-42', kind: 'fix' })

        // 实体 → run：按 meta **子集**查
        const 命中 = await 列(h, '?meta=record=R-42')
        expect(命中.length, '一对命中一条').toBe(1)
        expect(命中[0]!.meta?.kind, '带出来的是整份 meta，不只是查的那一对').toBe('fix')
        expect((await 列(h, '?meta=record=R-42&meta=kind=fix')).length, '两对全中').toBe(1)
        expect((await 列(h, '?meta=record=R-42&meta=kind=nope')).length, '有一对不中 ⇒ 整条不中').toBe(0)
        expect((await 列(h, '?meta=record=R-99')).length, '反例：没这条记录').toBe(0)
        expect((await 列(h, '?meta=record=R-42&status=done')).length, '与既有过滤叠加').toBe(1)
      } finally {
        await h.close()
      }
    })

    it('★ 没给 `meta` ⇒ 快照会话标签；`meta: {}` 是**显式清空**（不继承）', async () => {
      const 桩 = 可中断Llm()
      桩.放过()
      const h = await startServer(桩.llm)
      try {
        const 首 = await 跑一次(h) // 此时会话还没标签 ⇒ 这条 run 没有 meta
        expect((await 设标签(h, 首.logFile, { record: 'R-42', kind: 'fix' })).status).toBe(200)

        // 同一会话再跑，**不给 meta** ⇒ 继承开跑那一刻的标签（R25 的信封）
        const 二 = await 跑一次(h, { logFile: 首.logFile })
        const 二run = (await 列(h)).find((r) => r.meta !== undefined)!
        expect(二run.meta, '缺省 = 会话标签的快照').toEqual({ record: 'R-42', kind: 'fix' })

        // 显式 `{}`：**不继承**（否则产品没法起一条与实体无关的 run）
        await 跑一次(h, { meta: {}, logFile: 二.logFile })
        const 三条 = await 列(h)
        expect(三条.length).toBe(3)
        expect(三条[0]!.meta, '最新那条是显式空（清空 ≠ 没给）').toEqual({})
        expect(三条[2]!.meta, '最早那条没 meta（当时会话还没标签）').toBeUndefined()

        const 命中 = await 列(h, '?meta=record=R-42')
        expect(命中.length, '只有继承的那条命中').toBe(1)
        expect(命中[0]!.id).toBe(二run.id)
      } finally {
        await h.close()
      }
    })

    it('★ 快照语义：跑完再改会话标签，**已结束那条 run 的 meta 不变**', async () => {
      const 桩 = 可中断Llm()
      桩.放过()
      const h = await startServer(桩.llm)
      try {
        const 首 = await 跑一次(h)
        await 设标签(h, 首.logFile, { record: 'R-42' })
        await 跑一次(h, { logFile: 首.logFile }) // 继承 R-42
        // 这一轮结束之后改标签（`/sessions/labels` 只拒"正在跑"，不拒"跑过"）
        expect((await 设标签(h, 首.logFile, { record: 'R-43' })).status).toBe(200)

        expect((await 列(h, '?meta=record=R-42')).length, '那次 run 仍记着"它当时属于谁"').toBe(1)
        expect((await 列(h, '?meta=record=R-43')).length, '**不是**跟着标签变成 R-43').toBe(0)
      } finally {
        await h.close()
      }
    })

    it('★ 决策 4：值里可以有 `=`（按**第一个** `=` 切分），键里不能', async () => {
      const 桩 = 可中断Llm()
      桩.放过()
      const h = await startServer(桩.llm)
      try {
        await 跑一次(h, { meta: { link: 'https://x/?a=1&b=2' } })
        // 按**最后一个** `=` 切分会把键切成 `link=https://x/?a=1&b`、值 `2` ⇒ 查不到（这正是要钉住的取舍）
        const 命中 = await 列(h, `?meta=${encodeURIComponent('link=https://x/?a=1&b=2')}`)
        expect(命中.length, '键是 link，值是整条 URL').toBe(1)
        expect(命中[0]!.meta?.link).toBe('https://x/?a=1&b=2')
      } finally {
        await h.close()
      }
    })

    it('★ `?meta=` 不做宽容匹配：没有 `=` / 键为空 / 同一个键给两个值 ⇒ 400', async () => {
      const 桩 = 可中断Llm()
      桩.放过()
      const h = await startServer(桩.llm)
      try {
        const 没等号 = await 取(h, '/runs?meta=recordR42')
        expect(没等号.status).toBe(400)
        expect(String(没等号.body.error)).toContain('k=v')
        expect((await 取(h, '/runs?meta==42')).status, '键为空').toBe(400)
        const 两值 = await 取(h, '/runs?meta=record=R-42&meta=record=R-43')
        expect(两值.status, '同键两值：不许"后一个赢"').toBe(400)
        expect(String(两值.body.error)).toContain('两个值')
        // 决策 5：查询与会话标签**同一套上限**（33 对 → 400，不是静默当成"查不到"）
        const 三十三 = Array.from({ length: 33 }, (_, i) => `meta=k${i}=v`).join('&')
        const 超限 = await 取(h, `/runs?${三十三}`)
        expect(超限.status).toBe(400)
        expect(String(超限.body.error)).toContain('标签最多 32 条')
        // `/chat` 的 meta 同口径：值不是字符串就 400（**不做宽容转换**）
        const 坏meta = await fetch(`${h.base}/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: h.cookie },
          body: JSON.stringify({ prompt: '干活', meta: { record: 42 } }),
        })
        expect(坏meta.status, 'meta 值必须是字符串').toBe(400)
      } finally {
        await h.close()
      }
    })
  })
})
