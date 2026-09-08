/**
 * request step（spec/tool-loop.md + scheduler.md §5）：dispatch before/request → 真调 LlmClient → append assistant。
 * 从 fold 态完整映射 messages（含历史 + tool result）喂 LLM（foldToLlmMessages）。
 * response 有 tool_calls → append assistant（tool-call 块）→ 去 tool-dispatch；
 * 无 tool_calls → append text → 去 detect-text-loop（文本路径插 textLoop 检测，防假完成）。
 * LLM 错误经 on/error 决策点（plugin 可拦/改/吞）；reasoning_content 丢弃（契约决策）。
 */
import type { Step } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import { dispatchRequestPoint, dispatchErrorPoint } from '../hooks/decision-points.ts'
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

      // LLM 调用错误经 on/error 决策点（plugin 可拦/改/吞）——spec/scheduler.md §5 + decision-points
      let response
      try {
        response = await llm.complete(request.messages, {
          model: request.model,
          ...(tools.length > 0 ? { tools } : {}),
        })
      } catch (error) {
        const disposition = dispatchErrorPoint(decision, error instanceof Error ? error : new Error(String(error)))
        if (disposition.kind === 'handled') {
          // plugin 吞错（已自处理）——本 request 无产物，结束本轮
          return { next: 'end', reason: 'error-handled' }
        }
        throw error // propagate（默认）→ 上抛
      }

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

      // 最终文本 → append → end（单轮生成即停；textLoop 自愈待多段生成场景，见 spec/scheduler.md Out of Scope）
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
