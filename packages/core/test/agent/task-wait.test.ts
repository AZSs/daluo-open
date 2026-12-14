import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { backgroundRegistry, resetBackgroundRegistry } from '../../src/agent/background.ts'
import { createTaskWaitTool } from '../../src/agent/tools/task-list.ts'
import { bashTool } from '../../src/agent/tools/index.ts'

/**
 * **回合让出 `waiting`**（`P2`，spec/scheduler.md 演进「回合让出 waiting」）。
 *
 * 判据：①`task_wait` 等到了 ⇒ 直接带回终态结果（不再让模型轮询）；②到点仍未完 ⇒ 结果带
 * `daluoWait.yield` + pending，`wait` step 让 run 以 `stopReason:'waiting'` 收尾（**不是失败**）；
 * ③任务完成后再发起一轮 ⇒ 能取到结果、上下文不丢（同一会话日志）。
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const dirs: string[] = []
beforeEach(() => resetBackgroundRegistry())
afterEach(async () => {
  resetBackgroundRegistry()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wait-'))
  dirs.push(dir)
  return dir
}
function mockLlm(脚本: { content?: string; toolCalls?: { id: string; name: string; arguments: string }[] }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = 脚本[Math.min(i, 脚本.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) },
      }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('task_wait 工具（进程内阻塞等待，零 LLM 往返）', () => {
  it('★ 等到任务完成 ⇒ 直接带回终态结果（含输出尾部）', async () => {
    const dir = await tempDir()
    const { taskId } = backgroundRegistry().spawn('sleep 0.15; echo WAITDONE', { cwd: dir })
    const tool = createTaskWaitTool({ background: backgroundRegistry() })
    const out = await tool.run({ task: `bash:${taskId}`, timeoutMs: 5_000 })
    expect(out.kind).toBe('success')
    const 输出 = out.kind === 'success' ? (out.output as { status: string; tasks: { id: string; 摘要: string }[] }) : undefined
    expect(输出?.status).toBe('finished')
    expect(输出?.tasks[0]?.id).toBe(taskId)
    expect(输出?.tasks[0]?.摘要, '带回结果尾部，模型不用再查').toContain('WAITDONE')
  })

  it('★ 到点仍未完 ⇒ pending + daluoWait.yield（并说明怎么继续）；yield:false 时不带让出标记', async () => {
    const dir = await tempDir()
    const { taskId } = backgroundRegistry().spawn('sleep 5', { cwd: dir })
    const tool = createTaskWaitTool({ background: backgroundRegistry() })
    try {
      const out = await tool.run({ task: `bash:${taskId}`, timeoutMs: 40 })
      const 输出 = out.kind === 'success' ? (out.output as { status: string; pending: string[]; daluoWait?: { yield: true }; message: string }) : undefined
      expect(输出?.status).toBe('timeout')
      expect(输出?.pending).toEqual([taskId])
      expect(输出?.daluoWait?.yield).toBe(true)
      expect(输出?.message).toContain('让出本轮')
      const 不让 = await tool.run({ task: `bash:${taskId}`, timeoutMs: 10, yield: false })
      expect((不让.kind === 'success' ? 不让.output : {}) as { daluoWait?: unknown }).not.toHaveProperty('daluoWait')
    } finally {
      backgroundRegistry().stop(taskId)
    }
  })

  it('不存在 / 无在跑任务 / 省略 task 等全部', async () => {
    const tool = createTaskWaitTool({ background: backgroundRegistry() })
    expect((await tool.run({ task: 'bash:nope', timeoutMs: 0 })).kind).toBe('error')
    expect((await tool.run({ timeoutMs: 0 })).kind).toBe('success')
    const 空 = (await tool.run({ timeoutMs: 0 })) as { output: { status: string } }
    expect(空.output.status).toBe('idle')
  })
})

describe('runner 接线：让出 waiting → 完成后继续不丢上下文', () => {
  it('★ 首轮 task_wait 超时 ⇒ stopReason waiting；任务完成后再跑一轮 ⇒ 取到结果且同一会话', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const ready = join(dir, 'READY')
    const decision = new Context()
    const llm = mockLlm([
      // 后台任务**由测试放行**（等 READY 文件），不再靠 `sleep 0.3` 与 runner 的调度耗时赛跑：
      // 负载高时第二轮 tool_wait 可能在任务结束之后才执行，stopReason 就不是 waiting 了（2026-12-14 实测）。
      { toolCalls: [{ id: 'c_bash', name: 'bash', arguments: JSON.stringify({ command: 'while [ ! -f READY ]; do sleep 0.05; done; echo WAITDONE', run_in_background: true }) }] },
      { toolCalls: [{ id: 'c_wait', name: 'task_wait', arguments: JSON.stringify({ timeoutMs: 50 }) }] },
      // 第一轮在 wait step 收尾（不再发 LLM 请求）⇒ 下面两条属于第二轮：先查结果、再作答
      { toolCalls: [{ id: 'c_list', name: 'task_list', arguments: JSON.stringify({ task: 'bash:task-1' }) }] },
      { content: '任务已完成，结果如上。' },
    ])
    try {
      const run1 = await new AgentRunner().run({ prompt: '起个后台任务并等它', sessionId: 's1', logFile, llm, decision, tools: [bashTool] })
      expect(run1.stopReason, '让出等待是结构化收尾（不是失败）').toBe('waiting')
      expect(run1.reply).toContain('让出本轮')

      await writeFile(ready, '')
      await sleep(500) // 后台任务看到 READY 后完成

      const run2 = await new AgentRunner().run({ prompt: '结果出来了吗', sessionId: 's1', logFile, llm, decision, tools: [bashTool] })
      expect(run2.reply).toContain('任务已完成')
      const log = await EventLog.restore(logFile)
      const 工具结果s = log.snapshot().filter((e) => e.type === 'tool/result') as { output: unknown }[]
      // `task_list` 的结果里带着后台任务的输出（WAITDONE）——上下文/结果都没丢
      expect(JSON.stringify(工具结果s)).toContain('WAITDONE')
      // 同一会话、两轮 user prompt 都在日志里（不是新会话）
      expect(log.snapshot().filter((e) => e.type === 'message/user')).toHaveLength(2)
    } finally {
      await decision.fiber.dispose()
    }
  }, 60_000)
})
