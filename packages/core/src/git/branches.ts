/**
 * 分支列表与切换（`spec/web-git.md` 的分支选择器；`/git/branches` + `/git/branch`）。
 *
 * **切分支是写操作**：与 `facts.ts` 的只读事实分开，单独一个模块（谁读、谁写一眼能分）。
 * 纪律与 `facts.ts` 同一套：
 * ① 命令一律 `execFile` 直传 argv（不过 shell，分支名不当命令）；
 * ② 分支名先回 `git rev-parse --verify refs/heads/<名>` 验真——不存在就拒，不把 `-x` 这类
 *    看起来像选项的东西交给 git 猜（argv 直传本身已无注入面，这是第二道：**只认本地分支**）；
 * ③ 超时有界；失败把 git 的 stderr 原话带出去（「切不动」要能指名道姓）。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { gitSpawnEnv } from './spawn-env.ts'

const execFileAsync = promisify(execFile)

/** 单条本地分支。 */
export interface GitBranch {
  /** 本地分支名。 */
  name: string
  /** 当前 HEAD 所在分支。 */
  current: boolean
}

/** 分支名形状（纯函数）：本地分支名不许空/控制字符/以 `-` 开头（防被当选项）。 */
export function branchNameProblem(name: unknown): string | undefined {
  if (typeof name !== 'string' || name.trim() === '') return '分支名必须是非空字符串'
  if (name.startsWith('-')) return `分支名不能以 - 开头：${name}`
  if (/[\u0000-\u001f\u007f]/u.test(name)) return '分支名不能含控制字符'
  if (name.length > 256) return '分支名过长'
  return undefined
}

interface 结果 { ok: boolean; stdout: string; error?: string }

async function git(dir: string, args: readonly string[], timeoutMs: number): Promise<结果> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, ...args], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      env: gitSpawnEnv(),
    })
    return { ok: true, stdout: String(stdout) }
  } catch (error) {
    const err = error as { killed?: boolean; stderr?: string; message?: string }
    if (err.killed === true) return { ok: false, stdout: '', error: `git ${args[0] ?? ''} 超时（${String(timeoutMs)}ms）` }
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : ''
    return { ok: false, stdout: '', error: stderr !== '' ? stderr : (err.message ?? 'git 失败') }
  }
}

/** 读本地分支列表（`git for-each-ref`；缺省按 git 自己的排序，当前分支单独标）。 */
export async function listGitBranches(
  dir: string,
  options: { timeoutMs?: number } = {},
): Promise<{ isRepo: boolean; branches: GitBranch[]; error?: string }> {
  const timeoutMs = options.timeoutMs ?? 8_000
  const inside = await git(dir, ['rev-parse', '--is-inside-work-tree'], timeoutMs)
  if (!inside.ok || inside.stdout.trim() !== 'true') return { isRepo: false, branches: [] }
  const refs = await git(
    dir,
    ['for-each-ref', '--format=%(refname:short)%09%(HEAD)', 'refs/heads/'],
    timeoutMs,
  )
  if (!refs.ok) return { isRepo: true, branches: [], error: refs.error }
  const branches: GitBranch[] = []
  for (const line of refs.stdout.split('\n')) {
    const [name, head] = line.split('\t')
    if (name === undefined || name.trim() === '') continue
    branches.push({ name: name.trim(), current: (head ?? '').trim() === '*' })
  }
  return { isRepo: true, branches }
}

/**
 * 切到一条**已存在**的本地分支。分支不存在/不是本地分支 → 拒（`ok:false` + 原因）；
 * git 拒绝（脏树冲突等）→ 把 git 原话带回。
 */
export async function checkoutGitBranch(
  dir: string,
  name: unknown,
  options: { timeoutMs?: number } = {},
): Promise<{ ok: boolean; branch?: string; error?: string }> {
  const 名问题 = branchNameProblem(name)
  if (名问题 !== undefined) return { ok: false, error: 名问题 }
  const 分支 = name as string
  const timeoutMs = options.timeoutMs ?? 8_000
  const inside = await git(dir, ['rev-parse', '--is-inside-work-tree'], timeoutMs)
  if (!inside.ok || inside.stdout.trim() !== 'true') return { ok: false, error: '不是 git 仓库' }
  // 第二道：只认本地分支（refs/heads/<名>）。`git checkout <名>` 若名不存在会去猜 remote 分支，
  // 那会把「用户点了一个不存在的分支」变成「悄悄建一个跟踪分支」——这里明确拒绝。
  const 存在 = await git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${分支}`], timeoutMs)
  if (!存在.ok || 存在.stdout.trim() === '') return { ok: false, error: `没有这个本地分支：${分支}` }
  const 切换 = await git(dir, ['checkout', 分支], timeoutMs)
  if (!切换.ok) return { ok: false, error: 切换.error ?? 'git checkout 失败' }
  return { ok: true, branch: 分支 }
}
