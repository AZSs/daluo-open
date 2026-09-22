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
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { worktreesDirOf } from '../session/project-paths.ts'

const execFileAsync = promisify(execFile)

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
}

/** 跑一次 git（**永不抛**；ENOENT 单独认出来，它是「没装 git」而不是「命令失败」）。 */
async function git(cwd: string, args: readonly string[]): Promise<GitRun> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], { cwd, maxBuffer: 8 * 1024 * 1024 })
    return { ok: true, stdout, stderr, missing: false }
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; code?: string | number; message?: string }
    const missing = e.code === 'ENOENT'
    return {
      ok: false,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? (missing ? 'git 不在 PATH 上' : (e.message ?? String(error))),
      missing,
    }
  }
}

const fail = (code: WorktreeErrorCode, message: string): WorktreeFailure => ({ ok: false, code, message })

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
async function preflight(cwd: string, name: string): Promise<WorktreeFailure | undefined> {
  const bad = invalidNameReason(name)
  if (bad !== undefined) return fail('invalid-name', `worktree 名字非法（${name || '空'}）：${bad}`)
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok) {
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

async function registeredPaths(cwd: string): Promise<Set<string>> {
  const out = await git(cwd, ['worktree', 'list', '--porcelain'])
  const paths = new Set<string>()
  if (!out.ok) return paths
  for (const line of out.stdout.split('\n')) {
    if (line.startsWith('worktree ')) paths.add(canonical(line.slice('worktree '.length).trim()))
  }
  return paths
}

async function headOf(path: string): Promise<string> {
  const out = await git(path, ['rev-parse', 'HEAD'])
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
}): Promise<WorktreeResult<{ worktree: WorktreeInfo }>> {
  const pre = await preflight(input.cwd, input.name)
  if (pre !== undefined) return pre

  const target = join(worktreesDirOf(input.cwd), input.name)
  // 先自己判冲突（比解析 git 的 fatal 稳）：目录已存在，或已经注册过
  if (existsSync(target) || (await registeredPaths(input.cwd)).has(canonical(target))) {
    return fail('name-conflict', `worktree「${input.name}」已存在（${target}）——换个名字，或先 \`remove ${input.name}\``)
  }

  const base = input.ref ?? 'HEAD'
  // ref 先校验：把「ref 打错」与「git 本身出错」分开（否则用户看到的是同一条 git-failed）
  if (input.ref !== undefined) {
    const verify = await git(input.cwd, ['rev-parse', '--verify', '--quiet', `${input.ref}^{commit}`])
    if (!verify.ok) return fail('ref-not-found', `基线 ref「${input.ref}」不存在（用完整 commit hash / 分支名 / tag）`)
  }

  mkdirSync(worktreesDirOf(input.cwd), { recursive: true })
  const added = await git(input.cwd, ['worktree', 'add', '--detach', target, base])
  if (!added.ok) {
    return fail('git-failed', `创建 worktree 失败（基线 ${base}）：${added.stderr.trim() || added.stdout.trim()}`)
  }
  return { ok: true, worktree: { name: input.name, path: target, head: await headOf(target) } }
}

/** 列出**daluo 管理**的 worktree（`<cwd>/.daluo/worktrees/` 下的那些；主仓不在列表里）。 */
export async function listWorktrees(input: { cwd: string }): Promise<WorktreeResult<{ worktrees: WorktreeInfo[] }>> {
  const inside = await git(input.cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok) {
    if (inside.missing) return fail('git-missing', '没找到 git（worktree 隔离需要 git 在 PATH 上）')
    return fail('not-a-git-repo', `${input.cwd} 不是 git 仓库（worktree 隔离需要 git）`)
  }
  const root = canonical(worktreesDirOf(input.cwd))
  const out = await git(input.cwd, ['worktree', 'list', '--porcelain'])
  if (!out.ok) return fail('git-failed', `列出 worktree 失败：${out.stderr.trim()}`)

  const worktrees: WorktreeInfo[] = []
  let path: string | undefined
  let head = ''
  const flush = (): void => {
    if (path === undefined) return
    const here = canonical(path)
    if (here === root || here.startsWith(root + '/')) {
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
export async function removeWorktree(input: {
  cwd: string
  name: string
  force?: boolean
}): Promise<WorktreeResult<{ removed: string }>> {
  const pre = await preflight(input.cwd, input.name)
  if (pre !== undefined) return pre
  const target = join(worktreesDirOf(input.cwd), input.name)
  if (!existsSync(target) || !(await registeredPaths(input.cwd)).has(canonical(target))) {
    return fail('worktree-not-found', `没有名为「${input.name}」的 worktree（用 \`ls\` 看一眼现有清单）`)
  }

  if (input.force !== true) {
    const dirty = await git(target, ['status', '--porcelain'])
    if (!dirty.ok) return fail('git-failed', `检查改动失败：${dirty.stderr.trim()}`)
    if (dirty.stdout.trim() !== '') {
      return fail(
        'worktree-dirty',
        `worktree「${input.name}」里还有未提交的改动（没有丢任何东西）——先看一眼再决定，`
        + `确实不要了就 \`remove ${input.name} --force\``,
      )
    }
  }

  const removed = await git(input.cwd, ['worktree', 'remove', ...(input.force === true ? ['--force'] : []), target])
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
}): Promise<WorktreeResult<{ worktree: WorktreeInfo }>> {
  const pre = await preflight(input.cwd, input.name)
  if (pre !== undefined) return pre
  const target = join(worktreesDirOf(input.cwd), input.name)
  if (!existsSync(target) || !(await registeredPaths(input.cwd)).has(canonical(target))) {
    return fail('worktree-not-found', `没有名为「${input.name}」的 worktree（用 \`ls\` 看一眼现有清单）`)
  }
  if (input.ref !== undefined) {
    const verify = await git(target, ['rev-parse', '--verify', '--quiet', `${input.ref}^{commit}`])
    if (!verify.ok) return fail('ref-not-found', `基线 ref「${input.ref}」不存在（用完整 commit hash / 分支名 / tag）`)
  }

  const hard = await git(target, ['reset', '--hard', input.ref ?? 'HEAD'])
  if (!hard.ok) return fail('git-failed', `reset 失败：${hard.stderr.trim() || hard.stdout.trim()}`)
  const clean = await git(target, ['clean', '-fd'])
  if (!clean.ok) return fail('git-failed', `清理未跟踪文件失败：${clean.stderr.trim() || clean.stdout.trim()}`)
  return { ok: true, worktree: { name: input.name, path: target, head: await headOf(target) } }
}
