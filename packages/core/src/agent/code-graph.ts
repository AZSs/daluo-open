import { fileHash } from './content-hash.ts'
/**
 * 代码结构图（spec/code-graph.md）：**派生索引**（可丢弃、不当真相）+ 只读查询。
 *
 * 为什么要有它（实测，见 spec「Problem Statement」）：本站自审两次真跑里，`read_file` 158 次只涉 15 个文件
 * （91% 重复读）；即使修好压缩预算，169 轮里大头仍是 `grep/sed` 一条条拼 `file:line`。缺的是
 * 「模块 → 导出符号 → 依赖谁」这种**可查的结构**——于是 agent 只能用文搜罗结构，代价同时体现在
 * 工作集（token）与引用正确性（闸验的正是引用真实性）。
 *
 * **分层（照 Tianshu 的 indexer/tool 分离；理由见 spec 决策 1）**：本文件是**运行时零依赖**的纯逻辑
 * （哈希 / 增量合并 / 自洽性 / 四查询），随 core 发布；**抽符号要 typescript**，故抽取器在
 * `scripts/code-graph.ts`（dev 期，根 `typescript` devDependency），通过 `parse` 回调注入——
 * 这样核心逻辑可单测（注入假 parser），而发布物不背几十 MB 依赖。
 *
 * 红线（spec/derived-index.md + CLAUDE.md 三原则①）：派生索引**不当真相**、不进事件日志、不进常驻上下文。
 */

export type CodeGraphSymbolKind =
  | 'function' | 'class' | 'interface' | 'type' | 'const' | 'enum' | 'other'
  /**
   * **再导出**（`export { x } from './y'`）：它确实是本模块的对外面，**但不是定义处**。
   * 必须与定义区分开——否则 `flow` 会把「再导出点」当成「定义点」（验收实测：index.ts 的
   * `export { foldSession } from ...` 被列成 def，误导链路追踪）。
   */
  | 'reexport'

/** 导出符号（只收导出的——agent 要的是「这模块对外是什么」；内部符号不进索引，控体积与噪声）。 */
export interface CodeGraphSymbol {
  name: string
  kind: CodeGraphSymbolKind
  /** 1 基行号（引用给 `文件:行号` 用，闸可验）。 */
  line: number
}

export interface CodeGraphImport {
  /** 源码里的模块说明符原文（如 `./fold.ts`）。 */
  spec: string
  /** 能解析到**仓内文件**时的相对路径；解析不到则无此字段。 */
  resolved?: string
  kind: 'static' | 'dynamic' | 'require'
  /**
   * **诚实标注**（对齐 Tianshu 对 calls 边标 inferred/ambiguous 的做法）：解析不到就 `ambiguous`，
   * 不许假装 resolved。自洽性由 `buildCodeGraph` 兜（`resolved` 指向索引外的文件 → 降级）。
   */
  confidence: 'resolved' | 'ambiguous'
}

export interface CodeGraphFile {
  /** 内容 sha256 前 16 位——**增量失效的唯一依据**（也是「可丢弃重建等价」的判据）。 */
  hash: string
  lines: number
  symbols: CodeGraphSymbol[]
  imports: CodeGraphImport[]
}

export interface CodeGraphIndex {
  /**
   * 索引格式 **兼解析器输出语义**的版本：**语义一变必须 bump**。
   * 为什么（验收实测）：增量按 content-hash 复用条目，若解析器改了输出语义（如把 `export {x} from`
   * 由 `other` 改标 `reexport`），**文件没变 ⇒ 不会重解析 ⇒ 旧语义的条目被复用**，索引静默陈旧。
   * v2：symbol.kind 增加 `reexport`（再导出与定义区分）。
   */
  version: 2
  root: string
  /** 抽取器标识（本版只有 tsc；不做「正则假装 AST」的降级）。 */
  parser: 'tsc'
  generatedAt: string
  files: Record<string, CodeGraphFile>
}

/** 单文件解析结果（抽取器产出；核心只消费它）。 */
export interface ParsedFile {
  symbols: CodeGraphSymbol[]
  imports: CodeGraphImport[]
}

/** 当前索引格式/解析语义版本（见 CodeGraphIndex.version 注释）。 */
export const CURRENT_INDEX_VERSION = 2

// 内容指纹已提为公共模块（验证主体也用同一实现，见 content-hash.ts）；此处保留再导出，调用方不变。
export { fileHash }

