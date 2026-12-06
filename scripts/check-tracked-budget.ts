/**
 * **tracked 体积闸**（issue #72）：`.scratch/` 占 tracked 体积约 68%（47MB/70MB），而现有清理机制
 * （TODO.md 的月度归档、单文件行数棘轮）都不看「目录总量」——clone 体积、全仓搜索与 agent 上下文成本被它吃掉。
 *
 * 判据（`git ls-files` 的真 tracked 文件，不是工作树扫描——未入仓的产物不该算）：
 * 1. **总量** ≤ `redline.totalBytes`；
 * 2. 每个 `scopes` 项（前缀）的字节数 ≤ 自己的上限；超限时**指出该清理哪个目录**；
 * 2b. `patterns`（文件名模式，`*` 只在同一层内展开）另立一本账，**命中的文件不再算进 `scopes` 那本**
 *     —— `spec/*-history.md` 就是靠它从「设计正文」里分出去的（2026-12-04：两本账不分，正文一长就顶天花板）；
 * 3. 扫描面下限（≥100 个 tracked 文件）——空集上的通过不是检查通过；
 * 4. 内建自检：违规样本必红、合法样本不绿（否则 exit 2）。
 *
 * `--tighten`：把账本上限**收紧到当前实测**（只降不升；向上放必须显式改 JSON 并留 note）。
 * 退出码：0 通过 / 1 违规 / 2 闸门自身失效（自检没红、扫描面塌陷、账本/ git 读不出）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const 仓根 = process.cwd()
const 账本路径 = join(仓根, 'scripts', 'tracked-budget.json')
export const MIN_文件数 = 100

export interface 体积账本 {
  /** 全仓 tracked 总量上限。 */
  redline: { totalBytes: number; 原因?: string }
  /** 前缀 → 该前缀的 tracked 字节上限（`/` 结尾；相对仓根）。 */
  scopes: Record<string, number>
  /**
   * 文件名模式 → 该模式的 tracked 字节上限（相对仓根的 glob；`*` 不跨 `/`）。
   * **命中模式的文件不再计入 `scopes`**：一本账一个口径，同一份字节不许被两处重复计算。
   */
  patterns?: Record<string, number>
}

export interface 体积问题 {
  kind: 'total-over' | 'scope-over' | 'pattern-over'
  scope: string
  bytes: number
  cap: number
}

/** 条目 = 仓根相对路径 + 字节数。判定是纯函数（夹具直接调）。 */
export function 判定体积(条目s: readonly { 路径: string; bytes: number }[], 账本: 体积账本): 体积问题[] {
  const 问题: 体积问题[] = []
  const 总 = 条目s.reduce((n, e) => n + e.bytes, 0)
  if (总 > 账本.redline.totalBytes) {
    问题.push({ kind: 'total-over', scope: '(total)', bytes: 总, cap: 账本.redline.totalBytes })
  }
  const 模式s = Object.entries(账本.patterns ?? {})
  const 命中模式 = (路径: string): boolean => 模式s.some(([模式]) => 匹配模式(路径, 模式))
  for (const [前缀, 上限] of Object.entries(账本.scopes)) {
    const 字节 = 条目s
      .filter((e) => e.路径.startsWith(前缀) && !命中模式(e.路径))
      .reduce((n, e) => n + e.bytes, 0)
    if (字节 > 上限) 问题.push({ kind: 'scope-over', scope: 前缀, bytes: 字节, cap: 上限 })
  }
  for (const [模式, 上限] of 模式s) {
    const 字节 = 条目s.filter((e) => 匹配模式(e.路径, 模式)).reduce((n, e) => n + e.bytes, 0)
    if (字节 > 上限) 问题.push({ kind: 'pattern-over', scope: 模式, bytes: 字节, cap: 上限 })
  }
  return 问题
}

function 命中任一模式(路径: string, 账本: 体积账本): boolean {
  return Object.keys(账本.patterns ?? {}).some((模式) => 匹配模式(路径, 模式))
}

/**
 * glob 匹配（**只支持 `*`，且 `*` 不跨 `/`**）：`spec/*-history.md` 只匹配 `spec/` 那一层的
 * `*-history.md`，不会把 `spec/sub/x-history.md` 或别的目录的同名文件卷进来。
 */
export function 匹配模式(路径: string, 模式: string): boolean {
  const 星 = 模式.indexOf('*')
  if (星 < 0) return 路径 === 模式
  const 头 = 模式.slice(0, 星)
  const 尾 = 模式.slice(星 + 1)
  if (!路径.startsWith(头) || !路径.endsWith(尾)) return false
  const 中间 = 路径.slice(头.length, 路径.length - 尾.length)
  return 中间 !== '' && !中间.includes('/')
}

