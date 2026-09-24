/**
 * S-04 kill matrix **实测**（不是按印象写）。跑法：
 *   node .scratch/s-04-2026-09-24/kill-matrix.mjs
 *
 * 从 `mutation-harness.mjs` 源码里抠出 `muts`（同一份定义，避免两边漂移），逐条变异跑一遍，
 * 打印**实际变红的那几条判据名**。用途：写归档时「Mx 打死判据①②」这句话必须来自这里。
 * 已知的性质（不是判据不灵）：**「一律」型变异（M9）会连带打死所有「应当问」的判据**。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const repo = process.cwd()
const 源码 = readFileSync('.scratch/s-04-2026-09-24/mutation-harness.mjs', 'utf8')
const 段 = 源码.slice(源码.indexOf('const muts = ['), 源码.indexOf('\nconst sha ='))
const muts = new Function(
  'SCAN',
  'POLICY',
  '目标测试',
  `${段}; return muts`,
)(
  'packages/core/src/agent/bash-command-scan.ts',
  'packages/core/src/agent/policy.ts',
  ['packages/core/test/agent/bash-command-scan.test.ts'],
)

for (const m of muts) {
  const path = `${repo}/${m.file}`
  const backup = `${path}.mutation-backup`
  copyFileSync(path, backup)
  const 文本 = readFileSync(path, 'utf8')
  if (文本.split(m.from).length - 1 !== 1) {
    console.log(`✗ ${m.name}: 锚点不唯一 —— 脚本自身失败`)
    copyFileSync(backup, path)
    unlinkSync(backup)
    continue
  }
  writeFileSync(path, 文本.replace(m.from, m.to))
  let 输出 = ''
  try {
    execSync(`npx vitest run ${m.tests.join(' ')}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    // 只取 **stderr**（vitest 的失败清单走 stderr）；stdout 只有摘要
    输出 = String(e.stderr ?? '')
  }
  copyFileSync(backup, path)
  unlinkSync(backup)
  const 打死 = [...输出.matchAll(/FAIL\s+\S+\s+>\s+(.+)/g)].map((x) => x[1].trim())
  console.log(`\n${m.name}`)
  console.log(`  打死 ${打死.length} 条：`)
  for (const t of 打死) console.log(`    · ${t}`)
}
console.log('\n（M9 是「一律判放」型：打死面明显更宽是该变异的性质，不是判据不灵）')
