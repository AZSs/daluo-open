// R4 活体验收（真 HTTP 端口 + 真 fetch）：route-level 与 global 的上限真的生效。
// 用**嵌入方式**起服务（`DaluoServerOptions.maxBodyBytes` / `RouteDef.maxBodyBytes` 是装配接缝，
// CLI `serve` 不暴露它们——所以"活体"这一层就是嵌入方那条路）。
// 直接 import 源码 .ts（Node 原生直跑，本仓前提）；不经过 shell，避免编码问题。
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LlmClient } from '../../packages/core/src/index.ts'
import { createDaluoServer } from '../../packages/server/src/server.ts'

const dir = await mkdtemp(join(tmpdir(), 'daluo-r4-live-'))
const llm = new LlmClient({ baseUrl: 'http://127.0.0.1:15721/v1', apiKey: 'local', model: 'deepseek-flash' })

let 收到 = 0
const server = createDaluoServer({
  llm,
  cwd: dir,
  configHome: join(dir, 'cfg'),
  guardian: false,
  routes: [
    {
      method: 'POST',
      path: '/records/:id/upload',
      auth: 'any',
      maxBodyBytes: 5 * 1024 * 1024, // 清单 R4 的原话：「图片上传 5MB」
      run: async (request) => {
        收到 = (await request.arrayBuffer()).byteLength
        return new Response(JSON.stringify({ ok: true, bytes: 收到 }), { headers: { 'content-type': 'application/json' } })
      },
    },
  ],
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`
const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]

const 汇总 = []
const 记 = (ok, 名, 附 = '') => { console.log(`${ok ? '✓' : '✗'} ${名}${附 ? '  ' + 附 : ''}`); 汇总.push(ok) }

// ① 路由级放大：5 MiB 上限下，4 MiB 的"归档"真的到得了处理器
const 四兆 = 'z'.repeat(4 * 1024 * 1024)
const 上传 = await fetch(`${base}/records/42/upload?name=archive.zip`, { method: 'POST', headers: { cookie }, body: 四兆 })
const 上传体 = await 上传.json().catch(() => null)
记(上传.status === 200 && 上传体?.bytes === 4 * 1024 * 1024, '4 MiB 上传（路由级 5 MiB）真的到得了处理器', `status=${上传.status} bytes=${上传体?.bytes}`)

// ② 超了路由级上限（6 MiB > 5 MiB）⇒ 413，且码在词表里
const 六兆 = 'z'.repeat(6 * 1024 * 1024)
const 超 = await fetch(`${base}/records/42/upload`, { method: 'POST', headers: { cookie }, body: 六兆 })
const 超体 = await 超.json().catch(() => null)
记(超.status === 413 && 超体?.code === 'payload-too-large', '6 MiB 超了路由级上限 ⇒ 413', `code=${超体?.code} err=${超体?.error}`)

// ③ 基座自有路由**不受那条声明影响**：/chat 仍按 1 MiB 兜底掐
const 早退 = await fetch(`${base}/chat`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: 'x'.repeat(1024 * 1024 + 10) })
const 早体 = await 早退.json().catch(() => null)
记(早退.status === 413 && 早体?.error?.includes('1048576'), '/chat 仍在 1 MiB 兜底被掐（路由级声明不外溢）', `err=${早体?.error}`)

// ④ 小而合法的请求照常跑通（真模型一轮）
const 正常 = await fetch(`${base}/chat`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'Reply with exactly: OK' }) })
const 正常体 = await 正常.json().catch(() => null)
记(正常.status === 200 && typeof 正常体?.reply === 'string', '小请求照常（真模型一轮）', `reply=${JSON.stringify(正常体?.reply)}`)

// ⑤ 装配期 fail loud：坏值起不来
let 抛了 = false
try {
  createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, maxBodyBytes: 0 })
} catch (e) {
  抛了 = /正整数/.test(String(e?.message))
}
记(抛了, '全局坏值（0）在装配期抛（fail loud）')

await new Promise((r) => server.close(r))
await rm(dir, { recursive: true, force: true })
console.log(`\n${汇总.every(Boolean) ? '全部通过' : '有失败'}：${汇总.filter(Boolean).length}/${汇总.length}`)
process.exit(汇总.every(Boolean) ? 0 : 1)
