// 变异验证脚手架（G3-34 单事件体积上限，spec/event-size-limit.md）
// 逐条变异实现 → 跑判据 → 要求**全真红**：退出码非 0 且目标测试跑过 且 输出含 AssertionError。
// 用法：node .scratch/g3-34-2026-10-09/mutation-harness.mjs
//
// ⚠️ 本脚本**零文件删除**（不用 `unlinkSync`）：本机 app 会话有 safe-delete shim
//    （按 turn 累积 50 次删除即 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`），逐条变异 × 十几条会撞上，
//    且**崩在「还原」与「删备份」之间会留下变异态文件**。改成「原文写仓外 + 内存还原 ⇒ 零删除」。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const REPO = '/Users/zhangzhi/Documents/myproject/daluo'
const BAK_DIR = '/Users/zhangzhi/Documents/myproject/daluo-handoff/_g3-34-mutbak'
const TEST = 'packages/core/test/session/storage/event-size.test.ts'
const F_JSONL = 'packages/core/src/session/storage/jsonl.ts'
const F_ELOG = 'packages/core/src/session/event-log.ts'

mkdirSync(BAK_DIR, { recursive: true })

/** 每条：{ id, file, edits:[{锚,换}], 说明 }（同一条可含多处替换，如 M14 要挪检查位置）。 */
const muts = [
  {
    id: 'M0',
    file: null,
    edits: [],
    说明: '基线自检（不变异，应全绿）',
  },
  {
    id: 'M1',
    file: F_JSONL,
    edits: [{ 锚: 'return EVENT_MAX_BYTES_BY_TYPE[type] ?? DEFAULT_EVENT_MAX_BYTES', 换: 'return DEFAULT_EVENT_MAX_BYTES' }],
    说明: 'eventMaxBytes 不查表（载荷型也按默认）',
  },
  {
    id: 'M2',
    file: F_JSONL,
    edits: [{ 锚: 'export const DEFAULT_EVENT_MAX_BYTES = 64 * 1024', 换: 'export const DEFAULT_EVENT_MAX_BYTES = 16 * 1024 * 1024' }],
    说明: '默认上限放宽到 16 MiB',
  },
  {
    id: 'M3',
    file: F_JSONL,
    edits: [{ 锚: 'export const PAYLOAD_EVENT_MAX_BYTES = 2 * 1024 * 1024', 换: 'export const PAYLOAD_EVENT_MAX_BYTES = 64 * 1024' }],
    说明: '载荷型上限收紧到 64 KiB',
  },
  {
    id: 'M4',
    file: F_JSONL,
    edits: [{ 锚: 'return EVENT_MAX_BYTES_BY_TYPE[type] ?? DEFAULT_EVENT_MAX_BYTES', 换: 'return EVENT_MAX_BYTES_BY_TYPE[type] as number' }],
    说明: '未知类型不落默认（返回 undefined）',
  },
  {
    id: 'M5',
    file: F_JSONL,
    edits: [{ 锚: 'if (bytes > limit) throw new EventTooLargeError(type, bytes, limit)', 换: 'if (bytes >= limit) throw new EventTooLargeError(type, bytes, limit)' }],
    说明: '边界符号 > 改 >=（恰好等于上限也被拒）',
  },
  {
    id: 'M6',
    file: F_JSONL,
    edits: [{ 锚: 'if (bytes > limit) throw new EventTooLargeError(type, bytes, limit)', 换: 'if (bytes > limit * 2) throw new EventTooLargeError(type, bytes, limit)' }],
    说明: '判定放宽 2 倍',
  },
  {
    id: 'M7',
    file: F_JSONL,
    edits: [{ 锚: 'const bytes = Buffer.byteLength(serializeEvent(event), \'utf8\') - 1', 换: 'const bytes = Buffer.byteLength(JSON.stringify(event), \'utf8\')' }],
    说明: '口径不含 $sha256（少 28 字节）',
  },
  {
    id: 'M8',
    file: F_JSONL,
    edits: [{ 锚: 'const bytes = Buffer.byteLength(serializeEvent(event), \'utf8\') - 1', 换: 'const bytes = serializeEvent(event).length - 1' }],
    说明: '口径用字符数（不是字节）',
  },
  {
    id: 'M9',
    file: F_JSONL,
    edits: [{ 锚: 'if (bytes > limit) throw new EventTooLargeError(type, bytes, limit)', 换: 'if (bytes > limit && false) throw new EventTooLargeError(type, bytes, limit)' }],
    说明: '永不抛（判定失效）',
  },
  {
    id: 'M10',
    file: F_JSONL,
    edits: [{ 锚: "this.name = 'EventTooLargeError'", 换: "this.name = 'Error'" }],
    说明: '错误 name 改错（消费方无法判定）',
  },
  {
    id: 'M11',
    file: F_JSONL,
    edits: [{ 锚: '实际 ${bytes} 字节 > 上限 ${limit} 字节', 换: '实际 ${bytes} 字节 > 上限（略）' }],
    说明: '错误消息不含上限',
  },
  {
    id: 'M12',
    file: F_JSONL,
    edits: [{ 锚: 'return appendLines(file, events.map((e) => serializeEvent(assertEventSize(e))), expected)', 换: 'return appendLines(file, events.map((e) => serializeEvent(e)), expected)' }],
    说明: '批量路径去掉检查（绕过口）',
  },
  {
    id: 'M13',
    file: F_ELOG,
    edits: [{ 锚: 'const parsed = SessionEvent.safeParse(assertEventSize(event))', 换: 'const parsed = SessionEvent.safeParse(event)' }],
    说明: 'EventLog.append 去掉检查',
  },
  {
    id: 'M14',
    file: F_ELOG,
    edits: [
      { 锚: 'const parsed = SessionEvent.safeParse(assertEventSize(event))', 换: 'const parsed = SessionEvent.safeParse(event)' },
      { 锚: '    this.events.push(deepFreeze(event))', 换: '    this.events.push(deepFreeze(event))\n    assertEventSize(event)' },
    ],
    说明: '检查挪到内存推进之后（拒收时内存已前进）',
  },
  {
    id: 'M15',
    file: F_JSONL,
    edits: [{ 锚: "const type = typeof raw === 'string' ? raw : ''", 换: "const type = 'tool/result'" }],
    说明: '类型取法错（一律按载荷型判）',
  },
  {
    id: 'M16',
    file: F_JSONL,
    edits: [{ 锚: "  'tool/result': PAYLOAD_EVENT_MAX_BYTES,", 换: "  'tool/result': 12345," }],
    说明: '覆盖表里混进第二个数字',
  },
  {
    id: 'M17',
    file: F_JSONL,
    edits: [{ 锚: '  return event\n}', 换: '  return { ...event }\n}' }],
    说明: 'assertEventSize 返回同型新对象（不再是 fluent）',
  },
]

