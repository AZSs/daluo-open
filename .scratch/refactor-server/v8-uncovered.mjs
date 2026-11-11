/**
 * 把 `NODE_V8_COVERAGE` 目录里的 V8 覆盖转成「某个源文件哪些行**一行都没执行过**」。
 *
 * 为什么用它：拆分前要回答「这块搬走了，如果搬错，有没有判据会红」。行覆盖率是**机械**答案
 * （不是靠 grep 猜测试有没有断言），且 V8 覆盖是 Node 内置的，不装任何依赖。
 *
 * 用法：node v8-uncovered.mjs <coverage目录> <源文件绝对路径> [--json]
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const [, , covDir, target, ...flags] = process.argv
if (covDir === undefined || target === undefined) {
  console.error('用法：node v8-uncovered.mjs <coverage目录> <源文件绝对路径> [--json]')
  process.exit(2)
}

/** 收集目标文件在所有 coverage 分片里的 ranges（同一进程内可能被多个 worker 各记一份）。 */
const 命中 = []
for (const name of readdirSync(covDir)) {
  if (!name.endsWith('.json')) continue
  const data = JSON.parse(readFileSync(join(covDir, name), 'utf8'))
  for (const script of data.result ?? []) {
    if (script.url !== `file://${target}` && script.url !== target) continue
    命中.push(script)
  }
}

if (命中.length === 0) {
  console.error(`没在覆盖数据里找到 ${target}——检查路径是否绝对、测试是否真的加载了它`)
  process.exit(1)
}

/** 取「被任何一次执行覆盖到的字节偏移」——对每个 function 的 count>0 range 求并。 */
const 覆盖段 = []
for (const script of 命中) {
  for (const fn of script.functions) {
    // 顶层 function（functionName 为 ''）覆盖全文件；它的 ranges 是「整段 + 未执行子段」，
    // 直接按 count>0 收集会和子段的 count=0 打架，所以只收 count>0 的段再求并。
    for (const range of fn.ranges) {
      if (range.count > 0) 覆盖段.push([range.startOffset, range.endOffset])
    }
  }
}
覆盖段.sort((a, b) => a[0] - b[0])

const 并集 = []
for (const [s, e] of 覆盖段) {
  const last = 并集[并集.length - 1]
  if (last !== undefined && s <= last[1]) last[1] = Math.max(last[1], e)
  else 并集.push([s, e])
}

const 源码 = readFileSync(target, 'utf8')
/** 每行的起始偏移（1 基行号）。 */
const 行起 = [0]
for (let i = 0; i < 源码.length; i += 1) if (源码[i] === '\n') 行起.push(i + 1)
const 行数 = 源码 === '' ? 0 : (源码.endsWith('\n') ? 行起.length - 1 : 行起.length)

const 被覆盖 = (offset) => 并集.some(([s, e]) => offset >= s && offset < e)

const 未覆盖行 = []
for (let n = 1; n <= 行数; n += 1) {
  const s = 行起[n - 1]
  const e = n < 行起.length ? 行起[n] - 1 : 源码.length
  if (s >= e) continue // 空行
  // 一行算「覆盖」= 行内**有任何一个非空白字符**落在覆盖段里
  let any = false
  for (let i = s; i < e; i += 1) {
    const ch = 源码[i]
    if (ch === ' ' || ch === '\t' || ch === '\r') continue
    if (被覆盖(i)) { any = true; break }
  }
  if (!any) 未覆盖行.push(n)
}

/** 压成区间。 */
const 区间 = []
for (const n of 未覆盖行) {
  const last = 区间[区间.length - 1]
  if (last !== undefined && n === last[1] + 1) last[1] = n
  else 区间.push([n, n])
}

if (flags.includes('--json')) {
  console.log(JSON.stringify({ file: target, 行数, 未覆盖行数: 未覆盖行.length, 区间 }, null, 2))
} else {
  console.log(`${target}`)
  console.log(`  总行数 ${行数}，未执行 ${未覆盖行.length} 行（${((未覆盖行.length / 行数) * 100).toFixed(1)}%）`)
  console.log(`  未执行区间（${区间.length} 段）：`)
  for (const [a, b] of 区间) console.log(`    ${a}-${b}${a === b ? '' : `（${b - a + 1} 行）`}`)
}
