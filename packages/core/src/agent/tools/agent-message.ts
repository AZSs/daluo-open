/**
 * subagent_send 工具（spec/async-subagent.md resume 续写）：给已完成的异步子代理发消息续跑（持久 session）。
 * 工厂注入（续跑需 runSubagent）；访问单例 registry 查 logFile。结果经 tool/result 进日志（可回放）。
 * v1：只支持「已完成」的子代理续写（同步 await 返回续跑 reply）；「运行中」发消息（消息邮箱）留后续。
 */
import type { Tool } from '../tool.ts'
import { asyncAgentRegistry } from '../async-agent.ts'
import type { RunOutput } from '../runner.ts'
import { SUBAGENT_SEND } from './names.ts'

export type SendMessageRunSubagent = (input: {
  prompt: string
  logFile: string
  tools?: readonly Tool[]
  sessionId?: string
  signal?: AbortSignal
}) => Promise<RunOutput>

export function createSendMessageTool(runSubagent: SendMessageRunSubagent): Tool {
  return {
    name: SUBAGENT_SEND,
    readOnly: false,
    description: '给异步子代理发消息。已完成 → 续跑（在它的会话上下文上继续）；运行中 → 消息入队（子代理下一轮 request 看到并调整方向，不阻塞）。agent_id 为 subagent run_in_background 返回的 ID。',
    parameters: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: '子代理 ID（run_in_background 返回）' },
        message: { type: 'string', description: '续写指令（子代理在其已有上下文上继续执行）' },
      },
      required: ['agent_id', 'message'],
    },
    async run(input) {
      const agentId = input.agent_id as string
      const message = typeof input.message === 'string' ? input.message.trim() : ''
      if (!message) return { kind: 'error', message: `${SUBAGENT_SEND}: 需 message` }
      const task = asyncAgentRegistry().get(agentId)
      if (!task) return { kind: 'error', message: `${SUBAGENT_SEND}: 子代理 ${agentId} 不存在或已随进程退出` }
      if (task.status === 'running') {
        // 运行中续写：消息入队消息邮箱（非阻塞），子代理 request step 下一轮 request 时看到并调整方向。
        if (!asyncAgentRegistry().send(agentId, message)) {
          return { kind: 'error', message: `${SUBAGENT_SEND}: 子代理 ${agentId} 已不在运行中` }
        }
        return { kind: 'success', output: `已投递消息给运行中的子代理 ${agentId}（子代理下一轮 request 时看到并调整方向）` }
      }
      if (task.status === 'stopped') return { kind: 'error', message: `${SUBAGENT_SEND}: 子代理 ${agentId} 已停止，不可续写` }
      // 续跑：同 logFile（restore 已有 session + append user + 继续）——子代理上下文保留。
      const result = await runSubagent({ prompt: message, logFile: task.logFile, sessionId: agentId })
      task.reply = result.reply
      task.status = 'completed'
      return { kind: 'success', output: result.reply }
    },
  }
}
