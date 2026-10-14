/**
 * 代码结构图**索引器**（spec/code-graph.md 决策 1）：用 TypeScript 编译器 API 抽「导出符号 + import 边」，
 * 写 `.daluo/index/code-graph.json`（**派生、可丢弃**，不当真相——见 spec/derived-index.md）。
 *
 * **为什么索引器在 scripts/ 而不在 core**：抽符号要 `typescript`，而它只是根 `package.json` 的
 * devDependency（本仓 `dependencies` 为空，刻意零运行时依赖）。把索引器放进 `packages/core` 等于给
 * 发布物加几十 MB 依赖。故：**索引器（本文件，dev 期）与查询工具（core，零依赖）分离**，
 * 经 `parse` 回调注入——核心逻辑可单测（假 parser），发布物不背依赖。
 *
 * **为什么不用 tree-sitter**（六家调研见 spec）：本仓单语言 TS，且仓里**已在用真编译器 API**
 * （`scripts/api-surface.ts:24,46,61,68`）。编译器比 tree-sitter 准（能跟 tsconfig paths / 跨包别名）且不引新依赖。
 *
 * 用法：`node scripts/code-graph.ts [--root=<dir>] [--out=<file>] [--verbose]`
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { 带锁运行 } from '../packages/core/src/workspace/file-lock.ts'
import { dirname, join, posix, relative, resolve } from 'node:path'
import * as ts from 'typescript'

import { buildCodeGraph, type CodeGraphIndex, type CodeGraphImport, type ParsedFile } from '../packages/core/src/agent/code-graph.ts'

/**
 * 递归收集 .ts（跳过 node_modules/dist/.daluo/点目录与 .d.ts —— 后者是声明，不是实现）。
 *
 * **默认扫整个根**（不是写死 `packages/` + `scripts/`）：写死的那版对着别的仓会**静默漏根**——
 * 实测对 `ZCode`（内核在 `apps/zcode-cli/packages/*`）漏掉 `apps/` 下约 **2670 个 .ts**，
 * 于是「图里搜不到 = 没有」这类证据**假绿**。要限定某个引用宇宙时用 `roots` 显式收窄。
 */
export function collectFiles(root: string, roots?: readonly string[]): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.daluo' || e.name.startsWith('.')) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      // `.tsx` 也算实现（JSX 就是源码）；`.d.ts` 是声明、不是实现，排除。
      // 曾只收 `.ts` ⇒ 对 opencode 整块漏掉 **561 个 `.tsx`**（含 `packages/tui/src` 27k 行）。
      else if ((e.name.endsWith('.ts') || e.name.endsWith('.tsx')) && !e.name.endsWith('.d.ts')) out.push(relative(root, p).split('\\').join('/'))
    }
  }
  for (const abs of roots && roots.length > 0 ? roots.map((r) => join(root, r)) : [root]) {
    if (existsSync(abs)) walk(abs)
  }
  return out.sort()
}

/** 解析模块说明符到仓内文件（解析不到 → `undefined`，由调用方标 ambiguous）。 */
export function resolveSpec(spec: string, fromPath: string, fileSet: ReadonlySet<string>): string | undefined {
  const tryCandidates = (base: string): string | undefined => {
    const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]
    // NodeNext 风格 `./y.js` 指的是编译产物路径，真源是 y.ts / y.tsx（或对应 index）——不加这些候选
    // 这类说明符永远命不中（索引只收 .ts / .tsx）
    if (base.endsWith('.js')) {
      const stripped = base.slice(0, -'.js'.length)
      candidates.push(`${stripped}.ts`, `${stripped}.tsx`, `${stripped}/index.ts`, `${stripped}/index.tsx`)
    }
    for (const c of candidates) {
      const norm = posix.normalize(c).replace(/^\.\//, '')
      if (fileSet.has(norm)) return norm
    }
    return undefined
  }
  if (spec.startsWith('.')) {
    const fromDir = posix.dirname(fromPath)
    return tryCandidates(posix.join(fromDir, spec))
  }
  // workspace 内部包：`@daluo/<pkg>[/<sub>]` → `packages/<pkg>/src/<sub|index>.ts`
  const m = /^@daluo\/([a-z0-9-]+)(?:\/(.+))?$/.exec(spec)
  if (m) {
    const pkg = m[1]!
    const sub = m[2]
    const candidates = sub
      ? [`packages/${pkg}/src/${sub}.ts`, `packages/${pkg}/src/${sub}/index.ts`, `packages/${pkg}/${sub}`]
      : [`packages/${pkg}/src/index.ts`, `packages/${pkg}/index.ts`]
    for (const c of candidates) if (fileSet.has(c)) return c
  }
  return undefined
}

