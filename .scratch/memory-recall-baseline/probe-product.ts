/**
 * 离线召回对账 · **产品实现口径**（第 3 刀落地后的复跑）。
 *
 * 与 `probe.ts`/`probe-embed.ts` 的区别：那两个是**量具**（自己复制打分/余弦逻辑，用于选型阶段的
 * 对照实验）；本探针走**真实现**——`MemoryLog.restore` → `attachSemanticRecall` → `prefetchRecall`
 * → `recallRanked`，一行打分逻辑都不复制。它回答的是「落地之后到底几条进注入面」，
 * 而不是「某种算法理论上能排第几」。
 *
 * 口径与基线一致：合并池（其余 15 条用例的事实当干扰项，同 key 自己的胜）、注入上限 5。
 * **不剥指令尾巴**：产品拿到的就是用户原文（`autoRecallQuery` 只做短句回溯，不删内容），
 * 剥不剥只作为敏感性检查（`--strip`）。
 *
 * 用法（只读用例、只调本机 ollama）：
 *   node .scratch/memory-recall-baseline/probe-product.ts
 *   node .scratch/memory-recall-baseline/probe-product.ts --strip
 *   DALUO_EMBED_MODEL=qwen3-embedding:4b node .scratch/memory-recall-baseline/probe-product.ts
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { MemoryLog, USER_ORIGIN } from '../../packages/memory/src/memory.ts'
import { createOllamaEmbedder } from '../../packages/memory/src/ollama-embedder.ts'
import { createSemanticRecall } from '../../packages/memory/src/semantic-recall.ts'

const 注入上限 = 5
const 模型 = process.env.DALUO_EMBED_MODEL ?? 'qwen3-embedding:8b'

interface 用例 {
  期望注入?: string
  提示?: string
  工作目录文件?: Record<string, string>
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

async function 等就绪(层: { status(): { ready: boolean; cooling: boolean; failures: number } }): Promise<void> {
  const 截止 = Date.now() + 60_000
  while (Date.now() < 截止) {
    const s = 层.status()
    if (s.ready) return
    if (s.cooling) throw new Error(`向量层不可用（failures=${s.failures}）——先确认 ollama 起来了、模型 ${模型} 在`)
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('等向量层就绪超时（60s）')
}

async function main(argv: readonly string[]): Promise<void> {
  const dir = resolve('eval/suites/memory')
  const 用例们 = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ 文件: f, 用例: JSON.parse(readFileSync(join(dir, f), 'utf8')) as 用例 }))
    .map((c) => ({ ...c, 事实: 取事实(c.用例) }))

  // 每个用例的池：别人的事实在前、自己的在后（同 key 后写胜 ⇒ 自己的内容为准）
  const 池们 = 用例们.map((自己) => {
    const m = new Map<string, string>()
    for (const c of 用例们) {
      if (c === 自己) continue
      for (const f of c.事实) m.set(f.key, f.content)
    }
    for (const f of 自己.事实) m.set(f.key, f.content)
    return [...m.entries()].map(([key, content]) => ({ key, content }))
  })

  const rows: { 文件: string; 期望: string; 排名: number | null; 档位: string }[] = []
  for (let i = 0; i < 用例们.length; i += 1) {
    const { 文件, 用例 } = 用例们[i]!
    const 期望 = 用例.期望注入 ?? ''
    const 原提示 = 用例.提示 ?? ''
    const 提示 = argv.includes('--strip') ? 原提示.replace(/[。，]?\s*直接回答[^。]*。?$/, '') : 原提示
    if (期望 === '' || 提示 === '') {
      rows.push({ 文件, 期望, 排名: null, 档位: '—' })
      continue
    }
    // 真实现：临时 memory.jsonl → restore → 挂语义层 → 预取 → 召回
    const 文件路 = join(mkdtempSync(join(tmpdir(), 'recall-product-')), 'memory.jsonl')
    writeFileSync(文件路, JSON.stringify({ $daluoFormat: 1 }) + '\n')
    const log = await MemoryLog.restore(文件路)
    for (const f of 池们[i]!) await log.remember({ key: f.key, content: f.content, origin: USER_ORIGIN })
    const 层 = createSemanticRecall({ embed: createOllamaEmbedder({ model: 模型 }) })
    log.attachSemanticRecall(层)
    log.prefetchRecall(提示)
    await 等就绪(层)
    const 前五 = log.recallRanked(提示).slice(0, 注入上限).map((f) => f.key)
    const idx = 前五.indexOf(期望)
    rows.push({ 文件, 期望, 排名: idx < 0 ? null : idx + 1, 档位: 前五.length === 0 ? '词法空' : '语义' })
  }

  const 中 = rows.filter((r) => r.排名 !== null).length
  console.log(`=== 产品实现口径（${模型}，注入上限 ${注入上限}${argv.includes('--strip') ? '，剥指令尾巴' : ''}）===`)
  console.log(`用例 ${rows.length} 条：进注入面 ${中}\n`)
  for (const r of rows) {
    const 排名 = r.排名 === null ? '  —  ' : String(r.排名).padStart(4)
    console.log(`${r.排名 !== null ? '✅' : '❌'} ${r.文件.padEnd(34)} 期望 ${r.期望.padEnd(30)} 排名 ${排名}`)
  }
}

await main(process.argv.slice(2))
