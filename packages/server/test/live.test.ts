import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * Web 端流式（spec/streaming.md 演进节）。三条最要紧：
 * ① 增量走**临时通道** `/live`（进程内广播、可丢），与日志通道 `/events` 分家；
 * ② **日志没被弄脏**——跑完一轮后日志里不得出现 `assistant/delta`（把用户拍板过的既决变成断言）；
 * ③ done 帧收尾（页面靠它收掉「进行中」气泡）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 会**流式**回话的假 provider：SSE 逐块给 `delta.content`，最后 `[DONE]`。`reasoning` 给思维链增量。 */
function streamingLlm(chunks: string[], reasoning = ''): LlmClient {
  const body = (reasoning === ''
    ? ''
    : `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: reasoning, content: chunks[0] } }] })}\n\n`)
  + (reasoning === '' ? chunks : chunks.slice(1)).map((c) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: c } }] })}\n\n`).join('')
    + `data: ${JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', delta: {} }] })}\n\n`
    + 'data: [DONE]\n\n'
  const impl = (async () =>
    new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

interface Handle { base: string; cookie: string; root: string; close: () => Promise<void> }
async function startServer(root: string, llm?: LlmClient): Promise<Handle> {
  const server = createDaluoServer({ llm: llm ?? streamingLlm(['好']), cwd: root, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, root, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}
async function tempRoot(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-live-')))
  dirs.push(dir)
  process.env.HOME = join(dir, 'home')
  process.env.USERPROFILE = join(dir, 'home')
  await mkdir(process.env.HOME, { recursive: true })
  return dir
}

/** 读 SSE 到满足条件为止（带时限，避免挂死）。 */
async function readFrames(res: Response, until: (all: string) => boolean, timeoutMs = 8000): Promise<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let all = ''
  const deadline = Date.now() + timeoutMs
  // **pending 必须跨轮复用**：`Promise.race` 的超时只意味着「这一轮不再等」，**不等于这次读作废**——
  // 让它悬空的话，读一旦完成数据就已经从流里取走、却被那个被丢弃的 promise 带走（静默丢帧）。
  // 实战（2026-09-16）：满负载跑全量时这条判据约 50% 缺帧；服务端探针证明**每一帧都 enqueue 了**
  // （两个订阅者各收全 4 帧），丢的正是这里。
  let pending: Promise<Awaited<ReturnType<typeof reader.read>>> | null = null
  while (Date.now() < deadline) {
    pending ??= reader.read()
    const timedOut = Symbol('t')
    const next = await Promise.race([pending, new Promise<typeof timedOut>((r) => setTimeout(() => r(timedOut), 200))])
    if (next === timedOut) {
      if (until(all)) break
      continue
    }
    pending = null
    if (next.done === true) break
    if (next.value !== undefined) all += decoder.decode(next.value, { stream: true })
    if (until(all)) break
  }
  try {
    await reader.cancel()
  } catch {
    /* 已关 */
  }
  return all
}
const deltasOf = (text: string): string[] =>
  text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)) as { delta?: string; done?: boolean })
    .flatMap((f) => (typeof f.delta === 'string' ? [f.delta] : []))

