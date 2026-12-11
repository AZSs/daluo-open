import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient, type EventLog } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { 标记在跑会话终止 } from '../src/run-state.ts'

/**
 * **[AC-67] 关闭时补 `run/aborted`（`D-24` 终止态；用户选 A：只标终止、不续跑、不改写结局）**。
 *
 * 两条判据：
 * ①**真 server**：起一轮真的挂住的 run → 关闭服务 → 会话日志里**真的出现** `run/aborted`；
 * ②**失败不许卡死关闭**：一条日志写失败，其余照写、函数不抛（关闭路径逐条 try/catch）。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }).catch(() => undefined)))
  dirs.length = 0
})

/** 一个"挂住直到放行"的桩 LLM（模拟在飞的上游请求；进程被杀时它永远不回）。 */
function 挂起Llm(): { llm: LlmClient; 被请求: () => number; 放过: () => void } {
  let n = 0
  const 挂起: (() => void)[] = []
  const 收工 = () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '干完了' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  const fetchMock = ((_url: string, init?: { signal?: AbortSignal }) => {
    n += 1
    return new Promise((resolve, reject) => {
      挂起.push(() => resolve(收工()))
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })
  }) as unknown as typeof fetch
  return {
    llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
    被请求: () => n,
    放过: () => { for (const 放 of 挂起.splice(0)) 放() },
  }
}

describe('[AC-67] 关闭时补 run/aborted', () => {
  it('★ 真 server：一轮跑着的时候关闭 ⇒ 会话日志里出现 `run/aborted`（reason=app-exit）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-aborted-'))
    dirs.push(dir)
    const 桩 = 挂起Llm()
    const server = createDaluoServer({ llm: 桩.llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    let 跑着: Promise<unknown> | undefined
    try {
      const auth = await fetch(`${base}/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
      })
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      const 建 = await fetch(`${base}/sessions`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })
      const { logFile } = (await 建.json()) as { logFile: string }
      // 不 await：这一轮要挂在那里
      跑着 = fetch(`${base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ prompt: '跑个长活', logFile }),
      }).catch(() => undefined)
      // 等它真的进到"在跑"（桩被请求到 ⇒ runner 已经过了 onSessionLog，runningLogs 里有了）
      for (let i = 0; i < 200 && 桩.被请求() === 0; i += 1) await new Promise((r) => setTimeout(r, 20))
      expect(桩.被请求(), 'run 必须先真的跑起来').toBeGreaterThan(0)

      // **关闭**（dispose 会 await handle.close；终止记录写在资源释放之前）
      await server.dispose()

      const 文本 = await readFile(join(dir, '.daluo', 'sessions', logFile), 'utf8')
      const 事件s = 文本.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as { type?: string; reason?: string })
      const 终止 = 事件s.filter((e) => e.type === 'run/aborted')
      expect(终止.length, '★ 关闭后日志里必须**出现** run/aborted').toBe(1)
      expect(终止[0]!.reason, '★ 只标终止：原因是应用退出').toBe('app-exit')
    } finally {
      桩.放过()
      await 跑着
      server.closeAllConnections()
      // close 事件里还会 fire-and-forget 调一次 handle.close（幂等；这里只等监听关闭）
      await new Promise<void>((r) => { server.close(() => { r() }) })
    }
  }, 30_000)

  it('★ 一条写失败不挡其余、也不抛（关闭不许卡死）', async () => {
    const 写入: unknown[] = []
    const 坏 = {
      file: 'memory:bad',
      state: { sessionId: 's-bad' },
      nextSeq: () => 1,
      append: async () => { throw new Error('磁盘满') },
    } as unknown as EventLog
    const 好 = {
      file: 'memory:good',
      state: { sessionId: 's-good' },
      nextSeq: () => 7,
      append: async (e: unknown) => { 写入.push(e) },
    } as unknown as EventLog

    const 已标 = await 标记在跑会话终止(new Map([['bad.jsonl', 坏], ['good.jsonl', 好]]))
    expect(已标, '失败的会话不在返回值里').toEqual(['good.jsonl'])
    expect(写入).toHaveLength(1)
    expect(写入[0]).toMatchObject({ type: 'run/aborted', sessionId: 's-good', seq: 7, reason: 'app-exit' })
  })

  it('★ 撞号（seq 不单调）重试一次：取新号写进去', async () => {
    let 次 = 0
    const 写入: unknown[] = []
    const 抖动 = {
      file: 'memory:s-1',
      state: { sessionId: 's-1' },
      nextSeq: () => 10 + 次,
      append: async (e: unknown) => {
        次 += 1
        if (次 === 1) throw new Error('EventLog: seq 不单调（上一轮在写）')
        写入.push(e)
      },
    } as unknown as EventLog
    const 已标 = await 标记在跑会话终止(new Map([['s-1.jsonl', 抖动]]))
    expect(已标).toEqual(['s-1.jsonl'])
    expect(写入[0]).toMatchObject({ type: 'run/aborted', seq: 11 })
  })
})
