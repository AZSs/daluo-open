/**
 * 议会编排（spec/council.md 决策 1）：**长在 team 之上**——席位就是成员。
 *
 * 不引入新原语：
 * - 席位 → `spawn_teammate`（name = authority，charter = prompt，model 可选）
 * - r2 复议 → `wake_member`（复用同一成员会话，上下文保留）
 * - 产出 → 成员回复（结构化 JSON，解析失败单席重试一次）
 *
 * 三柱结构（pec 决策 3）：扩张 / 约束**分属独立席位**（禁同席「又给又砍」），
 * 平衡柱唯一（合成是一个算子，不是投票）。
 */
import { z } from 'zod'
import type { Tool } from '../tool.ts'
import type { TeamService } from '../team/service.ts'
import { CONVENE_COUNCIL, COUNCIL_COMPILE_PLAN, COUNCIL_RECONVENE } from './names.ts'
import { LEAD_NAME, TeamError } from '../team/service.ts'
import { resolveCouncilSeats } from './limits.ts'
import { EventLog } from '../../session/event-log.ts'
import { COUNCIL_KEEP_MESSAGES, compactOnce } from '../../session/compaction-policy.ts'
import {
  aggregateCouncil,
  buildRebuttalPrompt,
  checkQuorum,
  resolveConflictsWithRebuttals,
  SeatContributionSchema,
  shouldConveneRound2,
  unresolvedBlockingConflicts,
  type CouncilAggregate,
  type CouncilDraft,
  type SeatContribution,
  type SeatRebuttal,
} from './plan.ts'

/** 柱归属（spec 决策 3）。 */
export type CouncilPillar = 'expansion' | 'constraint' | 'balance'

export interface CouncilSeatSpec {
  authority: string
  charter: string
  pillar: CouncilPillar
  /** 席位专属模型（异构议事会——同模型自审等于没审）。 */
  model?: string
}

/**
 * 缺省三柱席位（spec 决策 3）。
 *
 * **扩张与约束分属独立席位**——同一席位既提方案又砍方案，等于自己跟自己妥协。
 * 平衡柱唯一——它是「产出单一方案」的算子，不是求平均的 reducer。
 */
export const DEFAULT_COUNCIL_SEATS: readonly CouncilSeatSpec[] = [
  {
    authority: '元始天尊',
    pillar: 'expansion',
    charter:
      '扩张柱·开天：给出最大杠杆的激进方案与被主流忽视的空位方案，并质疑草案的隐含前提。宁可激进后被砍，不可平庸。',
  },
  {
    authority: '灵宝天尊',
    pillar: 'constraint',
    charter:
      '约束柱·经法：架构层次、优先级与代价称量；边界防守——发现不可接受的风险时发 blocking challenge（附具体依据与化解条件），慎用。',
  },
  {
    authority: '道德天尊',
    pillar: 'balance',
    charter:
      '平衡柱·守中：合成裁决——产出「扩张与约束双方仍有效」的单一方案。**禁止两边各砍一半的折中平均。**',
  },
]

/**
 * 席位失败原因（议会审计：spec 决策 8 要「没意见」与「没解析出来」**可区分**——
 * 此前压成笼统一行「无法解析」，正是该决策要防的）。
 */
export type SeatFailureKind = 'seat_error' | 'malformed_json' | 'timeout'

export interface SeatFailure {
  authority: string
  kind: SeatFailureKind
  detail: string
}

/**
 * 议会的**结构化裁决出口**（spec/council.md 决策 10；对齐 dsh 工具返回结构化 JSON 的做法）。
 *
 * 为什么不能只有渲染文本：渲染是给人看的，程序无法据此消费——「裁决 → 编译为可执行任务」
 * （C6 执行闭环）需要 `decisions` / `vetoes` 这类字段。`rendered` 与结构化字段**同源**
 * （同一份 aggregate），不会出现「文本说 A、结构说 B」。
 */
export interface CouncilVerdict {
  /** 结构化条目（合并后）。 */
  mergedItems: CouncilAggregate['mergedItems']
  /** 每条产出恰好一条决策（无静默丢弃）。 */
  decisions: CouncilAggregate['decisions']
  conflicts: CouncilAggregate['conflicts']
  /** 未化解的 blocking（**硬拦**：方案未通过）。 */
  vetoes: { key: string; description: string; itemId?: string }[]
  /** 席位失败（含 `timeout` 类，决策 11）。 */
  failures: SeatFailure[]
  /** 席位与模型（异构可审计）。 */
  seats: { authority: string; pillar: string; model?: string }[]
  round2Used: boolean
}

/**
 * 席位等待缺省 / 上限（毫秒，spec/council.md 决策 11）——对齐 bash/wait_agent 的 120s/600s 惯例，
 * 但席位跑的是完整 LLM 会话，故缺省放宽到 5 分钟、上限 1 小时。
 */
