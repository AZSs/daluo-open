/**
 * kill matrix（一次性）：从 `mutation-harness.mjs` 源码里抠出 `muts`，逐条跑并打印**实际变红的那几条判据**。
 *
 * 为什么另写一个：harness 只答「这条变异有没有让目标文件整批红」，答不了「打死了哪几条」——
 * 而「一条变异连带打死一串」是该变异的性质（不是判据不灵），如实记下来才好读。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const repo = process.cwd()
const 源 = readFileSync(`${repo}/.scratch/g10-05-2026-10-09/mutation-harness.mjs`, 'utf8')
const 起 = 源.indexOf("const 脚本 = 'scripts/check-source-budget.ts'")
const 止 = 源.indexOf('\n]\n', 起) + 2
const muts = new Function(`${源.slice(起, 止)}; return muts`)()

for (const m of muts) {
  const path = `${repo}/${m.file}`
  const backup = `${path}.mutation-backup`
  copyFileSync(path, backup)
  writeFileSync(path, readFileSync(path, 'utf8').replace(m.from, m.to))
  let 输出 = ''
  try {
    输出 = String(execSync(`npx vitest run ${m.tests.join(' ')}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  } catch (e) {
    输出 = String(e.stdout ?? '') + String(e.stderr ?? '')
  }
  copyFileSync(backup, path)
  unlinkSync(backup)
  const 红 = [...输出.matchAll(/FAIL\s+(\S+)\s+>\s+(.+)/g)].map((x) => x[2].trim())
  console.log(`${m.name}\n  ⇒ 打死 ${红.length} 条判据：`)
  for (const r of 红) console.log(`     · ${r}`)
  console.log()
}
