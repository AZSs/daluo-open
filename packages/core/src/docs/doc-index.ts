/**
 * 文档检索索引（`spec/doc-retrieval.md`，`spec/derived-index.md` 的第三个实例）。
 *
 * 合规（逐条对应 C1–C7）：
 * - **C1 可丢弃**：库文件删掉后由下一次扫描全量重建，命中集合不变（AC-4）。
 * - **C2 构建恒全量**：以**整个文件**为最小重建单位，指纹变则先清该文件全部行再写全部行，
 *   永不写入过滤子集（过滤只发生在查询期）。
 * - **C3 只落后不超前**：指纹与 docs 由 `DerivedIndex.sync` 同事务更新。
 * - **C4 独立边界**：库落在 `.daluo/index/docs.sqlite`，与会话索引不同文件；归属校验在 `DerivedIndex` 里。
 * - **C5 不被真相路径读取**：只被 `docs_search` 消费，不进 fold / snapshot / compaction / 决策链。
 * - **C6 零 native 依赖**：`DerivedIndex` 只吃 Node 内置 `node:sqlite`。
 * - **C7 中文**：`DerivedIndex` 用 `indexGrams`（bigram + 单字），不依赖 unicode61 原生分词。
 *
 * 索引不可用时**回落内存扫描**，但调用方必须把 `via` 说出来（AC-8）——否则「索引没建」与
 * 「文档里没有」在输出上长得一样，那是本仓最忌讳的假信息。
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

import { DerivedIndex, type DocRow, type SourceEntry } from '../search/derived-index.ts'
import { scoreText, snippetOf } from '../search/text-score.ts'
import { splitQueryTerms } from '../session/search-terms.ts'

/** 收进索引的扩展名（单点定义：spec 只点这个符号名，不复述取值）。 */
export const DOC_EXTENSIONS = ['.md', '.mdx', '.txt', '.rst', '.adoc'] as const

/** 不扫的目录（单点定义）。 */
export const DOC_IGNORE_DIRS = [
  '.git',
  '.daluo',
  // agent 的 worktree 是**整份仓库副本**（本仓实测 2.8G）：扫进来既慢又全是重复命中
  '.agents',
  '.cache',
  '.tmp',
  '.worktrees',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  'target',
  '__pycache__',
  '.venv',
] as const

/** 预算（单点定义）：最多扫多少文件、单文件上限、总字节上限。 */
export const DOC_MAX_FILES = 4000
export const DOC_MAX_FILE_BYTES = 1024 * 1024
export const DOC_MAX_TOTAL_BYTES = 32 * 1024 * 1024

export interface 扫描选项 {
  readonly 最多文件?: number
  readonly 单文件上限?: number
  readonly 总字节上限?: number
}

export interface 扫描结果 {
  readonly entries: SourceEntry[]
  readonly filesScanned: number
  /** 跳过的文件（超预算 / 读失败 / 过大），形如 `path: 原因`。 */
  readonly skipped: string[]
  readonly totalBytes: number
  /** 是否因为预算停下来了（再扫就有更多）。 */
  readonly truncated: boolean
  /** 读失败的目录（空目录与读失败不是一回事，必须分开报）。 */
  readonly 目录读失败: string[]
}

const 是文档文件 = (name: string): boolean => {
  const lower = name.toLowerCase()
  return DOC_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/**
 * 指纹：`mtimeNs:size:ino`（与 `session/search-index.ts` 同一口径）。
 *
 * 用**纳秒**而非毫秒：同毫秒内的改写用 mtimeMs 会算出相同指纹 → 索引漏更新、旧内容残留，
 * 于是命中「文件里已经不存在的内容」（C3 明令禁止的「超前」）。`ino` 再兜一层原子替换
 * （rename 换 inode 但 mtime 可能相同）。内容哈希属非目标。
 */
export const 文档指纹 = (info: { mtimeNs: bigint; size: bigint; ino: bigint }): string =>
  `${String(info.mtimeNs)}:${String(info.size)}:${String(info.ino)}`

/** 文档索引自己的库归属标记（C4：与会话索引不共用 `application_id`）。 */
export const 文档索引appId = 0x444c5332

/** 一行 = 一个可检索文档；空行不入索引（检索空行没有意义）。 */
export function 行文档(source: string, 文本: string, mtimeMs: number): DocRow[] {
  const ts = new Date(mtimeMs).toISOString()
  const rows: DocRow[] = []
  const lines = 文本.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\r$/, '')
    if (line.trim() === '') continue
    rows.push({ source, docKey: String(i + 1), role: 'doc', ts, sessionId: '', text: line })
  }
  return rows
}

