/**
 * 项目规范文件（`spec/project-docs.md`）：把**工作区自带的规范**读进 agent 的静态 system。
 *
 * **四级**（加载顺序即优先级，越靠后越具体）：
 * `Managed 文件 → Managed rules → User 文件 → User rules → 逐目录（远→近）→ 额外目录`。
 *
 * **为什么要有 Managed**：机器级政策（组织/镜像/受管环境）不能由每个项目自己抄一遍。
 * **为什么要祖先链**：`project-docs` 过去只读 cwd，而 `nested-docs` 假定仓根「已常驻」并把仓根
 * 排除在祖先链外——cwd≠仓根时两者矛盾，仓根规范一次都进不来（`nested-docs.ts:4,9,109`）。
 *
 * **典型链路**：候选文件 → 路径归一 → 排除模式 → 已处理去重 → 读盘（空文件跳过）→
 * `@include` 递归（深度 5、循环即停、扩展名白名单、跨工作区需授权）→ 单份截断 → 总预算裁剪 → 渲染。
 *
 * **注入面（这里必读）**：项目文档是**仓库内容 ⇒ 相当于把仓库里的文本当指令**（prompt injection 面）。
 * 本模块只负责读与注入，不改任何门；真正的动作仍受 policy / guardian / 文件门约束。
 *
 * **上游取源**：claudecode `src/utils/claudemd.ts`（逐条实读）。刻意的差异都有注释：
 * daluo 多读 `AGENTS.md` 与两份 `.local.md`（codex 系 + claudecode 系并存）、单份超限**截断**而不是
 * 只告警、并且**新增总预算**（上游只记总量日志、不裁剪）。
 */
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

import {
  ancestorDirs,
  detectPlatform,
  matchesExcludes,
  nodeProjectDocsFs,
  normalizeDocPath,
  samePath,
  type DocsPlatform,
  type ProjectDocsFs,
} from './project-docs-fs.ts'

/** 单份规范的字符上限（与上游 `MAX_MEMORY_CHARACTER_COUNT` 同值）。 */
export const MAX_PROJECT_DOC_CHARS = 40_000
/** 全部规范合计的字符上限（上游没有，本仓新增；超限按加载顺序从前往后整份省略，Managed 豁免）。 */
export const MAX_PROJECT_DOCS_TOTAL_CHARS = 120_000
/** `@include` 深度上限（当前文件深度 ≥ 它即不再展开）。 */
export const MAX_INCLUDE_DEPTH = 5
/** `rules` 目录递归深度上限（防病态目录）。 */
export const MAX_RULES_DEPTH = 5
/** 允许被 `@include` 的文本扩展名（防止把图片/PDF 读进 prompt）。 */
export const TEXT_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md', '.txt', '.text', '.json', '.yaml', '.yml', '.toml', '.xml', '.csv',
  '.html', '.htm', '.css', '.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.sh',
])

/** 规范的层（决定预算豁免与文案里的位置）。 */
export type ProjectDocLayer = 'managed' | 'user' | 'project' | 'local' | 'extra'

/** 规范的来源（决定它在文案里的标签与优先级位置）。 */
export type ProjectDocSource =
  | 'managed'
  | 'managed-rules'
  | 'user'
  | 'user-rules'
  | 'project-agents'
  | 'project-claude'
  | 'project-dot-claude'
  | 'project-rules'
  | 'project-agents-local'
  | 'project-claude-local'
  | 'extra-agents'
  | 'extra-claude'
  | 'extra-dot-claude'
  | 'extra-rules'

export interface ProjectDoc {
  /** 绝对路径（注入时带出处——模型据此指得出「哪条规范说的」）。 */
  path: string
  source: ProjectDocSource
  /** 实际注入的内容（可能已被截断）。 */
  content: string
  /** 原文长度（字符）。截断后仍能如实报「原文多大」。 */
  chars: number
  truncated: boolean
  /** 层级（旧调用方不传也能用；新加载器一定给）。 */
  layer?: ProjectDocLayer
  /** 被 `@include` 引入时，记包含者的绝对路径。 */
  parent?: string
}

