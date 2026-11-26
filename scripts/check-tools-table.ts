/**
 * **工具表与装配集合一致性闸**（`P2`，spec/tools.md「工具清单」）：`spec/tools.md` 的表必须与
 * `assembleTools` 在最小配置下**实际注册**的集合逐行一致（名字 + readOnly）。
 *
 * 为什么：工具面是本仓"能力"的第一入口，spec 表一漂就没人能回答「我们到底有哪些工具」。
 * 这类漂移没有编译期信号（表是 Markdown），只能靠结构闸——`P2` 的可验证判据就是这一条。
 *
 * 口径：最小配置 = 不注入 LSP、`enableMcp:false`、`enableSessionIndex:false`（外部能力不参与比对，
 * 否则同一张表会因 env 不同而"时绿时红"）。runner 运行时另装的工具不在本表（见 spec 口径段）。
 *
 * 退出码：0 一致 / 1 有差异（多一个/少一个/readOnly 不符）/ 2 闸自身失效（表读不出、行数低于下限、
 * 装配抛错）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { assembleTools } from '../packages/core/src/agent/assembly.ts'

const 仓根 = process.cwd()
const 规格文件 = join(仓根, 'spec', 'tools.md')
/** 表行数下限（空表上的"一致"不是检查通过）。 */
export const MIN_工具行 = 10

export interface 表行 {
  name: string
  readOnly: boolean
  /** 原始 readOnly 单元格（报错时原样展示）。 */
  原文: string
}

/** 从 spec/tools.md 里抠出「工具清单」表格行（只认 `## 工具清单` 到下一个 `## ` 之间）。 */
export function 解析工具表(md: string): 表行[] {
  const 起 = /^## 工具清单[^\n]*$/m.exec(md)
  if (起 === null) throw new Error('spec/tools.md 里找不到「## 工具清单」段')
  const 正文起 = 起.index + 起[0].length
  const 下一个标题 = /^## /m.exec(md.slice(正文起))
  const 段 = md.slice(正文起, 下一个标题 === null ? md.length : 正文起 + 下一个标题.index)
  const 段落 = 段
  const 行s: 表行[] = []
  for (const 行 of 段落.split('\n')) {
    const m = /^\|\s*`?([A-Za-z_][A-Za-z0-9_]*)`?\s*\|\s*([^|]*?)\s*\|/.exec(行.trim())
    if (m === null) continue
    const 原文 = m[2]!.trim()
    if (原文 === 'readOnly') continue // 表头
    if (原文 !== 'true' && 原文 !== 'false') throw new Error(`工具表 readOnly 只能是 true/false（${m[1]} 写的是「${原文}」）`)
    行s.push({ name: m[1]!, readOnly: 原文 === 'true', 原文 })
  }
  return 行s
}

async function main(): Promise<void> {
  let 行s: 表行[]
  try {
    行s = 解析工具表(readFileSync(规格文件, 'utf8'))
  } catch (error) {
    console.error(`✗ check:tools-table 失效：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (行s.length < MIN_工具行) {
    console.error(`✗ check:tools-table 失效：工具表只有 ${行s.length} 行（下限 ${MIN_工具行}）——空表上的一致不是检查通过`)
    process.exit(2)
  }
  let 实际
  try {
     /**
     * **钉死平台**（`T-03` 第二轮审查 P1）：工具面里「有没有 `powershell`」取决于宿主平台，
     * 而这张表是**跨平台同一份**。不钉的话，Windows 开发者的 pre-commit 会恒红。
     * 钉 linux 也顺便说明「条件注册的工具（`powershell` / `web_search`）不进表」这条口径。
     */
    实际 = await assembleTools({ cwd: 仓根, env: {}, platform: 'linux', enableMcp: false, enableSessionIndex: false })
  } catch (error) {
    console.error(`✗ check:tools-table 失效：assembleTools 抛错——${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const 问题: string[] = []
  const 实map = new Map(实际.tools.map((t) => [t.name, t.readOnly]))
  const 表map = new Map(行s.map((r) => [r.name, r.readOnly]))
  for (const [名, ro] of 表map) {
    const 实 = 实map.get(名)
    if (实 === undefined) 问题.push(`表里有、装配没有：${名}（删掉表行，或真的注册它）`)
    else if (实 !== ro) 问题.push(`readOnly 不符：${名} 表=${ro} 实际=${实}`)
  }
  for (const [名] of 实map) if (!表map.has(名)) 问题.push(`装配有、表里没有：${名}（同 commit 补表行）`)
  await 实际.close()
  if (问题.length > 0) {
    console.error(`✗ 工具表与 assembleTools 不一致（${问题.length} 处）：`)
    for (const p of 问题) console.error(`  ${p}`)
    process.exit(1)
  }
  console.log(`✓ 工具表闸通过：${行s.length} 个工具与 assembleTools 最小配置的实际注册集合逐行一致（name + readOnly）`)
}

if (process.argv[1] !== undefined) await main()
