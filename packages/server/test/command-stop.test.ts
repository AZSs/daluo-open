import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { 命令流 } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 单独停某一条命令（`G2-44`，spec/command-stream.md）。
 *
 * 判据钉四句：①**过程帧真的到了页面那条通道**（`/live` 收到 `命令起`，带 toolCallId）；
 * ②`POST /command/stop` 停的是那一条（**不是**整个回合）——命令真的死了、这一轮还活着并给出结果；
 * ③工具如实说「被单独叫停」而**不是** `killed (timeout)`（模型据此的判断完全不同）；
 * ④停不掉的三档各说各的：`已结束` 409 / `没有这条` 404 / 缺参 400，认证面与 `/interrupt` 同档。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  命令流().reset()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 脚本化 LLM：第一次要一条 bash 命令，第二次给收尾文本。 */
function 脚本llm(命令: string): LlmClient {
  let i = 0
  const impl = (async () => {
    const 是工具 = i === 0
    i += 1
    const message = 是工具
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'b1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 命令 }) } }] }
      : { role: 'assistant', content: '好' }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 是工具 ? 'tool_calls' : 'stop', message }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

interface Handle { base: string; cookie: string; root: string; close: () => Promise<void> }
async function startServer(命令: string): Promise<Handle> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-cmdstop-')))
  dirs.push(dir)
  process.env.HOME = join(dir, 'home')
  process.env.USERPROFILE = join(dir, 'home')
  await mkdir(process.env.HOME, { recursive: true })
  const server = createDaluoServer({ llm: 脚本llm(命令), cwd: dir, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, root: dir, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

/** 读 SSE 到条件满足为止（**pending 跨轮复用**：超时只代表「这轮不再等」）。 */
async function readFrames(res: Response, until: (all: string) => boolean, timeoutMs = 20_000): Promise<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let all = ''
  const deadline = Date.now() + timeoutMs
  let pending: Promise<{ done: boolean; value?: Uint8Array }> | null = null
  while (Date.now() < deadline) {
    if (pending === null) pending = reader.read()
    const got = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), 200))])
    if (got === null) { if (until(all)) break; continue }
    pending = null
    if (got.done) break
    all += decoder.decode(got.value!, { stream: true })
    if (until(all)) break
  }
  return all
}

const post = (h: Handle, path: string, body: unknown): Promise<Response> =>
  fetch(`${h.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body) })

describe('单独停某一条命令（G2-44）', () => {
  it('★ 全链路：/live 收到 `命令起` → POST /command/stop 停掉它 → 这一轮**还活着**并如实说「被单独叫停」', async () => {
    const h = await startServer('sleep 30')
    try {
      const live = await fetch(`${h.base}/live?session=s-stop.jsonl`, { headers: { cookie: h.cookie } })
      expect(live.status).toBe(200)
      const 读 = readFrames(live, (t) => t.includes('"kind":"命令止"'))
      const chat = post(h, '/chat', { prompt: '跑一条长命令', logFile: 's-stop.jsonl' })
      // 等它真起来：`命令起` 帧里就带着要停的那个 id
      const 到起 = await readFrames(await fetch(`${h.base}/live?session=s-stop.jsonl`, { headers: { cookie: h.cookie } }), (t) => t.includes('"kind":"命令起"'))
      const id = /"toolCallId":"([^"]+)"/u.exec(到起)?.[1]
      expect(id, '过程帧带 toolCallId（页面据此知道说的是哪一条）').toBeTruthy()
      const 停的时刻 = Date.now()
      const 停 = await post(h, '/command/stop', { toolCallId: id, session: 's-stop.jsonl' })
      expect(停.status).toBe(200)
      expect(await 停.json()).toEqual({ ok: true, stopped: true, toolCallId: id })
      const chatRes = await chat
      expect(chatRes.status).toBe(200)
      expect(Date.now() - 停的时刻, '命令真被收掉了（没等满 30s）').toBeLessThan(20_000)
      const 帧文 = await 读
      expect(帧文, '页面看得到收场帧，且点名是「用户」停的').toContain('"停止":"用户"')
      const 日志 = await readFile(join(h.root, '.daluo', 'sessions', 's-stop.jsonl'), 'utf8')
      expect(日志, '结果如实说「被单独叫停」').toContain('被单独叫停')
      expect(日志, '**不许**再说成超时').not.toContain('killed (timeout)')
      // 已经收过场 ⇒ 再停一次是「已结束」（409），不是「没有这条」——两件事对使用者不一样
      expect((await post(h, '/command/stop', { toolCallId: id })).status).toBe(409)
    } finally { await h.close() }
  }, 90_000)

  it('★ 认证与参数面：没 cookie ⇒ 401；缺 toolCallId / 坏 session / 没见过的 id ⇒ 400/404', async () => {
    const h = await startServer('echo hi')
    try {
      expect((await fetch(`${h.base}/command/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401)
      expect((await post(h, '/command/stop', {})).status).toBe(400)
      expect((await post(h, '/command/stop', { toolCallId: 'x', session: '../etc/passwd' })).status).toBe(400)
      expect((await post(h, '/command/stop', { toolCallId: '从来没见过的id' })).status).toBe(404)
    } finally { await h.close() }
  }, 60_000)
})
