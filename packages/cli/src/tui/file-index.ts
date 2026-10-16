/**
 * TUI `@` 提及的**工作区文件索引**（spec/tui.md 刀10）：一次取，之后只做内存过滤。
 *
 * 为什么用 `git ls-files` 而不是自己 walk：**ignore 规则是这里唯一的难点**——
 * `node_modules`/`dist`/`.daluo` 必须排除，而「哪些该排除」的权威答案在 git 手里
 * （`.gitignore` + `.git/info/exclude` + 全局 ignore）。自己 walk 要么漏、要么重造 gitignore 解析器。
 * 非 git 仓库才回落到有界遍历（同一条排除清单）。
 *
 * **懒 + 缓存**：第一次敲 `@` 才取（TUI 启动不该为一个大仓库多等一拍），取到就缓存。
 * 上限是**如实的上限**：超了只截断并在候选列表旁说明，不假装「就是这些」。
 */
import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 索引上限：超过就截断（`git ls-files` 在超大仓库上可能给出十万级条目）。 */
export const MAX_INDEX_FILES = 20_000

/** 非 git 仓库回落遍历时的排除目录名（与 git 的缺省排除精神一致，够用即可）。 */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.daluo', '.next', 'target', 'coverage', '.venv', '__pycache__'])

export interface FileIndex {
  /** 相对工作区根的路径（`/` 分隔），已排序。 */
  files: string[]
  /** 是否**被上限截断**（如实告知用；没截断就是全部）。 */
  truncated: boolean
  /** 索引来源（`/status` 与文档都想知道「这是 git 给的还是我自己扫的」）。 */
  source: 'git' | 'walk'
}

/** `git ls-files -z` 优先（ignore 感知）；失败/非仓库则回落遍历。 */
export async function buildFileIndex(cwd: string): Promise<FileIndex> {
  const viaGit = await tryGit(cwd)
  if (viaGit) return viaGit
  const files = await walk(cwd, '', MAX_INDEX_FILES)
  return { files: files.slice(0, MAX_INDEX_FILES).sort(), truncated: files.length > MAX_INDEX_FILES, source: 'walk' }
}

async function tryGit(cwd: string): Promise<FileIndex | null> {
  try {
    // `-z`：文件名可能含空格/换行，NUL 分隔才不歧义（别用换行切）。
    const { stdout } = await execFileAsync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    })
    const all = stdout.split('\0').filter(Boolean)
    return { files: all.slice(0, MAX_INDEX_FILES).sort(), truncated: all.length > MAX_INDEX_FILES, source: 'git' }
  } catch {
    return null // 不是 git 仓库 / 没装 git / 其它：回落遍历
  }
}

/** 有界遍历（排除 `SKIP_DIRS`；只收文件，不收目录）。上限到了就停（见 `MAX_INDEX_FILES`）。 */
async function walk(root: string, rel: string, budget: number): Promise<string[]> {
  if (budget <= 0) return []
  const out: string[] = []
  let entries
  try {
    entries = await readdir(join(root, rel), { withFileTypes: true })
  } catch {
    return out // 读不动的目录（权限/竞态）就当空——索引是辅助，不该让 TUI 起不来
  }
  for (const e of entries) {
    if (out.length >= budget) break
    const child = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue
      out.push(...(await walk(root, child, budget - out.length)))
    } else if (e.isFile()) {
      out.push(child)
    }
  }
  return out
}

/** 索引缓存（**按 cwd 一份**；进程内复用——同一目录不重复 git 一次）。 */
const cache = new Map<string, Promise<FileIndex>>()

/** 取（并缓存）索引。同一 cwd 并发调用共享同一个 promise，不会重复起 git。 */
export function fileIndex(cwd: string): Promise<FileIndex> {
  const hit = cache.get(cwd)
  if (hit) return hit
  const p = buildFileIndex(cwd)
  cache.set(cwd, p)
  return p
}

/** 测试用：清缓存。 */
export function clearFileIndexCache(): void {
  cache.clear()
}
