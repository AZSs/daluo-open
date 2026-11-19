/**
 * **README 数字必带口径锚点**（`P1-q`，spec/eval-harness.md 演进「可核查的成绩单」姊妹条）：
 * README 里带单位/规模的**数字声明**（`51M` / `5 章` / `95%` …）必须紧挨着一个**可执行的复算方式**——
 * 要么是一条命令（`npm run …` / `node …` / `ls … | wc -l`），要么是 `文件:行`。
 *
 * 为什么：数字本身不是证据，**口径 + 复算方式**才是。研究结论里若存 README 每个徽章都链到口径落点；
 * 本仓此前 README 里 `约 51M` 这类数字**没有任何复算入口**——读者只能选择信或不信。
 *
 * 判据（可机检的保守口径）：
 * 1. 扫 README **正文**（跳过 fenced code、表格行、章节链接行），找出**带单位/规模**的数字声明；
 * 2. 每条声明在 ±2 行内必须有锚点（命令或 `文件:行`）；
 * 3. 锚点必须**真存在**：`npm run X` 的 X 在 package.json scripts 里、`node <file>` 文件存在、
 *    `文件:行` 的文件存在且行数够；否则按「锚点失效」报红；
 * 4. **例外表**（`scripts/readme-number-exceptions.json`）给「不是仓内可复算声明的数字」留出口：
 *    每条必须写 `match`（原文片段）+ `reason`（为什么免锚点，如「版本号」/「示例值」）——静默豁免不允许。
 * 5. `--run`：额外**真跑** `npm run` 锚点（仅允许白名单脚本，防闸被执行任意脚本拖死）——用于人工抽查
 *    与提交证据；`npm run check` 里的常规档只做静态核验（快、确定性）。
 *
 * 退出码：0 通过 / 1 有未锚定或失效的锚点 / 2 闸自身失效（README 缺失、声明数低于下限、例外表坏）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { runNpm } from './npm-run.ts'

const 仓根 = process.cwd()
const README = join(仓根, 'README.md')
const 例外表路径 = join(仓根, 'scripts', 'readme-number-exceptions.json')
/** 数字声明条数下限（空集上的通过不是检查通过）。 */
export const MIN_声明数 = 3
/** `--run` 允许真跑的脚本周（防闸被执行任意脚本拖死；只放「只读/快」的）。 */
export const 可跑脚本 = new Set(['check:benchmark', 'check:site'])

/** 一条数字声明。 */
export interface 声明 {
  line: number
  text: string
}

/** 一条锚点。 */
export type 锚点 =
  | { kind: 'npm'; script: string; raw: string }
  | { kind: 'file'; file: string; raw: string }
  | { kind: 'node'; file: string; raw: string }
  | { kind: 'file-line'; file: string; line: number; raw: string }
  | { kind: 'shell'; command: string; raw: string }

/** 数字声明正则（带单位/规模；不含版本号、端口、示例值——那些由例外表说明）。 */
const 声明正则 = /约?\s*\d[\d,]*(?:\.\d+)?\s*(?:MB|M|GB|G|%|行|个|条|项|例|次|章|种|道|篇|份|token|秒)/g

