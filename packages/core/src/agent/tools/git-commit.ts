/**
 * `git_commit`（模型侧，spec/web-git.md 演进节）：**按会话归属收窄的提交**。
 *
 * 为什么只有「提交」这一个动作、而且没有 push（三家实读，见 TODO.md）：
 * - 界面侧**三家都没有** git 写按钮（dsh 的变更面是纯只读卡片/审阅 tab；codex 的 TUI 只解析
 *   `::git-commit` 指令却**没有任何 dispatcher**；Tianshu 的 VS Code 扩展也没有提交按钮）。
 *   所以本仓的写路径走**模型侧工具**，变更页保持只读。
 * - **push 不做**：Tianshu 的 `git` 工具压根没有 push 动作；codex 把 PR/push 留给 `gh` 走通用门。
 *
 * 授权是**结构性**的（不是提示词自律、也不是弹窗）：
 * 1. **归属**：只许提交**本会话自己写出来的文件**（`sessionWrittenPaths`，从事件日志推导——
 *    Tianshu 的 `ownedFiles` 同款语义）。调用方要显式点名 `paths`，且必须是归属集合的子集；
 *    一个归属文件都没有就**拒绝**（不给「已暂存的随便提」这条后门）。
 * 2. **敏感文件 fail-closed**：凭据/密钥类文件名一律拦（`.env`、`*.pem`、`id_rsa`…），
 *    并把出口写清楚（改 `.example` 后缀或挪进 fixtures 白名单目录）——用户手改的文件也可能被
 *    别的工具写进工作区，所以这是入库前的最后一道闸。
 * 3. **门与 bash 同一扇**：声明 `Tool.shell` ⇒ policy 的 shell 支照常管它（档位 + `sandbox` 注入）；
 *    本工具**没有 `command` 字符串**（空命令在禁命令/逃逸/DSL 三步上都是 no-op，已由纯函数判据钉住），
 *    所以它继承的正是「档位 + 沙箱」这两件。执行走 `sandboxLaunch` 的 `inner` ⇒ **与 bash 同一条
 *    spawn 缝隙**（工作区档下连 git 也在沙箱里跑，仓库 hooks 想往外写会被 OS 拦）。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type { Tool, ToolOutcome } from '../tool.ts'
import { gitSpawnEnv } from '../../git/spawn-env.ts'
import { sandboxLaunch } from './sandbox.ts'

const execFileAsync = promisify(execFile)

/** 单条 git 子命令的超时（提交可能等 hooks；给足但不无限）。 */
const GIT_TIMEOUT_MS = 60_000

/**
 * 敏感文件名（**按文件名判、fail-closed**）：命中即拒，不看内容。
 * 保守起步 + 明确白名单出口（`.example`/`.sample`/`fixtures/`），避免把模板文件一刀切死。
 */
const SENSITIVE_RE = /(^|\/)(\.env(\..+)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|[^/]*\.(pem|key|p12|pfx|keystore)|credentials(\..+)?|secrets?(\..+)?)$/i

/** 白名单：模板/样例/夹具照常可提交（Tianshu 的做法：给出口，而不是只给禁令）。 */
const SENSITIVE_ALLOW_RE = /\.(example|sample|template|md)$|(^|\/)fixtures?\//i

/** 判断一个路径是否敏感（导出给判据：纯函数）。 */
export function isSensitivePath(path: string): boolean {
  if (SENSITIVE_ALLOW_RE.test(path)) return false
  return SENSITIVE_RE.test(path)
}

/** 本次调用的归属清单（runner 注入；缺省空 = 什么都没写过 ⇒ 拒绝）。 */
interface InjectedInput {
  sandbox?: { workspace?: string; readOnly?: boolean }
  cwd?: string
  sessionWrittenPaths?: string[]
}

export interface GitCommitToolConfig {
  cwd: string
}

