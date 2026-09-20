/**
 * 工作区的 **git 事实**（spec/web-git.md）：分支/上游/领先落后/变更清单，以及单文件 diff。
 *
 * **只读派生**（三原则① reconcile）：这里只跑只读命令、不写任何东西，事实来自 git 自己——
 * 不落盘、不缓存、不进事件日志（会话真相仍在 JSONL，这里是**工作区**的真相）。
 *
 * **两条纪律**：
 * ① 命令一律 `execFile` 直传 argv（**不过 shell**）：路径是用户可控的，走 shell 就是一个注入面；
 * ② 一切有界：文件条数、diff 字节、整体超时。仓库可以很大（`node_modules` 进了暂存区、百万行 diff），
 *    「读不完」要**如实说**（`truncated`），不许装成看全了。
 *
 * 与 `spec/agent-runner.md` 的 `env.gitStatus` 接缝同源：那边要的是**一行文字**（进系统提示词），
 * 这边要的是**结构化事实**（给页面看）；`formatGitStatus` 就是两者之间的桥——一处算、两处用。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { gitSpawnEnv } from './spawn-env.ts'

const execFileAsync = promisify(execFile)

/** 单条变更（porcelain v1 的 XY 两个位置各自保留：`M ` 与 ` M` 是两件事）。 */
export interface GitChangedFile {
  /** 相对仓库根的路径（rename 时是**新**路径）。 */
  path: string
  /** 暂存区状态（`M`/`A`/`D`/`R`/`C`/`?`/空格）。 */
  index: string
  /** 工作区状态。 */
  worktree: string
  /** rename/copy 的**旧**路径。 */
  orig?: string
}

/** 一次读取的全部事实。 */
export interface GitFacts {
  isRepo: boolean
  /** 仓库根（isRepo 时才有）。 */
  root?: string
  /** 当前分支名；**detached 时是 `HEAD`**（用 detached 标出来，别让调用方猜）。 */
  branch?: string
  detached?: boolean
  /** 上游（`origin/main` 之类），没设就没有。 */
  upstream?: string
  ahead?: number
  behind?: number
  changed: GitChangedFile[]
  /** 变更条数超过上限被截断。 */
  truncated?: boolean
  /** 读不到的原因（git 缺失/超时/不是仓库之外的失败）——**如实报**，不吞。 */
  error?: string
}

/** 变更清单的条数上限（页面/提示词都用同一份，免得两处漂）。 */
export const GIT_MAX_FILES = 500
/** diff 的字节上限。 */
export const GIT_DIFF_MAX_BYTES = 256 * 1024
/** 单条 git 命令的超时（大仓 `git status` 也可能慢，但不能吊住请求）。 */
export const GIT_TIMEOUT_MS = 8_000

/**
 * 路径门（纯函数）：只收**仓库内相对路径**——绝对路径与 `..` 一律拒。
 * 这一层不是防 git（argv 直传没有注入面），而是防「把工作区外的文件内容读出来给页面看」。
 */
export function safeGitPath(rel: string): boolean {
  if (rel === '' || rel.includes('\0')) return false
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) return false
  return !rel.split('/').some((seg) => seg === '..')
}

/**
 * 解析 `git status --porcelain=v1 -z` 的输出（纯函数；判据拿真字节跑）。
 * -z 的形态：条目之间 `\0`，每个条目是 `XY PATH`；rename/copy 时**紧跟**一个 `\0ORIG`。
 * 把两个位置的状态分开存（`M ` 与 ` M` 不同：一个是已暂存、一个是未暂存）。
 */
export function parsePorcelainZ(raw: string): GitChangedFile[] {
  const out: GitChangedFile[] = []
  const parts = raw.split('\0')
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i]!
    if (entry.length < 4) continue // 'XY p' 最短 4 个字符
    const index = entry.slice(0, 1)
    const worktree = entry.slice(1, 2)
    const path = entry.slice(3)
    const renamed = index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C'
    if (renamed && i + 1 < parts.length) {
      i += 1
      out.push({ path, index, worktree, orig: parts[i]! })
      continue
    }
    out.push({ path, index, worktree })
  }
  return out
}

/**
 * 事实 → **一行**给系统提示词用（纯函数）。空仓库/干净树也要给出可读的一句，
 * 因为「干净」本身是模型该知道的事实（改完能自己判断有没有留下东西）。
 */
export function formatGitStatus(facts: GitFacts, maxFiles = 20): string {
  if (!facts.isRepo) return ''
  const head = [`分支 ${facts.branch ?? '(未知)'}${facts.detached === true ? '（detached）' : ''}`]
  if (typeof facts.ahead === 'number' || typeof facts.behind === 'number') {
    head.push(`领先 ${facts.ahead ?? 0} / 落后 ${facts.behind ?? 0}`)
  }
  if (facts.upstream !== undefined) head.push(`上游 ${facts.upstream}`)
  const lines = [`git：${head.join('，')}`]
  if (facts.changed.length === 0) {
    lines.push('工作区干净（没有未提交的改动）')
    return lines.join('\n')
  }
  lines.push(`未提交改动 ${facts.changed.length} 个文件${facts.truncated === true ? '（已截断，只列前若干个）' : ''}：`)
  for (const file of facts.changed.slice(0, maxFiles)) {
    lines.push(`  ${statusLabel(file)} ${file.path}${file.orig === undefined ? '' : `（原 ${file.orig}）`}`)
  }
  if (facts.changed.length > maxFiles) lines.push(`  …还有 ${facts.changed.length - maxFiles} 个`)
  return lines.join('\n')
}

