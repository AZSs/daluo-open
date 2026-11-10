import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '@daluo/core/internal'
import { forgetTool, rememberTool, recallTool } from '../src/tools.ts'
import { LlmClient, type LlmToolCall } from '@daluo/core/internal'
import { MemoryLog, USER_ORIGIN } from '../src/memory.ts'
import { EventLog } from '@daluo/core/internal'

/** 记忆工具 + 跨会话复用（spec/a4-memory.md）：会话 A remember → 会话 B（新 logFile 同 memory.jsonl）recall 复用。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-memtool-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应序列的 mock LLM（首个请求 system 含记忆指引段——顺带断言）。 */
function sequencedLlm(
  responses: { content?: string | null; toolCalls?: LlmToolCall[] }[],
  opts: { memoryPrompt?: boolean } = {},
): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
  let callCount = 0
  const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
    if (opts.memoryPrompt && init && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as { messages: { role: string; content: string }[] }
      const system = body.messages.find((m) => m.role === 'system')?.content ?? ''
      expect(system).toContain('remember/recall') // 记忆行为指引已拼接
    }
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { reasoning_content: '测试工具调用思考' } : {}),
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

describe('remember/recall 工具（工厂注入 MemoryLog 单例）', () => {
  it('remember 写入项目记忆 + recall 检索到', async () => {
    const dir = await tempDir()
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))

    const remember = rememberTool({ projects: store })
    const recall = recallTool({ projects: store })

    const w = await remember.run({ key: 'test-cmd', content: 'npm test' })
    expect(w).toEqual({ kind: 'success', output: expect.stringContaining('test-cmd') })

    const r = await recall.run({ query: 'test' })
    // 刚写的条目 ⇒ 年龄是「今天」（`G4-53`：检索输出必须带年龄，模型不擅长日期算术）
    expect(r).toEqual({ kind: 'success', output: '- test-cmd: npm test（今天记录）' })
    // 真的落进 store（不是假成功）
    expect(store.state.facts.get('test-cmd')?.content).toBe('npm test')
  })

  it('remember 空 content → error result（不落盘）', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    const out = await rememberTool({ projects: store }).run({ key: 'k', content: '' })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('缺 key/content')
  })

  /**
   * 年龄（`G4-53`）：模型**不擅长日期算术**——给 `validFrom: 2026-09-24` 它得先减今天才知道这条旧了；
   * 给 `（47 天前记录）` 它能直接比大小。用 `validFrom` 造年龄而不是等 47 天（同一口径也证明
   * 语义时间优先于 `ts`：这条的 `ts` 是**现在**，年龄却是 47 天）。
   */
  it('★ 检索输出带年龄（语义时间优先于落盘时刻）', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await store.remember({
      key: 'old-cmd', content: '这个项目的测试用 npm run check', origin: USER_ORIGIN,
      validFrom: Date.now() - 47 * 86_400_000,
    })
    const out = await recallTool({ projects: store }).run({ query: '测试' })
    expect(String(out.kind === 'success' ? out.output : '')).toContain('（47 天前记录）')
  })

  it('recall 无匹配 → 无相关记忆', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    const out = await recallTool({ projects: store }).run({ query: '不存在的词' })
    expect(out).toEqual({ kind: 'success', output: '无相关记忆' })
  })
})

describe('scope 分层（spec/a4-memory.md Phase 2）', () => {
  it('scope=global → 写入 global MemoryLog，与 project 隔离', async () => {
    const dir = await tempDir()
    const projectStore = await MemoryLog.restore(join(dir, 'project.jsonl'))
    const globalStore = await MemoryLog.restore(join(dir, 'global.jsonl'))
    const stores = { projects: projectStore, global: globalStore }

    const remember = rememberTool(stores)
    await remember.run({ key: 'g-rule', content: '全局规则', scope: 'global' })
    await remember.run({ key: 'p-rule', content: '项目规则' }) // 缺省 projects

    expect(globalStore.state.facts.get('g-rule')?.content).toBe('全局规则')
    expect(projectStore.state.facts.get('g-rule')).toBeUndefined() // 隔离
    expect(projectStore.state.facts.get('p-rule')?.content).toBe('项目规则')
    expect(globalStore.state.facts.get('p-rule')).toBeUndefined() // 隔离

    const recall = recallTool(stores)
    const rg = await recall.run({ query: '规则', scope: 'global' })
    expect(String(rg.kind === 'success' ? rg.output : '')).toContain('g-rule')
    expect(String(rg.kind === 'success' ? rg.output : '')).not.toContain('p-rule')
    const rp = await recall.run({ query: '规则' }) // 缺省 projects
    expect(String(rp.kind === 'success' ? rp.output : '')).toContain('p-rule')
    expect(String(rp.kind === 'success' ? rp.output : '')).not.toContain('g-rule')
  })

  it('scope=global 但未装配 global → error（fail loud）', async () => {
    const dir = await tempDir()
    const projectStore = await MemoryLog.restore(join(dir, 'project.jsonl'))
    const remember = rememberTool({ projects: projectStore }) // 无 global
    const out = await remember.run({ key: 'k', content: 'c', scope: 'global' })
    expect(out.kind).toBe('error')
  })
})

