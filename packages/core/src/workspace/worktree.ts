/**
 * git worktree 隔离（`spec/workspace-worktree.md`；`G3-26` / `P0-13` 第一步）。
 *
 * **解决什么问题**：并行会话 / 并行委派互相覆盖文件——多家把它做成一等参数
 * （`.scratch/agent-gap-research/F-dsh-sirius.md:199` 的 sirius `src/worktree/index.ts`：
 * 六种具名错误 + `create`/`remove`/`reset`；G 篇 §3#30 的 claudecode `isolation: "worktree"`）。
 *
 * **放在哪**：`<cwd>/.daluo/worktrees/<name>`（`worktreesDirOf`）。三条理由：
 * ①`.daluo/` 已被本仓 `.gitignore` 忽略 ⇒ 父仓 `git status` 看不见它（不污染用户的工作树视图）；
 * ②policy 的 bash 作用域是 **cwd 之内**（`inspectBashEscape`），放仓外会让「在该 worktree 里跑 bash」
 * 被判成路径逃逸；③与 sessions/snapshots 同族，一处约定（`project-paths.ts`）。
 *
 * **默认 detached**：不给用户造分支（分支是命名空间的副作用，用户没要求就不该出现在 `git branch` 里）。
 * 想保工作就自己在 worktree 里 `git switch -c`。
 *
 * **永不抛**（同 `workspace/snapshot.ts` 的纪律）：全部缺陷走**具名错误码** + 人话 `message`，
 * 调用方（CLI / 工具）据此给人话 + 稳定 exit code。判据逐条盯着「**父仓不受影响**」这一性质。
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'

import { worktreesDirOf } from '../session/project-paths.ts'
import { directoryBytes } from './dir-size.ts'

const execFileAsync = promisify(execFile)

/**
 * worktree 的 git 调用超时（对外层而言它是**内层**：没有超时的内层 await **谁也约束不了**——
 * 停顿看门狗/心跳硬顶都只能干等它）。对齐同族常量：`GIT_TIMEOUT_MS = 8s`（只读事实）/
 * `SNAPSHOT_GIT_TIMEOUT_MS = 20s`（影子仓库）；worktree 操作更重（可能要检出整棵树）⇒ 60s。
 */
export const WORKTREE_GIT_TIMEOUT_MS = 60_000

/** worktree 操作的**具名错误码**（每条都有判据；`git-failed` 是兜底，不猜）。 */
export type WorktreeErrorCode =
  /** 名字不是单段安全路径（`../x`、`a/b`、空、`.` 开头）——防路径逃逸。 */
  | 'invalid-name'
  /** 没装 git（execFile ENOENT）。 */
  | 'git-missing'
  /** cwd 不是 git 仓库（或不在仓库内）。 */
  | 'not-a-git-repo'
  /** 目标目录/同名 worktree 已存在。 */
  | 'name-conflict'
  /** 基线 ref 不存在（`git rev-parse --verify` 失败）。 */
  | 'ref-not-found'
  /** 该名字没有 daluo 管理的 worktree（`remove`/`reset` 用）。 */
  | 'worktree-not-found'
  /** 还有未提交的改动 → 拒绝删除（要强删显式给 `force`）——**不静默丢工作**。 */
  | 'worktree-dirty'
  /** git 卡住超时（`gitTimeoutMs`，缺省 `WORKTREE_GIT_TIMEOUT_MS`）——**不干等**。 */
  | 'git-timeout'
  /** 其他 git 失败（带 stderr 原文）。 */
  | 'git-failed'

export interface WorktreeFailure {
  ok: false
  code: WorktreeErrorCode
  /** 人话（可行动）；`git-failed` 带上 git 的 stderr 原文，不加工。 */
  message: string
}

export interface WorktreeInfo {
  /** daluo 侧的名字（`create` 时给的那个；= worktrees 目录下的目录名）。 */
  name: string
  path: string
  /** 该 worktree 当前指向的 commit。 */
  head: string
}

export type WorktreeResult<T> = ({ ok: true } & T) | WorktreeFailure

