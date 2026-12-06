/**
 * 回合文件改动卡（`spec/web-turn-changes.md`）的**服务端统计 + 撤销**。
 *
 * 为什么在服务端算（用户 2026-11-04 定稿：「按服务端算」）：+X −Y 必须来自**真 diff**，
 * 不是把 edit 输入的行数加起来——`write` 覆盖已有文件、`multiedit`、bash 里重定向
 * 都不在输入里，客户端算不准。真源是影子仓库（`workspace/snapshot.ts`）的快照：
 * 每条自动打点的 label 带 `#seq=<n>`（承载该批工具调用的 assistant 消息 seq），
 * 于是「这一轮从哪到哪」可以直接用 seq 对齐，不需要另存一份真相。
 *
 * 口径（写进 spec，别在别处再解释一遍）：
 * - **只看工具改过文件的路径**（`write`/`edit`/`multiedit` 的 `path`/`paths`，成功的才进；
 *   被拒的只计数不并进 +/−）——bash 重定向、外部编辑器改动**不算**（它们没有「这一轮的工具调用」可归因）；
 * - `before` = 这一轮助手 seq 范围内**最早**的快照；`after` = 全程**第一条 seq 更大**的快照；
 *   没有 after（= 最后一轮）就 diff 到**当前工作区**（含未跟踪的新文件，临时 index 算）；
 * - **按轮对齐**（有 `#turn=` 时）：左边界 = 这一轮的起点快照；右边界 = **这一轮的终点快照**（`#turnend=`，
 *   决策 100）——终点缺失（这一轮还在跑 / 旧版本打的点）才退回「下一轮起点」，再没有才退回当前工作区；
 * - 只允许撤销**最后一轮**（用户定稿）：后面回合还改过同一文件的话，整树回退会误伤。
 *
 * 只统计、不记录：本模块**不写**会话日志（一条事件都不追加），卡片是投影的呈现。
 */
import { rm } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import {
  被忽略的路径,
  diffSnapshots,
  listCheckpoints,
  restoreCheckpoint,
  type ThreadTurn,
  type ThreadView,
  EDIT,
  MULTIEDIT,
  WRITE_FILE,
  像跑偏的绝对路径,
  规范工具名,
} from '@daluo/core/internal'

/** 会改文件的工具（与 `workspace/mutation-checkpoint.ts` 的 `FILE_MUTATING` 同一组）。 */
const 文件工具: ReadonlySet<string> = new Set([WRITE_FILE, EDIT, MULTIEDIT])

/** 一「轮」在文件统计里的定位（从 thread 投影算；不携带内容，只带位置与路径）。 */
export interface 回合定位 {
  /** 发起这一轮的用户消息 seq；会话一开始没有用户消息时 = 0。 */
  readonly key: number
  readonly 首个助手seq: number
  readonly 最后助手seq: number
  /** 这一轮**成功**改文件的工具调用涉及的路径（原样，未规范化）。 */
  readonly 文件路径们: readonly string[]
  /** 这一轮被拒绝/失败的写文件工具调用数（权限 / Guardian / 工具失败）。 */
  readonly 被拒数: number
}

/** 从工具调用 input 里取路径（与引擎 `pathsOfInput`、自动打点同口径：`path` / `paths[]`）。 */
function 路径们Of(input: unknown): string[] {
  if (input === null || typeof input !== 'object') return []
  const 记录 = input as Record<string, unknown>
  const out: string[] = []
  if (typeof 记录['path'] === 'string' && 记录['path'] !== '') out.push(记录['path'])
  if (Array.isArray(记录['paths'])) {
    for (const p of 记录['paths']) if (typeof p === 'string' && p !== '') out.push(p)
  }
  return out
}

/** 某一轮的入参路径规范化成工作区相对路径的集合（决策 98 的归因凭据）。 */
function 相对路径集(cwd: string, 回合: 回合定位): Set<string> {
  const out = new Set<string>()
  for (const p of 回合.文件路径们) {
    const rel = 规范路径(cwd, p)
    if (rel !== undefined) out.add(rel)
  }
  return out
}

