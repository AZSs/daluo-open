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
import { formatAmount, type PricingTable } from '../session/pricing.ts'

/** 运行预算限额（都可选；全不设 = 无限制，行为与加预算前一致）。 */
export interface RunBudget {
  /** 最多几次 LLM 请求（一轮 = 一次 request）。对齐 claudecode 子代理缺省 200。 */
  maxTurns?: number
  /** 最多消耗多少 token（prompt+completion 累计，取 LLM 返回的真实 usage）。对齐 sirius/codex。 */
  maxTokens?: number
  /**
   * 最长运行时长（毫秒，从 run 开始算）。对齐 codex `timeUsedSeconds`。
   *
   * ⚠️ **回合边界判据，不是精确闹钟**（issue #47）：检查只发生在 `budget-guard`（发下一轮请求之前），
   * 所以**实际停止时刻会晚于上限**，晚多少 = 最后那一回合里最长的一串工具调用的耗时。这是**有意**的
   * ——中途打断工具会让「改了一半的文件」处于不一致状态，与「停得下来但补丁保不住」正好相反。
   * 实测：上限 1500s + 两条 `timeout 120/150` 的 bash ⇒ 实际 1717.5s（+14.5%）。外部硬超时因此
   * **必须留余量**（工具密集任务经验值 20–30%，见 `spec/budget.md` 决策 8）。
   */
  maxDurationMs?: number
  /**
   * 最多烧多少钱（**币种 = 定价表的 `pricing.currency`**，同币种比较；`spec/pricing.md` / `spec/budget.md` 演进）。
   * **没有定价表就不许设它**：成本会恒为 0、上限永不触发——装配期 fail loud（runner 里那道检查）。
   */
  maxCost?: number
}

/** 预算耗尽的终止原因（**可区分**——「哪条预算撑爆了」决定下一步怎么处理）。 */
export type BudgetStopReason = 'budget-turns' | 'budget-tokens' | 'budget-cost' | 'budget-time'

/** 预算运行态（进程内，per-run；由 runner 从 `RunInput.budget` 构造）。 */
export interface BudgetState {
  limits: RunBudget
  /** 已发起的 request 次数（request step 进入时 +1）。 */
  turns: number
  /** 已消耗 token（request step 从 response.usage 累计）。 */
  tokens: number
  /**
   * 累计的**输入** token 与其中的**缓存命中** token（provider 报了才累计；没报就缺省不写）。
   * **口径**：`tokens`（= 输入 + 输出）按**全价**记——预算因此是保守的（缓存命中那部分本可以更便宜，
   * 但我们不据此放宽预算：宁可早停，也不赌 provider 的计费口径）。这两项只用于**可观测性**：
   * 撞预算时告诉用户「这一轮的钱有多少其实是缓存命中」（没有它，人看到"token 用超了"会误判成真烧了钱）。
   */
  promptTokens?: number
  cachedTokens?: number
  /** 已花费金额（request step 按 `pricing` 表逐轮累计；币种见 `costCurrency`）。 */
  cost?: number
  /** `cost` 的币种（来自定价表；只用于展示，不换算）。 */
  costCurrency?: string
  /** run 开始时刻（epoch ms；时长预算据此算）。 */
  startedAt: number
  /** 命中预算时置位（run 结束原因）。 */
  stop?: BudgetStopReason
}

/** 轮次缺省上限（子代理/成员/产品主会话共用；对齐 claudecode 子代理缺省 200）。 */
export const DEFAULT_MAX_TURNS = 200

/**
 * 子代理缺省预算：`maxTurns: 200`——**直接对齐** claudecode `tools/AgentTool/forkSubagent.ts:65`
 * （其 fork 子代理的缺省值）。子代理与成员一样是完整 LLM 会话，同样需要上限。
 */
export const DEFAULT_SUBAGENT_BUDGET: RunBudget = { maxTurns: DEFAULT_MAX_TURNS }

