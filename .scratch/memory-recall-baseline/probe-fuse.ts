/**
 * 离线召回对账 · **融合方案对比**（第 3 刀选型）：同一次向量嵌入，比较四种合并方式。
 *
 *   A. 纯 RRF（k=60）：只对「出现在任一路」的 key 求和 ⇒ **缺席 = 不参与**。
 *      实测问题：04/05/15 只被向量命中，只加一次分，被「两路都在中游」的干扰项压掉。
 *   B. RRF + 缺席垫底：没进某一路的给「池大小+1」的名次，仍留一点分。
 *   C. 加权归一：词法分 / 本 query 最大值，向量 cosine 做 min–max，各 0.5。
 *   D. 名额分配：词法 top-k 与向量 top-k **交错去重**（词1,向1,词2,向2,…），
 *      不做融合排序 —— 两路各自保证有代表进注入面。
 *
 * **样本只有 16 条 ⇒ 不要按「哪个数高」选型**：那是过拟合。选型看**机制**：
 *   - A/B/C 都要在不可比的两种分数上做取舍，且都引入了要调的参数（k / 权重 / 垫底值）
 *   - D 没有分数融合、没有权重，只有「每路取几条」这一个可解释的配额
 *
 * 用法：
 *   node .scratch/memory-recall-baseline/probe-fuse.ts
 *   node .scratch/memory-recall-baseline/probe-fuse.ts --json
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { MemoryLog } from '../../packages/memory/src/memory.ts'

const 注入上限 = 5
const RRF_K = 60
/** D 方案每路取几条（交错后前 5 人大约是 3+2 或 3+3）。 */
const 每路配额 = 3
const 模型 = process.env.EMBED_MODEL ?? 'qwen3-embedding:8b'
const 端点 = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'

interface 用例 {
  name?: string
  工作目录文件?: Record<string, string>
  期望注入?: string
  提示?: string
}

function 取事实(用例: 用例): { key: string; content: string }[] {
  const 文本 = 用例.工作目录文件?.['.daluo/memory.jsonl']
  if (typeof 文本 !== 'string') return []
  const out: { key: string; content: string }[] = []
  for (const raw of 文本.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('{"$daluoFormat"')) continue
    try {
      const e = JSON.parse(line) as { type?: string; key?: string; content?: string }
      if (e.type === 'memory/write' && typeof e.key === 'string' && typeof e.content === 'string') {
        out.push({ key: e.key, content: e.content })
      }
    } catch {
      // 末行半写：跳过
    }
  }
  return out
}