/** 把 thread 投影切成「轮」，并定位每轮的工具改文件动作（纯函数，判据直接测它）。 */
export function 定位回合(view: ThreadView): 回合定位[] {
  const out: 回合定位[] = []
  let 当前: { key: number; 助手seq们: number[]; 路径们: string[]; 被拒: number } = { key: 0, 助手seq们: [], 路径们: [], 被拒: 0 }
  const 收尾 = (): void => {
    if (当前.助手seq们.length === 0) return
    out.push({
      key: 当前.key,
      首个助手seq: Math.min(...当前.助手seq们),
      最后助手seq: Math.max(...当前.助手seq们),
      文件路径们: [...当前.路径们],
      被拒数: 当前.被拒,
    })
  }
  for (const turn of view.turns as readonly ThreadTurn[]) {
    if (turn.role === 'user') {
      /**
       * **动态注入不切轮**（决策 101）：`buildThread` 把 `context/injected` 也投影成 `role: 'user'`，
       * 但它不是用户说的话（同一个接口的 `source: 'context'` 就是干这个用的）。
       *
       * 拿它当轮键会和引擎**对不上号**：runner 打 `#turn=` / `#turnend=` 用的是用户消息 seq
       * （`最近用户seq`）。一轮里只要有注入（回忆/记忆/技能提示都会注入），视图里的最后一条
       * user 角色就是注入而非那句用户消息 ⇒ 起点终点全找不到 ⇒ 卡片退回「整个工作区」当右边界，
       * 一轮结束后别人写的文件、甚至开跑前就脏着的文件全算进这一轮（0.6.11 活体实测）。
       */
      if (turn.source !== 'context') {
        收尾()
        当前 = { key: turn.seq, 助手seq们: [], 路径们: [], 被拒: 0 }
      }
      continue
    }
    当前.助手seq们.push(turn.seq)
    for (const call of turn.toolCalls) {
      // 旧名归一：旧会话日志里的 `write_file` 也要算进「这一轮改过哪些文件」。
      if (!文件工具.has(规范工具名(call.toolName))) continue
      if (call.state === 'error') {
        当前.被拒 += 1
        continue
      }
      if (call.state !== 'done') continue
      当前.路径们.push(...路径们Of(call.input))
    }
  }
  收尾()
  return out
}

/** 把工具输入里的路径规范成「相对 cwd 的工作区路径」；工作区外的直接丢弃（不替用户统计别人的文件）。 */
function 规范路径(cwd: string, raw: string): string | undefined {
  const 绝对 = isAbsolute(raw) ? raw : resolve(cwd, raw)
  const rel = relative(cwd, 绝对)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
  if (rel === '.daluo' || rel.startsWith(`.daluo${sep}`)) return undefined
  return rel.split(sep).join('/')
}

export interface TurnChangeFile {
  readonly path: string
  readonly added: number
  readonly removed: number
  readonly status: 'A' | 'M' | 'D'
  readonly binary?: boolean
}

/**
 * **这一轮到底该报哪些文件**（`spec/web-turn-changes.md` 决策 98，2026-12-06 用户「只算本次的改动」）。
 *
 * 症状：一张卡写着「已编辑 353 个文件 +101768 −5599」，展开全是 `.scratch/win-0xx/*.png`「二进制」——
 * 那是这一轮**自己的 bash 命令**铺出来的安装包暂存目录：工作树确实变了，但没人「编辑」过它们。
 * 全量 diff 的口径分不清「工具改的文件」与「命令吐的产物」，于是产物把卡淹了。
 *
 * 口径（三条，够用且说得清）：
 * - **已有文件的改动（M/D）照旧全算**：bash 重定向、格式化、子代理改都进来（2026-12-04 的承诺，不倒退）；
 * - **新出现的文件（A）只算本轮工具写过的路径**：`write` / `edit` / `multiedit` 的入参就是归因凭据；
 *   `cp -r` / 构建器 / 截图脚本吐出来的新文件没有这份凭据，不进卡；
 * - **例外：这一轮压根没用过写工具**（审计轮、父会话只调子代理）⇒ 新文件全算，否则那种轮次会变成一张空卡
 *   （2026-12-04 的老抱怨）。此时**仍然排除二进制**：不可数的产物不该冒充文件改动。
 *
 * 顺带修好撤销：`undoable` 与撤销清单都走这份结果，产物不会再被「撤销本轮」删掉。
 */
