import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { IN_PROCESS_STATE } from '../../src/session/in-process-state.ts'

/**
 * 进程内状态逐条声明豁免守卫（`CLAUDE.md:28-34` 原则 1 豁免条款；
 * 落地口径见 `spec/in-process-state.md`，`G3-36`）。
 *
 * 要钉死的性质：**全仓模块级可变绑定（进程内状态）必须逐条登记在 `IN_PROCESS_STATE` 里**，
 * 且登记表里不许有幽灵条目 —— 检测器实测与注册表**双向**对得上。
 *
 * **三条防塌陷自证 + 检测器负例**（`spec/in-process-state.md` 决策 5）：空集上的「全部登记」是真命题，
 * 不是检查通过 ⇒ 扫描面下限 / 清单自证 / 声明成文 / 检测器正负例，任一缺席都判**守卫自身失效**。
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
  'packages/computer-use/src',
  'packages/memory/src',
  'packages/terminal/src',
  'packages/server/src',
  'packages/cli/src',
  'packages/protocol/src',
]

type 读源码 = (文件: string) => string
type 一条命中 = { file: string; symbol: string }

/** 递归列出一个相对目录下的全部 `.ts`（相对仓根的路径，**一律正斜杠**——注册表按 POSIX 形态书写）。 */
function 列目录(相对目录: string): string[] {
  const 出: string[] = []
  const 走 = (绝对: string): void => {
    for (const 名 of readdirSync(绝对)) {
      const 全 = join(绝对, 名)
      if (statSync(全).isDirectory()) 走(全)
      else if (全.endsWith('.ts')) 出.push(relative(仓根, 全).split('\\').join('/'))
    }
  }
  走(resolve(仓根, 相对目录))
  return 出.sort()
}