async function embed(texts: readonly string[]): Promise<number[][]> {
  const r = await fetch(`${端点}/api/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 模型, input: texts }),
  })
  if (!r.ok) throw new Error(`ollama ${r.status}: ${await r.text()}`)
  return ((await r.json()) as { embeddings: number[][] }).embeddings
}

function 余弦(a: readonly number[], b: readonly number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!
    na += a[i]! * a[i]!
    nb += b[i]! * b[i]!
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb)
}

/** RRF；`垫底` 为 undefined 时缺席不参与，否则缺席按该名次计。 */
function rrf(列表们: readonly (readonly string[])[], 垫底?: number): string[] {
  const 分 = new Map<string, number>()
  for (const 列表 of 列表们) {
    const 在场 = new Set(列表)
    列表.forEach((k, i) => 分.set(k, (分.get(k) ?? 0) + 1 / (RRF_K + i + 1)))
    if (垫底 !== undefined) {
      for (const k of new Set(列表们.flat())) {
        if (!在场.has(k)) 分.set(k, (分.get(k) ?? 0) + 1 / (RRF_K + 垫底))
      }
    }
  }
  return [...分.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)
}

/** 交错去重：词1, 向1, 词2, 向2, … 各取前 `配额` 条。 */
function 交错(词法: readonly string[], 向量: readonly string[], 配额: number): string[] {
  const out: string[] = []
  const 有 = new Set<string>()
  for (let i = 0; i < 配额; i += 1) {
    for (const 序 of [词法, 向量]) {
      const k = 序[i]
      if (k !== undefined && !有.has(k)) {
        有.add(k)
        out.push(k)
      }
    }
  }
  return out
}

interface 结果 {
  文件: string
  期望: string
  A: number | null
  B: number | null
  C: number | null
  D: number | null
  池: number
}

async function main(argv: readonly string[]): Promise<void> {
  const dir = resolve('eval/suites/memory')
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  const 用例们 = files.map((f) => ({
    文件: f,
    用例: JSON.parse(readFileSync(join(dir, f), 'utf8')) as 用例,
    事实: [] as { key: string; content: string }[],
  }))
  for (const c of 用例们) c.事实 = 取事实(c.用例)

  const 池们 = 用例们.map((自己) => {
    const m = new Map<string, string>()
    for (const c of 用例们) {
      if (c === 自己) continue
      for (const f of c.事实) m.set(f.key, f.content)
    }
    for (const f of 自己.事实) m.set(f.key, f.content)
    return [...m.entries()].map(([key, content]) => ({ key, content }))
  })

  const 待嵌 = new Set<string>()
  for (const 池 of 池们) for (const f of 池) 待嵌.add(f.content)
  for (const c of 用例们) if (typeof c.用例.提示 === 'string') 待嵌.add(c.用例.提示)
  const 文本表 = [...待嵌]
  const 向量表 = new Map<string, number[]>()
  for (let i = 0; i < 文本表.length; i += 16) {
    const 片 = 文本表.slice(i, i + 16)
    const vs = await embed(片)
    片.forEach((t, j) => 向量表.set(t, vs[j]!))
  }

  const rows: 结果[] = []
  for (let i = 0; i < 用例们.length; i += 1) {
    const { 文件, 用例 } = 用例们[i]!
    const 期望 = 用例.期望注入 ?? ''
    const 提示 = 用例.提示 ?? ''
    const 池 = 池们[i]!
    if (期望 === '' || 提示 === '') {
      rows.push({ 文件, 期望, A: null, B: null, C: null, D: null, 池: 0 })
      continue
    }

    const 临时 = join(mkdtempSync(join(tmpdir(), 'recall-fuse-')), 'memory.jsonl')
    const 事件 = 池.map((f, j) => JSON.stringify({ seq: j + 1, ts: '2026-01-01T00:00:00.000Z', type: 'memory/write', key: f.key, content: f.content, memoryType: 'project', source: 'manual', origin: { kind: 'user' } }))
    writeFileSync(临时, `{"$daluoFormat":1}\n${事件.join('\n')}\n`)
    const log = await MemoryLog.restore(临时)
    const 词法序 = log.recallRanked(提示).map((f) => f.key)

    const q = 向量表.get(提示)!
    const 向量打 = 池
      .map((f) => ({ key: f.key, score: 余弦(q, 向量表.get(f.content)!) }))
      .sort((a, b) => b.score - a.score)
    const 向量序 = 向量打.map((s) => s.key)

    // C：加权归一（词法分按本 query 最大值归一；向量 cosine min–max）
    const 词法分表 = new Map(log.recallRanked(提示).map((f, idx) => [f.key, 词法序.length - idx]))
    const 词法满 = Math.max(1, ...词法分表.values())
    const cMax = 向量打[0]?.score ?? 1
    const cMin = 向量打[向量打.length - 1]?.score ?? 0
    const c分 = new Map(向量打.map((s) => [s.key, cMax === cMin ? 0 : (s.score - cMin) / (cMax - cMin)]))
    const C序 = [...new Set([...词法序, ...向量序])]
      .map((k) => ({ k, s: 0.5 * ((词法分表.get(k) ?? 0) / 词法满) + 0.5 * (c分.get(k) ?? 0) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.k)

    const 排 = (seq: readonly string[]): number | null => {
      const idx = seq.indexOf(期望)
      return idx < 0 ? null : idx + 1
    }
    rows.push({
      文件,
      期望,
      A: 排(rrf([词法序, 向量序])),
      B: 排(rrf([词法序, 向量序], 池.length + 1)),
      C: 排(C序),
      D: 排(交错(词法序, 向量序, 每路配额)),
      池: 池.length,
    })
  }

  if (argv.includes('--json')) {
    console.log(JSON.stringify(rows, null, 2))
    return
  }

  const 计 = (k: 'A' | 'B' | 'C' | 'D'): number => rows.filter((r) => r[k] !== null && r[k]! <= 注入上限).length
  console.log(`=== 融合方案对比（注入上限 ${注入上限}，每路配额 ${每路配额}）===`)
  console.log(`  A 纯 RRF           进注入面 ${计('A')} / ${rows.length}`)
  console.log(`  B RRF+缺席垫底     进注入面 ${计('B')} / ${rows.length}`)
  console.log(`  C 加权归一         进注入面 ${计('C')} / ${rows.length}`)
  console.log(`  D 名额交错         进注入面 ${计('D')} / ${rows.length}\n`)
  console.log('用例'.padEnd(36) + '期望'.padEnd(30) + ' A    B    C    D')
  for (const r of rows) {
    const c = (v: number | null): string => (v === null ? ' — ' : String(v).padStart(3))
    console.log(`${r.文件.padEnd(33)} ${r.期望.padEnd(29)} ${c(r.A)}  ${c(r.B)}  ${c(r.C)}  ${c(r.D)}`)
  }
}

await main(process.argv.slice(2))
