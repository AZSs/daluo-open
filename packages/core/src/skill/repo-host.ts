/**
 * 仓库托管方探测（`spec/skill-hooks.md` 的 `SkillFacts.repoHost`）。
 *
 * **只读本地 `.git`，不联网、不起子进程**：钩子在「加载技能」时运行，让它发网络请求或跑 `gh`/`glab`，
 * 会把一次加载变成不可预测的副作用（且单测钉不住）。
 *
 * 判定口径：
 * - `github.com` / `*.github.com` / `github.*`（GitHub Enterprise 常见形态）⇒ `github`；
 * - 主机名含 `gitlab`（含自建实例的 `gitlab.corp`）⇒ `gitlab`；
 * - 其它托管方（Bitbucket / Gitea / 自建未知）⇒ `unknown`：钩子按「不知道」降级，**不默认当 GitLab**
 *   （把 GHE/Bitbucket 误判成 glab 会让正文给出跑不通的命令）；
 * - 没有远端 / 读不到 `.git/config` ⇒ `none`。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export type RepoHost = 'github' | 'gitlab' | 'unknown' | 'none'

/** 从一段 `.git/config` 里取远端 URL：**只认 `[remote "..."]` 段**（`[submodule]` 的 url 不算）。 */
export function 远端URLOf(config: string): string | undefined {
  let 在远端段 = false
  const 远端s: { name: string; url?: string }[] = []
  for (const 行 of config.split('\n')) {
    const 段 = /^\s*\[([^\]]+)\]/.exec(行)
    if (段 !== null) {
      const 名 = 段[1]!.trim()
      const m = /^remote\s+"([^"]+)"/.exec(名)
      在远端段 = m !== null
      if (m !== null) 远端s.push({ name: m[1]! })
      continue
    }
    if (!在远端段) continue
    const url = /^\s*url\s*=\s*(.+)$/.exec(行)
    if (url !== null && 远端s.length > 0) 远端s[远端s.length - 1]!.url = url[1]!.trim()
  }
  // origin 优先（工作流约定），否则第一个有 url 的远端
  return 远端s.find((r) => r.name === 'origin' && r.url !== undefined)?.url
    ?? 远端s.find((r) => r.url !== undefined)?.url
}

/** 从远端 URL 判托管方（纯函数；导出便于不建仓库就能钉住口径）。 */
export function 托管方OfURL(url: string | undefined): RepoHost {
  if (url === undefined || url.trim() === '') return 'none'
  const 主机 = 主机Of(url)
  if (主机 === '') return 'unknown'
  if (主机 === 'github.com' || 主机.endsWith('.github.com') || 主机.startsWith('github.')) return 'github'
  if (主机.includes('gitlab')) return 'gitlab'
  return 'unknown'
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

/** 从 `cwd` **向上**找最近的 `.git`（会话工作目录可以是仓库子目录）。 */
function 找Git(cwd: string): string | undefined {
  let 当前 = resolve(cwd)
  for (;;) {
    const git = join(当前, '.git')
    if (existsSync(git)) return git
    const 父 = dirname(当前)
    if (父 === 当前) return undefined
    当前 = 父
  }
}

/** 由 `.git`（目录或工作树的文件）算出 config 路径。 */
function configPathOf(git: string): string | undefined {
  try {
    if (!statSync(git).isFile()) return join(git, 'config')
    // 工作树：`.git` 是文件，`gitdir: <repo>/.git/worktrees/<name>`
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, 'utf8'))
    if (m?.[1] === undefined) return undefined
    const 目标 = m[1].trim()
    const gitdir = isAbsolute(目标) ? 目标 : resolve(dirname(git), 目标)
    // 工作树的 config 在 commondir 指向的仓库里（通常是 `../..`）
    const commondirFile = join(gitdir, 'commondir')
    if (existsSync(commondirFile)) {
      const cd = readFileSync(commondirFile, 'utf8').trim()
      const 仓库 = isAbsolute(cd) ? cd : resolve(gitdir, cd)
      return join(仓库, 'config')
    }
    return join(gitdir, 'config')
  } catch {
    return undefined
  }
}

/** 探测 `cwd` 所在仓库的托管方；任何失败都回落 `none`（不抛）。 */
export function 仓库托管方Of(cwd: string): RepoHost {
  const git = 找Git(cwd)
  if (git === undefined) return 'none'
  const path = configPathOf(git)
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
