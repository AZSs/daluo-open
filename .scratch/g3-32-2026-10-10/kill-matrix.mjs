/**
 * G3-32 / G8-24 kill matrix：从 `mutation-harness.mjs` 抠出 `muts`，逐条实测**到底哪几条判据变红**。
 * 用 vitest 的 json reporter 拿结构化的失败用例名（不靠 grep 文本，免得把「崩出来的红」也算进去）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = process.cwd()
const 本目录 = new URL('.', import.meta.url).pathname
const 源 = readFileSync(join(本目录, 'mutation-harness.mjs'), 'utf8')
const 块 = 源.slice(源.indexOf('const SIDE ='), 源.indexOf('const sha ='))
const muts = new Function(`${块}\nreturn muts`)()

function 跑(tests, 报告文件) {
  const cmd = `npx vitest run --reporter=json --outputFile=${报告文件} ${tests.join(' ')}`
  try {
    execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    /* 非 0 退出是预期的 */
  }
  try {
    return JSON.parse(readFileSync(报告文件, 'utf8'))
  } catch {
    return null
  }
}

const 矩阵 = []
for (const [i, m] of muts.entries()) {
  const path = `${repo}/${m.file}`
  const backup = `${path}.mutation-backup`
  copyFileSync(path, backup)
  const 文本 = readFileSync(path, 'utf8')
  const 命中 = 文本.split(m.from).length - 1
  if (命中 !== 1) {
    copyFileSync(backup, path)
    unlinkSync(backup)
    矩阵.push({ 变异: m.name, 红: [`锚点命中 ${命中} 次 —— 脚本自身失败`] })
    continue
  }
  writeFileSync(path, 文本.replace(m.from, m.to))
  const 报告 = join(tmpdir(), `kill-matrix-${i}.json`)
  const 结果 = 跑(m.tests, 报告)
  copyFileSync(backup, path)
  unlinkSync(backup)
  try {
    unlinkSync(报告)
  } catch {
    /* 无所谓 */
  }
  const 红 = []
  for (const f of 结果?.testResults ?? []) {
    for (const a of f.assertionResults ?? []) {
      if (a.status === 'failed') 红.push(a.fullName ?? a.title)
    }
  }
  矩阵.push({ 变异: m.name, 红 })
}

console.log('== kill matrix（实测：每条变异打死哪几条判据）==\n')
for (const { 变异, 红 } of 矩阵) {
  console.log(`▸ ${变异}`)
  if (红.length === 0) console.log('    （无判据变红 —— 覆盖有洞）')
  for (const r of 红) console.log(`    ✗ ${r}`)
  console.log()
}
const 总数 = 矩阵.reduce((和, x) => 和 + x.红.length, 0)
console.log(`合计打死判据 ${总数} 条；零红的变异 ${矩阵.filter((x) => x.红.length === 0).length} 条`)
