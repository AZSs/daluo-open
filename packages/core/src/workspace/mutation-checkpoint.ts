/**
 * 文件变更**之前**的自动打点（P0-8 第二片）：只要这一批里要跑 `write` / `edit` / `multiedit`，
 * 就先把**变更前**的状态快照下来。
 *
 * **为什么是「之前」而不是「之后」**（这一步想错会让整个功能没意义）：快照记录的是「那一时刻的磁盘」。
 * 若在变更**之后**打点，回退到它**撤销不了这次改动**（它本身就含改后的内容）——而「改坏了要回退」正是
 * 本功能的全部意义。打在**之前**才有「撤销这一步」的语义；顺带还覆盖了「工具写到一半失败」那种半成品。
 *
 * **落点选在 dispatch step（内联），不走插件/决策点**——先例是 `recordFileState`（`tool-dispatch.ts:265`）：
 * 同属**harness 内部**行为（无第三方要拦它），内联一处比"新 entry + assembly 输入 + CLI 装配"三处小得多。
 * 顺带：`executeCall` 拿不到 cwd（它的第一参是决策 Context），而 dispatch step 有 `ctx.workspace?.cwd`
 * ——这也决定了落点只能是 step。
 *
 * **三条纪律**（与引擎的「永不抛」配套）：
 * ①**不打扰主流程**：调用方 `await` 它，但它**永不抛**（引擎保证 + 这里再兜一层）；失败只如实返回，不改变工具结果
 *   ——但**必须出声**（`sideChannelWarn`）：调用方丢弃返回值，不出声就等于「用户以为能回退，其实回不去」；
 * ②**可关**：`DALUO_SNAPSHOT=off` 关闭（与 `DALUO_SEARCH_INDEX=off` 同款旋钮口径）；
 * ③**无 cwd 则不打点**（如实返回 undefined，**不猜** `process.cwd()`——猜错会把快照写进**别的仓**）。
 */
import { sideChannelWarn, type WarnSink } from '../session/storage/side-channel.ts'
import { EDIT, MULTIEDIT, WRITE_FILE } from '../agent/tools/names.ts'
import { createCheckpoint, type CheckpointResult } from './snapshot.ts'

/** 关掉的旋钮值（`DALUO_SNAPSHOT=off`）。 */
export const SNAPSHOT_OFF = 'off'

/** 快照总开关（缺省开；`off` 才关）。 */
export function snapshotEnabled(env: Record<string, string | undefined>): boolean {
  return (env['DALUO_SNAPSHOT'] ?? '').trim().toLowerCase() !== SNAPSHOT_OFF
}

/** 「改文件」的工具（与编辑器/写工具的名字单一来源一致：`tools/names.ts` 的常量值）。 */
const FILE_MUTATING: ReadonlySet<string> = new Set([WRITE_FILE, EDIT, MULTIEDIT])

/** 从工具 input 取被改的路径（与引擎 `pathsOfInput` 同口径：`path` 或 `paths[]`）。 */
export function mutationPaths(toolName: string, input: unknown): string[] {
  if (!FILE_MUTATING.has(toolName)) return []
  if (input === null || typeof input !== 'object') return []
  const rec = input as Record<string, unknown>
  const out: string[] = []
  if (typeof rec['path'] === 'string' && rec['path'] !== '') out.push(rec['path'])
  if (Array.isArray(rec['paths'])) {
    for (const p of rec['paths']) if (typeof p === 'string' && p !== '') out.push(p)
  }
  return out
}

/** 打点标签（可读、有界：`before: edit a.txt`；名字多了就只报个数）。 */
function autoLabel(paths: readonly string[]): string {
  const shown = paths.slice(0, 2).join(' ')
  return paths.length <= 2 ? `before: ${shown}` : `before: ${shown} +${paths.length - 2}`
}

/**
 * 给这一批**将要执行**的文件变更打一个「变更前」快照。返回 `undefined` = 本次没打点
 * （关了 / 没有 cwd / 这批没有文件类工具），**不是一个需要处理的错误**。
 *
 * `pending` 用**工具调用本身**（`calls`）而不是执行结果：打点必须发生在工具跑之前。
 */
