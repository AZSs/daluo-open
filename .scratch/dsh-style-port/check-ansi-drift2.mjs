// 判定 ansi-core 生成区段漂移的归属：
// ① 用 git cat-file --filters 拿「HEAD 在本机 autocrlf 下原始检出后的字节」，自己跟自己比 —— 若已不一致，
//    那这条判据在本机 pristine 检出上就是红的（= 与我的改动无关）。
// ② 工作树现状（= 跑 --check 的那一对）。
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const SRC = 'packages/core/src/terminal/ansi.ts'
const START = '/* ansi-core:start'
const END = '/* ansi-core:end */'

function 生成块(srcRaw) {
  const js = stripTypeScriptTypes(srcRaw, { mode: 'strip' }).replace(/^export /gm, '').trimEnd()
  const escaped = js.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
  return [
    `  ${START} —— **生成区段，别手改**（源：${SRC}；生成器：.scratch/dsh-style-port/port-ansi.mjs）。`,
    '     终端文本 → 带颜色的行：SGR 状态机 + 回车/退格/擦行的光标重放 + token 配色。',
    '     判据钉住「这一段 == 用当前 core 源剥类型后的产物」（改 core 就得重跑生成器）。 */',
    escaped.split('\n').map((l) => (l === '' ? '' : `  ${l}`)).join('\n'),
    `  ${END}`,
  ].join('\n')
}

function 判(label, ui, src) {
  const from = ui.indexOf(START)
  const to = ui.indexOf(END)
  if (from < 0 || to < 0) return console.log(`${label}：无标记，跳过`)
  const next = ui.slice(0, from) + 生成块(src).slice(2) + ui.slice(to + END.length)
  const 同 = next === ui
  console.log(`${label}：${同 ? '✅ 一致' : '❌ 不一致（漂移）'}`)
  if (!同) {
    let i = 0
    while (i < Math.min(next.length, ui.length) && next[i] === ui[i]) i++
    console.log(`   首处差异在第 ${ui.slice(0, i).split('\n').length} 行`)
    console.log(`   现场 = ${JSON.stringify(ui.slice(i, i + 70))}`)
    console.log(`   复算 = ${JSON.stringify(next.slice(i, i + 70))}`)
  }
}

const 行尾 = (s) => `CRLF=${(s.match(/\r\n/g) ?? []).length} 裸LF=${(s.match(/(?<!\r)\n/g) ?? []).length}`

const 基线Ui = readFileSync('.scratch/ansi-baseline/ui.ts', 'utf8')
const 基线Src = readFileSync('.scratch/ansi-baseline/ansi.ts', 'utf8')
console.log(`① 基线字节（git cat-file --filters HEAD，= 本机原始检出）：ui.ts ${行尾(基线Ui)} / ansi.ts ${行尾(基线Src)}`)
判('   基线 ui.ts vs 基线 ansi.ts', 基线Ui, 基线Src)

const 工Ui = readFileSync('packages/server/src/ui.ts', 'utf8')
const 工Src = readFileSync(SRC, 'utf8')
console.log(`② 工作树：ui.ts ${行尾(工Ui)} / ansi.ts ${行尾(工Src)}`)
判('   工作树 ui.ts vs 工作树 ansi.ts', 工Ui, 工Src)
判('   工作树 ui.ts vs 基线 ansi.ts', 工Ui, 基线Src)
判('   基线 ui.ts vs 工作树 ansi.ts', 基线Ui, 工Src)
