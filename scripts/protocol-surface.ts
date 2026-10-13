/**
 * `@daluo/protocol` 的**冻结契约快照 + 只增不改棘轮**（`G3-33`；`spec/framed-transport.md` 演进节）。
 *
 * **为什么单独一条**（`packages/core/api-surface.json` 那份不够）：那份管的是**策展面有没有变**
 * （改名/增删都要留一次可评审 diff）；本文件管的是**线上契约的兼容性方向** ——
 * 协议包喂给别的进程/别的语言，**删一个字段、改一个常量值、改一个函数签名**都是**破坏性**的，
 * 而「加一个可选字段 / 加一条新消息类型」不是。两者是不同的问题，判据也不同。
 *
 * **棘轮怎么生效**（与 `check-source-budget` 的 P3、`check-architecture` 的 P5 同一手法）：
 * 不是拿「工作区快照」跟代码比（那样改代码 + 一起更新快照就绕过去了），而是拿
 * **`HEAD` 那一版的快照**与**当前代码**比 —— 破坏性变更无处可藏。
 *
 * 直跑：`node scripts/protocol-surface.ts` 打印摘要；`--write` 写快照。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const protocolDir = join(root, 'packages', 'protocol')
const entry = join(protocolDir, 'src', 'index.ts')
const snapshotPath = join(protocolDir, 'surface.json')

/** 一个导出条目：名字 + kind + **结构成员** + 常量值 + 值侧签名（后三者按可用性给）。 */
export interface ProtocolEntry {
  name: string
  kind: 'value' | 'type' | 'both'
  /** 结构成员：`成员名 → 「?: 类型」`（interface / 对象类型 / 联合各成分）。 */
  members?: Record<string, string>
  /** 常量字面量值（数字/字符串字面量初始化才算）——**值变了就是线上破坏性变更**。 */
  value?: string | number
  /** 值侧签名（函数/类/类型化常量）——归一空白后的 `typeToString`。 */
  signature?: string
}

export interface ProtocolSnapshot {
  schema: 1
  package: string
  note: string
  count: number
  exports: ProtocolEntry[]
}

/** 归一空白（换行/多空格 → 单空格）——快照必须逐字节稳定。 */
const norm = (text: string): string => text.replace(/\s+/gu, ' ').trim()

/** 结构成员（interface / 对象类型 / 联合各成分）；拿不到 ⇒ undefined。 */
function membersOf(checker: ts.TypeChecker, symbol: ts.Symbol): Record<string, string> | undefined {
  const type = checker.getDeclaredTypeOfSymbol(symbol)
  if (type.isUnion()) {
    const out: Record<string, string> = {}
    for (const t of type.types) out[norm(checker.typeToString(t))] = ''
    return out
  }
  const props = type.getProperties()
  if (props.length === 0) return undefined
  const out: Record<string, string> = {}
  for (const prop of props) {
    const decl = prop.valueDeclaration ?? prop.declarations?.[0]
    const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0
    const text = decl !== undefined && ts.isPropertySignature(decl) && decl.type !== undefined
      ? norm(decl.type.getText())
      : norm(checker.typeToString(checker.getTypeOfSymbolAtLocation(prop, decl ?? prop.declarations?.[0] ?? (symbol.declarations?.[0] as ts.Node))))
    out[prop.getName()] = `${optional ? '?:' : ':'} ${text}`
  }
  return out
}

/**
 * 常量值：数字/字符串字面量，**以及它们的常量算术**（`16 * 1024 * 1024` 这种）。
 *
 * 为什么连算术也要算出来：`DEFAULT_MAX_FRAME_LENGTH` 就是那种写法 —— 只认字面量的话，
 * 把它从 16 MiB 改成 8 MiB 在快照里**一个字都不变**（两边的类型都是 `number`），
 * 而那是**真·线上破坏性变更**（对端按旧上限发帧就会被拒）。用一个小求值器覆盖 `+ - * /` 即可，
 * 不引 eval（表达式来自我们自己的源码，但仍不做字符串求值）。
 */
function constantOf(node: ts.Expression): string | number | undefined {
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (ts.isStringLiteral(node)) return node.text
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const inner = constantOf(node.operand)
    return typeof inner === 'number' ? -inner : undefined
  }
  if (ts.isParenthesizedExpression(node)) return constantOf(node.expression)
  if (ts.isBinaryExpression(node)) {
    const left = constantOf(node.left)
    const right = constantOf(node.right)
    if (typeof left !== 'number' || typeof right !== 'number') return undefined
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken: return left + right
      case ts.SyntaxKind.MinusToken: return left - right
      case ts.SyntaxKind.AsteriskToken: return left * right
      case ts.SyntaxKind.SlashToken: return right === 0 ? undefined : left / right
      default: return undefined
    }
  }
  return undefined
}

/** 常量值（拿不到 ⇒ undefined）。 */
function literalValueOf(symbol: ts.Symbol): string | number | undefined {
  const decl = symbol.valueDeclaration
  if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined) return undefined
  return constantOf(decl.initializer)
}

