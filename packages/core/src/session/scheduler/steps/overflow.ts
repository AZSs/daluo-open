/**
 * overflow 恢复 step 对（spec/scheduler.md 决策 3）：detect-overflow + compact。
 * overflow 真实触发源（演进）：request-step catch LLM context-length 类 400 → 置 ctx.overflow → 路由本 step；
 * detect 读信号 → compact step 跑真 compactSession（规则摘要，逐次减半保留窗口）→ 游标回归 request 重发。
 * 调度器/主循环零 overflow 硬编码（信号经 ctx，分支是 outcome）。
 */
import type { Step, StepContext, StepOutcome } from '../scheduler.ts'
import type { EventLog } from '../../event-log.ts'
import { DEFAULT_KEEP_MESSAGES, MAX_COMPACTIONS, MIN_KEEP_MESSAGES, compactOnce, keepForOverflowAttempt, resetMemoryAfterCompaction } from '../../compaction-policy.ts'
import { preCompactHooksForDecision } from '../../../hooks/session-hooks.ts'

export interface OverflowStepConfig {
  /** 命中后下一步（默认 compact）。 */
  nextOnOverflow?: string
  /** 未溢出后下一步（默认 tool-dispatch）。 */
  nextOnClear?: string
}

export function detectOverflowStep(config: OverflowStepConfig = {}): Step {
  const nextOnOverflow = config.nextOnOverflow ?? 'compact'
  const nextOnClear = config.nextOnClear ?? 'tool-dispatch'
  return {
    id: 'detect-overflow',
    run: async (ctx: StepContext, _log: EventLog): Promise<StepOutcome> => {
      if (ctx.overflow?.triggered === true) {
        return { next: nextOnOverflow, reason: 'context-overflow' }
      }
      return { next: nextOnClear }
    },
  }
}

export interface CompactStepConfig {
  /** 压缩后下一步（默认 request——游标回归重发）。 */
  next?: string
  /** 熔断：最多压缩次数，超限**优雅停**（默认 3，对齐 claudecode/codex/sirius）。 */
  maxCompactions?: number
  /** 首次保留窗口条数（默认 8；ctx.compactBudget?.keepMessages 优先）。 */
  keepMessages?: number
  /** 逐次减半的下限（默认 2，防全清历史）。 */
  minKeepMessages?: number
}

/**
 * 溢出恢复熔断记录（spec/compaction.md 演进节）：compact step 超限时置，runner 读它生成
 * `stopReason: 'compaction-failed'` + 终止说明。
 */
export interface CompactionStop {
  /** 已尝试的压缩次数（= 配置上限）。 */
  attempts: number
  /**
   * `reclaim-ineffective`（G1-32 自审 S1）：压了但**回收不足**、被 reclaim 闸拒——「压不动」，
   * 与「压了 N 次还溢出」是两回事，文案必须分开（此前两者都报「已连续压缩 N 次」，而日志里
   * 可能一条压缩事件都没有：文案与事实相反）。
   */
  ineffective?: true
}

/** 终止说明（写入返回文本；与 describeRepeatStop/describePlanStop 同构）。 */
export function describeCompactionStop(stop: CompactionStop): string {
  if (stop.ineffective === true) {
    return (
      '⛔ 上下文溢出自动恢复失败：压缩**回收不足**（候选比原文省不下东西——历史可能本来就小，' +
      '或每条消息本身就极大）——本次执行被停止，历史未被改动。' +
      '（建议拆小任务，或清理/新开会话后重试。）'
    )
  }
  return (
    `⛔ 上下文溢出自动恢复失败：已连续压缩 ${stop.attempts} 次仍超出模型窗口——本次执行被停止。` +
    '（历史可能异常庞大；建议拆小任务，或清理/新开会话后重试。）'
  )
}

