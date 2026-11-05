/**
 * 测试盲区闸（`G10-19` 平台与网络 / `G10-20` 冒烟 key-gated，`spec/test-blind-spots.md`）。
 *
 * 为什么存在：`skipIf(...)` 与 `ctx.skip()` 是**阻力最小**的「让测试先绿」手段——加一行，
 * 这条用例在这台机器上就再不跑了，而**没有任何东西会提醒你它已经不跑了**。久而久之
 * 「哪些面从来没被真跑过」就没人说得清。上游把这类腐烂路径记成「测试盲区」；本仓**不假装
 * 能补上**（补不了：需要别的平台 / 真 key），而是**把账做实**：
 *   · 每个条件跳过点必须被 `scripts/blind-spot-registry.ts` 的一条**认领**（写清挡住什么 /
 *     为什么此刻挡 / 触发条件），
 *   · 每条认领的形态也必须在测试里真的出现（否则「盲区已消失、账没销」）。
 *
 * 形态照同族的 `check-config.ts` / `check-source-budget.ts` 写，不发明新形态：
 *   · 判定做成**导出的纯函数**，判据直接调它；
 *   · **内建自检**：违规样本必须红、合法样本必须不红，任一不过即 `exit 2`；
 *   · **扫描面塌陷当闸门失效**（`exit 2`）——空集上的「零违规」是真命题，不是检查通过；
 *   · 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数，而本模块结尾会 `process.exit`）。
 *
 * 判定（双向穷尽 + 三条完整性）：
 *   · **P1 未登记**：测试里出现的条件形态没有被任何条目认领（偷偷加的跳过门）；
 *   · **P2 僵尸认领**：条目认领的形态在测试里已经找不到（盲区消失了，回来把账销掉）；
 *   · **P3 空表态**：`类` 不在闭集，或 `挡住的` / `为什么此刻挡` / `触发条件` 有空串；
 *   · **P4 落点不存在**：条目的 `落点` spec 文件不在仓里（指针指向虚空）；
 *   · **P5 冒烟当闸**：`check` 链里出现 `smoke` —— 被承认不稳定的冒烟**只能当证据，不能当闸**。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

import { 归一形态, 盲区类闭集, 盲区们, 认领形态, type 盲区记载, type 盲区类 } from './blind-spot-registry.ts'

/** 受检面下限（塌陷即闸门失效）。真实值：~370 个测试文件 / ~37 个条件跳过点。 */
export const MIN_测试文件 = 200
export const MIN_盲区点 = 20

export interface 违规 {
  kind: 'unregistered-skip' | 'stale-entry' | 'empty-claim' | 'missing-spec' | 'smoke-as-gate'
  detail: string
}

/** 一个条件跳过点：`skipIf(条件)` 或 `ctx.skip()`（**AST 抽取**——注释里提到的不算）。 */
export interface 盲区点 {
  文件: string
  行: number
  形态: string
}

/** 列测试文件（`packages/<包>/test` 下的 `.ts`；`根` 是仓根）。 */
export function 列测试文件(根: string): string[] {
  const 出: string[] = []
  const pkgs = join(根, 'packages')
  if (!existsSync(pkgs)) return 出
  for (const pkg of readdirSync(pkgs)) {
    const test = join(pkgs, pkg, 'test')
    if (!existsSync(test)) continue
    走(test, 出)
  }
  return 出.sort()
}
function 走(目录: string, 出: string[]): void {
  for (const e of readdirSync(目录, { withFileTypes: true })) {
    const p = join(目录, e.name)
    if (e.isDirectory()) { 走(p, 出); continue }
    if (e.name.endsWith('.ts')) 出.push(p)
  }
}

