// 变异验证（grep/glob 接 ro 沙箱——「四个直 spawn 缺口」的收口片）：三道接线每条都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const 工具 = 'packages/core/src/agent/tools/grep-glob.ts'
const 策略 = 'packages/core/src/agent/policy.ts'
const 测 = 'packages/core/test/agent/tools/grep-glob.test.ts'
const 文件 = [工具, 策略]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 变异 = [
  {
    名: '① rgExecForm 恒裸跑（围栏接线被删——回到四个直 spawn 缺口的旧世界）',
    文件: 工具,
    找: '  if (ws === undefined) return { command: \'rg\', args: [...argv] }',
    换为: '  void ws\n  return { command: \'rg\', args: [...argv] }',
    该红: /构造器产物|bwrap 只读形状/,
  },
  {
    名: '② policy 不再给只读工具注入 ro 沙箱（注入缝被删）',
    文件: 策略,
    找: '  return {\n    cwd: config.cwd,\n    ...(config.enableBashSandbox ? { sandbox: { workspace: config.cwd, readOnly: true } } : {}),\n  }',
    换为: '  return {}',
    该红: /policy 注入/,
  },
  {
    名: '③ grep 的 pathScoped 声明被删（决策层路径门失效——任意路径又可搜）',
    文件: 工具,
    找: '  pathScoped: true,\n  // 结果预算声明',
    换为: '  // 结果预算声明',
    该红: /路径门|pathScoped/,
  },
]

const 跑 = () => {
  try {
    return { 码: 0, out: execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' }) }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

const 基线 = 跑()
console.log(`基线（未变异）：${基线.码 === 0 ? '✓ 绿' : '✗✗ 基线就红了'}  ${概要(基线.out)}`)
let 全对 = 基线.码 === 0
try {
  for (const m of 变异) {
    const 次数 = 原[m.文件].split(m.找).length - 1
    if (次数 !== 1) {
      全对 = false
      console.log(`✗✗ 锚点失配（命中 ${次数} 次，期望 1）——该变异没跑：${m.名}`)
      break
    }
    writeFileSync(m.文件, 原[m.文件].replace(m.找, m.换为))
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    const 红对 = m.该红.test(out)
    if (!红 || !红对) 全对 = false
    console.log(`${红 && 红对 ? '✓ 红对' : 红 ? '✗✗ 红了但不是该红的那条' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 一致 = 文件.every((f) => readFileSync(f, 'utf8') === 原[f])
  console.log(`\n已还原：逐字节一致 = ${一致}`)
  console.log(全对 ? `结论：${变异.length} 条变异全红、且每条红的正是它该红的判据 ✓` : '结论：有问题，见上面 ✗✗')
}
