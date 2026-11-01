import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 依赖方向守卫：**真相路径不得读取派生索引**（`spec/derived-index.md` C5；
 * 落地口径见 `spec/no-second-truth.md`）。
 *
 * 为什么查「传递闭包」而不是「直接 import」：`fold.ts` 自己干净不等于它够不着索引——
 * 它经 `compaction.ts → context-budget.ts → …` 同样能碰到。
 *
 * **三条防塌陷自证**（`spec/no-second-truth.md` 决策 5）：空集上的「零违规」是真命题，
 * 不是检查通过 ⇒ 扫描面下限 / 清单文件存在 / 正例对照，任一缺席都判**守卫自身失效**。
 */

const here = dirname(fileURLToPath(import.meta.url))
/** packages/core/test → 仓根 */
const 仓根 = resolve(here, '..', '..', '..')

/**
 * C5 的「真相路径」根（决策 2）：共同决定 `FoldedSession` 内容的那 9 个模块。
 * **数目标死 9**（对齐 `routes.test.ts` 的端点计数闸）：改这份界定是设计决策，
 * 必须显式改判据 —— 不许悄悄多一个或少一个。
 */
const 真相路径根: string[] = [
  'packages/core/src/session/storage/jsonl.ts',
  'packages/core/src/session/storage/log-io.ts',
  'packages/core/src/session/storage/atomic-file.ts',
  'packages/core/src/session/event-log.ts',
  'packages/core/src/session/fold.ts',
  'packages/core/src/session/compaction.ts',
  'packages/core/src/session/recovery.ts',
  'packages/core/src/session/context-budget.ts',
  'packages/core/src/session/reclaim-gate.ts',
]

/** C5 的「派生索引」（决策 3）：目录级（`search/` 下新增文件默认入面）+ 域适配件。 */
const 派生索引目录 = 'packages/core/src/search'
const 派生索引文件: string[] = ['packages/core/src/session/search-index.ts']

/** 一条依赖边；`类型` 标它是否 `import type` —— 值与类型都算违规（决策 4）。 */
type 一条边 = { 从: string; 到: string; 类型: boolean }
type 读源码 = (文件: string) => string

/**
 * 抓三类相对依赖：带 `from` 的静态 import/export（含 `import type`）、
 * 副作用 `import './x.ts'`、动态 `import('./x.ts')`。裸模块名与绝对路径不跟——
 * 真相路径与派生索引都在本包内，跨包依赖不是本守卫的事。
 */