/** 抽一个文件里的条件跳过点（AST：注释与字符串里的 `skipIf` 不算）。 */
export function 抽盲区点(文件: string, 文本: string, 根: string): 盲区点[] {
  const sf = ts.createSourceFile(文件, 文本, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const 出: 盲区点[] = []
  const 相对 = relative(根, 文件)
  const 记 = (node: ts.Node, 形态: string): void => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    出.push({ 文件: 相对, 行: line + 1, 形态: 归一形态(形态) })
  }
  const 访问 = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const 名 = node.expression.name.text
      const 对象 = node.expression.expression.getText(sf)
      if (名 === 'skipIf' && node.arguments.length >= 1) {
        // `describe.skipIf(!hasKey)` / `it.skipIf(process.platform !== 'win32')`
        记(node, node.arguments[0]!.getText(sf))
      } else if (名 === 'skip' && node.arguments.length === 0 && 对象 === 'ctx') {
        // 运行时跳过：`return ctx.skip()`
        记(node, 'ctx.skip()')
      }
    }
    ts.forEachChild(node, 访问)
  }
  访问(sf)
  return 出
}

/** 读一份 `package.json` 的 `check` 链（读不到 ⇒ `undefined`，夹具里没有这个文件是正常的）。 */
export function check链(根: string): string | undefined {
  const p = join(根, 'package.json')
  if (!existsSync(p)) return undefined
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as { scripts?: Record<string, string> }
    return j.scripts?.check
  } catch {
    return undefined
  }
}

/**
 * 判断（纯函数）：`点们` = 受检面里出现的条件跳过点，`表` = 登记条目，
 * `check链` = `package.json` 的 `check` 命令（可选）。
 */
export function 判定(
  点们: readonly 盲区点[],
  表: readonly 盲区记载[],
  仓根: string,
  check命令: string | undefined = check链(仓根),
  存在: (p: string) => boolean = (p) => existsSync(p),
): 违规[] {
  const 出: 违规[] = []
  const 出现 = new Set(点们.map((d) => d.形态))
  const 认领 = new Set(认领形态(表))
  const 样例 = new Map<string, 盲区点>()
  for (const d of 点们) if (!样例.has(d.形态)) 样例.set(d.形态, d)
  // P1：出现的形态必须有认领
  for (const 形态 of [...出现].sort()) {
    if (认领.has(形态)) continue
    const s = 样例.get(形态)!
    出.push({ kind: 'unregistered-skip', detail: `${形态}（如 ${s.文件}:${s.行}）没有被任何条目认领 —— 新加的条件跳过门必须登记进 scripts/blind-spot-registry.ts` })
  }
  // P2：认领的形态必须真的出现（僵尸认领）
  for (const 形态 of [...认领].sort()) {
    if (!出现.has(形态)) 出.push({ kind: 'stale-entry', detail: `${形态} 被认领，但受检面里已找不到这个跳过点 —— 盲区消失了，回来把这条账销掉（顺便看能不能勾 TODO）` })
  }
  // P3：不许空表态（类必须在闭集、三段说明不许为空）
  for (const e of 表) {
    if (!盲区类闭集.includes(e.类)) 出.push({ kind: 'empty-claim', detail: `${e.面}：类「${String(e.类)}」不在闭集 [${盲区类闭集.join(' / ')}] 里` })
    if (e.挡住的.trim() === '' || e.为什么此刻挡.trim() === '' || e.触发条件.trim() === '') {
      出.push({ kind: 'empty-claim', detail: `${e.面}：挡住的 / 为什么此刻挡 / 触发条件 都不许为空（否则等于没表态）` })
    }
  }
  // P4：落点必须存在
  for (const e of 表) {
    if (!存在(join(仓根, e.落点))) 出.push({ kind: 'missing-spec', detail: `${e.面}：落点指向不存在的文件：${e.落点}` })
  }
  // P5：冒烟不许当闸（它被承认不稳定，只能当证据）
  if ((check命令 ?? '').includes('smoke')) {
    出.push({ kind: 'smoke-as-gate', detail: `check 链里出现了 smoke（${check命令}）—— 冒烟测试被承认不稳定，只能当证据，不能当闸` })
  }
  return 出
}

/**
 * 内建自检：违规样本必须红、合法样本必须不红（任一不过 ⇒ 闸门自身失效）。
 * **两条都跑在内存里**（不写临时文件）——这条闸的判定本来就是纯函数。
 */
