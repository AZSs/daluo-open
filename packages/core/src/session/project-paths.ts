/**
 * daluo 项目布局约定（**单一来源**）：`.daluo/` 下的目录与文件路径、记忆/索引的装配。
 *
 * **为什么在 core 而不是 CLI**：这些是「daluo 把状态放哪」的约定，**不是 CLI 专属**——
 * HTTP server、MCP server、子代理都要按同一约定读写，否则「HTTP 与 CLI 共享同一份项目记忆」
 * 这类承诺就会悄悄失效（真实漂移：server 曾只 restore `projects` 而漏了 `global`，
 * 于是 HTTP 下的 recall 少一半；索引也没认 `DALUO_SEARCH_INDEX` 开关）。
 * 本模块由 `packages/cli/src/cli-shared.ts` 转出以兼容既有调用方。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { userConfigDir } from './user-config.ts'

import { loadSettingsSync } from '../settings/settings.ts'
import { AUTHORIZATION_SETTING_KEY, MEMORY_GRANTS_SETTING_KEY } from '../authorization/ledger.ts'
import { SessionIndex } from './search-index.ts'

/** daluo 工作目录（cwd/.daluo——session 日志 + 项目记忆）。缺省确保存在（`PathOpts.create:false` 只算路径）。 */
export function daluoDirOf(cwd: string, opts: PathOpts = {}): string {
  const dir = join(cwd, '.daluo')
  if (opts.create !== false) mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * **项目根**（`G4-21`）：git 仓库的 **canonical 根** —— worktree 解析回**主仓**，不是 cwd。
 *
 * **为什么不能锚 cwd**：`.daluo/memory.jsonl` 是「这个项目的知识」，而 worktree 只是同一个项目的
 * 另一个检出。按 cwd 锚 ⇒ `daluo` 在 worktree 里跑时项目记忆**是空的**（2026-11-10 实测：主仓
 * `memory.jsonl` 147KB，worktree 的 `.daluo/` 里只有 sessions/ 与 tool-results/，压根没有那个文件）。
 * Claude Code 正是用这一条（`findCanonicalGitRoot`）让同一仓库的所有 worktree 共用一份项目记忆。
 *
 * **为什么用 `--git-common-dir` 而不是向上找 `.git`**：worktree 的 `.git` 是**文件**（`gitdir:` 指向
 * 主仓的 `worktrees/<name>`），向上找只能停在 worktree 自己身上，等于没解决。`--git-common-dir`
 * 对普通仓库返回 `<根>/.git`、对 worktree 返回**主仓**的 `.git`，两者取父目录都对。
 *
 * 兜底（都退回 cwd，宁可少共享也不指到别处）：不是 git 仓库 / git 不可用 / submodule（common-dir
 * 落在 `.git/modules/<name>`，父目录不是工作树根）/ `--separate-git-dir` 的非常规布局。
 *
 * **零迁移**：主仓的 cwd 本来就等于它的 canonical 根 ⇒ 既有 `memory.jsonl` 一行不用搬。
 */
const 项目根缓存 = new Map<string, string>()

export function projectRootOf(cwd: string): string {
  const 命中 = 项目根缓存.get(cwd)
  if (命中 !== undefined) return 命中
  const 根 = 探测项目根(cwd)
  项目根缓存.set(cwd, 根)
  return 根
}

function 探测项目根(cwd: string): string {
  try {
    const 执行 = (args: readonly string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    // worktree 的共用 git 目录 = 主仓的 `.git`；普通仓库也是 `<根>/.git` ⇒ 取父目录即项目根。
    const 共用 = 执行(['rev-parse', '--path-format=absolute', '--git-common-dir'])
    if (basename(共用) === '.git') return dirname(共用)
    return 执行(['rev-parse', '--show-toplevel']) || cwd
  } catch {
    return cwd
  }
}

/** 会话日志目录（.daluo/sessions）。 */
export function sessionsDirOf(cwd: string): string {
  return join(cwd, '.daluo', 'sessions')
}

/** 派生索引目录/文件（.daluo/index/session.sqlite）。与 sessions/ 分离——独立故障边界（spec/derived-index.md C4）。 */
export function sessionIndexFileOf(cwd: string, opts: PathOpts = {}): string {
  return join(daluoDirOf(cwd, opts), 'index', 'session.sqlite')
}

/** 生成新 session 的 logFile 路径（cwd/.daluo/sessions/s-<ts>.jsonl），确保目录存在。 */
export function makeNewSessionLogFile(cwd: string, ts: number): string {
  const sessionsDir = sessionsDirOf(cwd)
  mkdirSync(sessionsDir, { recursive: true })
  return join(sessionsDir, `s-${ts}.jsonl`)
}

/**
 * **项目根**下的 `.daluo` 目录（`G4-21`：项目级真相日志的落点）。
 *
 * 与会话日志/索引分家：那些是**这个工作区**的（`.daluo/sessions`、`.daluo/index`），项目知识是
 * **这个仓库**的 —— 同一仓库的多个 worktree 共用一份。这是两件不同的事，故两个函数。
 */
function 项目目录Of(cwd: string, opts: PathOpts = {}): string {
  const dir = join(projectRootOf(cwd), '.daluo')
  if (opts.create !== false) mkdirSync(dir, { recursive: true })
  return dir
}

/** 项目记忆文件路径（`<项目根>/.daluo/memory.jsonl`——跨会话**且跨 worktree** 共享的项目知识真相日志）。 */
export function projectMemoryFile(cwd: string, opts: PathOpts = {}): string {
  return join(项目目录Of(cwd, opts), 'memory.jsonl')
}

/**
 * 项目级流程注册表文件路径（`<项目根>/.daluo/workflows.jsonl`，`spec/workflow.md` 演进「流程注册表」）。
 *
 * **为什么是项目级而不是全局**：流程里写的 prompt 几乎总是绑定这个项目的目录结构/命令
 * （「跑本仓的 check」），跨项目复用会把错误上下文带过去；v1 只做项目级，全局留给真需求出现时。
 * 与 memory.jsonl 同族（独立真相日志，**不是**会话日志的一部分——它要跨会话），故同锚项目根。
 */
export function projectWorkflowsFile(cwd: string, opts: PathOpts = {}): string {
  return join(项目目录Of(cwd, opts), 'workflows.jsonl')
}

/** 全局记忆文件路径（<用户级目录>/memory.jsonl——跨项目共享的全局知识，对齐 sirius global scope）。 */
export function globalMemoryFile(dir: string = userConfigDir(), opts: PathOpts = {}): string {
  // `dir` 与另两个同族（**用户级状态一个入口**，测试整套换根）；缺省仍是**唯一规则**：XDG 优先。
  if (opts.create !== false) mkdirSync(dir, { recursive: true })
  return join(dir, 'memory.jsonl')
}

/**
 * 恢复记忆存储（projects + global 两个 memory log，对齐 sirius scope）。
/**
 * 读用户设置里的授权账本——**三态**（fail-closed 的关键）：
 * `missing`（文件不存在＝没设过＝缺省授权）/ `ok`（读到了；**新键与旧键都带出来**，S-01 迁移）/
 * `unreadable`（**存在但读不出来** ⇒ 调用方必须拒）。
 *
 * 为什么不复用 `loadSettingsSync`：它把「坏 JSON」吞成空设置（对 UI 设置是对的——坏一份配置不该让 CLI 不可用），
 * 但对**授权**是错的：授权状态「读不到」必须与「没设过」区分，否则一次配置损坏就是一次静默放行。
 * **留在内核**（2026-11-05 第 5 刀）：env-passthrough 与 @daluo/memory 的 restoreMemoryStores
 * 都读这份账本——三态语义是内核契约，不是引擎私事。
 */
export function readAuthorizationFile(
  file: string,
): { kind: 'missing' } | { kind: 'ok'; authorizations?: unknown; memoryGrants?: unknown } | { kind: 'unreadable'; file: string } {
  if (!existsSync(file)) return { kind: 'missing' }
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { kind: 'unreadable', file }
    const values = (raw as { values?: unknown }).values
    if (typeof values !== 'object' || values === null || Array.isArray(values)) return { kind: 'unreadable', file }
    const 值 = values as Record<string, unknown>
    // **两个键都读**（S-01 迁移）：新账本 + 旧键（legacy 只读兼容）——老用户的撤销不能因升级静默失效。
    return { kind: 'ok', authorizations: 值[AUTHORIZATION_SETTING_KEY], memoryGrants: 值[MEMORY_GRANTS_SETTING_KEY] }
  } catch {
    return { kind: 'unreadable', file }
  }
}

/**
 * 恢复记忆存储（projects + global）**已随 memory 引擎拆出 core**（2026-11-05，内核边界收敛
 * 第 5 刀）：它构造的是引擎对象（MemoryStores），现在住在 `@daluo/memory` 的入口
 * （`restoreMemoryStores`）。路径约定（projectMemoryFile/globalMemoryFile）与授权账本
 * 读取（readAuthorizationFile——env-passthrough 也用）仍是内核件，留在本文件。
 */

/**
 * 工作区注册表文件路径（`~/.config/daluo/workspaces.jsonl`，spec/workspace.md）。
 *
 * **为什么与全局记忆同处**：这是「daluo 把状态放哪」的单一来源；注册表要回答的正是「有哪些项目」，
 * 放进某个项目里会在最需要它的时候（还没打开任何项目）取不到。
 */
export function globalWorkspaceRegistryFile(dir: string = userConfigDir(), opts: PathOpts = {}): string {
  // `dir` 入参 = 服务端的 `configHome` 注入口（缺省仍是**唯一规则**：XDG 优先，见 user-config.ts）。
  // 为什么要注入：测试起的服务一旦触发「自动登记活动根」，写的就是**用户真实的**这一份文件
  // （2026-09-17 实测：本机攒了 143 个 `daluo-status-*` 死根，全是测试临时目录）。
  if (opts.create !== false) mkdirSync(dir, { recursive: true })
  return join(dir, 'workspaces.jsonl')
}

/**
 * 用户级设置文件路径（`~/.config/daluo/settings.json`，spec/settings.md 决策 1）。
 * **与注册表同处**：这是「daluo 把用户级状态放哪」的单一来源。**与凭证配置分成两个文件**的理由是硬的：
 * `user-config.ts` 的读写只认已知字段，混在一个文件里会被下一次 `daluo config` 保存静默抹掉。
 */
export function globalSettingsFile(dir: string = userConfigDir(), opts: PathOpts = {}): string {
  // `dir` 理由同 `globalWorkspaceRegistryFile`：**用户级状态一个入口**，测试要能整套换根。
  if (opts.create !== false) mkdirSync(dir, { recursive: true })
  return join(dir, 'settings.json')
}

/**
 * **项目级设置文件**路径（`<cwd>/.daluo/settings.json`，`spec/settings.md` 的「作用域缺口」段）。
 *
 * **缺省不建**：它是**可选**的覆盖层——绝大多数项目不会有它。`create: false` 让调用方
 * 「读不到就当空」，而不是每次启动都在用户仓库里凭空造一个 `.daluo/settings.json`
 * （那会让 `git status` 永远脏一条，且用户会以为是自己写的）。
 *
 * 这个文件是**仓库带进来的内容**（`git pull` 就能改）⇒ 只有 `可项目级键` 白名单里的键生效，
 * 别的一律忽略并如实告知。合并逻辑见 `settings.ts` 的 `loadSettingsForProject`。
 */
export function projectSettingsFile(cwd: string): string {
  return join(cwd, '.daluo', 'settings.json')
}

/**
 * 工具结果溢出产物根（spec/result-budget.md）：cwd/.daluo/tool-results。
 * 须在 policy cwd 内（read_file 放行 → agent 可续读超限结果的完整内容）；确保目录存在。
 */
export function toolResultsDirOf(cwd: string, opts: PathOpts = {}): string {
  const dir = join(cwd, '.daluo', 'tool-results')
  if (opts.create !== false) mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 影子仓库的**外部落点**（`DALUO_SNAPSHOT_DIR`，GitHub issue #8）：给宿主把快照放到 workspace 之外
 * （挂一个卷进去，沙箱销毁不影响快照）。空串 / 未设 ⇒ `undefined`（落回 `.daluo/snapshots/`，现状不变）。
 *
 * **只读进程环境，不读项目 `.env`**（与 `DALUO_LLM_*` 那套不同，这是刻意的）：这个变量决定
 * **往哪儿写盘**，若能被仓库内容（`.env` 是仓库文件）指定，克隆一个不信任的仓库跑一次 agent 就能让
 * 快照落进 `~/.ssh` 或别处的 `.git/hooks`。落点属于「环境事实」，只能由跑它的人给。
 */
export const SNAPSHOT_DIR_ENV = 'DALUO_SNAPSHOT_DIR'

export function resolveSnapshotDir(env: NodeJS.ProcessEnv | Record<string, string | undefined>): string | undefined {
  const raw = (env[SNAPSHOT_DIR_ENV] ?? '').trim()
  return raw === '' ? undefined : raw
}

/**
 * workspace 的稳定短名（外部落点下按它分子目录）：`<目录名>-<路径 sha1 前 8>`。
 *
 * 为什么必须分子目录（而不是所有 workspace 共用一个 `shadow.git`）：影子仓库是**一个** git 仓库
 * （index + HEAD 是共享状态），两个 workspace 共用就等于互相覆盖对方的快照。
 * 名字里带 basename 是为了人能看懂（`daluo-repo-1a2b3c4d/shadow.git` 大致知道是谁）。
 */
export function workspaceKeyOf(cwd: string): string {
  const 绝对 = isAbsolute(cwd) ? cwd : join(process.cwd(), cwd)
  const 名 = basename(绝对).replace(/[^\w.-]+/g, '-') || 'workspace'
  return `${名}-${createHash('sha1').update(绝对).digest('hex').slice(0, 8)}`
}

/**
 * 文件态快照的**影子仓库**（`spec/workspace-rewind.md`；P0-8）：独立 `--git-dir`，
 * 与 sessions/tool-results 同族落在 `.daluo/` 下——**绝不碰用户的 `.git`**。
 * 不 mkdir：仓库由 `ensureShadowRepo` 懒建（读侧调用（list）不该因为「看一眼」就把目录建出来）。
 *
 * `snapshotDir` 给了（`DALUO_SNAPSHOT_DIR`）⇒ 落到 `<snapshotDir>/<workspaceKeyOf(cwd)>/shadow.git`；
 * **相对路径按 cwd 解析**（不按进程 cwd：宿主给个 `../snapshots` 时，它想指的是「这个 workspace 的上级」，
 * 而进程 cwd 与 workspace 根在多 workspace 的服务里不是一回事）。
 */
export function shadowGitDirOf(cwd: string, snapshotDir?: string): string {
  if (snapshotDir === undefined || snapshotDir === '') return join(cwd, '.daluo', 'snapshots', 'shadow.git')
  const 根 = isAbsolute(snapshotDir) ? snapshotDir : join(cwd, snapshotDir)
  return join(根, workspaceKeyOf(cwd), 'shadow.git')
}

/**
 * **git worktree 隔离**的根（`spec/workspace-worktree.md`；`G3-26`）：与 snapshots/sessions 同族落在
 * `.daluo/` 下。**为什么不放仓外**：`.daluo/` 已被本仓 `.gitignore` 忽略（父仓 `git status` 看不见），
 * 而**仓外**的 worktree 会掉出 policy 的 cwd 作用域（`inspectBashEscape` 只认 cwd 内的路径）——
 * 那样沙箱/policy 会把「在该 worktree 里跑 bash」判成路径逃逸。
 */
export function worktreesDirOf(cwd: string): string {
  return join(cwd, '.daluo', 'worktrees')
}

/**
 * 会话检索索引装配（spec/derived-index.md 第一实例）：`DALUO_SEARCH_INDEX=off` 关闭，缺省开启。
 *
 * fail-soft（对齐 parseLspServersEnv 档位，非 loadLlmConfig 的 fail-loud）：索引是可选能力，
 * 配错/不可用不该炸会话——识别的关闭值返回 undefined（不建索引），其余值一律视为开启。
 * 非法值如用户确实配了 → warn（照抄 DALUO_LSP_SERVERS 的「配了但无效才提示」形状）。
 */
export function resolveSessionIndex(
  cwd: string,
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): SessionIndex | undefined {
  const raw = env.DALUO_SEARCH_INDEX?.trim().toLowerCase()
  if (raw === 'off' || raw === '0' || raw === 'false' || raw === 'disabled') return undefined
  if (raw !== undefined && raw !== '' && raw !== 'on' && raw !== '1' && raw !== 'true') {
    console.warn(`DALUO_SEARCH_INDEX="${raw}" 无法识别，按开启处理（可用 off 关闭）`)
  }
  return new SessionIndex(sessionIndexFileOf(cwd))
}

/**
 * 路径 getter 的**只读档**（`daluo doctor`，`spec/doctor.md` 决策 4）：`create: false` = **不建目录**。
 *
 * 为什么需要它：`doctor` 是**检查**命令 —— 若它直接调本文件那些 `mkdirSync` 的 getter，
 * ① 会因为「看一眼」在用户仓里建出 `.daluo/`；② **存在性判定自我实现**（mkdir 之后 `existsSync` 恒真，
 * 「缺失」永远报不出来）。取舍沿用 `shadowGitDirOf` / `worktreesDirOf` 的既有先例
 * （「读侧调用（list）不该因为『看一眼』就把目录建出来」）。**缺省 `true` = 现状逐字不变**（既有调用方一行不改）。
 */
export interface PathOpts {
  create?: boolean
}