/** 包名归属（供「按模块分片」规划）：`packages/core/src/...` → `packages/core`；其余取首段。 */
function packageOf(path: string): string {
  const seg = path.split('/')
  return seg[0] === 'packages' && seg.length > 1 ? `${seg[0]}/${seg[1]}` : (seg[0] ?? path)
}

export interface BuildCodeGraphInput {
  root: string
  files: readonly { path: string; content: string }[]
  parse: (path: string, content: string) => ParsedFile
  /** 上一版索引：`hash` 未变的文件直接复用，**不重新解析**（增量的全部内容）。 */
  prev?: CodeGraphIndex
  /** 生成时间（注入以便测试确定性）。 */
  now?: string
}

/**
 * 构建索引：**快照语义**（不在 `files` 里的文件从索引消失，不是累积）+ **content-hash 增量**。
 * 另外做一道**自洽性**：`imports[].resolved` 必须指向本索引里真实存在的文件，否则清掉并降为 `ambiguous`
 * （防抽取器给出「指向不存在文件」的假 resolved，那正是本仓最忌讳的「假装成功」）。
 */
export function buildCodeGraph(input: BuildCodeGraphInput): {
  index: CodeGraphIndex
  stats: { total: number; parsed: number; reused: number }
} {
  const paths = new Set(input.files.map((f) => f.path))
  const files: Record<string, CodeGraphFile> = {}
  let parsed = 0
  let reused = 0

  for (const f of input.files) {
    const hash = fileHash(f.content)
    const lines = f.content.split('\n').length
    // 复用前提：**格式/解析语义版本一致** + 内容指纹一致。缺前者会让「改了解析器语义但文件没变」
    // 的条目被静默复用（验收实测踩到：reexport 改动后索引仍报旧 kind）。
    const sameSemantics = input.prev?.version === CURRENT_INDEX_VERSION && input.prev.parser === 'tsc'
    const prior = sameSemantics ? input.prev?.files[f.path] : undefined
    if (prior && prior.hash === hash) {
      // 复用时**浅拷贝元素**：自洽性降级会原地 mutate import 对象，直接共享 prev 的引用
      // 会把调用方持有的上一版索引一并污染（prev 可能再喂给下一次构建 → 假 resolved 永久丢失）
      files[f.path] = {
        hash,
        lines,
        symbols: prior.symbols.map((s) => ({ ...s })),
        imports: prior.imports.map((i) => ({ ...i })),
      }
      reused += 1
      continue
    }
    const out = input.parse(f.path, f.content)
    files[f.path] = { hash, lines, symbols: out.symbols, imports: out.imports }
    parsed += 1
  }

  // 自洽性：resolved 指向索引外的文件 ⇒ 清掉 + 降级（诚实标注，不静默留假解析）
  for (const file of Object.values(files)) {
    for (const imp of file.imports) {
      if (imp.resolved !== undefined && !paths.has(imp.resolved)) {
        imp.resolved = undefined
        imp.confidence = 'ambiguous'
      }
    }
  }

  return {
    index: { version: CURRENT_INDEX_VERSION, root: input.root, parser: 'tsc', generatedAt: input.now ?? new Date().toISOString(), files },
    stats: { total: input.files.length, parsed, reused },
  }
}

export interface CodeGraphStats {
  files: number
  symbols: number
  edges: number
  /**
   * 解析不到仓内文件的边（`confidence === 'ambiguous'`）：外部包，或解析不出的相对路径。
   *
   * **为什么要在输出里报它**（`G1-44`）：`resolution` 不到 ≠「没有依赖」—— 索引是**有盲区的快照**，
   * 盲区不报出来，模型会把「查不到」读成「不存在」（而 `who-imports` 的「叶节点」结论尤其容易被这么读）。
   */
  unresolved: number
  byPackage: Record<string, number>
}

/** 规模统计——「按模块分片」规划用（先看有几块、各多大，再决定怎么切）。 */
export function queryStats(index: CodeGraphIndex): CodeGraphStats {
  const byPackage: Record<string, number> = {}
  let symbols = 0
  let edges = 0
  let unresolved = 0
  for (const [path, f] of Object.entries(index.files)) {
    symbols += f.symbols.length
    edges += f.imports.length
    unresolved += f.imports.filter((i) => i.confidence === 'ambiguous').length
    const pkg = packageOf(path)
    byPackage[pkg] = (byPackage[pkg] ?? 0) + 1
  }
  return { files: Object.keys(index.files).length, symbols, edges, unresolved, byPackage }
}