/**
 * 扫描目录 → 待同步的源。**不跟随符号链接**（防环），忽略目录与扩展名由常量单点决定。
 * 预算用尽即停（`truncated: true`），不是静默截断——调用方要把这个事实说出来。
 */
export async function 扫描目录(root: string, 选项: 扫描选项 = {}): Promise<扫描结果> {
  const 最多文件 = 选项.最多文件 ?? DOC_MAX_FILES
  const 单文件上限 = 选项.单文件上限 ?? DOC_MAX_FILE_BYTES
  const 总字节上限 = 选项.总字节上限 ?? DOC_MAX_TOTAL_BYTES
  const entries: SourceEntry[] = []
  const skipped: string[] = []
  let filesScanned = 0
  let totalBytes = 0
  let truncated = false
  const 目录读失败: string[] = []
  const 已见inode = new Set<string>()

  async function 走(dir: string): Promise<void> {
    if (truncated) return
    let dirents
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch (e) {
      目录读失败.push(`${dir}（${e instanceof Error ? e.message : String(e)}）`)
      return // 不炸整次扫描，但调用方知道「有东西没扫到」
    }
    // 稳定顺序：结果可复现（AC-4 的"重建后一致"依赖它）
    dirents.sort((a, b) => a.name.localeCompare(b.name))
    for (const dirent of dirents) {
      if (truncated) return
      const full = join(dir, dirent.name)
      if (dirent.isSymbolicLink()) continue
      if (dirent.isDirectory()) {
        if ((DOC_IGNORE_DIRS as readonly string[]).includes(dirent.name)) continue
        // 嵌套仓库 / git worktree：里面是**整份仓库副本**（本仓实测 .agents 2.8G），
        // 扫进去既慢又会把同一段话重复命中几十次。通用判据，不靠目录名清单。
        if (existsSync(join(full, '.git'))) {
          skipped.push(`${relative(root, full).split(sep).join('/')}: 嵌套仓库或 worktree，不扫`)
          continue
        }
        await 走(full)
        continue
      }
      if (!dirent.isFile() || !是文档文件(dirent.name)) continue
      const rel = relative(root, full).split(sep).join('/')
      if (filesScanned >= 最多文件) {
        truncated = true
        skipped.push(`${rel}: 超出文件数上限 ${String(最多文件)}`)
        return
      }
      let info
      try {
        info = await stat(full, { bigint: true })
      } catch (e) {
        skipped.push(`${rel}: stat 失败（${e instanceof Error ? e.message : String(e)}）`)
        continue
      }
      const inode = String(info.ino)
      if (已见inode.has(inode)) {
        skipped.push(`${rel}: 与前面某份文件是同一 inode（硬链接），不重复索引`)
        continue
      }
      const 字节数 = Number(info.size)
      if (字节数 > 单文件上限) {
        skipped.push(`${rel}: 超过单文件上限 ${String(单文件上限)} 字节（${String(字节数)}）`)
        continue
      }
      if (totalBytes + 字节数 > 总字节上限) {
        truncated = true
        skipped.push(`${rel}: 超出总字节上限 ${String(总字节上限)}`)
        return
      }
      let 文本: string
      try {
        // 严格 UTF-8：坏字节**不许**静默变成 U+FFFD 被索引进去（GBK 文件会污染召回且没人看得出来）
        const 字节 = await readFile(full)
        文本 = new TextDecoder('utf-8', { fatal: true }).decode(字节)
      } catch (e) {
        skipped.push(`${rel}: 不是合法 UTF-8 或读失败（${e instanceof Error ? e.message : String(e)}）`)
        continue
      }
      if (文本.startsWith('\uFEFF')) 文本 = 文本.slice(1)
      已见inode.add(inode)
      filesScanned++
      totalBytes += 字节数
      entries.push({ path: rel, fingerprint: 文档指纹(info), docs: 行文档(rel, 文本, Number(info.mtimeMs)) })
    }
  }

  await 走(root)
  return { entries, filesScanned, skipped, totalBytes, truncated, 目录读失败 }
}