export function 本轮该算的文件(
  files: readonly TurnChangeFile[],
  input: { readonly 工具路径: ReadonlySet<string>; readonly 用过写工具: boolean },
): TurnChangeFile[] {
  return files.filter((f) => {
    if (f.status !== 'A') return true
    if (input.工具路径.has(f.path)) return true
    return !input.用过写工具 && f.binary !== true
  })
}
/**
 * 这一轮**不算改动**的路径（纯函数，判据直接测它）。
 *
 * 两把筛子：
 * - 决策 99：当前被 `.gitignore` 忽略的路径（构建产物、安装包暂存、截图）—— 忽略语义由调用方先问 git；
 * - 决策 104：**跑偏的绝对路径**（工作区根上的 `C：Usersadmin…done` 那种）。宿主绝对路径被拼进 POSIX
 *   壳的命令串后，反斜杠被吃掉、整条路径塌成一个相对文件名落地，MSYS 再把非法冒号换成全角 —— 它不是
 *   「这一轮改了项目的什么」，而是「某条命令把路径写坏了」。既不该进卡的数字，也不该进撤销清单
 *   （撤销会把它按「本轮新建」删掉 —— 删对了文件，但理由不对：它压根不属于这一轮）。
 */
export function 剔除不算改动的路径(
  files: readonly TurnChangeFile[],
  被忽略: ReadonlySet<string>,
): TurnChangeFile[] {
  return files.filter((f) => !被忽略.has(f.path) && !像跑偏的绝对路径(f.path))
}

export interface TurnChangeTurn {
  /** 与 thread 投影的 key 对齐：发起这一轮的用户消息 seq（0 = 会话开头没有用户消息的那一轮）。 */
  readonly key: number
  readonly at?: string
  readonly files: readonly TurnChangeFile[]
  readonly added: number
  readonly removed: number
  /** 被拒绝/失败的写文件调用数（如实计数，不并进 +/−）。 */
  readonly denied: number
  /** 允不允许撤销：只允许最后一轮，且这一轮确实有净改动。 */
  readonly undoable: boolean
}

export interface TurnChangesResult {
  readonly ok: boolean
  readonly turns: readonly TurnChangeTurn[]
  /** 会话最后一轮的 key（`定位回合` 的最后一条；没有回合时 = -1）。 */
  readonly lastKey: number
  /** 影子仓库里带 seq 的快照条数（给页面解释「为什么没有卡」用）。 */
  readonly checkpointCount: number
  readonly reason?: string
}

interface 内部回合改动 {
  readonly 回合: 回合定位
  readonly before: string
  /** `before` 在**哪个库**里（撤销时得回同一个库 checkout，认错库 = `pathspec did not match`）。 */
  readonly before库: 'mutation' | 'turn'
  readonly files: readonly TurnChangeFile[]
}

