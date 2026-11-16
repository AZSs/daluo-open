/**
 * **消息级 revert**（`spec/workspace-rewind.md` 演进「消息级回退」；`TODO.md` 的 `G3-14`）。
 *
 * 上游（sirius `session/revert.ts`、claude code / gemini 的 `/rewind`）给的是**消息粒度**的回退：
 * 「回到某条消息」= **文件 + 对话一起回到那一刻**。本仓此前只有两条**各自为政**的路：
 * - 文件侧 `daluo rewind to <hash>`（**hash 寻址**——用户说不出「哪条消息对应哪个 hash」）；
 * - 对话侧 `daluo session fork --at <seq>`（只动对话，文件不动）。
 *
 * **本片补的那件事**：把两侧**对齐**。做法不是新造一套真相，而是**让快照记住自己对应会话的哪一刻**
 * （打点时把 `#seq=<n>` 写进 label，`workspace/snapshot.ts`）——于是「回到第 N 条消息」可以一次算出来。
 *
 * ## 对齐规则（本片的核心语义）
 *
 * 目标 `toSeq` 那一刻的文件状态 = **`seq > toSeq` 里「最早」的那条快照**的内容：
 *
 * - 快照打在**变更之前**（`mutation-checkpoint.ts` 的取舍：打在之后 = 撤销不了这次改动）
 *   ⇒ 它拍的正是「那批工具开始动手之前」的磁盘，也就是**会话走到那一刻时的磁盘**；
 * - `toSeq` 之后**一条快照都没有** ⇒ **没有文件类工具改过文件**（名单见 `workspace/mutation-checkpoint.ts` 的文件类工具闭集）
 *   ⇒ 文件本就无需恢复。这不是错误，返回 `fileRestoreSkipped` **如实说明**（不静默、也不假装恢复了）。
 *
 * ## 与上游的两处有意不同（如实记）
 *
 * - **不销毁历史**：真相是 append-only 事件日志（`spec/session-events.md`）。回退 = 把**前缀 fork 成新会话**
 *   （复用 `forkSession`），**源会话逐字节不动**。于是上游的 `unrevert` 在本仓**不需要**：没有任何东西被销毁，
 *   想回去继续用源就行。
 * - **不做 `cleanup`**：物理回收的通道是 compaction / reclaim（`spec/compaction.md`）——不在这里另开一条
 *   「删历史」的路，否则「已写事件永不改」这条硬规则就破了一个口子。
 *
 * ## 边界（如实记，防被当成缺口）
 *
 * 快照只覆盖**文件类工具**（名单见 `mutation-checkpoint.ts` 的文件类工具闭集）。`bash` 命令、手工编辑、别的进程改的文件
 * **不在其中** —— 与 claude code / gemini 明写的同款边界（"rewind 覆盖不到 Bash 命令造成的改动"）。
 */
import { EventLog } from './event-log.ts'
import { forkSession, LifecycleUserError, selfContainedBoundaries } from './lifecycle.ts'
import type { InterruptedCall } from './recovery.ts'
import { listCheckpoints, restoreCheckpoint } from '../workspace/snapshot.ts'

export interface RevertToMessageOptions {
  /** 源会话日志（**只读**：回退不改它一个字）。 */
  sourceFile: string
  /** 回到哪一刻（源 seq；必须是**回合边界**——上游口径 "completed-turn prefix"）。 */
  toSeq: number
  /** 新会话文件（对话前缀的副本；不得已存在——不覆盖既有会话）。 */
  newFile: string
  /** 影子快照所在的 workspace（文件侧回退用）。 */
  cwd: string
  /** 注入环境（判据用；不给走进程 env）。 */
  env?: NodeJS.ProcessEnv
  /** 出生记录的 ts（判据注入固定值）。 */
  now?: () => string
}

export interface RevertToMessageResult {
  /** 新会话文件（对话已回到 `toSeq`，文件已回到那一刻）。 */
  forkFile: string
  /** 源会话文件（**逐字节未变**）。 */
  sourceFile: string
  toSeq: number
  /** 文件侧的结果（没恢复时是 `undefined`，原因见 `fileRestoreSkipped`）。 */
  fileRestore?: { checkpoint: string; checkpointSeq: number; label: string; restored: string }
  /** 为什么**没动**文件（如实记，绝不静默；缺省 undefined = 真恢复了）。 */
  fileRestoreSkipped?: string
  /**
   * 被撤销的那一步**原本要跑**的调用（上游 `G3-16`「重新提议原工具调用」）——来自 checkpoint 记下的
   * **会话位置**那条 `message/assistant` 的 tool-call 块。空 = 那条快照没有工具调用（或没有位置）。
   *
   * 有了它，「重跑 / 修改 / 忽略」才是**可执行的选择**：用户看得见原调用与**原参数**。
   * **本仓不自己执行它**：执行路径只有一条（dispatch + 权限闸），在这里另开一条会绕过权限与会话真相。
   */
  reproposed: readonly InterruptedCall[]
}

