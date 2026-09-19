// 变异验证：R14（run ↔ 业务实体关联）的每道门都要能被违反样本打红。
// 规矩（CLAUDE.md）：闸不能红等于没闸；变异无效 / 红得不对要如实记。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const REG = 'packages/core/src/agent/run-registry.ts'
const SRV = 'packages/server/src/server.ts'
const 文件 = [REG, SRV]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 80)}`)
  return s.replace(找, 换为)
}

const 单测 = 'packages/core/test/agent/run-registry.test.ts'
const 端测 = 'packages/server/test/runs.test.ts'

// 每条锚点都限制在**单行**（本仓 CRLF：多行锚点里的 \n 对不上 \r\n，本条已栽过 6 次）
const 变异 = [
  { 名: 'R14①core 忽略 meta 过滤（查谁都回全部）', 文件: REG, 测: 单测, 改: 换('      .filter((r) => (filter.meta === undefined ? true : Object.entries(filter.meta).every(([k, v]) => r.meta?.[k] === v)))', '      .filter(() => true)') },
  { 名: 'R14②core 子集匹配用 some（一对中就算中）', 文件: REG, 测: 单测, 改: 换('      .filter((r) => (filter.meta === undefined ? true : Object.entries(filter.meta).every(([k, v]) => r.meta?.[k] === v)))', '      .filter((r) => (filter.meta === undefined ? true : Object.entries(filter.meta).some(([k, v]) => r.meta?.[k] === v)))') },
  { 名: 'R14③core 只看键在不在、不比值', 文件: REG, 测: 单测, 改: 换('r.meta?.[k] === v', 'r.meta?.[k] !== undefined') },
  { 名: 'R14④/chat 的显式 meta 被丢掉（写不进去）', 文件: SRV, 测: 端测, 改: 换('            chat.meta !== undefined ? chat.meta : Object.keys(会话标签).length > 0 ? 会话标签 : undefined', '            undefined') },
  { 名: 'R14⑤缺省不回落会话标签（信封断了）', 文件: SRV, 测: 端测, 改: 换('            chat.meta !== undefined ? chat.meta : Object.keys(会话标签).length > 0 ? 会话标签 : undefined', '            chat.meta') },
  { 名: 'R14⑥`meta: {}` 当成"没给"（显式清空失效）', 文件: SRV, 测: 端测, 改: 换('chat.meta !== undefined ? chat.meta : Object.keys(会话标签).length > 0', 'chat.meta !== undefined && Object.keys(chat.meta).length > 0 ? chat.meta : Object.keys(会话标签).length > 0') },
  { 名: 'R14⑦?meta= 解析出来却不过滤', 文件: SRV, 测: 端测, 改: 换('          ...(Object.keys(metaQuery).length > 0 ? { meta: metaQuery } : {}),', '') },
  { 名: 'R14⑧没有 `=` 也放行（宽容匹配）', 文件: SRV, 测: 端测, 改: 换('          if (i <= 0) return json(400, { error: `meta 要写成 k=v（收到 ${JSON.stringify(pair)}）`, code: \'bad-request\' })', '          if (false) return json(400, { error: `meta 要写成 k=v（收到 ${JSON.stringify(pair)}）`, code: \'bad-request\' })') },
  { 名: 'R14⑨同键两值：后一个赢（不报错，静默换查询）', 文件: SRV, 测: 端测, 改: 换('          if (Object.prototype.hasOwnProperty.call(metaQuery, k)) {', '          if (false) {') },
  { 名: 'R14⑩按**最后**一个 `=` 切分（URL 值被切坏）', 文件: SRV, 测: 端测, 改: 换("          const i = pair.indexOf('=')", "          const i = pair.lastIndexOf('=')") },
  { 名: 'R14⑪查询不走上限校验（33 对静默用）', 文件: SRV, 测: 端测, 改: 换('            assertLabelsOk(metaQuery)', '            void metaQuery') },
  { 名: 'R14⑫/chat 的 meta 值不校验类型（宽容转换）', 文件: SRV, 测: 端测, 改: 换('              if (typeof v !== \'string\') return json(400, { error: `meta 值必须是字符串：${k}`, code: \'bad-request\' })', '              void v') },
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
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → 退出码 ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 尾 = 跑(`${单测} ${端测}`)
  console.log(`\n已还原：逐字节一致 = ${文件.every((f) => readFileSync(f, 'utf8') === 原[f])}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