export const COUNCIL_SEAT_TIMEOUT_DEFAULT_MS = 300_000
export const COUNCIL_SEAT_TIMEOUT_MAX_MS = 3_600_000

/** 席位超时（与「席位执行异常」「产出不可解析」是**三类**可区分的失败）。 */
class SeatTimeoutError extends Error {
  readonly authority: string
  readonly timeoutMs: number
  constructor(authority: string, timeoutMs: number) {
    super(`席位 ${authority} 等待 ${timeoutMs}ms 未返回`)
    this.name = 'SeatTimeoutError'
    this.authority = authority
    this.timeoutMs = timeoutMs
  }
}

/** 任务标题上限（对齐 dsh `requiredText(subject, 200)`）。 */
const COMPILE_SUBJECT_MAX = 200

/**
 * 议会编排（**抽出以便复用**：`convene_council` 与 `council_reconvene` 共用同一条流水线）。
 *
 * r1 各席位**并行**盲出（串行会让 N 席 = N 倍墙钟）→ 逐席隔离失败（一席抛错不让整场丢裁决）
 * → 法定人数 fail-loud → 仅「有冲突且轮数允许」时扇 r2 → 场末压缩参与席位。
 *
 * 返回结构化裁决（决策 10）；**法定人数不足时抛 TeamError**（由调用方转 error 结果）。
 */
async function runCouncil(
  service: TeamService,
  opts: {
    objective: string
    draft: CouncilDraft
    seats: readonly CouncilSeatSpec[]
    maxRounds: number
    timeoutMs: number
    caller: string
  },
  compact: (authorities: readonly string[]) => Promise<void>,
): Promise<{ rendered: string; verdict: CouncilVerdict; aggregate: CouncilAggregate }> {
  const { objective, draft, seats, maxRounds, timeoutMs, caller } = opts
  const isSeatEstablished = (authority: string): boolean =>
    service.listMemberViews().some((m) => m.name === authority)

  // ── r1：各席位**并行**盲出 ──
  // **席位异常隔离**：单个席位抛错（TEAM_PROVISIONING_FAILED / 超时等）不得让**整场**丢裁决——
  // 其他席位的产出与 r2 收敛不该作废。缺产出的席位以「失败」留痕，只按有效人次计法定人数。
  const settled = await Promise.all(
    seats.map(async (s) => {
      try {
        const contribution = await runSeat(service, s, objective, draft, caller, isSeatEstablished(s.authority), timeoutMs)
        return { authority: s.authority, contribution, error: undefined as string | undefined, failureKind: undefined as SeatFailureKind | undefined }
      } catch (e) {
        // 失败分类（spec 决策 8/11）：席位抛错 / 产出不可解析 / **超时**——三者可区分
        return {
          authority: s.authority,
          contribution: undefined,
          error: e instanceof Error ? e.message : String(e),
          failureKind: e instanceof SeatTimeoutError ? ('timeout' as SeatFailureKind) : ('seat_error' as SeatFailureKind),
        }
      }
    }),
  )
  const contributions: SeatContribution[] = []
  const failures: SeatFailure[] = []
  for (const r of settled) {
    if (r.contribution !== undefined) {
      contributions.push(r.contribution)
    } else if (r.error !== undefined) {
      failures.push({ authority: r.authority, kind: r.failureKind ?? 'seat_error', detail: r.error })
    } else {
      failures.push({ authority: r.authority, kind: 'malformed_json', detail: '产出不是合法的 SeatContribution JSON' })
    }
  }

  // 法定人数（fail-loud——「没意见」与「没解析出来」必须可区分）
  if (!checkQuorum(contributions.length, seats.length)) {
    throw new TeamError(
      `法定人数不足（${contributions.length}/${seats.length} 席位产出可解析，需 ≥⌈2/3⌉）。失败：${failures.map((f) => `${f.authority}(${f.kind})`).join(', ') || '(无)'}`,
      'COUNCIL_QUORUM_NOT_MET',
    )
  }

  let aggregate = aggregateCouncil(draft, contributions)

  // ── r2：仅在「有冲突 且 轮数允许」时扇出（无冲突零额外扇出）──
  let round2Used = false
  if (shouldConveneRound2(aggregate, maxRounds)) {
    try {
      const rebuttals = await runRebuttals(service, seats, contributions, aggregate, objective, timeoutMs)
      if (rebuttals.length > 0) {
        aggregate = resolveConflictsWithRebuttals(aggregate, rebuttals)
        round2Used = true
      }
    } catch {
      // r2 整体失败 → 不收敛（冲突保持 open/persisted，仍是硬拦）——保守但正确
    }
  }

  // 场末压缩（常驻席位）：对**实际产出的席位**折叠一次会话
  await compact(seats.map((s) => s.authority))

  const verdict: CouncilVerdict = {
    mergedItems: aggregate.mergedItems,
    decisions: aggregate.decisions,
    conflicts: aggregate.conflicts,
    vetoes: unresolvedBlockingConflicts(aggregate).map((v) => ({
      key: v.key,
      description: v.description,
      ...(v.itemId !== undefined ? { itemId: v.itemId } : {}),
    })),
    failures,
    seats: seats.map((s) => ({
      authority: s.authority,
      pillar: s.pillar,
      ...(s.model !== undefined ? { model: s.model } : {}),
    })),
    round2Used,
  }
  return { rendered: renderVerdict(aggregate, contributions, failures, round2Used, seats), verdict, aggregate }
}