describe('跨会话 E2E（mock LLM）', () => {
  it('会话 A remember 约定 → 会话 B（新 logFile，同 memory.jsonl）recall 引用——跨会话真实复用', async () => {
    const dir = await tempDir()
    const memoryFile = join(dir, 'memory.jsonl')
    const storeA = await MemoryLog.restore(memoryFile)

    // 会话 A：mock 让 agent 调 remember(test-cmd, npm test) 后结束
    const aLog = join(dir, 'session-a.jsonl')
    const aLlm = sequencedLlm([
      { toolCalls: [{ id: 'call_rem', type: 'function' as const, name: 'remember', arguments: JSON.stringify({ key: 'test-cmd', content: 'npm test' }) }] },
      { content: '已记住测试命令' },
    ])
    const decisionA = new Context()
    const runner = new AgentRunner()
    await runner.run({
      prompt: '记住：本项目测试用 npm test', sessionId: 'a', logFile: aLog,
      llm: aLlm.llm, decision: decisionA,
      tools: [rememberTool({ projects: storeA })],
    })
    await decisionA.fiber.dispose()

    // 会话 B：新 logFile + 新 MemoryLog.restore（模拟进程重启后新会话），mock 让 agent 调 recall('test') 后引用
    const bLog = join(dir, 'session-b.jsonl')
    const bStore = await MemoryLog.restore(memoryFile) // 同一 memory 文件——会话 A 写入可见
    expect(bStore.state.facts.get('test-cmd')?.content).toBe('npm test') // 先证明持久层跨会话

    const bLlm = sequencedLlm(
      [
        { toolCalls: [{ id: 'call_rec', type: 'function' as const, name: 'recall', arguments: JSON.stringify({ query: 'test' }) }] },
        { content: '测试命令是 npm test（来自项目记忆）' },
      ],
      { memoryPrompt: true }, // 断言会话 B 首请求 system 含记忆指引
    )
    const decisionB = new Context()
    const resultB = await new AgentRunner().run({
      prompt: '本项目测试怎么跑？先查项目记忆', sessionId: 'b', logFile: bLog,
      llm: bLlm.llm, decision: decisionB,
      tools: [rememberTool({ projects: bStore }), recallTool({ projects: bStore })],
    })
    await decisionB.fiber.dispose()

    expect(resultB.reply).toContain('npm test')
    // 决定性断言：会话 B 的 recall 工具真实读到了会话 A 写入的约定（tool/result 落 B 会话 log）
    const bEvents = (await EventLog.restore(bLog)).snapshot()
    const recallResult = bEvents.find((e) => e.type === 'tool/result')
    expect(recallResult?.type === 'tool/result' ? recallResult.output : null).toBe('- test-cmd: npm test（今天记录）')
  })
})

