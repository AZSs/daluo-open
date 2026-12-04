/**
 * `run()` 的对外产物（`RunOutput`）与结束原因（`RunStopReason`）——**纯声明，零运行时**。
 *
 * **为什么独立成文件**（刀50 顺手拆）：`runner.ts` 已经顶在源码预算的 ceiling 上（红线 800 行、
 * 本文件历史上多次显式入账），而这一块是**不依赖 runner 任何实现**的类型声明 —— 搬出去是
 * 零运行时的拆分，`runner.ts` 继续 `export type` 它俩，既有 `import { RunOutput } from './runner.ts'`
 * 一个字都不用改（`packages/core/src/index.ts` 的导出面也不变）。
 */
import type { LlmUsage } from '../llm/client.ts'
import type { BudgetStopReason } from './budget.ts'

export interface RunOutput {
  reply: string
  logFile: string
  /**
   * 本会话的 **sessionId**（`G9-02`）：新会话 = 入参那个；`--resume` = 从日志恢复出来的**历史** id
   * （不是本次新生成的）——结构化输出的 `result.session_id` 取它，别拿文件名猜。
   */
  sessionId: string
  /** 本 run 实际发起的 request 轮数（成本可见性：父级据它判断子运行到底跑了多少）。 */
  turns?: number
  /**
   * 本 run 的 token 账（同 `message/assistant.usage` 的命名与语义：没拿到就缺省不写）。
   * ⚠ 这是**所有请求的累加**（多步工具调用 = 多次请求，每次都重发整份上下文）——「这一轮花了多少」，
   * **不是「此刻上下文有多满」**，后者看 `contextTokens`（刀50 的 249% 就是这么来的）。
   */
  usage?: LlmUsage
  /** **此刻上下文有多满**（刀50）：最后一次请求实测的 prompt，且晚于最后一次压缩。水位只认它。 */
  contextTokens?: number
  /**
   * **累计花费**（`spec/pricing.md` 演进节 / `spec/tui.md` 刀14）：直接取预算状态里那份，壳不重算；
   * **没配定价 / 模型无价 ⇒ 整块不出现**（口径同 `spec/pricing.md`：缺账不当 0）。
   */
  cost?: { total: number; currency: string }
  /**
   * 本次 run **生效的时长上限**（毫秒，来自 `budget.maxDurationMs`）——**没设就不出现**（不写 0、不写
   * 「无限制」）。给宿主算「超了多少」用：`budget-time` 是**回合边界**判据（`spec/budget.md` 决策 8），
   * 实际停止必然晚于它，宿主若把自己的硬超时设成「等于它」会撞上 SIGKILL，必须先知道我们内部设的是多少。
   */
  budgetMs?: number
  /**
   * 本次 run 的**实际墙钟**（毫秒，从预算状态起点算；`spec/budget-duration-observability.md`，2026-12-02）。
   * 有预算状态就有——编排器据此与 `budgetMs` 对照，不必自己计时。
   */
  elapsedMs?: number
  /** 只在 `budget-time` 停止且设了时长预算时出现：`elapsedMs − budgetMs`（≥ 0）——回合边界判据**实际超了多少**。 */
  budgetOverrunMs?: number
  /**
   * **整次 `run()` 的墙钟**（毫秒，含 queued 续跑的所有回合；2026-12-02 对抗审查）。
   *
   * 为什么与 `elapsedMs` 并存：queued 输入会让一个 run 拆成多个「预算周期」，每段各有一份预算状态与
   * `elapsedMs`（`elapsedMs − budgetMs` 只在同一段内有意义）。编排器要算外部硬超时的余量，要的是**整段**。
   * 没有 queued 时两者相等。
   */
  runElapsedMs?: number
  /**
   * run 的结束原因（缺省 = 正常结束）：**预算耗尽**（spec/budget.md）或**目标未确认完成**
   * （spec/a2-plan-goal.md A2b）。调用方可据它判断「是干完了，还是被截断了」。
   */
  stopReason?: RunStopReason
}

/**
 * run 的结束原因——预算截断 / 完成未被确认（目标未表态 / 改动未核验）/ 循环熔断
 * （拒绝回环 `denial-loop`、无进展重复 `repeat-loop`）。对齐 sirius 的 stopReason 语义。
 */
export type RunStopReason =
  | BudgetStopReason
  | 'goal-incomplete'
  | 'verification-missing'
  | 'denial-loop'
  | 'repeat-loop'
  | 'plan-unconverged'
  /** 回合**让出等待**（`P2`，spec/scheduler.md 演进）：后台任务还在跑，本轮主动收尾；
   *  任务完成后重新发起一轮即可继续（上下文不丢）。 */
  | 'waiting'
  /** 计划已提交（`exit_plan_mode` 结束回合）——**成功收尾**，不是异常停。 */
  | 'plan-submitted'
  /** 溢出自动恢复熔断（连续压缩仍超窗口）——优雅停，非抛异常（spec/compaction.md 演进节）。 */
  | 'compaction-failed'
  /**
   * **上一回合有「结果未知」调用未确认**（`P0-2`）：拒绝推进、一个事件都没写。
   * 「要不要重试一个可能已部分执行的动作」由人决定（`--resolve-unknown` 显式确认）。
   */
  | 'unknown-outcome'
  /**
   * **请求期间被中断**（`2026-12-04` 外部审计 `agent-loop.md`）：用户 Ctrl+C / 宿主 abort 落在 LLM
   * 请求期间。改前这一轮与「模型答了个空」在 `RunOutput` 上完全一样（`reply:''` + `stopReason:undefined`），
   * 编排器/评测会把中断记成完成。CLI/TUI/acp 各自用自己的 signal 兜过这一层，但**核心产物本身在撒谎**。
   */
  | 'aborted'
