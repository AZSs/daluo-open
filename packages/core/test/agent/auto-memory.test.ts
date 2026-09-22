import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { extractMemories } from '../../src/agent/auto-memory.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { MemoryLog } from '../../src/memory/memory.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** 自动记忆提取（spec/a4-memory.md Phase 4/5）：turn-end LLM 提取四类，写入 store。 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(content: string): LlmClient {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 }),
  ) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('extractMemories（单次 LLM 提取四类）', () => {
  it('LLM 返回 JSON 数组 → 解析为记忆列表', async () => {
    const llm = mockLlm(JSON.stringify([
      { key: 'test-cmd', content: 'npm test', memoryType: 'project', confidence: 0.9, action: 'admit' },
      { key: 'user-bg', content: '用户是数据科学家', memoryType: 'user', confidence: 0.8, action: 'admit' },
    ]))
    const out = await extractMemories({ llm, messages: [{ role: 'user', content: '测试用 npm test' }], existingFacts: [] })
    expect(out).toEqual([
      { key: 'test-cmd', content: 'npm test', memoryType: 'project', confidence: 0.9, action: 'admit' },
      { key: 'user-bg', content: '用户是数据科学家', memoryType: 'user', confidence: 0.8, action: 'admit' },
    ])
  })

  it('LLM 输出 [] → 返回空', async () => {
    const llm = mockLlm('[]')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out).toEqual([])
  })

  it('LLM 输出非法 JSON → 返回空（静默不抛）', async () => {
    const llm = mockLlm('not json')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out).toEqual([])
  })

  it('markdown 代码块包裹 → 仍解析；缺 key/content/非法 memoryType → 过滤', async () => {
    const llm = mockLlm('```json\n[{"key":"ok","content":"合法","memoryType":"feedback","confidence":0.5},{"content":"缺 key"},{"key":"bad-type","content":"x","memoryType":"nope"}]\n```')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out).toEqual([{ key: 'ok', content: '合法', memoryType: 'feedback', confidence: 0.5, action: 'admit' }])
  })
})

