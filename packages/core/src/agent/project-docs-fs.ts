/**
 * 项目规范的**文件系统 seam**（`spec/project-docs.md` 决策 14）。
 *
 * 为什么单列：四级加载要做的事全部是文件系统操作——祖先链遍历、rules 目录递归、软链接判定、
 * worktree 识别、根目录排除、Windows 大小写归一。把这些直接写进加载器，测试就得碰真盘，
 * 而「不碰真盘」是这个模块判据能覆盖边界（环、权限、软链接）的前提。
 *
 * 缺省实现走 `node:fs`；注入式实现用于测试与宿主替换。
 */
import { existsSync, readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs'
import { homedir, platform as osPlatform } from 'node:os'
import { dirname, parse, resolve, sep } from 'node:path'

export type DocsPlatform = 'macos' | 'windows' | 'linux'

export interface DirEntryInfo {
  name: string
  isDirectory: boolean
  isFile: boolean
  isSymlink: boolean
}

export interface ProjectDocsFs {
  platform(): DocsPlatform
  /** 路径根（`/` 或 `C:\`）。祖先链遍历到它为止，且**不含它本身**。 */
  root(): string
  home(): string
  readFile(path: string): string | null
  readdir(path: string): DirEntryInfo[] | null
  lstat(path: string): DirEntryInfo | null
  realpath(path: string): string | null
  exists(path: string): boolean
  /** 文件字节数（不存在/读不了 ⇒ null）。用于**读之前**挡住病态大文件。 */
  statSize(path: string): number | null
}

/** 平台识别（测试可覆盖；缺省按宿主）。 */
export function detectPlatform(): DocsPlatform {
  const p = osPlatform()
  if (p === 'darwin') return 'macos'
  if (p === 'win32') return 'windows'
  return 'linux'
}

/** 缺省实现：直接读宿主文件系统。读失败一律当「没有」（一份规范读不了不该让会话起不来）。 */
export function nodeProjectDocsFs(): ProjectDocsFs {
  return {
    platform: detectPlatform,
    root: () => parse(process.cwd()).root,
    home: () => homedir(),
    readFile: (path) => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return null
      }
    },
    readdir: (path) => {
      try {
        return readdirSync(path, { withFileTypes: true }).map((e) => ({
          name: e.name,
          isDirectory: e.isDirectory(),
          isFile: e.isFile(),
          isSymlink: e.isSymbolicLink(),
        }))
      } catch {
        return null
      }
    },
    lstat: (path) => {
      try {
        const st = lstatSync(path)
        return { name: '', isDirectory: st.isDirectory(), isFile: st.isFile(), isSymlink: st.isSymbolicLink() }
      } catch {
        return null
      }
    },
    realpath: (path) => {
      try {
        return realpathSync(path)
      } catch {
        return null
      }
    },
    exists: (path) => existsSync(path),
    statSize: (path) => {
      try {
        return lstatSync(path).size
      } catch {
        return null
      }
    },
  }
}

/**
 * 路径归一口径（查重与模式匹配共用，**只此一份**）：
 * 能 realpath 就 realpath，取不到（文件不存在）退回 resolve；Windows 再按大小写不敏感折平。
 */
export function normalizeDocPath(path: string, fs: ProjectDocsFs): string {
  const real = fs.realpath(path)
  const base = real ?? resolve(path)
  const unified = base.split(sep).join('/')
  return fs.platform() === 'windows' ? unified.toLowerCase() : unified
}

/** 目录的父目录；到达根时返回自身（调用方据此停）。 */
export function parentDir(dir: string): string {
  const parent = dirname(dir)
  return parent === dir ? dir : parent
}

/**
 * 文件系统祖先链：`[根之下最远, …, cwd]`，**不含根自身**。
 * 与 claudecode 的 `while (currentDir !== parse(currentDir).root)` 同口径。
 */
export function ancestorDirs(cwd: string, fs: ProjectDocsFs): string[] {
  const root = fs.root()
  const out: string[] = []
  let cur = resolve(cwd)
  // 防御：cwd 在根之外（Windows 跨盘）时也不死循环
  for (let guard = 0; guard < 1024; guard++) {
    if (samePath(cur, root, fs)) break
    out.push(cur)
    const parent = parentDir(cur)
    if (samePath(parent, cur, fs)) break
    cur = parent
  }
  return out.reverse()
}

/** 同一路径判定（Windows 大小写不敏感）。 */
export function samePath(a: string, b: string, fs: ProjectDocsFs): boolean {
  const x = resolve(a)
  const y = resolve(b)
  return fs.platform() === 'windows' ? x.toLowerCase() === y.toLowerCase() : x === y
}

