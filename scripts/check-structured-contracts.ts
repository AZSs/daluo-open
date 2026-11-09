/**
 * **结构化契约的单一来源**闸（`P1-53`，`spec/llm-structured.md` 演进节）。
 *
 * **要解决什么**：本仓有三处让模型输出结构化东西的地方（guardian 审查结论、auto-memory 记忆提取、
 * council 席位产出 + r2 表态）。它们此前**各写各的解析**——guardian 与 auto-memory 各抄一遍剥围栏，
 * council 又自己抄了一遍「剥围栏 + 试两个候选」。而两份手抄的鲁棒性**不一样**：同一个输入
 * （` ```json {…}``` + 后置解释`），council 那份解得出、共用实现解不出。同一个问题两份答案，
 * 分叉时没人知道哪份是对的——**而差的那份正是安全闸在用的**。
 *
 * 光把它们合并不够：下次加一个角色，还是会有人就地抄一段。所以这条闸要机械地要求：
 *   ①**每一处** `parseStructured`/`completeStructured` 的调用文件都得在
 *     `llm/structured.ts` 的 `结构化角色登记` 里（先登记再写代码）；
 *   ②登记表声明的**契约符号**真在它声明的文件里（表自己不许漂）；
 *   ③登记表声明的**候选档位**与代码实际传的一致 —— 这条是安全面：登记写「仅整段」而代码偷偷
 *     传了「含围栏」，等于把「放宽到能从围栏里取 JSON」这件事藏起来；
 *   ④仓里**没有第二份剥围栏实现**（正则字面量里出现三个反引号 + 自己 `JSON.parse`）。
 *
 * **为什么这几条必须是静态闸**：`parseStructured` 的行为是纯函数，行为测试只能证明「这几种输入能解」，
 * 证明不了「仓里没有第五份手抄」——那是**结构问题**，只能看源码。
 *
 * **边界（如实记）**：扫描面 = core + memory 两个包的 `src`（`packages/cli`/`server` 目前零
 * 结构化输出；下一包出现时要扩 `扫描目录们`，否则闸看着绿但其实没覆盖）；只认**标识符调用**
 * （`(0, parseStructured)(…)` 这种间接调用认不到——本仓没有，也不该有）。
 *
 * 用法：`node scripts/check-structured-contracts.ts [--root=<仓根>] [--verbose]`
 * 退出码：`0` 通过 / `1` 有违规 / `2` 闸门自身失效（自检没红 / 扫描面低于下限）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { join, relative, sep } from 'node:path'

import ts from 'typescript'

import { 结构化角色登记 } from '../packages/core/src/llm/structured.ts'

/** 扫描面（单一来源；改名 ⇒ 扫不到任何调用点 ⇒ 下限直接红）：core + 能力包（memory 的
 * auto-memory 提取是结构化调用方——2026-11-05 第 5 刀搬出后补；下一包出现结构化输出时同样要加）。 */
export const 扫描目录们 = ['packages/core/src', 'packages/memory/src', 'packages/team/src']

/** 共用实现自己所在文件（唯一允许「自己实现围栏剥除」的地方）。**仓库根相对路径**（多扫描根后
 * 口径统一：core 的文件不再裸写 `llm/structured.ts`，而是带 `packages/<pkg>/src/` 前缀）。 */
export const 唯一实现 = 'packages/core/src/llm/structured.ts'

/**
 * 调用点下限（真实值见 `--verbose`）。
 *
 * 今天 4 处：guardian 1 / auto-memory 1 / council 席位 1 / council r2 1。
 * 低于下限说明扫描面塌了（目录改名、改成别名导入）——那是「闸门失效」，不是「没有问题」。
 */
export const MIN_调用点 = 4

export interface 调用点 {
  /** 仓库根相对路径（如 `packages/memory/src/auto-memory.ts`；与登记表 `文件` 列同一口径）。 */
  file: string
  /** 1 起。 */
  line: number
}

export interface 违规 {
  file: string
  line: number
  /** 为什么算违规（人读一句话）。 */
  为什么: string
}

const 结构化调用名 = ['parseStructured', 'completeStructured'] as const

/**
 * 源文件里 `parseStructured(…)` / `completeStructured(…)` 的**调用点**。
 *
 * 认 AST 不认文本：注释里提 `parseStructured`（本仓 `index.ts` 就有）是讲知识，不是调用。
 */
export function 扫调用点(源: string, 文件: string): 调用点[] {
  const sf = ts.createSourceFile(文件, 源, ts.ScriptTarget.Latest, true)
  const out: 调用点[] = []
  const 走 = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const 名 = node.expression.text
      if ((结构化调用名 as readonly string[]).includes(名)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart())
        out.push({ file: 文件, line: line + 1 })
      }
    }
    ts.forEachChild(node, 走)
  }
  走(sf)
  return out
}

