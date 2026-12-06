/**
 * 文件态快照 / rewind——**影子 git**（`spec/workspace-rewind.md`；P0-8 第一片）。
 *
 * **为什么需要它**：daluo 有「对话时间线」，**没有「文件时间线」**——agent 改坏了文件，只能人肉 git
 * （或自己记得内容）。参考实现：sirius `packages/sirius/src/snapshot/index.ts:60`（独立 `--git-dir`
 * 影子仓库、**git 调用永不抛**、per-key 串行）与 opencode `packages/core/src/snapshot.ts:97-140,175-190`
 * （**体积上限**、选择性 restore）。
 *
 * **四条硬约束**（都进判据）：
 * ①**不污染用户的 `.git`**：影子仓库用独立 `--git-dir`，用户 `git status` / `git log` 逐字节不变；
 * ②**永不抛**：git 缺失、不是仓库、超时、仓库锁……一律返回 `ok:false + reason`，**快照不能成为会话新故障点**
 *   （与「摘要失败回落规则摘要」同一纪律）；
 * ③**如实记账**：超上限被跳过的文件要**列出来**（静默不记 = 用户以为能回滚，其实回不去）；
 * ④**并发不丢也不串味**：同一 workspace 上并发打点，每个快照都要真的落进影子仓库 ——
 *   入口按**影子仓库路径**串行（`keyed-serial.ts` 的 `byKey`）；且打点失败**必须出声**
 *   （调用方丢弃返回值，出声落在 `workspace/mutation-checkpoint.ts`）。
 *
 * **三片已齐**（引擎 / 变更前自动打点 / `daluo rewind` CLI），详见 `spec/workspace-rewind.md`。
 * 引擎只负责**快照与回退**；自动打点在 `mutation-checkpoint.ts`，用户入口在 `packages/cli/src/rewind.ts`。
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, copyFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

import { resolveSnapshotDir, shadowGitDirOf } from '../session/project-paths.ts'
import { safeSideChannel } from '../session/storage/side-channel.ts'
import { canonicalizePath } from '../agent/bash-escape.ts'
import { byKey } from './keyed-serial.ts'
import { directoryBytes } from './dir-size.ts'

/** 单文件上限：超过就不快照（对齐 opencode 的 2MB 未跟踪文件跳过）。 */
export const SNAPSHOT_MAX_FILE_BYTES = 2 * 1024 * 1024
/** git 调用超时（影子仓库是本地操作，超时即异常——按「永不抛」退化成 ok:false）。 */
export const SNAPSHOT_GIT_TIMEOUT_MS = 20_000

export interface CheckpointResult {
  ok: boolean
  /** 新快照的 commit（ok 且**真有变更**时才有）。 */
  checkpoint?: string
  /** 本次纳入快照的文件数。 */
  files?: number
  /** 被跳过的文件 + 原因（**如实记账**，绝不静默）。 */
  skipped?: { path: string; reason: string }[]
  /** ok:false 时的原因（永不 throw 的代价：原因走这里）。 */
  reason?: string
  /** 无变更 ⇒ 没造 commit（不是失败，是一个如实的状态）。 */
  unchanged?: boolean
}

export interface CheckpointInfo {
  hash: string
  ts: string
  label: string
  /**
   * 这个快照相对**上一个快照**改动的文件数（GitHub issue #8 的第 3 项：宿主需要一个机器可读的
   * 「这次打了什么」）。只在 `listCheckpoints({ withFiles: true })` 时给——算它要额外的 git 输出解析，
   * 而人读的 `rewind ls` 不需要（`files` 少给 ≠ 猜 `0`：字段缺着就是没量）。
   *
   * 口径：`git log --numstat` 的行数（二进制文件也算一行）；根快照按 `--root` 语义是全部入树文件。
   */
  files?: number
  /**
   * 这个快照**对应会话的哪一刻**（`G3-14`：消息级 revert 的前置）——由 label 的 `#seq=<n>` 后缀解析。
   *
   * 旧快照（本片之前打的）**没有这个后缀** ⇒ `undefined`，**零迁移**（照读、照列，只是说不出位置）。
   * 没有它，用户只能「回到某个我不认识 hash 的文件状态」——说不出「回到第 N 条消息的文件状态」。
   */
  seq?: number
  /**
   * 这个快照是**哪一轮的起点**（`web-turn-changes` 演进节）——由 label 的 `#turn=<n>` 后缀解析，
   * n = 发起该轮的用户消息 seq（会话开头没有用户消息 = 0），与 `定位回合` 的 `key` 同一口径。
   *
   * 与 `seq` 分工不同、**不互替**：`seq` 是「承载这条 tool-call 的 assistant 消息」（只有文件类工具
   * 才会打），`turn` 是「这一轮从哪一刻开始」（任何工具批的第一批都打）。回合改动卡按 `turn` 对齐，
   * 于是 bash / 子代理改的文件也落在这一轮的窗口里。
   */
  turn?: number
  /**
   * 这一轮到**哪一刻**结束（`web-turn-changes` 决策 100）——由 label 的 `#turnend=<n>` 后缀解析，
   * n 与 `turn` 是**同一个轮键**（发起该轮的用户消息 seq）。
   *
   * 与 `turn` 一对：起点给左边界，终点给右边界。没有它就只剩「查询时刻的工作区」当右边界，
   * 于是**最后一轮**会把回合结束后别的会话写进工作区的文件也吞进来（2026-12-06 真机）。
   */
  turnEnd?: number
  /**
   * 这一轮**属于哪条会话**（`web-turn-changes` 决策 102）—— label 的 `#sess=<会话 id>` 后缀。
   *
   * 为什么轮键必须带会话：影子仓库是**按工作区**共享的，而每条会话的用户消息 seq 都从 2 起——
   * 同一工作区里开三条会话，就有三条 `#turn=2` / `#turnend=2`。不带会话标识时服务端只能按数字找，
   * 「这一轮的终点」会认领**别的会话**的同号终点（活体实测：旧会话的卡片把后一条会话写的文件算进来）。
   * 旧快照没有这个后缀 ⇒ `undefined`，按「会话未知」处理（兼容不倒退，见 `computeTurnChanges`）。
   */
  session?: string
}

/** label 里的会话位置后缀（**唯一的写法**：只有这里拼、只有 `checkpointSeqOf` 解）。 */
export function checkpointLabelWithSeq(label: string, seq: number): string {
  return `${label}  #seq=${seq}`
}

