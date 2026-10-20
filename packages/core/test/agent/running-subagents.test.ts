/**
 * 后台子代理的**常驻读数**（刀73b）：`runningBackgroundSubagents()` 是 TUI 状态栏那一格的唯一数据源。
 *
 * 这一条要钉的是**口径**，不是实现：数出来的是「此刻 Running 的那几个」，跑完的、停掉的、
 * 失败的都不能算进去（数字不降 = 用户以为卡住了）；名字用发起方给的那一段（角色名/派活那句话），
 * 发起方没给就**没有** label 键（不是空串——空串会被 UI 当成「有名字但是空的」）。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { asyncAgentRegistry, resetAsyncAgentRegistry, runningBackgroundSubagents } from '../../src/agent/async-agent.ts'
import { createSubagentTool } from '../../src/agent/tools/subagent.ts'

afterEach(() => resetAsyncAgentRegistry())

describe('后台子代理读数（刀73b）', () => {
  it('★ 跑着的算、停掉的不算：label 原样带出，只读 running', async () => {
    const reg = asyncAgentRegistry()
    const 慢 = async (): Promise<{ status: 'completed'; reply: string }> => {
      await new Promise((r) => setTimeout(r, 60))
      return { status: 'completed', reply: 'x' }
    }
    reg.spawn(慢, 'sub-aaa', 'log-forensics')
    reg.spawn(慢, 'sub-bbb')
    expect(runningBackgroundSubagents()).toEqual([{ id: 'sub-aaa', label: 'log-forensics' }, { id: 'sub-bbb' }])

    // 停掉一个 ⇒ 读数立刻少一条（不是等它自己结束）
    expect(reg.stop('sub-bbb').stopped).toBe(true)
    expect(runningBackgroundSubagents()).toEqual([{ id: 'sub-aaa', label: 'log-forensics' }])

    // 跑完 ⇒ 一条都不剩（数字必须降下来）
    await new Promise((r) => setTimeout(r, 90))
    expect(runningBackgroundSubagents()).toEqual([])
  })

  it('失败的也不算在跑；`stop` 之后读数为空（终态一律不占这一格）', async () => {
    const reg = asyncAgentRegistry()
    reg.spawn(async () => {
      await new Promise((r) => setTimeout(r, 5))
      throw new Error('boom')
    }, 'sub-bad', '会炸的')
    await new Promise((r) => setTimeout(r, 40))
    expect(reg.get('sub-bad')?.status).toBe('failed')
    expect(runningBackgroundSubagents()).toEqual([])
  })

  it('★ subagent 工具起的后台任务会把「名字」交给读数：有角色用角色名，没角色用派活那句话', async () => {
    let 放行: (() => void) | undefined
    const 等 = new Promise<void>((r) => { 放行 = r })
    const runSubagent = async (): Promise<{ reply: string; logFile: string; sessionId: string }> => {
      await 等
      return { reply: 'ok', logFile: 'x', sessionId: 'x' }
    }
    const 有角色 = createSubagentTool({
      annotate: async () => {},
      runSubagent: runSubagent as never,
      subagentTools: [],
      roles: [{ name: 'reviewer', persona: 'p', model: 'm', tools: [] }] as never,
    })
    await 有角色.run({ task: '审一遍这个 PR', run_in_background: true, role: 'reviewer' })
    expect(runningBackgroundSubagents().map((a) => a.label)).toEqual(['reviewer'])

    const 没角色 = createSubagentTool({ annotate: async () => {}, runSubagent: runSubagent as never, subagentTools: [] })
    await 没角色.run({ task: '把日志里的错误归拢成一张表', run_in_background: true })
    expect(runningBackgroundSubagents().map((a) => a.label)).toEqual(['reviewer', '把日志里的错误归拢成一张表'])
    放行?.()
    await new Promise((r) => setTimeout(r, 20))
  })
})
