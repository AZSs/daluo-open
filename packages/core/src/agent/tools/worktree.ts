/**
 * `worktree` 工具（`P2` 编排类，spec/tools.md 演进「编排类工具面」）：并行隔离的工作树。
 *
 * 缺口（研究结论）：本仓有 `daluo worktree` CLI，但**模型面没有这个能力**——长任务/多会话并行时，
 * 模型只能在一个工作区里串行改；若存把工作树 enter/exit 做成工具。本工具给模型三个动作：
 * `list`（看现有工作树）、`add`（建一个隔离工作树）、`remove`（清理）。
 *
 * 边界（如实记）：
 * - **不做 enter/exit**：模型进程的 cwd 是装配时定的（`Tool` 拿不到"切会话 cwd"的能力），
 *   `pathScoped`/`cwd` 类元数据都按装配 cwd 判——假装能切目录只会让后续工具在错的根上干活。
 *   模型拿到新工作树路径后，用 `working_directory` 或 bash 的 `cwd` 参数在那边执行（这点写进描述）。
 * - 只允许在**仓库内** `<cwd>/.daluo/worktrees/` 下建（路径逃逸与删除仓外目录都不做）；
 * - `remove` 不加 `--force`：脏工作树会失败并如实报（不静默毁掉未提交改动）；
 * - git 不存在/不是仓库 ⇒ 可行动的错误（告诉模型怎么处理），不是静默空结果。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import type { Tool } from '../tool.ts'
import { WORKING_DIRECTORY, WORKTREE } from './names.ts'

const exec = promisify(execFile)

/** 工作树的缺省落点（仓内派生目录，`.daluo/` 已被 .gitignore 忽略）。 */
export function worktreeDirOf(cwd: string, branch: string): string {
  return join(cwd, '.daluo', 'worktrees', branch)
}

/** 分支名白名单：只允许常规 git 分支字符（拒绝 `..`、`:`、空格等会拼坏命令/路径的输入）。 */
const 分支名 = /^[A-Za-z0-9._/-]+$/

interface Git结果 { stdout: string; stderr: string }

async function git(cwd: string, args: readonly string[]): Promise<Git结果> {
  const r = await exec('git', [...args], { cwd, encoding: 'utf8' })
  return { stdout: r.stdout, stderr: r.stderr }
}

