import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asyncAgentRegistry, resetAsyncAgentRegistry } from '../../src/agent/async-agent.ts'

/** 异步 subagent registry（spec/async-subagent.md）：spawn 异步 + 状态/结果 + stop；进程内运行态豁免。 */

beforeEach(() => resetAsyncAgentRegistry())
afterEach(() => resetAsyncAgentRegistry())

describe('AsyncAgentRegistry（进程内运行态）', () => {
  it('spawn 异步返回 agentId；完成后 status=completed + reply', async () => {
    const reg = asyncAgentRegistry()
    const { agentId } = reg.spawn(async () => ({ status: 'completed', reply: 'done' }))
    expect(agentId).toBe('agent-1')
    expect(reg.get(agentId)!.status).toBe('running') // spawn 后立即 running
    await new Promise((r) => setTimeout(r, 20))
    expect(reg.get(agentId)!.status).toBe('completed')
    expect(reg.get(agentId)!.reply).toBe('done')
  })

  it('run 抛错 → failed + reply（错误摘要）', async () => {
    const reg = asyncAgentRegistry()
    const { agentId } = reg.spawn(async () => {
      throw new Error('boom')
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(reg.get(agentId)!.status).toBe('failed')
    expect(reg.get(agentId)!.reply).toBe('boom')
  })

  it('stop 运行中 → stopped（v1 标记，不真 abort）', () => {
    const reg = asyncAgentRegistry()
    const { agentId } = reg.spawn(async () => ({ status: 'completed', reply: 'x' }))
    expect(reg.stop(agentId).stopped).toBe(true)
    expect(reg.get(agentId)!.status).toBe('stopped')
  })

  it('stop 后子代理完成 → status 保持 stopped（完成回调不覆盖）', async () => {
    const reg = asyncAgentRegistry()
    let resolveRun!: (v: { status: 'completed' | 'failed'; reply: string }) => void
    const { agentId } = reg.spawn(() => new Promise((res) => { resolveRun = res }))
    expect(reg.stop(agentId).stopped).toBe(true)
    expect(reg.get(agentId)!.status).toBe('stopped')
    resolveRun({ status: 'completed', reply: 'x' }) // stop 后子代理才完成
    await new Promise((r) => setTimeout(r, 10))
    expect(reg.get(agentId)!.status).toBe('stopped') // 不被完成回调覆盖
    expect(reg.get(agentId)!.reply).toBeUndefined()
  })

  it('不存在 agentId → undefined；stop 不存在 → stopped:false', () => {
    const reg = asyncAgentRegistry()
    expect(reg.get('agent-999')).toBeUndefined()
    expect(reg.stop('agent-999').stopped).toBe(false)
  })

  it('agentId 递增唯一 + 可注入自定义 id（关联事件溯源）', () => {
    const reg = asyncAgentRegistry()
    expect(reg.spawn(async () => ({ status: 'completed', reply: 'a' })).agentId).toBe('agent-1')
    expect(reg.spawn(async () => ({ status: 'completed', reply: 'b' }), 'custom-id').agentId).toBe('custom-id')
    expect(reg.get('custom-id')?.status).toBe('running')
  })
})
