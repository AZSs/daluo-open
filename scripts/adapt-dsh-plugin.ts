/**
 * **dsh 社区插件 → 大罗插件：扫描与分类器**（`spec/dsh-plugin-adaptation.md` 决策 1/2）。
 *
 * 为什么需要它：转一个 dsh 插件今天全靠人读（`dsh-boot-animation`、`dsh-codewave-gateway` 两例都是手工），
 * 而「这条属于 A/B/C 哪条车道、缺哪些宿主面」恰好是**能从清单与源码机械判出来**的部分。
 * 把这一步机器化之后，人只需要看报告里的「缺口」清单决定要不要转、按哪条车道转。
 *
 * 判据口径（只认**磁盘上的文件**，不猜上游意图）：
 * - A 页面脚本类：有客户端半、但不用模块加载器/slot（浏览器半是独立 JS）；
 * - B 客户端组件类：客户端半出现 `__ModuleLoader__` / `ctx.slots` / `require('react')`；
 * - C 宿主能力类：宿主半注入或查询了 dsh 宿主服务（agents/sessions/webServer/settings…），
 *   或 import 了 `@deepseek-ai/*`（dsh 运行时依赖；大罗这边必须换掉）。
 * 三面都有 ⇒ `混合`（popo 就是 C+B）。
 *
 * 退出码：0 报告成功（无论属于哪条车道）/ 1 **不是** dsh 插件包（没有 package.json 或没有 `dsh` 段）/
 * 2 用法或路径错误（扫描器自身失效）。
 *
 * 用法：
 *   node scripts/adapt-dsh-plugin.ts scan <插件目录> [--json]
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 转换车道（`spec/dsh-plugin-adaptation.md` §5）。 */
export type 车道 = 'A' | 'B' | 'C' | '混合' | '无'

/** 宿主半的静态面（只认导出与 ctx 用法，不执行插件）。 */
export interface 宿主面 {
  /** `exports['.']` 解析出的入口（相对插件目录）；没有 = null。 */
  入口: string | null
  /** 入口文件行数（读不到 = 0）。 */
  行数: number
  /** `export const inject = [...]` / `ctx.inject([...])` 里声明的服务名（去重保序）。 */
  注入服务: string[]
  /** `lookup(ctx, 'x')` / `ctx.get('x')` 里运行期查询的服务名。 */
  查询服务: string[]
  /** 宿主半 import 的 `@deepseek-ai/*` 包（dsh 运行时依赖，转大罗必须换掉）。 */
  dsh导入: string[]
}

/** 客户端半的静态面。 */
export interface 客户端面 {
  /** `exports['./client']` 解析出的入口；没有 = null。 */
  入口: string | null
  行数: number
  /** 是否用 dsh 的浏览器模块加载器（`window.__ModuleLoader__.load`）。 */
  模块加载器: boolean
  /** 是否 `require('react')`（要宿主提供 React 单例）。 */
  react: boolean
  /** `ctx.slots.inject('x')` / `ctx.slots.register({name:'x'})` 里出现的 slot 名。 */
  slot名: string[]
  /** 客户端半 `require(...)` 的模块名（react 除外）。 */
  require面: string[]
}

/** 一个插件的扫描报告（JSON 可序列化；不给函数、不给推测）。 */
export interface 插件报告 {
  目录: string
  包名: string | null
  版本: string | null
  许可: string | null
  /** 清单里有没有 `dsh` 段（bundle/client）。不是 dsh 插件时其余字段仍给出，便于排查。 */
  是dsh插件: boolean
  清单问题: string[]
  dsh引擎: string | null
  宿主面: 宿主面
  客户端面: 客户端面
  车道: 车道
  /** 转大罗要补的东西（每条都是可执行的一句）。 */
  缺口: string[]
  /** 移植时需要清掉的 dsh 专属字样（品牌/token 前缀），只计数不自动改。 */
  残留: { deepseek品牌: number; dswToken: number }
}

/** dsh 宿主服务 → 大罗现状。只列**确定**映射；不认识的进「无映射」，不硬猜。 */
const 宿主服务映射: Readonly<Record<string, { 目标: string; 现状: '有' | '缺' | '部分' }>> = {
  agents: { 目标: 'pluginHost.runs（注入用户消息 + 跑一轮）', 现状: '缺' },
  sessions: { 目标: 'pluginHost.sessions（读会话/投影）', 现状: '缺' },
  sessionTitle: { 目标: 'pluginHost.sessions（标题）', 现状: '缺' },
  agentDefaultModel: { 目标: 'pluginHost.settings（默认模型）', 现状: '缺' },
  settings: { 目标: 'pluginHost.settings（读设置）', 现状: '缺' },
  tools: { 目标: 'pluginTools（写侧已有；读侧缺）', 现状: '部分' },
  webServer: { 目标: 'pluginHost.routes（注册 HTTP 路由）', 现状: '缺' },
  commands: { 目标: 'pluginHost.commands（斜杠命令注册）', 现状: '缺' },
}

