// 变异验证：R10（run 注册表）的每道门都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const REG = 'packages/core/src/agent/run-registry.ts'
const SRV = 'packages/server/src/server.ts'
const 文件 = [REG, SRV]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 70)}`)
  return s.replace(找, 换为)
}

const 单测 = 'packages/core/test/agent/run-registry.test.ts'
const 端测 = 'packages/server/test/runs.test.ts'

const 变异 = [
  { 名: 'R10①收尾不幂等（后到的终止原因覆盖先到的）', 文件: REG, 测: 单测, 改: 换("    if (旧.status !== 'running') return // 已经收过尾：幂等，不覆盖第一个终止原因", '') },
  { 名: 'R10②cancel 不管是否已取消过都回 true（假装成功）', 文件: REG, 测: 单测, 改: 换('    if (abort === undefined || abort.signal.aborted) return { cancelled: false, record: 命中 }', '    if (abort === undefined) return { cancelled: false, record: 命中 }') },
  { 名: 'R10③列表不按时间倒序（界面按它排）', 文件: REG, 测: 单测, 改: 换('      .sort((a, b) => b.startedAtMs - a.startedAtMs)', '') },
  { 名: 'R10④忽略 principal 过滤（R5 绑定失效）', 文件: REG, 测: 单测, 改: 换('      .filter((r) => (filter.principalId === undefined ? true : r.principalId === filter.principalId))', '') },
  { 名: 'R10⑤runningOf 变成永远 false', 文件: SRV, 测: 端测, 改: 换("const runningOf: SessionRunningOf = (file) => runs.list({ status: 'running' }).some((r) => r.logFile === file)", 'const runningOf: SessionRunningOf = () => false') },
  { 名: 'R10⑥run 不登记（端点永远查不到）★', 文件: SRV, 测: 端测, 改: 换('          本run = runs.start({', '          本run = undefined; void ({') },
  { 名: 'R10⑦被取消的 run 标成 failed（终止原因说谎）★', 文件: SRV, 测: 端测, 改: 换("                ? { status: 'cancelled' }", "                ? { status: 'failed' }") },
  { 名: 'R10⑧/runs/:id 认不出也回 200', 文件: SRV, 测: 端测, 改: 换("        if (run === undefined) return json(404, { error: `没有这个 run：${params.id}`, code: 'not-found' })", '        void run') },
  { 名: 'R10⑨?mine=1 不过滤（所有人的 run 都回给"我"）', 文件: SRV, 测: 端测, 改: 换("          ...(mine ? { principalId: ctx.principal?.id ?? 'local' } : {}),", '') },
  { 名: 'R10⑩status 不校验（拼错的静默当没过滤）', 文件: SRV, 测: 端测, 改: 换('        if (status !== null && !(合法状态 as readonly string[]).includes(status)) {', '        if (false) {') },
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
  const 尾 = 跑(`${单测} ${端测}`)
  console.log(`\n已还原：逐字节一致 = ${文件.every((f) => readFileSync(f, 'utf8') === 原[f])}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
