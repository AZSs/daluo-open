/**
 * 离线召回对账 · **向量口径**（第 3 刀的前置验证）：本地 ollama 的 embedding 模型把
 * 「用例提示」与「记忆正文」都 embed 成向量，按 cosine 排名，与词法口径同表对比。
 *
 * **为什么先验再做**：04/05/06/15 四条用例词面完全不重叠（池=0，任何词法乘子都无用）。
 * 向量能不能捞到它们是**可离线测**的 —— 捞不到就别改代码，改用例或换思路。
 *
 * 口径与 `probe.ts` 的合并池一致：其余 15 条用例的事实全装进来当干扰项（同 key 时自己的胜），
 * 注入上限 5（`runner.autoRecall.limit` 缺省值）。
 *
 * 用法（只读用例、只调本机 ollama）：
 *   node .scratch/memory-recall-baseline/probe-embed.ts
 *   node .scratch/memory-recall-baseline/probe-embed.ts --json
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const 注入上限 = 5
const 模型 = process.env.EMBED_MODEL ?? 'qwen3-embedding:8b'
const 端点 = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'

interface 用例 {
  name?: string
  工作目录文件?: Record<string, string>
  期望注入?: string
  提示?: string
}

type 事件行 = Record<string, unknown>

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
  const j = (await r.json()) as { embeddings: number[][] }
  return j.embeddings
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

interface 结果 {
  文件: string
  期望: string
  向量排名: number | null
  池: number
  期望相似度: number
  首位: string
  首位相似度: number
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

  // 每个用例的池：别人的事实在前、自己的在后（同 key 后写胜 ⇒ 自己的内容为准）
  const 池们 = 用例们.map((自己, i) => {
    const m = new Map<string, string>()
    for (const c of 用例们) {
      if (c === 自己) continue
      for (const f of c.事实) m.set(f.key, f.content)
    }
    for (const f of 自己.事实) m.set(f.key, f.content)
    return [...m.entries()].map(([key, content]) => ({ key, content }))
  })

  // 一次性 embed：所有事实正文 + 所有 query（去重后批量，减少往返）
  const 剥 = (s: string): string => s.replace(/[。，]?\s*直接回答[^。]*。?$/, '')
  const 待嵌 = new Set<string>()
  for (const 池 of 池们) for (const f of 池) 待嵌.add(f.content)
  for (const c of 用例们) {
    if (typeof c.用例.提示 !== 'string') continue
    待嵌.add(c.用例.提示)
    待嵌.add(剥(c.用例.提示))
  }
  const 文本表 = [...待嵌]
  const 向量表 = new Map<string, number[]>()
  const 批 = 16
  for (let i = 0; i < 文本表.length; i += 批) {
    const 片 = 文本表.slice(i, i + 批)
    const vs = await embed(片)
    片.forEach((t, j) => 向量表.set(t, vs[j]!))
  }

  const rows: 结果[] = []
  for (let i = 0; i < 用例们.length; i += 1) {
    const { 文件, 用例 } = 用例们[i]!
    const 期望 = 用例.期望注入 ?? ''
    // `--strip`：剥掉消融用例尾部那句「直接回答，不要读任何文件、不要用任何工具」——
    // 它是指令不是内容，但会稀释 query 的语义（真实提问不带这种尾巴，所以只作敏感性检查）
    const 提示 = argv.includes('--strip') ? (用例.提示 ?? '').replace(/[。，]?\s*直接回答[^。]*。?$/, '') : (用例.提示 ?? '')
    const 池 = 池们[i]!
    if (期望 === '' || 提示 === '') {
      rows.push({ 文件, 期望, 向量排名: null, 池: 0, 期望相似度: 0, 首位: '—', 首位相似度: 0 })
      continue
    }
    const q = 向量表.get(提示)!
    const 打分 = 池
      .map((f) => ({ key: f.key, score: 余弦(q, 向量表.get(f.content)!) }))
      .sort((a, b) => b.score - a.score)
    const idx = 打分.findIndex((s) => s.key === 期望)
    const 首位 = 打分[0]
    rows.push({
      文件,
      期望,
      向量排名: idx < 0 ? null : idx + 1,
      池: 打分.length,
      期望相似度: idx < 0 ? 0 : 打分[idx]!.score,
      首位: 首位?.key ?? '—',
      首位相似度: 首位?.score ?? 0,
    })
  }

  if (argv.includes('--json')) {
    console.log(JSON.stringify({ 模型, rows }, null, 2))
    return
  }

  const 中 = rows.filter((r) => r.向量排名 !== null && r.向量排名 <= 注入上限).length
  const 截 = rows.filter((r) => r.向量排名 !== null && r.向量排名 > 注入上限).length
  const 零 = rows.filter((r) => r.向量排名 === null).length
  console.log(`=== 向量口径（${模型} @ ${端点}，注入上限 ${注入上限}）===`)
  console.log(`用例 ${rows.length} 条：进注入面 ${中} / 召回到但被截 ${截} / 零召回 ${零}\n`)
  for (const r of rows) {
    const 排名 = r.向量排名 === null ? '  —  ' : String(r.向量排名).padStart(4)
    const 标记 = r.向量排名 !== null && r.向量排名 <= 注入上限 ? '✅' : r.向量排名 === null ? '❌' : '⚠️ '
    console.log(
      `${标记} ${r.文件.padEnd(34)} 期望 ${r.期望.padEnd(30)} 排名 ${排名}  池 ${String(r.池).padStart(2)}`
      + `  相似度 ${r.期望相似度.toFixed(3)}（首位 ${r.首位}=${r.首位相似度.toFixed(3)}）`,
    )
  }
}

await main(process.argv.slice(2))