/** `seq > toSeq` 里最早的那条快照（没有 ⇒ undefined）。列表按新→旧给，故取**最后一个**匹配。 */
function 最早的后继快照<T extends { seq?: number }>(checkpoints: readonly T[], toSeq: number): T | undefined {
  const 后继 = checkpoints.filter((c) => c.seq !== undefined && c.seq > toSeq)
  return 后继.at(-1)
}

/**
 * 回退计划的**闭集**（`G3-44`，`spec/workspace-rewind.md` 演进「事先可查」）：
 * 用户此前**只能按下去才知道**能不能回（越界 / 回合中间 / 快照缺失都是**抛错**）。
 * 现在先给一份**只读**的计划：能不能回、回的时候文件侧会怎样。
 *
 * **与上游闭集的对照（如实记）**：上游有 `covered_by_compact`（历史被压缩覆盖）这一态 ——
 * 本仓**没有**：真相是 append-only，回退 = 前缀 fork，压缩只影响**投影**、不改历史 ⇒ 那个态在本仓不可达。
 * 于是这里的三态是 `boundary` / `mid-turn` / `out-of-range`。
 */
export type RevertTargetStatus = 'boundary' | 'mid-turn' | 'out-of-range'

/**
 * 文件侧会走哪条路（本仓的「策略」闭集；对话侧**永远**是前缀 fork —— 源会话逐字节不动）：
 * - `restore-to-checkpoint`：`toSeq` 之后有快照 ⇒ 文件会被恢复到那一刻；
 * - `no-file-change`：`toSeq` 之后**没有**文件类工具改过 ⇒ 文件不动（不是失败）；
 * - `shadow-unavailable`：影子快照不可用（git 缺失 / 非 git 仓 / 从没打过点）⇒ 文件不动、**如实说**。
 */
export type RevertFileStrategy = 'restore-to-checkpoint' | 'no-file-change' | 'shadow-unavailable'

export interface RevertPlan {
  toSeq: number
  status: RevertTargetStatus
  /** 只有 `status === 'boundary'` 时它才「会发生」；其余态给出来只是为了让界面能一次说清。 */
  strategy: RevertFileStrategy
  /** 人话（越界 / 落在回合中间附最近合法锚点 / 文件侧会怎样）。 */
  detail: string
  /** `restore-to-checkpoint` 时那条快照。 */
  checkpoint?: { hash: string; seq: number; label: string }
  /** `mid-turn` 时给最近的两个合法锚点（直接改 `--to` 就能用）。 */
  nearestAnchor?: { before?: number; after?: number }
}

export interface RevertPlanOptions {
  /** 源会话日志（**只读**：只 `restore` 读一遍，不写一个字节）。 */
  sourceFile: string
  toSeq: number
  /** 影子快照所在的 workspace（只 `list`，不 restore）。 */
  cwd: string
  env?: NodeJS.ProcessEnv
}

/** 一次读齐「计划」需要的东西（日志 + 边界 + 快照表），供逐条 seq 的计划复用。 */
async function 计划素材(sourceFile: string, cwd: string, env: NodeJS.ProcessEnv | undefined) {
  const events = (await EventLog.restore(sourceFile)).snapshot()
  const lastSeq = events.length === 0 ? 0 : events[events.length - 1]!.seq
  const boundaries = new Set(selfContainedBoundaries(events))
  const { ok, checkpoints, reason } = await listCheckpoints({ cwd, ...(env ? { env } : {}) })
  return { events, lastSeq, boundaries, ok, checkpoints, reason }
}

