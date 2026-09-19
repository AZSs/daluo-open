import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 把 `server.ts` 里剩下的 56 个顶层派发 `if` **搬进 endpointRoutes 表**，并删掉那段链。
 *
 * 形状勘察（survey-routes.mjs）决定三处特判：
 * 1. `GET /sessions` **两条**（一条带 `grouped=1` 谓词）——if 链靠顺序，表只能命中一条 ⇒ **合并**
 *    成一条：谓词那条当 `if (…) { … }` 守卫放前面，另一条跟后面（顺序不变）。
 * 2. `ANY /provider | /provider/test`、`POST /sessions/rename | archive | delete`：一分支多路径 ⇒ 展开多条。
 * 3. 其余：一分支一路径。
 *
 * 处理器体**逐字保留**（只把 `url`/`method` 从 `ctx` 取）。
 *
 * **CRLF 教训（这轮栽了两次）**：本文件与 server.ts 都是 CRLF，任何「行内容精确比较」都要先剥
 * `\r`（第一版拿 `'  ])'` 比 ⇒ `findIndex` 返 -1 ⇒ **删了分支却没插表项**，193 条判据当场红）。
 * 现在补一道「找不到就抛」——**静默不插比插错更难查**。
 */
const p = 'packages/server/src/server.ts'
const lines = readFileSync(p, 'utf8').split('\n')
const 剥CR = (l) => l.replace(/\r$/, '')