/** 解析 `git worktree list --porcelain`（与 CLI 的 `daluo worktree ls` 同一份格式）。 */
export function 解析工作树(porcelain: string): { path: string; branch?: string; head?: string }[] {
  const 出: { path: string; branch?: string; head?: string }[] = []
  for (const 块 of porcelain.split('\n\n')) {
    const 行s = 块.split('\n').filter((l) => l.trim() !== '')
    if (行s.length === 0) continue
    const w: { path?: string; branch?: string; head?: string } = {}
    for (const 行 of 行s) {
      if (行.startsWith('worktree ')) w.path = 行.slice('worktree '.length)
      else if (行.startsWith('branch ')) w.branch = 行.slice('branch '.length).replace(/^refs\/heads\//, '')
      else if (行.startsWith('HEAD ')) w.head = 行.slice('HEAD '.length)
    }
    if (w.path !== undefined) 出.push({ path: w.path, ...(w.branch !== undefined ? { branch: w.branch } : {}), ...(w.head !== undefined ? { head: w.head } : {}) })
  }
  return 出
}

export function createWorktreeTool(input: { cwd: string }): Tool {
  const cwd = input.cwd
  const 根 = resolve(cwd)
  return {
    name: WORKTREE,
    readOnly: false,
    description: `并行隔离的工作树：list 列出 / add 新建（建在 .daluo/worktrees/<branch>，分支不存在就从当前 HEAD 新建）/ remove 删除已建的工作树。`
      /**
       * **别再教「用 bash 的 cwd 参数」**（`U-31`）：policy 对 `bash` 的 cwd 有**强制覆盖**
       * （会话执行基点，`policy.ts` 的 cwd 改写）—— 模型照这句话传的 cwd 会被覆盖掉，
       * 于是它以为在那棵树里跑、其实还在原地。**只教那条真的生效的路。**
       */
      + `注意：本工具**不切换工作目录**——拿到路径后，用 ${WORKING_DIRECTORY} 切过去（或把它作为路径前缀直接读写文件）；`
      + '`bash` 的 `cwd` 参数**会被会话执行基点覆盖**，别靠它换目录。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove'], description: '动作' },
        branch: { type: 'string', description: 'add/remove 时的分支名（add 缺省 = 由 path 末段推）' },
        path: { type: 'string', description: 'remove 时的路径（须在本仓 .daluo/worktrees 下）；add 可缺省（.daluo/worktrees/<branch>）' },
      },
      required: ['action'],
    },
    async run(raw) {
      const action = typeof raw.action === 'string' ? raw.action : ''
      try {
        if (action === 'list') {
          const { stdout } = await git(根, ['worktree', 'list', '--porcelain'])
          const 树s = 解析工作树(stdout)
          return { kind: 'success', output: 树s.map((t) => `${t.path}${t.branch !== undefined ? ` [${t.branch}]` : ''}`).join('\n') || '（没有工作树）' }
        }
        if (action === 'add') {
          const 分支 = typeof raw.branch === 'string' && raw.branch !== '' ? raw.branch : undefined
          if (分支 !== undefined && !分支名.test(分支)) return { kind: 'error', message: `${WORKTREE}: 分支名不合法（${分支}）——只允许字母/数字/._/-` }
          if (分支 === undefined) return { kind: 'error', message: `${WORKTREE}: add 需要 branch（工作树路径由它推出来）` }
          const 目标 = 分支 !== undefined ? worktreeDirOf(根, 分支) : ''
          const 期望 = resolve(目标)
          if (!期望.startsWith(join(根, '.daluo', 'worktrees') + '/') && 期望 !== join(根, '.daluo', 'worktrees', 分支)) {
            return { kind: 'error', message: `${WORKTREE}: 工作树只能建在 ${join(根, '.daluo', 'worktrees')} 下（拒绝越界路径）` }
          }
          if (existsSync(期望)) return { kind: 'error', message: `${WORKTREE}: 路径已存在（${期望}）——换个分支名或先 remove` }
          await git(根, ['worktree', 'add', 期望, '-b', 分支])
          /**
           * **回显用 realpath**（`U-18`）：`git worktree list` 给的是真身（macOS 上是 `/private/tmp/...`），
           * 而这里原来回显 `resolve()` 的 `/tmp/...` —— 同一棵树两个工具报两个路径，
           * 模型会以为「刚建的树和我看到的那棵不是一回事」。
           */
          const 真身 = await realpath(期望).catch(() => 期望)
          return { kind: 'success', output: `已建工作树：${真身}（分支 ${分支}）——后续用 ${WORKING_DIRECTORY} / bash cwd 在那边执行` }
        }
        if (action === 'remove') {
          const 路径原 = typeof raw.path === 'string' && raw.path !== '' ? raw.path : (typeof raw.branch === 'string' && raw.branch !== '' ? worktreeDirOf(根, raw.branch) : undefined)
          if (路径原 === undefined) return { kind: 'error', message: `${WORKTREE}: remove 需要 path 或 branch` }
          const 路径 = resolve(根, 路径原)
          const 合法根 = join(根, '.daluo', 'worktrees')
          /**
           * **边界要认「真身」形态**（`U-27`，第二轮对抗审查抓到的 P1）：`add`/`list` 回显的是
           * **realpath**（macOS 上 `/private/var/…`），而这里按 `resolve()` 的 `/var/…` 比边界
           * ⇒ 用户照着 add 的回显调 `remove(path=…)` 会被**自己的工具拒掉**
           * （实测：`remove(branch)` 成功、`remove(回显路径)` 报「只删本仓…（拒绝 …）」）。
           * 修法：把合法根也取真身，两种形态都认。
           */
          const 合法根真身 = await realpath(合法根).catch(() => 合法根)
          const 在界内 = (根s: string): boolean => 路径.startsWith(根s + '/') || 路径 === 根s
          if (!在界内(合法根) && !在界内(合法根真身)) {
            return { kind: 'error', message: `${WORKTREE}: 只删本仓 .daluo/worktrees 下的工作树（拒绝 ${路径}）` }
          }
          if (!existsSync(路径)) return { kind: 'error', message: `${WORKTREE}: 路径不存在（${路径}）` }
          // 不加 --force：脏工作树让 git 拒绝，错误原样报（不静默毁改动）
          /**
           * **回显与 `add` / `list` 同形**（`U-26`）：`add` 在 U-23 已改成回显 realpath，`remove` 还留着
           * `resolve()` 的写法 ⇒ macOS 上同一棵树 `add` 说 `/private/var/…`、`remove` 说 `/var/…`。
           *
           * **必须在删除之前取**（第一版就是在 `remove` 之后取的：那时路径已不存在，
           * `realpath` 失败回退成 `resolve()` 的结果 —— 等于没改）。
           */
          const 真身 = await realpath(路径).catch(() => 路径)
          await git(根, ['worktree', 'remove', 路径])
          return { kind: 'success', output: `已删除工作树：${真身}（未加 --force；若 git 报脏，先提交或丢弃那棵树里的改动）` }
        }
        return { kind: 'error', message: `${WORKTREE}: 未知 action（${action || '(空)'}）——用 list / add / remove` }
      } catch (error) {
        /**
         * **别把 argv 端给模型**（`U-18`，2026-11-27 对抗审查）：第一版上抛 `execFile` 的 error ⇒
         * 模型看到 `worktree: git 操作失败——Command failed: git worktree remove /…`
         * —— 命令本身占满消息，**而 git 那句 `fatal: …`（真正的原因）被截掉了**。
         * 与 `git_commit` / `glob` 同一类：有用的是 git 说的话，不是我们跑的那行命令。
         */
        const e = error as { stderr?: string; stdout?: string; code?: number | string }
        const stderr = (e.stderr ?? '').trim()
        const stdout = (e.stdout ?? '').trim()
        /**
         * **挑最 informative 的那一行，不是第一行**（实测）：`git worktree add` 失败时 stderr 的
         * **第一行是进度噪音**（`Preparing worktree…`），带结论的 `fatal: a branch named … exists`
         * 在后面。取首行等于把噪音当原因。
         */
        const 挑 = (t: string): string | undefined =>
          t.split('\n').map((l) => l.trim()).find((l) => /^(fatal|error):/u.test(l))
          ?? t.split('\n').map((l) => l.trim()).find((l) => l !== '' && !/^(Preparing|Checking|Updating)/u.test(l))
        const 首行 = 挑(stderr) ?? 挑(stdout) ?? ''
        if (/is dirty|contains modified or untracked files/u.test(stderr)) {
          return {
            kind: 'error',
            message: `${WORKTREE}: 那棵树里有**未提交的改动**，git 拒绝删除（这是有意不加 --force：删了就没了）。`
              + '先在那棵树里提交，或明确要丢弃时手动 `git worktree remove --force`。',
          }
        }
        return { kind: 'error', message: `${WORKTREE}: git 操作失败——${首行 === '' ? `退出码 ${String(e.code ?? '?')}` : 首行.trim()}` }
      }
    },
  }
}