/**
 * 产品主会话缺省预算（spec/budget.md「产品入口缺省」）：**所有产品入口**
 * （CLI run/chat/tui、HTTP server、MCP server）都套同一上限，缺省 200 轮。
 *
 * **为什么主会话也要缺省**（2026-09-14 实测）：产品入口此前一个都不传 budget（`run.ts:128`、
 * `chat.ts:98`、`tui.ts:87,128`、`server.ts:185`、`mcp-agent.ts:107` 均无 `budget`），于是
 * 一个打转的模型只能撞 `scheduler.MAX_STEPS` —— **抛异常**，产品直接 500/崩，用户看不到原因。
 * 上限该由产品给缺省、装配方仍可覆盖（`RunInput.budget` 优先），这与「库缺省不设、
 * 由嵌入方决定」并不冲突：**产品有产品语义，库没有**。
 *
 * **不是硬编码**：`DALUO_SESSION_MAX_TURNS` 可覆盖（长任务放宽 / 调试收紧）。
 */
export const DEFAULT_SESSION_BUDGET: RunBudget = { maxTurns: DEFAULT_MAX_TURNS }

/** 覆盖主会话轮次上限的 env 键（spec/budget.md）。 */
export const SESSION_MAX_TURNS_ENV = 'DALUO_SESSION_MAX_TURNS'
/** 覆盖主会话**成本**上限的 env 键（`G7-31`；币种同定价表，须与 `pricing.models` 一起用）。 */
export const SESSION_MAX_COST_ENV = 'DALUO_SESSION_MAX_COST'
/**
 * 覆盖主会话**墙钟**上限的 env 键（单位：分钟；`spec/budget.md` 演进，issue #46）。
 *
 * **为什么主会话需要它**：`budgetExceeded` 早就认 `maxDurationMs`（`budget-time`），但产品入口
 * 从来没人设过它 ⇒ 工具密集的循环里「轮数」根本不 bind（一轮里能调上百次工具，实测 109 次工具调用
 * 只算 2 个 turn），产品自己永远不会停，只能靠**外部 kill**。被 kill 时产品没有任何机会收尾、
 * 日志里也不会留一条「预算耗尽」——评测侧只能看到 `exit=null`，把「预算不够」记成「模型不会做」。
 *
 * **缺省仍不设**（`DEFAULT_SESSION_BUDGET` 里没有它）：改了缺省等于改所有既有用户的行为，而
 * 「跑多久算太久」是部署方的事（评测平台有 30 分钟墙、本机交互可能希望更松）。设了才 bind。
 */
export const SESSION_MAX_MINUTES_ENV = 'DALUO_SESSION_MAX_MINUTES'
/**
 * 主会话时长预算的**新名**（`spec/budget-duration-observability.md`，2026-12-02）：说清它是「回合边界的预算」，
 * 不是硬超时——旧名 `DALUO_SESSION_MAX_MINUTES` 暗示「到点就停」，编排器按字面把外部硬超时设成等于它，就会出现
 * 「软停还没到就被外杀」。旧名**仍然有效**（别名），两个都设且值不同 ⇒ fail loud。
 */
export const SESSION_DURATION_BUDGET_MINUTES_ENV = 'DALUO_SESSION_DURATION_BUDGET_MINUTES'
/**
 * 预警阈值：已用时长 ≥ 预算的 80%（在回合边界检查、一次 run 只报一次）。经验值，先不开旋钮。
 * 为什么是预警而不是闹钟：检查点与停止相同（回合边界），工具密集的一回合里它会「晚到」——与超限是同一个原因。
 */
export const BUDGET_TIME_WARNING_RATIO = 0.8

/** 时长预警的载荷（宿主回调 `onBudgetWarning` 的入参）。 */
export interface BudgetTimeWarning {
  limitMs: number
  elapsedMs: number
  remainingMs: number
  threshold: number
}

/**
 * 读「新名 / 旧名」一对旋钮的分钟数：新名优先；两者都设且不同 ⇒ 抛错点名两个；非法值 ⇒ 抛错点名**实际生效的那个名**。
 * 为什么两个都设相同不抛：别名迁移期两份配置同时存在是正常现象，值相同就没有歧义。
 */
