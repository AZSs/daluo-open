// 统计 endpointRoutes 表项按前缀分组，供 spec/web-routing.md 的迁移记录写实数（原表里是迁移前的 ~ 估计）。
import { readFileSync } from 'node:fs'

const src = readFileSync('packages/server/src/server.ts', 'utf8')
const 起 = src.indexOf('const endpointRoutes = createRouteTable([')
if (起 < 0) throw new Error('找不到 endpointRoutes 定义')
const 止 = src.indexOf('\n  ])', 起)
if (止 < 0) throw new Error('找不到 endpointRoutes 结尾')

const 段 = src.slice(起, 止)
const 路径 = [...段.matchAll(/^ {6}path: '([^']+)'/gm)].map((m) => m[1])
const 方法 = [...段.matchAll(/^ {6}method: '([^']+)'/gm)].map((m) => m[1])
const 授权 = [...段.matchAll(/^ {6}auth: '([^']+)'/gm)].map((m) => m[1])
console.log(`表项：path=${路径.length} method=${方法.length} auth=${授权.length}`)

const 组 = (p) => {
  const s = p.replace(/^\//, '').split('/')[0]
  if (p === '/health' || p === '/auth') return 'A 免认证'
  if (['chat', 'live', 'interrupt', 'queue', 'answer'].includes(s)) return 'B 对话/中断'
  if (['sessions', 'page', 'search', 'trajectory', 'models', 'session-rename', 'session-fork', 'session-archive', 'session-unarchive', 'session-title', 'feedback', 'commands', 'command'].includes(s)) return 'C 会话面'
  if (['workspace', 'workspaces', 'fs-dirs', 'files', 'file', 'refs', 'git', 'tasks', 'task-stop', 'file-content', 'file-write'].includes(s)) return 'D 工作区面'
  if (s.startsWith('provider') || s.startsWith('plugin') || s === 'templates') return 'E 提供商/模板'
  if (s.startsWith('terminal') || s === 'upload' || s.startsWith('attachment')) return 'F 终端/上传'
  return 'G 其余'
}

const 计数 = new Map()
for (const p of 路径) 计数.set(组(p), (计数.get(组(p)) ?? 0) + 1)
for (const k of [...计数.keys()].sort()) console.log(`  ${k}: ${计数.get(k)}`)

const 授权分布 = new Map()
for (const a of 授权) 授权分布.set(a, (授权分布.get(a) ?? 0) + 1)
console.log('auth 分布：', [...授权分布].map(([k, v]) => `${k}=${v}`).join(' '))

const 方法分布 = new Map()
for (const m of 方法) 方法分布.set(m, (方法分布.get(m) ?? 0) + 1)
console.log('method 分布：', [...方法分布].map(([k, v]) => `${k}=${v}`).join(' '))

// 顶层派发分支残留（应 0）
const 顶层 = src.split('\n').filter((l) => /^ {6}if \(.*url\.pathname ===/.test(l)).length
console.log(`顶层派发分支残留：${顶层}`)

// G 组里都是谁（记录用）
console.log('G 组明细：', 路径.filter((p) => 组(p) === 'G 其余').join(' '))