describe('run + autoExtract 集成（提取写入 store，静默不阻断）', () => {
  it('run 结束后提取的记忆写入 store', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()

    let callCount = 0
    const fetchMock = vi.fn(async () => {
      const content = callCount === 0
        ? '主循环回复'
        // **必须带 transferableTo**（G4-01 结构性硬闸）：答不出「可迁移到哪」的候选会被降级为 reject
        : JSON.stringify([{ key: 'auto-key', content: '自动提取的记忆', memoryType: 'project', confidence: 0.7, action: 'admit', transferableTo: ['同类项目的测试命令'] }])
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runner = new AgentRunner()
    await runner.run({ prompt: '记住自动提取', sessionId: 's1', logFile, llm, decision, autoExtract: { store } })

    expect(store.state.facts.get('auto-key')?.content).toBe('自动提取的记忆')
    expect(callCount).toBe(2) // 主循环 1 + 提取 1
    await decision.fiber.dispose()
  })

  /**
   * ★ 准入闸真的在写路径上（G4-01）：三条候选里只有**答得出「可迁移到哪」**的那条入库；
   * `reject` 的与「没有 transferableTo 的 admit」都被挡在外面——**LLM 说 admit 不算数**。
   */
  it('★ 只有过闸的候选入库（缺 transferableTo 的 admit 被降级为拒绝）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-gate-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      const content = callCount === 0
        ? '主循环回复'
        : JSON.stringify([
            { key: 'good', content: '约定：提交前跑 npm run check', memoryType: 'project', confidence: 0.8, action: 'admit', transferableTo: ['本仓所有改动'] },
            { key: 'event-ish', content: '这次改了 src/a.ts', memoryType: 'project', confidence: 0.9, action: 'admit' },
            { key: 'noisy', content: '闲聊', memoryType: 'user', confidence: 0.3, action: 'reject', reason: '与项目无关' },
          ])
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    await new AgentRunner().run({ prompt: '聊点东西', sessionId: 's1', logFile, llm, decision, autoExtract: { store } })

    const keys = [...store.state.facts.keys()]
    expect(keys).toEqual(['good'])
    expect(store.state.facts.get('good')?.origin, '来源仍指向会话（G4-19）').toMatchObject({ kind: 'session', sessionId: 's1' })
    await decision.fiber.dispose()
  })

  /**
   * ★ fail-closed（G4-01）：提取那次调用**输出不可解析** ⇒ 一条都不写（宁可漏，不可脏）。
   * 旧行为等价于「产出直接入库」——闸的意义正是把这一步变成「先过闸」。
   */

  /**
   * ★ 闸的裁决留痕（G4-01 自审中项）：拒绝理由此前**只在内存里**（runner 只取 `admitted`）——
   * 产物里看不出「这条为什么没被记住」，而闸的核心主张正是「答不出『可迁移到哪』的不配入库」。
   */
  it('★ 每轮提取都落 `memory/extract`（ignorable）：过了哪些、拒了哪些、**理由是什么**', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-log-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      const content = callCount === 0
        ? '主循环回复'
        : JSON.stringify([
            { key: 'good', content: '约定：提交前跑 check', memoryType: 'project', confidence: 0.8, action: 'admit', transferableTo: ['本仓所有改动'] },
            { key: 'event-ish', content: '这次改了 src/a.ts', memoryType: 'project', confidence: 0.9, action: 'admit' },
            { key: 'noisy', content: '闲聊', memoryType: 'user', confidence: 0.3, action: 'reject', reason: '与项目无关' },
          ])
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    await new AgentRunner().run({ prompt: '聊点东西', sessionId: 's1', logFile, llm, decision, autoExtract: { store } })

    const log = await EventLog.restore(logFile)
    const ev = log.snapshot().find((e) => e.type === 'memory/extract')
    expect(ev, '要有裁决留痕').toBeDefined()
    if (ev?.type !== 'memory/extract') return
    expect(ev.admitted).toEqual(['good'])
    expect(ev.rejected.map((r) => r.key).sort()).toEqual(['event-ish', 'noisy'])
    expect(ev.rejected.find((r) => r.key === 'noisy')?.reason, '理由要原样落盘').toBe('与项目无关')
    expect(ev.rejected.find((r) => r.key === 'event-ish')?.reason, '结构性硬闸的拒绝理由也要落').toContain('可迁移')
    expect(ev.failedClosed, '不是 fail-closed（判完都拒了 ≠ 解析失败）').toBeUndefined()
    await decision.fiber.dispose()
  }, 20_000)

  it('★ 提取输出不可解析 ⇒ fail-closed：一条都不写', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-fc-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      const content = callCount === 0 ? '主循环回复' : '{ 这不是 JSON'
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const result = await new AgentRunner().run({ prompt: '随便说', sessionId: 's1', logFile, llm, decision, autoExtract: { store } })

    expect(store.state.facts.size).toBe(0)
    expect(store.snapshot()).toHaveLength(0)
    expect(result.reply, '主流程不受影响').toContain('主循环回复')
    await decision.fiber.dispose()
  })

  it('★ 用户中断 ⇒ 收尾的提取**跳过**（不再花一次 LLM 调用、也不把界面吊在"运行中"）', async () => {
    // 真跑查实过的缺陷：extractMemories 此前不接 signal ⇒ 按了「停止」之后仍会跑一次完整提取调用
    // （服务端要等它跑完才回 /chat，于是"停止"看起来没生效）。
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-abort-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()

    const controller = new AbortController()
    let calls = 0
    const fetchMock = vi.fn(async (_url: string, init?: { signal?: AbortSignal }) => {
      calls += 1
      // 主请求卡住，等测试中断（模拟"模型正在生成时用户点了停止"）
      await new Promise<void>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
        setTimeout(() => _res(), 5_000)
      })
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runner = new AgentRunner()
    const runP = runner.run({ prompt: '随便', sessionId: 's1', logFile, llm, decision, autoExtract: { store }, signal: controller.signal })
    // 等主请求真的发出去，再中断
    for (let i = 0; i < 200 && calls === 0; i += 1) await new Promise((r) => setTimeout(r, 5))
    controller.abort('user-interrupt')
    const out = await runP

    expect(out.reply, '中断后 run 正常返回（探针：abort 不抛）').toBe('')
    expect(calls, '**只该有主请求那一次**——提取被跳过').toBe(1)
    expect(store.state.facts.size, '跳过提取 ⇒ 不写任何记忆').toBe(0)
    await decision.fiber.dispose()
  }, 30_000)

  it('★ 提取**进行中**被打断 ⇒ run 立刻返回（承重点：signal 真的传进了那次调用）', async () => {
    // 为什么单列这条：上面那条「已中断 ⇒ 跳过」在"提取前就已 aborted"的场景里与"发起了但被 client 拒"
    // 行为等价（计数分不开）；真正承重的是**提取已经在飞**的时候用户点了停止——那条路只有把 signal
    // 传进 extractMemories 才能停住，否则 run（以及服务端的 /chat）会一直等到那次调用自己结束。
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-mid-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()

    const controller = new AbortController()
    let calls = 0
    let extractionStarted: () => void = () => {}
    const started = new Promise<void>((r) => { extractionStarted = r })
    const fetchMock = vi.fn(async (_url: string, init?: { signal?: AbortSignal }) => {
      calls += 1
      if (calls === 1) {
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '主循环回复' } }] }), { status: 200 })
      }
      extractionStarted() // 第二次调用 = 收尾提取：卡住，等测试中断
      await new Promise<void>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
        setTimeout(() => _res(), 5_000)
      })
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '[]' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runner = new AgentRunner()
    const runP = runner.run({ prompt: '随便', sessionId: 's1', logFile, llm, decision, autoExtract: { store }, signal: controller.signal })
    await started // 提取真的在飞了
    controller.abort('user-interrupt')
    const t0 = Date.now()
    await runP
    expect(Date.now() - t0, '中断要能打断"正在飞的提取"（否则界面会被吊住）').toBeLessThan(2_000)
    expect(calls, '提取确实发起过（这条判据测的是"发起后被打断"）').toBe(2)
    await decision.fiber.dispose()
  }, 30_000)

  it('提取 LLM 失败 → 静默，run 正常返回', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-fail-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()

    const fetchMock = vi.fn(async () => {
      // 第一次（主循环）成功，第二次（提取）抛网络错误
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runner = new AgentRunner()
    // 用非法 JSON 模拟提取失败（LLM 返回非 JSON）——run 仍正常返回
    const result = await runner.run({ prompt: 'x', sessionId: 's1', logFile, llm, decision, autoExtract: { store } })
    expect(result.reply).toBe('ok')
    expect(store.state.facts.size).toBe(0) // 提取失败无写入
    await decision.fiber.dispose()
  })
})