/** 扫正文里的数字声明（跳过 fenced code / 表格 / 章节链接行）。 */
export function 找声明(文本: string): 声明[] {
  const 出: 声明[] = []
  let 在代码块 = false
  const 行们 = 文本.split('\n')
  for (let i = 0; i < 行们.length; i += 1) {
    const 行 = 行们[i]!
    if (/^\s*```/.test(行)) {
      在代码块 = !在代码块
      continue
    }
    if (在代码块) continue
    if (/^\s*\|/.test(行)) continue // 表格（优先级表/可选配置表）——参数与示例值不是声明
    if (/^\s*[-*]\s*\[[^\]]*\]\(docs\/chapters\//.test(行)) continue // 章节链接列表项（编号不是声明）
    if (声明正则.test(行)) 出.push({ line: i + 1, text: 行.trim() })
    声明正则.lastIndex = 0
  }
  return 出
}

/** 从窗口文本里抽锚点（去重）。 */
export function 找锚点(窗口: string): 锚点[] {
  const 出: 锚点[] = []
  const 见 = new Set<string>()
  const 加 = (a: 锚点): void => {
    if (见.has(a.raw)) return
    见.add(a.raw)
    出.push(a)
  }
  for (const m of 窗口.matchAll(/`([^`]+)`/g)) {
    const raw = m[1]!.trim()
    const npm = /^npm run ([\w:-]+)/.exec(raw)
    if (npm) {
      加({ kind: 'npm', script: npm[1]!, raw })
      continue
    }
    const node = /^node ([\w./-]+\.(?:ts|mjs|js))\b/.exec(raw)
    if (node) {
      加({ kind: 'node', file: node[1]!, raw })
      continue
    }
    const bare = /^([\w./-]+\.(?:ts|md|json|html))$/.exec(raw)
    if (bare) {
      加({ kind: 'file', file: bare[1]!, raw })
      continue
    }
    const fl = /^([\w./-]+\.(?:ts|md|json|html)):(\d+)/.exec(raw)
    if (fl) {
      加({ kind: 'file-line', file: fl[1]!, line: Number(fl[2]), raw })
      continue
    }
    if (/^(?:ls|du|wc|git|cat|npm (?:i|install)|npm --version|node -e)\b/.test(raw)) {
      加({ kind: 'shell', command: raw, raw })
    }
  }
  return 出
}

export interface 例外条目 {
  match: string
  reason: string
}

/** 读例外表：坏 JSON / 条目缺字段 / reason 太短 ⇒ 抛（闸失效，不是静默豁免）。 */
export function 读例外表(path: string): 例外条目[] {
  if (!existsSync(path)) return []
  const 原 = JSON.parse(readFileSync(path, 'utf8')) as unknown
  if (!Array.isArray(原)) throw new Error('例外表必须是数组')
  return 原.map((e, i) => {
    if (e === null || typeof e !== 'object') throw new Error(`例外表第 ${i} 条不是对象`)
    const o = e as Record<string, unknown>
    if (typeof o.match !== 'string' || o.match.trim() === '') throw new Error(`例外表第 ${i} 条缺 match`)
    if (typeof o.reason !== 'string' || o.reason.trim().length < 8) throw new Error(`例外表第 ${i} 条 reason 太短（要写清为什么免锚点）`)
    return { match: o.match.trim(), reason: o.reason.trim() }
  })
}

/** 静态核验锚点（返回问题文本；空 = 有效）。 */
export function 核验锚点(a: 锚点, cwd = 仓根): string | undefined {
  if (a.kind === 'npm') {
    const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
    if (pkg.scripts?.[a.script] === undefined) return `npm run ${a.script}：package.json 里没有这条脚本`
    return undefined
  }
  if (a.kind === 'file') {
    return existsSync(join(cwd, a.file)) ? undefined : `${a.raw}：文件不存在`
  }
  if (a.kind === 'node') {
    return existsSync(join(cwd, a.file)) ? undefined : `node ${a.file}：文件不存在`
  }
  if (a.kind === 'file-line') {
    if (!existsSync(join(cwd, a.file))) return `${a.raw}：文件不存在`
    const 行数 = readFileSync(join(cwd, a.file), 'utf8').split('\n').length
    if (a.line < 1 || a.line > 行数) return `${a.raw}：行号越界（文件只有 ${行数} 行）`
    return undefined
  }
  return undefined // shell 锚点：静态只判形态（真实性靠 --run / 人工）
}

/** 主判定（纯逻辑，判据可直接调）：返回问题清单。 */
export function 判锚点(input: { 文本: string; 例外: readonly 例外条目[]; cwd?: string }): string[] {
  const 问题: string[] = []
  const 声明s = 找声明(input.文本)
  const 行们 = input.文本.split('\n')
  for (const d of 声明s) {
    const 例外 = input.例外.find((e) => d.text.includes(e.match))
    if (例外 !== undefined) continue
    /**
     * 锚点窗口：**同一行**；或紧邻下一行——但下一行若本身也是数字声明，就不算（否则 A 声明的数字
     * 会被 B 声明的锚点掩护，闸就成了摆设）。多行段落的锚点行以「复算/口径」开头，不会被误判成声明。
     */
    const 下一行 = 行们[d.line] ?? ''
    const 下一行是声明 = /\d/.test(下一行) && 找声明(下一行).length > 0
    const 窗口 = (下一行是声明 ? 行们.slice(d.line - 1, d.line) : 行们.slice(Math.max(0, d.line - 1), d.line + 1)).join('\n')
    const 锚点们 = 找锚点(窗口)
    if (锚点们.length === 0) {
      问题.push(`README:${d.line} 数字声明没有口径锚点：${d.text.slice(0, 80)}（补一条命令或 文件:行，或在例外表说明）`)
      continue
    }
    for (const a of 锚点们) {
      const 坏 = 核验锚点(a, input.cwd)
      if (坏 !== undefined) 问题.push(`README:${d.line} 锚点失效：${坏}`)
    }
  }
  return 问题
}

function main(): void {
  if (!existsSync(README)) {
    console.error('✗ check:readme 失效：README.md 不存在')
    process.exit(2)
  }
  const 文本 = readFileSync(README, 'utf8')
  let 例外: 例外条目[]
  try {
    例外 = 读例外表(例外表路径)
  } catch (error) {
    console.error(`✗ check:readme 失效：例外表读不出来——${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const 声明数 = 找声明(文本).length
  if (声明数 < MIN_声明数) {
    console.error(`✗ check:readme 失效：README 里只找到 ${声明数} 条数字声明（下限 ${MIN_声明数}）——扫不到就说明不了什么`)
    process.exit(2)
  }
  let 问题: string[]
  try {
    问题 = 判锚点({ 文本, 例外 })
  } catch (error) {
    console.error(`✗ check:readme 失效：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (问题.length > 0) {
    console.error(`✗ README 数字锚点有 ${问题.length} 处问题：`)
    for (const p of 问题) console.error(`  ${p}`)
    process.exit(1)
  }
  const 声明s = 找声明(文本)
  console.log(`✓ README 数字锚点闸通过：${声明s.length} 条数字声明都有可核验的锚点（例外 ${例外.length} 条，均带 reason）`)
  // `--run`：真跑白名单里的 npm 锚点（人工抽查 / 提交证据用）
  if (process.argv.includes('--run')) {
    const 脚本s = new Set<string>()
    for (const d of 声明s) {
      for (const a of 找锚点(文本.split('\n').slice(Math.max(0, d.line - 1), d.line + 1).join('\n'))) {
        if (a.kind === 'npm') 脚本s.add(a.script)
      }
    }
    for (const 脚本 of 脚本s) {
      if (!可跑脚本.has(脚本)) {
        console.log(`  - 跳过 npm run ${脚本}（不在 --run 白名单）`)
        continue
      }
      runNpm(['run', 脚本], 仓根)
      console.log(`  ✓ 真跑 npm run ${脚本}`)
    }
  }
}

if (process.argv[1] !== undefined) main()
