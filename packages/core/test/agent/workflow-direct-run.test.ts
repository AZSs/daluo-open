import { describe, expect, it } from 'vitest'

import { runRegisteredWorkflow } from '../../src/agent/workflow/direct-run.ts'
import type { Tool, ToolOutcome } from '../../src/agent/tool.ts'

/**
 * 直跑注册流程的执行体（`daluo run --workflow <name>`，spec/workflow.md 演进「流程注册表」）。
 *
 * 两条判据：①**失败要抛**——直跑没有「模型看到错误再决定」这一层，返回一段文本会让脚本读成成功；
 * ②**一次模型请求都没发**——`turns: 0` 不是装饰，它是「直跑」与「让 agent 跑」的差别本身。
 */

function 假工具(outcome: ToolOutcome): { tool: Tool; 调用: Array<{ input: Record<string, unknown>; signal?: AbortSignal }> } {
  const 调用: Array<{ input: Record<string, unknown>; signal?: AbortSignal }> = []
  const tool: Tool = {
    name: 'workflow',
    description: 'stub',
    parameters: {},
    readOnly: false,
    run: async (input, signal) => {
      调用.push({ input, ...(signal === undefined ? {} : { signal }) })
      return outcome
    },
  }
  return { tool, 调用 }
}

describe('runRegisteredWorkflow', () => {
  it('success ⇒ reply = 工具汇总、turns 0、logFile/sessionId 原样透传；按名跑（action:run + name）', async () => {
    const { tool, 调用 } = 假工具({ kind: 'success', output: '✓ a [completed]: hi' })
    const out = await runRegisteredWorkflow({ tool, name: 'ci', logFile: 'L.jsonl', sessionId: 's-1' })
    expect(out).toEqual({ reply: '✓ a [completed]: hi', logFile: 'L.jsonl', sessionId: 's-1', turns: 0 })
    expect(调用[0]?.input).toEqual({ action: 'run', name: 'ci' })
  })

  it('工具 error（流程未注册 / 定义非法）⇒ **抛**，不静默返回一段看似成功的文本', async () => {
    const { tool } = 假工具({ kind: 'error', message: "workflow: 流程 'ghost' 未注册" })
    await expect(runRegisteredWorkflow({ tool, name: 'ghost', logFile: 'L.jsonl', sessionId: 's-1' }))
      .rejects.toThrow(/未注册/)
  })

  it('中断信号原样透传（Ctrl-C 要能停掉正在跑的 node）', async () => {
    const { tool, 调用 } = 假工具({ kind: 'success', output: 'ok' })
    const ac = new AbortController()
    await runRegisteredWorkflow({ tool, name: 'ci', logFile: 'L.jsonl', sessionId: 's-1', signal: ac.signal })
    expect(调用[0]?.signal).toBe(ac.signal)
  })
})
