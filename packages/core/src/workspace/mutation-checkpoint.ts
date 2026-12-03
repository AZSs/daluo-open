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
