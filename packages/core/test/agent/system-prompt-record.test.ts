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

/** 记录请求里 system 内容与工具面字符数的 mock LLM（顺带证明"事件里的那份 == 真发出去的那份"）。 */
function recordingLlm(model = 'm'): { llm: LlmClient; systems: string[]; 工具字符: number[]; models: string[] } {
  const systems: string[] = []
  const 工具字符: number[] = []
  // 真发出去的 `model` 字段：新判据要自检「模型确实换了」（否则测的是个没换模型的场景）
  const models: string[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    models.push(body.model as string)
    const sys = body.messages.find((m: { role: string }) => m.role === 'system')
    systems.push(sys?.content ?? '')
    // 真发出去那套工具定义的字符数（**独立来源**：这是 client 序列化出来的 body，不是 request-step 算的那个数）
    工具字符.push(body.tools === undefined ? 0 : JSON.stringify(body.tools).length)
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model }, fetchMock), systems, 工具字符, models }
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

  it('★ 只在**变化时**记：同配置连跑两轮仍只有一条', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const a = recordingLlm('m-a')
    const runner = new AgentRunner()
    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm: a.llm, decision })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm: a.llm, decision })
    const log = await EventLog.restore(logFile)
    expect(promptEvents(log), '同配置两轮只记一条（否则日志被几 KB × N 灌满）').toHaveLength(1)
    await decision.fiber.dispose()
  })

  /**
   * **模型名不进静态 system**（2026-10-23）。这条判据把两件事一起钉住：
   *
   * ① 观测面不撒谎：`prompt/system` 里不该出现「模型：X」——那是**配置事实**，而真答这一轮的是
   *    `message/assistant.model`（= `servedModel`，含 fallback）。两处各存一份，跨家降级时必然相互打脸。
   * ② 前缀不被模型牵动：换模型（含 transport 逐模型 fallback）**不许**改 system 一个字节 ——
   *    否则同家备模型本来能复用的前缀整段作废，把一次 429 的代价放大成「重算整段前缀」。
   *    若将来有人为了「让模型知道自己被降级」把实际模型塞进来，这条会红。
   */
  it('★ 换模型 ⇒ system **逐字不变**、不新增 `prompt/system`（模型名不进静态前缀）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const a = recordingLlm('m-a')
    const runner = new AgentRunner()
    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm: a.llm, decision })
    const b = recordingLlm('m-b')
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm: b.llm, decision })
    const log = await EventLog.restore(logFile)

    // 自检：**模型真的换了**（两条请求的 model 字段不同、system 也不是同一串变量算的）
    expect(a.models, '第一轮真发出去的是 m-a').toEqual(['m-a'])
    expect(b.models, '第二轮真发出去的是 m-b').toEqual(['m-b'])
    expect(a.systems[0], '自检：两臂的 system 都是非空真系统提示').toBeTruthy()

    expect(b.systems[0], '换模型后的 system 与换之前**逐字相等**').toBe(a.systems[0])
    expect(b.systems[0], 'system 里不该有模型名（那是 assistant 事件的字段）').not.toContain('m-b')
    expect(promptEvents(log), 'system 没变 ⇒ 不新增事件（新记一条就是「模型名进了前缀」）').toHaveLength(1)
    await decision.fiber.dispose()
  })

  it('★ 工具面指纹也落日志：**工具集变了要再记一条**，且记的是最终真发出去的那一套', async () => {
    // 为什么（2026-09-21 加，对齐 dsh 的 `EpochHeader` 记 config + schemas）：从前日志只能看出
    // 发了哪份 system、**看不出这次用了哪套工具 schema** ⇒ ①审计缺口（"为什么这轮它没调 X"查不出来）；
    // ②缓存侧没法归因（schema 在 token 流前部，一变就从那里起全失效）。指纹让这两件事可查、可对照。
    const logFile = await tempLogFile()
    const decision = new Context()
    const 工具A = { name: 'tool_a', description: 'a', parameters: { type: 'object' as const }, readOnly: true, async run() { return { kind: 'success' as const, output: 'a' } } }
    const 工具B = { name: 'tool_b', description: 'b', parameters: { type: 'object' as const }, readOnly: true, async run() { return { kind: 'success' as const, output: 'b' } } }
    const runner = new AgentRunner()
    const 记录 = recordingLlm()
    await runner.run({ prompt: '一', sessionId: 's1', logFile, llm: 记录.llm, decision, tools: [工具A as never] })
    const 一 = (await EventLog.restore(logFile)).snapshot().filter((e) => e.type === 'prompt/system')
    expect(一).toHaveLength(1)
    // 注意：runner 总还会带上几个内置工具（task_list/ask_user_question…）⇒ 断言"含"而不是全等
    expect((一[0] as { tools?: string[] }).tools, '记的是真发出去的名单（含本轮给的工具）').toContain('tool_a')
    expect((一[0] as { tools?: string[] }).tools, '没给的工具不该在名单里').not.toContain('tool_b')
    expect((一[0] as { toolsFingerprint?: string }).toolsFingerprint).toBeTruthy()
    // `toolsChars`（2026-10-22，`P1-34` 的「先量」）：**期望值取自真发出去的那个 HTTP body**
    // （`记录.工具字符` 是 client 序列化后量出来的），不是 request-step 自己算的那个数 —— 同源就没法判错。
    // 读侧的静态开销全靠这个数扣掉工具面那块，记错了账就悄悄偏低，而屏上照样有数。
    const 一字符 = (一[0] as { toolsChars?: number }).toolsChars
    expect(一字符, '记了字符数').toBeGreaterThan(1000)
    expect(一字符, '与真发出去的工具定义 JSON 字符数逐数相等').toBe(记录.工具字符[0])

    // 同一份工具面连跑 ⇒ **不重复记**（指纹相同）
    await runner.run({ prompt: '二', sessionId: 's1', logFile, llm: 记录.llm, decision, tools: [工具A as never] })
    expect((await EventLog.restore(logFile)).snapshot().filter((e) => e.type === 'prompt/system'), '指纹没变就不记').toHaveLength(1)

    // 工具集变了 ⇒ **再记一条**，且带新名单 + 新指纹
    await runner.run({ prompt: '三', sessionId: 's1', logFile, llm: 记录.llm, decision, tools: [工具A as never, 工具B as never] })
    const 三 = (await EventLog.restore(logFile)).snapshot().filter((e) => e.type === 'prompt/system')
    expect(三, '工具面变了要再记一条').toHaveLength(2)
    const 第二条 = 三[1] as { tools?: string[]; toolsFingerprint?: string; toolsChars?: number }
    expect(第二条.tools).toContain('tool_b')
    expect(第二条.tools).not.toEqual((一[0] as { tools?: string[] }).tools)
    expect(第二条.toolsFingerprint, '指纹跟着换').not.toBe((一[0] as { toolsFingerprint?: string }).toolsFingerprint)
    // 工具面变大 ⇒ 字符数**跟着变大**，且等于第三次真发出去那份（写侧没记旧值、也没记名单长度糊弄）
    const 二字符 = 第二条.toolsChars ?? 0
    expect(二字符, '多一个工具 ⇒ 字符数更大').toBeGreaterThan(一字符 ?? 0)
    expect(二字符, '与第三次真发出去的工具定义 JSON 字符数逐数相等').toBe(记录.工具字符[2])
    await decision.fiber.dispose()
  })
})