function 别名分钟(env: Record<string, string | undefined>, 名: string, 旧名: string, 用途: string): number | undefined {
  // 只有**空串**算没设（与既有两个旋钮同规矩）；只含空白是坏值——trim 后再判会把「我明明设了」变成静默的「没设」
  const a = env[名] ?? ''
  const b = env[旧名] ?? ''
  // 只接受**十进制整数**（2026-12-02 对抗审查）：`Number()` 会把 `'1.0'`→1、`'0x10'`→16、`'1e2'`→100 吞下去，
  // 与「正整数分钟」的直觉不符，也会让别名比较得出意外结论。
  const 解析 = (raw: string, key: string): number => {
    if (!/^\d+$/.test(raw.trim())) {
      throw new Error(`${key} 非法：'${raw}' —— 须为正整数（${用途}；${key === 旧名 ? '旧名仍有效，新名见 ' + 名 : '回合边界的时长预算，不是硬超时'}）`)
    }
    const n = Number(raw.trim())
    if (n < 1) {
      throw new Error(`${key} 非法：'${raw}' —— 须为正整数（${用途}；${key === 旧名 ? '旧名仍有效，新名见 ' + 名 : '回合边界的时长预算，不是硬超时'}）`)
    }
    return n
  }
  const 新值 = a === '' ? undefined : 解析(a, 名)
  const 旧值 = b === '' ? undefined : 解析(b, 旧名)
  if (新值 !== undefined && 旧值 !== undefined && 新值 !== 旧值) {
    throw new Error(`${名} 与旧名 ${旧名} 都设了且值不同（${新值} vs ${旧值} 分钟）——只留一个`)
  }
  return 新值 ?? 旧值
}

/**
 * 从 env 解析产品主会话预算：缺省 `DEFAULT_SESSION_BUDGET`；三个旋钮各自覆盖
 * （`DALUO_SESSION_MAX_TURNS` / `DALUO_SESSION_MAX_COST` / `DALUO_SESSION_MAX_MINUTES`）。
 * 非法值（非正整数）**fail loud**——静默兜底会让「我明明设了 500」变成查不出的悬案。
 */
export function sessionBudgetFromEnv(env: Record<string, string | undefined>): RunBudget {
  const budget: RunBudget = { ...DEFAULT_SESSION_BUDGET }
  const raw = env[SESSION_MAX_TURNS_ENV]
  if (raw !== undefined && raw !== '') {
    const turns = Number(raw)
    if (!Number.isInteger(turns) || turns < 1) {
      throw new Error(`${SESSION_MAX_TURNS_ENV} 非法：'${raw}' —— 须为正整数（最多几次 LLM 请求）`)
    }
    budget.maxTurns = turns
  }
  // 成本上限（G7-31）：同样 fail loud——静默兜底会让「我明明设了 2 块钱」变成查不出的悬案。
  const rawCost = env[SESSION_MAX_COST_ENV]
  if (rawCost !== undefined && rawCost !== '') {
    const cost = Number(rawCost)
    if (!Number.isFinite(cost) || cost <= 0) {
      throw new Error(`${SESSION_MAX_COST_ENV} 非法：'${rawCost}' —— 须为正数（本次 run 的成本上限，币种同定价表）`)
    }
    budget.maxCost = cost
  }
  // 墙钟上限（issue #46）：单位是**分钟**（与 `DALUO_VERIFY_MAX_MINUTES` 同口径），内部换 ms。
  // 新名 `DALUO_SESSION_DURATION_BUDGET_MINUTES` 优先，旧名仍有效（spec/budget-duration-observability.md）。
  // 同样 fail loud：静默兜底会让「我明明设了 5 分钟」变成查不出的悬案。
  const minutes = 别名分钟(env, SESSION_DURATION_BUDGET_MINUTES_ENV, SESSION_MAX_MINUTES_ENV, '本次 run 的时长预算，单位分钟')
  if (minutes !== undefined) budget.maxDurationMs = minutes * 60_000
  return budget
}

/** 预算守门 step 的 id（tool-dispatch 回到它，而非直接回 request——分支是 step 不是 if）。 */
export const BUDGET_GUARD_STEP_ID = 'budget-guard'

/**
 * 是否已超限；超了就返回**哪条**（未超返回 undefined）。
 *
 * 检查顺序固定 turns → tokens → cost → time（同一次检查里可能多条同时超，取最先声明的——
 * 确定性优先，便于测试与复现）。
 *
 * **调用时机定了 `maxDurationMs` 的精度**（issue #47）：本函数只由 `budget-guard` 在**发下一轮请求之前**
 * 调（`createBudgetGuardStep`）。请求已发出、工具已开跑时不再检查——`tool-dispatch` 回归 `budget-guard`
 * 是唯一的重入点，所以「超了没」的粒度是**一回合**，不是毫秒。工具密集的一回合里可以塞下几百秒的
 * bash，实际停止因此会晚于上限（实测 +14.5%）。改这里之前先读 `spec/budget.md` 决策 8。
 */
