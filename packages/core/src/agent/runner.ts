/**
 * AgentRunner（spec/agent-runner.md + tool-loop.md）：把 EventLog + scheduler + transport + 决策点 + 工具
 * 串成 agent 会话（tool 循环：request → tool-dispatch → request … 直到最终文本）。只装配编排，不分支。
 */
import { Scheduler } from '../session/scheduler/scheduler.ts'
import { EventLog } from '../session/event-log.ts'
import { createRequestStep } from './request-step.ts'
import { createToolDispatchStep } from './tool-dispatch.ts'
import type { LlmClient } from '../llm/client.ts'
import type { Context } from '@daluo/cordis'
import type { Tool } from './tool.ts'

export interface RunInput {
  prompt: string
  sessionId: string
  logFile: string
  llm: LlmClient
  decision: Context
  /** 注册工具集（tool 循环用；缺省纯文本对话）。 */
  tools?: readonly Tool[]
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

function toToolMap(tools: readonly Tool[] | undefined): Record<string, Tool> {
  const map: Record<string, Tool> = {}
  for (const tool of tools ?? []) map[tool.name] = tool
  return map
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

    // scheduler：request → (tool-dispatch → request)* → end（循环=游标回归，tool 轮受 MAX_STEPS 护栏）
    const toolsMap = toToolMap(input.tools)
    const scheduler = new Scheduler([createRequestStep(), createToolDispatchStep()], 'request')
    await scheduler.run(log, { llm: input.llm, decision: input.decision, tools: toolsMap })

    return { reply: lastAssistantText(log), logFile: input.logFile }
  }
}
