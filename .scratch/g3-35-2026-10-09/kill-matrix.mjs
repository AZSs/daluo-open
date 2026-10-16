/**
 * G3-35 kill matrix：逐条跑变异，打印**实际**变红的那几条判据（别凭印象写「M1 打判据①」）。
 *
 * 做法：从 `mutation-harness.mjs` 源码里抠出 `muts`（连同它引用的 `目标测试` 常量一起注入），
 * 逐条变异 → 跑 → 从 FAIL 行里抠出判据名 → 内存还原 → 最后汇总「每条判据被谁打死」。
 * 只读 + 内存还原，零文件删除。
 */
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const repo = process.cwd()
const 目标测试 = 'packages/core/test/no-second-truth.test.ts'

function 跑() {
  try {
    const out = execSync(`npx vitest run ${目标测试}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// 0 号：基线自检
const 基线 = 跑()
if (基线.退出码 !== 0) {
  console.log('✗ 基线不绿，先修基线')
  process.exit(2)
}
console.log('✓ 基线绿\n')

// 从 harness 抠 muts（连同它引用的常量）
const 源 = readFileSync(`${repo}/.scratch/g3-35-2026-10-09/mutation-harness.mjs`, 'utf8')
const 起 = 源.indexOf('const muts = [')
const 止 = 源.indexOf('\n]\n', 起) + 3
if (起 < 0 || 止 < 3) {
  console.log('✗ 抠 muts 失败（脚本自身失败）')
  process.exit(2)
}
const muts = new Function('目标测试', `${源.slice(起, 止)}; return muts`)(目标测试)
console.log(`从 harness 抠出 ${muts.length} 条变异`)

// 判据名从测试文件里抠（别手抄）
const 判据 = [...readFileSync(`${repo}/${目标测试}`, 'utf8').matchAll(/it\('([^']+)'/g)].map((m) => m[1])
console.log(`发现 ${判据.length} 条判据\n`)

const 打死 = new Map(判据.map((n) => [n, []]))

for (const m of muts) {
  const path = `${repo}/${m.file}`
  const 原文 = readFileSync(path, 'utf8')
  const 命中 = 原文.split(m.from).length - 1
  if (命中 !== 1) {
    console.log(`✗ ${m.name}：锚点命中 ${命中} 次（脚本自身失败）`)
    continue
  }
  try {
    writeFileSync(path, 原文.replace(m.from, m.to))
    const { 输出 } = 跑()
    const 中 = 判据.filter((n) => 输出.split('\n').some((行) => 行.includes(n) && (行.includes('FAIL') || 行.startsWith('×') || 行.includes('× '))))
    for (const n of 中) 打死.get(n)?.push(m.name.split(' ')[0])
    console.log(`${中.length ? '✓' : '✗'} ${m.name.split(' ')[0]} → 打死 ${中.length} 条判据：${中.map((n) => n.slice(0, 22)).join(' | ') || '（无）'}`)
  } finally {
    writeFileSync(path, 原文)
  }
}

console.log('\n=== 汇总：每条判据被谁打死 ===')
let 死角 = 0
for (const n of 判据) {
  const 谁 = 打死.get(n) ?? []
  if (谁.length === 0) 死角++
  console.log(`${谁.length ? '✓' : '✗'} [${谁.length}] ${n.slice(0, 46)} ← ${谁.join(', ') || '**无死角**'}`)
}
console.log(死角 === 0 ? '\n✓ 无死角：每条判据都被至少一条变异打死' : `\n✗ 有 ${死角} 条判据没被任何变异打死`)
process.exit(死角 === 0 ? 0 : 1)
