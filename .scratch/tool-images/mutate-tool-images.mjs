// 变异验证（spec/mcp-client.md 演进节：工具结果的图进请求）：三道门都要能被违反样本打红。
// 规矩（CLAUDE.md）：闸不能红等于没闸；锚点必须真命中、红必须是**它该红的那条**、还原后逐字节一致。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const 图 = 'packages/core/src/agent/tool-images.ts'
const 组装 = 'packages/core/src/agent/to-llm.ts'
const 测 = 'packages/core/test/agent/tool-images.test.ts'
const 文件 = [图, 组装]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 变异 = [
  {
    名: '① 能力门被拆（没声明视觉也照发）',
    文件: 图,
    找: '    if (!opts.vision) {',
    换为: '    if (false) {',
    该红: /一张都不读、都不发|未声明视觉/,
  },
  {
    名: '② 张数上限被拆（超了也发）',
    文件: 图,
    找: '      if (已附 >= maxCount) {',
    换为: '      if (false) {',
    该红: /张数上限/, // 这条用例是专门为「只有张数上限拦得住」补的（原用例先被体积上限拦下 ⇒ 变异②假绿）
  },
  {
    名: '③ 整轮收尾的附图消息不再产出（模型永远收不到图）',
    文件: 组装,
    找: '    if (toolImages !== undefined) {',
    换为: '    if (false) {',
    该红: /整轮工具消息之后一条 user 消息|内容是\*\*内容块数组\*\*/,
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
    if (次数 !== 1) throw new Error(`锚点命中 ${次数} 次（期望 1）：${m.找}`)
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
