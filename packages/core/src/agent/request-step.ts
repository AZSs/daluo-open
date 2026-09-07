/**
 * request step（spec/tool-loop.md）：dispatch before/request 决策点 → 真调 LlmClient → append assistant。
 * 从 fold 态完整映射 messages（含历史 + tool result）喂 LLM（foldToLlmMessages）。
 * response 有 tool_calls → append assistant（tool-call 块）→ 去 tool-dispatch；无 → append text → end。
 * reasoning_content 丢弃（契约决策：思维链不进日志）。
 */
import type { Step } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import { dispatchRequestPoint } from '../hooks/decision-points.ts'
import { foldToLlmMessages } from './to-llm.ts'
import type { LlmToolDef } from '../llm/client.ts'
import type { Tool } from './tool.ts'

export function createRequestStep(): Step {
  return {
    id: 'request',
    run: async (ctx, log: EventLog) => {
      const llm = ctx.llm
      const decision = ctx.decision
      if (!llm || !decision) {
        throw new Error('request step: ctx 缺 llm/decision 装配')
      }

      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('request step: 日志无 sessionId（缺 session/created）')

      // 从 fold 态完整映射（含历史 user/assistant + tool result）——循环时 LLM 能看上下文
      const chatMessages = foldToLlmMessages(log.state)
      const tools: LlmToolDef[] = Object.values(ctx.tools ?? {}).map(toolToDef)
      const pending = { messages: chatMessages, model: llm.model }
      const request = dispatchRequestPoint(decision, pending)
      const response = await llm.complete(request.messages, {
        model: request.model,
        ...(tools.length > 0 ? { tools } : {}),
      })

      const seq = log.snapshot().length + 1
      const ts = new Date().toISOString()
      if (response.tool_calls && response.tool_calls.length > 0) {
        // LLM 要求调工具 → append assistant（tool-call 块，input 解析成对象）→ 去 tool-dispatch
        // arguments 非 JSON = LLM 上游异常 → fail loud（不 append 坏 tool-call 污染会话真相）
        const content = response.tool_calls.map((tc) => {
          let input: unknown
          try {
            input = JSON.parse(tc.arguments)
          } catch {
            throw new Error(`request step: tool_calls arguments 非 JSON（name=${tc.name}）：${tc.arguments}`)
          }
          return { type: 'tool-call' as const, toolCallId: tc.id, toolName: tc.name, input }
        })
        await log.append({
          sessionId,
          seq,
          ts,
          type: 'message/assistant',
          content,
        })
        return { next: 'tool-dispatch' }
      }

      // 最终文本 → append → end
      await log.append({
        sessionId,
        seq,
        ts,
        type: 'message/assistant',
        content: [{ type: 'text', text: response.content }],
      })
      return { next: 'end' }
    },
  }
}

function toolToDef(tool: Tool): LlmToolDef {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }
}