export function budgetExceeded(state: BudgetState, now: number = Date.now()): BudgetStopReason | undefined {
  const { maxTurns, maxTokens, maxCost, maxDurationMs } = state.limits
  if (maxTurns !== undefined && state.turns >= maxTurns) return 'budget-turns'
  if (maxTokens !== undefined && state.tokens >= maxTokens) return 'budget-tokens'
  if (maxCost !== undefined && (state.cost ?? 0) >= maxCost) return 'budget-cost'
  if (maxDurationMs !== undefined && now - state.startedAt >= maxDurationMs) return 'budget-time'
  return undefined
}

/**
 * 装配期硬前置（`G7-31` + 2026-10-23 扩展）：设了 `maxCost` ⇒ **整条模型 chain** 都要有价。
 *
 * 为什么是链而不是一个名字：capacity 错（429/529）时 transport 会换到 `fallbackModels` 里的模型
 * （`LlmClient.modelChain`）；链上任何一个没价，那一轮 `budgetState.cost` 就不计 ⇒ `budget-cost`
 * 永不命中 —— 与「整张表没配」是同一个悬案。缺价的**全部点名**（只报一个会让人配完再撞一次）。
 *
 * 边界：**只在设了 `maxCost` 时**调用。不设成本上限就不拒跑 —— 无价的轮次由 `pricing.ts` 的
 * `unpriced` 如实标注（`daluo usage` 印「未定价 N 轮」），拒跑一份能算清 90% 的账没有意义。
 */
export function assertCostBudgetPriced(chain: readonly string[], table: PricingTable | undefined, maxCost: number): void {
  const 没价 = chain.filter((m) => table?.models[m] === undefined)
  if (没价.length === 0) return
  const 链 = chain.length > 1 ? '（capacity 错时 transport 会换到链上其余模型，链上每个都要有价）' : ''
  throw new Error(
    `budget.maxCost=${maxCost} 已设，但没有 ${没价.map((m) => `「${m}」`).join(' / ')} 的定价：` +
      `成本恒为 0、上限永不触发${链}。请配 pricing.models（spec/pricing.md）。`,
  )
}

/** 人类可读的终止说明（写进返回文本，供 Lead/用户看见——对齐 claudecode 的 max turns 提示）。 */
export function describeBudgetStop(reason: BudgetStopReason, state: BudgetState): string {
  const parts: string[] = []
  if (state.limits.maxTurns !== undefined) parts.push(`maxTurns=${state.limits.maxTurns}`)
  if (state.limits.maxTokens !== undefined) parts.push(`maxTokens=${state.limits.maxTokens}`)
  if (state.limits.maxCost !== undefined) parts.push(`maxCost=${state.limits.maxCost}`)
  if (state.limits.maxDurationMs !== undefined) parts.push(`maxDurationMs=${state.limits.maxDurationMs}`)
  const which: Record<BudgetStopReason, string> = {
    'budget-turns': '轮次',
    'budget-tokens': 'token',
    'budget-cost': '成本',
    'budget-time': '时长',
  }
  // 花了多少也说出来（只说上限，使用者不知道离上限多远，也不知道是不是刚过线）
  const 已花 = state.cost !== undefined
    ? `；已花 ${formatAmount(state.cost)}${state.costCurrency !== undefined ? ` ${state.costCurrency}` : ''}`
    : ''
  // 命中率只在 provider 真报过 cachedTokens 时写（没报就不编——与用量展示同一条口径）
  const 缓存 = state.cachedTokens !== undefined && state.promptTokens !== undefined && state.promptTokens > 0 && state.cachedTokens > 0
    ? `；其中 ${state.cachedTokens}/${state.promptTokens} 输入 token 命中前缀缓存（${Math.round((state.cachedTokens / state.promptTokens) * 100)}%）——那部分通常计价更低`
    : ''
  return `⛔ 已达运行预算（${which[reason]}上限；${parts.join(' / ')}）${已花}——本次执行被停止，未完成的部分需要另行处理（拆小任务 / 提高预算后重试）${缓存}`
}

/**
 * 预算守门：超限 → 置 stop + 走向 end；未超/无预算 → 直通 request。已用时长到阈值则**预警一次**（宿主回调，可选）。
 *
 * **去重分两层**（2026-12-02 对抗审查）：本函数记「这个预算周期报过没有」；`run` 级的「整次 run 只报一次」
 * 由 `runner` 包装回调实现——queued 输入会让 `runInner` 递归、每个回合新建一份预算状态与一个守卫实例，
 * 只在本函数里去重会在一次 `run()` 里报多次（实测 2 次）。
 */
