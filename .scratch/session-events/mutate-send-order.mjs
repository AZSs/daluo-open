// 变异验证：发送时序那三条判据都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const UI = 'packages/server/src/ui.ts'
const 原 = readFileSync(UI, 'utf8')

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 60)}`)
  return s.replace(找, 换为)
}

const 测 = 'packages/server/test/ui-send-order.test.ts'

const 变异 = [
  {
    名: '①又改回"先插运行态、后插我这条"（倒置复发）★',
    改: (s) => {
      // 按**行**操作（这个仓是 CRLF，多行锚点必栽）：把紧跟在 `pendingUserText = prompt` 之后那行
      // `ensureLiveBubble()` 挪到 `var 乐观 = el(...)` 之前。
      const 行 = s.split('\n')
      const p = 行.findIndex((l) => l.trim() === 'pendingUserText = prompt')
      const e = 行.findIndex((l, i) => i > p && l.trim() === 'ensureLiveBubble()')
      const k = 行.findIndex((l) => l.includes('var 乐观 = el'))
      if (p < 0 || e < 0 || k < 0) throw new Error(`锚点异常 p=${p} e=${e} k=${k}`)
      if (!(p < e && k < e)) throw new Error(`形态不是"先插我这条再插运行态"？p=${p} k=${k} e=${e}`)
      行.splice(e, 1)
      行.splice(k, 0, '    ensureLiveBubble()')
      return 行.join('\n')
    },
  },
  {
    名: '②真事件改成"追加"而不是就地认领（倒置重演）',
    改: 换('锚.replaceWith(u)', 'addSeq(u, ev.seq)'),
  },
  { 名: '③发失败不摘乐观节点（没发出去的消息留在流里）', 改: 换("if (!res.ok) { if (pendingUser !== null) { pendingUser.remove(); pendingUser = null } note('失败：'", "if (!res.ok) { note('失败：'") },
  { 名: '④换会话不清指针（指向已摘掉的节点）', 改: 换("    pendingUser = null; pendingUserText = ''", '') },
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
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