interface GitRun {
  ok: boolean
  stdout: string
  stderr: string
  /** 'ENOENT' ⇒ 没装 git。 */
  missing: boolean
  /** 被超时杀掉（`killed`/信号退出）——与「命令失败」分开：它是**我们的**上限开的枪。 */
  timedOut: boolean
}

/**
 * 跑一次 git（**永不抛**；ENOENT 与超时各自单独认出来，不混进「命令失败」）。
 * 超时是必需的：没有超时的内层 await 谁也约束不了（见 `WORKTREE_GIT_TIMEOUT_MS`）。
 */
async function git(cwd: string, args: readonly string[], timeoutMs: number): Promise<GitRun> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 })
    return { ok: true, stdout, stderr, missing: false, timedOut: false }
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; code?: string | number; killed?: boolean; signal?: string; message?: string }
    const missing = e.code === 'ENOENT'
    // execFile 的 timeout：子进程被杀 ⇒ `killed` 置位（或带 signal）。**不是** git 报的错。
    // **只认真信号**：普通非零退出时 Node 给的是 `signal: null`（不是 undefined）——
    // 用 `!== undefined` 判会把「not a git repository」这类**正常失败**误报成超时（既有判据当场抓到）。
    const timedOut = e.killed === true || (typeof e.signal === 'string' && e.signal !== '')
    return {
      ok: false,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? (missing ? 'git 不在 PATH 上' : (e.message ?? String(error))),
      missing,
      timedOut,
    }
  }
}

const fail = (code: WorktreeErrorCode, message: string): WorktreeFailure => ({ ok: false, code, message })

/** git 超时的统一文案（`what` = 我们当时在干什么；只说人话，不甩 git 的 stderr）。 */
const 超时失败 = (what: string, ms: number): WorktreeFailure =>
  fail('git-timeout', `git 卡住超过 ${ms}ms（${what}）——已放弃等待（**不干等**）。常见原因：仓库很大、或 .git/index.lock 被别的进程占着；确认没有卡住的 git 进程后再试`)

/** 名字必须是**单段安全路径**：非空、不含 `/`、不是 `.`/`..`、不以 `.` 开头、长度 ≤ 64。 */
function invalidNameReason(name: string): string | undefined {
  if (name.trim() === '') return '名字为空'
  if (name !== name.trim()) return '名字首尾有空白'
  if (name.includes('/') || name.includes('\\')) return '名字里不能有路径分隔符'
  if (name === '.' || name === '..') return '名字不能是 `.` 或 `..`'
  if (name.startsWith('.')) return '名字不能以 `.` 开头（避免与隐藏文件混在一起）'
  if (name.length > 64) return '名字太长（上限 64 字符）'
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return '名字只能用字母/数字/点/下划线/连字符'
  return undefined
}

/** 前置门：名字 + 「是 git 仓库」。返回 undefined = 过。 */
async function preflight(cwd: string, name: string, timeoutMs: number): Promise<WorktreeFailure | undefined> {
  const bad = invalidNameReason(name)
  if (bad !== undefined) return fail('invalid-name', `worktree 名字非法（${name || '空'}）：${bad}`)
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree'], timeoutMs)
  if (!inside.ok) {
    if (inside.timedOut) return 超时失败('探测是不是 git 仓库', timeoutMs)
    if (inside.missing) return fail('git-missing', '没找到 git（worktree 隔离需要 git 在 PATH 上）')
    return fail('not-a-git-repo', `${cwd} 不是 git 仓库（worktree 隔离需要 git）`)
  }
  return undefined
}

/** 已注册的 worktree 路径集合（`git worktree list --porcelain`；读失败按空集，交由后续步骤如实报错）。 */
/**
 * 规范化路径（best-effort realpath）。
 *
 * **为什么必须**：`git worktree list` 报的是**真路径**，而调用方的 cwd 可能带符号链接——
 * macOS 上 `/var` → `/private/var`，于是 `mkdtemp(tmpdir())` 给的 `/var/folders/…` 与
 * git 报的 `/private/var/folders/…` 是同一个目录却**字符串不等** ⇒ 比对全错
 * （本仓踩过这形态：测试里三处「明明建了却说没有」）。不存在的路径逐段回退，不抛。
 */
