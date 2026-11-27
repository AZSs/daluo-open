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
    if (typeof input.agent_id !== 'string' || input.agent_id.trim() === '') {
      return { kind: 'error', message: `${SUBAGENT_STOP}: agent_id 必须是非空字符串（形如 \`agent-3\` 或 ${TASK_LIST} 里看到的 \`subagent:agent-3\`）` }
    }
    /**
     * **认 `${TASK_LIST}` 里的 `subagent:` 前缀**（`U-31`，跨工具契约）：`${TASK_LIST}` 把异步子代理显示成
     * `subagent:<id>`（`subagent.ts` 的说明也这么教模型），而本工具只认裸 id ⇒ 模型照着看来的
     * 字符串调用会得到「不存在」。与 `task_stop` 认 `bash:` 前缀是同一条口径：**同一个东西，
     * 展示形态与输入形态对不上就是断链**。
     */
    const agentId = input.agent_id.trim().replace(/^subagent:/u, '')
    const registry = asyncAgentRegistry()
    const { stopped } = registry.stop(agentId)
    /**
     * **没停到就是 error，不是 success**（`U-31`）：原来回 `{kind:'success', output:'(不存在或已非运行中)'}`
     * —— 模型看到 success 会以为已经停了。`task_stop` 在 `U-18` 已经改成「说清当前状态」，
     * 这里跟它对齐（`subagent_stop` 的「不存在」与「已经停了」本该分开说）。
     */
    if (!stopped) {
      const 现有 = registry.get(agentId)
      return {
        kind: 'error',
        message: 现有 === undefined
          ? `${SUBAGENT_STOP}: 没有 id 为 ${agentId} 的子代理（用 ${TASK_LIST} 看当前有哪些；异步子代理的 id 形如 \`agent-3\`）`
          : `${SUBAGENT_STOP}: 子代理 ${agentId} 当前不是运行中（状态 ${现有.status}），没有可停的`,
      }
    }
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