export interface CouncilCompileDeps {
  service: TeamService
  /** 调用者（仅 Lead 可编译——它写任务板）。 */
  caller: string
  /**
   * 读**最近一次议会裁决**（由装配方从会话日志读：裁决已作为 `convene_council` 的
   * `tool/result` 落盘，故无需新增 `council/*` 事件——**不为已记录的事实再造事件**）。
   */
  lastVerdict: () => CouncilVerdict | undefined
}

/**
 * 把最近一次议会裁决**显式**编译为任务板上的任务（spec/council.md 决策 12）。
 *
 * **为什么不自动**（用户定）：`convene_council` 是「评审」，不该偷偷改任务板；且一次议会可能
 * 给出多条 accepted，Lead 常只想先做其中几条——自动全建反而要它再删。故编译是**独立动作**，
 * 也符合「工具只做一件事」。
 *
 * **幂等**：任务的 description 里带 `[council:<itemId>]` 标记，已编译过的条目**跳过**——
 * 重复调用不会灌出重复任务（判定来自任务板本身，不需要额外的「已编译」状态）。
 */
/**
 * 执行失败**复议**（spec/council.md 决策 14）：把失败回执喂回议会，让席位在「它失败过」的
 * 事实上重审——产出新裁决（Lead 随后可用 `council_compile_plan` 立新任务，或改写原任务）。
 *
 * **只复议 `failed`**（用户定）：`interrupted` 是「被叫停」，不是「干不成」——复议它等于对超时抱怨。
 * 复议是**只读编排**：不改任务板、不改原任务状态；结论交回 Lead 决定（沿用「显式」哲学）。
 */
export function createCouncilReconveneTool(deps: CouncilToolDeps): Tool {
  const { service, caller } = deps
  const compactSeats = makeCompactSeats(deps)
  return {
    name: COUNCIL_RECONVENE,
    readOnly: false,
    capability: 'team',
    description:
      '对**执行失败**的任务召集复议（**仅 Lead**）：把该任务的失败回执（error/结论）作为既定事实喂给席位重审，产出新裁决。只复议最近回执为 failed 的任务（interrupted 是被叫停，不复议）。复议本身不改任务板——拿到新裁决后用 council_compile_plan 立新任务，或改派/修订原任务。',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '失败的任务 id（其最近回执须为 failed）' },
        seats: {
          type: 'array',
          description: '自定义席位（缺省三柱 3 席）——复议可换一组成员（如换更强的模型）',
          items: {
            type: 'object',
            properties: {
              authority: { type: 'string' },
              charter: { type: 'string' },
              pillar: { type: 'string', enum: ['expansion', 'constraint', 'balance'] },
              model: { type: 'string' },
            },
            required: ['authority', 'charter', 'pillar'],
          },
        },
        maxRounds: { type: 'number', description: '辩论轮数上限（缺省 2——复议场景默认允许交叉质询）' },
        timeoutMs: { type: 'number', description: `单席位等待上限（毫秒；缺省 ${COUNCIL_SEAT_TIMEOUT_DEFAULT_MS}，上限 ${COUNCIL_SEAT_TIMEOUT_MAX_MS}）` },
      },
      required: ['taskId'],
    },
    async run(input) {
      if (caller !== LEAD_NAME) {
        return { kind: 'error', message: `council_reconvene: 只有 Team Lead 能召集复议（当前 caller="${caller}"）` }
      }
      const taskId = typeof input.taskId === 'string' ? input.taskId.trim() : ''
      if (!taskId) return { kind: 'error', message: 'council_reconvene: 缺少 taskId' }
      const task = service.getTaskBoard().find((t) => t.id === taskId)
      if (task === undefined) return { kind: 'error', message: `council_reconvene: 未知任务 "${taskId}"` }
      const result = service.latestTaskResult(taskId)
      if (result === undefined) {
        return { kind: 'error', message: `council_reconvene: 任务 "${taskId}" 没有回执（先 task_report 交结论）` }
      }
      if (result.status !== 'failed') {
        return {
          kind: 'error',
          message:
            `council_reconvene: 任务 "${taskId}" 最近回执是 ${result.status}，不可复议` +
            `（只复议 failed——interrupted 是被叫停，不是干不成）`,
        }
      }
      const maxRounds = typeof input.maxRounds === 'number' ? input.maxRounds : 2
      const timeoutMs =
        typeof input.timeoutMs === 'number' && input.timeoutMs >= 100
          ? Math.min(input.timeoutMs, COUNCIL_SEAT_TIMEOUT_MAX_MS)
          : COUNCIL_SEAT_TIMEOUT_DEFAULT_MS
      const failure = result.error ?? result.summary
      const objective = `复议任务 ${task.id}：${task.subject}`
      // 待审「草案」= 该任务本身 + 失败回执——席位看到的是「它做过、且这样失败了」
      const draft: CouncilDraft = {
        objective,
        items: [{ id: task.id, title: task.subject, detail: `${task.description}

【失败回执】
${failure}` }],
      }
      try {
        const seats = resolveCouncilSeats(input.seats, DEFAULT_COUNCIL_SEATS, service.seatCapacity()) as CouncilSeatSpec[]
        const outcome = await runCouncil(service, { objective, draft, seats, maxRounds, timeoutMs, caller }, compactSeats)
        return { kind: 'success', output: { rendered: outcome.rendered, verdict: outcome.verdict } }
      } catch (error) {
        if (error instanceof TeamError) return { kind: 'error', message: error.message }
        throw error
      }
    },
  }
}