function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(canonical(parent), basename(path))
  }
}

async function registeredPaths(cwd: string, timeoutMs: number): Promise<Set<string>> {
  const out = await git(cwd, ['worktree', 'list', '--porcelain'], timeoutMs)
  const paths = new Set<string>()
  if (!out.ok) return paths
  for (const line of out.stdout.split('\n')) {
    if (line.startsWith('worktree ')) paths.add(canonical(line.slice('worktree '.length).trim()))
  }
  return paths
}

async function headOf(path: string, timeoutMs: number): Promise<string> {
  const out = await git(path, ['rev-parse', 'HEAD'], timeoutMs)
  return out.ok ? out.stdout.trim() : ''
}

/**
 * 建一个 worktree（detached）。`ref` 缺省 = 父仓当前 HEAD。
 * 失败一律**具名**：`invalid-name` / `git-missing` / `not-a-git-repo` / `name-conflict` /
 * `ref-not-found` / `git-failed`。
 */
export async function createWorktree(input: {
  cwd: string
  name: string
  ref?: string
  /** git 调用超时（缺省 `WORKTREE_GIT_TIMEOUT_MS`；判据注入小值）。 */
  gitTimeoutMs?: number
}): Promise<WorktreeResult<{ worktree: WorktreeInfo }>> {
  const timeoutMs = input.gitTimeoutMs ?? WORKTREE_GIT_TIMEOUT_MS
  const pre = await preflight(input.cwd, input.name, timeoutMs)
  if (pre !== undefined) return pre

  const target = join(worktreesDirOf(input.cwd), input.name)
  // 先自己判冲突（比解析 git 的 fatal 稳）：目录已存在，或已经注册过
  if (existsSync(target) || (await registeredPaths(input.cwd, timeoutMs)).has(canonical(target))) {
    return fail('name-conflict', `worktree「${input.name}」已存在（${target}）——换个名字，或先 \`remove ${input.name}\``)
  }

  const base = input.ref ?? 'HEAD'
  // ref 先校验：把「ref 打错」与「git 本身出错」分开（否则用户看到的是同一条 git-failed）
  if (input.ref !== undefined) {
    const verify = await git(input.cwd, ['rev-parse', '--verify', '--quiet', `${input.ref}^{commit}`], timeoutMs)
    if (verify.timedOut) return 超时失败(`校验基线 ref「${input.ref}」`, timeoutMs)
    if (!verify.ok) return fail('ref-not-found', `基线 ref「${input.ref}」不存在（用完整 commit hash / 分支名 / tag）`)
  }

  mkdirSync(worktreesDirOf(input.cwd), { recursive: true })
  const added = await git(input.cwd, ['worktree', 'add', '--detach', target, base], timeoutMs)
  if (added.timedOut) return 超时失败('创建 worktree', timeoutMs)
  if (!added.ok) {
    return fail('git-failed', `创建 worktree 失败（基线 ${base}）：${added.stderr.trim() || added.stdout.trim()}`)
  }
  return { ok: true, worktree: { name: input.name, path: target, head: await headOf(target, timeoutMs) } }
}