/**
 * compact step（真实 compaction 引擎）：跑 compactSession 折叠历史（rule-only——溢出场景下
 * 不再发 LLM 摘要调用，避免恢复动作自身再次溢出）→ 回 request。keepMessages 逐次减半
 * （溢出通常意味着预算判太松，越缩越激进）。
 *
 * **熔断 = 优雅停（2026-09-14 改判）**：原实现超限即 **throw**，注释理由是「end 会让 run 无回复
 * 静默成功，CLI 拿不到真相」。该理由**已被覆盖**——本仓后来确立的「优雅停 + `stopReason` +
 * 说明写进返回文本」（budget/denial/repeat/plan 四闸同款）让 caller 拿得到真相，故改判为
 * `{next:'end'}` + `ctx.compactionStop`。阈值同时 2 → **3**，对齐三家实读：
 * claudecode `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3`、sirius `MAX_COMPACTION_FAILURES = 3`、
 * codex 报错后 `Ok(None)` 优雅停（`session/turn.rs:534-544`）。
 */
export function compactStep(config: CompactStepConfig = {}): Step {
  const next = config.next ?? 'request'
  const maxCompactions = config.maxCompactions ?? MAX_COMPACTIONS
  const baseKeep = config.keepMessages ?? DEFAULT_KEEP_MESSAGES
  const minKeep = config.minKeepMessages ?? MIN_KEEP_MESSAGES
  let compacted = 0 // 闭包计数挂在 step 实例：runner 每 run 新建 compactStep() → 等效 per-run 熔断；
  // 若跨 Scheduler/run 复用同一 step 实例会累积（勿复用——每 run 新实例是惯例）。

  return {
    id: 'compact',
    run: async (ctx: StepContext, log: EventLog): Promise<StepOutcome> => {
      compacted += 1
      if (compacted > maxCompactions) {
        // 优雅停（不 throw）：把原因交给 runner → stopReason + 返回文本（spec/compaction.md 演进节）
        ctx.compactionStop = { attempts: maxCompactions }
        return { next: 'end', reason: 'compaction-failed' }
      }
      const fromBudget = ctx.compactBudget?.keepMessages ?? baseKeep
      // 逐次减半。注：默认熔断 maxCompactions=2 时真实序列只有 [keep, keep/2]——minKeep 下限在
      // maxCompactions>=3 才可达（fail-loud 优先于降到 minKeep）。已知边界（审计 B）：极短会话
      // （消息数 <= keep）折叠不缩反增一条摘要——真实溢出多为长历史（m >> keep）无此问题，记录不特判。
      const keep = keepForOverflowAttempt(fromBudget, compacted, minKeep)
      // **force**（G1-32）：这条路是「已经撞了窗口 400 / 溢出」之后的紧急恢复——回收地板在这里放行，
      // 因为替代方案不是「省点缓存钱」而是「这一轮直接失败」。仍然拦「没变小」的候选（那种提交只动标记）。
      await preCompactHooksForDecision({
        decision: ctx.decision,
        log,
        sessionId: log.state.sessionId ?? '',
        cwd: ctx.workspace?.cwd ?? '',
        info: { attempt: compacted, keepMessages: keep, force: true },
      })
      const verdict = await compactOnce(log, {
        // 重注的可及根（issue #51）：与 request-step 同源（`ctx.workspace.cwd`）；缺省不重注（fail-closed）
        ...(ctx.workspace?.cwd === undefined ? {} : { cwd: ctx.workspace.cwd }),
        keepMessages: keep,
        // token 预算（`G1-53`）：**这条路正是「压完仍撞窗口」的现场**，预算压在这里最有用
        ...(ctx.compactBudget?.keepTokens === undefined ? {} : { keepTokens: ctx.compactBudget.keepTokens }),
        force: true,
      })
      // **裁决必须被消费**（自审 S1）：没提交就是「压不动」——继续回 request 只会把同一份超长 prompt
      // 原样重发（还有可能撞 400），而熔断文案会把它说成「已连续压缩 N 次」（假话：日志里 0 条事件）。
      // 如实停：`attempts` 记真实成功次数、`ineffective` 标记让文案说清是「回收不足」。
      if (!verdict.committed) {
        ctx.compactionStop = { attempts: compacted - 1, ineffective: true }
        return { next: 'end', reason: 'compaction-ineffective' }
      }
      // 压缩清场后重置自动记忆去重/预算（镜像 request-step 预算压缩路径的 reset）：溢出请求发送前
      // 已把 autoRecall facts 的 key 记入 injected，若不清，重发时被去重滤掉 → 本轮相关记忆丢失。
      resetMemoryAfterCompaction(ctx.memorySession)
      return { next, reason: `compacted-${compacted}` }
    },
  }
}