export function createCouncilCompileTool(deps: CouncilCompileDeps): Tool {
  const { service, caller, lastVerdict } = deps
  return {
    name: COUNCIL_COMPILE_PLAN,
    readOnly: false,
    capability: 'team',
    description:
      '把**最近一次议会裁决**（convene_council 的结论）编译成共享任务板上的任务（**仅 Lead**）。只编译**无未化解否决**的裁决；条目按 `mergedItems` 逐条建任务（subject=标题、description=标题+细节，带 `[council:<itemId>]` 标记以便重复调用时跳过）。用 itemIds 可只编译其中几条。',
    parameters: {
      type: 'object',
      properties: {
        itemIds: {
          type: 'array',
          items: { type: 'string' },
          description: '只编译这些条目 id（缺省 = 全部条目）',
        },
      },
      required: [],
    },
    async run(input) {
      if (caller !== LEAD_NAME) {
        return { kind: 'error', message: `council_compile_plan: 只有 Team Lead 能把裁决编译为任务（当前 caller="${caller}"）` }
      }
      const verdict = lastVerdict()
      if (verdict === undefined) {
        return { kind: 'error', message: 'council_compile_plan: 没有可编译的议会裁决（先调用 convene_council）' }
      }
      // 决策 7：未化解的 blocking 否决 → **拒绝产出可执行产物**（编译即「可执行计划」）
      if (verdict.vetoes.length > 0) {
        return {
          kind: 'error',
          message: `council_compile_plan: 裁决含 ${verdict.vetoes.length} 条未化解否决（方案未通过），不可编译为任务：${verdict.vetoes
            .map((v) => v.itemId ?? v.key)
            .join(', ')}。先传 maxRounds:2 复议，或修订方案后重新召集。`,
        }
      }
      const filter = Array.isArray(input.itemIds) ? input.itemIds.filter((x): x is string => typeof x === 'string') : undefined
      const targets = filter === undefined ? verdict.mergedItems : verdict.mergedItems.filter((i) => filter.includes(i.id))
      if (targets.length === 0) {
        return { kind: 'error', message: 'council_compile_plan: 没有可编译的条目（itemIds 未命中任何条目？）' }
      }
      const existing = service.getTaskBoard()
      const created: { itemId: string; taskId: string }[] = []
      const skipped: string[] = []
      try {
        for (const item of targets) {
          const marker = `[council:${item.id}]`
          // 幂等：任务板里已有该条目的任务 → 跳过（不灌重复任务）
          if (existing.some((t) => t.description.includes(marker))) {
            skipped.push(item.id)
            continue
          }
          const title = item.title.trim() === '' ? item.id : item.title
          const subject = title.length > COMPILE_SUBJECT_MAX ? `${title.slice(0, COMPILE_SUBJECT_MAX - 1)}…` : title
          const task = await service.createTask({
            caller,
            subject,
            description: `${item.title}

${item.detail}
${marker}`,
          })
          created.push({ itemId: item.id, taskId: task.id })
        }
      } catch (error) {
        // 部分成功要说清楚（已建的不回滚——事件日志 append-only；如实报账）
        if (error instanceof TeamError) {
          const done = created.map((c) => c.taskId).join(', ') || '(无)'
          return { kind: 'error', message: `${error.message}（已入账：${done}；编译中止）` }
        }
        throw error
      }
      const lines = [`已从议会裁决编译 ${created.length} 条任务并计入任务板：`]
      for (const c of created) lines.push(`- ${c.taskId} ← ${c.itemId}`)
      if (skipped.length > 0) lines.push(`（已编译过、跳过 ${skipped.length} 条：${skipped.join(', ')}）`)
      lines.push('任务是**主动认领**的（pending 无主）——成员自行 team_task_list 看就绪项认领。')
      return { kind: 'success', output: lines.join('\n') }
    },
  }
}

