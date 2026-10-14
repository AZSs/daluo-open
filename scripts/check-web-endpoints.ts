/**
 * Web 端点的**交叉检查闸**（`G10-41`，`spec/web-ui.md` 演进节）。
 *
 * **要解决什么**：`packages/server/src/ui/page.js` 里有几十处 `fetch('/…')`，而端点表在
 * `packages/server/src/server.ts` 的 `端点定义` 数组里。**端点改名没有任何闸会红** —— 前端只在
 * **运行期** 404（用户点到一个按钮才知道）。上游 sirius 用 codegen（Hono + OpenAPI + 生成客户端）
 * 解决；本仓取**便宜形态**：一条静态交叉检查，不引 codegen。
 *
 * **判定（三向）**：
 *   · P1 **前端调了不存在的端点**：字面量路径（`?query` 截断后）匹配不到任何端点 ⇒ 红；
 *   · P2 **未覆盖如实报**：`fetch(变量)` / 模板插值这类静态看不出来的调用**逐条计数报出**，
 *     不许假装全覆盖（判据据此设下限，防「空扫永远绿」）；
 *   · P3 **扫描面下限**：字面量 < 20 或端点 < 20 ⇒ 闸自己失效（exit 2）。
 *
 * **匹配规则**（参数化端点）：`/runs/:id` 的**静态前缀**是 `/runs/`；前端写 `'/runs/' + id` 时字面量是
 * `'/runs/'` ⇒ 用「静态前缀 startsWith」认它。
 *
 * 用法：`node scripts/check-web-endpoints.ts [--root=<仓根>] [--verbose]`
 * 退出码：0 通过；1 有违规；2 闸门自身失效（自检没红 / 扫描面低于下限）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'

/** 端点表的单一来源（改名 ⇒ 找不到端点 ⇒ P3 直接红，不会静默放行）。 */
const 端点表变量 = '端点定义'
const UI文件 = 'packages/server/src/ui/page.js'
const 服务端文件 = 'packages/server/src/server.ts'

/** 扫描面下限（真实值：字面量 58 / 端点 64）。 */
export const MIN_字面量 = 20
export const MIN_端点 = 20

export interface 前端调用 {
  /** 字面量路径（`?` 之后截断）；缺省表示静态看不出来（变量 / 模板插值）。 */
  path?: string
  line: number
}

/** 从服务端源码里取端点表的全部 `path:` 字面量。 */
export function 取端点(源: string): string[] {
  const sf = ts.createSourceFile(服务端文件, 源, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const 走 = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 端点表变量 &&
      node.initializer !== undefined &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const el of node.initializer.elements) {
        if (!ts.isObjectLiteralExpression(el)) continue
        for (const p of el.properties) {
          if (!ts.isPropertyAssignment(p) || p.name.getText(sf) !== 'path') continue
          if (ts.isStringLiteralLike(p.initializer)) out.push(p.initializer.text)
        }
      }
    }
    ts.forEachChild(node, 走)
  }
  走(sf)
  return out
}

/** 从前端页面里取 `fetch(...)` 的调用点（字面量记路径，其余记「静态看不出来」）。 */
export function 取前端调用(源: string): 前端调用[] {
  const sf = ts.createSourceFile(UI文件, 源, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const out: 前端调用[] = []
  const 走 = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'fetch') {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      const 第一 = node.arguments[0]
      const 前缀 = 第一 === undefined ? undefined : 字面量前缀(第一)
      if (前缀 !== undefined && 前缀 !== '') out.push({ path: 截断查询(前缀), line })
      else out.push({ line })
    }
    ts.forEachChild(node, 走)
  }
  走(sf)
  return out
}

/**
 * 取这个表达式的**最左字面量**（`'/a?x=' + y` ⇒ `'/a?x='`；`` `/a${x}` `` ⇒ `'/a'`）。
 * 拿不到（变量开头 / 纯动态）⇒ `undefined` —— 那就如实记成「静态看不出来」，不猜。
 */
