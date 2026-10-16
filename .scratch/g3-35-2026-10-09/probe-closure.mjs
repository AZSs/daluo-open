// G3-35 勘察探针：沿 import 图算「真相路径」的传递闭包，看它是否触达派生索引。
// 一次性脚本（不入库）。用法：node .scratch/g3-35-2026-10-09/probe-closure.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, resolve, relative, join } from 'node:path'

const REPO = '/Users/zhangzhi/Documents/myproject/daluo'

// C5 点名的「真相路径」：fold / snapshot / compaction / 决策链
const 根 = [
  'packages/core/src/session/storage/jsonl.ts',
  'packages/core/src/session/storage/log-io.ts',
  'packages/core/src/session/storage/atomic-file.ts',
  'packages/core/src/session/event-log.ts',
  'packages/core/src/session/fold.ts',
  'packages/core/src/session/compaction.ts',
  'packages/core/src/session/recovery.ts',
  'packages/core/src/session/context-budget.ts',
  'packages/core/src/session/reclaim-gate.ts',
  // 决策链 + snapshot（C5 点名的另两处）
  'packages/core/src/agent/runner.ts',
  'packages/core/src/agent/policy.ts',
  'packages/core/src/agent/goal-mode.ts',
  'packages/core/src/agent/auto-plan.ts',
  'packages/core/src/workspace/snapshot.ts',
]

// 派生索引（可重建的检索投影）
const 派生 = [
  'packages/core/src/search/derived-index.ts',
  'packages/core/src/search/gram.ts',
  'packages/core/src/session/search-index.ts',
]

// 抓三类相对 import：带 from 的（值/类型）、副作用 `import './x.ts'`、动态 `import('./x.ts')`
function 解析(文件) {
  const 源 = readFileSync(resolve(REPO, 文件), 'utf8')
  const 出 = []
  for (const m of 源.matchAll(/(?:^|\n)[ \t]*(?:import|export)([^'"\n]*?)\bfrom\s*['"](\.[^'"]+)['"]/g)) {
    const 是类型 = /^\s*type\b/.test(m[1]) || /\btype\s*\{/.test(m[1])
    出.push({ 路: m[2], 类型: 是类型 })
  }
  for (const m of 源.matchAll(/(?:^|\n)[ \t]*import\s*['"](\.[^'"]+)['"]/g)) 出.push({ 路: m[1], 类型: false })
  for (const m of 源.matchAll(/\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g)) 出.push({ 路: m[1], 类型: false })
  return 出
}

const 规范化 = (从文件, 相对路) => {
  const 基 = dirname(从文件)
  let 全 = relative(REPO, resolve(REPO, 基, 相对路))
  if (!/\.(ts|tsx|json)$/.test(全)) 全 += '.ts'
  return 全
}

function 闭包(入口) {
  const 已 = new Set()
  const 边 = []
  const 栈 = [入口]
  while (栈.length) {
    const 当前 = 栈.pop()
    if (已.has(当前)) continue
    已.add(当前)
    let 项
    try {
      项 = 解析(当前)
    } catch {
      continue
    }
    for (const 一 of 项) {
      const 目标 = 规范化(当前, 一.路)
      if (!目标.startsWith('packages/')) continue
      边.push({ 从: 当前, 到: 目标, 类型: 一.类型 })
      if (!已.has(目标)) 栈.push(目标)
    }
  }
  return { 模块: 已, 边 }
}

const 全部 = new Set()
const 全部边 = []
for (const r of 根) {
  const { 模块, 边 } = 闭包(r)
  for (const m of 模块) 全部.add(m)
  for (const e of 边) 全部边.push(e)
  const 触 = [...模块].filter((m) => 派生.includes(m))
  console.log(`根 ${r}`)
  console.log(`  闭包 ${模块.size} 个模块；触达派生索引：${触.length ? 触.join(', ') : '无'}`)
  for (const t of 触) {
    for (const p of 全部边.filter((e) => e.到 === t)) {
      console.log(`    ${p.从} --(${p.类型 ? 'type' : '值'})--> ${p.到}`)
    }
  }
}

console.log('\n=== 汇总 ===')
console.log(`真相路径根 ${根.length} 个；合并传递闭包 ${全部.size} 个模块`)
const 总触 = [...全部].filter((m) => 派生.includes(m))
console.log(`闭包内派生索引模块：${总触.length ? 总触.join(', ') : '无（C5 在运行时成立）'}`)
const 边界 = 全部边.filter((e) => 派生.includes(e.到))
console.log(`指向派生索引的边：${边界.length ? 边界.map((e) => `${e.从}->${e.到}`).join(', ') : '无'}`)

console.log('\n=== 真相路径传递闭包全量（供 spec 引用）===')
for (const m of [...全部].sort()) console.log('  ' + m)

function 走(dir) {
  const 出 = []
  for (const 名 of readdirSync(resolve(REPO, dir))) {
    const 全 = join(dir, 名)
    if (statSync(resolve(REPO, 全)).isDirectory()) 出.push(...走(全))
    else if (全.endsWith('.ts')) 出.push(全)
  }
  return 出
}

console.log('\n=== 全仓 core 内谁 import 了派生索引 ===')
for (const f of 走('packages/core/src')) {
  if (派生.includes(f)) continue
  let 项 = []
  try {
    项 = 解析(f)
  } catch {
    continue
  }
  for (const 一 of 项) {
    const 目标 = 规范化(f, 一.路)
    if (派生.includes(目标)) console.log(`  ${f} --(${一.类型 ? 'type' : '值'})--> ${目标}`)
  }
}