/** 加载报告（`spec/project-docs.md` 决策 13）：只读账，不进事件日志，也不是第二份真相。 */
export interface ProjectDocsReport {
  /** 每层实际注入的份数。 */
  layers: Record<ProjectDocLayer, number>
  /** 被排除模式挡掉的路径。 */
  excluded: string[]
  /** 因总预算被整份省略的路径（按省略顺序）。 */
  omitted: string[]
  /** 文件存在但读不了（权限/是目录/编码异常）。 */
  unreadable: string[]
  /** 被单份上限截断的条目。 */
  truncated: { path: string; chars: number }[]
  /** 最终注入的总字符数。 */
  totalChars: number
}

export interface ProjectDocs {
  docs: ProjectDoc[]
  report?: ProjectDocsReport
}

/** 读文件的口（注入测试用；缺省真读盘）。保留旧名，新代码优先用 `fs`。 */
export type ReadFile = (path: string) => string | null

export interface ProjectDocsInput {
  cwd: string
  home?: string
  env?: Record<string, string | undefined>
  /** 旧的读文件 seam：给了它、且没给 `fs` 时，用只读包装（不碰真盘）。 */
  read?: ReadFile
  /** 完整的文件系统 seam（`spec/project-docs.md` 决策 14）。 */
  fs?: ProjectDocsFs
  platform?: DocsPlatform
  /** 排除模式（`projectDocs.excludes`）。相对模式以 cwd 为锚。 */
  excludes?: readonly string[]
  /** 是否允许 `@include` 到工作区之外（只应由用户级/Managed 级配置给出）。 */
  includeExternal?: boolean
  /** 额外目录（装配方从 `permission.readRoots` 与程序化入参合并而来）。 */
  additionalDocDirs?: readonly string[]
  /** 总预算覆盖（测试与 env 用）。 */
  maxTotalChars?: number
}

/** 只读 seam 包装：读文件走注入口，目录类操作一律「没有」。 */
function readOnlyFs(read: ReadFile, platform: DocsPlatform): ProjectDocsFs {
  return {
    platform: () => platform,
    root: () => (platform === 'windows' ? 'C:\\' : '/'),
    home: homedir,
    readFile: (path) => {
      try {
        return read(path)
      } catch {
        return null
      }
    },
    readdir: () => null,
    lstat: () => null,
    realpath: () => null,
    exists: () => false,
  }
}

/** Managed 目录（平台约定；env 覆盖只服务测试与受管打包，不改变「恒加载、免排除」语义）。 */
export function managedDocsDir(platform: DocsPlatform, env: Record<string, string | undefined> = {}): string {
  const override = (env.DALUO_MANAGED_DIR ?? '').trim()
  if (override !== '') return override
  if (platform === 'macos') return '/Library/Application Support/daluo'
  if (platform === 'windows') return 'C:\\Program Files\\daluo'
  return '/etc/daluo'
}

/** 总预算的生效值（`DALUO_DOCS_MAX_CHARS` 可覆盖；坏值按缺省，不静默变 0）。 */
export function docsTotalBudget(env: Record<string, string | undefined>): number {
  const raw = (env.DALUO_DOCS_MAX_CHARS ?? '').trim()
  if (raw === '') return MAX_PROJECT_DOCS_TOTAL_CHARS
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : MAX_PROJECT_DOCS_TOTAL_CHARS
}

/** `DALUO_PROJECT_DOCS=off` 关掉这条（大小写不敏感；其余值都不关）。 */
export function projectDocsDisabled(env: Record<string, string | undefined>): boolean {
  return 关掉(env.DALUO_PROJECT_DOCS)
}

function 关掉(value: string | undefined): boolean {
  const v = (value ?? '').trim().toLowerCase()
  return v === 'off' || v === '0' || v === 'false' || v === 'no'
}

/** 三档设置源开关（Managed 恒开，只受总闸管）。 */
export function docLayerEnabled(layer: ProjectDocLayer, env: Record<string, string | undefined>): boolean {
  if (layer === 'managed' || layer === 'extra') return true
  if (layer === 'user') return !关掉(env.DALUO_DOCS_USER)
  if (layer === 'project') return !关掉(env.DALUO_DOCS_PROJECT)
  return !关掉(env.DALUO_DOCS_LOCAL)
}

/** 候选条目：文件或 rules 目录。 */
export interface ProjectDocCandidate {
  path: string
  source: ProjectDocSource
  layer: ProjectDocLayer
  kind: 'file' | 'rules'
}

