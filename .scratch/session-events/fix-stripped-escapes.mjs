// 修复 strip-comment-backticks 造成的破坏：它把**转义的** `\`` 里的反引号也删了，留下孤立反斜杠，
// 于是模板字面量里出现 `\u`/`\a` 这类非法转义 ⇒ esbuild 语法错误。
//
// 逆变换只作用于**纯注释行**，且**转义感知**：把"孤立反斜杠 + 非法转义字符"还原成反引号。
// 为什么这是确定的：在模板字面量里 `\` + 非转义字符本来就非法 ⇒ 那种形态只可能是我删出来的。
// 合法的那些一个都不碰：`\\` `\n` `\r` `\t` `\b` `\f` `\v` `\0` `\'` `\"` `\$` `\`` 以及 `\xNN` / `\uNNNN` / `\u{...}`。
import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/ui.ts'
const 行 = readFileSync(p, 'utf8').split('\n')

const 十六 = (c) => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
const 简易转义 = new Set(['n', 'r', 't', 'b', 'f', 'v', '0', '\\', '`', '$', "'", '"', '\n', '\r'])

/** 这个反斜杠是**合法转义的开头**吗？ */
function 合法转义(s, i) {
  const 下 = s[i + 1]
  if (下 === undefined) return false
  if (简易转义.has(下)) return true
  if (下 === 'x') return 十六(s[i + 2]) && 十六(s[i + 3])
  if (下 === 'u') {
    if (s[i + 2] === '{') return s.indexOf('}', i + 3) > i + 3
    return 十六(s[i + 2]) && 十六(s[i + 3]) && 十六(s[i + 4]) && 十六(s[i + 5])
  }
  return false
}

let 还原 = 0
const 明细 = []
for (let i = 0; i < 行.length; i++) {
  const l = 行[i]
  const t = l.trimStart()
  if (!(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))) continue
  if (!l.includes('\\')) continue
  let 出 = ''
  let 动 = false
  for (let j = 0; j < l.length; j++) {
    const c = l[j]
    if (c === '\\' && !合法转义(l, j)) {
      出 += '`'
      动 = true
      continue
    }
    出 += c
  }
  if (动) {
    行[i] = 出
    还原 += 1
    明细.push(`${i + 1}: ${出.trim().slice(0, 72)}`)
  }
}
writeFileSync(p, 行.join('\n'))
console.log(`还原了 ${还原} 行：`)
for (const d of 明细) console.log('  ' + d)
