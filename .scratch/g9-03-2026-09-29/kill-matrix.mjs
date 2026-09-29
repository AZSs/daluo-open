import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

/**
 * `G9-03`（退出码规范：输入错误 42 / 轮数超限 53）：变异验证（kill matrix）。
 *
 * 纪律（本仓）：每条变异必须 ①锚点**唯一**（先数命中数，≠1 即「脚本自身失败」）
 * ②**真的红**（退出码 ≠ 0）③目标测试**真跑过**（有 `Test Files` 汇总行且 `Tests N failed`，N ≥ 1）
 * ④失败是 **AssertionError**（不是编译错/加载错——那种红说明变异写坏了，不说明判据灵）
 * ⑤输出里出现该变异**该打中的**那条判据（`expect` 标记），否则可能只是「连带打死」。
 *
 * 两种落点：
 * - `anchor`：源码里的唯一子串，替换成 `to`（用于一行内的小改）。
 * - `line`：整行替换（用于 `return EXIT.input` 这种**大量重复**的句子——按行号定位才唯一）。
 *   自检：该行必须含 `EXIT.input`，否则当场报「脚本自身失败」。
 *
 * 跑法：node .scratch/g9-03-2026-09-29/kill-matrix.mjs
 */

const ROOT = '/Users/zhangzhi/Documents/myproject/daluo'
const P = {
  exitCodes: `${ROOT}/packages/cli/src/exit-codes.ts`,
  errors: `${ROOT}/packages/cli/src/errors.ts`,
  session: `${ROOT}/packages/cli/src/session.ts`,
  queue: `${ROOT}/packages/cli/src/queue.ts`,
  rewind: `${ROOT}/packages/cli/src/rewind.ts`,
  workspace: `${ROOT}/packages/cli/src/workspace.ts`,
  auth: `${ROOT}/packages/cli/src/auth.ts`,
  memGrants: `${ROOT}/packages/cli/src/memory-grants.ts`,
  worktree: `${ROOT}/packages/cli/src/worktree.ts`,
  run: `${ROOT}/packages/cli/src/run.ts`,
}
const T = {
  exitCodes: 'packages/cli/test/exit-codes.test.ts',
  errors: 'packages/cli/test/errors.test.ts',
  session: 'packages/cli/test/session.test.ts',
  queue: 'packages/cli/test/queue.test.ts',
  rewind: 'packages/cli/test/rewind.test.ts',
  workspace: 'packages/cli/test/workspace.test.ts',
  auth: 'packages/cli/test/auth.test.ts',
  memGrants: 'packages/cli/test/memory-grants.test.ts',
  worktree: 'packages/cli/test/worktree.test.ts',
  e2e: 'packages/cli/test/exit-code-e2e.test.ts',
}

