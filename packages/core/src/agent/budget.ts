/**
 * 运行预算（spec/budget.md）：单次 run 的**上限**——轮次 / token / 时长，超限**优雅停**
 * （不是崩溃、不是 fail-loud 死循环护栏）。
 *
 * **为什么需要**：成员/子代理跑的是完整 LLM 会话，可能跑飞——真实事故：一个成员连续工作
 * **24 分钟、213 次工具调用**，期间 Lead 全程阻塞（`wait_agent`/议会超时只能放开「等」，
 * 拦不住它继续烧）。`scheduler.MAX_STEPS` 是**防死循环的兜底**（1000 步 + 抛错），
 * 语义与「预算」不同：预算是**正常业务上限**，到了就停，并把原因交回调用方。
 *
 * **对齐上游**（实读）：
 * - claudecode：子代理缺省 `maxTurns: 200`（`tools/AgentTool/forkSubagent.ts:65`）；
 *   主循环 `maxTurns` → `errors: ['Reached maximum number of turns (N)']`、
 *   `maxBudgetUsd` → `subtype: 'error_max_budget_usd'`——**返回结构化结果，不抛错**
 *   （`QueryEngine.ts:862-876,972-1001`）；超限提示**写进返回文本**（`runAgent.ts:772-780`）。
 * - sirius：`tokenBudget` + `maxTurns`，`stopReason = 'max-turns'`（`sdk/src/engine/agent.ts:115-146,271-274`）。
 * - codex：`ThreadGoal { tokenBudget, tokensUsed, timeUsedSeconds, status: 'budgetLimited' }`
 *   ——token 预算与**时长**都记账，且有独立的 `budgetLimited` 状态。
 *
 * **本模块的定位**：纯逻辑（`budgetExceeded` 可单测）+ 一个 **Step**（原则③：分支是 Step 不是 if）。
 * 无限额时该 step 直通（无条件装配，保持步骤链静态）。
 */
import type { Step, StepContext } from '../session/scheduler/scheduler.ts'

/** 运行预算限额（都可选；全不设 = 无限制，行为与加预算前一致）。 */
export interface RunBudget {
  /** 最多几次 LLM 请求（一轮 = 一次 request）。对齐 claudecode 子代理缺省 200。 */
  maxTurns?: number
  /** 最多消耗多少 token（prompt+completion 累计，取 LLM 返回的真实 usage）。对齐 sirius/codex。 */
  maxTokens?: number
  /** 最长运行时长（毫秒，从 run 开始算）。对齐 codex `timeUsedSeconds`。 */
  maxDurationMs?: number
}

/** 预算耗尽的终止原因（**可区分**——「哪条预算撑爆了」决定下一步怎么处理）。 */
export type BudgetStopReason = 'budget-turns' | 'budget-tokens' | 'budget-time'

/** 预算运行态（进程内，per-run；由 runner 从 `RunInput.budget` 构造）。 */
export interface BudgetState {
  limits: RunBudget
  /** 已发起的 request 次数（request step 进入时 +1）。 */
  turns: number
  /** 已消耗 token（request step 从 response.usage 累计）。 */
  tokens: number
  /** run 开始时刻（epoch ms；时长预算据此算）。 */
  startedAt: number
  /** 命中预算时置位（run 结束原因）。 */
  stop?: BudgetStopReason
}

/**
 * 子代理缺省预算：`maxTurns: 200`——**直接对齐** claudecode `tools/AgentTool/forkSubagent.ts:65`
 * （其 fork 子代理的缺省值）。子代理与成员一样是完整 LLM 会话，同样需要上限。
 */
export const DEFAULT_SUBAGENT_BUDGET: RunBudget = { maxTurns: 200 }

/** 预算守门 step 的 id（tool-dispatch 回到它，而非直接回 request——分支是 step 不是 if）。 */
export const BUDGET_GUARD_STEP_ID = 'budget-guard'

/**
 * 是否已超限；超了就返回**哪条**（未超返回 undefined）。
 *
 * 检查顺序固定 turns → tokens → time（同一次检查里可能多条同时超，取最先声明的——
 * 确定性优先，便于测试与复现）。
 */
export function budgetExceeded(state: BudgetState, now: number = Date.now()): BudgetStopReason | undefined {
  const { maxTurns, maxTokens, maxDurationMs } = state.limits
  if (maxTurns !== undefined && state.turns >= maxTurns) return 'budget-turns'
  if (maxTokens !== undefined && state.tokens >= maxTokens) return 'budget-tokens'
  if (maxDurationMs !== undefined && now - state.startedAt >= maxDurationMs) return 'budget-time'
  return undefined
}

/** 人类可读的终止说明（写进返回文本，供 Lead/用户看见——对齐 claudecode 的 max turns 提示）。 */
export function describeBudgetStop(reason: BudgetStopReason, state: BudgetState): string {
  const parts: string[] = []
  if (state.limits.maxTurns !== undefined) parts.push(`maxTurns=${state.limits.maxTurns}`)
  if (state.limits.maxTokens !== undefined) parts.push(`maxTokens=${state.limits.maxTokens}`)
  if (state.limits.maxDurationMs !== undefined) parts.push(`maxDurationMs=${state.limits.maxDurationMs}`)
  const which: Record<BudgetStopReason, string> = {
    'budget-turns': '轮次',
    'budget-tokens': 'token',
    'budget-time': '时长',
  }
  return `⛔ 已达运行预算（${which[reason]}上限；${parts.join(' / ')}）——本次执行被停止，未完成的部分需要另行处理（拆小任务 / 提高预算后重试）`
}

/** 预算守门：超限 → 置 stop + 走向 end；未超/无预算 → 直通 request。 */
export function createBudgetGuardStep(): Step {
  return {
    id: BUDGET_GUARD_STEP_ID,
    async run(ctx: StepContext) {
      const state = ctx.budgetState
      if (!state) return { next: 'request' } // 无预算 → 直通（无条件装配，链保持静态）
      const hit = budgetExceeded(state)
      if (hit !== undefined) {
        state.stop = hit
        return { next: 'end', reason: hit }
      }
      return { next: 'request' }
    },
  }
}