export async function checkpointBeforeMutation(input: {
  cwd: string | undefined
  env: Record<string, string | undefined>
  pending: readonly { toolName: string; input: unknown }[]
  /**
   * 这批调用对应的**会话位置**（`G3-14`）：承载这些 tool-call 的 `message/assistant` 的 seq。
   * 缺省不带（手工调用者行为逐字不变）——带上之后，快照才说得清「自己对应会话的哪一刻」。
   */
  seq?: number
  /** 降级出声的出口（判据注入；缺省 `console.warn`）。 */
  warn?: WarnSink
}): Promise<CheckpointResult | undefined> {
  if (!snapshotEnabled(input.env)) return undefined
  if (input.cwd === undefined || input.cwd === '') return undefined

  const paths: string[] = []
  for (const p of input.pending) {
    for (const path of mutationPaths(p.toolName, p.input)) paths.push(path)
  }
  if (paths.length === 0) return undefined

  try {
    const 结果 = await createCheckpoint({
      cwd: input.cwd, label: autoLabel(paths), paths,
      ...(input.seq !== undefined ? { seq: input.seq } : {}),
    })
    // **打点失败不再无声**（硬约束④后半）：调用方（dispatch step）丢弃返回值 ⇒ 只能在这里出声。
    // 不出声就等于「用户以为能回退，其实回不去」——与硬约束③同一条纪律的另一种形态。
    if (!结果.ok) sideChannelWarn('自动打点（文件态快照）', 结果.reason ?? '未知原因', input.warn)
    return 结果
  } catch (unexpected) {
    // 结构兜底：引擎已保证永不抛，这里再兜一层——自动打点**绝不允许**把工具循环弄挂（同 M-C 的教训）
    const 原因 = `自动打点异常：${unexpected instanceof Error ? unexpected.message : String(unexpected)}`
    sideChannelWarn('自动打点（文件态快照）', 原因, input.warn)
    return { ok: false, reason: 原因 }
  }
}

/** 轮起点的标签（展示用；后缀 `#turn=<n>` 由 `checkpointLabelWithTurn` 拼）。 */
export const TURN_START_LABEL = '回合开始'

/**
 * 已打过轮起点的 `会话#轮` 记录。
 *
 * **这是「进程内运行态」，不是会话真相**（CLAUDE.md 原则 1 的豁免）：进程死即灭、不可恢复、
 * 不进日志/快照/fold。它只用来省掉同一轮里第二个工具批的重复打点，**正确性不依赖它**——
 * 漏记最坏是多打一条点（服务端按轮对齐时取**最早**那条，多打的被忽略），错记也不会少数据。
 * 有界（超过 `回合起点记录上限` 就整体清空）：一次会话里轮数远小于这个数，清空的代价只是多打几条点。
 */
const 已打点轮 = new Set<string>()

/** 记多少条之后整体清空（防止长跑进程无限涨；见上：清空无正确性代价）。 */
const 回合起点记录上限 = 2000

/** 清空轮起点记录（判据用：模块级状态必须能在用例之间归零，否则用例互相污染）。 */
export function 重置回合起点记录(): void {
  已打点轮.clear()
}

/**
 * 给这一轮**第一次跑工具之前**打一个**全树**快照（`web-turn-changes` 演进节）。
 *
 * 为什么非要这种点：回合改动卡此前只认父会话 `write`/`edit`/`multiedit` 的入参路径 ——
 * ① bash 重定向/heredoc 写的文件、② 子代理写的文件，一律不进卡。用户跑完一轮看见「没有任何改动」，
 * 磁盘上却多了文件（实测：一次审计会话 74 次工具调用、零次写工具）。
 *
 * 为什么是**全树**而不是这批工具的 paths：被认领的路径压根不在任何工具入参里（bash 只有一串命令、
 * 子代理只有一句 task），只打 paths 等于没打。全树打点的代价已实测：空改动 ~85ms，
 * 首次建索引才付一次全量（~2.7s / 2900 文件），远小于一轮里跑工具的时间。
 *
 * 三条纪律与 `checkpointBeforeMutation` 一致：**永不抛**、**可关**（`DALUO_SNAPSHOT=off`）、
 * **无 cwd 不猜**；另加一条 —— **说不清是哪一轮就不打点**（`turn` 缺省 ⇒ undefined），
 * 因为猜错轮次会把别的改动算进这一轮，比少一张卡更坏。
 */
