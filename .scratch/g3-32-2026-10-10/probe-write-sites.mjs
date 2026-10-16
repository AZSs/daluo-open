import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const 仓根 = process.cwd()
const 第一方面 = ['packages/core/src', 'packages/server/src', 'packages/cli/src', 'packages/protocol/src']

function 列目录(相对目录) {
  const 出 = []
  const 走 = (绝对) => {
    for (const 名 of readdirSync(绝对)) {
      const p = join(绝对, 名)
      if (statSync(p).isDirectory()) 走(p)
      else if (名.endsWith('.ts')) 出.push(relative(仓根, p))
    }
  }
  走(join(仓根, 相对目录))
  return 出
}

function 去注释(源) {
  return 源.split('\n').map((行) => {
    const 首 = 行.trimStart()
    if (首.startsWith('//') || 首.startsWith('*') || 首.startsWith('/*')) return ''
    const 位 = 行.indexOf('//')
    if (位 >= 0 && 行[位 - 1] !== ':') return 行.slice(0, 位)
    return 行
  }).join('\n')
}

const 写盘正则 = /\b(?:writeFile|appendFile|createWriteStream)\(/g
const 文件表 = 第一方面.flatMap(列目录)
console.log('扫描面 .ts 文件数 =', 文件表.length)
const 出 = []
let 总 = 0
for (const f of 文件表) {
  const 源码 = 去注释(readFileSync(join(仓根, f), 'utf8').replaceAll('\r\n', '\n'))
  const 命中 = 源码.match(写盘正则)
  if (命中) { 出.push([f, 命中.length]); 总 += 命中.length }
}
出.sort((a, b) => a[0].localeCompare(b[0]))
for (const [f, n] of 出) console.log(String(n).padStart(2), f)
console.log('写盘文件数 =', 出.length, ' 调用点总数 =', 总)