export function createGitCommitTool(config: GitCommitToolConfig): Tool {
  const runGit = async (args: string[], cwd: string, sandbox: InjectedInput['sandbox']): Promise<{ ok: true; output: string } | { ok: false; message: string }> => {
    const inner = { command: 'git', args: ['-c', 'core.quotePath=false', ...args] }
    // 围栏与 bash 同一条缝隙：policy 注入了 sandbox（工作区档）就包进去，没有就原样起
    const launch =
      sandbox !== undefined && typeof sandbox.workspace === 'string' && sandbox.workspace !== ''
        ? await sandboxLaunch(sandbox.workspace, { readOnly: sandbox.readOnly === true, inner })
        : { command: inner.command, args: inner.args, profilePath: undefined as string | undefined }
    try {
      // env 摘掉**上层 git 传下来的仓库定位变量**（`GIT_DIR`/`GIT_INDEX_FILE`…，见 git/spawn-env.ts）：
      // 从钩子/子模块里被拉起时，它们会把这次提交指到另一个仓库的索引上去。
      const { stdout, stderr } = await execFileAsync(launch.command, launch.args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: gitSpawnEnv() })
      return { ok: true, output: [stdout.trim(), stderr.trim()].filter(Boolean).join('\n') }
    } catch (error) {
      const e = error as { stderr?: string; stdout?: string; code?: number | string; message?: string }
      const detail = [e.stderr?.trim(), e.stdout?.trim(), e.code !== undefined ? `exit code: ${e.code}` : '', e.message ?? ''].filter(Boolean).join(' | ')
      return { ok: false, message: detail || String(error) }
    } finally {
      if (launch.profilePath !== undefined) {
        await import('node:fs/promises').then(({ unlink }) => unlink(launch.profilePath!).catch(() => undefined)).catch(() => undefined)
      }
    }
  }

  return {
    name: 'git_commit',
    readOnly: false,
    // 与 bash 同一扇门（档位 + 沙箱注入）：它没有 command 字符串，所以不吃禁命令/逃逸/DSL 那三步
    shell: true,
    // 归属由 dispatch 注入（本会话写过的文件，从事件日志推导）
    ownershipScoped: true,
    description:
      '把**本会话改过的文件**提交到 git。params.paths 必须显式点名，且只能是本会话写过的文件（多了/少了都会被拒）。' +
      '不推送、不改分支、不做 stash——那些是用户的动作。凭据/密钥类文件一律拒。',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: '提交信息（非空）' },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: '要提交的路径：必须是本会话写过的文件（相对工作区或绝对路径都可以，会归一化后比对）',
        },
      },
      required: ['message', 'paths'],
    },
    present: (input) => ({ title: `提交：${String(input.message ?? '').slice(0, 60)}`, kind: 'git' }),

    async run(input): Promise<ToolOutcome> {
      const injected = input as InjectedInput
      const cwd = injected.cwd ?? config.cwd
      const message = typeof input.message === 'string' ? input.message.trim() : ''
      if (message === '') return { kind: 'error', message: '缺 message（提交信息不能为空）' }

      const owned = new Set(injected.sessionWrittenPaths ?? [])
      const requested = Array.isArray(input.paths) ? input.paths.filter((p): p is string => typeof p === 'string' && p !== '') : []
      if (requested.length === 0) return { kind: 'error', message: '缺 paths：要显式点名这次提交包含哪些文件（只能是本会话写过的）' }
      if (owned.size === 0) {
        return {
          kind: 'error',
          message: '本会话没有写过任何文件 ⇒ 不允许提交（不会去提用户手改的东西，也不吃「已暂存的随意提」这条路）。先在本会话里改完再提交。',
        }
      }
      // 归一化后比对：模型可能给相对路径（cwd 相对）或绝对路径（与归属集合的写法不同）
      const norm = (p: string): string => (p.startsWith('/') ? p : `${cwd.replace(/\/$/, '')}/${p}`).replace(/\/\.\//g, '/')
      const ownedNorm = new Set([...owned].map(norm))
      const outside = requested.filter((p) => !ownedNorm.has(norm(p)))
      if (outside.length > 0) {
        return {
          kind: 'error',
          message: `这些路径不是本会话写过的，已拒绝：${outside.join(', ')}（归属清单：${[...owned].join(', ')}）——提交只能包含本会话自己的改动。`,
        }
      }

      const sensitive = requested.filter((p) => isSensitivePath(p))
      if (sensitive.length > 0) {
        return {
          kind: 'error',
          message: `敏感文件拦截：${sensitive.join(', ')}（凭据/密钥类文件不入库）。若确是模板/样例，请改 .example 后缀或移入 fixtures/ 白名单目录。`,
        }
      }

      /**
       * 先 `add -- <paths>` 再 `commit --only -- <paths>`（Tianshu 同款两步）。
       * **为什么必须分两步**：`git commit -- <path>` 只认**已被 git 知道**的路径，新文件会
       * `pathspec did not match any file(s) known to git`（判据当场复现）。
       * `--only` 把提交范围**钉在这几个路径**上：用户 index 里别的已暂存内容不会被顺手带上。
       */
      const added = await runGit(['add', '--', ...requested], cwd, injected.sandbox)
      if (!added.ok) return { kind: 'error', message: `git add 失败：${added.message}` }
      const res = await runGit(['commit', '-m', message, '--only', '--', ...requested], cwd, injected.sandbox)
      if (!res.ok) return { kind: 'error', message: `git commit 失败：${res.message}` }
      // 回一次 HEAD 摘要（让模型能核验提交真的落地了，而不是只看「没报错」）
      const head = await runGit(['log', '-1', '--oneline'], cwd, injected.sandbox)
      const files = requested.join(', ')
      return { kind: 'success', output: `已提交：${files}\n${res.output || '(git 无输出)'}${head.ok ? `\n${head.output}` : ''}` }
    },
  }
}