function hasExport(node: ts.Node): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
  return mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true
}

function kindOf(node: ts.Statement): ParsedFile['symbols'][number]['kind'] {
  if (ts.isFunctionDeclaration(node)) return 'function'
  if (ts.isClassDeclaration(node)) return 'class'
  if (ts.isInterfaceDeclaration(node)) return 'interface'
  if (ts.isTypeAliasDeclaration(node)) return 'type'
  if (ts.isEnumDeclaration(node)) return 'enum'
  if (ts.isVariableStatement(node)) return 'const'
  return 'other'
}

/** 抽一个文件：**只收导出符号**（agent 要的是「这模块对外是什么」）+ import/require/动态 import/re-export 边。 */
export function extractFile(path: string, content: string): ParsedFile {
  const sf = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true)
  const line = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  const symbols: ParsedFile['symbols'] = []
  const imports: (CodeGraphImport & { pos: number })[] = []

  // 两步式再导出（`import { x } from './y'` + `export { x }`）的判定依据：本地名来自 import。
  // 先收集本文件 import 进来的名字——import 声明会被提升，两步式的 export 可以写在 import 语句之前
  //（合法语法），故不能边遍历边判。
  const importedNames = new Set<string>()
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const clause = stmt.importClause
    if (clause.name) importedNames.add(clause.name.text)
    const named = clause.namedBindings
    if (named) {
      if (ts.isNamespaceImport(named)) importedNames.add(named.name.text)
      else if (ts.isNamedImports(named)) for (const el of named.elements) importedNames.add(el.name.text)
    }
  }

  for (const stmt of sf.statements) {
    // import 边（含 `export ... from` 再导出）
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      imports.push({ spec: stmt.moduleSpecifier.text, kind: 'static', confidence: 'ambiguous', pos: stmt.getStart(sf) })
      continue
    }
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      imports.push({ spec: stmt.moduleSpecifier.text, kind: 'static', confidence: 'ambiguous', pos: stmt.getStart(sf) })
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        // 再导出：是「本模块的对外面」但**不是定义处**——kind 标 reexport（flow 据此跳过，见 core 注释）
        for (const el of stmt.exportClause.elements) symbols.push({ name: el.name.text, kind: 'reexport', line: line(el) })
      }
      continue
    }
    // 导出符号
    if (hasExport(stmt)) {
      if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
        symbols.push({ name: stmt.name?.text ?? 'default', kind: kindOf(stmt), line: line(stmt) })
      } else if (ts.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) symbols.push({ name: d.name.text, kind: 'const', line: line(d) })
        }
      } else if (ts.isExportAssignment(stmt)) {
        symbols.push({ name: 'default', kind: 'other', line: line(stmt) })
      }
    }
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      // 两步式再导出（无 moduleSpecifier 的 `export { x }`）：本地名（export 重命名时取 propertyName）
      // 来自本文件的 import → 是「再导出」不是「定义处」，kind 标 reexport——否则 barrel 文件的
      // 两步式导出会被 flow 当成定义点（正是该 kind 要修的问题）
      for (const el of stmt.exportClause.elements) {
        const local = el.propertyName?.text ?? el.name.text
        symbols.push({ name: el.name.text, kind: importedNames.has(local) ? 'reexport' : 'other', line: line(el) })
      }
    }
  }
  // 动态 import()/require()：**必须全树遍历**——`const p = import('./y')` 是变量声明不是表达式语句，
  // 只认裸表达式语句会漏掉（首版就漏了，被测试抓到）。
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const isDyn = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isReq = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      const arg = node.arguments[0]
      if ((isDyn || isReq) && arg && ts.isStringLiteral(arg)) {
        imports.push({ spec: arg.text, kind: isDyn ? 'dynamic' : 'require', confidence: 'ambiguous', pos: node.getStart(sf) })
      }
    }
    // `type X = import('./y').Y` 也是依赖（类型位置），一并收作 dynamic
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      imports.push({ spec: node.argument.literal.text, kind: 'dynamic', confidence: 'ambiguous', pos: node.getStart(sf) })
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(sf, visit)

  // 按源码位置排序：索引是给人看 diff 的产物，顺序必须稳定且符合直觉（不按「哪种边先被扫到」）
  imports.sort((a, b) => a.pos - b.pos)
  return { symbols, imports: imports.map(({ pos: _pos, ...e }) => e) }
}