/**
 * 最小 glob 匹配（`**` / `*` / `?`），`dot: true` —— `*` 也匹配以点开头的段。
 *
 * 为什么不用 picomatch：本包的运行时依赖只有 cordis / esbuild / zod；为一条排除模式引第三个
 * glob 库不划算。语义刻意收窄（不支持花括号、字符类、扩展 glob），并在 spec 里写明。
 * 相对模式以 cwd 为锚；绝对模式按原样匹配。
 */
/** glob 主体 → 正则源码（`globToRegExp` 与相对匹配共用一份，防「两套 glob 语义」）。 */
function compileGlob(full: string): string {
  let re = ''
  for (let i = 0; i < full.length; i++) {
    const ch = full[i]!
    if (ch === '*') {
      if (full[i + 1] === '*') {
        // `**` 吃任意层；吞掉紧随的 `/` 时也允许零层
        i += 1
        if (full[i + 1] === '/') {
          i += 1
          re += '(?:.*/)?'
        } else {
          re += '.*'
        }
      } else {
        re += '[^/]*'
      }
      continue
    }
    if (ch === '?') {
      re += '[^/]'
      continue
    }
    re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return re
}

/** 病态模式护栏：超长或非法正则一律「永不命中」，不让一条设置/规则把整个加载弄崩。 */
const 永不命中 = /^(?!)$/
const MAX_GLOB_CHARS = 512

export function globToRegExp(pattern: string, anchor: string): RegExp {
  const p = pattern.replaceAll('\\', '/')
  if (p.length > MAX_GLOB_CHARS) return 永不命中
  const absolute = p.startsWith('/')
  const full = absolute ? p : `${anchor.replaceAll('\\', '/')}/${p.replace(/^\.\//, '')}`
  try {
    return new RegExp(`^${compileGlob(full)}$`)
  } catch {
    return 永不命中
  }
}

/** **相对** glob（条件规则的 `paths` 用）：匹配的是「相对基准目录的路径」。 */
export function relativeGlobToRegExp(pattern: string): RegExp {
  const p = pattern.replaceAll('\\', '/').replace(/^\.\//, '')
  if (p.length > MAX_GLOB_CHARS) return 永不命中
  try {
    return new RegExp(`^${compileGlob(p)}$`)
  } catch {
    return 永不命中
  }
}

/**
 * 任一模式命中即排除。
 *
 * **锚点 = 工作区根**（`anchor` 由调用方传 git toplevel；非 git 时是 cwd）。两种写法都认：
 * - **绝对模式**：与绝对路径匹配（上游 claudecode 的口径：`claudeMdExcludes` 的说明原话是
 *   「Patterns are matched against absolute file paths using picomatch」，示例：`**` 前缀加 `code/CLAUDE.md`）；
 * - **相对模式**（含 `**` 前缀的写法）：先与**工作区相对路径**匹配，再退回绝对路径匹配。
 *   退回那一步是为了保持上游 `**` 前缀模式的全局语义——只按 cwd 锚会让祖先链上的仓根规范排除不掉
 *   （对抗测试指出的静默欠排除）。
 *
 * 路径与模式两端都尝试 realpath 展开（macOS `/private/tmp`、`/var → /private/var`）。
 * 软链接策略与参考实现一致：判界看真实路径（RuoCun 的 `commonpath + realpath`；
 * ZCode/codex 更严——直接跳过/拒绝软链接）。
 */
export function matchesExcludes(
  path: string,
  patterns: readonly string[],
  fs: ProjectDocsFs,
  anchor: string,
): boolean {
  if (patterns.length === 0) return false
  const posix = (p: string): string => p.split(sep).join('/')
  const abs = new Set<string>([posix(resolve(path))])
  const real = fs.realpath(path)
  if (real !== null) abs.add(posix(real))
  const root = posix(resolve(anchor))
  const rel = posix(resolve(path)).startsWith(`${root}/`) ? posix(resolve(path)).slice(root.length + 1) : undefined
  for (const pattern of patterns) {
    const expanded = new Set<string>([pattern])
    // 绝对模式：把静态前缀（第一个通配符之前）realpath 一遍再拼回通配部分
    if (pattern.startsWith('/') && !/[*?]/.test(pattern)) {
      const realPattern = fs.realpath(pattern)
      if (realPattern !== null) expanded.add(posix(realPattern))
    }
    for (const p of expanded) {
      const absolute = p.startsWith('/')
      if (absolute) {
        const re = globToRegExp(p, anchor)
        for (const c of abs) if (re.test(c)) return true
        continue
      }
      // 相对模式：工作区相对路径优先，再退回绝对路径（保住上游 `**/x` 的全局语义）
      const relRe = relativeGlobToRegExp(p)
      if (rel !== undefined && relRe.test(rel)) return true
      const re = globToRegExp(p, anchor)
      for (const c of abs) if (re.test(c)) return true
    }
  }
  return false
}