const MUTS = [
  // ── ① 码表本身（`EXIT` 的对外值）────────────────────────────────────
  { id: 'M1 输入错误码改回旧值 2（不认 42）', file: 'exitCodes', anchor: '  input: 42,', to: '  input: 2,', target: ['exitCodes', 'session'], expect: /42/ },
  { id: 'M2 轮数超限码混回通用失败 1', file: 'exitCodes', anchor: '  turnLimit: 53,', to: '  turnLimit: 1,', target: 'exitCodes', expect: /53/ },
  { id: 'M3 输入错误码写成 0（把失败判成成功）', file: 'exitCodes', anchor: '  input: 42,', to: '  input: 0,', target: 'exitCodes', expect: /不该是 0|to be 42/ },
  { id: 'M4 两个档位撞码（53 与 42 同值）', file: 'exitCodes', anchor: '  turnLimit: 53,', to: '  turnLimit: 42,', target: 'exitCodes', expect: /互不相同/ },
  { id: 'M5 中断码不再是 130', file: 'exitCodes', anchor: '  interrupted: 130,', to: '  interrupted: 1,', target: 'exitCodes', expect: /130/ },

  // ── ② errors.ts 的两张映射（收尾档 + 分类档）────────────────────────
  { id: 'M6 budget-turns 不再单列（退回通用失败）', file: 'errors', anchor: "  'budget-turns': EXIT.turnLimit,", to: "  'budget-turns': EXIT.error,", target: 'errors', expect: /53/ },
  { id: 'M7 别的收尾档混进 53（把通用失败说成轮数超限）', file: 'errors', anchor: "  'denial-loop': EXIT.error,", to: "  'denial-loop': EXIT.turnLimit,", target: 'errors', expect: /其余各档|denial-loop/ },
  { id: 'M8 唯一成功档 plan-submitted 改成非 0', file: 'errors', anchor: "  'plan-submitted': EXIT.ok,", to: "  'plan-submitted': EXIT.error,", target: 'errors', expect: /计划已提交|收敛面/ },
  { id: 'M9 分类器 unknown 档偷换成输入错码', file: 'errors', anchor: "  return { kind: 'unknown', exitCode: EXIT.error }", to: "  return { kind: 'unknown', exitCode: EXIT.input }", target: 'errors', expect: /unknown/ },
  { id: 'M10 分类器 interrupted 档降成通用失败', file: 'errors', anchor: "    return { kind: 'interrupted', exitCode: EXIT.interrupted }", to: "    return { kind: 'interrupted', exitCode: EXIT.error }", target: 'errors', expect: /interrupted/ },
  { id: 'M11 分类器 config 档降成通用失败', file: 'errors', anchor: '      exitCode: EXIT.config,', to: '      exitCode: EXIT.error,', target: 'errors', expect: /config/ },

  // ── ③ 八个真消费方：各挑一处用法错（证明它们真的走码表）──────────────
  { id: 'M12 session 无子命令不再算输入错', file: 'session', line: 43, to: '    return EXIT.error', target: 'session', expect: /无子命令/ },
  { id: 'M13 queue 未知子命令不再算输入错', file: 'queue', line: 90, to: '        return EXIT.error', target: 'queue', expect: /用户错|用法/ },
  { id: 'M14 rewind 未知子命令不再算输入错', file: 'rewind', line: 54, to: '    return EXIT.error', target: 'rewind', expect: /用法错误/ },
  { id: 'M15 workspace 缺子命令不再算输入错', file: 'workspace', line: 65, to: '    return EXIT.error', target: 'workspace', expect: /退出码 42/ },
  { id: 'M16 auth 未知动作不再算输入错', file: 'auth', anchor: 'exitCode: EXIT.input, out: `daluo auth: 未知动作', to: 'exitCode: EXIT.error, out: `daluo auth: 未知动作', target: 'auth', expect: /未知动作|退出码 42/ },
  { id: 'M17 memory 未知动作不再算输入错', file: 'memGrants', anchor: 'exitCode: EXIT.input, out: `daluo memory: 未知动作', to: 'exitCode: EXIT.error, out: `daluo memory: 未知动作', target: 'memGrants', expect: /未知动作|退出码 42/ },
  { id: 'M18 worktree 名字非法不再算输入错', file: 'worktree', anchor: '? EXIT.input : EXIT.error', to: '? EXIT.error : EXIT.error', target: 'worktree', expect: /名字非法/ },
  { id: 'M19 run 顶层用法错不再是输入码（真子进程）', file: 'run', anchor: 'process.exit(EXIT.input) // usage 错误稳定退出码（EXIT.input）', to: 'process.exit(EXIT.error) // usage 错误稳定退出码（EXIT.input）', target: 'e2e', expect: /未知命令/ },
]

const originals = {}
for (const k of Object.keys(P)) originals[k] = readFileSync(P[k], 'utf8')
const restoreAll = () => { for (const k of Object.keys(P)) writeFileSync(P[k], originals[k]) }
const 目标列表 = (m) => (Array.isArray(m.target) ? m.target : [m.target])
const 全部target = [...new Set(MUTS.flatMap((m) => 目标列表(m).map((k) => T[k])))]

