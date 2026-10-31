/**
 * subagent_stop 工具（spec/async-subagent.md）：停止异步子代理。
 * **查询已归一到 `task_list`**（2026-09-13）：subagent_query 删除，异步子代理的状态/结果在 `task_list` 里看。
 * 静态工具——访问模块级单例 registry（进程内运行态），与 subagent run_in_background 共享同一 registry。
 * 查询/停止结果经 tool/result 落日志（可回放）；registry 本身豁免进日志（原则①豁免）。
 */
import type { Tool } from '../tool.ts'
import { asyncAgentRegistry } from '../async-agent.ts'
import { PARTIAL_OUTPUT_LIMIT, readPartialOutput } from '../partial-output.ts'
import { SUBAGENT_STOP, TASK_LIST } from './names.ts'

export const subagentStopTool: Tool = {
  name: SUBAGENT_STOP,
  readOnly: false,
  description: `停止异步子代理（subagent run_in_background 启动）。回执带它暂停前最后一段产出（**未完成、未经验证**）与子会话日志路径（可 \`daluo chat --resume\` 续跑）；${TASK_LIST} 显示「已停止」。`,
  parameters: {
    type: 'object',
    properties: {
      agent_id: { type: 'string', description: '子代理 ID（subagent run_in_background 返回）' },
    },
    required: ['agent_id'],
  },
  async run(input) {
    const agentId = input.agent_id as string
    const registry = asyncAgentRegistry()
    const { stopped } = registry.stop(agentId)
    if (!stopped) return { kind: 'success', output: `(子代理 ${agentId} 不存在或已非运行中)` }
    // 停止不只是「关掉」：被打断前最后一轮回复是子代理**已经付过费**的产出（spec/async-subagent.md
    // 2026-10-31 演进节）。读子会话日志把它交回主代理——但必须标注**未完成、未经验证**，
    // 否则它会被当成最终答复复用（踩「完成判据」的红线）。
    const task = registry.get(agentId)
    if (task === undefined) return { kind: 'success', output: `已停止子代理 ${agentId}` }
    const 读 = await readPartialOutput(task.logFile)
    const partial = 读.partial
    if (partial === undefined) {
      // 读失败不许静默（`spec/corruption-policy.md`）：说清「为什么没有部分产出」
      if (读.读失败 !== undefined) {
        return { kind: 'success', output: `已停止子代理 ${agentId}\n（部分产出不可用：子会话日志读取失败——${读.读失败}；日志：${task.logFile}）` }
      }
      return { kind: 'success', output: `已停止子代理 ${agentId}` }
    }
    const 截断提示 = partial.truncated ? `\n…（更早内容已省略，仅保留最近 ${PARTIAL_OUTPUT_LIMIT} 码点）` : ''
    return {
      kind: 'success',
      output: `已停止子代理 ${agentId}\n部分产出（中断前最后一次 assistant 回复；**未完成、未经验证**）：${截断提示}\n${partial.text}\n子会话日志：${task.logFile}（续跑：daluo chat --resume ${task.logFile}）`,
    }
  },
}
