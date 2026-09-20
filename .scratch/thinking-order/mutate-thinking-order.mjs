// 变异验证（思考块顺序 = 先想后答，2026-09-20）：三处接线每条都要能被违反样本打红。
// 规矩（CLAUDE.md）：闸不能红等于没闸；锚点必须真命中且唯一、红必须是**它该红的那条**、
// 失配=记败并停、还原后逐字节一致。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const 计划 = 'packages/core/src/agent/request-step.ts'
const UI = 'packages/server/src/ui.ts'
const 测 = 'packages/core/test/agent/runner.test.ts packages/core/test/agent/thinking-roundtrip.test.ts packages/server/test/ui.test.ts'
const 文件 = [计划, UI]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 变异 = [
  {
    名: '① 工具轮退回旧序（reasoning 追加在末尾——渲染时「思考」掉到正文下面）',
    文件: 计划,
    找: "        const content: ContentPart[] = [\n          ...reasoningPart,\n          ...(response.content ? [{ type: 'text' as const, text: response.content }] : []),\n          ...toolCallParts,\n        ]",
    换为: "        const content: ContentPart[] = [\n          ...(response.content ? [{ type: 'text' as const, text: response.content }] : []),\n          ...toolCallParts,\n          ...reasoningPart,\n        ]",
    该红: /reasoning 必须是 content 的第一个分片|先想后答/,
  },
  {
    名: '② 正文轮退回旧序（正文在前、reasoning 在后）',
    文件: 计划,
    找: "        content: [\n          ...(response.reasoning !== undefined && response.reasoning !== ''\n            ? [{ type: 'reasoning' as const, text: response.reasoning }]\n            : []),\n          { type: 'text', text: response.content },\n        ],",
    换为: "        content: [\n          { type: 'text', text: response.content },\n          ...(response.reasoning !== undefined && response.reasoning !== ''\n            ? [{ type: 'reasoning' as const, text: response.reasoning }]\n            : []),\n        ],",
    该红: /reasoning 排在正文之前/,
  },
  {
    名: '③ 页面渲染两趟顺序颠倒（正文趟在前、Think 块在后——历史会话仍旧「思考在底部」）',
    文件: UI,
    找: "      parts.forEach(function (part) {\n        if (part.type !== 'reasoning') return",
    换为: "      parts.forEach(function (part) {\n        if (part.type === 'reasoning') return",
    该红: /Think 块先画/,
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
