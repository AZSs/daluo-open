// G3-38 勘察探针 v2：精化检测器（去注释行 + 排除 `function ` 定义处）⇒ 逐文件「读入口集合」。
// 只读、不写盘。跑法：node .scratch/g3-38-2026-10-10/probe-truth-readers.mjs
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

const 仓根 = '/Users/zhangzhi/Documents/myproject/daluo'
const 第一方 = ['core', 'server', 'cli', 'protocol']

/** 读入口闭集（顺序固定，便于比对）。 */
export const 读入口 = ['loadEventsDetailed', 'loadEvents', 'readTailEvents', 'EventLog.restore', 'replayFile']

/** 去注释行（行级启发式：整行注释 / 块注释内容行 / 行尾注释）。偏保守、只少报注释不误删代码。 */
function 去注释(源) {
  return 源
    .split('\n')
    .map((行) => {
      const t = 行.trimStart()
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return ''
      const i = 行.indexOf('//')
      if (i >= 0 && 行[i - 1] !== ':') return 行.slice(0, i)
      return 行
    })
    .join('\n')
}

/** 检测器：给定文件表与读源码，返回 `file → 该文件出现的读入口集合`。 */
function 检测读真相(文件表, 读) {
  const 出 = new Map()
  for (const f of 文件表) {
    const 源 = 去注释(读(f).replaceAll('\r\n', '\n'))
    const 命中 = new Set()
    for (const 名 of 读入口) {
      const 前界 = 名.includes('.') ? '' : '(?<!function )'
      const 正则 = new RegExp(`${前界}${名.replace('.', '\\.')}\\(`, 'g')
      if (正则.test(源)) 命中.add(名)
    }
    if (命中.size > 0) 出.set(f, 读入口.filter((n) => 命中.has(n)))
  }
  return 出
}

async function* 走(dir) {
  let ents
  try {
    ents = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of ents) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* 走(p)
    else if (e.isFile() && p.endsWith('.ts') && !p.endsWith('.d.ts')) yield p
  }
}

const 文件表 = []
for (const 包 of 第一方) for await (const f of 走(join(仓根, 'packages', 包, 'src'))) 文件表.push(relative(仓根, f))
文件表.sort()

const 读 = (f) => readFile(join(仓根, f), 'utf8')
const 缓存 = new Map()
const 读2 = (f) => {
  if (!缓存.has(f)) throw new Error('同步读未预载：' + f)
  return 缓存.get(f)
}
for (const f of 文件表) 缓存.set(f, await 读(f))

const 结果 = 检测读真相(文件表, 读2)
console.log('=== 读入口闭集 ===')
console.log(' ', 读入口.join(' / '))
console.log(`\n=== 检测器实测：${结果.size} 个文件 ===`)
for (const [f, es] of [...结果].sort()) console.log(`  ${f}\n      [${es.join(', ')}]`)
console.log(`\n入口出现总次数（文件×入口 计入）: ${[...结果.values()].reduce((a, es) => a + es.length, 0)}`)
console.log(`扫描面文件数: ${文件表.length}`)
