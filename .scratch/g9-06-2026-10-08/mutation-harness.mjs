/**
 * `G9-06` stdout 卫生守卫 —— 变异验证（本片专用；模板见 skill `daluo-landing-slice/scripts/mutation-harness.mjs`）。
 *
 * 跑法（**必须在仓库根**）：`node .scratch/g9-06-2026-10-08/mutation-harness.mjs`
 * 结果落 `<仓外>/2026-10-08-g9-06-mutation.log`。
 *
 * 变异打在**真路径**上（`isJsonObjectLine` / `routeLine` / `write` 的按行缓冲 / `flush` / `uninstall`
 * / `run.ts` 的安装点），每条带**自己的目标测试文件**（skill 3.10）——一半变异在 `stdout-guard.ts`、
 * 一半在 `run.ts`，共用一个全局目标会让某条在错误的文件里跑。
 *
 * 0 号基线自检在脚本里（skill 3.9）：未变异先跑一遍，不绿直接 `exit 2`。
 *
 * ⚠️ 变异时**不要**把代码搞崩：`M2`（不装守卫）走的是「stdio 恒定 = 原样」，不是 TypeError。
 * 各变异的预期落点写在每条的 `note` 里 —— **实测以本脚本输出为准**，别凭声明。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

const S = 'packages/cli/src/stdout-guard.ts'
const R = 'packages/cli/src/run.ts'
const T_UNIT = 'packages/cli/test/stdout-guard.test.ts'
const T_E2E = 'packages/cli/test/stdout-guard-e2e.test.ts'

/** 每条：{ name, file, from（唯一锚点）, to, tests, note }。 */
const muts = [
  {
    name: 'M1 `isJsonObjectLine` 放行一切 ⇒ 噪声也当合法行透传',
    file: S,
    from: '    return typeof value === \'object\' && value !== null && !Array.isArray(value)',
    to: '    return true',
    tests: [T_UNIT, T_E2E],
    note: '单测「非 JSON 行改道」+ e2e json（stdout 不止一行）',
  },
  {
    name: 'M2 `run.ts` 根本不装守卫（结构化档 stdio 恒定 = 原样）',
    file: R,
    from: '  const stdoutGuard = structured ? installStdoutGuard({ stdout: process.stdout, stderr: process.stderr }) : undefined',
    to: '  const stdoutGuard = undefined',
    tests: [T_E2E],
    note: '★ 最关键：证明守卫**真的被装上**了（e2e json 的 stdout 会多出噪声那行）',
  },
  {
    name: 'M3 非 JSON 行不走 stderr 而写回 stdout（「改道」失效）',
    file: S,
    from: '    else streams.stderr.write(`${STDOUT_GUARD_MARK} ${line}\\n`)',
    to: '    else original.call(streams.stdout, `${STDOUT_GUARD_MARK} ${line}\\n`)',
    tests: [T_UNIT, T_E2E],
    note: '单测「非 JSON 行改道」+ e2e json / stream-json',
  },
  {
    name: 'M4 改道了但不打 `[stdout-guard]` 标记',
    file: S,
    from: '`${STDOUT_GUARD_MARK} ${line}\\n`',
    to: '`${line}\\n`',
    tests: [T_UNIT, T_E2E],
    note: '单测「标记」那一格 + e2e 的 stderr 含标记断言',
  },
  {
    name: 'M5 丢掉 `pending`（不按行缓冲）⇒ 分片写入被当成两段',
    file: S,
    from: '    const parts = (pending + String(chunk)).split(\'\\n\')',
    to: '    const parts = String(chunk).split(\'\\n\')',
    tests: [T_UNIT],
    note: '单测「分片缓冲」',
  },
  {
    name: 'M6 `flush()` 直接早返回 ⇒ 尾巴被静默吞掉',
    file: S,
    from: '    if (!live || pending === \'\') return',
    to: '    if (true) return',
    tests: [T_UNIT],
    note: '单测「flush 尾巴」',
  },
  {
    name: 'M7 `uninstall()` 不还原 write',
    file: S,
    from: '      streams.stdout.write = original\n      live = false',
    to: '      live = false',
    tests: [T_UNIT],
    note: '单测「uninstall 还原」',
  },
  {
    name: 'M8 数组也当合法行（`typeof === \'object\'` 的老坑）',
    file: S,
    from: ' && !Array.isArray(value)',
    to: '',
    tests: [T_UNIT],
    note: '单测 `isJsonObjectLine` 的 `[1,2]` 那一格（本片实现第一版真踩过）',
  },
  {
    name: 'M9 空行当合法行',
    file: S,
    from: '  if (trimmed === \'\') return false',
    to: '  if (trimmed === \'\') return true',
    tests: [T_UNIT],
    note: '单测「空行判非 JSON」',
  },
  {
    name: 'M10 `text` 档也装守卫（射程越界）',
    file: R,
    from: '  const stdoutGuard = structured ? installStdoutGuard',
    to: '  const stdoutGuard = true ? installStdoutGuard',
    tests: [T_E2E],
    note: '★ e2e **阴性对照**（text 档的噪声本该留在 stdout）',
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 跑 vitest，**同时收 stdout 与 stderr**（断言错走 stderr；只收 stdout 会让「断言失败」永远空）。 */
function 跑(tests) {
  const args = process.argv.slice(2)
  const cmd = args.length > 0 ? `npx vitest run ${args.join(' ')}` : `npx vitest run ${tests.join(' ')}`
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
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