export interface 文档命中 {
  readonly path: string
  readonly line: number
  readonly snippet: string
  readonly score: number
}

/**
 * 解析并归一化路径前缀（**core 单点**，工具层不再自己写一份）。
 *
 * - 去反斜杠、去前导 `./`、丢空段与 `.`（`spec//agent` / `spec/./x` 等价于 `spec/agent` / `spec/x`）
 * - `.` / `./` / 空串 ⇒ 不限定范围（`前缀 === undefined`）
 * - 绝对路径 / 含 `..` ⇒ `错误`（调用方 fail loud，不静默零命中）
 *
 * 为什么归一要下沉到这里：`搜索文档`/`检所` 是公开 API，IM/云端那批会直接调，
 * 只在工具层归一的话，直接调用者传 `./spec` 就会得到**静默零命中**——「没找到」与「真的没有」分不开。
 */
export interface 前缀解析 {
  readonly 前缀?: string
  readonly 错误?: string
}

export function 解析路径前缀(raw: unknown): 前缀解析 {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'string') return { 错误: `path 必须是字符串（收到 ${typeof raw}）` }
  let 值 = raw.trim().replace(/\\/g, '/')
  if (值 === '') return {}
  if (值.startsWith('/') || /^[A-Za-z]:/.test(值)) {
    return { 错误: `path 必须是仓库相对路径，不能是绝对路径（收到 ${JSON.stringify(raw)}）` }
  }
  while (值.startsWith('./')) 值 = 值.slice(2)
  const 段 = 值.split('/').filter((x) => x !== '' && x !== '.')
  if (段.includes('..')) return { 错误: `path 里不许出现 ..（收到 ${JSON.stringify(raw)}）` }
  if (段.length === 0) return {}
  return { 前缀: 段.join('/') }
}

/**
 * 路径前缀（目录语义）：等于它，或落在它下面；`spec/agent` 不匹配 `spec/agent-runner.md`。
 * 传入的 `前缀` 会先归一再比（幂等；非法前缀一律不匹配）。
 */
export const 命中路径前缀 = (path: string, 前缀: string | undefined): boolean => {
  if (前缀 === undefined || 前缀 === '') return true
  const 解析 = 解析路径前缀(前缀)
  if (解析.错误 !== undefined) return false
  const 归一 = 解析.前缀
  if (归一 === undefined) return true
  if (path === 归一) return true
  return path.startsWith(`${归一}/`)
}

/** 把文档行打分排序成命中（两条召回路径共用这一个排序口径）。 */
export function 打分命中(
  rows: readonly DocRow[],
  query: string,
  limit: number,
  选项: { readonly 路径前缀?: string } = {},
): 文档命中[] {
  const terms = splitQueryTerms(query)
  const hits: 文档命中[] = []
  for (const row of rows) {
    // 过滤只在查询期做（C2：绝不把过滤子集写进索引）
    if (!命中路径前缀(row.source, 选项.路径前缀)) continue
    const score = scoreText(row.text, terms, query)
    if (score <= 0) continue
    const line = Number(row.docKey)
    // 行号必须 ≥1（`read_file` 的 offset 最小为 1）；坏 docKey 宁可丢，也不给一条打不开的引用
    if (!Number.isInteger(line) || line < 1) continue
    hits.push({ path: row.source, line, snippet: snippetOf(row.text, terms, query), score })
  }
  // 字节序而非 localeCompare：跨环境/ICU 才可复现（AC-4 的"重建后一致"依赖它）
  hits.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line)
  return hits.slice(0, limit)
}

export interface 检索结果 {
  readonly hits: 文档命中[]
  readonly filesScanned: number
  readonly skipped: string[]
  readonly truncated: boolean
  /** 走的哪条路：`index` = FTS 召回，`scan` = 内存扫描回落（必须如实告诉调用方）。 */
  readonly via: 'index' | 'scan'
  /** 索引为什么没用上（`via === 'scan'` 且原本有索引能力时）。 */
  readonly indexError?: string
}

