/**
 * tool-dispatch step（spec/tool-loop.md 决策 3 + spec/parallel-tools.md）：
 * 消费 fold 态 toolCalls map 中「待执行」的 call，dispatch before/tool → 执行 → append tool/result → 回 request。
 * 执行并行 + append 串行（工具 run 并发，tool/result 事件按 seq 顺序写——事件日志真相有序）。
 * 单一真相源：不反向扫描 messages（fold 已把 tool-call 提取进 toolCalls）——原则①。
 */
import type { Step, StepContext } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import { dispatchToolPoint } from '../hooks/decision-points.ts'
import type { PendingToolCall } from '../hooks/decision-points.ts'
import { isPolicyDenied } from './policy.ts'
import { parametersToZod } from './tool-schema.ts'
import { EDIT, READ_FILE } from './tools/names.ts'

/** 待执行的 call = fold toolCalls 里无 output 的 entry（刚声明未执行；历史已执行的都有 output）。 */
function pendingCalls(log: EventLog): { toolCallId: string; toolName: string; input: unknown }[] {
  return [...log.state.toolCalls.values()].filter((c) => !('output' in c))
}

/** 单 call 执行（决策点 + policy + schema 校验 + tool.run）→ 最终事件 output（success 原样 / error 包 {error}）。可并发。 */
async function executeCall(
  decision: import('@daluo/cordis').Context,
  tools: Record<string, import('./tool.ts').Tool>,
  call: { toolCallId: string; toolName: string; input: unknown },
  readSet: Set<string>,
): Promise<{ toolCallId: string; output: unknown }> {
  // dispatch before/tool 决策点：listener 可改/拦截（policy 拒绝返回 __policyDenied 标记）
  const pending: PendingToolCall = { toolCallId: call.toolCallId, toolName: call.toolName, input: call.input }
  const approved = dispatchToolPoint(decision, pending)

  if (isPolicyDenied(approved.input)) {
    return { toolCallId: call.toolCallId, output: { error: `权限拒绝：${approved.input.__policyDenied}` } }
  }
  const tool = tools[approved.toolName]
  if (!tool) {
    return { toolCallId: call.toolCallId, output: { error: `tool-dispatch: 未注册工具 '${approved.toolName}'` } }
  }
  // dispatch 层 schema 校验（tools.md 校验收敛）：缺参/错型 → error result，工具 run 不再重复 typeof 检查
  const input = approved.input as Record<string, unknown>
  const parse = parametersToZod(tool.parameters).safeParse(input)
  if (!parse.success) {
    const issues = parse.error.issues.map((i) => i.message).join('; ')
    return { toolCallId: call.toolCallId, output: { error: `tool-dispatch: ${approved.toolName} 参数校验失败：${issues}` } }
  }
  // read-first 门（spec/edit-tool.md）：edit 前须 read_file 过该文件
  const inputPath = typeof parse.data.path === 'string' ? parse.data.path : undefined
  if (approved.toolName === EDIT && inputPath && !readSet.has(inputPath)) {
    return { toolCallId: call.toolCallId, output: { error: `edit 需先 read_file：${inputPath}` } }
  }
  const outcome = await tool.run(parse.data as Record<string, unknown>)
  // read_file 成功 → 记 readSet（后续 edit 放行）
  if (approved.toolName === READ_FILE && outcome.kind === 'success' && inputPath) {
    readSet.add(inputPath)
  }
  return {
    toolCallId: call.toolCallId,
    output: outcome.kind === 'success' ? outcome.output : { error: outcome.message },
  }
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

      // 段1：执行并行（Promise.all 保 calls 顺序）；readSet 跨轮（read-first 门，ctx 装配）
      const readSet = ctx.readSet ?? new Set<string>()
      const executions = await Promise.all(calls.map((call) => executeCall(decision, tools, call, readSet)))

      // 段2：append 串行（tool/result 按 seq 顺序写——事件日志真相有序，EventLog.append 校验 seq 单调）
      let seq = log.snapshot().length + 1
      for (const { toolCallId, output } of executions) {
        await log.append({
          sessionId,
          seq,
          ts: new Date().toISOString(),
          type: 'tool/result',
          toolCallId,
          output, // executeCall 已产最终事件形态（success 原样 / error 包 {error}）
        })
        seq += 1
      }
      return { next: 'request' } // 游标回归：LLM 看 result 继续
    },
  }
}

