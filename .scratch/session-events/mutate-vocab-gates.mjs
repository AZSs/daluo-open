// 变异验证：R25（标签不参与派生 + 事件词表封闭）的每道门都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const FOLD = 'packages/core/src/session/fold.ts'
const SCHEMA = 'packages/core/src/session/event/schema.ts'
const LABELS = 'packages/core/src/session/labels.ts'
const 文件 = [FOLD, SCHEMA, LABELS]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 60)}`)
  return s.replace(找, 换为)
}

const 测 = 'packages/core/test/session/session-labels.test.ts'

const 变异 = [
  {
    名: 'R25①**标签进了 fold 态**（会顺着 state 流进决策链）★',
    文件: FOLD,
    测,
    改: 换(
      "    case 'session/labels':",
      "    case 'session/labels':\n      ;(state as unknown as { labels?: unknown }).labels = event.labels",
    ),
  },
  {
    名: 'R25②标签分支**落进 default**（"故意不处理"与"没处理"混同）',
    文件: FOLD,
    测,
    改: 换("    case 'session/labels':", ''),
  },
  {
    名: 'R25③`fold` 的 `never` 穷尽检查拿掉（选①就等于自愿换掉它）★',
    文件: FOLD,
    测,
    改: 换('      const _exhaustive: never = event', '      const _exhaustive = event as never'),
  },
  {
    名: 'R25④事件联合**开了个未知口子**（z.unknown 进联合 = 变开放）★',
    文件: SCHEMA,
    测,
    改: 换('  SessionArchivedSchema,', '  z.unknown(),\n  SessionArchivedSchema,'),
  },
  {
    名: 'R25⑤事件对象加 `.passthrough()`（未知字段也留下 ⇒ 封闭性松了）',
    文件: SCHEMA,
    测,
    改: (s) => {
      // 给 labels 事件挂 `.passthrough()`（合法 zod：`extend()` 回的是 ZodObject）——
      // 表达"未知字段也原样留着"，正是那条结构闸要防的松口子。
      // **上一版写错了**：加在 `z.record(...).refine(...)` 后面（record 没有 passthrough）⇒
      // 文件在导入期就崩，报"Tests no tests"——红的理由不对，等于没验。
      const re = /(export const SessionLabelsSchema = BaseEventSchema\.extend\(\{[\s\S]*?\n\}\))/
      if (!re.test(s)) throw new Error('锚点没找到（SessionLabelsSchema）')
      return s.replace(re, '$1.passthrough()')
    },
  },
  {
    名: 'R25⑥标签上限拿掉（无界字段 = 给日志开后门）',
    文件: LABELS,
    测,
    改: 换("  if (条.length > MAX_LABELS) throw new SessionLabelError(`标签最多 ${MAX_LABELS} 条（收到 ${条.length} 条）`)", ''),
  },
  {
    名: 'R25⑦`labelsOf` 改成**第一条**说了算（与 upsert 语义不符）',
    文件: LABELS,
    测,
    改: 换("    if (e.type === 'session/labels') 当前 = e.labels", "    if (e.type === 'session/labels' && Object.keys(当前).length === 0) 当前 = e.labels"),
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