export async function checkpointTurnStart(input: {
  cwd: string | undefined
  env: Record<string, string | undefined>
  /** 会话 id（去重键的一部分：不同会话的同一轮号互不相干）。 */
  sessionId?: string
  /** 轮起点位置 = 发起这一轮的用户消息 seq（会话开头没有用户消息 = 0）；缺省不打点。 */
  turn?: number
  /** 降级出声的出口（判据注入；缺省 `console.warn`）。 */
  warn?: WarnSink
}): Promise<CheckpointResult | undefined> {
  if (!snapshotEnabled(input.env)) return undefined
  if (input.cwd === undefined || input.cwd === '') return undefined
  if (input.turn === undefined) return undefined

  const 键 = `${input.sessionId ?? ''}#${input.turn}`
  if (已打点轮.has(键)) return undefined

  try {
    // `allowEmpty`：**树没变也要落一格**（上一轮没改文件是常态，见 `createCheckpointLocked` 的注释）
    // `库: 'turn'`：轮起点是**全树**快照，必须与回退链路（`#seq=`，只装文件类工具的路径）物理隔离——
    // 混在一个影子仓里，回退的整树 checkout 会把全树快照收录的所有路径写回去（实测把会话日志截断了）。
    // `session`：轮键（数字）在同一个工作区的多条会话之间会撞号（都从 2 起），所以点必须带会话归属，
    // 否则服务端会把「别的会话的同号终点」认成本轮的终点（决策 102）。
    const 结果 = await createCheckpoint({
      cwd: input.cwd, label: TURN_START_LABEL, turn: input.turn, allowEmpty: true, 库: 'turn',
      ...(input.sessionId === undefined ? {} : { session: input.sessionId }),
    })
    if (!结果.ok) {
      // 出声的理由与 `checkpointBeforeMutation` 同一条：调用方丢弃返回值，不出声就成了静默缺卡
      sideChannelWarn('回合起点打点（文件态快照）', 结果.reason ?? '未知原因', input.warn)
      return 结果
    }
    // 只在**打成功之后**才记账：失败时留空，下一个工具批还有机会补上（不把失败固化成「这一轮没点」）
    if (已打点轮.size >= 回合起点记录上限) 已打点轮.clear()
    已打点轮.add(键)
    return 结果
  } catch (unexpected) {
    const 原因 = `回合起点打点异常：${unexpected instanceof Error ? unexpected.message : String(unexpected)}`
    sideChannelWarn('回合起点打点（文件态快照）', 原因, input.warn)
    return { ok: false, reason: 原因 }
  }
}

/** 回合终点的标签（展示用；后缀 `#turnend=<n>` 由 `checkpointLabelWithTurnEnd` 拼）。 */
export const TURN_END_LABEL = '回合结束'

/**
 * 给这一轮**结束的那一刻**打一个**全树**快照（`web-turn-changes` 决策 100）。
 *
 * 为什么非要这种点：轮起点只给了窗口的**左边界**，右边界一直是「**查询时刻的工作区**」。
 * 于是**最后一轮**（正是用户刚看完、卡片就在眼前的那一轮）的窗口朝未来敞开：回合结束后
 * 别的会话、别的进程、用户手改写进工作区的文件，全被算成「这一轮编辑的」。
 * 实测症状（2026-12-06，用户截图追问「这些是今天改的文件？」）：一轮 20:31 结束，卡片里却列着
 * 20:53 / 21:06 / 22:07 由别的会话提交的 spec 文件。有了终点快照，那一轮只算到 20:31。
 *
 * 为什么**不去重**（与 `checkpointTurnStart` 的 `已打点轮` 相反）：一轮可以「结束」不止一次——
 * `task_wait` 让出等待时 run 结束（`stopReason: 'waiting'`），宿主续跑时**没有新的用户消息**，
 * 轮键不变、还是同一轮。那时该用**最后一次**终点，所以每次都落一格、服务端取最新的那条。
 *
 * 三条纪律与轮起点相同：**永不抛**、**可关**（`DALUO_SNAPSHOT=off`）、**无 cwd 不猜**，
 * 另外「说不清是哪一轮」（`turn` 缺省）同样不打点——猜错轮次会把别人的改动算进这一轮。
 * 第 4 条与轮起点一致：**允许空提交**（`allowEmpty`）——一轮没改文件是常态，但「这一轮在这儿
 * 结束」必须在时间线上占一格，否则右边界又退回工作区，等于没修。
 */
export async function checkpointTurnEnd(input: {
  cwd: string | undefined
  env: Record<string, string | undefined>
  /** 这一轮的轮键 = 发起该轮的用户消息 seq（与 `定位回合` 的 `key` 同口径）；缺省不打点。 */
  turn?: number
  /** 会话归属（决策 102：轮键在多条会话之间会撞号，点必须说清是哪条会话的第几轮）。 */
  sessionId?: string
  /** 降级出声的出口（判据注入；缺省 `console.warn`）。 */
  warn?: WarnSink
}): Promise<CheckpointResult | undefined> {
  if (!snapshotEnabled(input.env)) return undefined
  if (input.cwd === undefined || input.cwd === '') return undefined
  if (input.turn === undefined) return undefined
  try {
    const 结果 = await createCheckpoint({
      cwd: input.cwd, label: TURN_END_LABEL, turnEnd: input.turn, allowEmpty: true, 库: 'turn',
      ...(input.sessionId === undefined ? {} : { session: input.sessionId }),
    })
    if (!结果.ok) {
      // 出声的理由同轮起点：调用方丢弃返回值，不出声就是静默缺一个右边界（卡片又变回「算到此刻」）
      sideChannelWarn('回合终点打点（文件态快照）', 结果.reason ?? '未知原因', input.warn)
    }
    return 结果
  } catch (unexpected) {
    const 原因 = `回合终点打点异常：${unexpected instanceof Error ? unexpected.message : String(unexpected)}`
    sideChannelWarn('回合终点打点（文件态快照）', 原因, input.warn)
    return { ok: false, reason: 原因 }
  }
}