describe('recall 预算滤噪（回炉5 演进）', () => {
  it('命中超上限 → 只回前 MAX_RECALL_HITS + 另有 N 条提示；超长单条截断', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-recallcap-'))
    try {
      const file = join(dir, 'm.jsonl')
      const store = await MemoryLog.restore(file)
      for (let i = 0; i < 12; i++) await store.remember({ key: `note-${i}`, content: 'xxx'.repeat(300), origin: USER_ORIGIN }) // 全 content 命中 query 'xxx'
      const tool = recallTool({ projects: store })
      const out = await tool.run({ query: 'xxx' })
      expect(out.kind).toBe('success')
      const text = String(out.kind === 'success' ? out.output : '')
      const lines = text.split('\n').filter((l) => l.startsWith('- note-'))
      expect(lines.length).toBe(8) // MAX_RECALL_HITS
      expect(text).toContain('另有 4 条未显示')
      expect(text).toContain('（截断）') // 单条超长截断
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('scope 声明按实际装配（spec/a4-memory.md；对齐 ask_user_question「无通道=模型不可见」原则）', () => {
  it('只装 projects → scope enum 不含 global（模型看不到不可用选项）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-scope-'))
    dirs.push(dir)
    const projects = await MemoryLog.restore(join(dir, 'memory.jsonl'))

    for (const tool of [rememberTool({ projects }), recallTool({ projects })]) {
      const scope = (tool.parameters.properties as Record<string, { enum?: string[] }>).scope
      expect(scope?.enum).toEqual(['projects'])
      expect(JSON.stringify(tool.parameters)).not.toContain('global')
    }
  })

  it('装了 global → scope enum 含 global', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-scope2-'))
    dirs.push(dir)
    const projects = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const global = await MemoryLog.restore(join(dir, 'global.jsonl'))

    for (const tool of [rememberTool({ projects, global }), recallTool({ projects, global })]) {
      const scope = (tool.parameters.properties as Record<string, { enum?: string[] }>).scope
      expect(scope?.enum).toEqual(['projects', 'global'])
    }
  })

  it('无 global 时 description 不宣传 global（声明与能力一致）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-scope3-'))
    dirs.push(dir)
    const projects = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const scope = (rememberTool({ projects }).parameters.properties as Record<string, { description?: string }>).scope
    expect(scope?.description).not.toContain('global')
  })
})

// ---------------------------------------------------------------------------
// forget 工具 + recall 的 includeHistory（P0-7）——失效语义此前**只有读侧、没有写入口**，
// 故把「记忆一定能失效」补成模型可用的动作；并让「失效 ≠ 删除」在**模型可见处**成立
// （includeHistory 时逐条标出失效原因，不靠模型自己记得哪条废了）。
// ---------------------------------------------------------------------------

describe('forget 工具 + recall includeHistory', () => {
  it('forget → 默认 recall 不返回；includeHistory=true 仍返回且**标出失效原因**', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    const remember = rememberTool({ projects: store })
    const recall = recallTool({ projects: store })
    const forget = forgetTool({ projects: store })

    await remember.run({ key: 'test-cmd', content: 'npm test' })
    const f = await forget.run({ key: 'test-cmd', reason: 'forgotten' })
    expect(f.kind).toBe('success')
    expect(String(f.kind === 'success' ? f.output : '')).toContain('test-cmd')
    expect(String(f.kind === 'success' ? f.output : '')).toContain('forgotten')

    const def = await recall.run({ query: 'test' })
    expect(def).toEqual({ kind: 'success', output: '无相关记忆' }) // 默认只返回 current

    const hist = await recall.run({ query: 'test', includeHistory: true })
    const text = String(hist.kind === 'success' ? hist.output : '')
    expect(text).toContain('test-cmd')
    expect(text).toContain('已失效')
    expect(text).toContain('forgotten')
  })

  it('forget 未知 key → error result（工具层不抛；模型看错自己决定）', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    const out = await forgetTool({ projects: store }).run({ key: 'nope' })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('找不到记忆')
  })

  /**
   * `G4-37` 的工具面：悬空取代目标**不是抛给内核**，而是变成一条 error result **回灌给模型**，
   * 并且带上可执行的下一步（先写新条目再封口）——否则模型只会看到「失败了」，然后重试同一步。
   */
  it('★ 悬空 supersededBy ⇒ error result 回灌，且给出「先写新条目再封口」的下一步', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await rememberTool({ projects: store }).run({ key: 'old', content: 'npm test' })
    const out = await forgetTool({ projects: store }).run({ key: 'old', reason: 'forgotten', supersededBy: 'new' })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') {
      expect(out.message).toContain('取代目标')
      expect(out.message).toContain('先把新条目写进来')
    }
    // 工具面拒了之后**状态没变**：旧条目仍可召回
    const 召回 = await recallTool({ projects: store }).run({ query: 'npm' })
    expect(String(召回.kind === 'success' ? 召回.output : '')).toContain('old')
  })

  it('forget 缺 key → error result', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    const out = await forgetTool({ projects: store }).run({})
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('缺 key')
  })

  it('scope=global 未装配 → error（与 remember/recall 同一 fail-loud 口径）', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    const out = await forgetTool({ projects: store }).run({ key: 'k', scope: 'global' })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('global 记忆未装配')
  })

  it('supersededBy：新约定取代旧约定 → 默认只剩新的，历史里两条都在', async () => {
    const store = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    const remember = rememberTool({ projects: store })
    const recall = recallTool({ projects: store })
    await remember.run({ key: 'test-cmd', content: 'npm test' })
    await remember.run({ key: 'test-cmd-2', content: 'npm run test:all' })
    await forgetTool({ projects: store }).run({ key: 'test-cmd', supersededBy: 'test-cmd-2' })

    const def = await recall.run({ query: 'test-cmd' })
    expect(String(def.kind === 'success' ? def.output : '')).toContain('test-cmd-2')
    expect(String(def.kind === 'success' ? def.output : '')).not.toContain('test-cmd:')

    const hist = await recall.run({ query: 'test-cmd', includeHistory: true })
    const text = String(hist.kind === 'success' ? hist.output : '')
    expect(text).toContain('test-cmd:')
    expect(text).toContain('被 test-cmd-2 取代')
  })
})

