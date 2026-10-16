/**
 * G3-35 变异验证脚手架（daluo 仓库纪律：规则必红过）。
 *
 * 用法：`node .scratch/g3-35-2026-10-09/mutation-harness.mjs`
 *
 * 本片的**被测对象有两个**（如实记，便于后来者读 kill matrix）：
 *
 * - **A 类（M1–M5）：模拟未来的真实违规**——往真相路径（或它传递闭包里的模块）塞一条
 *   import 派生索引的语句，看守卫判据 1 是否真红。这是「这条边界有人拦吗」的直接回答。
 *   五种形态各打一条：值 / `import type` / 子目录相对路径 / **副作用 import** /
 *   **非根模块（只有传递闭包发现得了）**。
 * - **B 类（M6–M13）：验证「防塌陷自证」自身有效**——把判据文件里的清单或算法改坏，
 *   看那几条防塌陷判据（2/3/4/7）是否真红。空集上的「零违规」是真命题，B 类就是它的反证。
 *
 * 还原用**内存**（原文读进变量、`writeFileSync` 写回），**不落备份文件、不做任何删除**——
 * 避开 app 会话的 safe-delete shim（按 turn 累积删除会拒），也让工作树中途被打断时不必比对备份。
 */
import { createHash } from 'node:crypto'
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const repo = process.cwd()
const 目标测试 = 'packages/core/test/no-second-truth.test.ts'