/**
 * 从 label 解出会话位置（没有后缀 ⇒ `undefined`）。
 *
 * **位置定义** = 承载那条 tool-call 的 `message/assistant` 的 seq（打点发生在该批工具**执行之前**）
 * —— 于是「那一刻的磁盘」与会话的位置是可对齐的（回退用它，见 `session/revert.ts`）。
 */
export function checkpointSeqOf(label: string): number | undefined {
  const m = /(?:^|\s)#seq=(\d+)\s*$/.exec(label)
  return m === null ? undefined : Number(m[1])
}

/**
 * label 里的**轮起点**后缀（`web-turn-changes` 演进节；**唯一写法**：只有这里拼、只有 `checkpointTurnOf` 解）。
 *
 * 与 `#seq=` 分开两个后缀，而不是复用 `#seq=`：两者的锚根本不同（一个是 assistant 消息、
 * 一个是用户消息），混用一个后缀就得靠 label 文本猜语义——回退链路（`session/revert.ts`）按
 * `seq` 过滤，轮起点若冒充 `seq` 会被当成「这一轮改过文件」，把没有改动的一轮也说成有。
 */
export function checkpointLabelWithTurn(label: string, turn: number): string {
  return `${label}  #turn=${turn}`
}

/** 从 label 解出轮起点（没有后缀 ⇒ `undefined`）。位置定义 = 发起该轮的 `message/user` 的 seq。 */
export function checkpointTurnOf(label: string): number | undefined {
  // 尾部容许 `#sess=`（决策 102）：`#turn=2  #sess=s-1` 与 `#turn=2` 解出同一个轮键，
  // 会话另由 `checkpointSessionOf` 给——两个后缀各管一件事，解析时互不影响。
  const m = /(?:^|\s)#turn=(\d+)(?:\s+#sess=\S+)?\s*$/.exec(label)
  return m === null ? undefined : Number(m[1])
}
/**
 * label 里的**回合终点**后缀（`web-turn-changes` 决策 100；**唯一写法**：只有这里拼、只有
 * `checkpointTurnEndOf` 解）。
 *
 * 为什么必须是**独立后缀**而不是复用 `#turn=`：起点与终点在服务端的角色正相反——起点是
 * diff 的 `from`，终点是 `to`。混用一个后缀，读快照的人就分不出哪条是哪头（同一个 `turn=n`
 * 会出现两次，谁先谁后只能靠提交时间猜），而「猜错方向」的 diff 就是一张净反的卡。
 */
export function checkpointLabelWithTurnEnd(label: string, turn: number): string {
  return `${label}  #turnend=${turn}`
}

/** 从 label 解出回合终点（没有后缀 ⇒ `undefined`）。位置定义 = 这一轮的轮键（同上）。 */
export function checkpointTurnEndOf(label: string): number | undefined {
  const m = /(?:^|\s)#turnend=(\d+)(?:\s+#sess=\S+)?\s*$/.exec(label)
  return m === null ? undefined : Number(m[1])
}

/**
 * label 里的**会话归属**后缀（`#sess=<会话 id>`，决策 102；只有这里拼、只有 `checkpointSessionOf` 解）。
 *
 * 为什么单独一个后缀、而不是塞进 `#turn=` 的数值里：轮键是**数字**（与 `定位回合` 的 `key` 同类型），
 * 塞进去就得在每个读它的地方拆字符串；分成两个后缀，`#turn=` 仍是一个干净的整数，会话是另一维。
 */
export function checkpointLabelWithSession(label: string, session: string): string {
  return `${label}  #sess=${session}`
}

/** 从 label 解出会话归属（没有后缀 ⇒ `undefined` = 旧快照，不知道是哪条会话打的）。 */
export function checkpointSessionOf(label: string): string | undefined {
  const m = /(?:^|\s)#sess=(\S+)\s*$/.exec(label)
  return m === null ? undefined : m[1]
}
/**
 * label 的**展示形态**：去掉会话位置后缀（`seq` 已经是独立字段，展示时别把同一件事打两遍）。
 *
 * 剥的规则与 `checkpointSeqOf` / `checkpointTurnOf` 是**同一个锚**（都认 `<空白>#<键>=<n>` 结尾）：
 * 判据里有一条把三者对齐（`checkpointLabelOf('x  #seq=3') === 'x'` 且 `checkpointSeqOf` 仍解出 3），
 * 否则一处改了另一处不跟，就会出现「解得出位置、但列表里那串后缀抹不掉」的半修状态。
 */
