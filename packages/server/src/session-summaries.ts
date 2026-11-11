/**
 * 会话列表的**派生**（`spec/web-ui.md` 决策 18 / `G10-39` 共享快照 / `G3-23` 排序键）。
 *
 * **搬运动机**（拆 `server.ts`，第 5 刀）：`/sessions` 族处理器跟着搬出去，它们的第一件事就是
 * 「列出这个根的会话」——派生逻辑与路由同去，载体只剩「根 / 运行态 / 手工顺序」三个入参。
 *
 * **为什么运行态必须外部传**：`running`（正在跑）只有**本进程**知道（载体持有 `RunRegistry`）——
 * 它是本进程事实，不是磁盘事实。本模块只接收一个 `runningOf`，**不对任何根断言「没在跑」**
 * （那是「不知道」，见下面 `SessionSummary` 的注释）。
 *
 * **快照不是第二真相**：`摘要快照们` 按根缓存派生结果，指纹（`size:mtime:修复账本mtime`）对不上
 * 就重派生；整份删掉重建与逐轮重算等价 ⇒ 可丢弃（`spec/shared-snapshot.md`）。
 */
import { readdirSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

import { EventLog, labelsOf, normalizeSessionOrder, sessionTitleOf, SETTING_UI_SESSION_ORDER } from '@daluo/core'
import { 共享快照, 是会话日志名, fileHash, liveAsks, readRepairs, repairLedgerPathOf } from '@daluo/core/internal'

/** 侧栏一行：文件名（--resume 用）、显示名（用户起的或派生的）、最近活动、归档位。 */
/**
 * 会话行摘要（`spec/web-ui.md` 决策 18）。
 *
 * 两个状态字段的来源**刻意不同**：
 * - `waiting`（在等你拍板）从**日志**判（`fold` 的 `asks.pending = requested − answered`）——
 *   所以它对**任何根**都算得准，不需要进程里的状态；
 * - `running`（正在跑）只有**本进程**知道（`runningAborts`）——只对活动根给，
 *   别把"别的根没在跑"写成事实（那是"不知道"）。
 * 两者都**缺项不写**（不是 false 占位——没这条信息就干脆没有这个键）。
 */
export interface SessionSummary { name: string; title?: string; /** **缺省排序键**（`G3-23`）：创建时间（毫秒）——首事件 `ts` 是权威来源，读不到回落文件名 `s-<ts>.jsonl`。 */ createdAtMs: number; /** 最近活动（文件 mtime；仍如实给，只是**不再当排序键**——避免列表随活跃上下跳）。 */ lastActiveMs: number; archived: boolean; waiting?: true; running?: true; /** 被崩溃修复过（G8-25，spec/repair-observability.md）：修复账本非空才写 —— 与 waiting/running 同档，缺项不占位。 */ repaired?: true; /** 关联标签（R25；spec/session-events.md）：非空才写。**不参与 fold**，纯可查标识。 */ labels?: Readonly<Record<string, string>>; /** 出生记录（fork 的源文件与切点）；根会话没有。 */ forkedFrom?: { readonly file: string; readonly seq: number } }

/** 首事件 ts → 毫秒（解析不出来 ⇒ undefined，交给回落）。 */
function 首事件ts(ts: string | undefined): number | undefined {
  if (ts === undefined) return undefined
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? ms : undefined
}

/** 文件名里的创建时间（`s-<ts>.jsonl`）——首事件 ts 读不到时的**回落**（不是主来源）。 */
function createdAtMsFromName(name: string): number {
  const m = /^s-(\d+)\.jsonl$/.exec(name)
  return m === null ? 0 : Number(m[1])
}

/** 取某个根的手工顺序（设置里 `ui.sessionOrder` 的 [root]；没有就是空表 ⇒ 全按**创建时间**）。 */
export function orderOfRoot(settings: { values: Record<string, unknown> }, root: string): string[] {
  return normalizeSessionOrder(settings.values[SETTING_UI_SESSION_ORDER])[root] ?? []
}

/**
 * 进程内运行态（只有活动根问得出答案）。
 *
 * 列表这一段的**派生结果**走共享快照（`G10-39`，spec/shared-snapshot.md）：指纹（`size:mtime:账本mtime`）
 * 没变的会话**不重折**、条目**按引用复用**（实测：52 会话 / 1.3 MB 从每次 ≈25 ms 降到只做 stat）。
 * 快照**不是第二真相**：指纹对不上就重派生，整份删掉重建与逐轮重算等价（可丢弃）。
 */
export type SessionRunningOf = (file: string) => boolean
/** 快照里的条目 = 除 `running` 之外的全部字段（`running` 是**每次调用**的运行态，不进快照）。 */
type SessionSummaryCore = Omit<SessionSummary, 'running'>
/** 每个根一张列表快照（键是根路径；条目键是日志 basename —— 跨根会串，所以不能共用一张）。 */
const 摘要快照们 = new Map<string, 共享快照<SessionSummaryCore>>()

export async function sessionSummaries(
  activeRoot: string,
  runningOf?: SessionRunningOf,
  /** 用户手工排过的顺序（会话文件名数组，spec/web-ui.md 决策 23）：排过的按它、没排过的按 mtime 兜底。 */
  order?: readonly string[],
): Promise<{ rows: SessionSummary[]; revision: string }> {
  const dir = sessionsDirOf(activeRoot)
  let files: string[]
  try {
    files = readdirSync(dir).filter((f) => 是会话日志名(f))
  } catch {
    files = []
  }
  // 新鲜度指纹只做 stat（不读文件）：`size:mtime` + 修复账本的 mtime（账本变了 ⇒ `repaired` 可能变）
  const 源s = await Promise.all(files.map(async (name) => {
    const file = join(dir, name)
    const info = await stat(file).catch(() => undefined)
    const 账本 = await stat(repairLedgerPathOf(file)).then((s) => s.mtimeMs, () => 0)
    return { 源: name, 指纹: `${info?.size ?? 0}:${info?.mtimeMs ?? 0}:${账本}`, lastActiveMs: info?.mtimeMs ?? 0 }
  }))
  const 现有 = 源s.filter((s) => s.指纹.split(':')[0] !== '0')
  let 快照 = 摘要快照们.get(activeRoot)
  if (快照 === undefined) {
    快照 = new 共享快照<SessionSummaryCore>(async (name, 指纹) => {
      const file = join(dir, name)
      // mtime 直接从指纹里解（并发刷新时别去读共享的「本轮源表」——那是会串的）
      const 最后活动 = Number(指纹.split(':')[1] ?? 0) || 0
      try {
        const log = await EventLog.restore(file, { onTruncated: () => undefined })
        // 用户起的名字优先；没起过名就从**原始事件**里首条用户消息派生（读时派生、不落日志——
        // spec/session-lifecycle.md 演进「显示层兜底」）。派生不出来才回落成文件名（前端用 name）。
        const title = sessionTitleOf(log.state, log.snapshot())
        // 被崩溃修复过？（G8-25）账本是**旁路文件**；它损坏不该打掉整张表 ⇒ 降级成「没修过」
        const 修复过 = await readRepairs(file).then((notes) => notes.length > 0, () => false)
        return {
          name,
          ...(title === undefined ? {} : { title }),
          // 缺省排序键（G3-23）：创建时间 = **首事件的 ts**（权威）；读不到才回落文件名里的 ts
          createdAtMs: 首事件ts(log.snapshot()[0]?.ts) ?? createdAtMsFromName(name),
          lastActiveMs: 最后活动,
          archived: log.state.archived === true,
          ...(Object.keys(labelsOf(log.snapshot())).length > 0 ? { labels: labelsOf(log.snapshot()) } : {}),
          ...(log.state.forkedFrom === undefined ? {} : { forkedFrom: { file: log.state.forkedFrom.file, seq: log.state.forkedFrom.seq } }),
          // 在等你拍板：从日志判（requested − answered），任何根都准；**过期的那些不算**（`P1-59`）——发起它的进程结束后 `ask/answered` 永远没人写，否则侧栏永远亮、答它却回 409
          ...(liveAsks(log.state.asks.pending).length > 0 ? { waiting: true as const } : {}),
          ...(修复过 ? { repaired: true as const } : {}),
        }
      } catch {
        // 损坏会话仍列出（无标题），不让一条坏日志吞掉整表；创建时间只能回落文件名
        return { name, createdAtMs: createdAtMsFromName(name), lastActiveMs: 最后活动, archived: false }
      }
    })
    摘要快照们.set(activeRoot, 快照)
  }
  const 刷新 = await 快照.刷新(现有)
  const rows: SessionSummary[] = 刷新.全量.map((r) => (runningOf !== undefined && runningOf(join(dir, r.name)) ? { ...r, running: true as const } : r))
  const ranked = rows
  const 手工 = new Map<string, number>()
  for (let i = 0; i < (order ?? []).length; i += 1) 手工.set((order ?? [])[i]!, i)
  const sorted = ranked.sort((a, b) => {
    // 手工排过的排在前面并按用户给的次序；表里没有的（新会话、别处建的）按 mtime 跟在后面
    const ia = 手工.get(a.name)
    const ib = 手工.get(b.name)
    if (ia !== undefined && ib !== undefined) return ia - ib
    if (ia !== undefined) return -1
    if (ib !== undefined) return 1
    // 缺省按**创建时间**倒序（`G3-23`：上游把这条从活跃时间改过来，正是为了「列表不再随会话活跃上下跳动」）；
    // 并列时按 **文件名码点序**收尾 —— 排序必须**确定性**（同输入同输出），否则 UI 每次刷新都可能换序。
    return b.createdAtMs - a.createdAtMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  })
  /**
   * **响应 revision**（`G10-39`）＝ 快照 revision + 这次请求的筛选/顺序。
   *
   * 为什么要把后两项并进来：快照 revision 只反映**派生事实**（标题/归档/血缘…），而同一份事实在不同
   * `archived` / 用户手工顺序下**是同一次响应里的不同视图** —— 只比快照 revision 会在用户改排序之后
   * 错误地回答「没变」。并进来之后，「同一个响应 revision」⟺「同一份响应」。
   */
  const revision = fileHash(JSON.stringify([刷新.revision, runningOf !== undefined, order ?? [], files.length]))
  return { rows: sorted, revision }
}

/** 会话目录（与 CLI 同约定：`cwd/.daluo/sessions`）。**导出**：`/sessions` 族路由与 `newLogFile` 共用这一份。 */
export function sessionsDirOf(activeRoot: string): string {
  return join(activeRoot, '.daluo', 'sessions')
}
