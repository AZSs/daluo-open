import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSubagentTool } from '../../src/agent/tools/subagent.ts'
import { subagentQueryTool, subagentStopTool } from '../../src/agent/tools/agent-query.ts'
import { resetAsyncAgentRegistry } from '../../src/agent/async-agent.ts'
import type { EventBody } from '../../src/agent/tools/subagent.ts'

/** subagent run_in_background + subagent_query/stop（spec/async-subagent.md）：异步 spawn + 查询 + 停止。 */

beforeEach(() => resetAsyncAgentRegistry())
afterEach(() => resetAsyncAgentRegistry())

const subagentIdOf = (output: string): string => {
  const m = output.match(/sub-[a-f0-9]+/)
  if (!m) throw new Error(`未找到 subagentId：${output}`)
  return m[0]
}

describe('subagent run_in_background + subagent_query/stop', () => {
  it('run_in_background → annotate start（不 annotate report）+ 返回 agentId；query 查到结果', async () => {
    const events: { type: string; subagentId?: string }[] = []
    const annotate = async (e: EventBody) => { events.push(e as never) }
    const runSubagent = async ({ prompt }: { prompt: string; logFile: string }) => ({ reply: `REPLY(${prompt})`, logFile: 'x' })
    const tool = createSubagentTool({ annotate, runSubagent, subagentTools: [] })

    const out = await tool.run({ task: '探索', run_in_background: true })
    expect(out.kind).toBe('success')
    const text = String(out.kind === 'success' ? out.output : '')
    expect(text).toContain('已启动异步子代理')
    const subagentId = subagentIdOf(text)

    // 只 annotate start（发起），不 annotate report（结果经 query 回主）
    expect(events.map((e) => e.type)).toEqual(['subagent/start'])
    expect(events[0]?.subagentId).toBe(subagentId)

    // 等后台完成 → query 查到结果
    await new Promise((r) => setTimeout(r, 30))
    const q = await subagentQueryTool.run({ agent_id: subagentId })
    const qtext = String(q.kind === 'success' ? q.output : '')
    expect(qtext).toContain('已完成')
    expect(qtext).toContain('REPLY(探索)')
  })

  it('subagent_stop 停止运行中任务；query 查不存在 → 提示', async () => {
    const tool = createSubagentTool({
      annotate: async () => {},
      runSubagent: async () => {
        await new Promise((r) => setTimeout(r, 100))
        return { reply: 'x', logFile: 'x' }
      },
    })
    const out = await tool.run({ task: '长任务', run_in_background: true })
    const subagentId = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    const stop = await subagentStopTool.run({ agent_id: subagentId })
    expect(String(stop.kind === 'success' ? stop.output : '')).toContain('已停止')
    const missing = await subagentQueryTool.run({ agent_id: 'sub-nonexist' })
    expect(String(missing.kind === 'success' ? missing.output : '')).toContain('不存在')
  })
})
