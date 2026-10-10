import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { READ_ENTRIES, TRUTH_READ_PATHS, type ReadEntry } from '../../src/session/corruption-policy.ts'

/**
 * 读真相的路径 × 损坏策略守卫（`spec/corruption-policy.md`，`G3-38`）。
 *
 * 要钉死的性质：**全仓每条读会话真相（事件日志）的路径都必须逐条登记在 `TRUTH_READ_PATHS` 里**，
 * 且登记表里不许有幽灵条目 —— 检测器实测与注册表**双向**对得上；更要紧的是
 * **每条都要声明「遇到损坏怎么办 + 使用者怎么知道」**（静默必须是有据的）。
 *
 * **防塌陷自证 + 检测器正负例**：空集上的「全部登记」是真命题，不是检查通过 ⇒
 * 扫描面下限 / 五个入口全部命中 / 清单自证 / 声明成文 / 检测器正负例，任一缺席都判**守卫自身失效**。
 */

const here = dirname(fileURLToPath(import.meta.url))
/** packages/core/test/session → 仓根 */
const 仓根 = resolve(here, '..', '..', '..', '..')

/**
 * 第一方包的源码面。`packages/cordis` 与 `packages/cosmokit` 是**内联上游**
 * （文件头 `// @ts-nocheck // vendor: …`），不是本仓编写的代码 ⇒ 不入面。
 */
const 第一方面: string[] = [
  'packages/core/src',
  'packages/server/src',
  'packages/cli/src',
  'packages/protocol/src',
]

type 读源码 = (文件: string) => string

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

/**
 * 去注释（行级启发式）：整行注释（`//` / `*` / `/*` 起头）、行尾注释。
 * **偏保守** —— 只把明显是注释的行/尾去掉；宁可少去，也不误删代码
 * （所以注册表文件自身也不许出现「入口名 + 左括号」的写法）。
 */
function 去注释(源: string): string {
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

/**
 * 检测器：给定文件表与读源码 ⇒ `file → 该文件出现的读入口`（按 `READ_ENTRIES` 序）。
 *
 * 排除 `function 入口名(` 的**定义处**（那是定义，不是读点）；命中落在**非注释**行上。
 */
function 检测读真相(文件表: readonly string[], 读: 读源码): Map<string, ReadEntry[]> {
  const 出 = new Map<string, ReadEntry[]>()
  for (const f of 文件表) {
    const 源 = 去注释(读(f).replaceAll('\r\n', '\n'))
    const 命中 = new Set<ReadEntry>()
    for (const 名 of READ_ENTRIES) {
      const 前界 = 名.includes('.') ? '' : '(?<!function )'
      const 正则 = new RegExp(`${前界}${名.replace('.', '\\.')}\\(`, 'g')
      if (正则.test(源)) 命中.add(名)
    }
    if (命中.size > 0) 出.set(f, READ_ENTRIES.filter((n) => 命中.has(n)))
  }
  return 出
}

const 读真源码: 读源码 = (文件) => readFileSync(resolve(仓根, 文件), 'utf8')

/** 内存源码表 → 读源码（检测器自证用：不碰真文件，免得为自证去改真源码）。 */
function 假读(表: [string, string][]): 读源码 {
  const 内存表 = new Map(表)
  return (文件) => 内存表.get(文件) ?? ''
}

/** 真源码面（第一方包的 `.ts`）。 */
const 真文件表 = 第一方面.flatMap(列目录)

const 合法policy = new Set(['fail-loud', 'tolerate-last-line', 'windowed', 'skip-and-say'])
const 合法notice = new Set(['throw', 'onTruncated', 'corrupt-flag', 'skipped-list', 'repairs-ledger', 'window'])

describe('读真相的路径 × 损坏策略：注册表逐条声明（spec/corruption-policy.md）', () => {
  it('★ 正向穷尽：检测器实测的每个读真相文件都已在注册表里', () => {
    const 登记 = new Set(TRUTH_READ_PATHS.map((e) => e.file))
    const 未登记 = [...检测读真相(真文件表, 读真源码).keys()].filter((f) => !登记.has(f)).sort()
    expect(未登记).toEqual([])
  })

  it('★ 反向穷尽（无幽灵）：注册表里每条都能被真源码检测器实测到', () => {
    const 实测 = 检测读真相(真文件表, 读真源码)
    const 幽灵 = TRUTH_READ_PATHS.filter((e) => !实测.has(e.file)).map((e) => e.file)
    expect(幽灵).toEqual([])
  })

  it('★ 条目保真：每条声明的 entry = 检测器在该文件实测到的入口（加一种新入口也必红）', () => {
    const 实测 = 检测读真相(真文件表, 读真源码)
    const 不符 = TRUTH_READ_PATHS.filter((e) => {
      const 真 = 实测.get(e.file)
      return 真 === undefined || 真.length !== 1 || 真[0] !== e.entry
    }).map((e) => `${e.file}：声明 ${e.entry}，实测 [${(实测.get(e.file) ?? []).join(', ')}]`)
    expect(不符).toEqual([])
  })

  it('★ 防塌陷：文件数 ≥ 15，且 5 个读入口在扫描面上**全部**出现过', () => {
    const 实测 = 检测读真相(真文件表, 读真源码)
    expect(真文件表.length).toBeGreaterThanOrEqual(50)
    expect(实测.size).toBeGreaterThanOrEqual(15)
    expect(TRUTH_READ_PATHS.length).toBeGreaterThanOrEqual(15)
    const 见过 = new Set([...实测.values()].flat())
    expect(READ_ENTRIES.filter((n) => !见过.has(n))).toEqual([])
  })

  it('★ 清单自证：注册表里每个 file 都真实存在（错别字会让守卫永远返空）', () => {
    for (const e of TRUTH_READ_PATHS) {
      expect(existsSync(resolve(仓根, e.file)), `清单里的 ${e.file} 不存在`).toBe(true)
    }
  })

  it('★ 声明成文：why 够长且 policy / notice 取值合法（静默必须是有据的）', () => {
    for (const e of TRUTH_READ_PATHS) {
      expect(e.why.length, `${e.file} 的 why 太短`).toBeGreaterThanOrEqual(12)
      expect(合法policy.has(e.policy), `${e.file} 的 policy 非法：${e.policy}`).toBe(true)
      expect(合法notice.has(e.notice), `${e.file} 的 notice 非法：${e.notice}`).toBe(true)
    }
  })

  it('★ 检测器自证：真读点必须报出', () => {
    const 命中 = 检测读真相(['a.ts'], 假读([['a.ts', 'const r = await replayFile(f)\n']]))
    expect([...命中]).toEqual([['a.ts', ['replayFile']]])
  })

  it('★ 检测器自证（负例·注释）：注释里的入口名不许报', () => {
    const 命中 = 检测读真相(
      ['b.ts'],
      假读([['b.ts', '/** 调用方传 `EventLog.restore(x).snapshot()`——见 spec。 */\nconst y = 1\n']]),
    )
    expect([...命中]).toEqual([])
  })

  it('★ 检测器自证（负例·无读点）：不含读入口的源码不许报', () => {
    const 命中 = 检测读真相(['c.ts'], 假读([['c.ts', 'export const x = 1\n']]))
    expect([...命中]).toEqual([])
  })
})