/** 算每一轮的净改动（内部版：额外带 before 快照 hash，撤销要用）。 */
async function 内部计算(cwd: string, view: ThreadView, session?: string): Promise<{ ok: boolean; 改动们: 内部回合改动[]; lastKey: number; checkpointCount: number; reason?: string }> {
  const 回合们 = 定位回合(view)
  const lastKey = 回合们.length === 0 ? -1 : 回合们[回合们.length - 1]?.key ?? -1
  /**
   * **两个库分开读**（`SnapshotStore`）：回退库装 `#seq=`（只装文件类工具的路径），轮起点库存
   * `#turn=`（全树）。物理隔离的理由见 `workspace/snapshot.ts` 的 `SnapshotStore`——
   * 混在一个库里，回退的整树 checkout 会把全树快照收录的所有路径写回去。
   */
  const 回退快照 = await listCheckpoints({ cwd, limit: 1000 })
  if (!回退快照.ok) return { ok: false, 改动们: [], lastKey, checkpointCount: 0, reason: 回退快照.reason ?? '没有文件快照（DALUO_SNAPSHOT=off，或快照目录写不进去）' }
  const 轮起点快照 = await listCheckpoints({ cwd, limit: 1000, 库: 'turn' })
  // 轮起点库读不了 ⇒ 如实说不出话（旧口径还能算，但「bash 改的文件」这一档会漏——宁可报不出，不报错数）
  if (!轮起点快照.ok) return { ok: false, 改动们: [], lastKey, checkpointCount: 0, reason: 轮起点快照.reason ?? '轮起点快照不可用' }
  /**
   * **一条快照都没有 ⇒ 算不出改动**（不是「0 改动」）：净改动要拿 before 基线去 diff，
   * 没有基线就没有数字。`listCheckpoints` 把「还没有快照」归成正常空态（issue #38，CLI 那面不报错），
   * 所以这里必须自己判空——否则会落进下面的「快照里没有会话位置」分支，返回 `ok: true` 加一句
   * 关于「旧快照/手工打点」的解释，而真实原因是「压根没打过点」。
   */
  if (回退快照.checkpoints.length === 0 && 轮起点快照.checkpoints.length === 0) {
    return { ok: false, 改动们: [], lastKey, checkpointCount: 0, reason: '还没有任何快照（这个项目还没打过点：跑一轮工具就会自动打点）' }
  }
  const 带seq = 回退快照.checkpoints.filter((cp) => cp.seq !== undefined).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  /**
   * **轮起点**（`#turn=`，`spec/web-turn-changes.md` 演进节）：按「这一轮从哪一刻开始」对齐。
   * 有它就**不**再看 `文件路径们`（那是旧口径的路径白名单），于是 bash / 子代理改的文件也算进来。
   */
  const 带turn = 轮起点快照.checkpoints.filter((cp) => cp.turn !== undefined).sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0))

  /**
   * **回合终点**（`#turnend=`，决策 100）：这一轮**结束的那一刻**。用它当窗口的右边界。
   *
   * 不排序、直接按「新 → 旧」找：一轮可以结束不止一次（`task_wait` 让出等待后宿主续跑，
   * 没有新的用户消息 ⇒ 轮键不变），那时要的是**最后一次**终点，而 `listCheckpoints` 天然新到旧。
   * 只解 `#turnend=`（`checkpointTurnOf` 认不出这个后缀）⇒ 它与 `带turn`（起点）互不混入。
   */
  const 带turnEnd = 轮起点快照.checkpoints.filter((cp) => cp.turnEnd !== undefined)
  if (带seq.length === 0 && 带turn.length === 0) {
    return { ok: true, 改动们: [], lastKey, checkpointCount: 0, reason: '快照里没有会话位置（旧快照 / 手工打点），算不出属于哪一轮' }
  }
  /** 本会话的轮键集合：只认**这些**轮起点（子代理会话的轮号与父会话会撞（都从 0/1 起），不能拿来当边界）。 */
  const 本会话轮键 = new Set(回合们.map((r) => r.key))
  /**
   * 这个点算不算**本会话**的（决策 102）。
   *
   * 轮键是「发起这一轮的用户消息 seq」，而**每条会话的用户消息都从 2 起**——同一工作区开三条会话，
   * 轮起点库里就有三条 `#turn=2`、三条 `#turnend=2`（影子仓库是按工作区共享的）。只按数字找，
   * 「这一轮的终点」会认领到**别的会话**的同号终点：活体实测旧会话的卡片把后一条会话写的文件算了进来。
   * 旧点没有 `#sess=`（决策 101 之前打的）⇒ 不知道属于谁 ⇒ 一律放行（兼容不倒退）。
   */
  const 属于本会话 = (cp: { readonly session?: string }): boolean =>
    cp.session === undefined || session === undefined || cp.session === session

  const 改动们: 内部回合改动[] = []
  for (const 回合 of 回合们) {
    const 起点 = 带turn.find((cp) => cp.turn === 回合.key && 属于本会话(cp))
    if (起点 !== undefined) {
      /**
       * 右边界（决策 100）：**本轮的终点快照**优先。它才是「这一轮到哪一刻为止」的真答案——
       * 拿「下一轮起点」当边界会多算一段空档，拿「当前工作区」当边界则会把回合结束后**别的会话**
       * 写进工作区的文件算进这一轮（2026-12-06 真机：一轮 20:31 结束，卡片里列着 20:53 之后别的
       * 会话提交的 spec 文件）。终点缺失（这一轮还在跑 / 旧版本打的点）才退回后两种兜底。
       */
      // **终点必须比起点新**（时间只会往前走）：同一份列表是「新 → 旧」，用下标比先后不额外跑 git。
      // 这条不只是防御：子代理会话的轮号与父会话会撞（都从 0/1 起），一个**早于本轮起点**的
      // `#turnend=1` 属于别人，拿它当右边界会把这一轮截断成半张卡。
      const 起点序 = 轮起点快照.checkpoints.indexOf(起点)
      const 终点 = 带turnEnd.find((cp) => cp.turnEnd === 回合.key && 属于本会话(cp) && 轮起点快照.checkpoints.indexOf(cp) < 起点序)
      // 兜底一：**本会话**下一个轮起点；兜底二：没有下一个 ⇒ 当前工作区（含未跟踪的新文件）
      const 下一 = 带turn.find((cp) => (cp.turn ?? 0) > 回合.key && 本会话轮键.has(cp.turn ?? -1) && 属于本会话(cp))
      const 右边界 = 终点 ?? 下一
      const 全量 = await diffSnapshots({ cwd, 库: 'turn', from: 起点.hash, ...(右边界 !== undefined ? { to: 右边界.hash } : {}) })
      if (!全量.ok) continue // 如实不显示，而不是报 0
      const 原样: TurnChangeFile[] = 全量.files.map((f) => ({
        path: f.path,
        added: f.added,
        removed: f.removed,
        status: f.status,
        ...(f.binary === true ? { binary: true } : {}),
      }))
      // 决策 98：全量 diff 会把这一轮自己命令吐的产物也算进来 ⇒ 新文件要能归因到工具（见函数注释）
      const 全量文件 = 本轮该算的文件(原样, { 工具路径: 相对路径集(cwd, 回合), 用过写工具: 回合.文件路径们.length > 0 })
      if (全量文件.length === 0 && 回合.被拒数 === 0) continue
      改动们.push({ 回合, before: 起点.hash, before库: 'turn', files: 全量文件 })
      continue
    }
    if (回合.文件路径们.length === 0) continue
    const before = 带seq.find((cp) => (cp.seq ?? 0) >= 回合.首个助手seq && (cp.seq ?? 0) <= 回合.最后助手seq)
    if (before === undefined) continue // 这一轮没有自动打点（快照关/工具没走 dispatch）⇒ 不编数字
    const after = 带seq.find((cp) => (cp.seq ?? 0) > 回合.最后助手seq)
    const 相对们 = [...new Set(回合.文件路径们.map((p) => 规范路径(cwd, p)).filter((p): p is string => p !== undefined))]
    if (相对们.length === 0) continue
    const diff = await diffSnapshots({
      cwd,
      from: before.hash,
      ...(after !== undefined ? { to: after.hash } : {}),
      paths: 相对们,
    })
    if (!diff.ok) continue // 如实不显示，而不是报 0
    const files: TurnChangeFile[] = diff.files.map((f) => ({
      path: f.path,
      added: f.added,
      removed: f.removed,
      status: f.status,
      ...(f.binary === true ? { binary: true } : {}),
    }))
    if (files.length === 0 && 回合.被拒数 === 0) continue
    改动们.push({ 回合, before: before.hash, before库: 'mutation', files })
  }
  /**
   * **被 `.gitignore` 忽略的路径不算改动**（决策 99；用户第二次追问「.scratch 这种临时文件为什么
   * 会展示呢，不用吧」）。一次算清、两处口径共用：卡片的数字与列表都不再出现它们。
   *
   * 为什么放在最后而不是塞进 `本轮该算的文件`：忽略判断要问 git（`.gitignore` 语义不是能自己抄对的
   * 东西），而那是个异步调用；纯函数留在纯函数里，这里只做「批量问一次、过滤、丢掉空轮」。
   */
  const 被忽略 = await 被忽略的路径({ cwd, paths: 改动们.flatMap((项) => 项.files.map((f) => f.path)) })
  const 过滤后 = 改动们
    .map((项) => ({ ...项, files: 剔除不算改动的路径(项.files, 被忽略) }))
    // 不算改动的路径全剔掉之后这一轮就没内容了 ⇒ 与「零改动」同待遇：不画空卡（除非有被拒，那要说）
    .filter((项) => 项.files.length > 0 || 项.回合.被拒数 > 0)
  return { ok: true, 改动们: 过滤后, lastKey, checkpointCount: 回退快照.checkpoints.length + 轮起点快照.checkpoints.length }
}

