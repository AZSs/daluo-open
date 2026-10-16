/**
 * G3-39 kill matrix（一次性）：从 mutation-harness.mjs 源码里抠出 `muts`，逐条应用 → 跑 →
 * 打印**实际变红的那几条判据名**（不凭印象）。跑法与还原照抄 harness 的纪律。
 *
 * 用法：node .scratch/g3-39-2026-10-10/kill-matrix.mjs
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const HARNESS = `${repo}/.scratch/g3-39-2026-10-10/mutation-harness.mjs`

// 从 harness 源码里抠 muts 数组（正则截取 `const muts = [ … ]` 后用 Function 求值）。
const src = readFileSync(HARNESS, 'utf8')
const 起点 = src.indexOf('const muts = [')
const 终点 = src.indexOf('\n]', 起点)
if (起点 < 0 || 终点 < 0) throw new Error('抠不到 muts 数组')
const muts = Function(`${src.slice(起点, 终点 + 2)}; return muts`)()
console.log(`抠出 ${muts.length} 条变异\n`)

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

function 跑(tests) {
  const cmd = `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

/** 从 vitest 输出里抠出变红的判据名（`× 描述` 行；vitest v3 失败用例前置 ×）。 */
function 变红判据(输出) {
  const names = []
  for (const line of 输出.split('\n')) {
    const m = line.match(/^\s*[×✗]\s+(.*?)(?:\s+\d+ms)?\s*$/)
    if (m && !names.includes(m[1])) names.push(m[1])
  }
  return names
}

const 备份 = []
try {
  for (const m of muts) {
    const path = `${repo}/${m.file}`
    const backup = `${path}.mutation-backup`
    const 原始sha = sha(path)
    copyFileSync(path, backup)
    备份.push(backup)
    const 文本 = readFileSync(path, 'utf8')
    if (文本.split(m.from).length - 1 !== 1) {
      console.log(`✗ ${m.name}: 锚点不唯一——脚本自身失败`)
      copyFileSync(backup, path)
      continue
    }
    writeFileSync(path, 文本.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑(m.tests)
    copyFileSync(backup, path)
    const 还原一致 = 原始sha === sha(path)
    const 红 = 变红判据(输出)
    console.log(`── ${m.name}`)
    console.log(`   退出码 ${退出码}，还原一致 ${还原一致 ? '✓' : '✗'}，变红判据 ${红.length} 条：`)
    for (const n of 红) console.log(`     · ${n}`)
    if (红.length === 0) console.log('     （无 × 行——可能是收集失败/崩溃，需人工看输出）')
  }
} finally {
  for (const b of 备份) {
    try {
      unlinkSync(b)
    } catch {
      /* 已还原 */
    }
  }
}