// ── 0 号：基线自检（未变异必须先绿）────────────────────────────────────
{
  const t0 = spawnSync('npx', ['vitest', 'run', ...全部target], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const out0 = `${t0.stdout ?? ''}\n${t0.stderr ?? ''}`
  const 汇总 = out0.split('\n').filter((l) => /Test Files|Tests\s/.test(l)).join(' | ')
  console.log(`✓ 基线绿：exit=${t0.status} · ${汇总}\n`)
  if (t0.status !== 0) {
    console.log('✗ 基线不绿 —— 变异结果不可信，先修基线')
    console.log(out0.split('\n').slice(-40).join('\n'))
    process.exit(2)
  }
}

const rows = []
let failed = 0
for (const m of MUTS) {
  const path = P[m.file]
  const src = originals[m.file]

  let 变异后
  if (m.line !== undefined) {
    const lines = src.split('\n')
    const 原行 = lines[m.line - 1]
    if (原行 === undefined || !原行.includes('EXIT.input')) {
      rows.push({ id: m.id, verdict: `✗ 行锚点自检失败（第 ${m.line} 行：${JSON.stringify(原行)}）` })
      failed++
      console.log(`✗ ${m.id} → 脚本自身失败：第 ${m.line} 行不含 EXIT.input`)
      continue
    }
    lines[m.line - 1] = m.to
    变异后 = lines.join('\n')
  } else {
    const 命中 = src.split(m.anchor).length - 1
    if (命中 !== 1) {
      rows.push({ id: m.id, verdict: `✗ 锚点不唯一（命中 ${命中} 次）` })
      failed++
      console.log(`✗ ${m.id} → 脚本自身失败：锚点命中 ${命中} 次`)
      continue
    }
    变异后 = src.replace(m.anchor, m.to)
  }

  writeFileSync(path, 变异后)
  const r = spawnSync('npx', ['vitest', 'run', ...目标列表(m).map((k) => T[k])], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  restoreAll()
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const summary = /Tests\s+(\d+) failed/.exec(out)
  const ran = out.includes('Test Files')
  const assertErr = out.includes('AssertionError')
  const marker = m.expect.test(out)
  const ok = r.status !== 0 && ran && summary !== null && Number(summary[1]) >= 1 && assertErr && marker
  if (!ok) failed++
  rows.push({ id: m.id, verdict: ok ? '✓ 真红' : '✗ 不算真红', summary: summary === null ? '（无 Tests 汇总行）' : `${summary[1]} failed` })
  console.log(`${ok ? '✓' : '✗'} ${m.id} → exit=${r.status} · ${rows.at(-1).summary} · AssertionError=${assertErr} · 目标串=${marker}`)
}

console.log('\n=== kill matrix ===')
for (const r of rows) console.log(`${r.verdict}\t${r.id}\t(${r.summary ?? ''})`)
console.log(`\n合计 ${MUTS.length} 条，真红 ${MUTS.length - failed} 条，未真红 ${failed} 条`)

// 复原后再确认一次全绿（证明变异过程没把工作树改坏）
const back = spawnSync('npx', ['vitest', 'run', ...全部target], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const backOut = `${back.stdout ?? ''}\n${back.stderr ?? ''}`
console.log(`\n=== 复原后复跑（全部目标文件）===\nexit=${back.status}`)
console.log(backOut.split('\n').filter((l) => /Test Files|Tests\s/.test(l)).join('\n'))

let same = true
for (const k of Object.keys(P)) if (readFileSync(P[k], 'utf8') !== originals[k]) same = false
console.log(`\n工作树与变异前逐字一致: ${same}`)
process.exit(failed === 0 && back.status === 0 && same ? 0 : 1)
