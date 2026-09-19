/**
 * R25 活体验收：在**真服务**上把标签走一遍，并确认它**不参与派生**。
 *
 * 验四件：①写标签 200；②`/sessions` 列表里读得到（`labelsOf` 独立投影那条路）；
 * ③`{}` 清空；④**两条只在标签上不同的会话，`/sessions` 里除标签外逐字相同**（不参与派生的外部证据）。
 *
 * 跑法：node .scratch/session-events/live-labels.mjs <launch-token>
 */
const token = process.argv[2]
if (!token) throw new Error('用法：node live-labels.mjs <launch-token>')
const B = 'http://127.0.0.1:3000'
const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }

const 取 = async (path, init = {}) => {
  const r = await fetch(`${B}${path}`, { headers: H, ...init })
  return { 码: r.status, 体: await r.json().catch(() => null) }
}
const 列会话 = async () => (await 取('/sessions')).体?.sessions ?? []
const 写标签 = (session, labels) => 取('/sessions/labels', { method: 'POST', body: JSON.stringify({ session, labels }) })

// ① 起两个会话（各跑一轮最短的对话），好比较"只在标签上不同"
const 起会话 = async (prompt) => {
  const r = await 取('/chat', { method: 'POST', body: JSON.stringify({ prompt, stream: false }) })
  if (r.码 !== 200) throw new Error(`/chat 失败：${r.码}`)
  return r.体.logFile
}
const 甲 = await 起会话('Reply with exactly: OK')
const 乙 = await 起会话('Reply with exactly: OK')
console.log(`[①起两个会话] ${甲} / ${乙}`)

// ② 写标签 + 读回来
const w1 = await 写标签(甲, { record: 'ZHBD-0001', batch: '2026-09-19' })
console.log(`[②写标签] ${w1.码} ${JSON.stringify(w1.体)}`)
const w2 = await 写标签(乙, { record: '另一个实体' })
console.log(`[②写标签] ${w2.码} ${JSON.stringify(w2.体)}`)
const 列表 = await 列会话()
const 甲行 = 列表.find((s) => s.name === 甲)
const 乙行 = 列表.find((s) => s.name === 乙)
console.log(`[②读回来] 甲.labels=${JSON.stringify(甲行?.labels)}  乙.labels=${JSON.stringify(乙行?.labels)}`)
if (JSON.stringify(甲行?.labels) !== JSON.stringify({ record: 'ZHBD-0001', batch: '2026-09-19' })) throw new Error('甲读回来的标签不对')

// ③ 不参与派生：两条只在标签上不同的会话，除 labels/name/lastActiveMs 外应逐字相同
const 剥 = (o) => {
  const { labels, name, lastActiveMs, ...rest } = o
  void labels, void name, void lastActiveMs
  return rest
}
console.log(`[③不参与派生] 甲(剥标签)=${JSON.stringify(剥(甲行))}`)
console.log(`[③不参与派生] 乙(剥标签)=${JSON.stringify(剥(乙行))}`)
if (JSON.stringify(剥(甲行)) !== JSON.stringify(剥(乙行))) throw new Error('除标签外竟然不同——说明标签以外的因素也在变，这条对照不成立')
if (JSON.stringify(甲行.labels) === JSON.stringify(乙行.labels)) throw new Error('两条标签竟然相同——对照不成立（上面那步等于没验）')

// ④ 清空（`{}` = 清空，不是"忽略"）
const w3 = await 写标签(乙, {})
const 清后 = (await 列会话()).find((s) => s.name === 乙)
console.log(`[④清空] ${w3.码} 乙.labels=${JSON.stringify(清后?.labels)}（期望 undefined：非空才写这个键）`)
if (清后?.labels !== undefined) throw new Error('清空没生效')

// ⑤ 上限与形状（两道门：HTTP 的 400 与 core 的 schema）
const 太多 = Object.fromEntries(Array.from({ length: 33 }, (_v, i) => [`k${i}`, 'v']))
console.log(`[⑤上限] 33 条 → ${(await 写标签(甲, 太多)).码}（期望 400）`)
console.log(`[⑤形状] labels 传数组 → ${(await 写标签(甲, [1, 2])).码}（期望 400）`)
console.log('[结论] 标签能写能读、可清空、有上限；两条只在标签上不同的会话其余状态逐字相同 ⇒ 不参与派生')
