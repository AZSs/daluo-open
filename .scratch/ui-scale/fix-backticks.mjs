import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 把 UI_JS / uiHtml 两个模板字符串**内部**未转义的反引号转义掉。
 *
 * 为什么需要它：`ui.ts` 里这两块是模板字符串，注释里随手写的 \`xxx\` 会把字面量当场截断，
 * 报出的却是几百行之外的语法错（我这一天在这个文件上踩了 5 次）。规则很简单：
 * **除了开头与结尾那两个，其余反引号一律要转义**——里面合法的模板字面量本来就都写成 `\\\``。
 */
const p = process.argv[2] ?? 'packages/server/src/ui.ts'
const src = readFileSync(p, 'utf8')
const BT = String.fromCharCode(96)
const BS = String.fromCharCode(92)
const out = []
let 修的 = 0
let i = 0
while (i < src.length) {
  const ch = src[i]
  // 找模板字符串的开头：`= ` 后紧跟反引号（本文件里那两处都是这个形状）
  if (ch === BT && /[=:(,]\s*$/.test(out.slice(-8).join(''))) {
    // 找到与它配对的收尾反引号（行首那个）
    let j = i + 1
    while (j < src.length) {
      if (src[j] === BT && src[j - 1] === '\n') break
      if (src[j] === BT && src[j - 1] === BS) { j += 1 } // 已转义，跳过
      j += 1
    }
    if (j >= src.length) { console.error('找不到配对的收尾反引号'); process.exit(3) }
    const body = src.slice(i + 1, j)
    const 修后 = body.replace(new RegExp('(^|[^' + BS + BS + '])' + BT, 'g'), (m, pre) => pre + BS + BT)
    修的 += (body.split(BT).length - 修后.split(BT).length) + (修后.split(BT).length - body.split(BT).length) + (body.match(new RegExp('(^|[^' + BS + BS + '])' + BT, 'g'))?.length ?? 0)
    out.push(BT, 修后, BT)
    i = j + 1
    continue
  }
  out.push(ch)
  i += 1
}
const 结果 = out.join('')
if (结果 !== src) {
  writeFileSync(p, 结果)
  console.log('已修 ' + p + '：转义了模板字符串内部未转义的反引号')
} else {
  console.log('无需修：' + p)
}