export interface CouncilToolDeps {
  service: TeamService
  /** 调用者（仅 Lead 可召集议会）。 */
  caller: string
  /**
   * 席位会话的日志路径（由装配方给——council 不该知道 team 的存储布局）。
   * 用于**场末压缩**：议会结束后对参与席位的会话做一次折叠，
   * 使常驻席位的上下文**以「场」为界**收敛（而非等自动压缩在任意时刻触发）。
   */
  seatLogFile?: (authority: string) => string
  /** 场末压缩的保留窗口（缺省 6 条）。 */
  compactKeepMessages?: number
}

/**
 * 席位成员名：`<authority>#<seq>`（议会审计：席位名不可重用致同会话第二次召集必失败）。
 *
 * **为什么带序号**：daluo roster 的名字**永久占用**（含 failed 占位），席位直接叫
 * `expander` 会让「修订草案后重新召集」这条 spec 给的化解路径**完全不可用**。
 * 加序号后：既能每场新派成员，又保住「席位 = 成员、可 wake 复用会话」的设计。
 *
 * **血缘仍用原 authority**（`SeatContribution.authority`）——序号只用于成员寻址，
 * 不污染裁决里的问责血缘。序号的推导见 `nextCouncilSeq`（从日志恢复，非进程内计数）。
 */
function seatMemberName(authority: string): string {
  return authority
}

/** 席位产出的解析：容忍模型包 markdown 代码块。 */
function parseContribution(raw: string, authority: string): SeatContribution | undefined {
  const text = raw.trim()
  // 剥掉可能的 ```json 包裹
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  const candidates = fenced?.[1] !== undefined ? [fenced[1], text] : [text]
  for (const c of candidates) {
    try {
      const parsed = SeatContributionSchema.safeParse(JSON.parse(c))
      if (parsed.success) return { ...parsed.data, authority } // authority 以席位居（不信模型自带）
    } catch {
      // 继续试下一个候选
    }
  }
  return undefined
}

/**
 * 造 `convene_council` 工具。
 *
 * 流程：r1 各席位并行盲出 → 聚合 → **仅当有冲突且 maxRounds≥2** 才扇 r2 → 收敛 → 输出裁决。
 */
/**
 * 场末压缩工厂（两个议会工具共用：召集与复议都要给参与席位折叠一次）。
 * 失败静默（压缩是治理增强，不该成为新故障点）；无 seatLogFile（未装配）则 no-op。
 */
function makeCompactSeats(deps: CouncilToolDeps): (authorities: readonly string[]) => Promise<void> {
  const { seatLogFile, compactKeepMessages } = deps
  return async (authorities) => {
    if (seatLogFile === undefined) return
    for (const authority of authorities) {
      try {
        const log = await EventLog.restore(seatLogFile(authority))
        // **不 force**（G1-32 自审修正）：席位会话是**项目级持久、跨场复用**的（`runner.ts` 的
        // 「席位会话路径——项目级持久」），场末把它的历史头重写一遍，恰恰是在炸**下一场**要用的暖前缀
        // ——这正是 reclaim 闸要防的形状。故交给闸判：真值得（席位攒了足够多）才压，不值就原样留着。
        await compactOnce(log, { keepMessages: compactKeepMessages ?? COUNCIL_KEEP_MESSAGES })
      } catch {
        // 压缩失败静默：不影响裁决结果
      }
    }
  }
}

