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
  if (!ok) {
    // 影子仓库不可用（git 缺失 / 还不是 git 仓库 / 从没打过点）：**如实说**，不假装恢复了文件
    fileRestoreSkipped = `影子快照不可用（${reason ?? '未知原因'}）——文件未动`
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
