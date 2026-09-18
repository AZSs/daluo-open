import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * `prompt/system`：**每一轮真正发出去的那份 system** 要落日志（spec/web-ui.md 决策 49）。
 *
 * 为什么必须落事件：页面要显示的就是真的那一份；服务端"按同样输入再算一遍"是第二真相
 * （工具在场情况、模型、plan 开关任一处不同就会漂）。dsh 也是这么做的。
 * **判据的重点是"只在变化时记"**：逐轮记会把日志灌成几 KB × N 轮。
 */
const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sysprompt-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 记录请求里 system 内容的 mock LLM（顺带证明"事件里的那份 == 真发出去的那份"）。 */
function recordingLlm(model = 'm'): { llm: LlmClient; systems: string[] } {
  const systems: string[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    const sys = body.messages.find((m: { role: string }) => m.role === 'system')
    systems.push(sys?.content ?? '')
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model }, fetchMock), systems }
}

const promptEvents = (log: EventLog): string[] =>
  log.snapshot().filter((e) => e.type === 'prompt/system').map((e) => (e as { content: string }).content)

describe('prompt/system：这一轮真发出去的 system 落日志', () => {
  it('★ 记的**就是**发出去的那一份（逐字相等），且不进 messages', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, systems } = recordingLlm()
    await new AgentRunner().run({ prompt: '你好', sessionId: 's1', logFile, llm, decision })
    const log = await EventLog.restore(logFile)
    const recorded = promptEvents(log)
    expect(recorded, '记了一条').toHaveLength(1)
    expect(recorded[0], '事件里的 system 与真发给模型的那份**逐字相等**').toBe(systems[0])
    // **不进 messages**：它不是对话内容（fold 里 no-op）
    const types = log.state.messages.map((m) => m.role)
    expect(types).not.toContain('system')
    await decision.fiber.dispose()
  })

  it('★ 只在**变化时**记：同配置连跑两轮仍只有一条；换模型后多一条', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const a = recordingLlm('m-a')
    const runner = new AgentRunner()
    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm: a.llm, decision })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm: a.llm, decision })
    let log = await EventLog.restore(logFile)
    expect(promptEvents(log), '同配置两轮只记一条（否则日志被几 KB × N 灌满）').toHaveLength(1)
    // 换模型 ⇒ system 里的 env.model 变了 ⇒ **是另一份，要再记一条**
    const b = recordingLlm('m-b')
    await runner.run({ prompt: '第三问', sessionId: 's1', logFile, llm: b.llm, decision })
    log = await EventLog.restore(logFile)
    const after = promptEvents(log)
    expect(after, '换模型后应记第二条').toHaveLength(2)
    expect(after[0]).not.toBe(after[1])
    expect(after[1], '第二条与第二臂真发出去的那份相等').toBe(b.systems[0])
    await decision.fiber.dispose()
  })
})
