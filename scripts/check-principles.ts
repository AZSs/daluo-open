/**
 * **架构原则闸**（`spec/agent-architecture-principles.md`）：把五条原则里**能机械判**的部分接进 `npm run check`。
 *
 * 三条判定：
 *   · **P1 协议收口**（原则一）：`packages/core/src` 里出现协议字面量（`'anthropic'` / `'openai'` …）的文件
 *     必须在 `llm/` 下 —— 「换模型不改编排」靠的正是「协议差异只存在于这一层」。
 *   · **P2 未建清单双向穷尽**（原则三/四/五的记账承诺）：正文每处【未建】在「未建清单」表里**恰好一行**，
 *     表里也不许有孤儿行 —— 「不建也是合规，前提是写清触发条件」由此兜住。
 *   · **P3 文档骨架**：五条原则标题齐、每条至少一条【闸】或【落地】判据、点名的 `spec/*.md` 都存在（无死链）。
 *
 * 为什么不扫「主循环关键词」来判原则二：`packages/core/src/session/scheduler/scheduler.ts` 的注释与
 * `StepContext` 字段里本来就有 overflow / compact 字样（那是信号通道，不是分支），关键词扫描必然误报；
 * 误报让人不信闸，比漏报更糟。原则二的机械判据已由 `check:architecture` 的层序闸承担（core 禁依赖宿主）。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红 / 受检面塌陷）。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 源码受检面（协议字面量的收口判定读这里）。 */
export const 受检目录 = 'packages/core/src'
/** 协议差异**唯一**允许出现的层（原则一）。 */
export const 协议层 = 'packages/core/src/llm'
/** 原则文档（判据自身的落点）。 */
export const 原则文档 = 'spec/agent-architecture-principles.md'
/** 「未建清单」小节标题（表在它下面）。 */
export const 未建小节 = '## 未建清单与触发条件'
/** 受检源文件下限：低于它说明受检面塌了（空集上的「零违规」是真命题）。 */
export const MIN_源文件 = 200
/** 原则标题下限：少一条，这份文档就名不副实。 */
export const MIN_原则 = 5
/** 未建清单行数下限：0 行的表能让「正文 0 处【未建】」恒真。 */
export const MIN_未建行 = 3