/** 枚举协议包的导出面（类型 + 常量 + 值签名）。 */
export function computeProtocolSurface(entryFile: string = entry): ProtocolEntry[] {
  const program = ts.createProgram({
    rootNames: [entryFile],
    options: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      skipLibCheck: true,
      types: [],
      noEmit: true,
    },
    projectReferences: undefined,
  })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(entryFile)
  if (source === undefined) throw new Error(`找不到入口：${entryFile}`)
  const moduleSymbol = checker.getSymbolAtLocation(source)
  if (moduleSymbol === undefined) throw new Error('入口不是模块（无 symbol）')

  const entries: ProtocolEntry[] = []
  for (const symbol of checker.getExportsOfModule(moduleSymbol)) {
    const target = (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol
    const isValue = (target.flags & ts.SymbolFlags.Value) !== 0
    const isType = (target.flags & ts.SymbolFlags.Type) !== 0
    const entry: ProtocolEntry = {
      name: symbol.getName(),
      kind: isValue && isType ? 'both' : isValue ? 'value' : 'type',
    }
    if (isType) {
      const members = membersOf(checker, target)
      if (members !== undefined) entry.members = members
    }
    if (isValue) {
      const value = literalValueOf(target)
      if (value !== undefined) entry.value = value
      const decl = target.declarations?.[0]
      if (decl !== undefined) entry.signature = norm(checker.typeToString(checker.getTypeOfSymbolAtLocation(target, decl)))
    }
    entries.push(entry)
  }
  // 码点序（localeCompare 随 ICU 变；快照必须逐字节稳定）
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export function buildProtocolSnapshot(): ProtocolSnapshot {
  const pkg = JSON.parse(readFileSync(join(protocolDir, 'package.json'), 'utf8')) as { name: string }
  const exports = computeProtocolSurface()
  return {
    schema: 1,
    package: pkg.name,
    note: '冻结的线上契约（G3-33）：形状取自 `src/index.ts`（编译器枚举，含类型成员与常量值）。'
      + '**只增不改** —— 破坏性变更（删导出 / 改 kind / 成员消失或改签名 / 常量值变 / 值侧签名变）由 '
      + '`test/surface.test.ts` 对着 `HEAD` 那一版拦下；加东西请跑 `npm run protocol:surface` 更新本文件。',
    count: exports.length,
    exports,
  }
}

export function readProtocolSnapshot(path: string = snapshotPath): ProtocolSnapshot {
  return JSON.parse(readFileSync(path, 'utf8')) as ProtocolSnapshot
}

export function writeProtocolSnapshot(): void {
  writeFileSync(snapshotPath, `${JSON.stringify(buildProtocolSnapshot(), null, 2)}\n`, 'utf8')
}

export interface ProtocolDiff {
  /** **破坏性**：删导出 / 改 kind / 成员消失或改签名 / 常量值变 / 值侧签名变。 */
  breaking: string[]
  /** **允许**：新导出 / 新成员。 */
  additive: string[]
}

/** 比两份面：`expected` = 已发布（HEAD），`actual` = 当前代码。 */
export function diffProtocolSurface(expected: readonly ProtocolEntry[], actual: readonly ProtocolEntry[]): ProtocolDiff {
  const breaking: string[] = []
  const additive: string[] = []
  const exp = new Map(expected.map((e) => [e.name, e]))
  const act = new Map(actual.map((e) => [e.name, e]))
  for (const [name, e] of exp) {
    const a = act.get(name)
    if (a === undefined) { breaking.push(`  - 删除导出：${name}`); continue }
    if (a.kind !== e.kind) { breaking.push(`  ~ 种类变化：${name} ${e.kind} → ${a.kind}`); continue }
    if (e.value !== undefined && a.value !== e.value) breaking.push(`  ~ 常量值变化：${name} ${String(e.value)} → ${String(a.value)}`)
    if (e.signature !== undefined && a.signature !== e.signature) breaking.push(`  ~ 值侧签名变化：${name}\n      ${e.signature}\n      → ${a.signature}`)
    for (const [member, shape] of Object.entries(e.members ?? {})) {
      const now = a.members?.[member]
      if (now === undefined) breaking.push(`  - 成员消失：${name}.${member}`)
      else if (now !== shape) breaking.push(`  ~ 成员签名变化：${name}.${member} ${shape} → ${now}`)
    }
    for (const [member, shape] of Object.entries(a.members ?? {})) {
      if (e.members?.[member] !== undefined) continue
      // **新成员只有「可选」才算可加**：线上契约里加一个**必填**字段 = 对端不填就解析失败 ⇒ 破坏性
      // （「只增不改」的「增」指的是**向后兼容地增**）。
      if (shape.startsWith('?:')) additive.push(`  + 新可选成员：${name}.${member}`)
      else breaking.push(`  + 新**必填**成员：${name}.${member}（对端不填就解析失败 ⇒ 破坏性；改成可选再发）`)
    }
  }
  for (const name of act.keys()) if (!exp.has(name)) additive.push(`  + 新增导出：${name}`)
  return { breaking, additive }
}

/** 读 `HEAD` 那一版的快照（首次引入 / 无 git ⇒ undefined，此时跳过棘轮判定）。 */
export function readHeadProtocolSnapshot(): ProtocolSnapshot | undefined {
  try {
    const text = execFileSync('git', ['show', `HEAD:packages/protocol/surface.json`], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    })
    return JSON.parse(text) as ProtocolSnapshot
  } catch {
    return undefined
  }
}

// 直跑：打印摘要；`--write` 写快照
if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '')) {
  if (process.argv.includes('--write')) {
    writeProtocolSnapshot()
    console.log(`✓ 协议面快照已更新：packages/protocol/surface.json（${buildProtocolSnapshot().count} 个导出）`)
  } else {
    const snap = buildProtocolSnapshot()
    console.log(`协议面：${snap.count} 个导出（${
      snap.exports.filter((e) => e.kind !== 'value').length} 个含类型）`)
    console.log(`快照文件：packages/protocol/surface.json（--write 更新）`)
  }
}