/** 从 `if (` 所在行起，返回 { 条件, 结束行, 体 }。 */
function 切分支(起行) {
  let 深 = 0, 扫 = 起行, 条件止 = -1, 条件 = ''
  let 开始扫 = lines[起行].indexOf('if (') + 3
  outer: for (; 扫 < lines.length; 扫 += 1) {
    const cur = lines[扫]
    for (let k = 扫 === 起行 ? 开始扫 : 0; k < cur.length; k += 1) {
      const c = cur[k]
      条件 += c
      if (c === '(') 深 += 1
      else if (c === ')') { 深 -= 1; if (深 === 0) { 条件止 = k; break outer } }
    }
    条件 += ' '
  }
  const 尾 = lines[扫].slice(条件止 + 1)
  if (/^\s*\{/.test(尾)) {
    let d = 0, 体起 = -1, 体止 = -1
    for (let i = 扫; i < lines.length && 体止 < 0; i += 1) {
      const cur = lines[i]
      let 引号 = null
      for (let k = 0; k < cur.length; k += 1) {
        const c = cur[k]
        if (引号 !== null) { if (c === '\\') { k += 1; continue } if (c === 引号) 引号 = null; continue }
        if (c === "'" || c === '"' || c === '`') { 引号 = c; continue }
        if (c === '{') { if (d === 0) 体起 = i; d += 1 }
        else if (c === '}') { d -= 1; if (d === 0) { 体止 = i; break } }
      }
    }
    if (体起 < 0 || 体止 < 0) throw new Error('花括号没配上（第 ' + (起行 + 1) + ' 行）')
    const 内 = []
    for (let i = 体起; i <= 体止; i += 1) {
      let t = lines[i]
      if (i === 体起) t = t.slice(t.indexOf('{') + 1)
      if (i === 体止) t = t.slice(0, t.lastIndexOf('}'))
      内.push(t)
    }
    while (内.length > 0 && 内[0].trim() === '') 内.shift()
    while (内.length > 0 && 内[内.length - 1].trim() === '') 内.pop()
    return { 条件, 结束行: 体止, 体: 内.join('\n') }
  }
  // 单语句：扫到该语句的 `;`（跟踪括号与引号）
  let d2 = 0, 体 = '', 止 = -1
  for (let i = 扫; i < lines.length && 止 < 0; i += 1) {
    const cur = lines[i]
    let 引号 = null
    for (let k = i === 扫 ? 条件止 + 1 : 0; k < cur.length; k += 1) {
      const c = cur[k]
      if (引号 !== null) { if (c === '\\') { k += 1; continue } if (c === 引号) 引号 = null; continue }
      if (c === "'" || c === '"' || c === '`') { 引号 = c; continue }
      if (c === '(' || c === '[' || c === '{') d2 += 1
      else if (c === ')' || c === ']' || c === '}') d2 -= 1
      if (c === ';' && d2 === 0) { 止 = i; 体 += c; break }
      体 += c
    }
    if (止 < 0) 体 += '\n'
  }
  if (止 < 0) throw new Error('单语句没找到 `;`（第 ' + (起行 + 1) + ' 行）')
  return { 条件, 结束行: 止, 体: 体.split('\n').filter((l) => l.trim() !== '').join('\n').trim() }
}

const 分支们 = []
for (let i = 0; i < lines.length; i += 1) {
  if (!/^ {6}if \(.*url\.pathname ===/.test(lines[i])) continue
  const b = 切分支(i)
  const 方法们 = [...b.条件.matchAll(/method === '([A-Z]+)'/g)].map((m) => m[1])
  const 路径们 = [...b.条件.matchAll(/url\.pathname === '([^']*)'/g)].map((m) => m[1])
  const 谓词 = [...b.条件.matchAll(/url\.searchParams\.get\('([^']+)'\) === '([^']*)'/g)].map((m) => [m[1], m[2]])
  分支们.push({
    起: i, 止: b.结束行,
    方法: 方法们.length === 1 ? 方法们[0] : 'ANY',
    路径们, 谓词, 体: b.体,
  })
}
if (分支们.length !== 56) throw new Error('分支数不对：' + 分支们.length + '（勘察时是 56）')

const 项 = []
const 用掉 = new Set()
for (const b of 分支们) {
  if (b.路径们.length === 1 && b.路径们[0] === '/sessions' && b.谓词.length > 0) {
    const 后 = 分支们.find((x) => x !== b && x.路径们.length === 1 && x.路径们[0] === '/sessions')
    if (后 === undefined) throw new Error('找不到 /sessions 的另一条')
    用掉.add(后)
    const 条件 = b.谓词.map(([k, v]) => `url.searchParams.get('${k}') === '${v}'`).join(' && ')
    项.push({ 方法: 'GET', 路径: '/sessions', 体: `    if (${条件}) {\n${b.体}\n    }\n${后.体}` })
    continue
  }
  if (用掉.has(b)) continue
  for (const 路 of b.路径们) 项.push({ 方法: b.方法, 路径: 路, 体: b.体 })
}
console.log('分支 ' + 分支们.length + ' 条 → 表项 ' + 项.length + ' 条')

const 要删 = new Set()
for (const b of 分支们) for (let i = b.起; i <= b.止; i += 1) 要删.add(i)

// 表项插入点 = endpointRoutes 数组的收尾行（**剥 CR 再比**）
const 表尾 = lines.findIndex((l) => 剥CR(l) === '  ])')
if (表尾 < 0) throw new Error('找不到 endpointRoutes 的收尾行（`  ])`）——**不许静默不插**')

const 输出 = []
let 插了 = 0
for (let i = 0; i < lines.length; i += 1) {
  if (i === 表尾) {
    for (const t of 项) {
      输出.push('    {')
      输出.push(`      method: '${t.方法}',`)
      输出.push(`      path: '${t.路径}',`)
      输出.push("      auth: 'cookie', // 迁移前它在全局 cookie 闸门之后——按路由声明后语义等价")
      输出.push('      run: async (request, ctx) => {')
      输出.push('        const { url, method } = ctx')
      输出.push(t.体)
      输出.push('      },')
      输出.push('    },')
      插了 += 1
    }
  }
  if (要删.has(i)) continue
  输出.push(lines[i])
}
if (插了 !== 项.length) throw new Error('插入条数不对：' + 插了 + ' ≠ ' + 项.length)
writeFileSync(p, 输出.join('\n'))
console.log('已替换：删掉 ' + 要删.size + ' 行分支，插入 ' + 插了 + ' 条表项')
