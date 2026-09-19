// 变异验证：R24（工具来源注册表 / 合并收口）的每道门都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const ASM = 'packages/core/src/plugin/assembly.ts'
const CLI = 'packages/cli/src/cli-shared.ts'
const 文件 = [ASM, CLI]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 70)}`)
  return s.replace(找, 换为)
}

const 接线测 = 'packages/core/test/plugin/wiring.test.ts packages/core/test/plugin/tools.test.ts'
const 会话测 = 'packages/cli/test/session-setup.test.ts'

const 变异 = [
  {
    名: 'R24①core 不做合并（插件工具整批丢掉）',
    文件: ASM,
    测: 接线测,
    改: 换('const tools: readonly Tool[] = mergeTools(input.builtinTools, ctx.pluginTools.list())', 'const tools: readonly Tool[] = [...input.builtinTools]'),
  },
  {
    名: 'R24②合并**不做撞名判定**（插件工具悄悄覆盖内置 = 绕过安全面）',
    文件: ASM,
    测: 接线测,
    改: 换('const tools: readonly Tool[] = mergeTools(input.builtinTools, ctx.pluginTools.list())', 'const tools: readonly Tool[] = [...input.builtinTools, ...ctx.pluginTools.list()]'),
  },
  {
    名: 'R24③载体又自己 mergeTools（drift 复活）★',
    文件: CLI,
    测: 接线测,
    改: 换('  const tools = [...plugins.tools]', '  const tools = mergeTools(assembly.tools, plugins.tools)'),
  },
  {
    名: 'R24④escalate 工具落不到交出去的那份列表（模型看不到升级能力）★',
    文件: CLI,
    测: 会话测,
    // 单行锚点（这个仓是 CRLF，多行锚点会栽）。等价于原缺陷：push 的目标不是最终那份 list
    改: 换('    assembly.tools.push(createEscalationTool(esc.escalation, input.confirm))', '    void createEscalationTool(esc.escalation, input.confirm)'),
  },
]

const 跑 = (测) => {
  try {
    const out = execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  for (const m of 变异) {
    writeFileSync(m.文件, m.改(原[m.文件]))
    const { 码, out } = 跑(m.测)
    const 红 = 码 !== 0
    if (!红) 全红 = false
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 尾 = 跑(`${接线测} ${会话测}`)
  console.log(`\n已还原：逐字节一致 = ${文件.every((f) => readFileSync(f, 'utf8') === 原[f])}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
