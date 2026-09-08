/**
 * AgentRunner（spec/agent-runner.md + tool-loop.md）：把 EventLog + scheduler + transport + 决策点 + 工具
 * 串成 agent 会话（tool 循环：request → tool-dispatch → request … 直到最终文本）。只装配编排，不分支。
 */
import { Scheduler } from '../session/scheduler/scheduler.ts'
import { EventLog } from '../session/event-log.ts'
import { compactSession } from '../session/compaction.ts'
import { isTextPart } from '../session/event/schema.ts'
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
  /** 自动 compaction：每轮后消息数超 maxMessages 则 compact 到 keepMessages（长会话自愈）。 */
  autoCompact?: { maxMessages: number; keepMessages: number }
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
        .filter(isTextPart)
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
  /**
   * run 一轮：logFile 自动 restore-or-create（restore 对不存在文件 = 空会话）。
   * 会话身份 = logFile；传同一路径即续跑（created 仅新会话 append，user 每轮 append，seq 续历史末尾）。
   */
  async run(input: RunInput): Promise<RunOutput> {
    const log = await EventLog.restore(input.logFile) // 新文件 → 空会话；已存在 → 全量重放续跑
    // sessionId：续跑用历史 sessionId（防串 session 校验），新会话用 input.sessionId
    const sessionId = log.state.sessionId ?? input.sessionId

    if (log.snapshot().length === 0) {
      // 仅新会话 append created
      await log.append({
        sessionId,
        seq: 1,
        ts: new Date().toISOString(),
        type: 'session/created',
      })
    }
    // 每轮 append user（seq 续历史末尾）
    await log.append({
      sessionId,
      seq: log.snapshot().length + 1,
      ts: new Date().toISOString(),
      type: 'message/user',
      content: input.prompt,
    })

    // scheduler：request → (tool-dispatch → request)* → end（tool 循环=游标回归，受 MAX_STEPS 护栏）
    const toolsMap = toToolMap(input.tools)
    // read-first 门 readSet（spec/edit-tool.md）：单 run 内 tool 循环共享，跨 run 重新 read（防过期）
    const readSet = new Set<string>()
    const scheduler = new Scheduler([createRequestStep(), createToolDispatchStep()], 'request')
    await scheduler.run(log, { llm: input.llm, decision: input.decision, tools: toolsMap, readSet })

    // 自动 compaction（长会话自愈）：本轮后消息数超阈值 → compact 到 keepMessages
    if (input.autoCompact && log.state.messages.length > input.autoCompact.maxMessages) {
      await compactSession(log, { keepMessages: input.autoCompact.keepMessages })
    }

    return { reply: lastAssistantText(log), logFile: input.logFile }
  }
}
