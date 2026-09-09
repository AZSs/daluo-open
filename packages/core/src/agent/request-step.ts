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
import { compactSession } from '../session/compaction.ts'
import { contextThresholdTokens, estimateMessagesTokens } from '../session/context-budget.ts'
import { buildSummaryMessages, extractSummary, historyToText } from '../session/compact-prompt.ts'
import type { ChatMessage, LlmToolDef } from '../llm/client.ts'
import type { Tool } from './tool.ts'
import { REMEMBER, RECALL } from './tools/names.ts'

/** Agent 系统指引（spec/a2-plan-goal.md 层1）：每次会话的稳定行为基线——编程任务改后应验证再报告。 */
export const AGENT_SYSTEM_PROMPT = `你是 daluo（大罗）编程 agent。你通过工具真实修改代码库（grep/glob 定位、read_file 查看、edit 修改、bash 执行）。
行为要求：
- 修改代码后必须验证：查找项目的真实测试（grep/glob 找 test 文件、package.json 的 test script、README 的测试说明），用 bash 运行它们确认改动正确，再报告完成。不要自编轻验证替代真实测试，不要只靠推理判断修改正确。
- 面对目标时自主决定步骤并逐步执行，不需要用户每步指示。
- 工具失败（error result）时看错误信息调整，不要反复盲目重试同一失败调用。`

/** 记忆行为指引（spec/a4-memory.md）：装配 remember/recall 工具时追加——跨会话复用项目约定。 */
export const MEMORY_PROMPT = `
记忆：环境提供 remember/recall 工具（跨会话项目记忆）。新会话开工前先 recall 检索项目既有约定（测试命令/目录/惯例），避免重复打探；获知稳定的项目知识后用 remember 持久化（key 用语义键）。`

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
      const toolsList = Object.values(ctx.tools ?? {})
      // 记忆行为指引（spec/a4-memory.md）：装配 remember/recall 时追加
      const hasMemory = toolsList.some((t) => t.name === REMEMBER || t.name === RECALL)
      const systemContent = hasMemory ? AGENT_SYSTEM_PROMPT + MEMORY_PROMPT : AGENT_SYSTEM_PROMPT
      const systemMessage: ChatMessage = { role: 'system', content: systemContent }
      const tools: LlmToolDef[] = toolsList.map(toolToDef)
      const buildMessages = (): ChatMessage[] => [systemMessage, ...foldToLlmMessages(log.state)]
      let chatMessages = buildMessages()

      // 发送前上下文预算（spec/compaction.md 演进）：按 token 估算超阈值 → compact 再重建再发。
      // breaker 上限 3（防连续压缩死循环）；enableLlmSummary 用 llm+9 段模板摘要，否则规则摘要兜底。
      const budget = ctx.compactBudget
      if (budget && llm) {
        const threshold = contextThresholdTokens(budget)
        let compacted = 0
        let summarize: (() => Promise<string>) | undefined
        if (budget.enableLlmSummary) {
          summarize = async () => {
            const res = await llm.complete(buildSummaryMessages(historyToText(log.state.messages)))
            return extractSummary(res.content)
          }
        }
        while (compacted < 3 && estimateMessagesTokens(chatMessages.slice(1)) > threshold) {
          // slice(1) 排除固定 system 前缀——预算只judge 会话历史，不被系统指引长度误触发
          await compactSession(log, { keepMessages: budget.keepMessages ?? 8, summarize })
          compacted += 1
          chatMessages = buildMessages() // fold 已折叠，重建消息（含摘要 + 保留窗口）
        }
      }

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
