/**
 * subagent_query / subagent_stop 工具（spec/async-subagent.md）：查询 / 停止异步子代理。
 * 静态工具——访问模块级单例 registry（进程内运行态），与 subagent run_in_background 共享同一 registry。
 * 查询/停止结果经 tool/result 落日志（可回放）；registry 本身豁免进日志（原则①豁免）。
 */
import type { Tool } from '../tool.ts'
import { asyncAgentRegistry, type AsyncAgentTask } from '../async-agent.ts'
import { SUBAGENT_QUERY, SUBAGENT_STOP } from './names.ts'

/** 渲染子代理状态 + 结果（agent 看到的回显）。 */
function renderAgentTask(task: AsyncAgentTask): string {
  const mark: Record<AsyncAgentTask['status'], string> = {
    running: '运行中',
    completed: '已完成',
    failed: '失败',
    stopped: '已停止',
  }
  const head = `[${task.agentId}] ${mark[task.status]}`
  return task.reply ? `${head}\n${task.reply}` : head
}

export const subagentQueryTool: Tool = {
  name: SUBAGENT_QUERY,
  readOnly: true,
  description: '查询异步子代理（subagent run_in_background 启动）的状态与结果。运行中返回「运行中」；完成返回最终 reply。',
  parameters: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: '子代理 ID（subagent run_in_background 返回）' },
    },
    required: ['agent_id'],
  },
  async run(input) {
    const agentId = input.agent_id as string
    const task = asyncAgentRegistry().get(agentId)
    if (!task) return { kind: 'success', output: `(子代理 ${agentId} 不存在或已随进程退出)` }
    return { kind: 'success', output: renderAgentTask(task) }
  },
}

export const subagentStopTool: Tool = {
  name: SUBAGENT_STOP,
  readOnly: false,
  description: '停止异步子代理（subagent run_in_background 启动）。停止后 subagent_query 显示「已停止」。',
  parameters: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: '子代理 ID（subagent run_in_background 返回）' },
    },
    required: ['agent_id'],
  },
  async run(input) {
    const agentId = input.agent_id as string
    const { stopped } = asyncAgentRegistry().stop(agentId)
    return { kind: 'success', output: stopped ? `已停止子代理 ${agentId}` : `(子代理 ${agentId} 不存在或已非运行中)` }
  },
}
