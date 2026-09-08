/**
 * tool-dispatch step（spec/tool-loop.md 决策 3）：消费 fold 态 toolCalls map 中「待执行」的 call
 * （有 entry 无 output = 刚声明未执行），dispatch before/tool → 执行 → append tool/result → 回 request。
 * 单一真相源：不反向扫描 messages（fold 已把 tool-call 提取进 toolCalls）——原则①。
 */
import type { Step, StepContext } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import { dispatchToolPoint } from '../hooks/decision-points.ts'
import type { PendingToolCall } from '../hooks/decision-points.ts'
import { isPolicyDenied } from './policy.ts'
import { parametersToZod } from './tool-schema.ts'

/** 待执行的 call = fold toolCalls 里无 output 的 entry（刚声明未执行；历史已执行的都有 output）。 */
function pendingCalls(log: EventLog): { toolCallId: string; toolName: string; input: unknown }[] {
  return [...log.state.toolCalls.values()].filter((c) => !('output' in c))
}

export function createToolDispatchStep(): Step {
  return {
    id: 'tool-dispatch',
    run: async (ctx: StepContext, log: EventLog) => {
      const tools = ctx.tools ?? {}
      const decision = ctx.decision
      if (!decision) throw new Error('tool-dispatch: ctx 缺 decision 装配')
      if (Object.keys(tools).length === 0) throw new Error('tool-dispatch: ctx 未装配任何工具')

      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('tool-dispatch: 日志无 sessionId')

      const calls = pendingCalls(log)
      if (calls.length === 0) {
        // 无待执行 tool-call（异常状态，fail loud——tool-dispatch 不应在无 call 时被调到）
        throw new Error('tool-dispatch: 日志中无待执行的 tool-call')
      }

      let seq = log.snapshot().length + 1
      for (const call of calls) {
        // dispatch before/tool 决策点：listener 可改/拦截（policy 拒绝返回 __policyDenied 标记）
        const pending: PendingToolCall = { toolCallId: call.toolCallId, toolName: call.toolName, input: call.input }
        const approved = dispatchToolPoint(decision, pending)
        let result: { kind: 'success'; output: unknown } | { kind: 'error'; message: string }

        // 权限拒绝：policy 标记 → 直接 error result（不调工具，LLM 看错改法）——spec/policy.md 决策 1
        if (isPolicyDenied(approved.input)) {
          result = { kind: 'error', message: `权限拒绝：${approved.input.__policyDenied}` }
        } else {
          const tool = tools[approved.toolName]
          if (!tool) {
            result = { kind: 'error', message: `tool-dispatch: 未注册工具 '${approved.toolName}'` }
          } else {
            // dispatch 层 schema 校验（tools.md 校验收敛）：缺参/错型 → error result，工具 run 不再重复 typeof 检查
            const input = approved.input as Record<string, unknown>
            const parse = parametersToZod(tool.parameters).safeParse(input)
            if (!parse.success) {
              result = { kind: 'error', message: `tool-dispatch: ${approved.toolName} 参数校验失败：${parse.error.issues.map((i) => i.message).join('; ')}` }
            } else {
              result = await tool.run(parse.data as Record<string, unknown>)
            }
          }
        }
        await log.append({
          sessionId,
          seq,
          ts: new Date().toISOString(),
          type: 'tool/result',
          toolCallId: approved.toolCallId,
          output: result.kind === 'success' ? result.output : { error: result.message },
        })
        seq += 1
      }
      return { next: 'request' } // 游标回归：LLM 看 result 继续
    },
  }
}
