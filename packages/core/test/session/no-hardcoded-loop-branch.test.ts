import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { 去注释 } from '../support/source-scan.ts'

/**
 * 结构门：红线③「**它们是 Step，不是 if**」的机械化（`CLAUDE.md` 跨模块禁忌第 4 条）。
 *
 * 此前这条红线**只有纪律、没有闸**（`TODO-archive/2026-10.md` 的 `X-02` 如实登记为「无机械闸
 * （结构分析代价高）⇒ 触发条件」）——而实测它**已经在漂**：compaction 长出了两条并行实现
 * （`request-step.ts` 的内联 `while` 与 `scheduler/steps/overflow.ts` 的 `compactStep`），
 * 各自带一份「熔断 3 / 保留 8」。登记缺口并没有阻止漂移 ⇒ 本片把它变成能变红的闸。
 *
 * 两条判定：
 *  · **R1 分支写死**：主循环/调度器里的**分支构造**（`if` / `else if` / `while` / `switch` / `case`）
 *    不许出现业务关键词（`overflow` / `compaction` / `textLoop` / `fork`）—— 那些词是 **step 的 id
 *    或状态字段**，不该是判据的条件。
 *    **为什么只扫分支构造、不扫「词出现在文件里」**：同一批词的**字段名/类型声明**（`ctx.compactionStop`）
 *    是合法的（它压根不是分支）——第一版按「词在文件里」写，当场把 `scheduler.ts` 的合法字段判违规。
 *  · **R2 同一事实两处**：登记在册的「单一来源」事实必须**只有一处**——压缩引擎的调用面
 *    （`compactSession(`）只许 1 处；压缩策略常量只许**定义** 1 次。
 *
 * **射程边界（如实记，三条都在射程外）**：① 只认**分支语句**——表达式级分支（三元链、
 * `??` 优先级链，如 `runner.ts:1247-1252` 的停因说明链与 `compactionStopReason ?? budgetStop ?? …`）
 * 不在射程，收进来要先重构 run 收尾（触发条件记在 `TODO-archive/2026-10.md`）。
 * ② 关键词是**红线原文那四个**，不是「所有业务词」；R2 只认**登记在册**的事实，不是全仓查重。
 * ③ **判据是行内局部的**：`if (ctx.overflow)` 这种直接形态抓得住；先把关键词存进变量/辅助函数再分支
 * （`const x = ctx.overflow; if (x) …`）**抓不住** —— 那要数据流分析（`X-02` 说的「结构分析代价高」正是此意）。
 * ⇒ 本闸是**回归守卫**（挡住最省事的那种写法），不是「形式化证明循环里不存在业务分支」。
 */

const here = dirname(fileURLToPath(import.meta.url))
/** `here` = `<repo>/packages/core/test/session` ⇒ 上溯 4 层是仓根。 */
const 仓根 = resolve(here, '..', '..', '..', '..')

/** 第一方面（与 `side-channel.test.ts` / `corruption-policy.test.ts` 同一口径）。 */
const 第一方面 = ['packages/core/src', 'packages/server/src', 'packages/cli/src', 'packages/protocol/src']

/** 分支构造（控制流语句）。**不含三元 `?` 与 `??`** —— 见文件头的射程边界。 */
const 分支构造 = /\b(?:if|else\s+if|while|switch|case)\b/

/** 找出「分支构造行里出现业务关键词」的行（导出供自证用）。 */
export function 找分支硬编码(源码: string, 关键词: readonly string[]): string[] {
  const 出: string[] = []
  for (const [i, 行] of 去注释(源码).split('\n').entries()) {
    if (!分支构造.test(行)) continue
    const 命中 = 关键词.filter((词) => 行.includes(词))
    if (命中.length > 0) 出.push(`第 ${i + 1} 行：${行.trim()}（命中 ${命中.join('、')}）`)
  }
  return 出
}

/** 数某个模式在源码（去注释后）里出现几次（导出供自证用）。 */
export function 数处数(源码: string, 模式: RegExp): number {
  return 去注释(源码).match(模式)?.length ?? 0
}

interface 分支禁令 {
  readonly file: string
  readonly 关键词: readonly string[]
  readonly why: string
}

/** R1 受检面：主循环/调度器。加文件 = 把「这里也不许写死分支」表态一次。 */
const 禁分支面: readonly 分支禁令[] = [
  {
    file: 'packages/core/src/session/scheduler/scheduler.ts',
    关键词: ['overflow', 'compaction', 'textLoop', 'fork'],
    why: '调度器是红线③的**字面射程**：「调度器/主循环里不出现任何业务分支关键词」，那些是 step 的 id。',
  },
]

interface 单一来源条目 {
  readonly what: string
  readonly 模式: RegExp
  readonly 处数: number
  readonly why: string
}

