/**
 * `daluo doctor`（`spec/doctor.md`）的 kill matrix —— 一次性脚本（`.scratch/` 下，不入库）。
 *
 * 纪律同 `~/.workbuddy/skills/daluo-landing-slice/scripts/mutation-harness.mjs`：
 * ① 锚点必须唯一（≠1 当场报「脚本自身失败」）；② 还原用备份覆盖 + sha256 逐字节比对；
 * ③ 同时收 stdout/stderr（断言错走 stderr）；④ **真红三条件**：退出码非 0 ∧ 目标测试跑过 ∧ 输出含 `AssertionError`；
 * ⑤ 0 号基线自检（未变异先跑，不绿 exit 2）。
 *
 * 另：每条打印**实际变红的那几条判据**（从 vitest 输出里抠 `FAIL … > …` 行），
 * 免得在注释里凭印象写「M4 打判据②」。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const T = ['packages/cli/test/doctor.test.ts']

const muts = [
  {
    name: 'M1 全局记忆落点去掉 create:false（doctor 会 mkdir 出配置根）',
    file: 'packages/cli/src/doctor.ts',
    from: "{ kind: 'memory', label: 'memory/global', path: globalMemoryFile(ctx.configHome, { create: false }) },",
    to: "{ kind: 'memory', label: 'memory/global', path: globalMemoryFile(ctx.configHome) },",
  },
  {
    name: 'M2 项目记忆落点去掉 create:false（doctor 会 mkdir 出 cwd/.daluo）',
    file: 'packages/cli/src/doctor.ts',
    from: 'path: projectMemoryFile(ctx.cwd, { create: false }) },',
    to: 'path: projectMemoryFile(ctx.cwd) },',
  },
  {
    name: 'M3 落点表删掉 workspace（覆盖守卫该抓）',
    file: 'packages/cli/src/doctor.ts',
    from: "    { kind: 'workspace', label: 'workspace', path: globalWorkspaceRegistryFile(ctx.configHome, { create: false }) },\n",
    to: '',
  },
  {
    name: 'M4 退出码把 warn 也算 fail（doctor 变成门）',
    file: 'packages/cli/src/doctor.ts',
    from: "return checks.some((c) => c.status === 'fail') ? EXIT.error : EXIT.ok",
    to: "return checks.some((c) => c.status !== 'ok') ? EXIT.error : EXIT.ok",
  },
  {
    name: 'M5 config-dir 的 fail 判定失效（同名文件顶掉目录不再报错）',
    file: 'packages/cli/src/doctor.ts',
    from: "    status: configKind === 'other' ? 'fail' : 'ok',",
    to: "    status: 'ok',",
  },
  {
    name: 'M6 坏设置文件被吞成 ok（正是该检查要抓的静默退化）',
    file: 'packages/cli/src/doctor.ts',
    from: "      status: 'fail',\n      detail: `${file}（读不出来 / 不是合法 JSON：${error instanceof Error ? error.message : String(error)}）`,",
    to: "      status: 'ok',\n      detail: `${file}（读不出来 · 用缺省）`,",
  },
  {
    name: 'M7 Node 下限与 package.json 漂移',
    file: 'packages/cli/src/doctor.ts',
    from: "export const MIN_NODE_VERSION = '22.18.0'",
    to: "export const MIN_NODE_VERSION = '22.0.0'",
  },
  {
    name: 'M8 会话数把非 .jsonl 也算进去',
    file: 'packages/cli/src/doctor.ts',
    from: "return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).length",
    to: 'return readdirSync(dir).length',
  },
  {
    name: 'M9 位置参数 / 未知选项不拒（静默忽略）',
    file: 'packages/cli/src/doctor.ts',
    from: '  const 多余 = [...parsed.positional, ...[...parsed.flags].map((f) => `--${f}`)]\n  if (多余.length > 0) {',
    to: '  const 多余: string[] = []\n  if (多余.length > 0) {',
  },
  {
    name: 'M10 sessions-dir 缺失报 ok（存在性自我实现的反面）',
    file: 'packages/cli/src/doctor.ts',
    from: "    status: sessionsKind === 'dir' ? 'ok' : sessionsKind === 'missing' ? 'warn' : 'fail',",
    to: "    status: sessionsKind === 'other' ? 'fail' : 'ok',",
  },
  {
    name: 'M11 落点行永远标「存在」（存在性不如实）',
    file: 'packages/cli/src/doctor.ts',
    from: "${l.exists ? '存在' : '缺失'}",
    to: '存在',
  },
  {
    name: 'M12 compareSemver 比较方向反转（node 判定失效）',
    file: 'packages/cli/src/doctor.ts',
    from: 'if (x !== y) return x < y ? -1 : 1',
    to: 'if (x !== y) return x < y ? 1 : -1',
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

function 跑(tests) {
  const cmd = `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

/** 从 vitest 输出里抠出实际变红的判据名（`FAIL  <file> > <describe> > <it>`）。 */
function 红判据(输出) {
  return 输出
    .split('\n')
    .filter((l) => /^\s*(FAIL|×|✗)\s/.test(l) || /\bfailed\b/.test(l))
    .map((l) => l.replace(/^\s*/, '').replace(/\s*>\s*$/,''))
}

// ── 0 号：基线自检 ─────────────────────────────────────────────
const 基线 = 跑(T)
const 基线跑过 = T.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
const 基线摘要 = 基线.输出.split('\n').find((l) => /Tests\s+/.test(l)) ?? ''
console.log(`✓ 基线绿：${T.join(' ')} —— ${基线摘要.trim()}；开始跑 ${muts.length} 条变异\n`)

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
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）——**脚本自身失败**`)
      全红 = false
      copyFileSync(backup, path)
      continue
    }
    writeFileSync(path, 文本.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑(T)
    copyFileSync(backup, path)
    const 断言红 = 输出.includes('AssertionError')
    const 目标跑过 = T.every((t) => 输出.includes(t))
    const 还原一致 = 原始sha === sha(path)
    const 真红 = 退出码 !== 0 && 目标跑过 && 断言红
    if (!真红) 全红 = false
    console.log(`${真红 ? '✓' : '✗'} ${m.name}`)
    console.log(`    退出码 ${退出码} · 目标跑过 ${目标跑过 ? '✓' : '✗'} · 断言失败 ${断言红 ? '有' : '无'} · 还原一致 ${还原一致 ? '✓' : '✗'}（${原始sha.slice(0, 8)}）`)
    for (const l of 红判据(输出).slice(0, 12)) console.log(`    ↳ ${l}`)
    console.log('')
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
console.log(全红 ? '\n全部变异真红（每条都让目标判据以断言失败变红）' : '\n有变异没到「真红」的标准 —— 判据不灵或变异没打到语义上，不许过')
process.exit(全红 ? 0 : 1)
