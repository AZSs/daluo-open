/**
 * 声明式 steps 调度器 v1（spec: spec/scheduler.md）。
 * 三原则③的实现：主循环是 steps[] 步进调度器，outcome 驱动游标。
 * 调度器/主循环里不出现任何业务分支关键词（overflow/textLoop/compaction/fork）——它们是 step。
 */
import type { EventLog } from '../event-log.ts'

export type StepId = string

/**
 * Step 运行上下文（三原则②「决策点经 ctx」的承载点）。
 * 具体决策点（工具执行前/请求前/错误处理拦截）随各真实 step 落地时经此扩充
 * （plugin 挂 ctx.waterfall/事件）。
 */
export interface StepContext {
  /** v1: overflow 触发信号注入（模拟 LLM context-overflow 返回；真 LLM 是 transport 模块替换点）。 */
  overflow?: { triggered: true } | { triggered: false }
}

export interface StepOutcome {
  /** 下一步 step id，或 'end' 结束。 */
  next: StepId | 'end'
  /** 可选：调试/审计用原因。 */
  reason?: string
}

export interface Step {
  id: StepId
  /** run 里经 ctx 做决策点、经 log append 事件/读状态；返回 outcome 决定下一步。 */
  run(ctx: StepContext, log: EventLog): Promise<StepOutcome>
}

export interface RunResult {
  /** 结束时的 step id。 */
  endedAt: StepId
  /** 共执行了多少步。 */
  steps: number
}

/** 调度护栏：防死循环的 step 上限（非业务逻辑，是 fail-loud 保护）。 */
const MAX_STEPS = 1000

export class Scheduler {
  private readonly steps = new Map<StepId, Step>()
  private readonly initial: StepId

  constructor(steps: Iterable<Step>, initial: StepId) {
    for (const step of steps) this.steps.set(step.id, step)
    this.initial = initial
    if (!this.steps.has(initial)) {
      throw new Error(`Scheduler: 初始 step '${initial}' 未注册`)
    }
  }

  register(step: Step): void {
    if (this.steps.has(step.id)) {
      throw new Error(`Scheduler: step '${step.id}' 已注册`)
    }
    this.steps.set(step.id, step)
  }

  /** 从 initial 起逐 step run，outcome 驱动游标，next==='end' 停。 */
  async run(log: EventLog, ctx: StepContext = {}): Promise<RunResult> {
    let current = this.initial
    let count = 0
    for (;;) {
      count += 1
      if (count > MAX_STEPS) {
        throw new Error(`Scheduler: 超过 ${MAX_STEPS} 步仍未结束（疑似死循环）`)
      }
      const step = this.steps.get(current)
      if (!step) {
        throw new Error(`Scheduler: outcome 指向未注册 step '${current}'`)
      }
      const outcome = await step.run(ctx, log)
      if (outcome.next === 'end') return { endedAt: current, steps: count }
      current = outcome.next
    }
  }
}
