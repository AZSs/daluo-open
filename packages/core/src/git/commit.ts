/**
 * **按路径提交**（`D-24` 第十四刀，Commit changes 的服务端原语）。
 *
 * 产品口径（2026-11-28 用户选）：只提交**本轮改过的文件**，不 `git add -A`；
 * 提交信息由用户填；**不 push**。所以原语只做两件可审计的事：
 *
 * 1. `git add -A -- <paths...>`——`-A` 只对**显式列出的路径**生效（删除也能入索引），
 *    不碰路径之外的东西；argv 直传、不过 shell（路径是调用方可控的，shell 就是注入面）；
 * 2. `git commit -m <message>`——信息原样作为一个 argv，不做模板拼接。
 *
 * 路径门复用 `safeGitPath`（非空、非绝对、无 `..` 段、无 NUL）；空信息/空路径直接拒。
 * 失败分类 `code` 给路由定状态码：`bad-message`/`bad-path` → 400，`nothing` → 409，`failed` → 500。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { safeGitPath } from './facts.ts'
import { gitSpawnEnv } from './spawn-env.ts'

const execFileAsync = promisify(execFile)

/** 提交可能要跑仓库的 pre-commit hook（本仓的 hook 是整套 check，分钟级）。 */
export const GIT_COMMIT_TIMEOUT_MS = 300_000
/** 提交信息上限（与既有输入面同一档：超长多半是误粘，不该写进 commit）。 */
export const GIT_COMMIT_MESSAGE_MAX = 2_000

export type GitCommitCode = 'bad-message' | 'bad-path' | 'nothing' | 'failed'

export interface GitCommitResult {
  readonly ok: boolean
  /** 成功时的短 hash（`rev-parse --short HEAD`）。 */
  readonly commit?: string
  readonly code?: GitCommitCode
  readonly error?: string
}

async function 跑(
  dir: string,
  args: readonly string[],
  timeoutMs = GIT_COMMIT_TIMEOUT_MS,
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  try {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd: dir,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: gitSpawnEnv({ GIT_TERMINAL_PROMPT: '0' }),
    })
    return { ok: true, stdout: String(stdout) }
  } catch (error) {
    const err = error as { killed?: boolean; stdout?: string; stderr?: string; message?: string }
    if (err.killed === true) return { ok: false, error: `git ${args[0] ?? ''} 超时（${String(timeoutMs)}ms）` }
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : ''
    const stdout = typeof err.stdout === 'string' ? err.stdout.trim() : ''
    const 详情 = [stderr, stdout].filter((x) => x !== '').join('\n')
    return { ok: false, error: 详情 !== '' ? 详情 : (err.message ?? 'git 失败') }
  }
}

/**
 * 提交显式列出的路径。**不 push**、不碰路径外的东西。
 *
 * @param paths 工作区**相对**路径（调用方保证是本轮改动；这里再过一遍路径门）
 * @param message 提交信息（必填；原样作为 `-m` 的 argv）
 */
export async function commitGitPaths(
  dir: string,
  paths: readonly string[],
  message: string,
): Promise<GitCommitResult> {
  const 信息 = message.trim()
  if (信息 === '') return { ok: false, code: 'bad-message', error: '提交信息不能为空' }
  if (信息.length > GIT_COMMIT_MESSAGE_MAX) {
    return { ok: false, code: 'bad-message', error: `提交信息超过 ${String(GIT_COMMIT_MESSAGE_MAX)} 字` }
  }
  if (信息.includes('\0')) return { ok: false, code: 'bad-message', error: '提交信息含非法字符' }

  const 路径 = [...new Set(paths.map((p) => p.trim()).filter((p) => p !== ''))]
  if (路径.length === 0) return { ok: false, code: 'bad-path', error: '没有要提交的文件' }
  for (const p of 路径) {
    if (!safeGitPath(p)) return { ok: false, code: 'bad-path', error: `路径不合法：${p}` }
  }

  // 只对显式路径 `-A`（删除/重命名也能入索引）；不写 `git add -A` 全量。
  const add = await 跑(dir, ['add', '-A', '--', ...路径])
  if (!add.ok) return { ok: false, code: 'failed', error: add.error }

  const commit = await 跑(dir, ['commit', '-m', 信息])
  if (!commit.ok) {
    if (/nothing to commit|no changes added|nothing added to commit/i.test(commit.error)) {
      return { ok: false, code: 'nothing', error: '这些文件没有可提交的改动（可能已经提交过）' }
    }
    return { ok: false, code: 'failed', error: commit.error }
  }
  const head = await 跑(dir, ['rev-parse', '--short', 'HEAD'], 8_000)
  return { ok: true, ...(head.ok ? { commit: head.stdout.trim() } : {}) }
}