export function createBudgetGuardStep(opts: { onWarning?: (warning: BudgetTimeWarning) => void } = {}): Step {
  let 已预警 = false // 一个预算周期（一次 runInner）最多报一次；跨周期的去重在 runner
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
      // 预警（spec/budget-duration-observability.md）：与停止同一个检查点——在回合边界看「用了几成」，
      // 到 80% 报一次。它不改变任何停止判定，只是让宿主/编排器在软停到来之前先知道。
      const limit = state.limits.maxDurationMs
      if (!已预警 && limit !== undefined && opts.onWarning !== undefined) {
        const elapsed = Date.now() - state.startedAt
        if (elapsed >= limit * BUDGET_TIME_WARNING_RATIO) {
          已预警 = true
          opts.onWarning({ limitMs: limit, elapsedMs: elapsed, remainingMs: Math.max(0, limit - elapsed), threshold: BUDGET_TIME_WARNING_RATIO })
        }
      }
      return { next: 'request' }
    },
  }
}

/**
 * 验证者缺省预算（spec/a2-plan-goal.md A2b-6）：**比子代理更紧**，因为它与子代理有两个差别。
 *
 * 1. **阻塞式**：`verify_work` 是同步工具调用——父级全程在等（实测三次验证让父级挂了 16 / 30.7 / 37 分钟）。
 *    子代理可以 run_in_background（父级继续干活），验证者不能，所以它的上限直接等于父级的墙钟。
 * 2. **成本/收益不对称**：验证者做的是**对抗性复检**，边际收益随轮数快速衰减（实测 82–137 轮里
 *    大量轮次花在枚举而非抽样）。缺省给 60 轮 / 10 分钟：够写脚本批量核算 + 抽检，不够逐条人工过。
 *
 * 放宽由装配方或 env 旋钮给（`DALUO_VERIFY_MAX_TURNS` / `DALUO_VERIFY_MAX_MINUTES`）——
 * 被截断的验证**不算通过**（工具侧降级为 inconclusive），所以「放宽」必须是显式动作，不能靠默认值兜。
 */
export const DEFAULT_VERIFY_BUDGET: RunBudget = { maxTurns: 60, maxDurationMs: 10 * 60_000 }

/** 放宽/收紧验证者轮次上限的 env 键。 */
export const VERIFY_MAX_TURNS_ENV = 'DALUO_VERIFY_MAX_TURNS'
/** 放宽/收紧验证者时长上限的旧名（单位：分钟；仍有效）。 */
export const VERIFY_MAX_MINUTES_ENV = 'DALUO_VERIFY_MAX_MINUTES'
/** 放宽/收紧验证者时长预算的新名（单位：分钟；`spec/budget-duration-observability.md`）。 */
export const VERIFY_DURATION_BUDGET_MINUTES_ENV = 'DALUO_VERIFY_DURATION_BUDGET_MINUTES'
/** 小改动豁免阈值（行）：单文件 + 改动 ≤ N 行 + 跑过成功验证 ⇒ 不另起验证者（`0` = 关闭分级）。 */
export const VERIFY_SMALL_EDIT_LINES_ENV = 'DALUO_VERIFY_SMALL_EDIT_LINES'

/**
 * 从 env 解析「小改动豁免阈值」（行）。缺省 `20`；`0` = 关闭分级；非法值 **fail loud**
 * （与 `verifyBudgetFromEnv` 同规矩：静默兜底会让「我明明关了分级」变成查不出的悬案）。
 */