/**
 * 统一检索入口：有索引走索引，没有就扫描——两条路的**排序口径完全相同**（`打分命中` 单点）。
 * `via` 如实标出，调用方必须把它写进输出（AC-8）。
 */
export async function 搜索文档(
  root: string,
  query: string,
  limit: number,
  index?: DocIndex,
  选项: { readonly 路径前缀?: string } = {},
): Promise<检索结果> {
  if (index !== undefined) return index.检索(root, query, limit, 选项)
  const 扫描 = await 扫描目录(root)
  return {
    hits: 打分命中(扫描.entries.flatMap((e) => e.docs), query, limit, 选项),
    filesScanned: 扫描.filesScanned,
    skipped: 扫描.skipped,
    truncated: 扫描.truncated,
    via: 'scan',
    indexError: '文档索引未启用或装配未注入（DALUO_DOC_INDEX=off 时如此）',
  }
}

export class DocIndex {
  private readonly index: DerivedIndex

  constructor(file: string) {
    this.index = new DerivedIndex(file, { appId: 文档索引appId })
  }

  async 检索(root: string, query: string, limit: number, 选项: { readonly 路径前缀?: string } = {}): Promise<检索结果> {
    const 扫描 = await 扫描目录(root)
    const terms = splitQueryTerms(query)
    let indexError: string | undefined
    let 可用 = false
    try {
      可用 = await this.index.ensure()
    } catch (e) {
      // C4 边界违规是配置错误：不静默降级，把它带到调用方的输出里（AC-8）
      indexError = e instanceof Error ? e.message : String(e)
      可用 = false
    }
    const 扫描不完整 = 扫描.truncated || 扫描.目录读失败.length > 0
    if (可用) {
      // 扫描不完整时**不删**未扫到的源（没扫到 ≠ 已删除）
      const 同步成功 = await this.index.sync(扫描.entries, { 保留未出现的源: 扫描不完整 })
      if (同步成功) {
        return {
          // 索引已同步到本次真相：召回为零就是真的没命中，不再编「可能落后」
          hits: 打分命中(this.index.query(terms), query, limit, 选项),
          filesScanned: 扫描.filesScanned,
          skipped: 扫描.skipped,
          truncated: 扫描.truncated,
          via: 'index',
          ...(扫描不完整
            ? { indexError: '本次扫描不完整（预算用尽或目录读失败），索引只做了增量更新，未删除没扫到的源' }
            : {}),
        }
      }
      indexError = this.index.最近错误() ?? '索引同步失败'
    } else if (indexError === undefined) {
      indexError = this.index.最近错误() ?? '索引不可用'
    }
    const 全rows = 扫描.entries.flatMap((e) => e.docs)
    return {
      hits: 打分命中(全rows, query, limit, 选项),
      filesScanned: 扫描.filesScanned,
      skipped: 扫描.skipped,
      truncated: 扫描.truncated,
      via: 'scan',
      ...(indexError === undefined ? {} : { indexError }),
    }
  }

  close(): void {
    this.index.close()
  }
}

/** 索引文件：与会话索引不同库（C4 独立故障边界）。 */
export function docIndexFileOf(cwd: string): string {
  return join(cwd, '.daluo', 'index', 'docs.sqlite')
}

/** `DALUO_DOC_INDEX=off` 关闭；其余值按开启（无法识别的值出声但不改行为，与 `DALUO_SEARCH_INDEX` 同一口径）。 */
export function resolveDocIndex(
  cwd: string,
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): DocIndex | undefined {
  const raw = env.DALUO_DOC_INDEX?.trim().toLowerCase()
  if (raw === 'off' || raw === '0' || raw === 'false' || raw === 'disabled') return undefined
  if (raw !== undefined && raw !== '' && raw !== 'on' && raw !== '1' && raw !== 'true') {
    console.warn(`DALUO_DOC_INDEX="${raw}" 无法识别，按开启处理（可用 off 关闭）`)
  }
  return new DocIndex(docIndexFileOf(cwd))
}
