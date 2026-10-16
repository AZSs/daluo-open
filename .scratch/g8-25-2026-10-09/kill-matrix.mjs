/**
 * kill matrix（一次性，G8-25）：从 `mutation-harness.mjs` 源码里抠出 `muts`，逐条跑并打印**实际变红的那几条判据**。
 *
 * 为什么另写一个：harness 只答「这条变异有没有让目标文件整批红」，答不了「打死了哪几条」——
 * 而「一条变异连带打死一串」是该变异的性质（不是判据不灵），如实记下来才好读。
 * 用法：node .scratch/g8-25-2026-10-09/kill-matrix.mjs
 *
 * ⚠️ 与 harness 同款纪律：**零文件删除**（避开本机 app 会话的 safe-delete shim）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const repo = '/Users/zhangzhi/Documents/myproject/daluo'
const F_JSONL = 'packages/core/src/session/storage/jsonl.ts'
const F_ELOG = 'packages/core/src/session/event-log.ts'
const F_CLI = 'packages/cli/src/log.ts'
const F_SRV = 'packages/server/src/server.ts'

const 判据文件 = [
  'packages/core/test/session/storage/repair-ledger.test.ts',
  'packages/core/test/session/storage/event-log-repair.test.ts',
  'packages/cli/test/log-repairs.test.ts',
  'packages/server/test/session-status.test.ts',
]

const 源 = readFileSync(`${repo}/.scratch/g8-25-2026-10-09/mutation-harness.mjs`, 'utf8')
const 起 = 源.indexOf('const muts = [')
const 止 = 源.indexOf('\n]\n', 起) + 3
const muts = new Function(
  'F_JSONL',
  'F_ELOG',
  'F_CLI',
  'F_SRV',
  'T_LEDGER',
  'T_ELOG',
  'T_CLI',
  'T_SRV',
  `${源.slice(起, 止)}; return muts`,
)(F_JSONL, F_ELOG, F_CLI, F_SRV, 判据文件[0], 判据文件[1], 判据文件[2], 判据文件[3])

/** 全部判据（文件 + it 名），用于最后报「有没有一条判据从未被任何变异打死」。 */
const 全部判据 = []
for (const f of 判据文件) {
  const 测试源 = readFileSync(`${repo}/${f}`, 'utf8')
  for (const x of 测试源.matchAll(/it\('([^']+)'/g)) 全部判据.push({ file: f, name: x[1] })
}
const 被打死 = new Set()

for (const m of muts) {
  const path = `${repo}/${m.file}`
  const 原文 = readFileSync(path, 'utf8')
  let s = 原文
  let ok = true
  for (const { 锚, 换 } of m.edits) {
    const n = s.split(锚).length - 1
    if (n !== 1) {
      console.error(`锚点不唯一（${n} 处）${m.id}：${锚.slice(0, 60)}`)
      ok = false
      break
    }
    s = s.replace(锚, () => 换)
  }
  if (!ok) continue

  writeFileSync(path, s)
  let 输出 = ''
  try {
    输出 = String(
      execSync(`npx vitest run --reporter=basic ${m.tests.join(' ')}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    )
  } catch (e) {
    输出 = String(e.stdout ?? '') + String(e.stderr ?? '')
  }
  writeFileSync(path, 原文) // 还原（不删任何文件）

  // FAIL 行形如：`FAIL  <文件> > <describe…> > <it 名>`
  const 红 = [...输出.matchAll(/FAIL\s+(\S+)\s+>\s+(.+)/g)].map((x) => ({ file: x[1].trim(), name: x[2].trim().split(' > ').pop() }))
  for (const r of 红) 被打死.add(`${r.file}::${r.name}`)
  console.log(`${m.id} ${m.说明}\n  ⇒ 打死 ${红.length} 条判据：`)
  for (const r of 红) console.log(`     · [${r.file.split('/').pop()}] ${r.name}`)
  console.log()
}

const 没被打死 = 全部判据.filter((x) => !被打死.has(`${x.file}::${x.name}`))
console.log(`判据总数 ${全部判据.length}；被至少一条变异打死 ${全部判据.length - 没被打死.length}`)
if (没被打死.length > 0) {
  console.log('⚠️ 以下判据从未被任何变异打死（覆盖有洞）：')
  for (const x of 没被打死) console.log(`   · [${x.file}] ${x.name}`)
} else {
  console.log('✓ 无死角：每条判据都被至少一条变异打死')
}
