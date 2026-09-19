// 变异验证：覆盖门与提问呈现的判据都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const UI = 'packages/server/src/ui.ts'
const SCHEMA = 'packages/core/src/session/event/schema.ts'
const 文件 = [UI, SCHEMA]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 60)}`)
  return s.replace(找, 换为)
}

const 测 = 'packages/server/test/event-render-coverage.test.ts'

const 变异 = [
  {
    名: '①新事件类型不表态（只加进 schema、渲染器不管）⇒ 会印原始 type ★',
    文件: SCHEMA,
    测,
    改: 换('  SessionArchivedSchema,', "  BaseEventSchema.extend({ type: z.literal('domain/record-linked'), recordId: z.string() }),\n  SessionArchivedSchema,"),
  },
  {
    名: '②把 session/labels 的表态拿掉（log-only 事件又开始画行）',
    文件: UI,
    测,
    改: 换("if (ev.type === 'session/labels' || ev.type === 'session/renamed' || ev.type === 'session/archived') return", ''),
  },
  {
    名: '③模型提问的分支拿掉（又落成一行原始 type）★',
    文件: UI,
    测,
    改: 换("    if (ev.type === 'ask/requested' && ev.kind === 'question') return showAskQuestion(ev.id, ev.question)", ''),
  },
  {
    名: '④提问不写答案字段（POST 里没有 answer ⇒ 服务端收不到答案）',
    文件: UI,
    测,
    改: 换('body: JSON.stringify({ session: current, id: id, answer: text })', 'body: JSON.stringify({ session: current, id: id })'),
  },
  {
    名: '⑤一个 metaOf 标签拿掉（回到印原始 type）',
    文件: UI,
    测,
    改: 换("    if (ev.type === 'team/task') return '团队任务：'", "    if (false) return '团队任务：'"),
  },
]

const 跑 = () => {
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
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    if (!红) 全红 = false
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 尾 = 跑()
  console.log(`\n已还原：逐字节一致 = ${文件.every((f) => readFileSync(f, 'utf8') === 原[f])}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