const muts = [
  // ── A 类：模拟未来的真实违规 ────────────────────────────────────────────────
  {
    name: 'M1 值 import 直接塞进根模块 fold.ts',
    file: 'packages/core/src/session/fold.ts',
    from: "import type { SessionEvent, ContentPart, Todo, Goal, ToolResultImage, AskOrigin } from './event/schema.ts'",
    to: "import type { SessionEvent, ContentPart, Todo, Goal, ToolResultImage, AskOrigin } from './event/schema.ts'\nimport { SessionIndex } from './search-index.ts'",
  },
  {
    name: 'M2 `import type` 塞进根模块 event-log.ts',
    file: 'packages/core/src/session/event-log.ts',
    from: "import { isMemoryLogRef } from './log-ref.ts'",
    to: "import { isMemoryLogRef } from './log-ref.ts'\nimport type { SessionIndex } from './search-index.ts'",
  },
  {
    name: 'M3 值 import（storage 子目录 → ../search-index.ts）塞进 jsonl.ts',
    file: 'packages/core/src/session/storage/jsonl.ts',
    from: "import { SessionEvent, SESSION_EVENT_TYPES } from '../event/schema.ts'",
    to: "import { SessionEvent, SESSION_EVENT_TYPES } from '../event/schema.ts'\nimport { SessionIndex } from '../search-index.ts'",
  },
  {
    name: 'M4 副作用 import（跨到 search/ 目录）塞进 compaction.ts',
    file: 'packages/core/src/session/compaction.ts',
    from: "import { foldToLlmMessages } from '../agent/to-llm.ts'",
    to: "import { foldToLlmMessages } from '../agent/to-llm.ts'\nimport '../search/derived-index.ts'",
  },
  {
    name: 'M5 违规塞进**非根**模块 log-ref.ts（直接 import 查不出，只有传递闭包能发现）',
    file: 'packages/core/src/session/log-ref.ts',
    from: "export const MEMORY_LOG_PREFIX = 'memory:'",
    to: "import { SessionIndex } from './search-index.ts'\nexport const MEMORY_LOG_PREFIX = 'memory:'",
  },

  // ── B 类：验证防塌陷自证有效 ───────────────────────────────────────────────
  {
    name: 'M6 根清单整体清空（判据 2 扫描面 / 判据 3 根数）',
    file: 目标测试,
    from: `const 真相路径根: string[] = [
  'packages/core/src/session/storage/jsonl.ts',
  'packages/core/src/session/storage/log-io.ts',
  'packages/core/src/session/storage/atomic-file.ts',
  'packages/core/src/session/event-log.ts',
  'packages/core/src/session/fold.ts',
  'packages/core/src/session/compaction.ts',
  'packages/core/src/session/recovery.ts',
  'packages/core/src/session/context-budget.ts',
  'packages/core/src/session/reclaim-gate.ts',
]`,
    to: 'const 真相路径根: string[] = []',
  },
  {
    name: 'M7 根清单少一项（8 个，判据 3 根数）',
    file: 目标测试,
    from: "  'packages/core/src/session/fold.ts',\n",
    to: '',
  },
  {
    name: 'M8 根清单里一个路径写错别字（判据 3 存在性）',
    file: 目标测试,
    from: "'packages/core/src/session/reclaim-gate.ts',",
    to: "'packages/core/src/session/reclaim-gate-typo.ts',",
  },
  {
    name: 'M9 `是派生索引` 恒 false（判据 1 会假过，判据 4 正例对照应红）',
    file: 目标测试,
    from: "  return 派生索引文件.includes(文件) || 文件.startsWith(派生索引目录 + '/')",
    to: '  return false',
  },
  {
    name: 'M10 扫描面塌陷：只从第一个根出发（判据 2 扫描面）',
    file: 目标测试,
    from: '  const 栈 = [...入口]',
    to: '  const 栈 = [...入口.slice(0, 1)]',
  },
  {
    name: 'M11 传递闭包恒空集（判据 2/4/5/6/7）',
    file: 目标测试,
    from: '  return { 模块, 边 }',
    to: '  return { 模块: new Set<string>(), 边: [] }',
  },
  {
    name: 'M12 清空派生索引文件清单（判据 4 正例对照）',
    file: 目标测试,
    from: "const 派生索引文件: string[] = ['packages/core/src/session/search-index.ts']",
    to: 'const 派生索引文件: string[] = []',
  },
  {
    name: 'M13 `是派生索引` 只认显式清单、丢掉目录级判定（判据 7）',
    file: 目标测试,
    from: "  return 派生索引文件.includes(文件) || 文件.startsWith(派生索引目录 + '/')",
    to: '  return 派生索引文件.includes(文件)',
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

function 跑() {
  try {
    const out = execSync(`npx vitest run ${目标测试}`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检（未变异必须绿，否则后面的「红」没有解释力）──────────────
const 基线 = 跑()
if (基线.退出码 !== 0 || !基线.输出.includes(目标测试)) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线.输出.includes(目标测试) ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
console.log(`✓ 基线绿（${目标测试}）——开始跑 ${muts.length} 条变异\n`)

let 全红 = true
for (const m of muts) {
  const path = `${repo}/${m.file}`
  const 原文 = readFileSync(path, 'utf8')
  const 原sha = createHash('sha256').update(原文).digest('hex')
  const 命中 = 原文.split(m.from).length - 1
  if (命中 !== 1) {
    console.log(`✗ ${m.name}：锚点命中 ${命中} 次（必须恰好 1 次）——**脚本自身失败**，须与「判据不灵」区分开`)
    全红 = false
    continue
  }
  try {
    writeFileSync(path, 原文.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑()
    const 断言红 = 输出.includes('AssertionError')
    const 目标跑过 = 输出.includes(目标测试)
    const 真红 = 退出码 !== 0 && 目标跑过 && 断言红
    if (!真红) 全红 = false
    console.log(
      `${真红 ? '✓' : '✗'} ${m.name}：退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}`,
    )
  } finally {
    writeFileSync(path, 原文) // 内存还原：零备份文件、零删除
    const 还原一致 = createHash('sha256').update(readFileSync(path)).digest('hex') === 原sha
    if (!还原一致) {
      console.log(`  ✗✗ ${m.file} 还原后 sha 不一致 —— 立刻查！`)
      全红 = false
    }
  }
}

console.log(全红
  ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
  : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过')
process.exit(全红 ? 0 : 1)