const 逐目录候选: readonly { name: string; source: ProjectDocSource; layer: ProjectDocLayer; kind: 'file' | 'rules' }[] = [
  { name: 'AGENTS.md', source: 'project-agents', layer: 'project', kind: 'file' },
  { name: 'CLAUDE.md', source: 'project-claude', layer: 'project', kind: 'file' },
  { name: join('.claude', 'CLAUDE.md'), source: 'project-dot-claude', layer: 'project', kind: 'file' },
  { name: join('.claude', 'rules'), source: 'project-rules', layer: 'project', kind: 'rules' },
  { name: 'AGENTS.local.md', source: 'project-agents-local', layer: 'local', kind: 'file' },
  { name: 'CLAUDE.local.md', source: 'project-claude-local', layer: 'local', kind: 'file' },
]

const 额外目录候选: readonly { name: string; source: ProjectDocSource; kind: 'file' | 'rules' }[] = [
  { name: 'AGENTS.md', source: 'extra-agents', kind: 'file' },
  { name: 'CLAUDE.md', source: 'extra-claude', kind: 'file' },
  { name: join('.claude', 'CLAUDE.md'), source: 'extra-dot-claude', kind: 'file' },
  { name: join('.claude', 'rules'), source: 'extra-rules', kind: 'rules' },
]

/**
 * 按「由远及近」列出全部候选（不含 rules 目录里的具体文件——那要读盘）。
 *
 * 顺序：Managed → User → 祖先链逐目录 → 额外目录。
 * 同一目录内：`AGENTS.md` → `CLAUDE.md` → `.claude/CLAUDE.md` → rules → 两份 `.local.md`。
 */
export function projectDocCandidates(input: {
  cwd: string
  home?: string
  env?: Record<string, string | undefined>
  fs?: ProjectDocsFs
  platform?: DocsPlatform
  additionalDocDirs?: readonly string[]
}): ProjectDocCandidate[] {
  const fs = input.fs ?? nodeProjectDocsFs()
  const platform = input.platform ?? fs.platform() ?? detectPlatform()
  const env = input.env ?? {}
  const home = input.home ?? fs.home() ?? homedir()
  const out: ProjectDocCandidate[] = []

  if (docLayerEnabled('managed', env)) {
    const dir = managedDocsDir(platform, env)
    out.push({ path: join(dir, 'CLAUDE.md'), source: 'managed', layer: 'managed', kind: 'file' })
    out.push({ path: join(dir, '.claude', 'rules'), source: 'managed-rules', layer: 'managed', kind: 'rules' })
  }
  if (docLayerEnabled('user', env)) {
    out.push({ path: join(home, '.claude', 'CLAUDE.md'), source: 'user', layer: 'user', kind: 'file' })
    out.push({ path: join(home, '.claude', 'rules'), source: 'user-rules', layer: 'user', kind: 'rules' })
  }
  if (docLayerEnabled('project', env) || docLayerEnabled('local', env)) {
    const wt = nestedWorktree(input.cwd, fs)
    const within = (p: string, d: string): boolean => samePath(p, d, fs) || isUnder(p, d, fs)
    for (const dir of ancestorDirs(input.cwd, fs)) {
      // 嵌套 worktree：主仓那份**入库**规范不再读（worktree 有自己的检出）；`.local.md` 仍读
      const skipProject = wt !== undefined && within(dir, wt.canonical) && !within(dir, wt.worktree)
      for (const c of 逐目录候选) {
        // `.local.md` 归 local 档；团队文件归 project 档
        if (!docLayerEnabled(c.layer, env)) continue
        if (skipProject && c.layer === 'project') continue
        out.push({ path: join(dir, c.name), source: c.source, layer: c.layer, kind: c.kind })
      }
    }
  }
  for (const dir of input.additionalDocDirs ?? []) {
    for (const c of 额外目录候选) out.push({ path: join(dir, c.name), source: c.source, layer: 'extra', kind: c.kind })
  }
  return out
}