/** 应用变异：返回**原文**（还原用）；原文同时写一份到仓外（进程被杀也能恢复）。 */
function 应用(file, edits) {
  const path = `${REPO}/${file}`
  const 原文 = readFileSync(path, 'utf8')
  writeFileSync(`${BAK_DIR}/${file.replaceAll('/', '_')}`, 原文)
  let s = 原文
  for (const { 锚, 换 } of edits) {
    const n = s.split(锚).length - 1
    if (n !== 1) throw new Error(`锚点不唯一（命中 ${n} 处）：${锚.slice(0, 70)}`)
    s = s.replace(锚, () => 换) // 函数形式：替换串里的 $ 不做特殊解释
  }
  writeFileSync(path, s)
  return 原文
}

function 还原(file, 原文) {
  writeFileSync(`${REPO}/${file}`, 原文)
}

function 跑() {
  try {
    const out = execSync(`npx vitest run ${TEST}`, { cwd: REPO, encoding: 'utf8', stdio: 'pipe' })
    return { code: 0, out }
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

const 真红 = (r) => r.code !== 0 && r.out.includes('event-size.test.ts') && r.out.includes('AssertionError')

const results = []
let allOk = true
for (const m of muts) {
  let r
  if (m.file === null) {
    r = 跑()
  } else {
    const 原文 = 应用(m.file, m.edits)
    try {
      r = 跑()
    } finally {
      还原(m.file, 原文)
    }
  }
  const 摘要 = (r.out.match(/Tests {2}[^\n]*/) ?? ['(无 Tests 汇总行)'])[0].trim()
  const 绿 = m.id === 'M0' ? r.code === 0 && !r.out.includes('AssertionError') : 真红(r)
  if (!绿) allOk = false
  results.push({ m, r, 摘要, 绿 })
  console.log(
    `${绿 ? '✓' : '✗'} ${m.id} exit=${r.code} | ${摘要} | ${m.说明}` +
      (m.id === 'M0' ? '' : ` | AssertionError=${r.out.includes('AssertionError')}`),
  )
}

console.log('')
if (allOk) {
  console.log(`全部变异真红（M0 基线绿 + ${muts.length - 1} 条各以断言失败变红）`)
} else {
  const 坏 = results.filter((x) => !x.绿).map((x) => x.m.id)
  console.log(`✗ 有变异不过真红：${坏.join(', ')}`)
}
process.exit(allOk ? 0 : 1)