/** 协议名：只认**带引号的字面量**（`'anthropic'`），不误伤注释里的自然语言。 */
const 协议字面量 = /(['"])(anthropic|openai|azure|gemini|bedrock|mistral|cohere)\1/g

/** 一条原则标题（五条用中文数字，防止与「## 原则」这类泛称混淆）。 */
const 原则标题 = /^## (原则[一二三四五])：/gm

/** 一处违规。 */
export interface 问题 {
  文件: string
  行: number
  说明: string
}

/** 下标 ⇒ 行号（1 起）。 */
export function 行号(内容: string, 下标: number): number {
  return 内容.slice(0, 下标).split('\n').length
}

/** P1：协议字面量落在 `llm/` 之外 ⇒ 违规。 */
export function 扫描协议字面量(文件: string, 内容: string): 问题[] {
  if (文件 === 协议层 || 文件.startsWith(`${协议层}/`)) return []
  const 问题们: 问题[] = []
  for (const 命中 of 内容.matchAll(协议字面量)) {
    问题们.push({
      文件,
      行: 行号(内容, 命中.index ?? 0),
      说明: `协议字面量 ${命中[0]} 出现在 ${协议层}/ 之外 —— 协议差异必须收在 llm 层（原则一）`,
    })
  }
  return 问题们
}

/** 取「未建清单」表的数据行（跳过表头与分隔行）。 */
export function 未建表行(文本: string): string[] {
  const 起 = 文本.indexOf(未建小节)
  if (起 < 0) return []
  return 文本
    .slice(起)
    .split('\n')
    .filter((行) => {
      if (!行.startsWith('|')) return false
      const 单元格 = 行.split('|').map((s) => s.trim())
      if (单元格.length < 4) return false
      const 第一格 = 单元格[1] ?? ''
      if (第一格 === '能力') return false
      return !/^:?-+:?$/.test(第一格)
    })
}

/** P2：正文【未建】与清单表行双向穷尽，且每行都写了触发条件。 */
export function 检查未建清单(文本: string): 问题[] {
  const 正文起 = 文本.indexOf(未建小节)
  if (正文起 < 0) {
    return [{ 文件: 原则文档, 行: 0, 说明: `缺少「${未建小节}」小节 —— 未建项没有触发条件就只是空话` }]
  }
  const 正文 = 文本.slice(0, 正文起)
  // 只数**非表格行**：表格里出现【未建】是在解释这个标记（「怎么读」那节），不是一条未建声明。
  const 标记 = 正文
    .split('\n')
    .filter((行) => !行.startsWith('|'))
    .join('\n')
    .match(/【未建】/g)?.length ?? 0
  const 行们 = 未建表行(文本)
  const 问题们: 问题[] = []
  if (标记 !== 行们.length) {
    问题们.push({
      文件: 原则文档,
      行: 行号(文本, 正文起),
      说明: `正文 ${标记} 处【未建】，清单表 ${行们.length} 行 —— 每处【未建】必须恰好对应表里一行（补行或删标记）`,
    })
  }
  for (const 行 of 行们) {
    const 单元格 = 行.split('|').map((s) => s.trim())
    if (!单元格[3]) {
      问题们.push({ 文件: 原则文档, 行: 0, 说明: `清单行没有触发条件：${单元格[1] || 行}` })
    }
  }
  return 问题们
}

/** P3：文档骨架（五条标题 / 判据标记 / 无死链）。 */
export function 检查文档骨架(文本: string, 存在: (相对路径: string) => boolean): 问题[] {
  const 问题们: 问题[] = []
  const 标题们 = [...文本.matchAll(原则标题)].map((m) => ({ 名: m[1] ?? '', 起: m.index ?? 0 }))
  const 见到 = new Set(标题们.map((t) => t.名))
  for (const 名 of ['原则一', '原则二', '原则三', '原则四', '原则五']) {
    if (!见到.has(名)) 问题们.push({ 文件: 原则文档, 行: 0, 说明: `缺少「## ${名}：」小节` })
  }
  for (const [i, 标题] of 标题们.entries()) {
    const 下一 = 标题们[i + 1]
    const 目标 = 下一?.起 ?? 文本.indexOf(未建小节, 标题.起)
    const 止 = 目标 > 标题.起 ? 目标 : undefined
    const 节 = 文本.slice(标题.起, 止)
    if (!/【闸】|【落地】/.test(节)) {
      问题们.push({
        文件: 原则文档,
        行: 行号(文本, 标题.起),
        说明: `「${标题.名}」没有任何【闸】/【落地】判据 —— 只剩评审项的原则会退化成宣传语`,
      })
    }
  }
  for (const 命中 of 文本.matchAll(/`(spec\/[a-z0-9-]+\.md)`/g)) {
    const 路径 = 命中[1] ?? ''
    if (路径 !== '' && !存在(路径)) {
      问题们.push({ 文件: 原则文档, 行: 行号(文本, 命中.index ?? 0), 说明: `点名了不存在的 spec：${路径}` })
    }
  }
  return 问题们
}

/** 自检：违规样本必须被判违规、`llm/` 下的同一样本必须放行 —— 任一不成立即闸门失效。 */
export function selfTest(判定: (文件: string, 内容: string) => 问题[] = 扫描协议字面量): { ok: boolean; reason?: string } {
  const 样本 = "const 协议 = 'anthropic'\n"
  if (判定(`${受检目录}/agent/probe.ts`, 样本).length === 0) {
    return { ok: false, reason: '违规样本没有被判违规 —— 判定已失效，闸门拦不住任何东西' }
  }
  if (判定(`${协议层}/probe.ts`, 样本).length !== 0) {
    return { ok: false, reason: 'llm 层的样本被误判违规 —— 闸会挡住合法改动' }
  }
  return { ok: true }
}

/** 递归列出 `<根>/<相对目录>` 下的 `.ts`（仓根相对路径，正斜杠）。 */
export function 走文件(根: string, 相对目录: string): string[] {
  if (!existsSync(join(根, 相对目录))) return []
  const 结果: string[] = []
  const 栈: string[] = [相对目录]
  while (栈.length > 0) {
    const 当前 = 栈.pop()
    if (当前 === undefined) break
    for (const 项 of readdirSync(join(根, 当前), { withFileTypes: true })) {
      const 子 = `${当前}/${项.name}`
      if (项.isDirectory()) 栈.push(子)
      else if (项.isFile() && 项.name.endsWith('.ts')) 结果.push(子)
    }
  }
  return 结果.sort()
}

/** 一条龙：受检面统计 + 三条判定 ⇒ 退出码。 */
export function 检查(根: string): { 退出码: number; 问题们: 问题[]; 统计: { 源文件: number; 原则: number; 未建行: number } } {
  const 统计 = { 源文件: 0, 原则: 0, 未建行: 0 }
  const 文档路径 = join(根, 原则文档)
  if (!existsSync(文档路径)) {
    return { 退出码: 2, 问题们: [{ 文件: 原则文档, 行: 0, 说明: '原则文档不存在 —— 受检面塌陷，这不是通过' }], 统计 }
  }
  const 文本 = readFileSync(文档路径, 'utf8')
  const 文件们 = 走文件(根, 受检目录)
  统计.源文件 = 文件们.length
  统计.原则 = [...文本.matchAll(原则标题)].length
  统计.未建行 = 未建表行(文本).length
  if (文件们.length < MIN_源文件 || 统计.原则 < MIN_原则 || 统计.未建行 < MIN_未建行) {
    return {
      退出码: 2,
      问题们: [{
        文件: 原则文档,
        行: 0,
        说明: `受检面塌陷：源文件 ${文件们.length}（下限 ${MIN_源文件}）/ 原则 ${统计.原则}（下限 ${MIN_原则}）/ 未建行 ${统计.未建行}（下限 ${MIN_未建行}）`,
      }],
      统计,
    }
  }
  const 问题们: 问题[] = []
  for (const 文件 of 文件们) 问题们.push(...扫描协议字面量(文件, readFileSync(join(根, 文件), 'utf8')))
  问题们.push(...检查文档骨架(文本, (p) => existsSync(join(根, p))))
  问题们.push(...检查未建清单(文本))
  return { 退出码: 问题们.length === 0 ? 0 : 1, 问题们, 统计 }
}

/** 取 `--root=`（缺省 = 当前工作目录）。 */
function 取根(argv: readonly string[]): string {
  const 命中 = argv.find((a) => a.startsWith('--root='))
  return 命中 === undefined ? process.cwd() : 命中.slice('--root='.length)
}

/** CLI 入口。 */
export function 入口(argv: readonly string[] = process.argv.slice(2)): number {
  const 自检 = selfTest()
  if (!自检.ok) {
    console.error(`✗ check:principles 失效：${自检.reason}`)
    return 2
  }
  const 结果 = 检查(取根(argv))
  if (结果.退出码 === 2) {
    console.error(`✗ check:principles 失效：${结果.问题们.map((p) => p.说明).join('；')}`)
    return 2
  }
  if (结果.退出码 === 1) {
    console.error(`✗ 架构原则闸有 ${结果.问题们.length} 处违规：`)
    for (const p of 结果.问题们) console.error(`  - ${p.文件}:${p.行} ${p.说明}`)
    return 1
  }
  console.log(
    `✓ 架构原则闸通过：已扫 ${结果.统计.源文件} 个源文件 / ${结果.统计.原则} 条原则 / ${结果.统计.未建行} 条未建记账`,
  )
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = 入口()
}