/** 会把插件判成 C 类的 dsh 宿主服务（chat/UI 等纯展示名不算）。 */
const dsh宿主服务 = new Set(Object.keys(宿主服务映射).concat(['session', 'sessionEvents']))

/** 读文本；读不到回 null（报告里不伪装成空文件）。 */
function 读文本(文件: string): string | null {
  try {
    return readFileSync(文件, 'utf8')
  } catch {
    return null
  }
}

/** 行数（末尾换行不算一行；读不到 = 0）。 */
function 行数(text: string | null): number {
  if (text === null || text === '') return 0
  const 干 = text.endsWith('\n') ? text.slice(0, -1) : text
  return 干.split('\n').length
}

/** `exports` 字段可能是字符串、可能是 `{default}`、也可能带 `import/require` 分支——取常见的三种。 */
export function 解析导出(值: unknown): string | null {
  if (typeof 值 === 'string') return 值
  if (typeof 值 === 'object' && 值 !== null) {
    const 记 = 值 as Record<string, unknown>
    for (const 键 of ['default', 'import', 'require', 'node']) {
      const 内 = 记[键]
      if (typeof 内 === 'string') return 内
    }
  }
  return null
}

/** 把入口解析成「插件目录内的绝对路径」；绝对路径原样回去（报告里标出来）。 */
function 绝对入口(目录: string, 入口: string | null): string | null {
  if (入口 === null) return null
  return isAbsolute(入口) ? 入口 : join(目录, 入口)
}

/** 去重保序（报告要可复现：同一份源码两次跑给同一个顺序）。 */
function 去重(项s: readonly string[]): string[] {
  return [...new Set(项s)]
}

/** 从源码里抠 `inject = [...]` / `ctx.inject([...])` 的服务名。 */
export function 读注入服务(源码: string): string[] {
  const 结果: string[] = []
  for (const 匹配 of 源码.matchAll(/(?:export\s+)?(?:const\s+)?inject\s*=\s*\[([^\]]*)\]/g)) 结果.push(...抠字符串(匹配[1] ?? ''))
  for (const 匹配 of 源码.matchAll(/ctx\.inject\(\s*\[([^\]]*)\]/g)) 结果.push(...抠字符串(匹配[1] ?? ''))
  return 去重(结果)
}

/** 抠一段文本里的引号字符串（单双引号都认；只取整串字面量）。 */
function 抠字符串(段: string): string[] {
  return [...段.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '')
}