/** 把绑定名转成可安全嵌进 `RegExp` 的字面量（中文 / `$` / `_` 都可能在名字里）。 */
function 转义(名: string): string {
  return 名.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 标识符字符类（含中文）——`\b` 在无 `u` 标志下只认 ASCII `\w`，对中文名**静默失效**，故自带前后界。 */
const 标识符 = '\\w$\\u4e00-\\u9fa5'
const 前界 = `(?<![${标识符}])`

/** 具名启发式：该绑定在**同文件内**是否被改写（读 `NAME.method(` 或 `NAME[` 下标写入）。 */
function 被改写(源: string, 名: string, 形态: 'container' | 'array'): boolean {
  const n = 转义(名)
  const 方法 =
    形态 === 'container' ? '(add|delete|set|clear)' : '(push|pop|shift|unshift|splice|sort|reverse|fill|set)'
  return new RegExp(`${前界}${n}\\.${方法}\\s*\\(`).test(源) || new RegExp(`${前界}${n}\\s*\\[`).test(源)
}

/**
 * R4 的改写判定：**对象字面量的字段被赋值**（`NAME.字段 = …` / `+=` / `++` / `--`）。
 *
 * 为什么单独一条（2026-10-20，刀70 补）：`const X = { 计数: 0 }` + `X.计数 += 1` 与 `let` 一样是
 * **模块级可变状态**，但 R1–R3 全都不认它（R3 只认「整行就 `{}`」）⇒ 漏报。实测补上这条口径时
 * 全仓只有一处命中（`screen.ts` 的 `屏幕缓存统计`），所以这条不是把守卫淹成噪声的那类扩张。
 */
function 字段被改写(源: string, 名: string): boolean {
  const n = 转义(名)
  const 字段 = '[\\w$\\u4e00-\\u9fa5]+'
  // `=(?!=)` 排除 `==`；`=>`（箭头）那种右边不会是字段名，前面前界已挡住
  if (new RegExp(`${前界}${n}\\.${字段}\\s*(?:\\+=|=(?![=>])|\\+\\+|--)`).test(源)) return true
  // 下标**写入**才算：`NAME[k] = …` / `NAME[k] += …`。这里比 R2/R3 的 `NAME[` 收窄——
  // 那几个容器口径可以「只多报」，而对象字面量在仓里大量是查表（`THEMES[选择]`、`PROFILE_ORDER[to]`），
  // 宽口径会把三张只读表一次全报成状态（2026-10-20 实测，见 R4 的注释）
  return new RegExp(`${前界}${n}\\s*\\[[^\\]\\n]*\\]\\s*(?:\\+=|=(?![=>]))`).test(源)
}

/**
 * 检测器：给定文件表与读源码，找出**模块级（行首零缩进）可变绑定**。
 *
 * - **R1**：`let NAME` —— 可变绑定本身即进程内状态。
 * - **R2**：`const NAME = new Map|Set|WeakMap|WeakSet(...)` 且同文件内被改写。
 * - **R3**：`const NAME = []` / `= {}`（整行就这些）且同文件内被改写。
 * - **R4**：`const NAME = { …字段… }`（**单行**对象字面量）且同文件内**字段被赋值**。
 *
 * **不可变常量（`const X = new Set([…])` 从无改写）不报** —— 这是与「见到容器就报」的朴素扫描的
 * 关键区别（实测 27 个容器里 23 个是不可变查表）。
 */
function 检测模块级可变状态(文件表: string[], 读: 读源码): 一条命中[] {
  const 出: 一条命中[] = []
  const 名字 = '[A-Za-z_$\\u4e00-\\u9fa5][\\w$\\u4e00-\\u9fa5]*'
  for (const f of 文件表) {
    const 源 = 读(f).replaceAll('\r\n', '\n')
    const 行 = 源.split('\n')
    for (const 原文 of 行) {
      const L = 原文 ?? ''
      const let式 = new RegExp(`^(?:export\\s+)?let\\s+(${名字})\\s*[:=]`).exec(L)
      if (let式?.[1] !== undefined) {
        出.push({ file: f, symbol: let式[1] })
        continue
      }
      const 容器式 = new RegExp(
        `^(?:export\\s+)?const\\s+(${名字})\\s*(?::[^=]+)?=\\s*new\\s+(?:Map|Set|WeakMap|WeakSet)\\b`,
      ).exec(L)
      if (容器式?.[1] !== undefined) {
        const n = 容器式[1]
        if (被改写(源, n, 'container')) 出.push({ file: f, symbol: n })
        continue
      }
      const 数组式 = new RegExp(`^(?:export\\s+)?const\\s+(${名字})\\s*(?::[^=]+)?=\\s*(?:\\[\\]|\\{\\})\\s*$`).exec(L)
      if (数组式?.[1] !== undefined) {
        const n = 数组式[1]
        if (被改写(源, n, 'array')) 出.push({ file: f, symbol: n })
        continue
      }
      // R4：单行对象字面量（至少一个字段，故与 R3 的 `{}` 互斥）
      const 记录式 = new RegExp(
        `^(?:export\\s+)?const\\s+(${名字})\\s*(?::[^=\\n]+)?=\\s*\\{[^}]+\\}\\s*(?:as\\s+const)?\\s*$`,
      ).exec(L)
      if (记录式?.[1] !== undefined) {
        const n = 记录式[1]
        if (字段被改写(源, n)) 出.push({ file: f, symbol: n })
      }
    }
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

/** `{file, symbol}` 的稳定键。 */
function 键(一: 一条命中): string {
  return `${一.file}\u0000${一.symbol}`
}

describe('进程内状态逐条声明豁免：模块级可变绑定（spec/in-process-state.md）', () => {
  it('★ 正向穷尽：检测器实测的每个模块级可变状态都已在注册表里', () => {
    const 登记 = new Set(IN_PROCESS_STATE.map((e) => `${e.file}\u0000${e.symbol}`))
    const 未登记 = 检测模块级可变状态(真文件表, 读真源码)
      .filter((一) => !登记.has(键(一)))
      .map((一) => 键(一).replace('\u0000', ' : '))
    expect(未登记).toEqual([])
  })

  it('★ 反向穷尽（无幽灵）：注册表里每条都能被检测器实测到', () => {
    const 实测 = new Set(检测模块级可变状态(真文件表, 读真源码).map(键))
    const 幽灵 = IN_PROCESS_STATE.filter((e) => !实测.has(`${e.file}\u0000${e.symbol}`)).map(
      (e) => `${e.file} : ${e.symbol}`,
    )
    expect(幽灵).toEqual([])
  })

  it('★ 扫描面下限：实测命中数 ≥ 18，注册表条数 ≥ 18（防塌陷 ⇒ 空集上的真命题）', () => {
    expect(真文件表.length).toBeGreaterThanOrEqual(50)
    expect(检测模块级可变状态(真文件表, 读真源码).length).toBeGreaterThanOrEqual(18)
    expect(IN_PROCESS_STATE.length).toBeGreaterThanOrEqual(18)
  })

  it('★ 清单自证：注册表里每个 file 都真实存在（错别字会让守卫永远返空）', () => {
    for (const e of IN_PROCESS_STATE) {
      expect(existsSync(resolve(仓根, e.file)), `清单里的 ${e.file} 不存在`).toBe(true)
    }
  })

  it('★ 声明成文：每条 why 非空且够长（CLAUDE.md:34 要的是「声明」）', () => {
    for (const e of IN_PROCESS_STATE) {
      expect(e.why.length, `${e.file} : ${e.symbol} 的 why 太短`).toBeGreaterThanOrEqual(12)
    }
  })

  it('★ 检测器自证：模块级 `let` 必须报出', () => {
    const 命中 = 检测模块级可变状态(['a.ts'], 假读([['a.ts', 'let 缓存: Map<string, number> | undefined\n']]))
    expect(命中.map(键)).toEqual(['a.ts\u0000缓存'])
  })

  it('★ 检测器自证：被改写的模块级 `Map` 必须报出', () => {
    const 命中 = 检测模块级可变状态(
      ['b.ts'],
      假读([['b.ts', 'const 表 = new Map<string, number>()\n表.set("k", 1)\n']]),
    )
    expect(命中.map(键)).toEqual(['b.ts\u0000表'])
  })

  it('★ 检测器自证（负例）：不可变常量 `Set`（从无改写）必须不报', () => {
    const 命中 = 检测模块级可变状态(
      ['c.ts'],
      假读([['c.ts', "const 常量表 = new Set(['a', 'b'])\n"]]),
    )
    expect(命中).toEqual([])
  })

  it('★ 检测器自证 —— 字段被赋值的对象字面量（R4）必须报出', () => {
    const 命中 = 检测模块级可变状态(
      ['d.ts'],
      假读([['d.ts', 'export const 统计 = { 命中: 0, 未命中: 0 }\n统计.命中 += 1\n']]),
    )
    expect(命中.map(键)).toEqual(['d.ts\u0000统计'])
  })

  it('★ 检测器自证（负例）—— 只读的对象字面量必须不报（R4 不许把查表淹成状态）', () => {
    const 命中 = 检测模块级可变状态(
      ['e.ts'],
      假读([['e.ts', 'const 槽位 = { 用户: "green", 系统: "gray" }\nconst x = 槽位.用户\n']]),
    )
    expect(命中).toEqual([])
  })
})
