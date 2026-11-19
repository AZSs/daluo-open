/**
 * `wait` 步骤（`P2` 回合让出，spec/scheduler.md 演进「回合让出 waiting」）。
 *
 * 判据：本批工具结果里出现「等后台任务到点、决定让出」的标记（`task_wait` 在 timeout 分支写的
 * `daluoWait.yield`）⇒ **结束本轮**（`stopReason:'waiting'`），而不是让模型继续轮询/空转。
 * 让出后宿主或用户可在任务完成时再发起一轮——上下文都在日志里，不丢。
 *
 * 为什么是 step 不是 if：这与 repeat/denial/plan 各闸同形（读本轮事件 → 决定去向），
 * 分支在链上可枚举、可单测；塞进 tool-dispatch 的返回处会让「工具的产出」与「回合去向」纠缠。
 */
import type { Step, StepOutcome } from '../scheduler.ts'
import type { EventLog } from '../../event-log.ts'
import { TASK_LIST, TASK_WAIT } from '../../../agent/tools/names.ts'

export const WAIT_STEP_ID = 'wait'

/** 让出记录（runner 读它生成 `stopReason:'waiting'` 与终止说明）。 */
export interface WaitStop {
  /** 还在跑的任务 id（`bash:task-1` 形态由工具侧给，这里原样带）。 */
  pending: readonly string[]
}

export interface WaitStepConfig {
  /** 未让出时回到哪一步（runner 装配为 repeat-guard，保持链顺序）。 */
  next: string
  /** 只看这个 seq 之后的事件（本轮；不让历史里的等待标记误伤新回合）。 */
  fromSeq: number
}

/** 从一条 tool/result 的 output 里读让出标记（结构由 `task_wait` 写；别处工具不受影响）。 */
function 读让出(output: unknown): { pending: string[] } | undefined {
  if (output === null || typeof output !== 'object') return undefined
  const o = output as { daluoWait?: { yield?: unknown }; pending?: unknown }
  if (o.daluoWait?.yield !== true || !Array.isArray(o.pending)) return undefined
  const pending = o.pending.filter((x): x is string => typeof x === 'string')
  return pending.length > 0 ? { pending } : undefined
}

export function createWaitStep(config: WaitStepConfig): Step {
  return {
    id: WAIT_STEP_ID,
    async run(ctx, log: EventLog): Promise<StepOutcome> {
      let 命中: { pending: string[] } | undefined
      for (const e of log.snapshot()) {
        if (e.seq <= config.fromSeq) continue
        if (e.type !== 'tool/result') continue
        const 标记 = 读让出(e.output)
        if (标记 !== undefined) 命中 = 标记
      }
      if (命中 === undefined) return { next: config.next }
      ctx.waitStop = { pending: 命中.pending }
      return { next: 'end', reason: 'waiting' }
    },
  }
}

/** 终止说明（写进 reply/notice：让人知道「为什么停在这儿、怎么继续」）。 */
export function describeWaitStop(wait: WaitStop): string {
  return `已让出本轮等待后台任务（${wait.pending.join('、')} 仍在跑）——任务完成后重新发起一轮，`
    + `用 ${TASK_WAIT} / ${TASK_LIST} 取结果（会话上下文都在日志里，不会丢）。`
}
