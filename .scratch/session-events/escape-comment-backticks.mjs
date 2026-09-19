// 根因：我的逆变换把"非法转义"还原成了**裸**反引号，而模板体（uiHtml 的返回值 / UI_JS）里必须写 `\``。
// 规则化修：**纯注释行**里"前面没有反斜杠的反引号"一律补上转义。
// （注释行在模板外时多一个 `\`` 只是文本上多一撇，无害；模板内则是必须——check:templates 逐处会报。）
import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/ui.ts'
const 行 = readFileSync(p, 'utf8').split('\n')
let 数 = 0
const 明细 = []
for (let i = 0; i < 行.length; i++) {
  const l = 行[i]
  const t = l.trimStart()
  const 是注释 = t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')
  if (!是注释 || !l.includes('`')) continue
  const 后 = l.replace(/(?<!\\)`/g, '\\`')
  if (后 !== l) {
    行[i] = 后
    数 += 1
    if (明细.length < 12) 明细.push(`${i + 1}: ${t.slice(0, 70)}`)
  }
}
writeFileSync(p, 行.join('\n'))
console.log(`补转义 ${数} 行：`)
for (const d of 明细) console.log('  ' + d)