export interface CodeGraphModule {
  path: string
  lines: number
  symbols: CodeGraphSymbol[]
  /** 内部依赖（resolved 的仓内文件，去重保序）。 */
  deps: string[]
  /** 解析不到仓内文件的 import 说明符（去重保序）——「它不在 deps 里」≠「它没有这个依赖」。 */
  unresolved: string[]
}

/** 单个模块的形状：导出符号（`文件:行号`）+ 内部依赖 + 行数。 */
export function queryModule(index: CodeGraphIndex, path: string): CodeGraphModule | undefined {
  const f = index.files[path]
  if (!f) return undefined
  const deps = [...new Set(f.imports.map((i) => i.resolved).filter((r): r is string => r !== undefined))]
  const unresolved = [
    ...new Set(f.imports.filter((i) => i.confidence === 'ambiguous').map((i) => i.spec)),
  ]
  return { path, lines: f.lines, symbols: f.symbols, deps, unresolved }
}

export interface CodeGraphImporter {
  path: string
  spec: string
}

/** 谁直接依赖它（影响面）：返回引用方文件 + 它用的说明符原文。 */
export function queryWhoImports(index: CodeGraphIndex, path: string): CodeGraphImporter[] {
  const out: CodeGraphImporter[] = []
  const seen = new Set<string>()
  for (const [from, f] of Object.entries(index.files)) {
    if (from === path) continue
    for (const imp of f.imports) {
      if (imp.resolved !== path) continue
      // 去重（path+spec）：同一文件可能有多条语句指向它（如 index.ts 的 `export {X} from` 与
      // `export type {Y} from`）——不去重会把「影响面」虚报成两倍（验收实测 16 条含重复）
      const key = `${from}\u0000${imp.spec}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ path: from, spec: imp.spec })
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export interface CodeGraphFlowNode {
  path: string
  /** 起点符号名与行号（仅起点节点有）。 */
  name?: string
  line?: number
  depth: number
  direction: 'def' | 'down' | 'up'
}

export interface CodeGraphFlow {
  nodes: CodeGraphFlowNode[]
  /** 达到 maxNodes 上限而截断（**成环时靠它兜住**，不是错误）。 */
  truncated: boolean
}

/**
 * 从符号出发沿 **import 边**双向追踪（起点 = 定义它的文件；`down` = 它 import 谁；`up` = 谁 import 它）。
 * 有界：`maxNodes`（缺省 40）——模块间 import 常成环（如 fold ↔ event-log），无界会失控。
 */
export function queryFlow(
  index: CodeGraphIndex,
  symbol: string,
  opts: { maxNodes?: number; direction?: 'down' | 'up' | 'both' } = {},
): CodeGraphFlow {
  const maxNodes = opts.maxNodes ?? 40
  const dir = opts.direction ?? 'both'
  const starts: CodeGraphFlowNode[] = []
  for (const [path, f] of Object.entries(index.files)) {
    // **只从真定义出发**：跳过再导出（`export {x} from` 不是定义处，见 CodeGraphSymbolKind 注释）
    const hit = f.symbols.find((s) => s.name === symbol && s.kind !== 'reexport')
    if (hit) starts.push({ path, name: hit.name, line: hit.line, depth: 0, direction: 'def' })
  }
  if (starts.length === 0) return { nodes: [], truncated: false }

  const nodes = [...starts].sort((a, b) => a.path.localeCompare(b.path))
  const seen = new Set(nodes.map((n) => n.path))
  let frontier = nodes.map((n) => n.path)
  let depth = 1
  let truncated = false

  while (frontier.length > 0) {
    const next: string[] = []
    for (const path of frontier) {
      const neighbors: { path: string; direction: 'down' | 'up' }[] = []
      if (dir === 'down' || dir === 'both') {
        for (const dep of queryModule(index, path)?.deps ?? []) neighbors.push({ path: dep, direction: 'down' })
      }
      if (dir === 'up' || dir === 'both') {
        for (const u of queryWhoImports(index, path)) neighbors.push({ path: u.path, direction: 'up' })
      }
      for (const n of neighbors.sort((a, b) => a.path.localeCompare(b.path))) {
        if (seen.has(n.path)) continue
        if (nodes.length >= maxNodes) {
          truncated = true
          continue
        }
        seen.add(n.path)
        nodes.push({ path: n.path, depth, direction: n.direction })
        next.push(n.path)
      }
    }
    frontier = next
    depth += 1
  }
  return { nodes, truncated }
}