function 某一条(t: Awaited<ReturnType<typeof 计划素材>>, toSeq: number): RevertPlan {
  const { lastSeq, boundaries, ok, checkpoints, reason } = t
  if (!Number.isInteger(toSeq) || toSeq < 1 || toSeq > lastSeq) {
    return { toSeq, status: 'out-of-range', strategy: 'no-file-change', detail: `越界：源日志 seq 范围 [1, ${lastSeq}]` }
  }
  if (!boundaries.has(toSeq)) {
    const before = [...boundaries].filter((s) => s < toSeq).sort((a, b) => b - a)[0]
    const after = [...boundaries].filter((s) => s > toSeq).sort((a, b) => a - b)[0]
    return {
      toSeq,
      status: 'mid-turn',
      strategy: 'no-file-change',
      detail: '落在回合中间（该处有工具调用尚未拿到结果）——回退锚点必须落在**回合边界**上',
      ...(before === undefined && after === undefined ? {} : { nearestAnchor: { ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) } }),
    }
  }
  if (!ok || checkpoints.length === 0) {
    /**
     * 「列表读不出来」与「读得出来但一条都没有」在**这一件事上等价**：都没有 before 基线，
     * 真回退时文件动不了。但**原因不同、措辞必须不同**——`listCheckpoints` 把「还没有快照」
     * 归成正常空态（issue #38：CLI 第一次 `rewind ls` 不该看到致命错误），于是这里不能再拿
     * `!ok` 当唯一判据：空表落进 else 会说出「这一条之后没有工具改过文件」——那是一句**假话**
     * （不是没改过，是根本没打过点）。
     */
    const 为何 = ok ? '还没有任何快照（这个项目还没打过点：带写工具跑一轮会自动打点）' : `影子快照不可用（${reason ?? '未知原因'}）`
    return { toSeq, status: 'boundary', strategy: 'shadow-unavailable', detail: `${为何}——真回退时**文件不动**` }
  }
  const 目标快照 = 最早的后继快照(checkpoints, toSeq)
  if (目标快照 === undefined || 目标快照.seq === undefined) {
    return { toSeq, status: 'boundary', strategy: 'no-file-change', detail: '这一条之后没有工具改过文件 ⇒ 真回退时**文件不动**（不是失败）' }
  }
  return {
    toSeq,
    status: 'boundary',
    strategy: 'restore-to-checkpoint',
    detail: `真回退时文件会恢复到快照 ${目标快照.hash.slice(0, 8)} 那一刻`,
    checkpoint: { hash: 目标快照.hash, seq: 目标快照.seq, label: 目标快照.label },
  }
}

/** **只读**：这一条消息能不能当回退锚点、真回退时文件侧会怎样。**永不抛**（不可回也是一种结果）。 */
export async function planRevert(opts: RevertPlanOptions): Promise<RevertPlan> {
  return 某一条(await 计划素材(opts.sourceFile, opts.cwd, opts.env), opts.toSeq)
}

/** **只读**：逐条 seq 的计划（`boundary` = 可回退锚点，其余见 `detail`）。 */
export async function planRevertAnchors(opts: { sourceFile: string; cwd: string; env?: NodeJS.ProcessEnv }): Promise<RevertPlan[]> {
  const t = await 计划素材(opts.sourceFile, opts.cwd, opts.env)
  const out: RevertPlan[] = []
  for (let seq = 1; seq <= t.lastSeq; seq += 1) out.push(某一条(t, seq))
  return out
}

/**
 * 把「文件 + 对话」一起回到第 `toSeq` 条消息那一刻。
 *
 * **先校验、后副作用**（判据钉着）：`toSeq` 越界/不在回合边界上时**一个字节都不动**（不恢复文件、
 * 也不留半截新会话）——用户错误不该以「世界被改了一半」收场。
 */
/** 取「会话位置 seq」那条 `message/assistant` 里的 tool-call（单一来源 = 事件日志本体）。 */
function callsAtSeq(events: readonly { seq: number; type: string }[], seq: number): InterruptedCall[] {
  const 命中 = events.find((e) => e.seq === seq)
  if (命中 === undefined || 命中.type !== 'message/assistant') return []
  const content = (命中 as { content?: readonly { type: string; toolCallId?: string; toolName?: string; input?: unknown }[] }).content ?? []
  const out: InterruptedCall[] = []
  for (const part of content) {
    if (part.type !== 'tool-call') continue
    out.push({ toolCallId: part.toolCallId ?? '', toolName: part.toolName ?? '', input: part.input })
  }
  return out
}