/**
 * **手抄识别**：自己剥围栏并自己 `JSON.parse`。
 *
 * 判定用两条件同时成立：源码里出现**正则字面量三反引号**（文本上是 `` /``` ``）**且**出现 `JSON.parse(`。
 * 为什么两条件：注释/文档字符串里写「```json」是合法的（本仓 council 注释就写了），
 * 单看三反引号会误伤；而「围栏正则 + JSON.parse」这个组合正是手抄的机械特征。
 */
export function 是手抄(源: string): boolean {
  return /\/```/.test(源) && /JSON\.parse\(/.test(源)
}

/** 递归取扫描面下全部 `.ts`（不取 `.test.ts` / `.d.ts`）。`相对` 是**仓库根相对路径**——
 * 多个扫描根（core + 能力包）后，裸文件名会撞（两个包都可能有 `agent/x.ts`），带前缀才唯一。 */
function 取源文件(根: string): { 相对: string; 绝对: string }[] {
  const out: { 相对: string; 绝对: string }[] = []
  const 走 = (目录: string): void => {
    let 项s: Dirent[]
    try {
      项s = readdirSync(目录, { withFileTypes: true })
    } catch {
      return
    }
    for (const 项 of 项s) {
      const 全 = join(目录, String(项.name))
      if (项.isDirectory()) {
        走(全)
        continue
      }
      if (!String(项.name).endsWith('.ts') || String(项.name).endsWith('.d.ts') || String(项.name).endsWith('.test.ts')) continue
      out.push({ 相对: relative(根, 全).split(sep).join('/'), 绝对: 全 })
    }
  }
  for (const 目录 of 扫描目录们) 走(join(根, 目录))
  return out
}

/**
 * 核对一份登记表与一组源文件（纯函数：`读` 注入，自检可以喂合成样本）。
 *
 * 四个判定见文件头 ①–④。`全部文件` 是**整棵扫描面**（不只调用点文件）——手抄可能长在一个
 * 根本不调共用实现的文件里（那正是「自己另起一套」最彻底的形态），只扫调用点会漏。
 */
export function 核对(
  登记: readonly { 文件: string; 契约: string; 候选: string }[],
  读: (相对: string) => string | undefined,
  调用点们: readonly 调用点[],
  全部文件: readonly string[],
): 违规[] {
  const out: 违规[] = []

  // ① 覆盖性：每个调用文件都得登记（先登记再写代码）。
  const 已登记 = new Set(登记.map((r) => r.文件))
  const 已见 = new Set<string>()
  for (const 点 of 调用点们) {
    if (已见.has(点.file)) continue
    已见.add(点.file)
    if (!已登记.has(点.file)) {
      out.push({
        file: 点.file,
        line: 点.line,
        为什么: '调了结构化输出但没在 `结构化角色登记` 里登记 —— 加一盏之前先登记（失败策略是安全面，不能默认）',
      })
    }
  }

  // ②③ 每一行：契约符号真在文件里；候选档位与代码一致。
  for (const 行 of 登记) {
    const 源 = 读(行.文件)
    if (源 === undefined) {
      out.push({ file: 行.文件, line: 0, 为什么: `登记表指向的文件不存在（契约 ${行.契约}）` })
      continue
    }
    if (!源.includes(行.契约)) {
      out.push({ file: 行.文件, line: 0, 为什么: `登记表声称契约是 ${行.契约}，但文件里找不到这个符号` })
    }
    const 声称宽档 = 行.候选 === '含围栏'
    const 代码宽档 = 源.includes("'含围栏'")
    if (声称宽档 !== 代码宽档) {
      out.push({
        file: 行.文件,
        line: 0,
        为什么: 声称宽档
          ? '登记写「含围栏」但代码没传 `{ 候选: \'含围栏\' }`（登记与实现不一致）'
          : '代码传了 `{ 候选: \'含围栏\' }` 但登记写「仅整段」——放宽档位是安全面决定，必须登记出来',
      })
    }
  }

  // ④ 不许有第二份手抄（扫**整棵扫描面**，不只调用点文件）。
  for (const 文件 of 全部文件) {
    const 源 = 读(文件)
    if (源 === undefined || !是手抄(源)) continue
    out.push({
      file: 文件,
      line: 0,
      为什么: '自己剥围栏 + JSON.parse（手抄 `llm/structured.ts` 的实现）—— 用共用实现，档位由登记表定',
    })
  }
  return out
}

/** 扫全仓并跑四条判定。 */
export function 扫目录(根: string): { 违规们: 违规[]; 调用点们: 调用点[]; 文件数: number } {
  const 文件们 = 取源文件(根)
  const 缓存 = new Map<string, string>()
  const 读 = (相对: string): string | undefined => {
    const 命中 = 缓存.get(相对)
    if (命中 !== undefined) return 命中
    const 项 = 文件们.find((f) => f.相对 === 相对)
    if (项 === undefined) return undefined
    const 源 = readFileSync(项.绝对, 'utf8')
    缓存.set(相对, 源)
    return 源
  }
  const 调用点们: 调用点[] = []
  for (const f of 文件们) {
    if (f.相对 === 唯一实现) continue
    调用点们.push(...扫调用点(readFileSync(f.绝对, 'utf8'), f.相对))
  }
  const 全部文件 = 文件们.map((f) => f.相对).filter((f) => f !== 唯一实现)
  return { 违规们: 核对(结构化角色登记, 读, 调用点们, 全部文件), 调用点们, 文件数: 文件们.length }
}

