/**
 * 跨 worktree / 跨项目的会话寻址（`TODO.md` 的 `G3-20`，`spec/workspace-worktree.md` 演进节）。
 *
 * 问题：会话日志**绑工作目录**（`cwd/.daluo/sessions`，`project-paths.ts`）。而用 `git worktree`
 * 并行干活时，同一个仓库有**多个检出** —— 在主检出里聊过的会话，到了 worktree 里 `--resume`
 * 就找不到，用户得自己 `cd` 回去（或猜路径）。本模块让「会话名」在同仓的检出之间**直接可续**。
 *
 * 三条纪律：
 * ① **本地优先**：当前目录里真有这个会话，行为**逐字不变**（不因为「别处也有」而改变指向）；
 * ② **只找同名文件，不猜内容**：寻址口径与 `resolveResumeTarget` 完全一致（basename）；
 * ③ **找不到就什么都不做**：返回原来的候选路径，让调用方沿用既有的「文件不存在 → fail loud」——
 *    这里**不**替它决定「要不要宽容」。
 *
 * 边界（如实记）：`git` 不可用 / 不是 git 仓库 ⇒ 同仓那步自然为空（不报错）；
 * 明确给了路径（绝对路径或含分隔符）⇒ **原样返回**，不做任何跨目录猜测。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

import { sessionsDirOf } from '@daluo/core'
import { foldWorkspaceRegistry, globalWorkspaceRegistryFile, WorkspaceLog } from '@daluo/core/internal'

import { resolveResumeTarget } from './args.ts'

const runGit = promisify(execFile)

export interface ResumeResolution {
  /** 最终要用的会话文件路径。 */
  file: string
  /** 给用户看的一句话（跨目录找到了才有一颗）——由调用方写 stderr，不混进 stdout。 */
  note?: string
}

/** 同仓的**其它** worktree 根（`git worktree list --porcelain`；非 git / 无 git ⇒ `[]`，不抛）。 */
export async function sameRepoWorktrees(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await runGit('git', ['-C', cwd, 'worktree', 'list', '--porcelain'], { timeout: 5_000 })
    return stdout
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice('worktree '.length).trim())
      .filter((p) => p !== '' && p !== cwd)
  } catch {
    return [] // 不是 git 仓库 / 没装 git ⇒ 这一步不适用（不是错误）
  }
}

/** 全局工作区注册表里的项目根（读不出 ⇒ `[]`）。**墓碑不进**（只认活跃工作区）。 */
export async function registeredProjectRoots(): Promise<string[]> {
  try {
    const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(undefined, { create: false }))
    return foldWorkspaceRegistry(log.snapshot()).workspaces.map((w) => w.root)
  } catch {
    return []
  }
}

/**
 * 解析 `--resume` 的会话名：本地优先 → 同仓其它 worktree（**直接续**）→ 注册过的别的项目（给 `cd` 指路）。
 * 都没有 ⇒ 返回原来的候选（调用方照旧 fail loud）。
 */
export async function resolveResumeAcrossWorktrees(raw: string, cwd: string): Promise<ResumeResolution> {
  const explicit = isAbsolute(raw) || raw.includes('/') || raw.includes('\\')
  const base = resolveResumeTarget(raw, cwd)
  if (explicit) return { file: raw } // 用户给了路径：不做跨目录猜测
  if (existsSync(base)) return { file: base } // ① 本地优先，行为逐字不变

  // ② 同仓其它 worktree：**直接续**（主检出也在 `git worktree list` 里 ⇒「会话在主仓、你在 worktree 里」也走这条）
  for (const wt of await sameRepoWorktrees(cwd)) {
    const p = join(sessionsDirOf(wt), raw)
    if (existsSync(p)) return { file: p, note: `daluo: 会话在同一个仓库的另一个检出（${wt}）——已直接续` }
  }

  // ③ 注册过的别的项目：不在同仓，**给可复制的 cd 指路**（而不是让人自己猜）
  for (const root of await registeredProjectRoots()) {
    if (root === cwd) continue
    if (existsSync(join(sessionsDirOf(root), raw))) {
      return {
        file: base,
        note: `daluo: 这个会话在另一个项目里：${root}\n  cd '${root}' && daluo chat --resume ${raw}`,
      }
    }
  }

  return { file: base } // ④ 谁都不知道 ⇒ 交给调用方的 fail loud
}
