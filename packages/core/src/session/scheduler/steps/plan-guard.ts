/**
 * `plan-guard`：计划模式的**收敛压力**（spec/plan-mode.md 演进节，2026-09-14 真跑后加）。
 *
 * **为什么需要**（真跑复现，非推演）：拿真需求在 `opencode`（6095 文件）上跑「只读探索 + 出计划」——
 * 模型**第 3 轮就自主 `enter_plan_mode`**、护栏也对（写类调用 0 次、0 次写入、探索方向命中
 * ground truth 的 5 个关键文件中的 4 个），但**到 60 轮预算耗尽都没调 `exit_plan_mode`**：
 * 一份计划都没提交，60 轮 assistant 文本产出 **0 段**。
 *
 * **根因**：所有「该收尾了」的压力都装在**文本出口**（`completion-guard` 只在文本出口触发），
 * 而纯 tool-call 循环永远走不到文本出口。这与 `f028d16` 修的「只调工具的 run，所有结束闸都够不着」
 * 是**同一个根**，只是这次表现为「计划出不来」。
 *
 * **语义**：plan 活跃期间数「最近一次 enter 之后的 assistant 条数」（从事件日志推导，不新增状态）——
 * 到 `nudgeAt`（缺省 8/14）各注入一条 `[system 纠正]` 提醒模型收敛；到 `planMaxTurns`（缺省 20）
 * 直接 `end`（`stopReason: 'plan-unconverged'` + 说明写进返回文本）。
 * **不替模型 exit**：计划必须由模型自己产出，本闸只做「提醒 + 有界止损」。
 */
import type { Step, StepOutcome } from '../scheduler.ts'
import type { EventLog } from '../../event-log.ts'
import type { SessionEvent } from '../../event/schema.ts'
import { BUDGET_GUARD_STEP_ID } from '../../../agent/budget.ts'
import { EXIT_PLAN_MODE } from '../../../agent/tools/names.ts'

export const PLAN_GUARD_STEP_ID = 'plan-guard'

/** 提醒档（plan 活跃轮数）：到点各提醒一次，不重复。 */
export const DEFAULT_PLAN_NUDGE_TURNS: readonly number[] = [8, 14]
/**
 * plan 活跃轮数上限：超过即优雅停。
 * **取值理由（我们的选择，非抄来的数）**：事故形态是 **57 个 plan 轮不收敛**；20 轮 ≈ 40 次工具调用，
 * 仍允许充分探索，同时把「无边界探索」变成有界且可解释的停。
 * Tianshu 的 `exploration-stall`（只读连续 12 提醒/15 硬拦）是相邻参照，但它按「只读轮」计、
 * 与 plan 模式无关，故不照搬其数值。
 */
export const DEFAULT_PLAN_MAX_TURNS = 20

/**
 * kick 档：plan 轮数到此值时，**下一个 request 收走探索工具**（只留 `concludesTurn` 的工具），
 * 逼模型产出文本/计划（spec/plan-mode.md 演进节）。
 * **为什么是确定性分层**：实测模型永远在 tool_calls 循环里、assistant 文本 0 段——劝导无效，
 * 只能改它的可选动作集；且不引 Tianshu 的 `shouldKick`（其实读纠正：那条判据数学不可达、发火率 0.0%）。
 */
export const DEFAULT_PLAN_KICK_TURNS = 16

/** 熔断记录（`plan-guard` step 置、runner 读来生成终止说明与 stopReason）。 */
export interface PlanStop {
  /** 停时的 plan 活跃轮数。 */
  turns: number
  /** 本次装配的上限。 */
  maxTurns: number
}

/** 终止说明（写进返回文本，与 budget/denial/repeat 的既有形态一致）。 */
export function describePlanStop(stop: PlanStop): string {
  return `⛔ 计划模式探索未收敛：已连续 ${stop.turns} 轮只读探索但始终没有用 ${EXIT_PLAN_MODE} 提交计划`
    + `（上限 ${stop.maxTurns} 轮）——本次执行已停止，**没有产出计划**。`
    + '请把需求收窄后再试，或直接进入实现（跳过计划阶段）。'
}

/**
 * plan 活跃轮数：最近一次 `plan/mode{active:true}` 之后的 `message/assistant` 条数。
 * plan 未激活 → 0；找不到 enter 事件 → 0（**定不了就不计**，宁可漏停也不误停）。
 */
export function planTurnsSinceEnter(events: readonly SessionEvent[], planActive: boolean): number {
  if (!planActive) return 0
  let enterIdx = -1
  for (let i = 0; i < events.length; i++) {
    const e = events[i]
    if (e !== undefined && e.type === 'plan/mode' && e.active) enterIdx = i
  }
  if (enterIdx < 0) return 0
  let turns = 0
  for (let i = enterIdx + 1; i < events.length; i++) {
    if (events[i]?.type === 'message/assistant') turns += 1
  }
  return turns
}