/** 一个文件的**单字符摘要**给人类看：优先工作区那一侧（未暂存的改动更要紧）。 */
export function statusLabel(file: GitChangedFile): string {
  const code = file.worktree !== ' ' ? file.worktree : file.index
  if (code === '?') return '未跟踪'
  if (code === 'R') return '重命名'
  if (code === 'C') return '复制'
  if (code === 'A') return '新增'
  if (code === 'D') return '删除'
  if (code === 'M') return '已改'
  if (code === 'U' || file.index === 'U') return '冲突'
  return '变更'
}

/**
 * 跑一条 git 子命令（argv 直传；超时/失败都收成 `{ ok:false, error }`，不抛给调用方）。
 * `allowCodes`：**有的 git 子命令「有输出就算成功」但退出码非 0**——`diff --no-index` 比出差异时退 1，
 * 按「非 0 即失败」处理会把整段 diff 丢掉（探针当场抓到：未跟踪文件的 diff 是空的）。
 */
async function git(
  dir: string,
  args: string[],
  timeoutMs: number,
  allowCodes: readonly number[] = [],
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: dir,
      timeout: timeoutMs,
      maxBuffer: GIT_DIFF_MAX_BYTES * 2,
      env: gitSpawnEnv({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }),
    })
    return { ok: true, stdout: String(stdout) }
  } catch (error) {
    const err = error as { killed?: boolean; code?: number; stdout?: string; stderr?: string; message?: string }
    if (err.killed === true) return { ok: false, error: `git ${args[0]} 超时（${timeoutMs}ms）` }
    if (typeof err.code === 'number' && allowCodes.includes(err.code)) return { ok: true, stdout: String(err.stdout ?? '') }
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : ''
    return { ok: false, error: stderr !== '' ? stderr : (err.message ?? 'git 失败') }
  }
}

/**
 * 读一个目录的 git 事实。**不是仓库**不是错误（`isRepo:false`，`error` 留空）——
 * 页面据此不画 git 面，提示词不塞那一行；只有「是仓库但读不到」才填 `error`。
 */
export async function readGitFacts(dir: string, options: { timeoutMs?: number; maxFiles?: number } = {}): Promise<GitFacts> {
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS
  const maxFiles = options.maxFiles ?? GIT_MAX_FILES
  const inside = await git(dir, ['rev-parse', '--is-inside-work-tree'], timeoutMs)
  if (!inside.ok || inside.stdout.trim() !== 'true') return { isRepo: false, changed: [] }

  const facts: GitFacts = { isRepo: true, changed: [] }
  const root = await git(dir, ['rev-parse', '--show-toplevel'], timeoutMs)
  if (root.ok) facts.root = root.stdout.trim()

  const branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], timeoutMs)
  if (branch.ok) {
    const name = branch.stdout.trim()
    facts.branch = name
    if (name === 'HEAD') facts.detached = true
  }

  const upstream = await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], timeoutMs)
  if (upstream.ok && upstream.stdout.trim() !== '') {
    facts.upstream = upstream.stdout.trim()
    // ahead/behind：`--left-right --count @{upstream}...HEAD` → 「behind\tahead」
    const counts = await git(dir, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'], timeoutMs)
    if (counts.ok) {
      const [behind, ahead] = counts.stdout.trim().split(/\s+/)
      if (behind !== undefined && ahead !== undefined) {
        facts.behind = Number(behind)
        facts.ahead = Number(ahead)
      }
    }
  }

  const status = await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], timeoutMs)
  if (!status.ok) {
    facts.error = status.error
    return facts
  }
  const parsed = parsePorcelainZ(status.stdout)
  if (parsed.length > maxFiles) {
    facts.truncated = true
    facts.changed = parsed.slice(0, maxFiles)
  } else {
    facts.changed = parsed
  }
  return facts
}

/**
 * 单个文件的 unified diff（未暂存 + 已暂存两段拼起来：读者要的是「现在和 HEAD 差什么」）。
 * 二进制/超长由 git 自己的输出与我们的字节上限兜住；上限到了就 `truncated`。
 */
export async function readGitDiff(
  dir: string,
  rel: string,
  options: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<{ diff: string; truncated: boolean }> {
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? GIT_DIFF_MAX_BYTES
  if (!safeGitPath(rel)) return { diff: '', truncated: false }
  const parts: string[] = []
  for (const args of [
    ['diff', '--no-color', '--', rel],
    ['diff', '--cached', '--no-color', '--', rel],
    // 未跟踪文件不在 diff 里（git 的语义）：用 `--no-index` 对着空文件比一次，读者才有东西看
    ['ls-files', '--others', '--exclude-standard', '--', rel],
  ] as string[][]) {
    const res = await git(dir, args, timeoutMs)
    if (!res.ok) continue
    if (args[0] === 'ls-files') {
      if (res.stdout.trim() !== '') {
        // 未跟踪文件对着 /dev/null 比：**退出码 1 = 有差异 = 正是我们要的内容**（allowCodes）
        const untracked = await git(dir, ['diff', '--no-color', '--no-index', '/dev/null', rel], timeoutMs, [1])
        if (untracked.ok) parts.push(untracked.stdout)
      }
      continue
    }
    parts.push(res.stdout)
  }
  const joined = parts.filter((p) => p.trim() !== '').join('')
  if (Buffer.byteLength(joined) <= maxBytes) return { diff: joined, truncated: false }
  let cut = joined.length
  while (cut > 0 && Buffer.byteLength(joined.slice(0, cut)) > maxBytes) cut -= 1
  return { diff: joined.slice(0, cut), truncated: true }
}