describe('出处随调用注入（G4-19 自审修正：不再是进程级单例）', () => {
  it('★ 注入 provenance ⇒ origin = 会话 + **该次调用所在事件的 seq**；没有注入 ⇒ external', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-prov-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'm.jsonl'))
    const tool = rememberTool({ projects: store })

    await tool.run({ key: 'k1', content: 'c1', provenance: { sessionId: 's9', seq: 42 } })
    expect(store.state.facts.get('k1')?.origin).toEqual({ kind: 'session', sessionId: 's9', seq: 42 })

    await tool.run({ key: 'k2', content: 'c2' })
    expect(store.state.facts.get('k2')?.origin, '无会话入口（MCP 等）⇒ **external**（不冒充「用户当面要求」）').toEqual({ kind: 'external' })
  })

  it('★ 并发两次调用各自的出处**互不串号**（进程级单例时代的缺陷：后者会覆盖前者）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-prov2-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'm.jsonl'))
    const tool = rememberTool({ projects: store })
    await Promise.all([
      tool.run({ key: 'a', content: 'A', provenance: { sessionId: 's1', seq: 1 } }),
      tool.run({ key: 'b', content: 'B', provenance: { sessionId: 's2', seq: 2 } }),
    ])
    expect(store.state.facts.get('a')?.origin).toEqual({ kind: 'session', sessionId: 's1', seq: 1 })
    expect(store.state.facts.get('b')?.origin).toEqual({ kind: 'session', sessionId: 's2', seq: 2 })
  })
})

describe('★ 端到端：dispatch 真把「这次调用」的出处注进去（G4-19 自审修正）', () => {
  it('模型调 remember ⇒ 落盘的 origin.seq == 承载该 tool-call 的事件 seq', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-prov-e2e-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'm.jsonl'))
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    let call = 0
    const fetchMock = vi.fn(async () => {
      call += 1
      const body = call === 1
        ? { choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'remember', arguments: JSON.stringify({ key: 'e2e', content: '端到端' }) } }] } }] }
        : { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    await new AgentRunner().run({
      prompt: '记一下', sessionId: 's-e2e', logFile, llm, decision,
      tools: [rememberTool({ projects: store })],
    })

    const log = await EventLog.restore(logFile)
    const 调用事件 = log.snapshot().find((e) => e.type === 'message/assistant' && e.content.some((p) => p.type === 'tool-call' && p.toolCallId === 'c1'))
    expect(调用事件, '要有那条 tool-call 事件').toBeDefined()
    expect(store.state.facts.get('e2e')?.origin, 'seq 必须是**这次调用**那条事件的 seq（不是 run 开头算一次的数）')
      .toEqual({ kind: 'session', sessionId: 's-e2e', seq: 调用事件!.seq })
    await decision.fiber.dispose()
  }, 20_000)
})