/** 列出**daluo 管理**的 worktree（`<cwd>/.daluo/worktrees/` 下的那些；主仓不在列表里）。 */
export async function listWorktrees(input: {
  cwd: string
  /** git 调用超时（缺省 `WORKTREE_GIT_TIMEOUT_MS`；判据注入小值）。 */
  gitTimeoutMs?: number
}): Promise<WorktreeResult<{ worktrees: WorktreeInfo[] }>> {
  const timeoutMs = input.gitTimeoutMs ?? WORKTREE_GIT_TIMEOUT_MS
  const inside = await git(input.cwd, ['rev-parse', '--is-inside-work-tree'], timeoutMs)
  if (!inside.ok) {
    if (inside.timedOut) return 超时失败('探测是不是 git 仓库', timeoutMs)
    if (inside.missing) return fail('git-missing', '没找到 git（worktree 隔离需要 git 在 PATH 上）')
    return fail('not-a-git-repo', `${input.cwd} 不是 git 仓库（worktree 隔离需要 git）`)
  }
  const root = canonical(worktreesDirOf(input.cwd))
  const out = await git(input.cwd, ['worktree', 'list', '--porcelain'], timeoutMs)
  if (out.timedOut) return 超时失败('列出 worktree', timeoutMs)
  if (!out.ok) return fail('git-failed', `列出 worktree 失败：${out.stderr.trim()}`)

  const worktrees: WorktreeInfo[] = []
  let path: string | undefined
  let head = ''
  const flush = (): void => {
    if (path === undefined) return
    const here = canonical(path)
    // 用 `relative` 判「在不在 `.daluo/worktrees/` 下」：`git worktree list` 报的是**正斜杠**
    //（Windows 上也是 `C:/…`），而 `canonical` 给的是平台分隔符（`C:\…`）。拼 `root + '/'` 比前缀
    // 在 Windows 上恒不命中（本机实测：建了却说「还没有 worktree」）。
    const rel = relative(root, here)
    const 在根下 = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
    if (在根下) {
      // 路径口径与 `create` 一致：都按**调用方的 cwd** 拼（不是 git 报的 realpath）——
      // 否则同一份路径在 create 与 list 里长得不一样，调用方还得自己辨认同一个目录。
      worktrees.push({ name: basename(here), path: join(worktreesDirOf(input.cwd), basename(here)), head })
    }
    path = undefined
    head = ''
  }
  for (const line of out.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush()
      path = line.slice('worktree '.length).trim()
    } else if (line.startsWith('HEAD ')) {
      head = line.slice('HEAD '.length).trim()
    }
  }
  flush()
  return { ok: true, worktrees }
}

/**
 * 删一个 worktree。**有未提交改动就拒**（`worktree-dirty`）——`force` 才删，
 * 因为「并行代理改了东西还没人看」是这条功能最容易丢工作的路径。
 */
/** 隔离根的占用：一个 worktree 的**工作树目录**占多少字节。 */
export interface WorktreeDiskUsage {
  name: string
  path: string
  bytes: number
}

export interface WorktreeDiskUsageResult {
  ok: boolean
  roots: WorktreeDiskUsage[]
  /** 全部隔离根的合计（= `roots[].bytes` 之和；**不**含父仓 `.git/worktrees/` 与共享对象库）。 */
  totalBytes: number
  reason?: string
}

/**
 * **隔离根占用一览**（`G3-23` 第四件；上游「隔离根的占用一览与清理」）。
 *
 * 量的是**工作树目录本身**（`<cwd>/.daluo/worktrees/<name>`）——那才是「这个隔离根占了多少」。
 * **如实记两件不算在内的东西**：① git 的**对象库与父仓共享**（同一份对象不会因为多一个 worktree 就翻倍，
 * 硬摊到某个 worktree 头上是编数）；② 父仓里的 `.git/worktrees/<name>/`（指针与元数据，通常几 KB）。
 *
 * **永不抛**：列不出来 ⇒ `ok:false + reason`（调用方给具名退出码）；单个目录读不到 ⇒ 那一项算 0。
 */
export async function worktreeDiskUsage(input: {
  cwd: string
  gitTimeoutMs?: number
}): Promise<WorktreeDiskUsageResult> {
  const listed = await listWorktrees({
    cwd: input.cwd,
    ...(input.gitTimeoutMs !== undefined ? { gitTimeoutMs: input.gitTimeoutMs } : {}),
  })
  if (!listed.ok) return { ok: false, roots: [], totalBytes: 0, reason: listed.message }
  const roots: WorktreeDiskUsage[] = []
  for (const w of listed.worktrees) roots.push({ name: w.name, path: w.path, bytes: await directoryBytes(w.path) })
  return { ok: true, roots, totalBytes: roots.reduce((n, r) => n + r.bytes, 0) }
}

