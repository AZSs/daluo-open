/**
 * **记忆维护**（`P0-6`，spec/a4-memory.md 演进「记忆维护」）：合并 + 留存 GC——**确定性、可预演、可重放**。
 *
 * 背景：大罗的机器记忆（`auto`/`dream`/`consolidation`）会跨会话累积，此前**没有任何维护**：
 * `daluo gc` 明确把 `memory.jsonl` 排除，条目只增不减、同主题重复条目把召回挤满。
 * 若存的做法是「按域阈值触发 + 模型出合并计划 + 留存分 GC」；本仓不请模型，用**确定性规则**做同一件事：
 *
 * **合并（consolidation）**：同主题（key 的第一段命名空间，如 `deploy:steps` / `deploy:rollback` 同属
 * `deploy`）的**机器记忆**折叠到最新一条（canonical），其余用 `forget({reason:'consolidated',
 * supersededBy: canonical})` 封口——**正文不删**、取代链可查、`includeHistory` 仍看得到。
 *
 * **留存 GC（retention）**：机器记忆里「旧 + 低置信」的条目用 `forget({reason:'retention'})` 封口。
 * 留存分 = `confidence × exp(-ageDays / HALF_LIFE_DAYS)`；判据同时要求 `ageDays ≥ 阈值` 且
 * `confidence ≤ 上限`（两道都要过，防「一条新而低置信」或「旧而高置信」被误清）。
 *
 * **两条硬豁免（安全边界，不做成旋钮）**：
 * 1. **人工记忆永不被自动合并/清退**（`source` 非机器渠道：manual **或**缺省）——自动维护可以收拾机器
 *    自己产生的重复，但不能替用户决定哪些口述不再需要；
 * 2. **invalidate-don't-delete**：所有动作只封口、不删正文；日志 append-only，字节仍在，审计/回放不丢。
 *
 * **幂等**：计划只看 current 条目 ⇒ 应用之后再规划是空计划（判据钉住）。**确定性**：分组按 key 排序、
 * canonical 取「语义时间最新（同刻比 seq）」，同输入恒同计划（重放/演练都稳定）。
 *
 * **边界（如实记）**：本维护**不压缩日志字节**（append-only 是真相，压缩需要另立快照语义，未做）——
 * 它解决的是「召回与索引里的有效条目膨胀」，不是文件体积。合并只覆盖「有命名空间前缀」的 key；
 * 没有前缀的 key 各成一组（不合并）——规则保守于「宁可少合，不可乱合」。
 */
import type { MemoryFact, MemoryInvalidationReason, MemoryLog } from './memory.ts'
import { isCurrentFact } from './memory.ts'

/** 机器渠道（与 `memory.ts` 的准入闸同一组；维护只收拾这些自动产生的东西）。 */
const 机器渠道 = new Set(['auto', 'dream', 'consolidation'])

/** 维护策略（缺省值即产品口径；CLI 可覆盖）。 */
export interface MaintenancePolicy {
  /** 合并开关（缺省开）。 */
  merge?: boolean
  /** 留存 GC 开关（缺省开）。 */
  retention?: boolean
  /** 留存 GC 的最小年龄（天，缺省 90）。 */
  retentionMinAgeDays?: number
  /** 留存 GC 的置信度上限（缺省 0.5：只清「旧且低置信」）。 */
  retentionMaxConfidence?: number
  /** 留存分的半衰期（天，缺省 45；只进理由与排序，不参与阈值）。 */
  halfLifeDays?: number
  /** 时间源（判据注入用；缺省 Date.now()）。 */
  now?: number
}

export const DEFAULT_MAINTENANCE_POLICY: Required<Omit<MaintenancePolicy, 'now'>> = {
  merge: true,
  retention: true,
  retentionMinAgeDays: 90,
  retentionMaxConfidence: 0.5,
  halfLifeDays: 45,
}

/** 一条合并动作（`absorb` 全部被 `canonical` 取代/封口）。 */
export interface MergeAction {
  canonical: string
  absorb: readonly string[]
}

/** 一条留存回收（`score` 只用于解释与排序，不参与阈值）。 */
export interface RetentionAction {
  key: string
  ageDays: number
  confidence: number
  score: number
}

/** 维护计划（纯数据；`applyMemoryMaintenance` 只按它写事件）。 */
export interface MaintenancePlan {
  merges: readonly MergeAction[]
  retentions: readonly RetentionAction[]
  /** 扫描的 current 条目数。 */
  scanned: number
  /** 因「人工记忆」被豁免、未参与合并/清退的条目数（可见性：别让豁免变成静默）。 */
  humanSkipped: number
}

/** key 的命名空间（第一段：`:` 或 `/` 之前；没有前缀 ⇒ 整个 key）。大小写不敏感、去空白。 */
export function topicOf(key: string): string {
  const 名 = key.trim().toLowerCase()
  const 切点 = 名.search(/[:/]/)
  return (切点 >= 0 ? 名.slice(0, 切点) : 名).trim()
}

/** 派生自 `spec/a4-memory.md` 的口径：语义时间 = `validFrom ?? ts`（与召回显示年龄同源）。 */
function 语义时间(f: Pick<MemoryFact, 'validFrom' | 'ts'>): number {
  if (f.validFrom !== undefined) return f.validFrom
  const t = Date.parse(f.ts)
  return Number.isFinite(t) ? t : 0
}

