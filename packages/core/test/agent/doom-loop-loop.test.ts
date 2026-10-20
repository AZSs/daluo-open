import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AgentRunner } from '../../src/agent/runner.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **重复调用检测的真闭环**（刀63）：真插件装配 + 真 `AgentRunner` + 真工具 + 真日志。
 *
 * 单测（`agent/doom-loop.test.ts`）只能证明 listener 认这个回调；证明不了三件事：
 * ①它真被装进了 `tools/execute` 那条链（`decisionEntries` 的接线）；
 * ②它排在 guardian **外层**、且**不需要 LLM** 也对只读工具生效（循环与风险无关）；
 * ③拒绝之后**工具真的没执行**（"问"不等于"拦"）。
 *
 * fixture 形态取自真实事故：模型卡住时不会报错，只会把**同一个调用**一遍遍打出去。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-doom-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 真工具（只读、非路径类）：每执行一次计数 +1，因此"有没有被执行"是可数的。 */
function countingTool(): { tool: Tool; 次数: () => number } {
  let n = 0
  return {
    tool: {
      name: 'stub_peek',
      readOnly: true,
      description: '只读 stub（计数用）',
      parameters: { type: 'object', properties: { key: { type: 'string' } }, required: [] },
      async run() {
        n += 1
        return { kind: 'success', output: 'same' }
      },
    },
    次数: () => n,
  }
}

/** 同一个调用连打 `times` 次，然后收尾。 */
function sameCallLlm(times: number): LlmClient {
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    const 还有 = n <= times
    const message = 还有
      ? {
          role: 'assistant',
          content: `第 ${n} 轮`,
          tool_calls: [{
            id: `c-${n}`,
            type: 'function',
            function: { name: 'stub_peek', arguments: '{"key":"same"}' },
          }],
        }
      : { role: 'assistant', content: '干完了' }
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 还有 ? 'tool_calls' : 'stop', message }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

/** 真装配 + 真 runner 跑一轮，返回执行次数、被问到的问句、工具结果里的 error。 */
async function 跑(
  dir: string,
  times: number,
  confirm?: (question: string) => Promise<boolean>,
): Promise<{ 执行: number; 被问: string[]; error: string[] }> {
  const { tool, 次数 } = countingTool()
  const 被问: string[] = []
  const asm = await assembleDecisionContext({
    builtinTools: [tool],
    cwd: dir,
    env: {},
    home: dir,
    quiet: true,
    // 刻意**不给 guardianLlm**：循环检测不该依赖审查模型（只读工具本来就走不到 guardian）
    ...(confirm === undefined ? {} : {
      doomLoopConfirm: async (q: string) => { 被问.push(q); return confirm(q) },
    }),
  })
  const logFile = join(dir, 's.jsonl')
  try {
    await new AgentRunner().run({
      prompt: '把这件事办完', sessionId: 's1', logFile, llm: sameCallLlm(times),
      decision: asm.ctx, tools: [...asm.tools], env: { cwd: dir },
    })
  } finally {
    await asm.dispose()
  }
  const log = await EventLog.restore(logFile)
  const error = log.snapshot().flatMap((e) => {
    if (e.type !== 'tool/result') return []
    const 载荷 = e.output as { error?: string }
    return typeof 载荷?.error === 'string' ? [载荷.error] : []
  })
  return { 执行: 次数(), 被问, error }
}

describe('重复调用检测真闭环（真装配 + 真 runner + 真工具）', () => {
  it('★ 同一个调用连打 5 次：第 3 次执行前问人一句，允许 ⇒ 5 次都真的执行（问 ≠ 拦）', async () => {
    const dir = await tempDir()
    const r = await 跑(dir, 5, async () => true)

    expect(r.被问, '只问一次（批准后记住指纹，别变成骚扰源）').toHaveLength(1)
    expect(r.被问[0]).toContain('stub_peek')
    expect(r.执行, '允许 ⇒ 一次都没被吞掉').toBe(5)
    expect(r.error, '允许之后不该有 error 结果').toEqual([])
  })

  it('★ 拒绝 ⇒ 第 3 次**工具真的没执行**，error 说清是用户拒绝重复', async () => {
    const dir = await tempDir()
    const r = await 跑(dir, 5, async () => false)

    expect(r.执行, '前两次执行 + 后面全被拦').toBe(2)
    expect(r.error.length, '第 3/4/5 次都该回 error').toBe(3)
    expect(r.error[0]).toContain('用户拒绝继续重复')
    expect(r.被问, '同一件事不许问第二遍').toHaveLength(1)
  })

  it('★ 没有确认通道（headless）⇒ 第 3 次 fail-closed 报错，不是静默放行', async () => {
    const dir = await tempDir()
    const r = await 跑(dir, 5)

    expect(r.执行, '没人可问就不许继续空转').toBe(2)
    expect(r.error[0]).toContain('世界没有变')
    expect(r.error[0]).toContain('换思路')
  })
})
