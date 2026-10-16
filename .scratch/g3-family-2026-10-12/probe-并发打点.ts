/**
 * 探针（G3-13 第四条「per-key 锁」）：同一 workspace 上**并发**打点，会不会丢快照 / 串味？
 *
 * 跑法：`node --experimental-strip-types .scratch/g3-family-2026-10-12/probe-并发打点.ts`
 *
 * 要回答三件事：
 *   ① 并发 N 次 `createCheckpoint` 各 scoped 到自己那个文件 ⇒ 有没有 `ok:false`（git index.lock 相撞）？
 *   ② 成功的那几条，快照 tree 里**是不是只含自己那个文件**（串味 = A 的 commit 里混进 B 的改动）？
 *   ③ 影子仓库最终的快照条数（丢了几条）。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createCheckpoint, listCheckpoints } from '../../packages/core/src/workspace/snapshot.ts'
import { shadowGitDirOf } from '../../packages/core/src/session/project-paths.ts'

const cwd = mkdtempSync(join(tmpdir(), 'daluo-probe-snap-'))
const N = 6

// 每个并发项各有自己的文件（都是**未跟踪**的新文件 ⇒ 各自都需要 stage）
for (let i = 0; i < N; i += 1) writeFileSync(join(cwd, `f${i}.txt`), `内容 ${i}\n`)

console.log(`工作区 = ${cwd}`)
console.log(`并发 ${N} 次打点（各自 scoped 到 f<i>.txt）…\n`)

const results = await Promise.all(
  Array.from({ length: N }, (_, i) =>
    createCheckpoint({ cwd, label: `并发 ${i}`, paths: [`f${i}.txt`] }).then((r) => ({ i, ...r })),
  ),
)

let okCount = 0
let 串味 = 0
for (const r of results) {
  if (r.ok) okCount += 1
  const 结论 = r.ok ? (r.checkpoint === undefined ? '不变（未被计数）' : '成') : '失败'
  console.log(`#${r.i} ok=${String(r.ok)} ${结论} files=${String(r.files ?? '-')} reason=${r.reason ?? '-'}`)
  if (r.ok && r.checkpoint !== undefined) {
    const tree = execFileSync('git', [`--git-dir=${shadowGitDirOf(cwd)}`, 'ls-tree', '--name-only', '-r', r.checkpoint], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter((l) => l !== '')
    const 期望 = `f${r.i}.txt`
    const 多 = tree.filter((p) => p !== 期望)
    if (!tree.includes(期望) || 多.length > 0) {
      串味 += 1
      console.log(`     ⚠ 串味/缺失：期望 [${期望}]，实得 [${tree.join(', ')}]`)
    }
  }
}

const list = await listCheckpoints({ cwd })
console.log(`\n并发 ${N} 次：ok ${okCount} / fail ${N - okCount}；串味 ${串味} 条`)
console.log(`影子仓库里的快照条数 = ${list.checkpoints.length}（list ok=${String(list.ok)}）`)
console.log(
  okCount === N && 串味 === 0
    ? '\n⇒ 并发面已经是对的（本探针证伪「缺 per-key 锁」）'
    : '\n⇒ 并发面确有洞（丢快照 / 串味）—— 「per-key 串行」的靶子成立',
)