export function createCouncilTool(deps: CouncilToolDeps): Tool {
  const { service, caller, seatLogFile, compactKeepMessages } = deps

  const compactSeats = makeCompactSeats(deps)

  /** 该席位是否已建立（席位常设：已存在则唤醒而非新建）。 */
  const isSeatEstablished = (authority: string): boolean =>
    service.listMemberViews().some((m) => m.name === authority)

  return {
    name: CONVENE_COUNCIL,
    readOnly: false,
    capability: 'team',
    description:
      '召集议会：让多个**独立席位**评审一个方案，产出结构化裁决（哪些条目被接受/否决、有哪些风险和冲突）。席位=团队成员（会真实消耗 LLM 调用），故只在「方案确实需要多视角对抗」时用，别对小改动召集。默认 3 席（三柱），可传 seats 增减；席位数**有上限**（= team 的议会席位配额，缺省 8），超了直接报错。',
    parameters: {
      type: 'object',
      properties: {
        objective: { type: 'string', description: '待审方案的目标（一句话）' },
        draft: {
          type: 'object',
          description: '待审草案（可选；不传则各席位从 objective 自主提案）',
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: { id: { type: 'string' }, title: { type: 'string' }, detail: { type: 'string' } },
                required: ['id', 'title', 'detail'],
              },
            },
          },
        },
        seats: {
          type: 'array',
          description: `自定义席位（缺省三柱 ${DEFAULT_COUNCIL_SEATS.length} 席；上限见团队席位配额，超了报错）`,
          items: {
            type: 'object',
            properties: {
              authority: { type: 'string' },
              charter: { type: 'string' },
              pillar: { type: 'string', enum: ['expansion', 'constraint', 'balance'] },
              model: { type: 'string' },
            },
            required: ['authority', 'charter', 'pillar'],
          },
        },
        maxRounds: { type: 'number', description: '辩论轮数上限（缺省 1 = 只跑 r1；2 = 有冲突时扇 r2 复议）' },
        timeoutMs: {
          type: 'number',
          description: `单席位等待上限（毫秒；缺省 ${COUNCIL_SEAT_TIMEOUT_DEFAULT_MS}，上限 ${COUNCIL_SEAT_TIMEOUT_MAX_MS}）——超时即中断该席位止损并按失败留痕（法定人数照常判）`,
        },
      },
      required: ['objective'],
    },
    async run(input) {
      // 授权（议会审计：此前 caller 解构后从未使用 → 授权检查形同虚设）：
      // 议会是 **Lead 的特权编排**——它借 spawnTeammate 创建成员，若成员能自行召集，
      // 就能绕过扁平花名册（「成员不能再创建成员」）自行扩军。
      if (caller !== LEAD_NAME) {
        return { kind: 'error', message: `convene_council: 只有 Team Lead 能召集议会（当前 caller="${caller}"）` }
      }
      const objective = typeof input.objective === 'string' ? input.objective.trim() : ''
      if (!objective) return { kind: 'error', message: 'convene_council: 缺少 objective' }

      let seats: CouncilSeatSpec[]
      try {
        seats = resolveCouncilSeats(input.seats, DEFAULT_COUNCIL_SEATS, service.seatCapacity()) as CouncilSeatSpec[]
      } catch (error) {
        // 上限闸抛的是 TeamError：按本工具惯例转成 error 结果（不是 reject 出去）
        if (error instanceof TeamError) return { kind: 'error', message: error.message }
        throw error
      }
      const maxRounds = typeof input.maxRounds === 'number' ? input.maxRounds : 1
      const timeoutMs =
        typeof input.timeoutMs === 'number' && input.timeoutMs >= 100
          ? Math.min(input.timeoutMs, COUNCIL_SEAT_TIMEOUT_MAX_MS)
          : COUNCIL_SEAT_TIMEOUT_DEFAULT_MS
      const draft: CouncilDraft = {
        objective,
        items: Array.isArray((input.draft as { items?: unknown })?.items)
          ? ((input.draft as { items: CouncilDraft['items'] }).items)
          : [],
      }

      try {
        const outcome = await runCouncil(service, { objective, draft, seats, maxRounds, timeoutMs, caller }, compactSeats)
        return { kind: 'success', output: { rendered: outcome.rendered, verdict: outcome.verdict } }
      } catch (error) {
        if (error instanceof TeamError) return { kind: 'error', message: error.message }
        throw error
      }
    },
  }
}

/**
 * 跑一轮席位会话并取回产出：**后台起**（不占编排线程）+ 限时等待（决策 11）。
 *
 * 为什么必须限时：席位跑的是**完整 LLM 会话**，实测单个成员可跑 24 分钟；
 * 而 `convene_council` 是同步阻塞 Lead 的——没有预算，一个跑飞的席位就能把 Lead 钉住。
 * 超时后**主动中断**该席位（`interruptMember`）止损：只放开等待而不叫停，LLM 调用照样在烧。
 *
 * 中断/超时**不算 failed**（成员仍可唤醒复用），故这里只抛 SeatTimeoutError 交给调用方分类。
 */