function 解析相对依赖(源: string): { 到: string; 类型: boolean }[] {
  const 归一 = 源.replaceAll('\r\n', '\n')
  const 出: { 到: string; 类型: boolean }[] = []
  // 入参来自正则捕获组（`noUncheckedIndexedAccess` 下是 `string | undefined`），逐处守卫
  const 收 = (路: string | undefined, 子句?: string): void => {
    if (路 === undefined) return
    // `import type { … }`（语句级）与 `import { type X }`（内联级）都算类型
    const 类型 = 子句 !== undefined && (/^\s*type\b/.test(子句) || /\btype\s*\{/.test(子句))
    出.push({ 到: 路, 类型 })
  }
  for (const m of 归一.matchAll(/(?:^|\n)[ \t]*(?:import|export)([^'"\n]*?)\bfrom\s*['"](\.[^'"]+)['"]/g)) 收(m[2], m[1])
  for (const m of 归一.matchAll(/(?:^|\n)[ \t]*import\s*['"](\.[^'"]+)['"]/g)) 收(m[1])
  for (const m of 归一.matchAll(/\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g)) 收(m[1])
  return 出
}

/** 沿 import 图做传递闭包（入口自身也算闭包成员）；边一并带出，供诊断用。 */
function 传递闭包(入口: string[], 读: 读源码): { 模块: Set<string>; 边: 一条边[] } {
  const 模块 = new Set<string>()
  const 边: 一条边[] = []
  const 栈 = [...入口]
  while (栈.length > 0) {
    const 当前 = 栈.pop()
    if (当前 === undefined || 模块.has(当前)) continue
    模块.add(当前)
    for (const 一 of 解析相对依赖(读(当前))) {
      const 到 = 归一化(当前, 一.到)
      if (!到.startsWith('packages/')) continue
      边.push({ 从: 当前, 到, 类型: 一.类型 })
      if (!模块.has(到)) 栈.push(到)
    }
  }
  return { 模块, 边 }
}

/** 递归列出一个相对目录下的全部 `.ts`（相对仓根的路径）。 */
function 列目录(相对目录: string): string[] {
  const 出: string[] = []
  const 走 = (绝对: string): void => {
    for (const 名 of readdirSync(绝对)) {
      const 全 = join(绝对, 名)
      if (statSync(全).isDirectory()) 走(全)
      else if (全.endsWith('.ts')) 出.push(relative(仓根, 全))
    }
  }
  走(resolve(仓根, 相对目录))
  return 出.sort()
}

const 读真源码: 读源码 = (文件) => readFileSync(resolve(仓根, 文件), 'utf8')

/** 内存源码表 → 读源码（检测器自证用：不碰真文件，免得为自证去改真源码）。 */
function 假读(表: [string, string][]): 读源码 {
  const 内存表 = new Map(表)
  return (文件) => 内存表.get(文件) ?? ''
}

/** 判定一个模块路径是否落在「派生索引」面内。 */
function 是派生索引(文件: string): boolean {
  return 派生索引文件.includes(文件) || 文件.startsWith(派生索引目录 + '/')
}

describe('没有第二真相：真相路径不读派生索引（spec/no-second-truth.md）', () => {
  it('★ 真相路径的传递闭包与派生索引零相交（值与类型都算）', () => {
    const { 模块, 边 } = 传递闭包(真相路径根, 读真源码)
    // 用**边**报错：直接指出「谁 → 谁」；只报模块名的话，还得自己反推是从哪绕进去的
    const 越界 = 边.filter((e) => 是派生索引(e.到) || 是派生索引(e.从))
    expect(越界.map((e) => `${e.从} --(${e.类型 ? 'type' : '值'})--> ${e.到}`)).toEqual([])
    expect([...模块].filter(是派生索引)).toEqual([])
  })

  it('★ 扫描面下限：闭包规模不低于 15（防解析器塌陷 ⇒ 空集上的真命题）', () => {
    const { 模块 } = 传递闭包(真相路径根, 读真源码)
    expect(模块.size).toBeGreaterThanOrEqual(15)
  })

  it('★ 清单自证：根=9、所有清单文件都存在（错别字会让守卫永远返空）', () => {
    expect(真相路径根.length).toBe(9)
    for (const f of [...真相路径根, ...派生索引文件]) {
      expect(existsSync(resolve(仓根, f)), `清单里的 ${f} 不存在`).toBe(true)
    }
    expect(列目录(派生索引目录).length).toBeGreaterThanOrEqual(2)
  })

  it('★ 正例对照：装配点与检索消费方确实 import 了派生索引（否则是检测器返空）', () => {
    const 消费方 = ['packages/core/src/session/project-paths.ts', 'packages/core/src/session/search.ts']
    for (const f of 消费方) {
      const 有 = 解析相对依赖(读真源码(f)).some((一) => 是派生索引(归一化(f, 一.到)))
      expect(有, `${f} 不再 import 派生索引——检测器会因此永远返空`).toBe(true)
    }
  })

  it('★ 检测器自证：给真相路径根塞一条**值** import ⇒ 必须报出触达', () => {
    const { 模块, 边 } = 传递闭包(['packages/core/src/session/fold.ts'], 假读([
      ['packages/core/src/session/fold.ts', "import { SessionIndex } from './search-index.ts'\n"],
      ['packages/core/src/session/search-index.ts', ''],
    ]))
    expect([...模块].filter(是派生索引).length).toBeGreaterThan(0)
    expect(边.find((e) => 是派生索引(e.到))?.类型).toBe(false)
  })

  it('★ 检测器自证：换成 `import type` 同样报出，且边被标为类型（决策 4 无例外）', () => {
    const { 模块, 边 } = 传递闭包(['packages/core/src/session/fold.ts'], 假读([
      ['packages/core/src/session/fold.ts', "import type { SessionIndex } from './search-index.ts'\n"],
      ['packages/core/src/session/search-index.ts', ''],
    ]))
    expect([...模块].filter(是派生索引).length).toBeGreaterThan(0)
    expect(边.find((e) => 是派生索引(e.到))?.类型).toBe(true)
  })

  it('★ 检测器自证：`search/` 目录内的**新文件**默认入面（决策 3 的目录级）', () => {
    const { 模块 } = 传递闭包(['packages/core/src/session/compaction.ts'], 假读([
      ['packages/core/src/session/compaction.ts', "import '../search/future-thing.ts'\n"],
      ['packages/core/src/search/future-thing.ts', ''],
    ]))
    expect([...模块].filter(是派生索引)).toEqual(['packages/core/src/search/future-thing.ts'])
  })
})

/** 把「从某文件出发的相对 import」规范化成仓根相对路径（仓根相对一律正斜杠：Windows 的 relative 给反斜杠）。 */
function 归一化(从文件: string, 相对路: string): string {
  let 全 = relative(仓根, resolve(仓根, dirname(从文件), 相对路)).split(sep).join('/')
  if (!/\.(ts|tsx|json)$/.test(全)) 全 += '.ts'
  return 全
}
