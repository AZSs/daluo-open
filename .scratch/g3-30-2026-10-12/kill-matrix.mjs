/**
 * Kill matrix（本片一次性脚本）：逐条变异 → 打印**实际变红的那几条判据**（别凭印象写）。
 * 从 mutation-harness.mjs 的源码里抠 `muts`（保持单一来源），逐条 apply → vitest → 抓 × 行。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const 脚手架 = readFileSync(`${repo}/.scratch/g3-30-2026-10-12/mutation-harness.mjs`, 'utf8')

/** 用一个隔离的求值把 muts 抠出来（脚本自身可信，仅本仓库内使用）。 */
const muts = await (async () => {
  const 起 = 脚手架.indexOf('const muts = [')
  const 止 = 脚手架.indexOf('\n]', 起)
  const 片段 = 脚手架.slice(起 + 'const muts = '.length, 止 + 2)
  const 常量 = [
    "const 会话判据 = ['packages/core/test/session/storage/jsonl-io-discipline.test.ts']",
    "const 注册判据 = ['packages/core/test/session/storage/jsonl-logs.test.ts']",
  ].join('\n')
  // eslint-disable-next-line no-new-func
  return new Function(`${常量}\nreturn ${片段}`)()
})()

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

function 跑(tests) {
  try {
    const out = execSync(`npx vitest run ${tests.join(' ')}`, {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    })
    return out
  } catch (e) {
    return String(e.stdout ?? '') + String(e.stderr ?? '')
  }
}

const 备份 = []
const 结果 = []
try {
  for (const m of muts) {
    const path = `${repo}/${m.file}`
    const backup = `${path}.mutation-backup`
    const 原始sha = sha(path)
    copyFileSync(path, backup)
    备份.push(backup)
    const 文本 = readFileSync(path, 'utf8')
    writeFileSync(path, 文本.replace(m.from, m.to))
    const 输出 = 跑(m.tests)
    copyFileSync(backup, path)
    const 还原一致 = 原始sha === sha(path)
    // 抓失败判据名：vitest 默认 reporter 失败行以 `×` 起头（去掉行首缩进与耗时）。
    const 红的 = 输出
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('× '))
      .map((l) => l.replace(/^×\s+/, '').replace(/\s+\d+ms$/, ''))
    const 断言红 = 输出.includes('AssertionError')
    结果.push({ name: m.name, 红的, 断言红, 还原一致 })
    console.log(`\n=== ${m.name} ===`)
    console.log(`  还原逐字节一致：${还原一致 ? '✓' : '✗'}，断言失败：${断言红 ? '有' : '无'}，红 ${红的.length} 条`)
    for (const r of 红的) console.log(`   × ${r}`)
    if (红的.length === 0) console.log('   (无 × 行——注意：可能是没跑到/崩了，须人工判)')
  }
} finally {
  for (const b of 备份) {
    try { unlinkSync(b) } catch { /* 已还原 */ }
  }
}

console.log('\n===== 汇总：变异 ⇄ 实际变红的判据（条数）=====')
for (const r of 结果) console.log(`${r.红的.length.toString().padStart(2)}  ${r.name}`)
