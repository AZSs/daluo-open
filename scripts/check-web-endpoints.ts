/**
 * Web 端点的**交叉检查闸**（`G10-41`，`spec/web-ui.md` 演进节）。
 *
 * **要解决什么**：页面代码里有几十处 `fetch('/…')` / `getJson('/…')` 调用，而端点表在
 * `packages/server/src/server.ts` 的 `端点定义` 数组里。**端点改名没有任何闸会红** —— 前端只在
 * **运行期** 404（用户点到一个按钮才知道）。上游 sirius 用 codegen（Hono + OpenAPI + 生成客户端）
 * 解决；本仓取**便宜形态**：一条静态交叉检查，不引 codegen。
 *
 * **扫描面（P6 起）**：`packages/web/src` 下的 `.ts`/`.tsx`（React 渲染层，调用都经 `lib/api.ts` 的薄层）
 * 与 `packages/server/src/ui/page.js`（P6 前旧页仍在服务 `/`）。扫描 helper 集合 + `new EventSource`：
 * 新代码不再直接 `fetch`，只扫 `fetch` 会漏掉全部调用（扫到 0 条还显示通过 = 假门）。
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
import { readdirSync, readFileSync, type Dirent } from 'node:fs'
import { join, relative } from 'node:path'

import ts from 'typescript'

/** 端点表的单一来源（改名 ⇒ 找不到端点 ⇒ P3 直接红，不会静默放行）。 */
const 端点表变量 = '端点定义'
const 服务端文件 = 'packages/server/src/server.ts'
/** React 渲染层（P6 后**唯一**前端面）。 */
const 前端目录 = 'packages/web/src'
/** P6 前旧页仍服务 `/`，一并扫；P6 删旧页时这个常量一起删。 */
const 旧页文件 = 'packages/server/src/ui/page.js'

/**
 * 会带「端点路径」的调用/构造集合，`lib/api.ts` 的薄层与直接 `fetch`/`EventSource` 都在内。
 * 为什么不是只扫 `fetch`：React 渲染层统一走 `getJson/postJson/...`，只扫 `fetch` 会一条都扫不到
 * （本闸的扫描面下限会拦，但那种「靠下限兜」的失败没有信息量——直接按真实调用形态扫）。
 */
const 端点调用 = new Set(['fetch', 'getJson', 'postJson', 'postBytes', 'postOk', 'sessionExportUrl'])

/** 扫描面下限（真实值：见闸输出；抬高前先看当前计数）。 */
export const MIN_字面量 = 20
export const MIN_端点 = 20
/** 受检文件数下限：防「目录被搬走 ⇒ 扫到 0 文件 ⇒ 空集上真命题」。 */
export const MIN_文件 = 10

export interface 前端调用 {
  /** 字面量路径（`?` 之后截断）；缺省表示静态看不出来（变量 / 模板插值）。 */
  path?: string
  line: number
  /** 相对仓根的文件名（报告用；旧页与新代码混扫后必须能指出是哪一处）。 */
  file: string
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

/** 从一个前端源文件里取「带端点的调用点」（字面量记路径，其余记「静态看不出来」）。 */
export function 取前端调用(源: string, file = 旧页文件): 前端调用[] {
  const 脚本种类 = file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX
    : file.endsWith('.ts') ? ts.ScriptKind.TS
    : ts.ScriptKind.JS
  const sf = ts.createSourceFile(file, 源, ts.ScriptTarget.Latest, true, 脚本种类)
  const out: 前端调用[] = []
  const 走 = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && 端点调用.has(node.expression.text)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      const 第一 = node.arguments[0]
      const 前缀 = 第一 === undefined ? undefined : 字面量前缀(第一)
      if (前缀 !== undefined && 前缀 !== '') out.push({ path: 截断查询(前缀), line, file })
      else out.push({ line, file })
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'EventSource'
    ) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      const 第一 = node.arguments?.[0]
      const 前缀 = 第一 === undefined ? undefined : 字面量前缀(第一)
      if (前缀 !== undefined && 前缀 !== '') out.push({ path: 截断查询(前缀), line, file })
      else out.push({ line, file })
    }
    ts.forEachChild(node, 走)
  }
  走(sf)
  return out
}

