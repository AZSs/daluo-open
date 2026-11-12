/**
 * 离线召回对账（第 0 步基线，零成本）：拿 `eval/suites/memory/*.json` 的「用例 + 期望注入」
 * 跑**真实现**（`MemoryLog.restore` + `recallRanked`），量出「期望的那条排第几」。
 *
 * 为什么要有它：消融实验的「漏召回」判定要真跑模型（花钱），而召回**本身**是纯函数 ——
 * 用例已经声明了 `期望注入` 的 key，排名可以完全离线算。改 `recallRanked` 前后各跑一次，
 * 就知道那一刀有没有用、有没有把别的用例弄坏。
 *
 * **两种口径，缺一不可**：
 *   - 单例（`isolated`）：只装该用例自己的记忆。能测「有没有召回」，但池子常常只有 1 条 ——
 *     排名恒为 1，**零分辨力**（2026-11-12 第一版就踩了这个：12/16 看着漂亮，其实是 16 个 1 条池）。
 *   - 合并池（`pooled`）：把其余用例的事实全部装进来当干扰项（同 key 时自己的胜），
 *     这才测得「在噪声里排得进前 5 吗」。真实库有 122 条，这个口径更接近生产。
 *
 * 产品口径：注入上限 `autoRecall.limit` 缺省 **5**（`packages/core/src/agent/runner.ts`）；
 * `recallRanked(query)` 不传 memoryType/includeHistory/personaFilter = 与 runner `:1036` 同参。
 *
 * 说法：排名 1–5 = 会被注入；>5 = 召回到了但被 limit 截掉；不在列表里 = 零召回。
 *
 * 用法（只读用例、只写系统临时目录）：
 *   node .scratch/memory-recall-baseline/probe.ts
 *   node .scratch/memory-recall-baseline/probe.ts --json
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { MemoryLog } from '../../packages/memory/src/memory.ts'

/** 与 `runner.ts` 的 `autoRecall.limit` 缺省值一致。 */
const 注入上限 = 5
const 格式头 = '{"$daluoFormat":1}'

interface 用例 {
  name?: string
  工作目录文件?: Record<string, string>
  期望注入?: string
  提示?: string
}

type 事件行 = Record<string, unknown>

interface 结果 {
  文件: string
  期望: string
  排名: number | null
  池: number
  top: string[]
}

function 取事件(用例: 用例): 事件行[] {
  const 文本 = 用例.工作目录文件?.['.daluo/memory.jsonl']
  if (typeof 文本 !== 'string') return []
  const out: 事件行[] = []
  for (const raw of 文本.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('{"$daluoFormat"')) continue
    try {
      out.push(JSON.parse(line) as 事件行)
    } catch {
      // 末行半写：与日志恢复层同口径，跳过
    }
  }
  return out
}

/** 拼成合法 memory.jsonl（seq 重排为 1..n —— 合并后原 seq 会撞，撞了稳定序就不确定）。 */
function 拼日志(事件们: readonly 事件行[]): string {
  return `${格式头}\n${事件们.map((e, i) => JSON.stringify({ ...e, seq: i + 1 })).join('\n')}\n`
}

async function 测(文件: string, 用例: 用例, 日志文本: string): Promise<结果> {
  const 期望 = 用例.期望注入 ?? ''
  const 提示 = 用例.提示 ?? ''
  if (期望 === '' || 提示 === '') return { 文件, 期望, 排名: null, 池: 0, top: [] }
  const 临时 = join(mkdtempSync(join(tmpdir(), 'recall-bench-')), 'memory.jsonl')
  writeFileSync(临时, 日志文本)
  const log = await MemoryLog.restore(临时)
  const keys = log.recallRanked(提示).map((f) => f.key)
  const idx = keys.indexOf(期望)
  return { 文件, 期望, 排名: idx < 0 ? null : idx + 1, 池: keys.length, top: keys.slice(0, 注入上限) }
}

function 打印(标题: string, rows: readonly 结果[]): void {
  const 中 = rows.filter((r) => r.排名 !== null && r.排名 <= 注入上限).length
  const 截 = rows.filter((r) => r.排名 !== null && r.排名 > 注入上限).length
  const 零 = rows.filter((r) => r.排名 === null).length
  console.log(`\n=== ${标题}（注入上限 ${注入上限}）===`)
  console.log(`用例 ${rows.length} 条：进注入面 ${中} / 召回到但被截 ${截} / 零召回 ${零}\n`)
  for (const r of rows) {
    const 排名 = r.排名 === null ? '  —  ' : String(r.排名).padStart(4)
    const 标记 = r.排名 !== null && r.排名 <= 注入上限 ? '✅' : r.排名 === null ? '❌' : '⚠️ '
    console.log(`${标记} ${r.文件.padEnd(34)} 期望 ${r.期望.padEnd(30)} 排名 ${排名}  池 ${String(r.池).padStart(2)}`)
    if (!(r.排名 !== null && r.排名 <= 注入上限) && r.top.length > 0) console.log(`     top${注入上限}: ${r.top.join(', ')}`)
  }
}

async function main(argv: readonly string[]): Promise<void> {
  const dir = resolve('eval/suites/memory')
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  const 用例们 = files.map((f) => ({ 文件: f, 用例: JSON.parse(readFileSync(join(dir, f), 'utf8')) as 用例, 事件: [] as 事件行[] }))
  for (const c of 用例们) c.事件 = 取事件(c.用例)

  const 单例: 结果[] = []
  const 合并: 结果[] = []
  for (let i = 0; i < 用例们.length; i += 1) {
    const 自己 = 用例们[i]!
    // 单例：只有自己的记忆
    单例.push(await 测(自己.文件, 自己.用例, 拼日志(自己.事件)))
    // 合并池：别人的全部当前置干扰项，自己的放最后（同 key 后写胜 ⇒ 自己的内容为准）
    const 别人 = 用例们.filter((_, j) => j !== i).flatMap((c) => c.事件)
    合并.push(await 测(自己.文件, 自己.用例, 拼日志([...别人, ...自己.事件])))
  }

  if (argv.includes('--json')) {
    console.log(JSON.stringify({ isolated: 单例, pooled: 合并 }, null, 2))
    return
  }
  打印('单例（只有自己的记忆）', 单例)
  打印('合并池（其余 15 条当干扰项）', 合并)
}

await main(process.argv.slice(2))
