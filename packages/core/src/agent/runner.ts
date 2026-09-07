/**
 * AgentRunner v1（spec/agent-runner.md）：把 EventLog + scheduler + transport + 决策点
 * 串成一次真实单轮 agent 会话。只装配编排，不分支（分支在 step/scheduler）。
 */
import { Scheduler } from '../session/scheduler/scheduler.ts'
import { EventLog } from '../session/event-log.ts'
import { createRequestStep } from './request-step.ts'
import type { LlmClient } from '../llm/client.ts'
import type { Context } from '@daluo/cordis'

export interface RunInput {
  prompt: string
  sessionId: string
  logFile: string
  llm: LlmClient
  decision: Context
}

export interface RunOutput {
  reply: string
  logFile: string
}

/** 从 fold 态取最后一条 assistant 文本作回复。 */
function lastAssistantText(log: EventLog): string {
  const messages = log.state.messages
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && m.role === 'assistant') {
      const text = m.content
        .filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
        .map((p) => p.text)
        .join('')
      if (text) return text
    }
  }
  return ''
}

export class AgentRunner {
  async run(input: RunInput): Promise<RunOutput> {
    const log = await EventLog.create(input.logFile)

    // append session/created + message/user（seq 1, 2）
    await log.append({
      sessionId: input.sessionId,
      seq: 1,
      ts: new Date().toISOString(),
      type: 'session/created',
    })
    await log.append({
      sessionId: input.sessionId,
      seq: 2,
      ts: new Date().toISOString(),
      type: 'message/user',
      content: input.prompt,
    })

    // scheduler 跑 request step（step 经 ctx 取 llm/decision → dispatch 决策点 → 真调 LLM → append assistant）
    const scheduler = new Scheduler([createRequestStep()], 'request')
    await scheduler.run(log, { llm: input.llm, decision: input.decision })

    return { reply: lastAssistantText(log), logFile: input.logFile }
  }
}