export async function revertToMessage(opts: RevertToMessageOptions): Promise<RevertToMessageResult> {
  // ① 校验（纯读）：越界 / 回合边界 —— 复用 fork 的既有校验口径（单一来源，不另写一套）
  const source = await EventLog.restore(opts.sourceFile)
  const events = source.snapshot()
  if (events.length === 0) {
    throw new LifecycleUserError(`revertToMessage: 源日志 "${opts.sourceFile}" 是空会话（没有可回退的历史）`)
  }
  const lastSeq = events[events.length - 1]!.seq
  if (!Number.isInteger(opts.toSeq) || opts.toSeq < 1 || opts.toSeq > lastSeq) {
    throw new LifecycleUserError(`revertToMessage: --to ${opts.toSeq} 越界（源日志 seq 范围 [1, ${lastSeq}]）`)
  }
  const boundaries = selfContainedBoundaries(events)
  if (!boundaries.includes(opts.toSeq)) {
    const before = [...boundaries].reverse().find((seq) => seq < opts.toSeq)
    const after = boundaries.find((seq) => seq > opts.toSeq)
    throw new LifecycleUserError(
      `revertToMessage: --to ${opts.toSeq} 落在回合中间（该处有工具调用尚未拿到结果）——回退锚点必须落在回合边界上` +
        `（上游口径 "completed-turn prefix"）。最近的合法锚点：` +
        `${before === undefined ? '前方无（只能从更早的边界起）' : before} / ${after === undefined ? '后方无（源到此为止）' : after}`,
    )
  }
  // ② 文件侧：`toSeq` 之后最早的那条快照 = 那一刻的磁盘
  const { ok, checkpoints, reason } = await listCheckpoints({ cwd: opts.cwd, ...(opts.env ? { env: opts.env } : {}) })
  let fileRestore: RevertToMessageResult['fileRestore']
  let fileRestoreSkipped: string | undefined
  if (!ok || checkpoints.length === 0) {
    // 同 `某一条`：空表（还没有任何快照）与读不出来都等于「没有 before 基线」，文件不动；
    // 但文案要区分——落进 else 那句「seq N 之后没有工具改过文件」在从没打过点时会骗人。
    fileRestoreSkipped = ok
      ? '还没有任何快照（这个项目还没打过点）——文件未动'
      : `影子快照不可用（${reason ?? '未知原因'}）——文件未动`
  } else {
    const 目标快照 = 最早的后继快照(checkpoints, opts.toSeq)
    if (目标快照 === undefined || 目标快照.seq === undefined) {
      fileRestoreSkipped =
        `seq ${opts.toSeq} 之后没有工具改过文件（快照只覆盖文件类工具：闭集在 mutation-checkpoint.ts 里）——文件未动`
    } else {
      const back = await restoreCheckpoint({
        cwd: opts.cwd, checkpoint: 目标快照.hash, ...(opts.env ? { env: opts.env } : {}),
      })
      if (!back.ok) {
        // 文件侧失败 → **不继续 fork**（否则用户以为「都回退了」，其实文件没回）
        throw new LifecycleUserError(
          `revertToMessage: 文件回退失败（快照 ${目标快照.hash.slice(0, 8)}）：${back.reason ?? '未知原因'}` +
            `——会话**未**分叉、文件保持原样，可稍后重试`,
        )
      }
      fileRestore = {
        checkpoint: 目标快照.hash,
        checkpointSeq: 目标快照.seq,
        label: 目标快照.label,
        restored: back.restored ?? '.',
      }
    }
  }

  // ③ 对话侧：把 [1..toSeq] 的前缀 fork 成新会话（源不动）
  try {
    await forkSession({
      sourceFile: opts.sourceFile, atSeq: opts.toSeq, newFile: opts.newFile,
      ...(opts.now ? { now: opts.now } : {}),
    })
  } catch (error) {
    // 文件已回、对话没分叉 —— 必须说清「世界现在是什么状态」，否则用户以为什么都没发生
    throw new LifecycleUserError(
      `revertToMessage: 对话分叉失败（${error instanceof Error ? error.message : String(error)}）` +
        `——**文件已回到快照 ${fileRestore?.checkpoint.slice(0, 8) ?? '(未动)'}**，但新会话没造出来；` +
        `源会话仍完整，可稍后重试（新会话文件名换一个）`,
    )
  }

  return {
    forkFile: opts.newFile, sourceFile: opts.sourceFile, toSeq: opts.toSeq,
    // 被撤销的那一步原本要跑什么（`G3-16` 的「重新提议」）——快照记的位置 = 那条 assistant 消息的 seq
    reproposed: fileRestore === undefined ? [] : callsAtSeq(events, fileRestore.checkpointSeq),
    ...(fileRestore ? { fileRestore } : {}),
    ...(fileRestoreSkipped !== undefined ? { fileRestoreSkipped } : {}),
  }
}