async function runSeatTurn(
  service: TeamService,
  memberName: string,
  prompt: string,
  spawned: { seat: CouncilSeatSpec; caller: string } | undefined,
  timeoutMs: number,
): Promise<string> {
  if (spawned !== undefined) {
    await service.spawnTeammate(
      {
        name: memberName,
        description: `议会席位（${spawned.seat.pillar}柱）：${spawned.seat.charter}`,
        prompt,
        kind: 'seat',
        background: true, // 后台跑：编排侧用 waitForMember 限时收
        ...(spawned.seat.model ? { model: spawned.seat.model } : {}),
      },
      { caller: spawned.caller },
    )
  } else {
    await service.wakeMember({ name: memberName, prompt, background: true })
  }
  const waited = await service.waitForMember(memberName, timeoutMs)
  if (waited.status === 'completed') return waited.reply ?? ''
  if (waited.status === 'running') {
    // 超时：先叫停（止损），再抛——顺序重要，叫停失败也不能吞掉超时事实
    try {
      service.interruptMember({ caller: LEAD_NAME, name: memberName })
    } catch {
      // 已不在跑（刚好跑完）→ 不重要，超时结论照旧
    }
    throw new SeatTimeoutError(memberName, timeoutMs)
  }
  throw new Error(`席位 ${memberName} 执行未完成（${waited.status}）：${waited.reply ?? '(无信息)'}`)
}

/** 跑一个席位（spawn/wake → 解析产出；解析失败**单席重试一次**）。 */
async function runSeat(
  service: TeamService,
  seat: CouncilSeatSpec,
  objective: string,
  draft: CouncilDraft,
  caller: string,
  established: boolean,
  timeoutMs: number,
): Promise<SeatContribution | undefined> {
  const prompt = buildSeatPrompt(seat, objective, draft)
  const memberName = seatMemberName(seat.authority) // = authority（席位常设，无序号）
  // **席位常驻**：首次召集 spawn 建立，此后每场 **wake 复用同一成员会话**——
  // 于是配额只按「不同席位名」消耗一次，开多少场议会都不涨。
  // 且席位 `kind='seat'` 占**独立配额**（councilSeats），不挤占临时成员的 maxMembers。
  const raw = await runSeatTurn(service, memberName, prompt, established ? undefined : { seat, caller }, timeoutMs)
  const parsed = parseContribution(raw, seat.authority)
  if (parsed) return parsed
  // 单席重试一次（对齐 Tianshu——解析失败不静默降级为空意见）
  const raw2 = await runSeatTurn(service, memberName, SEAT_RETRY_HINT, undefined, timeoutMs)
  return parseContribution(raw2, seat.authority)
}

/** r2：唤醒各席位，让它们对冲突表态（**能看到彼此 r1 摘要**——交叉质询）。 */
async function runRebuttals(
  service: TeamService,
  seats: readonly CouncilSeatSpec[],
  contributions: readonly SeatContribution[],
  aggregate: ReturnType<typeof aggregateCouncil>,
  objective: string,
  timeoutMs: number,
): Promise<SeatRebuttal[]> {
  // 同样并行（席位间无依赖，各自对本席位相关的冲突表态）
  const results = await Promise.all(
    seats.map(async (seat) => {
      const self = contributions.find((c) => c.authority === seat.authority)
      if (self === undefined) return [] // 该席位 r1 没产出，不参与复议
      const prompt = buildRebuttalPrompt({
        objective,
        self: { authority: self.authority, summary: self.summary },
        peers: contributions.filter((c) => c.authority !== seat.authority).map((c) => ({ authority: c.authority, summary: c.summary })),
        conflicts: aggregate.conflicts,
      })
      try {
        // r2 同样限时（决策 11）：复议席位超时/失败 → 无表态（冲突保持 open，不静默放行）
        const raw = await runSeatTurn(service, seatMemberName(seat.authority), prompt, undefined, timeoutMs)
        return parseRebuttals(raw)
      } catch {
        return []
      }
    }),
  )
  return results.flat()
}

/** 席位 prompt（决定产出格式——结构化才能裁决）。 */
function buildSeatPrompt(seat: CouncilSeatSpec, objective: string, draft: CouncilDraft): string {
  const draftText =
    draft.items.length > 0
      ? `\n\n【待审草案】\n${draft.items.map((i) => `- [${i.id}] ${i.title}：${i.detail}`).join('\n')}`
      : '\n\n（无草案——请自主提案）'
  return (
    `你是议会的「${seat.authority}」席。章程：${seat.charter}\n\n` +
    `【目标】${objective}${draftText}\n\n` +
    `请评审并**只输出 JSON**（不要额外文字）：\n` +
    `{"summary":"你的核心观点一句话","additions":[{"id":"<条目id>","title":"","detail":""}],` +
    `"risks":[{"claim":"","severity":"low|medium|high","mitigation":"","itemId":"<可选>"}],` +
    `"challenges":[{"text":"","severity":"advisory|blocking"}],` +
    `"alternatives":[{"proposal":"","recommend":true,"rationale":""}]}\n\n` +
    `severity=blocking 表示**否决级**（未化解前计划不予通过）——**慎用**，必须给出具体依据。`
  )
}