export function checkpointLabelOf(label: string): string {
  // 后缀前**至少一个空白**（与解后缀同锚）：不带空白时 `\s*` 会少剥一个空格，
  // 留下 `'cp1 '` 这种尾随空白的标签——判据里那条 `toEqual(['cp2','cp1'])` 当场抓过。
  // 四种后缀**互不包含**（`#seq=` / `#turn=` / `#turnend=` / `#sess=` 谁也不匹配谁），故顺序无关；
  // 但极端情形下它们可以同时存在（同一份 label 既标消息位置又标轮起点/终点），所以**剥到不动为止**。
  // `#turnend=` 排在 `#turn=` 前：先试短的那个会在 `turnend` 上回溯，虽也能匹配，但写清顺序更好读。
  let 剥 = label
  for (;;) {
    // `#sess=` 的值不是数字（会话 id 形如 `s-1796568468103`），所以单独一支。
    const 下一次 = 剥.replace(/\s+#(?:seq|turnend|turn)=\d+\s*$/, '').replace(/\s+#sess=\S+\s*$/, '')
    if (下一次 === 剥) return 剥
    剥 = 下一次
  }
}

export interface RestoreResult {
  ok: boolean
  /** 被恢复的路径（选择性 restore 时是那一个；整树时是 `.`）。 */
  restored?: string
  reason?: string
}

interface GitOutcome {
  ok: boolean
  stdout: string
  stderr: string
}

/**
 * 跑一次 git。**永不抛**（`execFile` 的 reject 也吃成 `ok:false`）。
 * `env` 可注入（判据用它模拟「环境里没有 git」）。所有调用都带 `--git-dir/--work-tree`，
 * **绝不**落到用户仓库的 `.git`（约束①）。
 */
async function runGit(args: readonly string[], opts: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<GitOutcome> {
  return new Promise<GitOutcome>((resolve) => {
    execFile(
      'git',
      [...args],
      { cwd: opts.cwd, timeout: SNAPSHOT_GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, ...(opts.env ? { env: opts.env } : {}) },
      (error, stdout, stderr) => {
        // 回调体整体兜住：**这里一旦抛出，promise 永不 settle ⇒ 调用方挂住**（比抛更糟——本笔的
        // 变异 M-C 实测过：挂到 30s 超时才被发现）。「永不抛」要成为**结构性质**，不靠每行都写对。
        try {
          resolve({
            ok: error === null,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? '') || (error === null ? '' : error.message),
          })
        } catch (unexpected) {
          resolve({ ok: false, stdout: '', stderr: `git 调用异常：${unexpected instanceof Error ? unexpected.message : String(unexpected)}` })
        }
      },
    )
  })
}

/**
 * 快照**库**：两个物理隔离的影子仓库，防两种提交的**树语义**互相污染。
 *
 * - `mutation`（缺省）：回退链路用（`#seq=`）。只装**文件类工具改过的路径**，`restoreCheckpoint`
 *   的整树 checkout 因此**只可能**写到这些路径上——这是 `spec/workspace-rewind.md` 的口径。
 * - `turn`：回合改动卡用（`#turn=`）。**全树**快照，只用来量「这一轮变了什么」，**从不**被 restore。
 *
 * 为什么不放一个仓里靠 label 区分：提交的树是**整棵**的 ⇒ 混在一起时，回退的整树 checkout 会把
 * 全树快照收录的**所有**路径一起写回去。实测（2026-12-04）：会话日志就躺在 cwd 里、被全树快照收录，
 * 回退一次把日志截断回旧长度，`revert-plan` / `revert-message` 两条判据当场红。隔离之后
 * 回退链路看到的仓库与 v0.6.0 逐字节相同，而卡片读自己那一份。
 */
export type SnapshotStore = 'mutation' | 'turn'

/**
 * 影子仓库目录（`DALUO_SNAPSHOT_DIR` 可把它挪到 workspace 之外，GitHub issue #8）。
 *
 * `env` 缺省走**进程环境**：与下面那些 git 调用「不给 `env` 就继承进程环境」是同一个口径——
 * 不能出现「git 用进程 env、目录却不看它」这种半截行为。**不读项目 `.env`**（理由见
 * `project-paths.ts` 的 `resolveSnapshotDir`）。
 */
function 影子目录(cwd: string, env?: NodeJS.ProcessEnv, 库: SnapshotStore = 'mutation'): string {
  const 回退库 = shadowGitDirOf(cwd, resolveSnapshotDir(env ?? process.env))
  if (库 === 'mutation') return 回退库
  return 回退库.endsWith('shadow.git')
    ? `${回退库.slice(0, -'shadow.git'.length)}shadow-turn.git`
    : `${回退库}-turn`
}

/** 影子仓库的公共前缀（所有 git 调用都走它，防某处漏加而落到用户 `.git`）。 */
function shadowArgs(cwd: string, env: NodeJS.ProcessEnv | undefined, rest: readonly string[], 库: SnapshotStore = 'mutation'): string[] {
  return [
    `--git-dir=${影子目录(cwd, env, 库)}`,
    `--work-tree=${cwd}`,
    // 身份与环境隔离：不读用户 git config 的 hook/签名，也不因缺 user.name 而失败
    '-c', 'user.name=daluo',
    '-c', 'user.email=daluo@localhost',
    '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null',
    ...rest,
  ]
}

/** 懒建影子仓库。`git init` **幂等**（已存在时只打印 Reinitialized），故不必先探——少一次 git 往返。 */
async function ensureShadowRepo(cwd: string, env?: NodeJS.ProcessEnv, 库: SnapshotStore = 'mutation'): Promise<string | undefined> {
  try {
    await mkdir(影子目录(cwd, env, 库), { recursive: true })
  } catch (error) {
    return `无法创建影子仓库目录：${error instanceof Error ? error.message : String(error)}`
  }
  const 影子 = 影子目录(cwd, env, 库)
  const init = await runGit([`--git-dir=${影子}`, 'init', '--quiet'], { cwd, ...(env ? { env } : {}) })
  if (!init.ok) return `git init 失败：${init.stderr.trim()}`
  // 影子仓库自己的 `info/exclude`：`.daluo/` 永远不进快照（影子仓库通常就住在这里面）。
  // 为什么不靠 pathspec 的 `:(exclude).daluo`：git 2.55 上「paths 落在点目录 + 带 exclude magic +
  // 还没有 HEAD」会让 `git add` **静默什么都不加**（本仓 2026-11-04 真机复现：`.scratch/x.md`
  // 的首个快照恒 unchanged），换成仓库级 exclude 后与路径无关、且 `git add` 不必再带 exclude。
  await safeSideChannel('快照影子仓库 info/exclude', () => writeFile(join(影子, 'info', 'exclude'), '.daluo/\n', 'utf8'))
  return undefined
}

/**
 * 打一个快照（`git add -A` 后 commit；**无变更不造空 commit**）。
 *
 * `paths` 给了就只快照这些路径（自动打点时用「本次改过的文件」）；不给则全树。
 * 超 `SNAPSHOT_MAX_FILE_BYTES` 的文件被**排除并如实列出**——排除用 pathspec 的 `:(exclude)`，
 * 所以它不会先入 index 再撤（避免把大文件塞进对象库）。
 */
async function createCheckpointLocked(input: {
  cwd: string
  label: string
  paths?: readonly string[]
  /** 这个快照对应会话的哪一刻（`G3-14`；缺省不带后缀 —— 手工打点/既有调用方行为逐字不变）。 */
  seq?: number
  /**
   * 这个快照是**哪一轮的起点**（`web-turn-changes` 演进节；缺省不带后缀）。
   *
   * 语义上「轮起点」不需要 `seq`（那是消息位置），`checkpointTurnStart` 只传 `turn`。
   * 两者同时给也允许（label 两个后缀都带），只是当前没有调用方这么用。
   */
  turn?: number
  /**
   * 这个快照是**哪一轮的终点**（`web-turn-changes` 决策 100；缺省不带后缀）。
   *
   * 与 `turn` 同键不同后缀（`#turnend=`）：一轮既有起点也有终点，它们在这条时间线上是**两格**。
   * `checkpointTurnEnd` 只传它，`allowEmpty: true`（没改文件也要有一格，否则右边界退化成工作区）。
   */
  turnEnd?: number
  /** 这条点**属于哪条会话**（决策 102；缺省不带后缀 —— 手工打点/既有调用方行为逐字不变）。 */
  session?: string
  /** 注入环境（判据用；不给走进程 env）。 */
  env?: NodeJS.ProcessEnv
  /** 体积上限（缺省 `SNAPSHOT_MAX_FILE_BYTES`）。 */
  maxFileBytes?: number
  /**
   * 树没变也**照样落一个提交**（`web-turn-changes` 演进节）。
   *
   * 缺省 `false` = 既有行为（没变就 `unchanged`、不产生提交）。轮起点必须开这一个：
   * 轮起点的用途是**当基线**，而「上一轮没改过文件 ⇒ 这一轮的起点树与上一轮相同」是常态——
   * 这时若静默不提交，这一轮就**没有基线**，bash 写的文件又回到「认领不到」的老问题。
   * 用 `--allow-empty` 落提交：树内容与父提交相同（`restore`/`diff` 都照常可用），
   * 只是让「这一轮从这里开始」这件事在时间线上有一格位置。
   */
  allowEmpty?: boolean
  /** 落到哪个库（缺省 `mutation` = 回退链路；轮起点传 `turn`，见 `SnapshotStore`）。 */
  库?: SnapshotStore
}): Promise<CheckpointResult> {
  const { cwd } = input
  const 库: SnapshotStore = input.库 ?? 'mutation'
  const 带seq = input.seq === undefined ? input.label : checkpointLabelWithSeq(input.label, input.seq)
  const 带turn = input.turn === undefined ? 带seq : checkpointLabelWithTurn(带seq, input.turn)
  // 终点后缀**永远排在最后**（解后缀的锚是「结尾」）：拼的顺序与剥的顺序相反，剥是逐个从右往左。
  const 带终点 = input.turnEnd === undefined ? 带turn : checkpointLabelWithTurnEnd(带turn, input.turnEnd)
  // 会话后缀同样排在最后：它修饰的是**整条点**（哪一轮属于哪条会话），不是某个位置。
  const label = input.session === undefined ? 带终点 : checkpointLabelWithSession(带终点, input.session)
  const env = input.env
  const cap = input.maxFileBytes ?? SNAPSHOT_MAX_FILE_BYTES
  const shadowArgsOf = (rest: readonly string[]): string[] => shadowArgs(cwd, env, rest, 库)

  // `paths: []` 的语义是「**这批没有任何目标**」，不是「退化成全树」——调用方显式给了空集就该 no-op。
  // （不写这条时，`scope` 的 fallback 会把它变成 `['.']`，把「明确不快照」误当成「快照一切」。）
  if (input.paths !== undefined && input.paths.length === 0) {
    return { ok: true, unchanged: true, files: 0 }
  }

  const repoProblem = await ensureShadowRepo(cwd, env, 库)
  if (repoProblem !== undefined) return { ok: false, reason: repoProblem }

  const skipped: { path: string; reason: string }[] = []
  /**
   * 路径归一 —— 放在**第一次 git 调用之前**（issue #37）。
   *
   * 工具入参可能是绝对路径，也可能是 **symlink 的另一种写法**：macOS 上 `/var/...` 与
   * `/private/var/...` 是同一处，而 `process.cwd()` 给物理、入参常给逻辑（`mkdtemp` / 用户 prompt）。
   * 只做字符串 `relative` 会算出 `../../../../var/...`，把**界内**路径当成界外静默剔除 ——
   * 文件照常被改，`rewind` 里却没有可回退点。
   *
   * 为什么不是「先 git 再归一」：`git ls-files -- /abs/path` 对界外路径直接 fatal，
   * 于是只剩一句 git 原文，连「界外」这条诊断都走不到。「归一后交给 git 的一律是相对路径」，
   * git 自己把 work-tree 解析到物理路径，两种写法都对得上。
   */
  const 原始scope = input.paths === undefined || input.paths.length === 0 ? ['.'] : [...input.paths]
  let scope = 原始scope
  if (input.paths !== undefined && input.paths.length > 0) {
    const 规范cwd = canonicalizePath(cwd) ?? resolve(cwd)
    const 相对 = (p: string): string | undefined => {
      const 绝对 = isAbsolute(p) ? p : resolve(cwd, p)
      const 规范 = canonicalizePath(绝对) ?? 绝对
      const rel = relative(规范cwd, 规范)
      return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? undefined : rel
    }
    /**
     * 界外路径**必须出声**（`ok:false`）：这是「用户以为能回退、其实回不去」的静默失败，
     * 由 `mutation-checkpoint` 的 sideChannelWarn 如实告知。不能靠「把界外也当界内」来消除。
     */
    const 界外 = 原始scope.filter((p) => 相对(p) === undefined)
    if (界外.length > 0) {
      return { ok: false, reason: `输入路径在工作区之外（不会被打点）：${界外.join(', ')}` }
    }
    scope = 原始scope.map((p) => 相对(p)!)
  }
  // 先看这一批候选文件的大小（`ls-files -o -m` 拿未跟踪 + 已改；`--exclude-standard` 尊重用户 .gitignore）
  const listed = await runGit(
    shadowArgsOf( ['ls-files', '-o', '-m', '-z', '--exclude-standard', '--', ...scope, ':(exclude).daluo']),
    { cwd, ...(env ? { env } : {}) },
  )
  if (!listed.ok) return { ok: false, reason: `遍历文件失败：${listed.stderr.trim()}` }
  const candidates = listed.stdout.split('\0').filter((p) => p !== '')

  const oversize: string[] = []
  for (const path of candidates) {
    const size = await fileSizeBytes(join(cwd, path))
    if (size !== undefined && size > cap) {
      oversize.push(path)
      skipped.push({ path, reason: `${(size / 1024 / 1024).toFixed(1)} MB 超过上限 ${(cap / 1024 / 1024).toFixed(1)} MB` })
    }
  }

  // 排除项写进 pathspec（大文件 + `.daluo/` 自身——否则影子仓库会把自己也纳进去，无限膨胀）
  const excludes = [...oversize.map((p) => `:(exclude)${p}`)]
  // `.daluo` 由影子仓库的 `info/exclude` 挡住（见 ensureShadowRepo）：不在这里用 exclude magic——
  // 点目录 + exclude + 无 HEAD 的组合会让 add 静默失败（真机复现）。
  // `paths` 里可能有**还不存在**的文件（`write` 新建文件时，打点发生在写之前）：
  // `git add -A -- <不存在且未跟踪的路径>` 会整体失败（pathspec did not match），于是这一轮
  // 连 before 快照都没有。做法：这类路径根本不进 add 范围（也没内容可快照）；
  // 已跟踪但工作区已删的路径**保留**（要如实记录删除）。
  let 范围 = scope
  if (input.paths !== undefined && input.paths.length > 0) {
    const tracked = await runGit(shadowArgsOf( ['ls-files', '-z', '--', ...scope]), { cwd, ...(env ? { env } : {}) })
    const 已跟踪 = new Set(tracked.ok ? tracked.stdout.split('\0').filter((p) => p !== '') : [])
    // 归一路径后「一个都不剩」= 这些路径**还不存在**（`write` 新建文件时打点在写之前）：
    // 没有 before 内容可快照，这是正常的 `unchanged`（界外路径已在上面单独出声，不混进这里）。
    范围 = scope.filter((rel) => 已跟踪.has(rel) || existsSync(join(cwd, rel)))
    if (范围.length === 0) return { ok: true, unchanged: true, files: 0, ...(skipped.length ? { skipped } : {}) }
  }
  const add = await runGit(shadowArgsOf( ['add', '-A', '--', ...范围, ...excludes]), { cwd, ...(env ? { env } : {}) })
  if (!add.ok) return { ok: false, reason: `git add 失败：${add.stderr.trim()}`, ...(skipped.length ? { skipped } : {}) }

  const staged = await runGit(shadowArgsOf( ['diff', '--cached', '--name-only', '-z']), { cwd, ...(env ? { env } : {}) })
  if (!staged.ok) return { ok: false, reason: `git diff 失败：${staged.stderr.trim()}`, ...(skipped.length ? { skipped } : {}) }
  const stagedFiles = staged.stdout.split('\0').filter((p) => p !== '')
  if (stagedFiles.length === 0 && input.allowEmpty !== true) {
    return { ok: true, unchanged: true, files: 0, ...(skipped.length ? { skipped } : {}) }
  }

  const commit = await runGit(
    shadowArgsOf( ['commit', '--quiet', ...(stagedFiles.length === 0 ? ['--allow-empty'] : []), '-m', label]),
    { cwd, ...(env ? { env } : {}) },
  )
  if (!commit.ok) return { ok: false, reason: `git commit 失败：${commit.stderr.trim()}`, ...(skipped.length ? { skipped } : {}) }
  const hash = await runGit(shadowArgsOf( ['rev-parse', 'HEAD']), { cwd, ...(env ? { env } : {}) })
  return {
    ok: true,
    ...(hash.ok ? { checkpoint: hash.stdout.trim() } : {}),
    files: stagedFiles.length,
    ...(skipped.length ? { skipped } : {}),
  }
}

/**
 * 影子仓库的**代价**（`G3-17` 第三格：把「打点不是免费的」这件事变成可看见的事实）。
 *
 * 上游（cline 文档）明写：超大仓库里 checkpoint **可能占用可观存储并拖慢**编辑。本仓此前
 * **没有任何可见面** —— 用户既看不到影子仓库多大、也不知道 `DALUO_SNAPSHOT=off` 能关。
 * 本函数给的就是那两个数：**快照条数 + 影子仓库字节数**（都现算，不引第二份状态）。
 *
 * **永不抛**（与引擎同一条纪律）：读不到就是 `ok:false + reason`，绝不把「看代价」变成新故障点。
 */
export interface SnapshotCost {
  ok: boolean
  /** 影子仓库里的快照条数（`git rev-list --count HEAD`；还没有提交 ⇒ 0）。 */
  checkpoints: number
  /** 影子仓库目录的字节数（递归求和；读不到算 0）。 */
  bytes: number
  reason?: string
}

/** 量一次代价（纯读；`env` 注入给判据）。 */
export async function snapshotCost(input: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<SnapshotCost> {
  const { cwd } = input
  const env = input.env
  const shadow = 影子目录(cwd, env)
  const count = await runGit(
    [`--git-dir=${shadow}`, 'rev-list', '--count', 'HEAD'],
    { cwd, ...(env ? { env } : {}) },
  )
  const bytes = await directoryBytes(shadow)
  if (!count.ok) {
    // 同 `listCheckpoints`（issue #38）：没有提交 = 正常空态（0 个快照），不是「致命错误」。
    const 空态 = await 影子仓库空态(cwd, env, shadow)
    if (空态.empty) return { ok: true, checkpoints: 0, bytes }
    // 仓库存在、有 HEAD 却读不出 history：这才是真故障，理由如实带出（**不假装**「0 个快照所以没代价」）
    return { ok: false, checkpoints: 0, bytes, reason: 空态.reason ?? count.stderr.trim() ?? '影子仓库不可用' }
  }
  const checkpoints = Number.parseInt(count.stdout.trim(), 10)
  return { ok: true, checkpoints: Number.isInteger(checkpoints) ? checkpoints : 0, bytes }
}

/**
 * 影子仓库当前是不是**正常空态**（不存在 / 存在但还没有首个提交）。
 *
 * 探测**不看 git 的文案**（它随 locale 变：中文环境里是「致命错误：不是 Git 仓库」）：
 * ①目录不存在 ⇒ 从未建过影子仓库（正常）；②目录在但 `rev-parse --git-dir` 失败 ⇒ 真故障；
 * ③仓库在、`rev-parse --verify HEAD` 失败 ⇒ 还没有提交（正常）。
 */
async function 影子仓库空态(
  cwd: string,
  env: NodeJS.ProcessEnv | undefined,
  shadow: string,
): Promise<{ empty: boolean; reason?: string }> {
  if (!existsSync(shadow)) return { empty: true }
  const probe = await runGit([`--git-dir=${shadow}`, 'rev-parse', '--git-dir'], { cwd, ...(env ? { env } : {}) })
  if (!probe.ok) return { empty: false, reason: probe.stderr.trim() || `影子仓库不可用：${shadow}` }
  const head = await runGit([`--git-dir=${shadow}`, 'rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, ...(env ? { env } : {}) })
  return head.ok ? { empty: false, reason: `快照列表读取失败（影子仓库有 HEAD 但 log 失败）：${shadow}` } : { empty: true }
}

/** 文件字节数（拿不到 = undefined，交给调用方按「不跳过」处理）。 */
async function fileSizeBytes(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size
  } catch {
    return undefined
  }
}

/**
 * 列快照（新 → 旧）。仓库不存在/不可用 → `ok:false`（**不抛**）。
 *
 * `dir` 总是回影子仓库的绝对路径：配了 `DALUO_SNAPSHOT_DIR` 之后它**不再**是
 * `<cwd>/.daluo/snapshots/shadow.git`，宿主得知道该去哪个卷上取（issue #8）。
 */
export async function listCheckpoints(input: {
  cwd: string
  limit?: number
  env?: NodeJS.ProcessEnv
  /** 额外算每个快照的改动文件数（宿主面用；人读的 `rewind ls` 不开）。 */
  withFiles?: boolean
  /** 读哪个库（缺省 `mutation`；回合改动卡读 `turn`）。 */
  库?: SnapshotStore
}): Promise<{ ok: boolean; checkpoints: CheckpointInfo[]; dir: string; reason?: string }> {
  const { cwd, env } = input
  const 库: SnapshotStore = input.库 ?? 'mutation'
  const dir = 影子目录(cwd, env, 库)
  const limit = input.limit ?? 50
  const shadowArgsOf = (rest: readonly string[]): string[] => shadowArgs(cwd, env, rest, 库)
  const withFiles = input.withFiles === true
  /**
   * 一次 git 往返拿全部（「每个快照再跑一次 diff-tree」在 50 条时就是 50 次进程，宿主轮询会疼）。
   * `--numstat` 的输出与 `--format` 交错：每条快照前一行是 `\x01` 开头的头，其余非空行是文件行。
   */
  // `\x01` 前缀**两种档都加**：解析是一个循环，头行与文件行只靠它区分——第一版只给
  // withFiles 档加前缀，于是普通档的每一行都被当成「文件行」丢掉，列表恒空（判据当场抓住）。
  const log = await runGit(
    shadowArgsOf( [
      'log', `-n${limit}`,
      ...(withFiles ? ['--numstat'] : []),
      '--format=%x01%H%x09%cI%x09%s',
    ]),
    { cwd, ...(env ? { env } : {}) },
  )
  if (!log.ok) {
    /**
     * **「还没有快照」是正常空态，不是故障**（issue #38）：`git log` 在两种正常情形下都会失败——
     * 影子仓库还没建（从未产生过快照）、或建了但还没有首个提交。此前直接把 git 的 stderr 原文
     * （本地化后是「致命错误：…」）当 reason 抛给用户，新用户第一次 `rewind ls` 就以为 rewind 坏了。
     * 这里显式探测，**不靠文案匹配**（git 输出随 locale 变）。
     */
    const 空态 = await 影子仓库空态(cwd, env, dir)
    if (空态.empty) return { ok: true, checkpoints: [], dir }
    return { ok: false, checkpoints: [], dir, reason: 空态.reason ?? log.stderr.trim() ?? '无快照或 git 不可用' }
  }
  const checkpoints: CheckpointInfo[] = []
  for (const line of log.stdout.split('\n')) {
    if (line.trim() === '') continue
    if (line.startsWith('\x01')) {
      const [hash = '', ts = '', ...rest] = line.slice(1).split('\t')
      const label = rest.join('\t')
      const seq = checkpointSeqOf(label)
      const turn = checkpointTurnOf(label)
      // 终点与起点**分开解**（后缀不同）：`checkpointTurnOf` 认不出 `#turnend=`，故两行都要
      const turnEnd = checkpointTurnEndOf(label)
      // 会话归属（决策 102）：旧点没有这个后缀 ⇒ `undefined`（服务端按「会话未知」兼容处理）
      const session = checkpointSessionOf(label)
      checkpoints.push({
        hash, ts, label,
        ...(seq !== undefined ? { seq } : {}),
        ...(turn !== undefined ? { turn } : {}),
        ...(turnEnd !== undefined ? { turnEnd } : {}),
        ...(session !== undefined ? { session } : {}),
        ...(withFiles ? { files: 0 } : {}),
      })
      continue
    }
    // 文件行（`12\t0\tpath` 或 `-\t-\t附件`）：只数行数，**不改**已 push 的条目引用
    const 当前 = checkpoints[checkpoints.length - 1]
    if (withFiles && 当前 !== undefined) 当前.files = (当前.files ?? 0) + 1
  }
  return { ok: true, checkpoints, dir }
}

/**
 * 回到某个快照：`path` 给了就**只恢复那一个路径**（opencode 的选择性 restore），否则整树。
 * **永不抛**；git 失败 → `ok:false + reason`。
 */
async function restoreCheckpointLocked(input: {
  cwd: string
  /** 快照 commit（`listCheckpoints` 给的 hash）。 */
  checkpoint: string
  /** 只恢复这个相对路径（缺省整树）。 */
  path?: string
  env?: NodeJS.ProcessEnv
  /**
   * 从哪个库恢复（缺省 `mutation`）。
   *
   * 回退链路（`session/revert.ts`）只用 `mutation`；回合卡的「撤销最后一轮」用的是**轮起点**
   * 快照（`turn` 库），它的哈希在回退库里不存在——认错了库会得到 `pathspec did not match`。
   */
  库?: SnapshotStore
}): Promise<RestoreResult> {
  const { cwd, checkpoint, env } = input
  const target = input.path === undefined || input.path === '' ? '.' : input.path
  const out = await runGit(
    shadowArgs(cwd, env, ['checkout', checkpoint, '--', target], input.库 ?? 'mutation'),
    { cwd, ...(env ? { env } : {}) },
  )
  return out.ok
    ? { ok: true, restored: target }
    : { ok: false, reason: `恢复失败：${out.stderr.trim()}` }
}

/**
 * 两份快照之间的逐文件增删（`spec/web-turn-changes.md`：回合文件改动卡的服务端统计）。
 *
 * `to` 缺省 = **当前工作区**：为了把「这一轮新建、还没进任何快照的未跟踪文件」也算进来，
 * 用一个**临时 index**（`GIT_INDEX_FILE` 指到 tmp）先 `git add -A` 再 `git diff --cached <from>`——
 * **不动影子仓库的 index**（并发打点/回退共用它，碰它会串味）。
 * `paths` 给了就只看这些路径（回合卡只统计这一轮工具改过的文件，避免把 bash/外部改动算进来）。
 */
export interface SnapshotDiffFile {
  readonly path: string
  readonly added: number
  readonly removed: number
  /** git name-status 字母：A 新增 / M 修改 / D 删除（`--no-renames`：重命名拆成 A+D）。 */
  readonly status: 'A' | 'M' | 'D'
  /** 二进制（numstat 给 `-`）：行数不可数，按 0 报，页面自己标明。 */
  readonly binary?: boolean
}

export interface SnapshotDiffResult {
  readonly ok: boolean
  readonly files: readonly SnapshotDiffFile[]
  readonly reason?: string
  /** 超过上限被截断（按 path 排序取前 N 条）。 */
  readonly truncated?: boolean
}

/** 一次最多报多少文件（回合卡的消费方是页面，铺太多没有意义，也没人看得完）。 */
const SNAPSHOT_DIFF_MAX_FILES = 400

/** 解析 `git diff --numstat` 的输出（`added\tremoved\tpath`；二进制是 `-\t-\tpath`）。 */
function 解析Numstat(stdout: string): Map<string, { added: number; removed: number; binary: boolean }> {
  const out = new Map<string, { added: number; removed: number; binary: boolean }>()
  for (const line of stdout.split('\n')) {
    if (line === '') continue
    const 第一 = line.indexOf('\t')
    if (第一 < 0) continue
    const 第二 = line.indexOf('\t', 第一 + 1)
    if (第二 < 0) continue
    const 加 = line.slice(0, 第一)
    const 删 = line.slice(第一 + 1, 第二)
    const path = line.slice(第二 + 1)
    if (path === '') continue
    const binary = 加 === '-' || 删 === '-'
    out.set(path, {
      added: binary ? 0 : Number.parseInt(加, 10) || 0,
      removed: binary ? 0 : Number.parseInt(删, 10) || 0,
      binary,
    })
  }
  return out
}

/** 解析 `git diff --name-status` 的输出（`M\tpath`；`--no-renames` 之后只有 A/M/D）。 */
function 解析NameStatus(stdout: string): Map<string, 'A' | 'M' | 'D'> {
  const out = new Map<string, 'A' | 'M' | 'D'>()
  for (const line of stdout.split('\n')) {
    if (line === '') continue
    const 制表 = line.indexOf('\t')
    if (制表 < 0) continue
    const code = line.slice(0, 制表).charAt(0)
    const path = line.slice(制表 + 1)
    if (path === '') continue
    out.set(path, code === 'A' || code === 'D' ? code : 'M')
  }
  return out
}

export async function diffSnapshots(input: {
  cwd: string
  /** 变更前的快照（`listCheckpoints` 的 hash）。 */
  from: string
  /** 变更后的快照；缺省 = 当前工作区（含未跟踪文件，临时 index）。 */
  to?: string
  /** 只看这些路径；**空数组 = 明确没有路径**（返回空结果，不退化成全树）。 */
  paths?: readonly string[]
  env?: NodeJS.ProcessEnv
  /** 读哪个库（缺省 `mutation`；回合改动卡读 `turn`）。 */
  库?: SnapshotStore
}): Promise<SnapshotDiffResult> {
  const { cwd, env } = input
  const 库: SnapshotStore = input.库 ?? 'mutation'
  if (input.paths !== undefined && input.paths.length === 0) return { ok: true, files: [] }
  const 运行env = env ?? process.env
  const 路径参数 = input.paths === undefined ? [] : ['--', ...input.paths]
  const shadowArgsOf = (rest: readonly string[]): string[] => shadowArgs(cwd, env, rest, 库)

  const 收集 = async (numstat: GitOutcome, nameStatus: GitOutcome): Promise<SnapshotDiffResult> => {
    if (!numstat.ok) return { ok: false, files: [], reason: numstat.stderr.trim() || 'git diff 失败' }
    if (!nameStatus.ok) return { ok: false, files: [], reason: nameStatus.stderr.trim() || 'git diff 失败' }
    const 数 = 解析Numstat(numstat.stdout)
    const 状 = 解析NameStatus(nameStatus.stdout)
    const files: SnapshotDiffFile[] = []
    for (const [path, stat] of 数) {
      if (path === '.daluo' || path.startsWith('.daluo/')) continue
      const status = 状.get(path)
      files.push({ path, added: stat.added, removed: stat.removed, status: status ?? 'M', ...(stat.binary ? { binary: true } : {}) })
    }
    // name-status 里有、numstat 里没有的（极端情况，比如过滤规则不同）也如实带上 0/0
    for (const [path, status] of 状) {
      if (path === '.daluo' || path.startsWith('.daluo/')) continue
      if (数.has(path)) continue
      files.push({ path, added: 0, removed: 0, status })
    }
    files.sort((a, b) => a.path.localeCompare(b.path))
    const truncated = files.length > SNAPSHOT_DIFF_MAX_FILES
    return { ok: true, files: truncated ? files.slice(0, SNAPSHOT_DIFF_MAX_FILES) : files, ...(truncated ? { truncated: true } : {}) }
  }

  if (input.to !== undefined) {
    const numstat = await runGit(shadowArgsOf( ['-c', 'core.quotepath=false', 'diff', '--numstat', '--no-renames', input.from, input.to, ...路径参数]), { cwd, ...(env ? { env } : {}) })
    const nameStatus = await runGit(shadowArgsOf( ['-c', 'core.quotepath=false', 'diff', '--name-status', '--no-renames', input.from, input.to, ...路径参数]), { cwd, ...(env ? { env } : {}) })
    return 收集(numstat, nameStatus)
  }

  // 当前工作区：临时 index（copy 影子仓库既有 index 作为起点；没有就空 index）
  const 影子 = 影子目录(cwd, env)
  const 临时 = join(tmpdir(), `daluo-diff-${randomUUID()}.index`)
  try {
    await copyFile(join(影子, 'index'), 临时)
  } catch {
    // 没有 index（还没提交过）⇒ 空 index 起步，与 git 自己一样
  }
  try {
    const 带临时index = { ...运行env, GIT_INDEX_FILE: 临时 }
    let 范围: readonly string[] = input.paths ?? ['.']
    if (input.paths !== undefined) {
      // 被 .gitignore 忽略、又没进过任何快照的文件**加不进临时 index**（git add 会直接报错）：
      // 先按「已跟踪 or 未跟踪但没被忽略」过滤——与打点侧 `--exclude-standard` 同一口径，
      // 这类文件本来就不在任何快照里，撤不回去，也就不该出现在卡片的 +/− 里。
      const tracked = await runGit(shadowArgsOf( ['ls-files', '-z', '--', ...input.paths]), { cwd, ...(env ? { env } : {}) })
      const untracked = await runGit(shadowArgsOf( ['ls-files', '-o', '--exclude-standard', '-z', '--', ...input.paths]), { cwd, ...(env ? { env } : {}) })
      const 可入 = new Set([...(tracked.ok ? tracked.stdout.split('\0') : []), ...(untracked.ok ? untracked.stdout.split('\0') : [])].filter((p) => p !== ''))
      范围 = input.paths.filter((p) => 可入.has(p))
      if (范围.length === 0) return { ok: true, files: [] }
    }
    const add = await runGit(shadowArgsOf( ['add', '-A', '--', ...范围]), { cwd, env: 带临时index })
    // `git add` 失败时不要静默：这里返回 ok:false，调用方（回合卡）如实不显示数字
    if (!add.ok) return { ok: false, files: [], reason: add.stderr.trim() || 'git add 失败' }
    const numstat = await runGit(shadowArgsOf( ['-c', 'core.quotepath=false', 'diff', '--cached', '--no-renames', '--numstat', input.from, ...路径参数]), { cwd, env: 带临时index })
    const nameStatus = await runGit(shadowArgsOf( ['-c', 'core.quotepath=false', 'diff', '--cached', '--no-renames', '--name-status', input.from, ...路径参数]), { cwd, env: 带临时index })
    return 收集(numstat, nameStatus)
  } finally {
    await rm(临时, { force: true }).catch(() => undefined)
  }
}

/**
 * 哪些路径**当前**被 `.gitignore` 忽略（`spec/web-turn-changes.md` 决策 99）。
 *
 * 为什么要有它：回合卡是「这一轮动了项目的什么」，而**被忽略的路径按定义不是项目内容**——
 * 它们是构建产物、安装包暂存（`.scratch/win-<n>/…`，2026-12-06 进 .gitignore）、截图。
 * 曾经被快照收录、后来才被忽略的目录，删除时会以 90+ 条删除行冒充「已编辑」（2026-12-06 实测：
 * 用户第二次追问「.scratch 这种临时文件，为什么会展示呢」）。判据用 `git check-ignore` 而不是自己写
 * 匹配器：忽略语义（`!` 反选、目录后缀、多层 .gitignore）git 已经实现对了，抄一遍只会抄错。
 *
 * 口径四条：
 * - `--no-index`：**只看模式**，不看索引。要排掉的正是「进过快照（=在索引里）但现在被忽略」的路径，
 *   默认行为会把它们跳过（git 认为已跟踪就不算忽略），那就一条也排不掉；
 * - `--work-tree=<cwd>`：忽略规则从**工作区**读，不读影子仓库的；
 * - **得有个存在的仓当宿主**：`check-ignore` 不认裸目录（实测 `fatal: not a git repository`），
 *   所以先挑一个**已存在的**影子仓库，两个都没有就退到工作区自己的仓；
 * - **失败即不排**：git 缺席 / 报错时返回空集合 —— 宁可多显示几条，也不能因为一个可选增强把卡算没了。
 */
export async function 被忽略的路径(input: {
  cwd: string
  paths: readonly string[]
  env?: NodeJS.ProcessEnv
}): Promise<Set<string>> {
  const 结果 = new Set<string>()
  const 去重 = [...new Set(input.paths.filter((p) => p !== ''))]
  if (去重.length === 0) return 结果
  const 宿主库 = (['mutation', 'turn'] as const).find((库) => existsSync(影子目录(input.cwd, input.env, 库)))
  const 仓参数: readonly string[] =
    宿主库 === undefined
      ? []
      : [`--git-dir=${影子目录(input.cwd, input.env, 宿主库)}`, `--work-tree=${input.cwd}`]
  const 批大小 = 200 // 命令行长度上限：Windows CreateProcess 32k，200 条长路径也就 ~15k
  for (let i = 0; i < 去重.length; i += 批大小) {
    const 批 = 去重.slice(i, i + 批大小)
    // 路径走参数：`runGit` 的 execFile 不关 stdin，喂 `--stdin` 会一直等 EOF 直到超时；
    // 而 `-z` 又**只**能配 `--stdin`（实测 `fatal: -z only makes sense with --stdin`）⇒ 按行读，
    // 顺手关掉 `core.quotepath`（否则中文路径被转义，跟 diff 里的原样对不上）。
    const out = await runGit(
      [...仓参数, '-c', 'core.quotepath=false', 'check-ignore', '--no-index', '--', ...批],
      { cwd: input.cwd, ...(input.env ? { env: input.env } : {}) },
    )
    // 没有路径被忽略时 git 退出码是 1（不是错误）；空 stdout 就是「一条都没命中」
    for (const p of out.stdout.split('\n')) if (p !== '') 结果.add(p)
  }
  return 结果
}

/**
 * 并发安全入口（`G3-13` 第四条；硬约束④）：整条 git 序列按**影子仓库路径**串行。
 *
 * 原实现原样留在 `createCheckpointLocked`（body 一行未改），本函数只负责排队 ——
 * 取舍（排队 vs 拒绝、键为什么是影子仓库路径、进程内边界）见 `keyed-serial.ts` 的说明。
 */
export function createCheckpoint(input: Parameters<typeof createCheckpointLocked>[0]): Promise<CheckpointResult> {
  return byKey(影子目录(input.cwd, input.env, input.库), () => createCheckpointLocked(input))
}

/**
 * 同上。`restoreCheckpoint` 会写影子仓库的 index/worktree，与打点**同争用面** ⇒ 必须进同一把键锁，
 * 否则「并发 restore + 打点」仍会互相踩（只是那一格没被探针抓到，不表示不存在）。
 *
 * `listCheckpoints` **不进锁**：它只读 `git log`，不写 index；与 `commit` 撞上最多是读到旧列表
 * 或一次 `ok:false`（如实报出，不出声也不算丢东西）。
 */
export function restoreCheckpoint(input: Parameters<typeof restoreCheckpointLocked>[0]): Promise<RestoreResult> {
  return byKey(影子目录(input.cwd, input.env, input.库), () => restoreCheckpointLocked(input))
}
