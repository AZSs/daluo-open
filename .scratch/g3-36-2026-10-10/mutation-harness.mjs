/**
 * G3-36（进程内状态逐条声明豁免）变异验证。
 *
 * 被测的「实现」= 守卫的两半：**检测器**（在测试文件里）+ **注册表**（src）。
 * 变异分两组：M1–M4 打检测器（让它漏报/误报/返空），M5–M7 打注册表（漏登/幽灵/空理由）。
 * 真红口径见文件头 ⑤：退出码非 0 且目标测试跑过且输出含 `AssertionError`。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const T = 'packages/core/test/session/in-process-state.test.ts'
const S = 'packages/core/src/session/in-process-state.ts'

const muts = [
  {
    name: 'M1 检测器漏 R1（模块级 let 不再识别）',
    file: T,
    from: '      if (let式?.[1] !== undefined) {',
    to: '      if (let式?.[1] !== undefined && false) {',
    tests: [T],
  },
  {
    name: 'M2 检测器 R2 去掉「被改写」判据（见容器就报）',
    file: T,
    from: "        if (被改写(源, n, 'container')) 出.push({ file: f, symbol: n })",
    to: '        出.push({ file: f, symbol: n })',
    tests: [T],
  },
  {
    name: 'M3 检测器整体返空（文件表不迭代）',
    file: T,
    from: '  for (const f of 文件表) {',
    to: '  for (const f of [] as string[]) {',
    tests: [T],
  },
  {
    name: 'M4 检测器容器改写方法表打错（.set( 不再算改写）',
    file: T,
    from: "形态 === 'container' ? '(add|delete|set|clear)'",
    to: "形态 === 'container' ? '(addX|clearX)'",
    tests: [T],
  },
  {
    name: 'M5 注册表把一条 file 写错（清单自证 + 正向穷尽）',
    file: S,
    from: "    file: 'packages/core/src/agent/async-agent.ts',",
    to: "    file: 'packages/core/src/agent/async-agent-X.ts',",
    tests: [T],
  },
  {
    name: 'M6 注册表塞一条幽灵（反向穷尽）',
    file: S,
    from: 'export const IN_PROCESS_STATE: readonly InProcessStateEntry[] = [\n',
    to:
      'export const IN_PROCESS_STATE: readonly InProcessStateEntry[] = [\n'
      + "  { file: 'packages/core/src/agent/ghost.ts', symbol: '幽灵', kind: 'cache', why: '幽灵条目（反向穷尽判据）。' },\n",
    tests: [T],
  },
  {
    name: 'M7 注册表一条 why 掏空（声明成文）',
    file: S,
    from: "    why: '惰性单例的 BackgroundRegistry（同 async-agent 的豁免语义）：重启后任务表为空，不影响任何会话真相。',",
    to: "    why: '短',",
    tests: [T],
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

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
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上，不许过',
)
process.exit(全红 ? 0 : 1)
