import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 把「模型座位」那一整块（loadModels / switchModel / onchange）换成自绘菜单实现。
 * **CRLF 感知**：本文件是 CRLF，第一版拿 `'\n  }\n'` 找函数结尾 → `indexOf` 返 -1 → 切点算成 4
 * （后果是「插入了新块、旧块没删」，文件里两份实现）。所以这里显式按 `\r\n` 找。
 */
const p = 'packages/server/src/ui.ts'
let s = readFileSync(p, 'utf8')
const 锚 = '模型 + 提供方下拉（spec/session-model.md 呈现侧'
const 起 = s.lastIndexOf('/**', s.indexOf(锚))
const 止头 = s.indexOf("$('model').onchange", 起)
if (起 < 0 || 止头 < 0) { console.error('锚没找到'); process.exit(3) }
// 该函数的结尾：其后第一处「行首两个空格 + }」的行
const m = /\r?\n  \}(\r?\n)/.exec(s.slice(止头))
if (m === null) { console.error('找不到 onchange 的结尾'); process.exit(3) }
const 止 = 止头 + m.index + m[0].length
const 旧块 = s.slice(起, 止)
// 阳性核对：要删的这段必须真的含这些（否则切点算错了）
for (const k of ['function loadModels()', 'function switchModel(', "sel选中项()"]) {
  if (!旧块.includes(k)) { console.error('待删区间不含：' + k + '（切点算错了）'); process.exit(3) }
}
const 新块 = readFileSync('.scratch/ui-scale/model-menu-js.txt', 'utf8')
writeFileSync(p, s.slice(0, 起) + 新块 + s.slice(止))
console.log('已替换：旧 ' + 旧块.split('\n').length + ' 行 → 新 ' + 新块.split('\n').length + ' 行')