/** 闸自检：已知违规必须红，已知合法必须绿。任一不过 ⇒ 闸门失效（`exit 2`）。 */
function 自检(): void {
  const 假登记 = [{ 文件: 'agent/x.ts', 契约: 'X_SCHEMA', 候选: '仅整段' }]
  const 读 = (相对: string): string | undefined =>
    相对 === 'agent/x.ts' ? "const X_SCHEMA = 1\nconst v = parseStructured(t, X_SCHEMA)\n" : undefined

  // 正控：登记齐、契约在、档位一致、无手抄 ⇒ 零违规。
  const 好 = 核对(假登记, 读, [{ file: 'agent/x.ts', line: 2 }], ['agent/x.ts'])
  if (好.length !== 0) {
    console.error(`✗ 自检失败：合法样本被判违规 ${好.length} 条（会把全仓判红）`)
    process.exit(2)
  }
  // 负控一：没登记 ⇒ 红。
  if (核对([], 读, [{ file: 'agent/x.ts', line: 2 }], ['agent/x.ts']).length !== 1) {
    console.error('✗ 自检失败：未登记的调用点必须红 1 条')
    process.exit(2)
  }
  // 负控二：代码偷偷放宽档位（登记写「仅整段」）⇒ 红。
  const 偷偷放宽 = (相对: string): string | undefined =>
    相对 === 'agent/x.ts' ? "const X_SCHEMA = 1\nparseStructured(t, X_SCHEMA, { 候选: '含围栏' })\n" : undefined
  if (核对(假登记, 偷偷放宽, [{ file: 'agent/x.ts', line: 2 }], ['agent/x.ts']).length !== 1) {
    console.error('✗ 自检失败：登记「仅整段」而代码传「含围栏」必须红 1 条（安全面漂移）')
    process.exit(2)
  }
  // 负控三：手抄（围栏正则 + JSON.parse）⇒ 红。
  const 手抄源 = "const f = /```(?:json)?\\s*([\\s\\S]*?)```/.exec(t)\nconst v = JSON.parse(f[1])\n"
  const 手抄读 = (相对: string): string | undefined =>
    相对 === 'agent/x.ts' ? `const X_SCHEMA = 1\nparseStructured(t, X_SCHEMA)\n${手抄源}` : undefined
  if (核对(假登记, 手抄读, [{ file: 'agent/x.ts', line: 2 }], ['agent/x.ts']).length !== 1) {
    console.error('✗ 自检失败：手抄围栏剥除必须红 1 条')
    process.exit(2)
  }
  // 假绿防线：注释里写 ```json 但没自己 JSON.parse ⇒ 不许红（那是讲知识）。
  const 只讲知识 = (相对: string): string | undefined =>
    相对 === 'agent/x.ts'
      ? 'const X_SCHEMA = 1\nparseStructured(t, X_SCHEMA)\n// 模型会写 ```json {…}``` 这种\nconst v = JSON.parse(t)\n'
      : undefined
  if (核对(假登记, 只讲知识, [{ file: 'agent/x.ts', line: 2 }], ['agent/x.ts']).some((v) => v.为什么.includes('手抄'))) {
    console.error('✗ 自检失败：只在注释里提到围栏被判成手抄（会把说明文字判死）')
    process.exit(2)
  }
}

function main(): void {
  const 根 = (process.argv.find((a) => a.startsWith('--root=')) ?? '--root=.').slice('--root='.length)
  const verbose = process.argv.includes('--verbose')
  自检()

  const { 违规们, 调用点们, 文件数 } = 扫目录(根)
  if (verbose || 违规们.length > 0) {
    console.log(`扫 ${扫描目录们.join(' + ')}：${文件数} 个文件，结构化调用点 ${调用点们.length} 个（下限 ${MIN_调用点}），登记 ${结构化角色登记.length} 行，命中违规 ${违规们.length} 处。`)
  }
  if (调用点们.length < MIN_调用点) {
    console.error(
      `✗ 扫描面低于下限：只见到 ${调用点们.length} 个调用点（下限 ${MIN_调用点}）`
        + ' —— 闸门自身失效，不是「没有问题」。',
    )
    process.exit(2)
  }
  if (违规们.length > 0) {
    console.error('✗ 结构化契约不单一：')
    for (const v of 违规们) console.error(`  ${v.file}:${v.line}  ${v.为什么}`)
    process.exit(1)
  }
  console.log(`✓ 结构化契约闸通过：${调用点们.length} 个调用点全在登记表里，无第二份剥围栏实现`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('check-structured-contracts.ts')) main()