/** 内建自检：违规样本必红、合法样本不红。 */
export function 自检(): string | undefined {
  const 账本: 体积账本 = { redline: { totalBytes: 1_000 }, scopes: { '.scratch/': 100 } }
  if (判定体积([{ 路径: 'a.ts', bytes: 10 }], 账本).length !== 0) return '合法样本被判违规'
  const 违规 = 判定体积([{ 路径: '.scratch/x.bin', bytes: 500 }], 账本)
  if (!违规.some((p) => p.kind === 'scope-over' && p.scope === '.scratch/')) return '违规样本没被抓到 —— 判定已失效'
  // 模式账同样要能失败（否则 `patterns` 是空集上的真命题：写进去也永远不会红）
  const 带模式: 体积账本 = { redline: { totalBytes: 1_000_000 }, scopes: { 'spec/': 100 }, patterns: { 'spec/*-history.md': 50 } }
  if (判定体积([{ 路径: 'spec/a.md', bytes: 80 }, { 路径: 'spec/x-history.md', bytes: 40 }], 带模式).length !== 0) {
    return '模式账误报：合法样本被判违规（或命中模式的文件仍被算进 scopes）'
  }
  const 模式违规 = 判定体积([{ 路径: 'spec/x-history.md', bytes: 60 }], 带模式)
  if (!模式违规.some((p) => p.kind === 'pattern-over' && p.scope === 'spec/*-history.md')) {
    return '模式账没红 —— 违规的历史文件会静默溜过'
  }
  return undefined
}

/**
 * 净化后的 git env：**必须**——从 pre-commit 钩子跑时环境里有 `GIT_DIR`/`GIT_INDEX_FILE`
 * （git 导给钩子的），子进程 git 会去操作**真实仓**而不是夹具/当前根（本闸实测踩到：
 * 闸的闸里夹具红了却拿到 0）。
 */
export function 洁净Git环境(环境: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(环境).filter(([名]) => !名.startsWith('GIT_')))
}

/** 读 `git ls-files` 的路径与字节数（真 tracked 文件；字节用 stat，不读内容）。 */
export function 读tracked(根: string = 仓根): { 路径: string; bytes: number }[] {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: 根, maxBuffer: 64 * 1024 * 1024, env: 洁净Git环境() })
  const 条目s: { 路径: string; bytes: number }[] = []
  for (const 路径 of out.toString().split('\0')) {
    if (路径 === '') continue
    const 绝对 = join(根, 路径)
    if (!existsSync(绝对)) continue
    条目s.push({ 路径, bytes: statSync(绝对).size })
  }
  return 条目s
}

function 人类(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function main(): void {
  const 自检失败 = 自检()
  if (自检失败 !== undefined) {
    console.error(`✗ 闸门失效（体积闸自检没红）：${自检失败}`)
    process.exit(2)
  }
  if (!existsSync(账本路径)) {
    console.error(`✗ 闸门失效：找不到账本 ${账本路径}`)
    process.exit(2)
  }
  let 账本: 体积账本
  try {
    账本 = JSON.parse(readFileSync(账本路径, 'utf8')) as 体积账本
  } catch (error) {
    console.error(`✗ 闸门失效：账本读不出：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  let 条目s: { 路径: string; bytes: number }[]
  try {
    条目s = 读tracked()
  } catch (error) {
    console.error(`✗ 闸门失效：git ls-files 跑不了：${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  if (条目s.length < MIN_文件数) {
    console.error(`✗ 闸门失效：只扫到 ${条目s.length} 个 tracked 文件（下限 ${MIN_文件数}）`)
    process.exit(2)
  }
  if (process.argv.includes('--tighten')) {
    const 总 = 条目s.reduce((n, e) => n + e.bytes, 0)
    账本.redline = { totalBytes: Math.ceil(总 / 1024) * 1024 }
    for (const [前缀, 上限] of Object.entries(账本.scopes)) {
      const 实测 = Math.ceil(
        条目s
          .filter((e) => e.路径.startsWith(前缀) && !命中任一模式(e.路径, 账本))
          .reduce((n, e) => n + e.bytes, 0) / 1024,
      ) * 1024
      账本.scopes[前缀] = Math.min(上限, 实测) // 只降不升
    }
    for (const [模式, 上限] of Object.entries(账本.patterns ?? {})) {
      const 实测 = Math.ceil(条目s.filter((e) => 匹配模式(e.路径, 模式)).reduce((n, e) => n + e.bytes, 0) / 1024) * 1024
      ;(账本.patterns ??= {})[模式] = Math.min(上限, 实测)
    }
    writeFileSync(账本路径, `${JSON.stringify(账本, null, 2)}\n`, 'utf8')
    console.log(`✓ 体积账本已收紧到当前实测（total ${人类(账本.redline.totalBytes)}）`)
    return
  }
  const 问题 = 判定体积(条目s, 账本)
  if (问题.length > 0) {
    console.error(`✗ tracked 体积闸失败：${问题.length} 处`)
    for (const p of 问题) {
      console.error(`  [${p.kind}] ${p.scope}：${人类(p.bytes)} 超过上限 ${人类(p.cap)}（多 ${人类(p.bytes - p.cap)}）`)
    }
    console.error(
      '\n处理：清理对应目录里已完成的调研/过程产物（移出仓或压缩），或 `node scripts/check-tracked-budget.ts --tighten` 收紧账本。' +
        '\n      `pattern-over` 是**专属账**（如 `spec/*-history.md`）：只能合并/删过时段，不许上调——它会一直涨的话，分账就没意义了。',
    )
    process.exit(1)
  }
  const 总 = 条目s.reduce((n, e) => n + e.bytes, 0)
  console.log(`✓ tracked 体积闸通过：${条目s.length} 个文件共 ${人类(总)}（上限 ${人类(账本.redline.totalBytes)}；分项 ${Object.keys(账本.scopes).join(' / ')}${账本.patterns !== undefined && Object.keys(账本.patterns).length > 0 ? `；模式账 ${Object.keys(账本.patterns).join(' / ')}` : ''}）`)
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
