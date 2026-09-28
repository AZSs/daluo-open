/**
 * kill matrix 实测（一次性脚本，daluo 纪律：**不凭声明、要实测核对**）——本片 = `G7-03`。
 *
 * 做法：从 `mutation-harness.mjs` 源码里抠出常量与 `muts`（避免两边各写一份而漂移），逐条应用变异 →
 * 跑该条自带的 target → 从 vitest 输出的 `FAIL <文件> > <套件 > 用例>` 行里抠出**实际被打死**的判据名 →
 * 还原。与 harness 的逐条结论对账：**实测常比声明的宽**（一处改动同时被多条判据抓住），
 * 也可能**只打死一条**（单点覆盖，属诚实边界）——两种都如实记。
 *
 * 用法：node .scratch/g7-03-2026-09-28/kill-matrix.mjs
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const repo = process.cwd()
const 脚手架 = `${repo}/.scratch/g7-03-2026-09-28/mutation-harness.mjs`
const 源码 = readFileSync(脚手架, 'utf8')

const 起 = 源码.indexOf('const GEN = ')
const muts起 = 源码.indexOf('const muts = [')
const muts止 = 源码.indexOf('\n]', muts起) + 2
if (起 < 0 || muts起 < 0 || muts止 < 2) {
  console.log('✗ 脚手架源码里找不到 `const GEN = ` / `const muts = [` —— 脚本自身失败（不是判据不灵）')
  process.exit(2)
}
const muts = eval(`${源码.slice(起, muts起)}${源码.slice(muts起, muts止)}\nmuts`)
// 条数用「缩进 4 空格的 name:」数（本片的 muts 写成 `{\n    name: '…'` 换行形态，不是 `{ name:`）
const 总条数 = 源码.slice(muts起, muts止).match(/\n    name: /g)?.length ?? -1
if (muts.length !== 总条数) {
  console.log(`✗ 抠出 ${muts.length} 条、源码里 ${总条数} 条 —— 解析不一致，脚本自身失败`)
  process.exit(2)
}

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '')

function 抠判据(out) {
  const 名 = []
  for (const line of strip(out).split('\n')) {
    const m = line.match(/^\s*FAIL\s+(\S+)\s+>\s+(.+?)\s*$/)
    if (m) 名.push(m[2])
  }
  return [...new Set(名)]
}

function 跑(tests) {
  try {
    const out = execSync(`npx vitest run ${tests.join(' ')}`, {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

const 备份 = []
const 汇总 = []
console.log(`kill matrix 实测：${muts.length} 条变异\n`)
try {
  for (const m of muts) {
    const path = `${repo}/${m.file}`
    const bak = `${path}.mutation-backup`
    copyFileSync(path, bak)
    备份.push(bak)
    const 文本 = readFileSync(path, 'utf8')
    const 命中 = 文本.split(m.from).length - 1
    if (命中 !== 1) {
      console.log(`✗ ${m.name}：锚点命中 ${命中} 次（脚本自身失败）`)
      copyFileSync(bak, path)
      汇总.push({ 名: m.name, 数: -1 })
      continue
    }
    writeFileSync(path, 文本.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑(m.tests)
    copyFileSync(bak, path)

    const 判据 = 抠判据(输出)
    const 目标跑过 = m.tests.every((t) => 输出.includes(t))
    汇总.push({ 名: m.name, 数: 判据.length })
    console.log(`─ ${m.name}`)
    console.log(`  target: ${m.tests.join(' ')}  退出码 ${退出码}  目标跑过 ${目标跑过 ? '✓' : '✗'}`)
    if (判据.length === 0) {
      console.log('  ⇒ 未抠到具体判据名（可能是文件级收集失败 / 崩出来的红）')
    } else {
      console.log(`  ⇒ 打死 ${判据.length} 条：`)
      for (const n of 判据) console.log(`     · ${n}`)
    }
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

console.log('\n===== 汇总（每条的判据数）=====')
for (const r of 汇总) console.log(`${r.名.slice(0, 8)} → ${r.数}`)
