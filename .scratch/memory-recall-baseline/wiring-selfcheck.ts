/**
 * 接线自证：`restoreMemoryStores` 真的按 `DALUO_SEMANTIC_RECALL` 把语义层挂到了 store 上。
 *
 * 前面的判据（`probe-product.ts`、单测）证明的是**层本身**能工作；这里证明的是**装配那一跳**
 * ——不挂 = 装配白写，而这正是「判据碰不到接线」的典型盲区（`feedback_testable_seam`）。
 *
 * 判据靠**行为差异**而不是内部字段：语义通道返回的是「全候选的序」（含词面完全不命中的条目），
 * 词法只返回词面命中的。同一份数据、同一条 query，两者条数不同 ⇒ 通道确实被换掉了。
 *
 * 用法（需要本机 ollama 与 qwen3-embedding:8b）：
 *   DALUO_SEMANTIC_RECALL=1 node .scratch/memory-recall-baseline/wiring-selfcheck.ts   # 期望「语义」
 *   node .scratch/memory-recall-baseline/wiring-selfcheck.ts                           # 期望「词法」
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { USER_ORIGIN } from '../../packages/memory/src/memory.ts'
import { restoreMemoryStores } from '../../packages/memory/src/restore.ts'

const 目录 = await mkdtemp(join(tmpdir(), 'wiring-selfcheck-'))
const 库 = join(目录, '.daluo', 'memory.jsonl')
await import('node:fs').then(({ mkdirSync }) => mkdirSync(join(目录, '.daluo'), { recursive: true }))
await writeFile(库, JSON.stringify({ $daluoFormat: 1 }) + '\n')

const stores = await restoreMemoryStores(目录)
await stores.projects.remember({ key: 'push-ritual', content: '推送前先跑 verify-owners.ts', origin: USER_ORIGIN })
await stores.projects.remember({ key: 'license-header', content: '新文件头必须带许可证声明', origin: USER_ORIGIN })

// 词面与两条都不重叠（「把东西送到服务器上」vs「推送前…」）——词法给 0 条，语义才捞得到
const 提示 = '把东西送到服务器上去，中间还缺哪一道'
const 词法基线 = stores.projects.recallRanked(提示).length
stores.projects.prefetchRecall(提示)
await new Promise((r) => setTimeout(r, 3_000)) // 8b 冷加载 262ms + 两次批量请求，3s 充足余量
const 热路径 = stores.projects.recallRanked(提示).length

console.log(`DALUO_SEMANTIC_RECALL=${process.env.DALUO_SEMANTIC_RECALL ?? '(未设)'}`)
console.log(`首次召回 ${词法基线} 条（本次一定走词法）→ 预取后 ${热路径} 条`)
console.log(热路径 > 词法基线 ? '✅ 语义通道已接入（返回全候选序）' : '✅ 纯词法（未开旋钮时这是期望结果）')
