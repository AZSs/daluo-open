/**
 * 仓库托管方探测（`spec/skill-hooks.md` 的 `SkillFacts.repoHost`）。
 *
 * **只读本地 `.git`，不联网、不调用 `gh`/`glab`**：钩子在「加载技能」时运行，让它去发网络请求
 * 或起子进程，会让一次加载变成不可预测的副作用（且单测钉不住）。
 *
 * 判定口径：
 * - 远端 URL 主机是 `github.com`（含 `www.github.com`）⇒ `github`；
 * - 其它有远端的情形一律当 `gitlab`（自建 GitLab / 内网 GitLab 无法从本地判出「是哪家的实例」，
 *   但对正文来说要的只是「用 `glab` 还是 `gh`」这一个区分）；
 * - 没有远端 / 读不到 `.git/config` ⇒ `none`（钩子必须能在缺省下给出可用段落）。
 */
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export type RepoHost = 'github' | 'gitlab' | 'none'

/** 从一段 `.git/config` 文本里取远端 URL（取第一个 `[remote ...]` 的 url）。 */
export function 远端URLOf(config: string): string | undefined {
  const m = /^\s*url\s*=\s*(.+)$/m.exec(config)
  return m?.[1]?.trim()
}

/** 从远端 URL 判托管方（纯函数；导出便于不建仓库就能钉住口径）。 */
export function 托管方OfURL(url: string | undefined): RepoHost {
  if (url === undefined || url.trim() === '') return 'none'
  const 主机 = 主机Of(url)
  if (主机 === 'github.com' || 主机 === 'www.github.com') return 'github'
  return 'gitlab'
}

function 主机Of(url: string): string {
  // scp 形态 `git@host:owner/repo.git` / ssh 形态 `ssh://git@host/o/r`
  const scp = /^[^@/\s]+@([^:/\s]+)[:/]/.exec(url)
  if (scp?.[1] !== undefined) return scp[1].toLowerCase()
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** 找仓库根的 `.git`（工作树里 `.git` 可能是文件，指到 gitdir）。 */
function gitConfigPathOf(cwd: string): string | undefined {
  const git = join(cwd, '.git')
  let 目录 = git
  try {
    if (statSync(git).isFile()) {
      // `gitdir: /path/to/repo/.git/worktrees/<name>`（相对路径按 cwd 解析）
      const 文本 = readFileSync(git, 'utf8')
      const m = /^gitdir:\s*(.+)$/m.exec(文本)
      if (m?.[1] === undefined) return undefined
      const 目标 = m[1].trim()
      目录 = isAbsolute(目标) ? 目标 : resolve(cwd, 目标)
      // 工作树的 config 在 commondir 指向的仓库里
      const commondirFile = join(目录, 'commondir')
      try {
        const cd = readFileSync(commondirFile, 'utf8').trim()
        const 仓库 = isAbsolute(cd) ? cd : resolve(目录, cd)
        return join(仓库, 'config')
      } catch {
        return join(目录, 'config')
      }
    }
  } catch {
    return undefined
  }
  return join(目录, 'config')
}

/** 探测 `cwd` 所在仓库的托管方；任何失败都回落 `none`（不抛）。 */
export function 仓库托管方Of(cwd: string): RepoHost {
  const path = gitConfigPathOf(cwd)
  if (path === undefined) return 'none'
  try {
    return 托管方OfURL(远端URLOf(readFileSync(path, 'utf8')))
  } catch {
    return 'none'
  }
}

/** 给装配方用的 facts（agentTool 由调用方按本 run 的工具面给）。 */
export function 技能事实Of(cwd: string, agentTool: boolean): { repoHost: RepoHost; agentTool: boolean } {
  return { repoHost: 仓库托管方Of(cwd), agentTool }
}
