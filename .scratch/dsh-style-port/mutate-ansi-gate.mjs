// 变异验证：改 ansi.ts 的**内容**（不是行尾），--check 必须红——证明上面两处归一化只吞了行尾差，没吞内容差。
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const SRC = 'packages/core/src/terminal/ansi.ts'
const 原文 = readFileSync(SRC, 'utf8')

const 样本 = [
  { 名: '改一个颜色码', 找: "'#f14c4c'", 换: "'#f14c4d'" },
  { 名: '改一个 token 名', 找: 'error', 换: 'err0r' },
]

function 跑check() {
  try {
    execFileSync('node', ['.scratch/dsh-style-port/port-ansi.mjs', '--check'], { stdio: 'pipe' })
    return 0
  } catch (e) {
    return e.status ?? 1
  }
}

try {
  console.log(`基线：--check 退出码 = ${跑check()}（期望 0）`)
  for (const s of 样本) {
    if (!原文.includes(s.找)) {
      console.log(`【${s.名}】锚点 ${s.找} 不在 ansi.ts 里，跳过`)
      continue
    }
    writeFileSync(SRC, 原文.replace(s.找, s.换))
    const 码 = 跑check()
    console.log(`【${s.名}】--check 退出码 = ${码}（期望非 0）${码 === 0 ? '  ✗✗ 闸没红——归一化把内容差也吞了' : ''}`)
  }
} finally {
  writeFileSync(SRC, 原文)
  const 还原 = readFileSync(SRC, 'utf8') === 原文
  console.log(`已还原 ansi.ts：逐字节一致 = ${还原}；还原后 --check = ${跑check()}（期望 0）`)
}