describe('Web 端流式（spec/streaming.md 演进节）', () => {
  it('★ 判据 1+2：两个订阅者收到同样的增量；run 结束收到 done 帧', async () => {
    const root = await tempRoot()
    const chunks = ['第一段', '第二段', '第三段']
    const h = await startServer(root, streamingLlm(chunks))
    try {
      const live = (): Promise<Response> => fetch(`${h.base}/live?session=live.jsonl`, { headers: { cookie: h.cookie } })
      const a = await live()
      const b = await live()
      expect(a.status).toBe(200)
      expect(a.headers.get('content-type')).toContain('text/event-stream')
      const [readA, readB] = [readFrames(a, (t) => t.includes('"done":true')), readFrames(b, (t) => t.includes('"done":true'))]
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '说三段话', logFile: 'live.jsonl', stream: true }),
      })
      const [textA, textB] = await Promise.all([readA, readB])
      expect(deltasOf(textA).join(''), 'A 收到的完整增量').toBe(chunks.join(''))
      expect(deltasOf(textB).join(''), 'B 收到的与 A 相同（进程内广播给所有订阅者）').toBe(chunks.join(''))
      expect(textA).toContain('"done":true')
      expect(textA).toContain(': live') // 连上就有一帧注释（客户端不必等到第一段文字）
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 4：思维链经 `/live` 的 reasoning 帧外发，且**落日志**（2026-09-16 契约改判）', async () => {
    // 对齐 spec/llm-transport.md 决策 Q1：reasoning 是显示/诊断用的，**不是会话真相**，不为它改 SessionEvent。
    // 所以它只能活在这条可丢的临时通道上——页面的「思考中…」块靠它，历史里翻不到（这是决策，不是缺陷）。
    const root = await tempRoot()
    const h = await startServer(root, streamingLlm(['第一段'], '先想一下：用户要我说话。'))
    try {
      const a = await fetch(`${h.base}/live?session=think.jsonl`, { headers: { cookie: h.cookie } })
      const readA = readFrames(a, (t) => t.includes('"done":true'))
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '说一句', logFile: 'think.jsonl', stream: true }),
      })
      const textA = await readA
      expect(textA, '思维链要单独成帧（页面据此画「思考中…」块）').toContain('"reasoning":"先想一下：用户要我说话。"')
      expect(textA).toContain('"delta":"第一段"') // 正文照旧
      // 日志侧：**决策改判（2026-09-16）后思维链要落日志**——续跑时它是唯一能把 reasoning 带回去的地方
      // （这条从前断言的是「一个字节都不许有」，随契约一起翻了）
      const raw = await readFile(join(root, '.daluo', 'sessions', 'think.jsonl'), 'utf8')
      expect(raw).toContain('第一段')
      expect(raw, 'reasoning 落日志（续跑靠它）').toContain('先想一下')
      expect(raw).toContain('"type":"reasoning"')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 3：**日志没被弄脏**——跑完一轮后日志里不得出现 `assistant/delta`', async () => {
    const root = await tempRoot()
    const h = await startServer(root, streamingLlm(['甲', '乙']))
    try {
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '写点字', logFile: 'clean.jsonl', stream: true }),
      })
      const raw = await readFile(join(root, '.daluo', 'sessions', 'clean.jsonl'), 'utf8')
      expect(raw, '增量是渲染过程态，不进日志（用户拍板过的既决）').not.toContain('assistant/delta')
      // 阳性对照：同一条日志里**确实有**最终消息（证明不是「什么都没落」）
      expect(raw).toContain('message/assistant')
      expect(raw).toContain('甲乙')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 4+5：门与认证；**没有订阅者时主流程照常**（广播是旁路）', async () => {
    const root = await tempRoot()
    const h = await startServer(root, streamingLlm(['好']))
    try {
      expect((await fetch(`${h.base}/live?session=../evil.jsonl`, { headers: { cookie: h.cookie } })).status).toBe(400)
      expect((await fetch(`${h.base}/live?session=x.jsonl`)).status).toBe(401)
      expect((await fetch(`${h.base}/live`, { headers: { cookie: h.cookie } })).status).toBe(400)
      // 没有订阅者：照常跑完
      const run = await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '没人订阅也要跑完', logFile: 'nosub.jsonl', stream: true }),
      })
      expect(run.status).toBe(200)
      // 合法但没在跑的会话也能订阅（会话可能下一刻才开跑）
      const idle = await fetch(`${h.base}/live?session=nosub.jsonl`, { headers: { cookie: h.cookie } })
      expect(idle.status).toBe(200)
      await idle.body?.cancel()
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 6：呈现侧真接 `/live`，最终消息**替换**进行中气泡，done 收尾', async () => {
    const root = await tempRoot()
    const h = await startServer(root)
    try {
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      expect(js).toContain("new EventSource('/live?session='")
      expect(js, '页面显式要求流式（缺省不变）').toContain('stream: true')
      expect(js).toContain('function openLive')
      expect(js).toContain('function dropLive')
      expect(js).toContain('function closeLive')
      // 最终消息到达时先收气泡（**替换**语义，不是叠加）
      const dropAt = js.indexOf('dropLive() // **替换**')
      const renderAt = js.indexOf("var block = el('div', 'msg assistant')")
      expect(dropAt).toBeGreaterThan(0)
      expect(dropAt).toBeLessThan(renderAt)
      // done 帧的处理存在，且丢帧要如实提示
      expect(js).toContain('frame.done === true')
      expect(js).toContain('流式有丢帧')
      expect(() => new Function(js)).not.toThrow()
    } finally {
      await h.close()
    }
  })
})