export function smallEditLinesFromEnv(env: Record<string, string | undefined>): number {
  const raw = env[VERIFY_SMALL_EDIT_LINES_ENV]
  if (raw === undefined || raw === '') return 20
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${VERIFY_SMALL_EDIT_LINES_ENV} 非法：'${raw}' —— 须为非负整数（0 = 关闭分级）`)
  return n
}

/**
 * 从 env 解析验证者预算：缺省 `DEFAULT_VERIFY_BUDGET`；两个旋钮各自覆盖。
 * 非法值（非正整数）**fail loud**——与 `sessionBudgetFromEnv` 同规矩：
 * 静默兜底会让「我明明设了 200 轮」变成查不出的悬案。
 */
export function verifyBudgetFromEnv(env: Record<string, string | undefined>): RunBudget {
  const positive = (raw: string | undefined, key: string): number | undefined => {
    if (raw === undefined || raw === '') return undefined
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1) throw new Error(`${key} 非法：'${raw}' —— 须为正整数`)
    return n
  }
  const turns = positive(env[VERIFY_MAX_TURNS_ENV], VERIFY_MAX_TURNS_ENV)
  const minutes = 别名分钟(env, VERIFY_DURATION_BUDGET_MINUTES_ENV, VERIFY_MAX_MINUTES_ENV, '验证者的时长预算，单位分钟')
  return {
    maxTurns: turns ?? DEFAULT_VERIFY_BUDGET.maxTurns,
    maxDurationMs: minutes === undefined ? DEFAULT_VERIFY_BUDGET.maxDurationMs : minutes * 60_000,
  }
}

/**
 * 验证者被截断时给模型/人看的一句话（spec/a2-plan-goal.md A2b-6）。
 *
 * **按 reason 分支**：budget 类停因各给对应维度的上限与旋钮名（不写出来，模型只会重试同样预算、
 * 再被截断一次）；非预算类停因（如 repeat-loop）只说「未跑完」——旋钮帮不上忙，带了只会误导
 * （如「上限 N 轮可放宽」对重复熔断毫无意义）。
 */
export function describeVerifyStop(reason: string, budget: RunBudget): string {
  const tail = '——没跑完的验证不当作通过；要么缩小主张范围重验，要么由装配方放宽预算后再验。'
  // 对应上限缺失（如嵌入方自定义判停）→ 不猜数、不提旋钮
  if (reason === 'budget-turns') {
    const limit = budget.maxTurns !== undefined ? `上限 ${budget.maxTurns} 轮（${VERIFY_MAX_TURNS_ENV} 可放宽）` : '嵌入方自定义上限'
    return `验证者未跑完：${reason}（${limit}）${tail}`
  }
  if (reason === 'budget-time') {
    const limit = budget.maxDurationMs !== undefined ? `预算 ${Math.round(budget.maxDurationMs / 60_000)} 分钟（${VERIFY_DURATION_BUDGET_MINUTES_ENV} 可放宽；旧名 ${VERIFY_MAX_MINUTES_ENV} 仍有效）` : '嵌入方自定义上限'
    return `验证者未跑完：${reason}（${limit}）${tail}`
  }
  if (reason === 'budget-tokens') {
    // token 维度没有 env 旋钮（VERIFY_MAX_TURNS/MINUTES 管不到它）——不许误导
    const limit = budget.maxTokens !== undefined ? `上限 ${budget.maxTokens} token` : '嵌入方自定义上限'
    return `验证者未跑完：${reason}（${limit}）${tail}`
  }
  return `验证者未跑完：${reason}——没跑完的验证不当作通过。`
}

/**
 * `RunOutput` 里「**有预算才有口径**」的那几个字段（不编造：无预算 ⇒ 没有 `turns`；没设时长 ⇒
 * 没有 `budgetMs`，不写 0）。
 *
 * **停止时回报事实**（`spec/budget-duration-observability.md`，2026-12-02）：`elapsedMs` 是本次 run 的实际墙钟
 * （从预算状态起点算），有预算状态就有；`budgetOverrunMs` 只在 `budget-time` 停止且设了时长预算时出现
 * （= `elapsedMs − budgetMs`）——编排器拿它就能看到「回合边界判据实际超了多少」，不必自己猜。
 *
 * 为什么抽成函数：`runner.ts` 顶在源码预算 ceiling 上（`check:budget` 只降不升），而这几行原本是
 * 返回对象里最长的一段「同口径」拼装——集中到这里既省行数，也让「哪些字段是预算产物」一眼可查。
 */
export function budgetOutputFields(
  state: BudgetState | undefined,
  stopReason?: string,
): { turns?: number; budgetMs?: number; elapsedMs?: number; budgetOverrunMs?: number } {
  if (state === undefined) return {}
  const ms = state.limits.maxDurationMs
  const elapsedMs = Math.max(0, Date.now() - state.startedAt)
  return {
    turns: state.turns,
    elapsedMs,
    ...(ms === undefined ? {} : { budgetMs: ms }),
    ...(ms !== undefined && stopReason === 'budget-time' ? { budgetOverrunMs: Math.max(0, elapsedMs - ms) } : {}),
  }
}
