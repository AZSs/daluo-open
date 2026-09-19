/**
 * R10 活体验收（真服务 + 真模型）：走一遍需求原话那条路——
 * 「按钮触发后能查这条记录的任务在跑吗 / 能取消 / 刷新页面不丢」。
 *
 * 跑法：node .scratch/run-registry/live-runs.mjs '<token>'
 */
const token = process.argv[2]
if (!token) throw new Error('用法：node live-runs.mjs <launch-token>')
const B = 'http://127.0.0.1:3000'
const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }

const 取 = async (path, init = {}) => {
  const r = await fetch(`${B}${path}`, { headers: H, ...init })
  return { 码: r.status, 体: await r.json().catch(() => null) }
}
const 睡 = (ms) => new Promise((r) => setTimeout(r, ms))

// ① 起一个真 run（**不 await**：它要在跑）
const 跑着 = fetch(`${B}/chat`, {
  method: 'POST',
  headers: H,
  body: JSON.stringify({ prompt: '从 1 数到 200，每行一个数字。', stream: false }),
}).catch((e) => ({ error: String(e) }))

// ② 查"在跑吗"（每一次都是**独立的 GET**——刷新页面拿到的是同一份事实）
let run
for (let i = 0; i < 100; i += 1) {
  const { 体 } = await 取('/runs?status=running')
  if (体 && 体.runs && 体.runs.length > 0) {
    run = 体.runs[0]
    break
  }
  await 睡(50)
}
if (!run) throw new Error('100 次轮询内没等到 running 的 run')
console.log(`[①在跑] id=${run.id} 会话=${run.sessionId} 状态=${run.status} 谁启的=${run.principalId} 起于=${new Date(run.startedAtMs).toISOString()}`)

const 单查 = await 取(`/runs/${run.id}`)
console.log(`[②单查] ${单查.码} ${JSON.stringify(单查.体.run)}`)
const 我的 = await 取('/runs?mine=1')
console.log(`[②我启的] 条数=${我的.体.runs.length}`)
const 该会话 = await 取(`/runs?session=${encodeURIComponent(run.sessionId)}`)
console.log(`[②按会话] 条数=${该会话.体.runs.length}`)

// ③ 取消（页面上"停止"按钮的等价路径）
const 取消 = await 取(`/runs/${run.id}/cancel`, { method: 'POST' })
console.log(`[③取消] ${取消.码} cancelled=${取消.体.cancelled}`)
const 再取消 = await 取(`/runs/${run.id}/cancel`, { method: 'POST' })
console.log(`[③再取消] cancelled=${再取消.体.cancelled}（幂等：这次没做新事）`)

// ④ 等收尾，再看终态（**不是 failed**）
await 跑着
let 终态
for (let i = 0; i < 100; i += 1) {
  const { 体 } = await 取(`/runs/${run.id}`)
  终态 = 体.run
  if (终态.status !== 'running') break
  await 睡(50)
}
console.log(`[④终态] 状态=${终态.status} 结束于=${new Date(终态.endedAtMs).toISOString()} error=${终态.error ?? '(无)'}`)
const 跑完 = await 取('/runs?status=running')
console.log(`[④在跑的条数] ${跑完.体.running}（该是 0）`)
const 全部 = await 取('/runs')
console.log(`[④历史仍在] 条数=${全部.体.runs.length}（跑完不下架——"刷新页面不丢"靠它）`)