/** 从源码里抠 `lookup(ctx, 'x')` / `ctx.get('x')` 的查询服务名。 */
export function 读查询服务(源码: string): string[] {
  const 结果: string[] = []
  for (const 匹配 of 源码.matchAll(/lookup\(\s*ctx\s*,\s*['"]([^'"]+)['"]/g)) 结果.push(匹配[1] ?? '')
  for (const 匹配 of 源码.matchAll(/ctx\.get\(\s*['"]([^'"]+)['"]/g)) 结果.push(匹配[1] ?? '')
  return 去重(结果)
}

/** 从客户端半抠 slot 名（`slots.inject('x')` 与 `slots.register({name:'x'})` 两种写法）。 */
export function 读slot名(源码: string): string[] {
  const 结果: string[] = []
  for (const 匹配 of 源码.matchAll(/slots\.inject\(\s*['"]([^'"]+)['"]/g)) 结果.push(匹配[1] ?? '')
  for (const 匹配 of 源码.matchAll(/slots\.register\(\s*\{[^}]*?name:\s*['"]([^'"]+)['"]/gs)) 结果.push(匹配[1] ?? '')
  return 去重(结果)
}

/** 抠 `require('x')` 的模块名。 */
export function 读require面(源码: string): string[] {
  return 去重([...源码.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? ''))
}

/** 抠 `@deepseek-ai/*` 依赖（import 与 require 都算）。 */
export function 读dsh导入(源码: string): string[] {
  const 结果: string[] = []
  for (const 匹配 of 源码.matchAll(/from\s+['"](@deepseek-ai\/[^'"]+)['"]/g)) 结果.push(匹配[1] ?? '')
  for (const 匹配 of 源码.matchAll(/require\(\s*['"](@deepseek-ai\/[^'"]+)['"]\s*\)/g)) 结果.push(匹配[1] ?? '')
  return 去重(结果)
}

/** 扫描一个插件目录。**不执行插件代码**：只读 package.json 与两个入口文件的静态文本。 */
export function 扫描插件(目录: string): 插件报告 {
  const 清单问题: string[] = []
  const 清单文本 = 读文本(join(目录, 'package.json'))
  if (清单文本 === null) {
    清单问题.push('缺 package.json（或读不到）')
  }
  let 清单: Record<string, unknown> = {}
  if (清单文本 !== null) {
    try {
      清单 = JSON.parse(清单文本) as Record<string, unknown>
    } catch {
      清单问题.push('package.json 不是合法 JSON')
    }
  }

  const 导出记 = (typeof 清单.exports === 'object' && 清单.exports !== null ? 清单.exports : {}) as Record<string, unknown>
  const dsh记 = (typeof 清单.dsh === 'object' && 清单.dsh !== null ? 清单.dsh : {}) as Record<string, unknown>
  const 是dsh插件 = dsh记.bundle !== undefined || dsh记.client !== undefined
  if (!是dsh插件 && 清单文本 !== null) 清单问题.push('没有 dsh.bundle / dsh.client 段（不是 dsh 插件包）')
  const 引擎 = (typeof dsh记.engines === 'object' && dsh记.engines !== null ? dsh记.engines : {}) as Record<string, unknown>
  const dsh引擎 = typeof 引擎.dsh === 'string' ? 引擎.dsh : null

  const 宿主入口 = 解析导出(导出记['.'])
  const 客户端入口 = 解析导出(导出记['./client'])
  const 宿主路 = 绝对入口(目录, 宿主入口)
  const 客户端路 = 绝对入口(目录, 客户端入口)
  const 宿主文本 = 宿主路 === null ? null : 读文本(宿主路)
  const 客户端文本 = 客户端路 === null ? null : 读文本(客户端路)
  if (宿主入口 !== null && 宿主文本 === null) 清单问题.push(`宿主入口读不到：${宿主入口}`)
  if (客户端入口 !== null && 客户端文本 === null) 清单问题.push(`客户端入口读不到：${客户端入口}`)

  const 注入服务 = 宿主文本 === null ? [] : 读注入服务(宿主文本)
  const 查询服务 = 宿主文本 === null ? [] : 读查询服务(宿主文本)
  const dsh导入 = 宿主文本 === null ? [] : 读dsh导入(宿主文本)
  const require面 = 客户端文本 === null ? [] : 读require面(客户端文本)
  const 模块加载器 = 客户端文本 !== null && 客户端文本.includes('__ModuleLoader__')
  const react = require面.includes('react')
  const slot名 = 客户端文本 === null ? [] : 读slot名(客户端文本)

  const 有客户端 = 客户端文本 !== null
  const 是B = 有客户端 && (模块加载器 || react || slot名.length > 0)
  const 是A = 有客户端 && !是B
  const 用dsh宿主面 = 注入服务.some((名) => dsh宿主服务.has(名)) || 查询服务.some((名) => dsh宿主服务.has(名)) || dsh导入.length > 0
  /** C = **有宿主半**（dsh 的 `apply(ctx)` 与本仓插件 API 不同，宿主半一律要重写/适配）。 */
  const 是C = 宿主文本 !== null
  const 真车道: 车道 = 是A && 是C ? '混合' : 是B && 是C ? '混合' : 是A ? 'A' : 是B ? 'B' : 是C ? 'C' : '无'

  const 缺口: string[] = []
  if (是A) 缺口.push('A 类：宿主半按 pluginPage（script/assets/json）重写，浏览器半作同源资产')
  if (是B) 缺口.push('B 类：需要客户端插件运行时（spec/plugin-client.md；自研 + dsh 兼容 façade，未建）')
  if (是C && 用dsh宿主面) 缺口.push('C 类：宿主半用了 dsh 宿主面（服务/包）⇒ 需要宿主能力接缝（可先用进程外桥：走 daluo serve 的 HTTP 面）')
  if (是C && !用dsh宿主面) 缺口.push('C 类：宿主半无 dsh 服务依赖 ⇒ 按 daluo 插件 API 重写入口即可（最便宜）')
  for (const 服务 of 去重([...注入服务, ...查询服务])) {
    const 映射 = 宿主服务映射[服务]
    if (映射 === undefined) 缺口.push(`无映射：${服务}（先按插件真实用法定接缝，不硬猜）`)
    else if (映射.现状 === '缺') 缺口.push(`${服务} → ${映射.目标}（缺）`)
  }
  for (const 包 of dsh导入) 缺口.push(`宿主半 import ${包}（dsh 运行时依赖，必须换成大罗等价物）`)
  for (const 包 of require面) if (包 !== 'react') 缺口.push(`客户端 require ${包}（B 类运行时需提供或声明不支持）`)

  const 全文 = `${宿主文本 ?? ''}\n${客户端文本 ?? ''}`
  const 残留 = {
    deepseek品牌: (全文.match(/DeepSeek/gi) ?? []).length,
    dswToken: (全文.match(/--dsw-/g) ?? []).length,
  }

  return {
    目录,
    包名: typeof 清单.name === 'string' ? 清单.name : null,
    版本: typeof 清单.version === 'string' ? 清单.version : null,
    许可: typeof 清单.license === 'string' ? 清单.license : null,
    是dsh插件,
    清单问题,
    dsh引擎,
    宿主面: { 入口: 宿主入口, 行数: 行数(宿主文本), 注入服务, 查询服务, dsh导入 },
    客户端面: { 入口: 客户端入口, 行数: 行数(客户端文本), 模块加载器, react, slot名, require面 },
    车道: 真车道,
    缺口: 去重(缺口),
    残留,
  }
}

/** 人类可读的单插件摘要（CLI 默认输出；JSON 用 `--json`）。 */
export function 格式化报告(报告: 插件报告): string {
  const 行: string[] = []
  行.push(`插件：${报告.包名 ?? '(无包名)'} ${报告.版本 ?? ''}（${报告.目录}）`)
  行.push(`许可：${报告.许可 ?? '未声明'}    引擎：${报告.dsh引擎 ?? '未声明'}    车道：${报告.车道}    是 dsh 插件：${报告.是dsh插件 ? '是' : '否'}`)
  行.push(`宿主半：${报告.宿主面.入口 ?? '无'}（${String(报告.宿主面.行数)} 行）  注入：${报告.宿主面.注入服务.join(', ') || '—'}  查询：${报告.宿主面.查询服务.join(', ') || '—'}`)
  行.push(`客户端半：${报告.客户端面.入口 ?? '无'}（${String(报告.客户端面.行数)} 行）  模块加载器：${报告.客户端面.模块加载器 ? '是' : '否'}  React：${报告.客户端面.react ? '是' : '否'}  slot：${报告.客户端面.slot名.join(', ') || '—'}`)
  if (报告.清单问题.length > 0) 行.push(`清单问题：${报告.清单问题.join('；')}`)
  if (报告.缺口.length === 0) 行.push('缺口：无（仍需按车道手工核一遍）')
  else {
    行.push(`缺口（${String(报告.缺口.length)}）：`)
    for (const 项 of 报告.缺口) 行.push(`  - ${项}`)
  }
  行.push(`残留：DeepSeek 字样 ${String(报告.残留.deepseek品牌)} 处、--dsw- token ${String(报告.残留.dswToken)} 处`)
  return 行.join('\n')
}

const 用法 = '用法：node scripts/adapt-dsh-plugin.ts scan <插件目录> [--json]'

async function main(): Promise<void> {
  const 参数 = process.argv.slice(2)
  if (参数[0] !== 'scan') {
    console.error(用法)
    process.exit(2)
  }
  const 目录s = 参数.slice(1).filter((项) => !项.startsWith('--'))
  const 要json = 参数.includes('--json')
  if (目录s.length === 0) {
    console.error(用法)
    process.exit(2)
  }
  const 报告s: 插件报告[] = []
  for (const 目录 of 目录s) {
    if (!existsSync(目录) || !statSync(目录).isDirectory()) {
      console.error(`✗ 扫描器失效：不是目录或读不到——${目录}`)
      process.exit(2)
    }
    const 报告 = 扫描插件(目录)
    if (!报告.是dsh插件) {
      console.error(`✗ 不是 dsh 插件包：${目录}（${报告.清单问题.join('；')}）`)
      process.exit(1)
    }
    报告s.push(报告)
  }
  if (要json) {
    console.log(JSON.stringify(报告s.length === 1 ? 报告s[0] : 报告s, null, 2))
    return
  }
  for (const 报告 of 报告s) {
    console.log(格式化报告(报告))
    if (报告s.length > 1) console.log('')
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
