/**
 * `G9-17` 会话树 + 分支摘要 —— 变异验证。
 * 模板见 skill `daluo-landing-slice/scripts/mutation-harness.mjs`；跑法（**必须在仓库根**）：
 *   node .scratch/g9-17-2026-10-08/mutation-harness.mjs
 *
 * 变异打在**真路径**上（树的孤儿/环/排序、摘要的切片/工具名/截断、fork 的注入条件/出处、
 * fold 的可见性、schema 的 fail loud、CLI 的接线），每条带**自己的目标测试文件**：
 * `tree.test.ts` / `branch-summary.test.ts` 落 core/session，`session.test.ts` 落 cli。
 */
import { copyFileSync, readFileSync, rmSync, unlinkSync, writeFileSync, readdirSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const T = 'packages/core/src/session/tree.ts'
const B = 'packages/core/src/session/branch-summary.ts'
const L = 'packages/core/src/session/lifecycle.ts'
const F = 'packages/core/src/session/fold.ts'
const C = 'packages/core/src/session/event/schema.ts'
const CLI = 'packages/cli/src/session.ts'
const PAGE = 'packages/server/src/ui/page.js'
const T_TREE = 'packages/core/test/session/tree.test.ts'
const T_BS = 'packages/core/test/session/branch-summary.test.ts'
const T_CLI = 'packages/cli/test/session.test.ts'
const T_ERC = 'packages/server/test/event-render-coverage.test.ts'

/** 每条：{ name, file, from（唯一锚点）, to, tests, note }。 */
const muts = [
  {
    name: 'M1 树：孤儿（源不在集合里）静默丢弃，不当根',
    file: T,
    from: '    const parent = byId.get(from.sessionId)\n'
      + '    if (parent === undefined || parent === node) {\n'
      + '      if (parent === node) node.cycle = true // 自环\n'
      + '      roots.push(node)\n'
      + '      continue\n'
      + '    }',
    to: '    const parent = byId.get(from.sessionId)\n'
      + '    if (parent === undefined) continue\n'
      + '    if (parent === node) {\n'
      + '      node.cycle = true\n'
      + '      roots.push(node)\n'
      + '      continue\n'
      + '    }',
    tests: [T_TREE],
    note: '★ 孤儿当 root（不静默丢）：那个会话从森林里消失',
  },
  {
    name: 'M2 树：断环处不再标 `cycle`（坏日志的断点不可见）',
    file: T,
    from: '    if (cyclic) {\n      node.cycle = true\n      roots.push(node)\n      continue\n    }',
    to: '    if (cyclic) {\n      roots.push(node)\n      continue\n    }',
    tests: [T_TREE],
    note: '★ 环：恰一个节点带 cycle 标注（0 个 ⇒ 断环静默）',
  },
  {
    name: 'M3 树：自环不标 `cycle`',
    file: T,
    from: '      if (parent === node) node.cycle = true // 自环',
    to: '      if (parent === node) { /* 变异：自环不标 */ }',
    tests: [T_TREE],
    note: '★ 自环当 root 并标 cycle',
  },
  {
    name: 'M4 树：不做排序（顺序随输入漂）',
    file: T,
    from: '  for (const node of tree) node.children.sort(byFile)\n  roots.sort(byFile)',
    to: '  void byFile',
    tests: [T_TREE],
    note: '★ 排序不随输入顺序漂（兄弟与根都按 file）',
  },
  {
    name: 'M5 摘要：切片差一位（把切割点那条也吃了）',
    file: B,
    from: '    if (event.seq <= atSeq) continue',
    to: '    if (event.seq < atSeq) continue',
    tests: [T_BS],
    note: '★ 只收切割点之后的（第一答 不该出现）',
  },
  {
    name: 'M6 摘要：不记工具名（「调过什么」丢失）',
    file: B,
    from: "          } else if (part.type === 'tool-call') {\n            lines.push(`调用工具：${part.toolName}`)\n          }",
    to: "          } else if (part.type === 'tool-call') {\n            /* 变异：不记工具名 */\n          }",
    tests: [T_BS],
    note: '★ 工具名可见（read_file）',
  },
  {
    name: 'M7 摘要：超长不截断（把整段灌进去）',
    file: B,
    from: "  const text = lines.join('\\n')\n  if (text.length <= BRANCH_SUMMARY_MAX_CHARS) return text",
    to: "  const text = lines.join('\\n')\n  if (true) return text",
    tests: [T_BS],
    note: '★ 有上限 + 如实标注省略',
  },
  {
    name: 'M8 fork：不看「源在切割点之后还有内容」就注入（整段 fork 也硬安摘要）',
    file: L,
    from: "    summary !== '' && atSeq < lastSeq",
    to: "    summary !== ''",
    tests: [T_BS],
    note: '★ atSeq = 末条 ⇒ 不注入（没有可放弃路径）',
  },
  {
    name: 'M9 fork：`abandoned.fromSeq` 记成源末条（出处失真）',
    file: L,
    from: '          abandoned: { sessionId: first.sessionId, file: basename(opts.sourceFile), fromSeq: atSeq },',
    to: '          abandoned: { sessionId: first.sessionId, file: basename(opts.sourceFile), fromSeq: lastSeq },',
    tests: [T_BS],
    note: '★ abandoned 三字段（审计要能说出「哪份的哪一段」）',
  },
  {
    name: 'M10 fork：空白摘要当「给了」（写一条空事件）',
    file: L,
    from: "  const summary = opts.branchSummary?.trim() ?? ''",
    to: "  const summary = opts.branchSummary ?? ''",
    tests: [T_BS],
    note: '★ 空白摘要视同没给',
  },
  {
    name: 'M11 fold：`session/branch-summary` 不折进 messages（模型看不见）',
    file: F,
    from: '      state.messages.push({ role: \'user\', content: `[分支摘要] ${event.summary}`, source: \'context\' })',
    to: '      void event.summary',
    tests: [T_BS],
    note: '★ 折成模型可见的 user 侧消息（[分支摘要]）',
  },
  {
    name: 'M12 fold：折进去但丢了 `[分支摘要]` 头（模型/审计分不出这是啥）',
    file: F,
    from: 'content: `[分支摘要] ${event.summary}`',
    to: 'content: event.summary',
    tests: [T_BS],
    note: '★ [分支摘要] 头（与 [前文摘要] 对称）',
  },
  {
    name: 'M13 schema：`summary` 允许空串',
    file: C,
    from: '  summary: z.string().min(1),',
    to: '  summary: z.string(),',
    tests: [T_BS],
    note: '★ 空 summary fail loud',
  },
  {
    name: 'M14 schema：`abandoned.fromSeq` 允许 0',
    file: C,
    from: '    fromSeq: z.number().int().positive(),',
    to: '    fromSeq: z.number().int(),',
    tests: [T_BS],
    note: '★ fromSeq 非正 fail loud',
  },
  {
    name: 'M15 CLI：`--summarize` 算了文本但不传给 fork（静默丢）',
    file: CLI,
    from: '          ...(branchSummary !== undefined ? { branchSummary } : {}),',
    to: '          /* 变异：不传给 fork */',
    tests: [T_CLI],
    note: '★ fork --summarize 新会话日志里真有那条摘要',
  },
  {
    name: 'M16 CLI：`children` 打印自己而不是子会话',
    file: CLI,
    from: '          for (const child of node.children) io.out(`${child.file}${originSuffix(child)}`)',
    to: '          for (const child of [node]) io.out(`${child.file}${originSuffix(child)}`)',
    tests: [T_CLI],
    note: '★ children 列直接子会话',
  },
  {
    name: 'M17 UI：分支摘要过程行写成静态标签（丢了出处）',
    file: PAGE,
    from: "    if (ev.type === 'session/branch-summary') return '分支摘要：' + short((ev.abandoned || {}).sessionId, 40) + '（seq ' + (ev.abandoned || {}).fromSeq + ' 之后被放弃的路径）'",
    to: "    if (ev.type === 'session/branch-summary') return '分支摘要'",
    tests: [T_ERC],
    note: '★ 分支摘要过程行**带出处**（覆盖门仅查字面量有无；这条钉住真读了 abandoned 字段）',
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 仓根「可疑垃圾」快照（变异真跑可能造出；只删本次新增的）。 */
const 可疑 = /^(memory:|s-)/
const 跑前垃圾 = new Set(readdirSync(repo).filter((n) => 可疑.test(n)))

/** 跑 vitest，**同时收 stdout 与 stderr**（断言错走 stderr；只收 stdout 会让「断言失败」永远空）。 */
function 跑(tests) {
  const cmd = `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检 ────────────────────────────────────────────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
{
  const m = /Tests\s+.*/.exec(基线.输出)
  console.log(`✓ 基线绿：${目标.length} 个文件 / ${m ? m[0].trim() : '(无汇总行)'} —— 开始跑 ${muts.length} 条变异\n`)
}

let 全红 = true
const 备份 = []
try {
  for (const m of muts) {
    const path = `${repo}/${m.file}`
    const backup = `${path}.mutation-backup`
    const 原始sha = sha(path)
    copyFileSync(path, backup)
    备份.push(backup)
    const 文本 = readFileSync(path, 'utf8')
    const 命中 = 文本.split(m.from).length - 1
    if (命中 !== 1) {
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）—— **脚本自身失败**，须与「判据不灵」区分开`)
      全红 = false
      copyFileSync(backup, path)
      continue
    }
    writeFileSync(path, 文本.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑(m.tests)
    copyFileSync(backup, path)
    const 断言红 = 输出.includes('AssertionError')
    const 目标跑过 = m.tests.every((t) => 输出.includes(t))
    const 变红 = 退出码 !== 0
    const 还原一致 = 原始sha === sha(path)
    const 真红 = 变红 && 目标跑过 && 断言红
    if (!真红) 全红 = false
    console.log(
      `${真红 ? '✓' : '✗'} ${m.name}\n    预期落点：${m.note}\n    退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原逐字节一致 ${还原一致 ? '✓' : '✗'}`,
    )
  }
} finally {
  for (const b of 备份) {
    try {
      unlinkSync(b)
    } catch {
      /* 已还原 */
    }
  }
  const 新增 = readdirSync(repo).filter((n) => 可疑.test(n) && !跑前垃圾.has(n))
  if (新增.length > 0) {
    for (const n of 新增) rmSync(`${repo}/${n}`, { force: true })
    console.log(`\n（清理变异过程中在仓根新增的垃圾：${新增.sort().join(', ')}）`)
  }
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
