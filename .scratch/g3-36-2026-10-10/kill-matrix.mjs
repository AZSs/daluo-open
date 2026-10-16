/**
 * G3-36 kill matrix：从 `mutation-harness.mjs` 源码抠出 `muts`，逐条跑，打印**实际变红的那几条判据**。
 * 不凭印象写「M4 打判据②」——实测常比声明的宽。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const repo = process.cwd()
const 目录 = new URL('.', import.meta.url).pathname
const 源 = readFileSync(`${目录}mutation-harness.mjs`, 'utf8')
// muts 数组里引用了 T / S 两个路径常量 —— 抠出数组体后必须把这两个常量也一并喂进去，否则 new Function 里 T is not defined。
const T = /^const T = '(.+)'$/m.exec(源)[1]
const S = /^const S = '(.+)'$/m.exec(源)[1]
const 起 = 源.indexOf('const muts = [')
const 数组体 = 源.slice(起 + 'const muts = '.length, 源.indexOf('\n]\n', 起) + 2)
const muts = new Function('T', 'S', `return ${数组体}`)(T, S)

function 跑(tests) {
  try {
    const out = execSync(`npx vitest run ${tests.join(' ')}`, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

/** 从输出里抠出实际失败的判据名（`FAIL  <file> > <describe> > <test>` 的最后一段）。 */
function 变红判据(输出) {
  const 出 = []
  for (const 行 of 输出.split('\n')) {
    const m = /^\s*FAIL\s+.+? > .+? > (.+)$/.exec(行)
    if (m) 出.push(m[1].trim())
  }
  return [...new Set(出)]
}

for (const m of muts) {
  const path = `${repo}/${m.file}`
  const backup = `${path}.mutation-backup`
  copyFileSync(path, backup)
  const 文本 = readFileSync(path, 'utf8')
  const 命中 = 文本.split(m.from).length - 1
  if (命中 !== 1) {
    console.log(`${m.name}\n  ✗ 锚点命中 ${命中} 次 —— 脚本自身失败`)
    copyFileSync(backup, path)
    unlinkSync(backup)
    continue
  }
  writeFileSync(path, 文本.replace(m.from, m.to))
  const { 退出码, 输出 } = 跑(m.tests)
  copyFileSync(backup, path)
  unlinkSync(backup)
  const 判据 = 变红判据(输出)
  console.log(`${m.name}（退出码 ${退出码}）`)
  for (const c of 判据) console.log(`  ✗ ${c}`)
  if (判据.length === 0) console.log('  （无 FAIL 行被抠出）')
  console.log()
}
