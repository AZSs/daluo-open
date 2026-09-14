/**
 * subagent_stop 工具（spec/async-subagent.md）：停止异步子代理。
 * **查询已归一到 `task_list`**（2026-09-13）：subagent_query 删除，异步子代理的状态/结果在 `task_list` 里看。
 * 静态工具——访问模块级单例 registry（进程内运行态），与 subagent run_in_background 共享同一 registry。
 * 查询/停止结果经 tool/result 落日志（可回放）；registry 本身豁免进日志（原则①豁免）。
 */
import type { Tool } from '../tool.ts'
import { asyncAgentRegistry, type AsyncAgentTask } from '../async-agent.ts'
import { SUBAGENT_STOP, TASK_LIST } from './names.ts'

export const subagentStopTool: Tool = {
  name: SUBAGENT_STOP,
  readOnly: false,
  description: `停止异步子代理（subagent run_in_background 启动）。停止后 ${TASK_LIST} 显示「已停止」。`,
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
