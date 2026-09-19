// R3 活体验收（真服务 + 真 HTTP）：**每个** 4xx/5xx 响应都带 `code`，且在词表里；
// 405 的码与状态码一致；413 走的是适配器那条路。
// 用 Node fetch（不走 shell 编码）。
const BASE = 'http://127.0.0.1:3132'
const TOKEN = process.argv[2]
const 词表 = [
  'bad-request', 'unauthorized', 'forbidden', 'not-found', 'method-not-allowed', 'conflict',
  'payload-too-large', 'unsupported-media-type', 'internal', 'not-implemented',
  'busy', 'disabled', 'unsupported', 'unknown-command', 'unknown-app', 'outside-workspace',
  'not-directory', 'not-regular-file', 'not-text', 'no-screen', 'launch-failed',
]

const auth = await fetch(`${BASE}/auth`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) })
const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]
const 汇总 = []
const 探 = async (名, 期望, path, init = {}, 带cookie = true) => {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { ...(带cookie ? { cookie } : {}), ...(init.headers ?? {}) } })
  let body = null
  try { body = await res.json() } catch { /* 非 JSON */ }
  const 码 = body?.code
  const ok = res.status === 期望 && 词表.includes(码)
  console.log(`${ok ? '✓' : '✗'} ${名}  status=${res.status}（期望 ${期望}） code=${JSON.stringify(码)}  ${ok ? '' : '体=' + JSON.stringify(body)?.slice(0, 120)}`)
  汇总.push(ok)
}
await 探('无凭证', 401, '/sessions', {}, false)
await 探('未知路径', 404, '/definitely-not-here')
await 探('未知 run', 404, '/runs/run-nope')
await 探('body 非 JSON', 400, '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json' })
await 探('缺 prompt', 400, '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
await 探('meta 值非字符串', 400, '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'x', meta: { a: 1 } }) })
await 探('status 非法', 400, '/runs?status=bogus')
await 探('meta 没等号', 400, '/runs?meta=nope')
await 探('405 方法不对', 405, '/provider/test')

// 413：2 MiB 的体（缺省上限 1 MiB）——这条在适配器里就回了，形状必须同源
const 大 = await fetch(`${BASE}/chat`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: 'x'.repeat(2 * 1024 * 1024) })
const 大体 = await 大.json().catch(() => null)
const 大ok = 大.status === 413 && 词表.includes(大体?.code)
console.log(`${大ok ? '✓' : '✗'} 413 体超限（2 MiB，走适配器）  status=${大.status} code=${JSON.stringify(大体?.code)}`)
汇总.push(大ok)

// 405 的码必须与状态码一致（R3 破坏性变更第 3 条）
const 四零五 = await fetch(`${BASE}/provider/test`, { headers: { cookie } })
const 四零五体 = await 四零五.json().catch(() => null)
const 一致 = 四零五体?.code === 'method-not-allowed'
console.log(`${一致 ? '✓' : '✗'} 405 的码与状态码一致  code=${JSON.stringify(四零五体?.code)}`)
汇总.push(一致)

// 成功响应**不带** code（决策 6）
const 正 = await fetch(`${BASE}/sessions`, { headers: { cookie } })
const 正体 = await 正.json().catch(() => null)
const 无码 = 正.status === 200 && 正体?.code === undefined
console.log(`${无码 ? '✓' : '✗'} 200 不带 code（决策 6）  code=${JSON.stringify(正体?.code)}`)
汇总.push(无码)

console.log(`\n${汇总.every(Boolean) ? '全部通过' : '有失败'}：${汇总.filter(Boolean).length}/${汇总.length}`)
process.exit(汇总.every(Boolean) ? 0 : 1)
