/**
 * R24 活体验收：真服务 + 真模型跑一轮，确认**工具装配新路径**（合并搬进 assembleDecisionContext、
 * 内置工具表经 `builtinTools` 必传）在真入口上跑得通，且那一轮在注册表里留下正确记录。
 *
 * 跑法：node .scratch/tool-registry/live-r24.mjs <launch-token>
 */
const token = process.argv[2]
if (!token) throw new Error('用法：node live-r24.mjs <launch-token>')
const B = 'http://127.0.0.1:3000'
const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }

const 取 = async (path, init = {}) => {
  const r = await fetch(`${B}${path}`, { headers: H, ...init })
  return { 码: r.status, 体: await r.json().catch(() => null) }
}

// ① 装配面：`/plugin-ui` 走的就是 decisionFor（R24 改了它的入参）
const ui = await 取('/plugin-ui')
console.log(`[①装配面] /plugin-ui → ${ui.码}（行数 ${Array.isArray(ui.体?.rows) ? ui.体.rows.length : '?'}）`)

// ② 真跑一轮（ASCII prompt：终端/JSON 编码不参与，免得把乱码当成产品问题）
const before = (await 取('/runs')).体?.runs?.length ?? 0
const chat = await 取('/chat', { method: 'POST', body: JSON.stringify({ prompt: 'Reply with exactly: OK', stream: false }) })
console.log(`[②跑一轮] /chat → ${chat.码} reply=${JSON.stringify(String(chat.体?.reply ?? '').slice(0, 60))} logFile=${chat.体?.logFile}`)
if (chat.码 !== 200 || String(chat.体?.reply ?? '').trim() === '') throw new Error('这一轮没跑通（reply 空或非 200）')

// ③ 那一轮在注册表里的终态
const after = await 取('/runs')
const runs = after.体?.runs ?? []
console.log(`[③注册表] 条数 ${before} → ${runs.length}；running=${after.体?.running}`)
for (const r of runs.slice(0, 3)) {
  console.log(`   ${r.id} ${r.status} principal=${r.principalId} ${r.endedAtMs ? '结束于 ' + new Date(r.endedAtMs).toISOString() : '(还在跑)'}`)
}
const 最新 = runs[0]
if (!最新 || 最新.status !== 'done') throw new Error(`最新那条不是 done：${JSON.stringify(最新)}`)
console.log('[④结论] 工具装配新路径在真入口上跑通；该轮以 done 收尾并留在注册表里')