/**
 * 递归收集 `packages/web/src` 下的 .ts/.tsx（跳过测试与 .d.ts）。
 *
 * 判据文件（`*.test.ts`）也在 src 之外（`packages/web/test`），这里再排一次是防未来有人把判据挨着源码放——
 * 判据里的假路径不该被当成「页面调了不存在的端点」。
 */
export function 收集前端文件(根: string): string[] {
  const 起 = join(根, 前端目录)
  const out: string[] = []
  const 读目录 = (目录: string): Dirent[] | null => {
    try {
      return readdirSync(目录, { withFileTypes: true })
    } catch {
      return null
    }
  }
  const 走 = (目录: string): void => {
    const 条目 = 读目录(目录)
    if (条目 === null) return
    for (const 项 of 条目) {
      const 全 = join(目录, 项.name)
      if (项.isDirectory()) {
        走(全)
        continue
      }
      if (!项.name.endsWith('.ts') && !项.name.endsWith('.tsx')) continue
      if (项.name.endsWith('.d.ts')) continue
      if (项.name.includes('.test.')) continue
      out.push(relative(根, 全))
    }
  }
  走(起)
  return out.sort()
}

/** 取这个表达式的最左字面量（`'/a?x=' + y` ⇒ `'/a?x='`；`` `/a${x}` `` ⇒ `'/a'`）。 */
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
  const 调用 = 取前端调用("fetch('/health')\ngetJson('/runs/' + id)\npostJson(path, {})\nfetch('/nope')\nnew EventSource('/events?session=' + n)\n")
  if (
    调用.length !== 5 ||
    调用[0]?.path !== '/health' ||
    调用[1]?.path !== '/runs/' || // 拼接取最左字面量
    调用[2]?.path !== undefined || // 变量开头 ⇒ 静态看不出来
    调用[3]?.path !== '/nope' ||
    调用[4]?.path !== '/events'
  ) {
    console.error('✗ 自检失败：取前端调用没认出五条（含一条静态看不出来的、一条 EventSource）')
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
  const 文件们 = 收集前端文件(根)
  const 调用们: 前端调用[] = []
  for (const file of 文件们) {
    调用们.push(...取前端调用(readFileSync(join(根, file), 'utf8'), file))
  }
  // P6 前旧页也在服务（`GET /`），它的 fetch 字面量一并扫；文件不存在就跳过（P6 删除后自然为空）。
  try {
    调用们.push(...取前端调用(readFileSync(join(根, 旧页文件), 'utf8'), 旧页文件))
  } catch {
    // 旧页已删 ⇒ 只剩 React 面
  }
  const 字面量 = 调用们.filter((c): c is { path: string; line: number; file: string } => c.path !== undefined)
  const 动态 = 调用们.length - 字面量.length

  if (文件们.length < MIN_文件) {
    console.error(
      `✗ 受检文件 ${文件们.length} 个（下限 ${MIN_文件}）—— 扫描面被搬走/清空了，这不是「没有问题」。`,
    )
    process.exit(2)
  }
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
      `前端 ${调用们.length} 处带路径的调用（${文件们.length} 个文件 + 旧页）：字面量 ${字面量.length}`
        + `（对上 ${字面量.length - 坏.length}） / 静态看不出来 ${动态} 处（变量或模板插值——如实报，不假装覆盖）；`
        + `端点表 ${端点们.length} 条。`,
    )
  }
  if (坏.length > 0) {
    console.error('✗ 前端调了端点表里没有的路径（端点改名或写错了）：')
    for (const c of 坏) console.error(`  ${c.file}:${c.line}  ${c.path}`)
    process.exit(1)
  }
  console.log(`✓ Web 端点交叉检查通过：${字面量.length} 条字面量路径全在端点表里（未覆盖 ${动态} 条已如实报出）`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('check-web-endpoints.ts')) main()
