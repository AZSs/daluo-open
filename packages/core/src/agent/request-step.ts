/**
 * request step（spec/agent-runner.md 决策 3）：dispatch before/request 决策点 → 真调 LlmClient → append assistant。
 * 依赖经 StepContext 注入（ctx.llm / ctx.decision）——与 detectOverflowStep 读 ctx 的模式一致，无双通道。
 * reasoning_content 丢弃（契约决策：思维链不进日志）。
 */
import type { Step } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import type { ChatMessage } from '../llm/client.ts'
import { dispatchRequestPoint } from '../hooks/decision-points.ts'

/** 从 fold 态 messages 提 user 文本（v1 单轮：取最后一条 user）。 */
function lastUserPrompt(messages: readonly { role: string; content: unknown }[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && m.role === 'user' && typeof m.content === 'string') return m.content
  }
  return ''
}

/** 构造喂给 LLM 的 messages（v1 单轮：一条 user prompt）。 */
function toChatMessages(prompt: string): ChatMessage[] {
  return [{ role: 'user', content: prompt }]
}

export function createRequestStep(): Step {
  return {
    id: 'request',
    run: async (ctx, log: EventLog) => {
      // 依赖经 ctx 注入（spec/agent-runner 决策 1）；缺装配 → fail loud
      const llm = ctx.llm
      const decision = ctx.decision
      if (!llm || !decision) {
        throw new Error('request step: ctx 缺 llm/decision 装配')
      }

      const prompt = lastUserPrompt(log.state.messages)
      const pending = { messages: toChatMessages(prompt), model: llm.model }
      // dispatch before/request 决策点：listener 可改/拦截；拦截 throw → 上抛
      const request = dispatchRequestPoint(decision, pending)
      const response = await llm.complete(request.messages, { model: request.model })

      // sessionId 从 fold 态取（session/created 已写入即定）；reasoning 丢弃只 append content
      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('request step: 日志无 sessionId（缺 session/created）')
      const snapshot = log.snapshot()
      await log.append({
        sessionId,
        seq: snapshot.length + 1,
        ts: new Date().toISOString(),
        type: 'message/assistant',
        content: [{ type: 'text', text: response.content }],
      })
      return { next: 'end' }
    },
  }
}
