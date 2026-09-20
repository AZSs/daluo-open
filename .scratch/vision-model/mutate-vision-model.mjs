// 变异验证（视觉位跟换模型，spec/mcp-client.md 决议节）：三道接线每条都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const CLIENT = 'packages/core/src/llm/client.ts'
const ENV = 'packages/core/src/llm/env.ts'
const CLI = 'packages/cli/src/user-config.ts'
const 测 = 'packages/core/test/llm/vision-model.test.ts packages/cli/test/user-config.test.ts'
const 文件 = [CLIENT, ENV, CLI]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 变异 = [
  {
    名: '① supportsVision 忽略模型表（退回只读兜底——换模型不换能力位的旧世界）',
    文件: CLIENT,
    找: '    const perModel = this.config.visionByModel?.[this.config.model]\n    return perModel !== undefined ? perModel : this.config.vision === true',
    换为: '    return this.config.vision === true',
    该红: /模型条目赢|跟换/,
  },
  {
    名: '② cli 不再编模型表（面板的勾静默丢失——归一化白名单同款风险）',
    文件: CLI,
    找: "  if (declaredVision.length > 0) out.DALUO_LLM_VISION_MODELS = declaredVision.map((m) => `${m.name}=${m.vision === true ? '1' : '0'}`).join(',')",
    换为: '  void declaredVision',
    该红: /编成表|MODELS/,
  },
  {
    名: '③ env 表解析宽容坏条目（「写错了」悄悄变成「没声明」）',
    文件: ENV,
    找: '    if (m === null) throw new Error(`DALUO_LLM_VISION_MODELS 格式：模型=1|0 逗号分隔（坏条目：${JSON.stringify(item)}）`)',
    换为: '    if (m === null) continue',
    该红: /坏条目要抛/,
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
    if (次数 !== 1) throw new Error(`锚点命中 ${次数} 次（期望 1）：${m.找.slice(0, 60)}`)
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