/** 一行里去掉行内代码与非围栏文本之外的 `@` 引用（markdown 叶子文本口径，够用且可测）。 */
export function extractIncludeTokens(text: string): string[] {
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  const out: string[] = []
  let inFence = false
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    // 去掉行内代码（`...`）后再找 @
    const leaf = line.replace(/`[^`]*`/g, ' ')
    for (const m of leaf.matchAll(/(^|[\s([{])@([^\s]+)/g)) {
      const raw = m[2]!.replace(/[.,;:!?)\]}>"']+$/, '')
      if (raw !== '') out.push(raw)
    }
  }
  return out
}

function hasAllowedExtension(path: string): boolean {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return false
  return TEXT_FILE_EXTENSIONS.has(path.slice(dot).toLowerCase())
}

/** `@include` 的解析：`@./x` / `@~/x` / `@/x` / `@x`（无前缀视作相对，与上游一致）。 */
function resolveIncludePath(token: string, includingFile: string, home: string): string | null {
  if (!hasAllowedExtension(token)) return null
  if (token.startsWith('~/')) return join(home, token.slice(2))
  if (token.startsWith('/')) return token
  const rel = token.startsWith('./') ? token.slice(2) : token
  return resolve(dirname(includingFile), rel)
}

/** 工作区根：向上找第一个含 `.git` 的目录；找不到就用 cwd（非 git 场景）。 */
export function detectWorkspaceRoot(cwd: string, fs: ProjectDocsFs): string {
  let cur = resolve(cwd)
  const root = fs.root()
  for (let i = 0; i < 64; i++) {
    if (fs.exists(join(cur, '.git'))) return cur
    if (cur === root) break
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return resolve(cwd)
}

function workspaceContains(workspaceRoot: string, path: string, fs: ProjectDocsFs): boolean {
  const a = `${resolve(workspaceRoot)}${sep}`
  const b = `${resolve(path)}`
  return fs.platform() === 'windows' ? b.toLowerCase().startsWith(a.toLowerCase()) : b.startsWith(a)
}

/** 路径是否在目录之下（不含目录自身）。 */
function isUnder(path: string, dir: string, fs: ProjectDocsFs): boolean {
  const a = `${resolve(dir)}${sep}`
  const b = `${resolve(path)}`
  return fs.platform() === 'windows' ? b.toLowerCase().startsWith(a.toLowerCase()) : b.startsWith(a)
}

/**
 * 嵌套 worktree 判定（对齐上游 issue 29599）：worktree 检出目录里的 `.git` 是**文件**，
 * 内容指向主仓的 `.git/worktrees/<name>`。此时从 worktree 向上遍历会同时经过 worktree 根与主仓根，
 * 主仓那份入库规范（Project）不该再读一遍；`.local.md` 被 gitignore、只存在于主仓，仍要读。
 */
export function nestedWorktree(cwd: string, fs: ProjectDocsFs): { worktree: string; canonical: string } | undefined {
  let repo: string | undefined
  let cur = resolve(cwd)
  const root = fs.root()
  for (let i = 0; i < 64; i++) {
    if (fs.exists(join(cur, '.git'))) { repo = cur; break }
    if (cur === root) break
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  if (repo === undefined) return undefined
  const git = join(repo, '.git')
  const st = fs.lstat(git)
  if (st === null || !st.isFile) return undefined
  const raw = fs.readFile(git)
  if (raw === null) return undefined
  const m = /gitdir:\s*(.+)/.exec(raw)
  if (m === null) return undefined
  const gitdir = resolve(repo, m[1]!.trim())
  // <main>/.git/worktrees/<name> → 主仓根是往上三层
  const canonical = dirname(dirname(dirname(gitdir)))
  if (canonical === repo) return undefined
  return { worktree: repo, canonical }
}

/**
 * 读工作区的规范文件。**没有可读的文件 ⇒ undefined**（零回归：不开这条就等于从前）。
 * 截断在**字符**上（不是字节）：与上游同口径，且报「原文多少字符」时口径一致。
 */
export function loadProjectDocs(input: ProjectDocsInput): ProjectDocs | undefined {
  const env = input.env ?? {}
  if (projectDocsDisabled(env)) return undefined
  const fs = input.fs ?? (input.read ? readOnlyFs(input.read, input.platform ?? detectPlatform()) : nodeProjectDocsFs())
  const platform = input.platform ?? fs.platform()
  const home = input.home ?? fs.home()
  const workspaceRoot = detectWorkspaceRoot(input.cwd, fs)
  const excludes = input.excludes ?? []
  const includeExternal = input.includeExternal === true
  const maxTotal = input.maxTotalChars ?? docsTotalBudget(env)

  const report: ProjectDocsReport = {
    layers: { managed: 0, user: 0, project: 0, local: 0, extra: 0 },
    excluded: [], omitted: [], unreadable: [], truncated: [], totalChars: 0,
  }
  const docs: ProjectDoc[] = []
  const seen = new Set<string>()
  const visitedRuleDirs = new Set<string>()

  const readFile = (path: string): string | null => {
    try {
      return fs.readFile(path)
    } catch {
      return null
    }
  }

  const processFile = (file: string, source: ProjectDocSource, layer: ProjectDocLayer, depth: number, parent?: string): void => {
    if (depth >= MAX_INCLUDE_DEPTH) return
    const norm = normalizeDocPath(file, fs)
    if (seen.has(norm)) return
    if (layer !== 'managed' && matchesExcludes(file, excludes, fs, input.cwd)) {
      // 只把**真实存在**的被排除项记进报告（候选路径天然包含不存在的祖先目录）
      if (fs.lstat(file) !== null) report.excluded.push(file)
      return
    }
    const raw = readFile(file)
    if (raw === null) {
      // 读不到：lstat 说有它 ⇒ 不可读；否则就是不存在（静默跳过）
      if (fs.lstat(file) !== null) report.unreadable.push(file)
      return
    }
    seen.add(norm)
    const real = fs.realpath(file)
    if (real !== null) seen.add(normalizeDocPath(real, fs))
    if (raw.trim() === '') return
    const chars = raw.length
    const truncated = chars > MAX_PROJECT_DOC_CHARS
    docs.push({
      path: file,
      source,
      content: truncated ? raw.slice(0, MAX_PROJECT_DOC_CHARS) : raw,
      chars,
      truncated,
      layer,
      ...(parent !== undefined ? { parent } : {}),
    })
    report.layers[layer] += 1
    if (truncated) report.truncated.push({ path: file, chars })

    for (const token of extractIncludeTokens(raw)) {
      const target = resolveIncludePath(token, file, home)
      if (target === null) continue
      // 外部包含：工作区之外的文件只认显式授权（项目级设置不得自授权，见 spec 决策 4）
      if (!includeExternal && !workspaceContains(workspaceRoot, target, fs)) continue
      processFile(target, source, layer, depth + 1, file)
    }
  }

  const processRulesDir = (dir: string, source: ProjectDocSource, layer: ProjectDocLayer, depth: number): void => {
    if (depth > MAX_RULES_DEPTH) return
    const norm = normalizeDocPath(dir, fs)
    if (visitedRuleDirs.has(norm)) return
    visitedRuleDirs.add(norm)
    const entries = fs.readdir(dir)
    if (entries === null) return
    const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of sorted) {
      const child = join(dir, entry.name)
      // 软链接：按真实目标判类型（防「看起来是文件、实际是目录」与成环）
      const info = entry.isSymlink ? fs.lstat(child) : entry
      if (info === null) continue
      if (info.isDirectory) {
        processRulesDir(child, source, layer, depth + 1)
      } else if (info.isFile && entry.name.toLowerCase().endsWith('.md')) {
        processFile(child, source, layer, 0)
      }
    }
  }

  for (const cand of projectDocCandidates({
    cwd: input.cwd, home, env, fs, platform,
    ...(input.additionalDocDirs !== undefined ? { additionalDocDirs: input.additionalDocDirs } : {}),
  })) {
    if (cand.kind === 'rules') processRulesDir(cand.path, cand.source, cand.layer, 0)
    else processFile(cand.path, cand.source, cand.layer, 0)
  }

  // 总预算：**按加载顺序从前往后**整份省略（先省最不具体的层）；Managed 永不省略。
  let total = docs.reduce((sum, d) => sum + d.content.length, 0)
  while (total > maxTotal) {
    const idx = docs.findIndex((d) => d.layer !== 'managed')
    if (idx < 0) break
    const [removed] = docs.splice(idx, 1)
    if (removed === undefined) break
    report.omitted.push(removed.path)
    report.layers[removed.layer ?? 'project'] -= 1
    total -= removed.content.length
  }
  report.totalChars = total

  // 零回归：一个都没读到、也没有任何账可记 ⇒ undefined。
  // 但「读到了却全被预算省略/排除」必须把报告交出去，否则「为什么没注入」无从观测。
  const 有账 = report.excluded.length > 0 || report.omitted.length > 0 || report.unreadable.length > 0
  return docs.length > 0 || 有账 ? { docs, report } : undefined
}

export { nodeProjectDocsFs, normalizeDocPath, matchesExcludes, detectPlatform }
export type { ProjectDocsFs, DocsPlatform }