const SEAT_RETRY_HINT = '你上一次的输出不是合法 JSON。请**只输出 JSON 对象**（不要 markdown 代码块、不要解释文字），字段同前。'

/** 解析 r2 表态（容忍代码块包裹）。 */
function parseRebuttals(raw: string): SeatRebuttal[] {
  const text = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  const candidates = fenced?.[1] !== undefined ? [fenced[1], text] : [text]
  for (const c of candidates) {
    try {
      const parsed = z
        .object({ rebuttals: z.array(z.object({ conflictKey: z.string(), stance: z.enum(['concede', 'hold', 'revise']), argument: z.string() })) })
        .safeParse(JSON.parse(c))
      if (parsed.success) return parsed.data.rebuttals
    } catch {
      // 试下一个候选
    }
  }
  return []
}

/** 裁决渲染（人类/模型可读）。 */
function renderVerdict(
  aggregate: ReturnType<typeof aggregateCouncil>,
  contributions: readonly SeatContribution[],
  failures: readonly SeatFailure[],
  round2Used: boolean,
  seats: readonly CouncilSeatSpec[],
): string {
  const lines: string[] = []
  lines.push(`## 议会裁决（${contributions.length} 席产出${round2Used ? '，经 r2 复议' : ''}）`)
  // 席位模型（议会审计：决策 8 声称的「异构议事会」此前在交付面不可审计）
  if (seats.length > 0) {
    const modelLine = seats
      .map((s) => `${s.authority}${s.model ? `@${s.model}` : '@会话模型'}`)
      .join(' · ')
    lines.push(`席位：${modelLine}`)
  }

  const vetoes = unresolvedBlockingConflicts(aggregate)
  if (vetoes.length > 0) {
    lines.push('', '### ⛔ 否决（blocking challenge 未化解）')
    for (const v of vetoes) lines.push(`- ${v.left}`)
    lines.push('', '**方案未通过。** 化解方式：传 maxRounds:2 让席位复议（concede/revise 可化解），或修订方案后重新召集。')
  }

  lines.push('', '### 条目')
  // **冲突的两侧都要可见**（议会审计）：mergedItems 按 id 合并，席位复用草案 id 时
  // 只渲染合并结果会让**草案原文在交付面消失**——读者会以为席位版本就是草案。
  // 故对每个有冲突的 id，把冲突两侧一并列出。
  const conflictsByItem = new Map<string, typeof aggregate.conflicts>()
  for (const c of aggregate.conflicts) {
    if (c.itemId === undefined) continue
    const list = conflictsByItem.get(c.itemId) ?? []
    list.push(c)
    conflictsByItem.set(c.itemId, list)
  }
  for (const item of aggregate.mergedItems) {
    lines.push(`- [${item.id}] ${item.title}：${item.detail}`)
    const cs = conflictsByItem.get(item.id)
    if (cs !== undefined) {
      for (const c of cs) {
        lines.push(`    · 冲突两侧：`)
        if (c.left !== item.detail) lines.push(`      - 原文：${c.left}`)
        lines.push(`      - 另一方：${c.right}`)
      }
    }
  }

  const accepted = aggregate.decisions.filter((d) => d.verdict === 'accepted')
  const deferred = aggregate.decisions.filter((d) => d.verdict === 'deferred')
  const rejected = aggregate.decisions.filter((d) => d.verdict === 'rejected')
  lines.push('', `### 决策（接受 ${accepted.length} / 暂缓 ${deferred.length} / 否决 ${rejected.length}）`)
  for (const d of [...accepted, ...deferred, ...rejected]) {
    lines.push(`- [${d.verdict}] (${d.source}) ${d.title}${d.conflictWith ? ` · 冲突 ${d.conflictWith}` : ''}`)
  }

  if (aggregate.conflicts.length > 0) {
    lines.push('', `### 冲突（${aggregate.conflicts.length}）`)
    for (const c of aggregate.conflicts) {
      lines.push(`- [${c.status}${c.severity === 'blocking' ? ' · blocking' : ''}] ${c.description}${c.resolution ? ` → ${c.resolution}` : ''}`)
    }
  }
  if (failures.length > 0) {
    // **两类失败分开列**（spec 决策 8）：「席位没起来」与「起来了但产出不可解析」截然不同
    lines.push('', `### 席位失败（${failures.length}）`)
    for (const f of failures) {
      const label =
        f.kind === 'seat_error' ? '席位执行异常' : f.kind === 'timeout' ? '席位超时（已中断止损）' : '产出解析失败'
      lines.push(`- ${f.authority}：${label} —— ${f.detail}`)
    }
  }
  return lines.join('\n')
}
