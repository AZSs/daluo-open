// 变异验证：本轮三处布局改动的判据都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const UI = 'packages/server/src/ui.ts'
const 原 = readFileSync(UI, 'utf8')

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 60)}`)
  return s.replace(找, 换为)
}

const 变异 = [
  { 名: '①摘要改回 dsh 的右对齐', 改: 换('text-align:left;padding-left:10px;', 'text-align:right;') },
  { 名: '②短会话贴底拿掉（首个孩子不吃 auto）', 改: 换('#stream > :first-child{margin-top:auto}', '') },
  { 名: '③改用 justify-content:flex-end（溢出滚不回去的写法）', 改: 换('#stream > :first-child{margin-top:auto}', '#stream{justify-content:flex-end}') },
  { 名: '④气泡 min-width 拿掉（单字符又变圆形徽章）', 改: 换('padding:10px 16px;min-width:4.5em;', 'padding:10px 16px;') },
]

const 跑 = () => {
  try {
    const out = execSync('npx vitest run packages/server/test/ui-dsh-metrics.test.ts --reporter=basic', { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  for (const m of 变异) {
    writeFileSync(UI, m.改(原))
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    if (!红) 全红 = false
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(UI, 原)
  }
} finally {
  writeFileSync(UI, 原)
  const 尾 = 跑()
  console.log(`\n已还原：逐字节一致 = ${readFileSync(UI, 'utf8') === 原}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗')
}