/** 给页面用的整份结果（不含 before 快照 hash）。 */
export async function computeTurnChanges(input: { cwd: string; view: ThreadView; session?: string }): Promise<TurnChangesResult> {
  const 算 = await 内部计算(input.cwd, input.view, input.session)
  const turns: TurnChangeTurn[] = 算.改动们.map((项) => {
    const added = 项.files.reduce((sum, f) => sum + f.added, 0)
    const removed = 项.files.reduce((sum, f) => sum + f.removed, 0)
    return {
      key: 项.回合.key,
      files: 项.files,
      added,
      removed,
      denied: 项.回合.被拒数,
      undoable: 项.回合.key === 算.lastKey && 项.files.length > 0,
    }
  })
  return {
    ok: 算.ok,
    turns,
    lastKey: 算.lastKey,
    checkpointCount: 算.checkpointCount,
    ...(算.reason !== undefined ? { reason: 算.reason } : {}),
  }
}

export interface 撤销结果 {
  readonly ok: boolean
  readonly restored: readonly string[]
  readonly removed: readonly string[]
  readonly reason?: string
  readonly 原因码?: 'not-last' | 'no-changes' | 'no-checkpoint' | 'running'
}

/** 撤销一个回合对文件的改动（**只允许最后一轮**；用户 2026-11-04 定稿）。 */
export async function undoLastTurn(input: { cwd: string; view: ThreadView; key: number }): Promise<撤销结果> {
  const { cwd, view, key } = input
  const 算 = await 内部计算(cwd, view)
  if (!算.ok) return { ok: false, restored: [], removed: [], 原因码: 'no-checkpoint', ...(算.reason !== undefined ? { reason: 算.reason } : {}) }
  if (key !== 算.lastKey) return { ok: false, restored: [], removed: [], 原因码: 'not-last', reason: '只允许撤销最后一轮（后面还有回合改动过文件）' }
  const 目标 = 算.改动们.find((项) => 项.回合.key === key)
  if (目标 === undefined || 目标.files.length === 0) return { ok: false, restored: [], removed: [], 原因码: 'no-changes', reason: '这一轮没有可撤销的文件改动' }

  const restored: string[] = []
  const removed: string[] = []
  for (const file of 目标.files) {
    const 绝对 = resolve(cwd, file.path)
    const rel = relative(cwd, 绝对)
    if (rel.startsWith('..') || isAbsolute(rel)) return { ok: false, restored, removed, reason: `路径在工作区外，拒绝撤销：${file.path}` }
    if (file.status === 'A') {
      // 这一轮新建的文件：before 里没有它，checkout 恢复不了（也删不掉），只能移除文件本身
      try {
        await rm(绝对, { force: true })
        removed.push(file.path)
      } catch (error) {
        return { ok: false, restored, removed, reason: `删除 ${file.path} 失败：${error instanceof Error ? error.message : String(error)}` }
      }
      continue
    }
    const 恢复 = await restoreCheckpoint({ cwd, checkpoint: 目标.before, path: file.path, 库: 目标.before库 })
    if (!恢复.ok) return { ok: false, restored, removed, reason: `恢复 ${file.path} 失败：${恢复.reason ?? '未知原因'}` }
    restored.push(file.path)
  }
  return { ok: true, restored, removed }
}
