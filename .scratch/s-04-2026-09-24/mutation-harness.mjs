/**
 * S-04 变异验证（daluo 纪律：规则必红过）。跑法：
 *   node .scratch/s-04-2026-09-24/mutation-harness.mjs
 *
 * 语义：每条变异**撤销本片新钉住的一条性质**（不是把代码搞崩）。九条覆盖三块：
 *   去壳（M1 不剥包装 / M3 不剥前置赋值）· 段与内层（M2 不切段 / M4 不递归内层 / M5 find -exec 内层看不见）·
 *   判定的两个方向（M6 deny 不再优先 / M7 自动放行不看动态词 / M8 自动放行不看提权包装 / M9 档位 gate 一律判放）。
 * **实测的 kill matrix 见同目录 `kill-matrix.mjs` 的输出，别按印象写**——本次实测把两处原声明打翻了：
 *   ①「一律判放」型是 **M9**（不是 M8）；②它**并不**「连带打死所有应当问/应当拒的判据」，实测只打死 3 条
 *   「应当问」的（「应当拒」的在更早的 deny 门就已红、够不到档位门）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const SCAN = 'packages/core/src/agent/bash-command-scan.ts'
const POLICY = 'packages/core/src/agent/policy.ts'
const 目标测试 = ['packages/core/test/agent/bash-command-scan.test.ts']

/** 每条：{ name, file, from（唯一锚点）, to, tests }。 */
const muts = [
  {
    name: 'M1 不剥包装（撤销"去壳"：真程序退回 tokens[0]）',
    file: SCAN,
    from: '  for (let depth = 0; depth < 包装最大层数; depth += 1) {',
    to: '  for (let depth = 包装最大层数; depth < 包装最大层数; depth += 1) {',
    tests: 目标测试,
  },
  {
    name: 'M2 不切段（整条命令当一个段，撤销"按控制符分段"）',
    file: SCAN,
    from: '  for (const rawSegment of splitSegments(command)) {',
    to: '  for (const rawSegment of [command]) {',
    tests: 目标测试,
  },
  {
    name: 'M3 不剥前置赋值（`FOO=1 rm -rf /` 的真程序退回 `FOO=1`）',
    file: SCAN,
    from: '  let cur = 跳赋值(tokens)',
    to: '  let cur = [...tokens]',
    tests: 目标测试,
  },
  {
    name: 'M4 不递归内层（`bash -c "…"` 里的命令不可见）',
    file: SCAN,
    from: "        ? 扫描命令(取内层脚本(program, 末层) ?? '', 深度 + 1)",
    to: '        ? []',
    tests: 目标测试,
  },
  {
    name: 'M5 `find -exec` 的内层看不见（其余内层照旧）',
    file: SCAN,
    from: "  if (program === 'find') return find内层命令(tokens)",
    to: "  if (program === 'find') return undefined",
    tests: 目标测试,
  },
  {
    name: 'M6 deny 不再优先（外层 allow 规则能盖住内层 deny）',
    file: POLICY,
    from: "        if (rule.action === 'deny') return { rule, 段: s }",
    to: "        if (rule.action !== 'deny') return { rule, 段: s }",
    tests: 目标测试,
  },
  {
    name: 'M7 自动放行不看"动态词"（`cat x > /etc/f` 会被自动放行）',
    file: SCAN,
    from: '    !段.动态 &&',
    to: '    true &&',
    tests: 目标测试,
  },
  {
    name: 'M8 自动放行不看"提权包装"（`sudo grep x f` 会被自动放行）',
    file: SCAN,
    from: '    !段.提权 &&',
    to: '    true &&',
    tests: 目标测试,
  },
  {
    name: 'M9 档位 gate 一律判放（"一律"型：连应当问的也放）',
    file: POLICY,
    from: '      if (!bashAutoApprove(getProfile(), config, 只读安全 ? 段s[0]!.program : undefined)) {',
    to: '      if (false) {',
    tests: 目标测试,
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 跑 vitest，**同时收 stdout 与 stderr**（断言错走 stderr；只收 stdout 会让「真红」判成假红）。 */
function 跑(tests) {
  const cmd = `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检 ────────────────────────────────────────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
console.log(`✓ 基线绿（${目标.join(' ')}）——开始跑 ${muts.length} 条变异\n`)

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
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）——**脚本自身失败**，须与「判据不灵」区分开`)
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
      `${真红 ? '✓' : '✗'} ${m.name}：退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原逐字节一致 ${还原一致 ? '✓' : '✗'}（${原始sha.slice(0, 8)}）`,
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
