/**
 * 把 `packages/core/src/terminal/ansi.ts` **内联**成 UI_JS 里的一段（生成区段）。
 *
 * **为什么要有这个脚本**：ANSI 渲染只有页面用得上，但逻辑必须单一来源——core 那份有判据
 * （`packages/core/test/terminal/ansi.test.ts` 拿真字节跑）。所以：源在 core，页面用生成区段，
 * 另有一条判据断言「生成区段 == 用当前 core 源剥类型后的产物」（杜绝漂移）。
 *
 * 用法：node .scratch/dsh-style-port/port-ansi.mjs [--check]
 *   --check 只比对，不写（判据/CI 用）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const SRC = 'packages/core/src/terminal/ansi.ts'
// 2026-09-21：页面三段从 9177 行的 `ui.ts` 拆开，内联副本（`ansi-core` 标记）落在页面 JS 那一段
const TARGET = 'packages/server/src/ui/js.ts'
const START = '/* ansi-core:start'
const END = '/* ansi-core:end */'

/** 取生成区段的正文（含标记行本身）。 */
export function generatedBlock() {
  const raw = readFileSync(SRC, 'utf8')
  const js = stripTypeScriptTypes(raw, { mode: 'strip' })
    // **先把行尾统一成 LF**：本机检出（autocrlf）的 ansi.ts 是 CRLF，`stripTypeScriptTypes` 会把 CR 留着，
    // 于是「空行」成了 `'  \r'`（缩进 + 回车）而不是 `''`，生成区段便与文件里的空行对不上。
    // 这步必须在下面 split('\n') **之前**——缩进与空行判断都依赖它。
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // 去掉 export 关键字（UI_JS 里是同一个函数作用域）
    .replace(/^export /gm, '')
    .trimEnd()
  // **按模板字面量转义**：UI_JS 本身是一个 `` 字符串，里面的反斜杠、反引号、`${` 都会被外层吃掉
  // （本项目栽过多次：`'\n'` 被煮成真换行让整页静默失效）。顺序要紧：先反斜杠，再反引号与 `${`。
  const escaped = js.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
  return [
    `  ${START} —— **生成区段，别手改**（源：${SRC}；生成器：.scratch/dsh-style-port/port-ansi.mjs）。`,
    '     终端文本 → 带颜色的行：SGR 状态机 + 回车/退格/擦行的光标重放 + token 配色。',
    '     判据钉住「这一段 == 用当前 core 源剥类型后的产物」（改 core 就得重跑生成器）。 */',
    escaped.split('\n').map((l) => (l === '' ? '' : `  ${l}`)).join('\n'),
    `  ${END}`,
  ].join('\n')
}

const ui = readFileSync(TARGET, 'utf8')
const from = ui.indexOf(START)
const to = ui.indexOf(END)
if (from < 0 || to < 0) throw new Error(`${TARGET} 里没有 ansi-core 标记`)
/**
 * **按目标文件的行尾风格落盘**：`stripTypeScriptTypes` 只回 LF，而 Windows 检出（`core.autocrlf=true`）
 * 的目标文件是 CRLF。不做这步的话两件事都会坏：①比对**只看行尾就报漂移**（于是本机恒红、
 * 而 Linux/CI 绿——假红把真漂移淹掉）；②生成器一旦真跑，会把 LF 行灌进 CRLF 文件，把它变成混合行尾。
 * 行尾归一化**只用于拼接**：内容（剥类型后的正文）仍是逐字节比，改 core 照样红。
 */
const EOL = ui.includes('\r\n') ? '\r\n' : '\n'
const 块 = generatedBlock().slice(2).replace(/\r?\n/g, EOL)
const next = ui.slice(0, from) + 块 + ui.slice(to + END.length)
if (process.argv.includes('--check')) {
  if (next !== ui) {
    console.error('❌ 生成区段与 core 源不一致——跑 node .scratch/dsh-style-port/port-ansi.mjs')
    process.exit(1)
  }
  console.log('✅ 生成区段与 core 源一致')
} else {
  writeFileSync(TARGET, next)
  console.log('✅ 已写入生成区段')
}