/** 提醒文案（点名 exit_plan_mode 与轮数，给模型可执行的动作）。 */
export function planNudgeText(turns: number, maxTurns: number): string {
  return `你在计划模式已连续 ${turns} 轮只读探索，但还没有用 ${EXIT_PLAN_MODE} 提交计划。`
    + `请立刻收敛：现在就用 ${EXIT_PLAN_MODE} 提交计划（要做什么 / 改哪些文件 / 分几步 / 怎么验证），`
    + `不要再继续无边界探索（再有 ${Math.max(0, maxTurns - turns)} 轮仍未提交，本次执行会被停止且拿不到计划）。`
}

export interface PlanGuardConfig {
  /** 未到上限时回到哪一步（缺省回预算守门，与链上既有去向一致）。 */
  next?: string
  /** 提醒档（缺省 `DEFAULT_PLAN_NUDGE_TURNS`；须为 ≥1 的整数、非空、无重复，否则 fail loud）。 */
  nudgeAt?: readonly number[]
  /** plan 活跃轮数上限（缺省 `DEFAULT_PLAN_MAX_TURNS`；须为 ≥1 的整数，否则 fail loud）。 */
  planMaxTurns?: number
  /** kick 档：到该 plan 轮数时下一轮收走探索工具（缺省 `DEFAULT_PLAN_KICK_TURNS`）。 */
  kickAt?: number
}

export function createPlanGuardStep(config: PlanGuardConfig = {}): Step {
  const next = config.next ?? BUDGET_GUARD_STEP_ID
  const nudgeAt = [...(config.nudgeAt ?? DEFAULT_PLAN_NUDGE_TURNS)].sort((a, b) => a - b)
  if (nudgeAt.length === 0) throw new Error('plan-guard: nudgeAt 不能为空')
  for (const v of nudgeAt) {
    if (!Number.isInteger(v) || v < 1) throw new Error(`plan-guard: 非法 nudgeAt ${v} —— 须为 ≥1 的整数`)
  }
  if (new Set(nudgeAt).size !== nudgeAt.length) throw new Error('plan-guard: nudgeAt 不能有重复')
  const planMaxTurns = config.planMaxTurns ?? DEFAULT_PLAN_MAX_TURNS
  const kickAt = config.kickAt ?? DEFAULT_PLAN_KICK_TURNS
  if (!Number.isInteger(kickAt) || kickAt < 1) {
    throw new Error(`plan-guard: 非法 kickAt ${kickAt} —— 须为 ≥1 的整数`)
  }
  if (!Number.isInteger(planMaxTurns) || planMaxTurns < 1) {
    throw new Error(`plan-guard: 非法 planMaxTurns ${planMaxTurns} —— 须为 ≥1 的整数`)
  }
  const nudgeSet = new Set(nudgeAt)
  /** 已提醒过的轮数（同一轮不重复刷屏；离开 plan 模式后重置）。 */
  let nudgedTurn = -1
  /** 是否已 kick（只 kick 一轮；离开 plan 模式后重置）。 */
  let kicked = false

  return {
    id: PLAN_GUARD_STEP_ID,
    async run(ctx, log: EventLog): Promise<StepOutcome> {
      if (log.state?.planMode !== true) {
        nudgedTurn = -1 // 不在计划模式（或已 exit）→ 归零，再次进入重新计
        kicked = false
        return { next }
      }
      const turns = planTurnsSinceEnter(log.snapshot(), true)
      if (turns >= planMaxTurns) {
        ctx.planStop = { turns, maxTurns: planMaxTurns }
        return { next: 'end', reason: 'plan-unconverged' }
      }
      // kick 档（确定性）：到点收走探索工具一轮，逼模型产出（spec/plan-mode.md 演进节）
      if (turns === kickAt && !kicked) {
        kicked = true
        ctx.planKick = true
        const sessionId = log.state.sessionId
        if (sessionId !== undefined) {
          await log.append({
            sessionId,
            seq: log.snapshot().length + 1,
            ts: new Date().toISOString(),
            type: 'message/user',
            content: `[system 纠正] 本轮**不提供探索工具**：请直接产出计划并用 ${EXIT_PLAN_MODE} 提交。`
              + `\n计划要求：每一步带 \`路径:行号\` 锚点（基于你真读过的内容；核不到的写「未核实」+ 原因，别编）。`
              + `\n提交前自检：① 入口/注册点在哪 ② flag/env 在哪定义与读取 ③ 受影响调用方有哪些 ④ 测试在哪个文件 ⑤ 本次**未核实**的是哪部分。`,
          })
        }
        return { next, reason: 'plan-kick' }
      }
      if (nudgeSet.has(turns) && nudgedTurn !== turns) {
        nudgedTurn = turns
        const sessionId = log.state.sessionId
        if (sessionId !== undefined) {
          await log.append({
            sessionId,
            seq: log.snapshot().length + 1,
            ts: new Date().toISOString(),
            type: 'message/user',
            content: `[system 纠正] ${planNudgeText(turns, planMaxTurns)}`,
          })
          return { next, reason: `plan-nudged-${turns}` }
        }
      }
      return { next }
    },
  }
}