/** R2 受检面：登记在册的「同一事实只许一处」。 */
const 单一来源: readonly 单一来源条目[] = [
  {
    what: '压缩引擎的调用面（`compactSession(` 的**调用**，定义行不算）',
    模式: /(?<!function\s)compactSession\(/g,
    处数: 1,
    why: '三条驱动路径（预算主动压 / 溢出紧急压 / 议会场末压）必须经**同一个**入口 ⇒ 引擎的调用面只有一处，配置语义不会各自漂。',
  },
  {
    what: '压缩熔断上限 MAX_COMPACTIONS',
    模式: /export const MAX_COMPACTIONS\b/g,
    处数: 1,
    why: '「连续压几次就熔断」是一个业务事实（三家实读都是 3）；两处各写一个 `3` 就是它有两份真相。',
  },
  {
    what: '预算路径缺省保留窗口 DEFAULT_KEEP_MESSAGES',
    模式: /export const DEFAULT_KEEP_MESSAGES\b/g,
    处数: 1,
    why: '缺省保留 8 条是同一个事实；此前它同时存在于 `request-step` 与 `overflow` 两份。',
  },
  {
    what: '溢出路径保留窗口下限 MIN_KEEP_MESSAGES',
    模式: /export const MIN_KEEP_MESSAGES\b/g,
    处数: 1,
    why: '逐次减半的地板值（2）同样只该有一处。',
  },
]

function 列源文件(): string[] {
  const 出: string[] = []
  const 走 = (绝对目录: string): void => {
    for (const 名 of readdirSync(绝对目录)) {
      const 绝对 = join(绝对目录, 名)
      if (statSync(绝对).isDirectory()) {
        if (名 === 'node_modules' || 名 === 'dist') continue
        走(绝对)
      } else if (名.endsWith('.ts')) 出.push(relative(仓根, 绝对))
    }
  }
  for (const 面 of 第一方面) 走(join(仓根, 面))
  return 出.sort()
}

const 真源文件 = 列源文件()
const 读 = (相对路径: string): string => readFileSync(join(仓根, 相对路径), 'utf8')

describe('红线③机械化：分支写死（R1）', () => {
  it('★ 主循环/调度器的**分支构造**里不出现业务关键词（它们是 step，不是 if）', () => {
    expect(禁分支面.length, '受检面空 ⇒ 下面的循环空转（空集上的真命题不是检查通过）').toBeGreaterThan(0)
    const 全部: string[] = []
    for (const 条目 of 禁分支面) {
      const 违规 = 找分支硬编码(读(条目.file), 条目.关键词)
      for (const v of 违规) 全部.push(`${条目.file} ${v}`)
    }
    expect(全部, `分支里写死了业务关键词 ${全部.length} 处：\n${全部.join('\n')}`).toEqual([])
  })
})

describe('同一事实两处（R2）：登记在册的单一来源必须真只一处', () => {
  it('★ 每个登记事实在全仓第一方面里的出现次数**恰等于**声明处数', () => {
    expect(单一来源.length).toBeGreaterThan(0)
    const 实测 = 单一来源.map((条目) => {
      const 总 = 真源文件.reduce((和, 文件) => 和 + 数处数(读(文件), 条目.模式), 0)
      return { 条目, 总 }
    })
    for (const { 条目, 总 } of 实测) {
      expect(总, `${条目.what} 实测 ${总} 处（应为 ${条目.处数}）—— 同一事实不许两处`).toBe(条目.处数)
    }
  })

  it('★ 防塌陷自证：扫描面不许缩水，且「为什么」都成文', () => {
    expect(真源文件.length, '扫描面塌了 ⇒ 上面的「实测 0 处」会变成假绿').toBeGreaterThanOrEqual(50)
    for (const 条目 of 单一来源) {
      expect(条目.why.length, `${条目.what} 的 why 太短`).toBeGreaterThanOrEqual(12)
    }
  })
})

describe('检测器自证（闸要证明自己拦得住）', () => {
  it('★ R1 正例：分支里的业务关键词被抓；**反例**：字段名/赋值不算、无关分支不算', () => {
    expect(找分支硬编码('if (ctx.overflow?.triggered) { compact() }', ['overflow'])).toHaveLength(1)
    expect(找分支硬编码('while (compactionNeeded()) { compact() }', ['compaction'])).toHaveLength(1)
    expect(找分支硬编码('switch (kind) { case "fork": break }', ['fork'])).toHaveLength(1)
    // 字段名 / 赋值 / 类型声明**不是分支** ⇒ 不许误报（第一版按「词在文件里」写就误报了 `ctx.compactionStop`）
    expect(找分支硬编码('ctx.compactionStop = { attempts: 3 }', ['compaction'])).toEqual([])
    expect(找分支硬编码('const textLoop = detect()', ['textLoop'])).toEqual([])
    // 无关分支更不许误报
    expect(找分支硬编码('if (outcome.next === "end") return', ['overflow', 'compaction', 'fork'])).toEqual([])
    // 注释里的关键词不算（去注释先跑）
    expect(找分支硬编码('// if (ctx.overflow) {}', ['overflow'])).toEqual([])
  })

  it('★ R2 正例：两处调用被数成 2；注释里的不算', () => {
    expect(数处数('a.compactSession(x)\nb.compactSession(y)', /compactSession\(/g)).toBe(2)
    expect(数处数('// compactSession(x)\nawait compactSession(y)', /compactSession\(/g)).toBe(1)
  })
})