function 是机器记忆(f: Pick<MemoryFact, 'source'>): boolean {
  return 机器渠道.has(f.source)
}

/**
 * 规划一次维护（**纯函数、确定性**）。只看 current 条目：
 * 先按命名空间分组合并（只含机器记忆），再从**未被合并吸收**的机器记忆里选留存回收。
 */
export function planMemoryMaintenance(
  facts: Iterable<MemoryFact>,
  policy: MaintenancePolicy = {},
): MaintenancePlan {
  const p = { ...DEFAULT_MAINTENANCE_POLICY, ...stripUndefined(policy) }
  const now = policy.now ?? Date.now()
  const current = [...facts].filter((f) => isCurrentFact(f, now))
  const humanSkipped = current.filter((f) => !是机器记忆(f)).length

  // —— 合并：同命名空间的机器记忆折叠到「语义时间最新」的那条（同刻比 seq）——
  const 组 = new Map<string, MemoryFact[]>()
  for (const f of current) {
    if (!是机器记忆(f)) continue
    组.set(topicOf(f.key), [...(组.get(topicOf(f.key)) ?? []), f])
  }
  const merges: MergeAction[] = []
  const 已合并 = new Set<string>()
  for (const topic of [...组.keys()].sort()) {
    const 成员 = 组.get(topic)!.slice().sort((a, b) => a.key.localeCompare(b.key))
    if (成员.length < 2) continue
    const canonical = 成员.slice().sort((a, b) => {
      const 时间差 = 语义时间(b) - 语义时间(a)
      if (时间差 !== 0) return 时间差
      if (b.seq !== a.seq) return b.seq - a.seq
      return a.key.localeCompare(b.key)
    })[0]!
    已合并.add(canonical.key)
    const absorb = 成员.filter((f) => f.key !== canonical.key).map((f) => f.key)
    for (const k of absorb) 已合并.add(k)
    merges.push({ canonical: canonical.key, absorb })
  }

  // —— 留存 GC：机器记忆里「旧 + 低置信」的（合并不参与）——
  const retentions: RetentionAction[] = []
  if (p.retention) {
    for (const f of current) {
      if (!是机器记忆(f) || 已合并.has(f.key)) continue
      const ageDays = Math.max(0, (now - 语义时间(f)) / 86_400_000)
      if (ageDays < p.retentionMinAgeDays) continue
      if (f.confidence > p.retentionMaxConfidence) continue
      retentions.push({
        key: f.key,
        ageDays,
        confidence: f.confidence,
        score: f.confidence * Math.exp(-ageDays / p.halfLifeDays),
      })
    }
    retentions.sort((a, b) => a.score - b.score || a.key.localeCompare(b.key))
  }

  merges.sort((a, b) => a.canonical.localeCompare(b.canonical))
  return { merges, retentions, scanned: current.length, humanSkipped }
}

/** 应用结果（失败逐条收集，不因一条坏数据放弃整批）。 */
export interface MaintenanceApplyResult {
  invalidated: number
  failures: { key: string; error: string }[]
  /** 计划里是否真做了什么（空计划 ⇒ false，调用方可据此「无事可做」）。 */
  changed: boolean
}

/**
 * 应用计划：**只走 MemoryLog 既有写入口**（`forget`），不新开写路径、不改契约之外的语义。
 * 合并动作**先写 canonical 状态确认存在再封口**由 `forget` 的取代链完整性门保证（canonical 不在 ⇒ 报错，
 * 而不是静默生成一个指向虚空的事件）。
 */
export async function applyMemoryMaintenance(
  log: MemoryLog,
  plan: MaintenancePlan,
  opts: { persona?: string } = {},
): Promise<MaintenanceApplyResult> {
  const failures: MaintenanceApplyResult['failures'] = []
  let invalidated = 0
  const 封口 = async (key: string, reason: MemoryInvalidationReason, supersededBy?: string): Promise<void> => {
    try {
      await log.forget({ key, reason, ...(supersededBy !== undefined ? { supersededBy } : {}), ...(opts.persona !== undefined ? { persona: opts.persona } : {}) })
      invalidated += 1
    } catch (error) {
      failures.push({ key, error: error instanceof Error ? error.message : String(error) })
    }
  }
  for (const m of plan.merges) for (const key of m.absorb) await 封口(key, 'consolidated', m.canonical)
  for (const r of plan.retentions) await 封口(r.key, 'retention')
  return { invalidated, failures, changed: invalidated > 0 }
}

/** 从对象里去掉 undefined（缺省合并用；不让 `{merge: undefined}` 覆盖缺省）。 */
function stripUndefined(policy: MaintenancePolicy): Partial<Required<Omit<MaintenancePolicy, 'now'>>> {
  const out: Partial<Required<Omit<MaintenancePolicy, 'now'>>> = {}
  if (policy.merge !== undefined) out.merge = policy.merge
  if (policy.retention !== undefined) out.retention = policy.retention
  if (policy.retentionMinAgeDays !== undefined) out.retentionMinAgeDays = policy.retentionMinAgeDays
  if (policy.retentionMaxConfidence !== undefined) out.retentionMaxConfidence = policy.retentionMaxConfidence
  if (policy.halfLifeDays !== undefined) out.halfLifeDays = policy.halfLifeDays
  return out
}
