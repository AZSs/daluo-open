import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 修 `migrate-routes.mjs` 的表尾判定：**CRLF 感知 + 找不到就抛**。
 *
 * 为什么要有这条：第一版拿 `'  ])'` 精确比，而本文件是 CRLF（`'  ])\r'`）⇒ `findIndex` 返 -1
 * ⇒ `if (i === 表尾)` 永不成立 ⇒ **删了 56 条分支、一条表项都没插**（整个派发只剩空表，
 * 193 条判据当场红）。教训与这轮反复出现的是同一个：**CRLF 上的精确字符串比较**。
 * 现在再加一道「找不到就抛」——静默不插比插错更难查。
 */
const p = '.scratch/ui-scale/migrate-routes.mjs'
const s = readFileSync(p, 'utf8')
const 旧 = "const 表尾 = lines.findIndex((l) => l.replace(/$/, '') === '  ])')"
const 新 = "const 表尾 = lines.findIndex((l) => l.replace(/\\r$/, '') === '  ])')\n"
  + "if (表尾 < 0) throw new Error('找不到 endpointRoutes 的收尾行（`  ])`）——**不许静默不插**')"
if (!s.includes(旧)) { console.error('没匹配到：' + JSON.stringify(旧)); process.exit(3) }
writeFileSync(p, s.replace(旧, 新))
console.log('已修：CRLF 感知 + 找不到就抛')
