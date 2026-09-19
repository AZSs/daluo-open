// R14 活体验收（真服务 + 真模型）：run ↔ 业务实体关联。
// 用 Node fetch 而不是 curl —— 本机 Git Bash 的中文/反引号会被终端编码弄坏（会把"命令坏了"误当产品问题）。
const BASE = 'http://127.0.0.1:3131'
const TOKEN = process.argv[2]
if (!TOKEN) throw new Error('用法：node live.mjs <launch-token>')

const auth = await fetch(`${BASE}/auth`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ token: TOKEN }),
})
if (auth.status !== 200) throw new Error(`/auth ${auth.status}`)
const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]

const J = async (path, init = {}) => {
  // 注意：`...init` 必须放在 `headers` **之前**——否则 init.headers 会把带上 cookie 的那份整个盖掉（本脚本第一版就栽在这，回 401）
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { cookie, ...(init.headers ?? {}) } })
  let body
  try {
    body = await res.json()
  } catch {
    body = null
  }
  return { status: res.status, body }
}
const 聊天 = (payload) => J('/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
const 设标签 = (session, labels) => J('/sessions/labels', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session, labels }) })
const 行 = (ok, name, extra = '') => console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + extra : ''}`)
const 汇总 = []
const 记 = (ok, name, extra) => { 行(ok, name, extra); 汇总.push(ok) }

// ① 显式 meta：写得出、读得回、查得到
const r1 = await 聊天({ prompt: 'Reply with exactly: OK', meta: { record: 'ZHBD-0001', kind: 'fix' } })
记(r1.status === 200, 'POST /chat（带 meta）', `status=${r1.status} logFile=${r1.body?.logFile}`)
const 文件 = r1.body.logFile

const 全部 = await J('/runs')
const 我 = (全部.body.runs ?? []).find((r) => r.logFile.endsWith(文件))
记(JSON.stringify(我?.meta) === JSON.stringify({ record: 'ZHBD-0001', kind: 'fix' }), '/runs 里 run.meta 原样带出来', JSON.stringify(我?.meta))
const 单 = await J(`/runs/${我.id}`)
记(JSON.stringify(单.body.run.meta) === JSON.stringify({ record: 'ZHBD-0001', kind: 'fix' }), '/runs/:id 读得回', JSON.stringify(单.body.run.meta))

const q1 = await J('/runs?meta=record=ZHBD-0001')
记(q1.body.runs.length === 1, '?meta=record=ZHBD-0001 → 1 条')
const q2 = await J('/runs?meta=record=ZHBD-0001&meta=kind=fix')
记(q2.body.runs.length === 1, '两对全中 → 1 条')
const q3 = await J('/runs?meta=record=ZHBD-0001&meta=kind=nope')
记(q3.body.runs.length === 0, '有一对不中 → 0 条')
const q4 = await J('/runs?meta=record=NOPE')
记(q4.body.runs.length === 0, '反例（没这条记录）→ 0 条')

// ② 会话标签兜底快照
const 设 = await 设标签(文件, { record: 'ZHBD-0002' })
记(设.status === 200, 'POST /sessions/labels（给会话设标签）', `status=${设.status}`)
const r2 = await 聊天({ prompt: 'Reply with exactly: OK', logFile: 文件 })
记(r2.status === 200, 'POST /chat（沿用会话、不给 meta）', `status=${r2.status}`)
const 二run = (await J('/runs')).body.runs.find((r) => r.status !== undefined && JSON.stringify(r.meta) === JSON.stringify({ record: 'ZHBD-0002' }))
记(二run !== undefined, '缺省 ⇒ 快照会话标签', JSON.stringify(二run?.meta))
const 二查 = await J('/runs?meta=record=ZHBD-0002')
记(二查.body.runs.length === 1, '?meta=record=ZHBD-0002 → 1 条')

// ③ 显式 {} 不继承
const r3 = await 聊天({ prompt: 'Reply with exactly: OK', logFile: 文件, meta: {} })
const 三run = (await J('/runs')).body.runs.find((r) => r.logFile.endsWith(文件) && r.meta !== undefined && Object.keys(r.meta).length === 0)
记(r3.status === 200 && 三run !== undefined, 'meta:{} ⇒ 显式清空（不继承标签）')

// ④ 快照语义：改标签不回填已结束的 run
const 改 = await 设标签(文件, { record: 'ZHBD-0003' })
const 回填 = await J('/runs?meta=record=ZHBD-0003')
记(改.status === 200 && 回填.body.runs.length === 0, '跑完再改标签：已结束的 run **不**被回填为 ZHBD-0003')

// ⑤ 400 三条（不宽容）
const b1 = await J('/runs?meta=nope')
记(b1.status === 400, '?meta=nope（没等号）→ 400', String(b1.body?.error))
const b2 = await J('/runs?meta==1')
记(b2.status === 400, '?meta==1（键空）→ 400', String(b2.body?.error))
const b3 = await J('/runs?meta=a=1&meta=a=2')
记(b3.status === 400, '?meta=a=1&meta=a=2（同键两值）→ 400', String(b3.body?.error))

console.log(`\n${汇总.every(Boolean) ? '全部通过' : '有失败'}：${汇总.filter(Boolean).length}/${汇总.length}`)
process.exit(汇总.every(Boolean) ? 0 : 1)
