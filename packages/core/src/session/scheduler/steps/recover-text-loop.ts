import { appendEventLocked } from '../../event-log.ts'
/**
 * recover-text-loop step（spec/scheduler.md 决策 3 + §5）：检测命中后的真实恢复动作。
 * append 一条 user 纠正消息（[system 纠正] 前缀）打破重复 → 游标回归 request；
 * 恢复计数超上限（默认 2）→ 放弃自愈 end（防 detect→recover→request 无限回环）。
 *
 * **接真实主链（2026-09-14）**：由 `detect-text-loop` 命中后进入，回 request 让模型在
 * 换过措辞的纠正下重说。若模型仍回同一段文本，两次恢复后放弃自愈、如实收尾
 * （对比「等完成契约 nudges 耗尽」：那条路只在**同一句纠正**上打转，模型没有新信息可依）。
 */
import type { Step, StepOutcome } from '../scheduler.ts'
import type { EventLog } from '../../event-log.ts'

/** 该 step 的 id（detect 命中后的去向 + AgentRunner 装配用）。 */
export const RECOVER_TEXT_LOOP_STEP_ID = 'recover-text-loop'

export interface RecoverTextLoopConfig {
  /** 恢复后下一步（默认 request）。 */
  next?: string
  /** 最多恢复次数，超过放弃自愈 end。 */
  maxRecoveries?: number
  /** 纠正消息模板（{reason} 占位当前原因）。 */
  message?: string
}

export function recoverTextLoopStep(config: RecoverTextLoopConfig = {}): Step {
  const next = config.next ?? 'request'
  const maxRecoveries = config.maxRecoveries ?? 2
  const message = config.message ?? '你似乎陷入了重复输出，请停止复述，重新分析当前任务并给出新的、不同的回答'
  let recoveries = 0

  return {
    id: RECOVER_TEXT_LOOP_STEP_ID,
    run: async (_ctx, log: EventLog): Promise<StepOutcome> => {
      recoveries += 1
      if (recoveries > maxRecoveries) {
        // 恢复无效，放弃自愈（防无限回环）——直接结束，LLM 最后的输出作为结果
        return { next: 'end', reason: 'text-loop-abandoned' }
      }
      // append user 纠正消息（[system 纠正] 前缀）——下一轮 request 看到它打破重复
      const sessionId = log.state.sessionId
      if (sessionId) {
        await appendEventLocked(log, {
          sessionId,
          ts: new Date().toISOString(),
          type: 'message/user',
          content: `[system 纠正] ${message}`,
        })
      }
      return { next, reason: `text-loop-recovered-${recoveries}` }
    },
  }
}
