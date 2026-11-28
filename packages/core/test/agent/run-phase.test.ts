/**
 * **[AC-74] runner 报收尾段**（`D-24` 第十五刀）：主循环结束后、`turn` 边界段（自动记忆提取）
 * 开始**之前**回调一次 `onPhase('post')`。界面靠这条事实显示「收尾中」，而不是猜。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner, type RunInput } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const mockLlm = (): LlmClient => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
  }), { status: 200 })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('[AC-74] runner 的 post 阶段', () => {
  it('★ 先报 post、再进边界段（记忆提取）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-run-phase-'))
    dirs.push(dir)
    const 记录: string[] = []
    const 边界 = {
      run: async () => { 记录.push('extract') },
    } as unknown as NonNullable<RunInput['autoExtract']>
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '你好',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm: mockLlm(),
      decision,
      autoExtract: 边界,
      onPhase: (phase) => { 记录.push(phase) },
    })
    expect(记录, '★ 顺序是 post → extract（界面在提取期间显示收尾中）').toEqual(['post', 'extract'])
    await decision.fiber.dispose()
  })
})
