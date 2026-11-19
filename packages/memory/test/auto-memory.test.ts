import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { extractMemories } from '../src/auto-memory.ts'
import { autoExtractBoundary } from '../src/boundary.ts'
import { AgentRunner } from '@daluo/core/internal'
import { LlmClient } from '@daluo/core/internal'
import { MemoryLog, USER_ORIGIN } from '../src/memory.ts'
import { EventLog } from '@daluo/core/internal'

/** 自动记忆提取（spec/a4-memory.md Phase 4/5）：turn-end LLM 提取四类，写入 store。 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** `P0-7` 缺省结构：候选必须带 condition + 逐字证据引用（证据包第一项是第一条用户消息 `u1`）。 */
function 带据<T extends Record<string, unknown>>(项: T, quote: string): T & { condition: string; evidence: { id: string; quote: string }[] } {
  return { ...项, condition: '同类任务时', evidence: [{ id: 'u1', quote }] }
}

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
    const 首条 = 带据({ key: 'test-cmd', content: 'npm test', memoryType: 'project', confidence: 0.9, action: 'admit' }, 'npm test')
    const 次条 = 带据({ key: 'user-bg', content: '用户是数据科学家', memoryType: 'user', confidence: 0.8, action: 'admit' }, '用户是数据科学家')
    const llm = mockLlm(JSON.stringify([首条, 次条]))
    // messages 里要放进候选的**用户依据**（2026-11-12 起的「用户依据」闸：与用户发言零词汇重合的候选会被摘掉）
    const out = await extractMemories({ llm, messages: [{ role: 'user', content: '测试用 npm test，用户是数据科学家' }], existingFacts: [] })
    expect(out.memories).toEqual([首条, 次条])
  })

  /**
   * 2026-10-23：**`[]` 是三种不同事实的同一个值**（`spec/a4-memory.md` 演进「三种空结果」）——
   * 下面三条把「形状」逐条钉死。此前它们只断言 `memories` 为空，于是「模型说没什么好记」与
   * 「输出废了」在调用方眼里一模一样，写侧只能把两者都记成 `failedClosed`（真日志 17/74 的假警报）。
   */
  it('LLM 输出 [] → 返回空，形状是 `empty`（**模型的结论，不是故障**）', async () => {
    const llm = mockLlm('[]')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out.memories).toEqual([])
    expect(out.形状, '合法空数组 = 模型判无内容').toBe('empty')
  })

  it('LLM 输出非法 JSON → 返回空（静默不抛），形状是 `unusable`', async () => {
    const llm = mockLlm('not json')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out.memories).toEqual([])
    expect(out.形状, '解析不出来才是「输出用不了」').toBe('unusable')
  })

  it('★ 数组非空但**每一项都不合 schema** ⇒ 形状也是 `unusable`（不是「模型判无内容」）', async () => {
    const llm = mockLlm('[{"content":"缺 key"},{"key":"x"}]')
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out.memories, '好项照收，这里一个都没有').toEqual([])
    expect(out.形状, '给了 N 项全废 ⇒ 输出用不了；`[]` 才是「没什么好记」').toBe('unusable')
  })

  it('markdown 代码块包裹 → 仍解析；缺 key/content/非法 memoryType → 过滤', async () => {
    const 合法 = 带据({ key: 'ok', content: '合法', memoryType: 'feedback', confidence: 0.5, action: 'admit' }, '提交前跑 check')
    const llm = mockLlm('```json\n[' + JSON.stringify(合法) + ',{"content":"缺 key"},{"key":"bad-type","content":"x","memoryType":"nope"}]\n```')
    const out = await extractMemories({ llm, messages: [{ role: 'user', content: '这条合法：提交前跑 check' }], existingFacts: [] })
    expect(out.memories).toEqual([合法])
    expect(out.形状, '有 1 条能用就是 parsed，坏项不影响形态').toBe('parsed')
  })

  it('★ usage/model 与记忆绑在同一个返回值上（`P1-39` 步一：调用方无法「忘了记」）', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '[]' } }],
      usage: { prompt_tokens: 777, completion_tokens: 5 },
    }), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'extract-model' }, fetchMock)
    const out = await extractMemories({ llm, messages: [], existingFacts: [] })
    expect(out.usage, '这次旁路调用的账').toEqual({ promptTokens: 777, completionTokens: 5 })
    expect(out.model, '实际用的模型（可与主 run 不同）').toBe('extract-model')
  })

  it('provider 不回 usage ⇒ 返回里没有 usage（不写 {0,0}）', async () => {
    const out = await extractMemories({ llm: mockLlm('[]'), messages: [], existingFacts: [] })
    expect(out.usage).toBeUndefined()
  })

  /**
   * 动态上下文块（`source: 'context'`）是**系统的**，不是用户说的（2026-11-11）。
   *
   * `fold` 把 `context/injected`（日期 + 技能清单 + 工作区状态）投影成 `role: 'user'` 的消息；
   * 不过滤就会被提取器当成用户发言送进闸。判据看**真正发出去的 prompt**——那是学习看到的全部输入。
   */
  it('★ 动态上下文块不进提取输入（学的只能是用户与助手说过的话）', async () => {
    let 发出的 = ''
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { content: string }[] }
      发出的 = body.messages.map((m) => m.content).join('\n')
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '[]' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    await extractMemories({
      llm,
      messages: [
        { role: 'user', content: '记住了：这个仓库跑测试用 npm run check' },
        { role: 'user', content: '[context:date]\n当前日期：2026-11-11\n\n[context:skill]\n- demo: 跑测试、更新文档', source: 'context' },
        { role: 'assistant', content: [{ type: 'text', text: '好' }] },
      ],
      existingFacts: [],
    })
    expect(发出的).toContain('npm run check')
    expect(发出的, '日期不算用户说的话').not.toContain('当前日期')
    expect(发出的, '技能清单也不算').not.toContain('更新文档')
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
        : JSON.stringify([带据({ key: 'auto-key', content: '自动提取的记忆', memoryType: 'project', confidence: 0.7, action: 'admit', transferableTo: ['同类项目的测试命令'] }, '自动提取的记忆要留下来')])
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const runner = new AgentRunner()
    await runner.run({ prompt: '记住这个：自动提取的记忆要留下来', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })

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
            带据({ key: 'good', content: '约定：提交前跑 npm run check', memoryType: 'project', confidence: 0.8, action: 'admit', transferableTo: ['本仓所有改动'] }, '约定提交前跑 npm run check'),
            带据({ key: 'event-ish', content: '这次改了 src/a.ts', memoryType: 'project', confidence: 0.9, action: 'admit' }, '这次改了 src/a.ts'),
            { key: 'noisy', content: '闲聊', memoryType: 'user', confidence: 0.3, action: 'reject', reason: '与项目无关' },
          ])
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    // prompt 里塞进三条候选各自的依据词：2026-11-12 起「与用户发言零词汇重合」的候选会被
    // 「用户依据」闸就地摘掉（见 `auto-memory-user-basis.test.ts`），那会把这里要测的**准入闸**短路。
    await new AgentRunner().run({ prompt: '闲聊一下：约定提交前跑 npm run check，这次改了 src/a.ts', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })

    const keys = [...store.state.facts.keys()]
    expect(keys).toEqual(['good'])
    expect(store.state.facts.get('good')?.origin, '来源仍指向会话（G4-19）').toMatchObject({ kind: 'session', sessionId: 's1' })
    // `P0-7`：适用条件与证据引用**随记忆入库**（审计要能回答「凭什么记」），restore 后同态
    expect(store.state.facts.get('good')?.condition).toBe('同类任务时')
    expect(store.state.facts.get('good')?.evidence).toEqual([{ id: 'u1', quote: '约定提交前跑 npm run check' }])
    const restored = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    expect(restored.state.facts.get('good')?.evidence, '事件是真相：重放同态').toEqual([{ id: 'u1', quote: '约定提交前跑 npm run check' }])
    await decision.fiber.dispose()
  })

  // —— `P0-7`：证据结构 + 引用校验（写前机器核对，伪造 quote 进不了库）——
  it('★ 伪造 quote（不是证据原文的连续子串）⇒ 候选被摘掉，理由可回灌', async () => {
    const llm = mockLlm(JSON.stringify([带据(
      { key: 'fake', content: '以后装依赖都走 pnpm', memoryType: 'project', confidence: 0.9, action: 'admit', transferableTo: ['同类 Node 项目'] },
      '这条原文里根本没有的句子',
    )]))
    // 先过「用户依据」闸（否则测的会是另一道闸）：用户确实说过这句，但引用的 quote 是伪造的
    const out = await extractMemories({ llm, messages: [{ role: 'user', content: '以后装依赖都走 pnpm，记一下' }], existingFacts: [] })
    expect(out.memories, '引用对不上证据的候选不许进库').toEqual([])
    expect(out.dropped?.[0]?.reason, '理由要说清是哪一类引用问题').toContain('证据引用不通过：引用不是证据原文')
  })

  it('★ 缺「适用条件」⇒ 摘掉并留痕（说不清何时成立的不是知识）', async () => {
    const llm = mockLlm(JSON.stringify([{
      key: 'no-cond', content: '以后装依赖都走 pnpm', memoryType: 'project', confidence: 0.9,
      action: 'admit', transferableTo: ['同类 Node 项目'], evidence: [{ id: 'u1', quote: '以后装依赖都走 pnpm' }],
    }]))
    const out = await extractMemories({ llm, messages: [{ role: 'user', content: '以后装依赖都走 pnpm' }], existingFacts: [] })
    expect(out.memories).toEqual([])
    expect(out.dropped?.[0]?.reason).toContain('缺「适用条件」')
  })

  it('★ 用户类候选只引工具输出 ⇒ 拒（不能只靠工具输出替用户说话）', async () => {
    const llm = mockLlm(JSON.stringify([{
      key: 'user-claim', content: '用户喜欢用 pnpm 装依赖', memoryType: 'user', confidence: 0.9,
      action: 'admit', transferableTo: ['同一用户的其它项目'],
      condition: '用户的项目里', evidence: [{ id: 't1', quote: 'pnpm install 成功' }],
    }]))
    const out = await extractMemories({
      llm,
      messages: [{ role: 'user', content: '用户喜欢用 pnpm 装依赖' }],
      existingFacts: [],
      toolResults: [{ toolCallId: 'c1', toolName: 'bash', text: 'pnpm install 成功' }],
    })
    expect(out.memories).toEqual([])
    expect(out.dropped?.[0]?.reason).toContain('用户原话')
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
            带据({ key: 'good', content: '约定：提交前跑 check', memoryType: 'project', confidence: 0.8, action: 'admit', transferableTo: ['本仓所有改动'] }, '约定提交前跑 check'),
            带据({ key: 'event-ish', content: '这次改了 src/a.ts', memoryType: 'project', confidence: 0.9, action: 'admit' }, '这次改了 src/a.ts'),
            { key: 'noisy', content: '闲聊', memoryType: 'user', confidence: 0.3, action: 'reject', reason: '与项目无关' },
          ])
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    // 同上一例：prompt 要给三条候选都留下依据词，否则「用户依据」闸会先把它们摘掉、
    // 这两条断言就变成在测另一道闸（`admitted`/`rejected` 的内容都会变）。
    await new AgentRunner().run({ prompt: '闲聊一下：约定提交前跑 check，这次改了 src/a.ts', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })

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

    const result = await new AgentRunner().run({ prompt: '记住：随便说', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })

    expect(store.state.facts.size).toBe(0)
    expect(store.snapshot()).toHaveLength(0)
    expect(result.reply, '主流程不受影响').toContain('主循环回复')
    const ev = (await EventLog.restore(logFile)).snapshot().find((e) => e.type === 'memory/extract')
    expect(ev?.type === 'memory/extract' ? ev.failedClosed : undefined, '输出真用不了 ⇒ failedClosed').toBe(true)
    expect(ev?.type === 'memory/extract' ? ev.emptyResult : undefined, '它不是「模型判无内容」').toBeUndefined()
    await decision.fiber.dispose()
  })

  /**
   * 2026-10-23 真日志取证：74 次提取里 17 次（23%）背着 `failedClosed`，而拿真端点探 14 次
   * **0 次解析失败**——那 17 次是**模型合法地答了 `[]`**，被「候选为空」一把推成了「解析失败」。
   * 这条判据就是把那种假警报钉死：空数组 ⇒ `emptyResult`，**绝不**写 `failedClosed`。
   */
  it('★ 模型合法答 `[]` ⇒ 落 `emptyResult`，**不是** `failedClosed`（空结果 ≠ 故障）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-empty-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      const content = callCount === 0 ? '主循环回复' : '[]'
      callCount += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    await new AgentRunner().run({ prompt: '记住：闲聊两句', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })

    const ev = (await EventLog.restore(logFile)).snapshot().find((e) => e.type === 'memory/extract')
    expect(ev, '要有留痕').toBeDefined()
    if (ev?.type !== 'memory/extract') return
    expect(ev.emptyResult, '模型判无内容').toBe(true)
    expect(ev.failedClosed, '★ 不许把「没什么好记」记成「解析失败」').toBeUndefined()
    expect(ev.admitted).toEqual([])
    expect(store.snapshot(), '一条都不写').toHaveLength(0)
    await decision.fiber.dispose()
  }, 20_000)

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
    const runP = runner.run({ prompt: '记住：随便', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }), signal: controller.signal })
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
    const runP = runner.run({ prompt: '记住：随便', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }), signal: controller.signal })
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
    const result = await runner.run({ prompt: '记住：x', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })
    expect(result.reply).toBe('ok')
    expect(store.state.facts.size).toBe(0) // 提取失败无写入
    await decision.fiber.dispose()
  })
})