export async function removeWorktree(input: {
  cwd: string
  name: string
  force?: boolean
  /** git 调用超时（缺省 `WORKTREE_GIT_TIMEOUT_MS`；判据注入小值）。 */
  gitTimeoutMs?: number
}): Promise<WorktreeResult<{ removed: string }>> {
  const timeoutMs = input.gitTimeoutMs ?? WORKTREE_GIT_TIMEOUT_MS
  const pre = await preflight(input.cwd, input.name, timeoutMs)
  if (pre !== undefined) return pre
  const target = join(worktreesDirOf(input.cwd), input.name)
  if (!existsSync(target) || !(await registeredPaths(input.cwd, timeoutMs)).has(canonical(target))) {
    return fail('worktree-not-found', `没有名为「${input.name}」的 worktree（用 \`ls\` 看一眼现有清单）`)
  }

  if (input.force !== true) {
    const dirty = await git(target, ['status', '--porcelain'], timeoutMs)
    if (dirty.timedOut) return 超时失败('检查 worktree 有没有未提交改动', timeoutMs)
    if (!dirty.ok) return fail('git-failed', `检查改动失败：${dirty.stderr.trim()}`)
    if (dirty.stdout.trim() !== '') {
      return fail(
        'worktree-dirty',
        `worktree「${input.name}」里还有未提交的改动（没有丢任何东西）——先看一眼再决定，`
        + `确实不要了就 \`remove ${input.name} --force\``,
      )
    }
  }

  const removed = await git(input.cwd, ['worktree', 'remove', ...(input.force === true ? ['--force'] : []), target], timeoutMs)
  if (removed.timedOut) return 超时失败('删除 worktree', timeoutMs)
  if (!removed.ok) return fail('git-failed', `删除 worktree 失败：${removed.stderr.trim() || removed.stdout.trim()}`)
  return { ok: true, removed: target }
}

/**
 * 把 worktree 退回基线状态：`reset --hard <ref>`（缺省该 worktree 的 HEAD）+ `clean -fd`。
 * **只动这个 worktree**（父仓与其他 worktree 不受影响）；`clean` 不带 `-x`——被忽略的文件
 * （`node_modules` 之类）**留着**，重装一遍的代价远大于「干净」的收益。
 */
export async function resetWorktree(input: {
  cwd: string
  name: string
  ref?: string
  /** git 调用超时（缺省 `WORKTREE_GIT_TIMEOUT_MS`；判据注入小值）。 */
  gitTimeoutMs?: number
}): Promise<WorktreeResult<{ worktree: WorktreeInfo }>> {
  const timeoutMs = input.gitTimeoutMs ?? WORKTREE_GIT_TIMEOUT_MS
  const pre = await preflight(input.cwd, input.name, timeoutMs)
  if (pre !== undefined) return pre
  const target = join(worktreesDirOf(input.cwd), input.name)
  if (!existsSync(target) || !(await registeredPaths(input.cwd, timeoutMs)).has(canonical(target))) {
    return fail('worktree-not-found', `没有名为「${input.name}」的 worktree（用 \`ls\` 看一眼现有清单）`)
  }
  if (input.ref !== undefined) {
    const verify = await git(target, ['rev-parse', '--verify', '--quiet', `${input.ref}^{commit}`], timeoutMs)
    if (verify.timedOut) return 超时失败(`校验基线 ref「${input.ref}」`, timeoutMs)
    if (!verify.ok) return fail('ref-not-found', `基线 ref「${input.ref}」不存在（用完整 commit hash / 分支名 / tag）`)
  }

  const hard = await git(target, ['reset', '--hard', input.ref ?? 'HEAD'], timeoutMs)
  if (hard.timedOut) return 超时失败('reset', timeoutMs)
  if (!hard.ok) return fail('git-failed', `reset 失败：${hard.stderr.trim() || hard.stdout.trim()}`)
  const clean = await git(target, ['clean', '-fd'], timeoutMs)
  if (clean.timedOut) return 超时失败('清理未跟踪文件', timeoutMs)
  if (!clean.ok) return fail('git-failed', `清理未跟踪文件失败：${clean.stderr.trim() || clean.stdout.trim()}`)
  return { ok: true, worktree: { name: input.name, path: target, head: await headOf(target, timeoutMs) } }
}