/** 建索引（可注入 `parse` 以便单测；CLI 用默认的 TS 抽取器）。 */
export async function buildIndexFromFs(input: {
  root: string
  out: string
  parse?: (path: string, content: string) => ParsedFile
  now?: string
  /** 收窄扫描根（缺省 = 整个 `root`）；见 `collectFiles`。 */
  roots?: readonly string[]
}): Promise<{ index: CodeGraphIndex; stats: { total: number; parsed: number; reused: number } }> {
  const paths = collectFiles(input.root, input.roots)
  const fileSet = new Set(paths)
  const parse = input.parse ?? ((p: string, c: string) => {
    const parsed = extractFile(p, c)
    // 解析 import 目标（抽完在**全集**里解析——单文件解析时看不到别的文件）
    for (const imp of parsed.imports) {
      const resolved = resolveSpec(imp.spec, p, fileSet)
      if (resolved) {
        imp.resolved = resolved
        imp.confidence = 'resolved'
      }
    }
    return parsed
  })
  const files = paths.map((p) => ({ path: p, content: readFileSync(join(input.root, p), 'utf8') }))
  // 旧索引损坏（坏 JSON）视同无索引、全量重建：读侧的「损坏」报错恰恰引导用户重跑索引器，
  // 重跑本身必须能自愈——撞在坏 JSON 上直接崩，用户就没有出路了。
  let prev: CodeGraphIndex | undefined
  if (existsSync(input.out)) {
    try {
      prev = JSON.parse(readFileSync(input.out, 'utf8')) as CodeGraphIndex
    } catch {
      prev = undefined
    }
  }
  const built = buildCodeGraph({ root: input.root, files, parse, ...(prev ? { prev } : {}), ...(input.now ? { now: input.now } : {}) })
  // **落盘在这里**（而不是只在 main()）：增量依赖「上一版索引在盘上」——首版把写入留在 main()，
  // 于是任何直接调用 buildIndexFromFs 的路径（含测试）第二遍都读不到 prev，增量形同虚设。测试抓到了这条。
  mkdirSync(dirname(input.out), { recursive: true })
  // **同一把锁上写**（`G2-56`）：两条 `code-graph` 同时跑会交错写同一个派生索引文件，
  // 而读侧（`repo_graph`）会拿它当真回答结构问题 —— 写坏的索引比过期索引更难查。
  await 带锁运行(
    `${input.out}.lock`,
    () => writeFileSync(input.out, JSON.stringify(built.index, null, 1) + '\n', 'utf8'),
    { 说明: `code-graph 索引（${input.out}）`, on接管: (行) => process.stderr.write(`${行}\n`) },
  )
  return built
}

async function main(): Promise<void> {
  const arg = (n: string): string | undefined => {
    const hit = process.argv.find((a) => a.startsWith(`--${n}=`))
    return hit ? hit.slice(n.length + 3) : undefined
  }
  const root = resolve(arg('root') ?? '.')
  const out = resolve(arg('out') ?? join(root, '.daluo', 'index', 'code-graph.json'))
  // `--roots=packages,scripts` 可把扫描收窄到指定子树（缺省扫整个 root）。
  const rootsArg = arg('roots')
  const roots = rootsArg ? rootsArg.split(',').map((r) => r.trim()).filter((r) => r.length > 0) : undefined
  const t0 = Date.now()
  const { index, stats } = await buildIndexFromFs({ root, out, ...(roots ? { roots } : {}) })
  const symbols = Object.values(index.files).reduce((n, f) => n + f.symbols.length, 0)
  const edges = Object.values(index.files).reduce((n, f) => n + f.imports.length, 0)
  const resolvedEdges = Object.values(index.files).reduce((n, f) => n + f.imports.filter((i) => i.resolved !== undefined).length, 0)
  console.log(
    `✓ 代码图：${stats.total} 文件（解析 ${stats.parsed} / 复用 ${stats.reused}）、` +
      `${symbols} 导出符号、${edges} 条 import 边（其中 ${resolvedEdges} 条解析到仓内）` +
      `，${Date.now() - t0}ms → ${relative(root, out)}`,
  )
  if (process.argv.includes('--verbose')) {
    for (const [p, f] of Object.entries(index.files)) {
      console.log(`  ${p}: ${f.symbols.length} 符号 / ${f.imports.length} 边 / ${f.lines} 行`)
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]).endsWith('code-graph.ts')) main()