// ---------------------------------------------------------------------------
// 提取的**成本可观测**（`P1-39` 步一，2026-10-21）：`daluo usage` 只消费
// `message/assistant.usage`，而提取是旁路调用 —— 它的 token 账此前不存在于任何日志里，
// 于是唯一账单出口系统性少算它。同族的 `verify/verdict` 早就带 usage，这里是漏网的那个。
// ---------------------------------------------------------------------------

describe('提取那次 LLM 调用的账落进日志（P1-39 步一）', () => {
  /** 造一个会回 `usage` 的 LLM：第一次是主循环，之后是提取。 */
  function 带账的llm(opts: { 带usage: boolean }): { llm: LlmClient; calls: () => number } {
    let i = 0
    const fetchMock = vi.fn(async () => {
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: i === 1 ? '好' : '[]' } }],
        usage: opts.带usage
          ? { prompt_tokens: 4_321, completion_tokens: 21, prompt_tokens_details: { cached_tokens: 0 } }
          : undefined,
      }), { status: 200 })
    }) as unknown as typeof fetch
    return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm1' }, fetchMock), calls: () => i }
  }

  it('★ 提取事件带 usage + model（此前这条账完全不存在）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-extract-usage-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const { llm } = 带账的llm({ 带usage: true })
    await new AgentRunner().run({ prompt: '记住：聊点东西', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })
    const log = await EventLog.restore(logFile)
    const 提取 = log.snapshot().filter((e) => e.type === 'memory/extract') as { usage?: { promptTokens: number; completionTokens: number; cachedTokens?: number }; model?: string }[]
    expect(提取, '提取确实发生了一次').toHaveLength(1)
    expect(提取[0]!.usage, '★ 那次旁路调用的 token 账要落下来').toEqual({
      promptTokens: 4_321, completionTokens: 21, cachedTokens: 0,
    })
    expect(提取[0]!.model, '用的是哪份 llm 也要记（可以用独立的 autoExtract.llm）').toBe('m1')
    await decision.fiber.dispose()
  })

  it('★ 阴性对照：provider 不回 usage ⇒ 不写 `{0,0}`（「没拿到」≠「用了 0」）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-extract-nousage-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const { llm } = 带账的llm({ 带usage: false })
    await new AgentRunner().run({ prompt: '记住：聊点东西', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })
    const log = await EventLog.restore(logFile)
    const 提取 = log.snapshot().filter((e) => e.type === 'memory/extract') as { usage?: unknown }[]
    expect(提取).toHaveLength(1)
    expect(提取[0]!.usage, '伪造 {0,0} 会让账单看起来"这笔不要钱"').toBeUndefined()
    await decision.fiber.dispose()
  })
})