function 字面量前缀(e: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(e)) return e.text
  if (ts.isTemplateExpression(e)) return e.head.text
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return 字面量前缀(e.left)
  return undefined
}

function 截断查询(p: string): string {
  const q = p.indexOf('?')
  return q >= 0 ? p.slice(0, q) : p
}

/** 字面量路径能不能对上某个端点（参数化端点用静态前缀认）。 */
export function 命中(路径: string, 端点们: readonly string[]): boolean {
  for (const e of 端点们) {
    if (路径 === e) return true
    const 冒号 = e.indexOf(':')
    if (冒号 > 0 && 路径.startsWith(e.slice(0, 冒号))) return true
  }
  return false
}

/** 闸自检：已知违规必须红（这里是「匹配不上」），已知合法必须绿。 */
function 自检(): void {
  const 端点 = 取端点(`const ${端点表变量} = [{ method: 'GET', path: '/health' }, { path: '/runs/:id' }]\n`)
  if (端点.length !== 2) {
    console.error('✗ 自检失败：取端点没认出两条（本闸已失效，任何「通过」都没有意义）')
    process.exit(2)
  }
  const 调用 = 取前端调用("fetch('/health')\nfetch('/runs/' + id)\nfetch(path)\nfetch('/nope')\nfetch(base + '/x')\n")
  if (
    调用.length !== 5 ||
    调用[1]?.path !== '/runs/' || // 拼接取最左字面量
    调用[2]?.path !== undefined ||
    调用[3]?.path !== '/nope' ||
    调用[4]?.path !== undefined // 变量开头 ⇒ 静态看不出来
  ) {
    console.error('✗ 自检失败：取前端调用没认出四条（含一条静态看不出来的）')
    process.exit(2)
  }
  if (!命中('/health', 端点) || !命中('/runs/', 端点) || 命中('/nope', 端点)) {
    console.error('✗ 自检失败：命中判定不符合预期')
    process.exit(2)
  }
}

function main(): void {
  const 根 = (process.argv.find((a) => a.startsWith('--root=')) ?? '--root=.').slice('--root='.length)
  const verbose = process.argv.includes('--verbose')
  自检()

  const 端点们 = 取端点(readFileSync(join(根, 服务端文件), 'utf8'))
  const 调用们 = 取前端调用(readFileSync(join(根, UI文件), 'utf8'))
  const 字面量 = 调用们.filter((c): c is { path: string; line: number } => c.path !== undefined)
  const 动态 = 调用们.length - 字面量.length

  if (字面量.length < MIN_字面量 || 端点们.length < MIN_端点) {
    console.error(
      `✗ 扫描面低于下限：字面量 ${字面量.length}（下限 ${MIN_字面量}）/ 端点 ${端点们.length}（下限 ${MIN_端点}）`
        + ' —— 闸门自身失效，不是「没有问题」。',
    )
    process.exit(2)
  }

  const 坏 = 字面量.filter((c) => !命中(c.path, 端点们))
  if (verbose || 坏.length > 0) {
    console.log(
      `前端 ${调用们.length} 处 fetch：字面量 ${字面量.length}（对上 ${字面量.length - 坏.length}）`
        + ` / 静态看不出来 ${动态} 处（变量或模板插值——如实报，不假装覆盖）；端点表 ${端点们.length} 条。`,
    )
  }
  if (坏.length > 0) {
    console.error('✗ 前端调了端点表里没有的路径（端点改名或写错了）：')
    for (const c of 坏) console.error(`  ${UI文件}:${c.line}  ${c.path}`)
    process.exit(1)
  }
  console.log(`✓ Web 端点交叉检查通过：${字面量.length} 条字面量路径全在端点表里（未覆盖 ${动态} 条已如实报出）`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('check-web-endpoints.ts')) main()
