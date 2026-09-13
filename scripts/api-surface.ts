/**
 * 公开面快照（能力差距审计 A3 后半 / 参考 codex `sdk/python/tests/test_public_api_signatures.py`）。
 *
 * **要解决的问题**：`packages/core/src/index.ts` 里有 45+ 条 `export *`，等于把整棵模块树
 * 都当成了公开面——**没人知道公开面是什么、变了也没人发现**。参照项目里：
 * codex 用**手写的 `EXPECTED_ROOT_EXPORTS` 清单 + 漂移测试**锁 Python SDK 的公共面
 * （`codex/sdk/python/tests/test_public_api_signatures.py:27-50`），其 TS SDK 则**没有**
 * 任何公共面纪律（该 agent 报告明确标为「不要抄」的隐患）。
 *
 * **这里比 codex 多做一步**：清单**从编译器生成**（TS Compiler API 枚举 `index.ts` 的
 * `getExportsOfModule`），所以
 * - 不用手工维护（手写清单必然滞后）；
 * - **覆盖类型导出**（interface/type alias 在运行时 `Object.keys()` 里根本看不见）；
 * - 每个符号记录 kind（`value` / `type` / `both`），改名或改种类都会在 diff 里现形。
 *
 * **它不是「承诺冻结」**：本文件是**现状快照**。公开面要不要**收窄**（策展成稳定 SDK 面）
 * 已于 2026-09-13 决策为**要**：`index.ts` 现在是**策展入口**（显式列举、不许 `export *`），
 * 内部实现走 `@daluo/core/internal`（无兼容承诺）。故本快照覆盖的就是**策展入口**——
 * 它现在是一份真契约：任何变化都必须更新本文件，让 diff 可评审。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const coreDir = join(root, 'packages', 'core')
const entry = join(coreDir, 'src', 'index.ts')
const snapshotPath = join(coreDir, 'api-surface.json')

export interface SurfaceEntry {
  name: string
  kind: 'value' | 'type' | 'both'
}

export interface SurfaceSnapshot {
  schema: 1
  package: string
  note: string
  count: number
  exports: SurfaceEntry[]
}

/** 枚举入口文件的导出面（值与类型都算；kind 区分）。缺省 = 策展入口 `index.ts`。 */
export function computeSurface(entryFile: string = entry): SurfaceEntry[] {
  const program = ts.createProgram({
    rootNames: [entryFile],
    // 只做符号枚举、不做类型检查：不拉 @types/node（快、且不受环境依赖影响）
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

  const entries: SurfaceEntry[] = []
  for (const symbol of checker.getExportsOfModule(moduleSymbol)) {
    // 别名（`export *` / 重导出）要解析到真实符号，否则 kind 会是一堆 Alias
    const target = (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol
    const isValue = (target.flags & ts.SymbolFlags.Value) !== 0
    const isType = (target.flags & ts.SymbolFlags.Type) !== 0
    entries.push({
      name: symbol.getName(),
      kind: isValue && isType ? 'both' : isValue ? 'value' : 'type',
    })
  }
  // 码点序排序（localeCompare 会随 ICU 变，快照必须逐字节稳定）
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** 生成快照对象（与磁盘上的比对基准）。 */
export function buildSnapshot(): SurfaceSnapshot {
  const pkg = JSON.parse(readFileSync(join(coreDir, 'package.json'), 'utf8')) as { name: string }
  const exports = computeSurface()
  return {
    schema: 1,
    package: pkg.name,
    note: '契约快照（2026-09-13 起公开面已策展）：覆盖**策展入口** index.ts——显式列举、不许 export *；内部实现走 @daluo/core/internal（无兼容承诺）。任何变化都必须更新本文件，让 diff 可评审。npm run api:surface 重新生成。',
    count: exports.length,
    exports,
  }
}

export function readSnapshot(): SurfaceSnapshot {
  return JSON.parse(readFileSync(snapshotPath, 'utf8')) as SurfaceSnapshot
}

export function writeSnapshot(): void {
  writeFileSync(snapshotPath, `${JSON.stringify(buildSnapshot(), null, 2)}\n`, 'utf8')
}

/** 比对两份快照，返回人类可读的差异（无差异返回空数组）。 */
export function diffSurfaces(expected: SurfaceEntry[], actual: SurfaceEntry[]): string[] {
  const lines: string[] = []
  const exp = new Map(expected.map((e) => [e.name, e.kind]))
  const act = new Map(actual.map((e) => [e.name, e.kind]))
  for (const [name, kind] of exp) {
    if (!act.has(name)) lines.push(`  - 删除：${name}（原 ${kind}）`)
    else if (act.get(name) !== kind) lines.push(`  ~ 种类变化：${name} ${kind} → ${String(act.get(name))}`)
  }
  for (const [name, kind] of act) {
    if (!exp.has(name)) lines.push(`  + 新增：${name}（${kind}）`)
  }
  return lines
}

// 直跑：`node scripts/api-surface.ts` 打印摘要；`--write` 写快照
if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '')) {
  if (process.argv.includes('--write')) {
    writeSnapshot()
    const { count } = readSnapshot()
    console.log(`✓ 公开面快照已更新：packages/core/api-surface.json（${count} 个导出）`)
  } else {
    const exports = computeSurface()
    const byKind = exports.reduce<Record<string, number>>((acc, e) => ({ ...acc, [e.kind]: (acc[e.kind] ?? 0) + 1 }), {})
    console.log(`当前公开面：${exports.length} 个导出（${Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(' / ')}）`)
    console.log(`快照文件：${snapshotPath.replace(root + '/', '')}（--write 更新）`)
  }
}