// ---------------------------------------------------------------------------
// 自动提取不得**撤销**用户亲口记的条目（`G4-52` 的第二形态）
//
// 缺陷对象：同 key 覆盖已经被 `pickMemoryWinner` 的渠道优先级拦住，但 LLM 还能换个 key、
// 再加一句 `action: 'supersede'` + `supersedesKey` 把用户的原话**封口**——正文一个字没改，
// 但它不再是 current，效果与覆盖相同。用户说过的话只能由用户自己撤回（`forget` 工具）。
//
// 变异口径：把 `boundary.ts` 里 `!是有效的人工条目(被取代)` 换回 `被取代 !== undefined`
// 的原形状 ⇒ ①必须红，②必须仍绿。
// ---------------------------------------------------------------------------

describe('自动提取不得撤销用户亲口记的条目（G4-52 第二形态）', () => {
  /** 造一个最小会话日志（提取要读 `log.state.messages`）。 */
  async function 造日志(dir: string): Promise<EventLog> {
    const log = await EventLog.create(join(dir, 's.jsonl'))
    const ts = new Date().toISOString()
    await log.append({ sessionId: 's1', seq: 1, ts, type: 'session/created' } as never)
    await log.append({ sessionId: 's1', seq: 2, ts, type: 'message/user', content: '这个项目的 API 一律用 v2，记住了' } as never)
    return log
  }

  it('★ supersede 一个「确认是人为写的」key ⇒ 不封口（用户原话仍是 current）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-supersede-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: 'api.version', content: '这个项目的 API 一律用 v2', origin: USER_ORIGIN, validFrom: Date.now() - 60_000 })
    const log = await 造日志(dir)
    const llm = mockLlm(JSON.stringify([带据({
      key: 'api.version.v1', content: '看起来这个项目用的是 v1', memoryType: 'project', confidence: 0.9,
      action: 'supersede', supersedesKey: 'api.version', transferableTo: ['同类项目的接口约定'],
    }, '一律用 v2，记住了')]))
    await autoExtractBoundary({ store }).run({ log, llm, sessionId: 's1' })

    const 原话 = store.state.facts.get('api.version')!
    expect(原话.invalidatedAt, '用户说的话不该被机器"封口"——那是换 key 版的静默覆盖').toBeUndefined()
    expect(原话.content).toBe('这个项目的 API 一律用 v2')
    expect(store.state.facts.get('api.version.v1')?.content, '新 key 照写（它没违反「不覆盖」，两条并存）').toBe('看起来这个项目用的是 v1')
  })

  it('★ 边界：机器自己早先记的条目**可以**被 supersede（这条规则不保护机器记忆）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-auto-supersede-auto-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({
      key: 'api.version', content: '机器早先记的 v1', source: 'auto',
      origin: { kind: 'session', sessionId: 's0', seq: 1 }, validFrom: Date.now() - 60_000,
    })
    const log = await 造日志(dir)
    const llm = mockLlm(JSON.stringify([带据({
      key: 'api.version.v2', content: '现在看起来是 v2', memoryType: 'project', confidence: 0.9,
      action: 'supersede', supersedesKey: 'api.version', transferableTo: ['同类项目的接口约定'],
    }, '一律用 v2，记住了')]))
    await autoExtractBoundary({ store }).run({ log, llm, sessionId: 's1' })

    expect(store.state.facts.get('api.version')?.invalidatedAt, '机器记忆之间该能正常更新').toBeDefined()
  })
})