export function selfTest(): string | undefined {
  const 仓根 = fileURLToPath(new URL('..', import.meta.url))
  /** 自检只验**判定逻辑**，所以落点存在性一律注入为真（否则自检会绑在 spec 文件上）。 */
  const 都在 = (): boolean => true
  const 表: 盲区记载[] = [{
    面: 'x', 类: '平台', 挡住的: 'a', 为什么此刻挡: 'b', 触发条件: 'c', 落点: 'spec/test-blind-spots.md', 条件形态: ['!hasKey'],
  }]
  const 点: 盲区点[] = [{ 文件: 'packages/core/test/a.test.ts', 行: 1, 形态: '!hasKey' }]
  if (判定(点, 表, 仓根, undefined, 都在).length !== 0) return '自检失败：合法样本被误报 —— 闸会挡住合法提交'
  if (判定([...点, { 文件: 'x', 行: 2, 形态: '!hasDocker()' }], 表, 仓根, undefined, 都在).every((v) => v.kind !== 'unregistered-skip')) {
    return '自检失败：未登记的跳过点没被判违规 —— 闸门已失效'
  }
  if (判定([], 表, 仓根, undefined, 都在).every((v) => v.kind !== 'stale-entry')) {
    return '自检失败：僵尸认领没被判违规 —— 闸门已失效'
  }
  if (判定(点, [{ ...表[0]!, 触发条件: '  ' }], 仓根, undefined, 都在).every((v) => v.kind !== 'empty-claim')) {
    return '自检失败：空表态没被判违规 —— 闸门已失效'
  }
  if (判定(点, 表, 仓根, 'npm run check:smoke && npm test', 都在).every((v) => v.kind !== 'smoke-as-gate')) {
    return '自检失败：check 链里的 smoke 没被判违规 —— 闸门已失效'
  }
  if (判定(点, 表, 仓根, undefined, () => false).every((v) => v.kind !== 'missing-spec')) {
    return '自检失败：不存在的落点没被判违规 —— 闸门已失效'
  }
  return undefined
}

async function main(): Promise<void> {
  const 自检错 = selfTest()
  if (自检错 !== undefined) {
    console.error(`✗ 闸门失效：${自检错}`)
    process.exit(2)
  }

  const 根 = process.cwd()
  const 文件 = 列测试文件(根)
  const 点们 = 文件.flatMap((f) => 抽盲区点(f, readFileSync(f, 'utf8'), 根))

  if (文件.length < MIN_测试文件 || 点们.length < MIN_盲区点) {
    console.error(
      `✗ 闸门失效：只扫到 ${文件.length} 个测试文件 / ${点们.length} 个条件跳过点（下限 ${MIN_测试文件} / ${MIN_盲区点}）`
        + '——检查受检面与排除规则；空集上的「零违规」是真命题，不是检查通过。',
    )
    process.exit(2)
  }

  const 全部 = 判定(点们, 盲区们, 根)
  if (全部.length > 0) {
    console.error(`✗ 测试盲区闸失败：${全部.length} 处\n`)
    for (const v of 全部) console.error(`  [${v.kind}]  ${v.detail}`)
    console.error('\n处理：新盲区 → 在 scripts/blind-spot-registry.ts 登记（挡住什么 / 为什么此刻挡 / 触发条件 / 落点）；盲区消失 → 把账销掉。')
    process.exit(1)
  }

  const 类分布 = 盲区类闭集.map((c) => `${c} ${盲区们.filter((e) => e.类 === c).length}`).join(' / ')
  console.log(
    `✓ 测试盲区闸通过：已扫 ${文件.length} 个测试文件 / ${点们.length} 个条件跳过点 / ${盲区们.length} 条登记（${类分布}）；`
      + `认领 ${认领形态().length} 种形态，双向穷尽。`,
  )
}

/** 只在**被直接执行**时跑闸（本仓惯用守卫；判据要 import 本模块拿纯函数）。 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}

/** 受检面（判据与夹具共用）：仓根相对路径的测试文件清单。 */
export function 相对文件(根: string): string[] {
  return 列测试文件(根).map((f) => relative(根, f))
}

/** 未使用的类型导出（保持 `盲区类` 在公共面里可用，供判据做闭集断言）。 */
export type { 盲区类 }
