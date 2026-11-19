/**
 * 人格记忆隔离（`spec/a4-memory.md` 人格记忆隔离节）。
 *
 * 为什么需要：人格会话的 autoExtract 会把「助手以「小罗」persona 运行」提取成记忆，
 * 而缺省编程会话的 autoRecall 会把它注入 user turn——于是**回缺省人格时模型仍演「小罗」**
 * （2026-11-01 真实冒烟发现：`.daluo/memory.jsonl` 的 `assistant-persona-xiaoluo` 被
 * `context/injected` 注入到不带 --persona 的会话）。
 *
 * 一条判据、三处落实（`MemoryLog` / 工具层 / runner 自动召回与自动提取）：
 * - 缺省人格（personaId undefined）＝ 只读写**公共记忆**（无 persona 签名）；
 * - 人格会话 ＝ 召回公共 + 自己的；写入带自己的签名；别的人格记忆既看不到也改不动。
 * - 旧日志（没有 persona 字段）零迁移——它们全部落进「公共记忆」，对所有会话可见。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { autoExtractBoundary, MemoryLog, USER_ORIGIN, personaVisible } from '@daluo/memory'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function 假llm(contentFor: (n: number) => string): { llm: LlmClient; 请求: { role: string; content: unknown }[][] } {
  const 请求: { role: string; content: unknown }[][] = []
  let n = 0
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    请求.push((JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }).messages)
    const content = contentFor(n)
    n += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), 请求 }
}

/** 注入块：request-step 把自动召回包成 `[context:memory]` 的 user 消息。 */
function 记忆块(请求: { role: string; content: unknown }[][]): string {
  return 请求
    .flat()
    .filter((m) => m.role === 'user' && String(m.content).includes('[context:memory]'))
    .map((m) => String(m.content))
    .join('\n')
}

describe('personaVisible（一条判据）', () => {
  it('undefined filter = 不过滤（管理视图 / 旧调用零回归）', () => {
    expect(personaVisible({}, undefined)).toBe(true)
    expect(personaVisible({ persona: 'xiaoluo' }, undefined)).toBe(true)
  })

  it('缺省人格（{}）= 只看到公共记忆', () => {
    expect(personaVisible({}, {})).toBe(true)
    expect(personaVisible({ persona: 'xiaoluo' }, {})).toBe(false)
  })

  it('人格会话 = 公共 + 自己，别的人格不可见', () => {
    expect(personaVisible({}, { persona: 'xiaoluo' })).toBe(true)
    expect(personaVisible({ persona: 'xiaoluo' }, { persona: 'xiaoluo' })).toBe(true)
    expect(personaVisible({ persona: 'socrates' }, { persona: 'xiaoluo' })).toBe(false)
  })
})

describe('MemoryLog 人格归属', () => {
  it('remember 带 persona：缺省召回不命中、同人格命中、别的人格不命中', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-mem-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: '测试命令', content: '测试命令：npm test', origin: USER_ORIGIN, persona: 'xiaoluo' })

    expect(store.recallRanked('测试命令', undefined, false, {}).map((f) => f.key), '缺省会话看不到人格记忆').not.toContain('测试命令')
    expect(store.recallRanked('测试命令', undefined, false, { persona: 'xiaoluo' }).map((f) => f.key)).toContain('测试命令')
    expect(store.recallRanked('测试命令', undefined, false, { persona: 'socrates' }).map((f) => f.key), '别的人格也看不到').not.toContain('测试命令')
  })

  it('公共记忆对人格会话可见（项目约定人人可用）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-mem-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: '构建命令', content: '构建命令：npm run build', origin: USER_ORIGIN })
    expect(store.recallRanked('构建命令', undefined, false, { persona: 'xiaoluo' }).map((f) => f.key)).toContain('构建命令')
  })

  it('★ 跨人格覆盖同 key → fail loud（人格 A 不得静默改人格 B / 公共侧的记忆）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-mem-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: 'shared', content: '公共侧的定义', origin: USER_ORIGIN })
    await expect(
      store.remember({ key: 'shared', content: '人格侧改写', origin: USER_ORIGIN, persona: 'xiaoluo' }),
    ).rejects.toThrow(/人格记忆隔离/)
    expect(store.state.facts.get('shared')?.content, '公共侧原值未被改写').toBe('公共侧的定义')
  })

  it('★ 跨人格 forget → fail loud（失效权也按归属划界）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-mem-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: '人格偏好', content: '回答要简洁', origin: USER_ORIGIN, persona: 'xiaoluo' })
    await expect(
      store.forget({ key: '人格偏好', reason: 'forgotten', persona: 'socrates' }),
    ).rejects.toThrow(/人格记忆隔离/)
    expect(store.state.facts.get('人格偏好')?.invalidatedAt, '仍有效').toBeUndefined()
  })
})

describe('runner 集成：自动提取与自动召回都按人格口径', () => {
  it('personaId 的 run：autoExtract 写入的记忆带 persona 签名', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-run-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const { llm } = 假llm((n) => n === 0
      ? '主循环回复'
      : JSON.stringify([{
          key: '人格记忆', content: '人格专属：回答要简洁', memoryType: 'user', confidence: 0.8,
          action: 'admit', transferableTo: ['同一人格的后续会话'],
          condition: '同一人格的后续会话里', evidence: [{ id: 'u1', quote: '记住这条：回答要简洁' }],
        }]))
    const decision = new Context()

    await new AgentRunner().run({
      // prompt 里要有候选的依据词（2026-11-12 起「用户依据」闸会摘掉与用户发言零重合的候选）
      prompt: '记住这条：回答要简洁', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      personaId: 'xiaoluo',
      autoExtract: autoExtractBoundary({ store }),
    })

    expect(store.state.facts.get('人格记忆')?.persona).toBe('xiaoluo')
    await decision.fiber.dispose()
  })

  it('缺省 run：autoExtract 写入的记忆不带 persona（公共记忆）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-run-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const { llm } = 假llm((n) => n === 0
      ? '主循环回复'
      : JSON.stringify([{
          key: '公共记忆', content: '公共：构建用 npm run build', memoryType: 'project', confidence: 0.8,
          action: 'admit', transferableTo: ['同类项目'],
          condition: '同类项目的构建步骤里', evidence: [{ id: 'u1', quote: '构建用 npm run build' }],
        }]))
    const decision = new Context()

    await new AgentRunner().run({
      prompt: '记住构建命令：构建用 npm run build', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      autoExtract: autoExtractBoundary({ store }),
    })

    expect(store.state.facts.get('公共记忆')?.persona).toBeUndefined()
    await decision.fiber.dispose()
  })

  it('★ 缺省 run 的自动召回不注入别的人格记忆（同一 store）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-run-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: '人格偏好', content: '测试命令：人格专属 npm test', origin: USER_ORIGIN, persona: 'xiaoluo' })
    await store.remember({ key: '公共约定', content: '测试命令：公共 npm run check', origin: USER_ORIGIN })
    const { llm, 请求 } = 假llm(() => '好')
    const decision = new Context()

    await new AgentRunner().run({
      prompt: '这个项目的测试命令是什么？', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      autoRecall: { store, limit: 5, session: { injected: new Set<string>(), used: 0 } },
    })

    const 块 = 记忆块(请求)
    expect(块, '公共记忆要注入').toContain('公共约定')
    expect(块, '★ 别的人格记忆不许注入缺省会话').not.toContain('人格偏好')
    await decision.fiber.dispose()
  })

  it('人格 run 的自动召回能看到自己的记忆（也能看到公共的）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-run-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: '人格偏好', content: '测试命令：人格专属 npm test', origin: USER_ORIGIN, persona: 'xiaoluo' })
    const { llm, 请求 } = 假llm(() => '好')
    const decision = new Context()

    await new AgentRunner().run({
      prompt: '这个项目的测试命令是什么？', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      personaId: 'xiaoluo',
      autoRecall: { store, limit: 5, session: { injected: new Set<string>(), used: 0 } },
    })

    expect(记忆块(请求)).toContain('人格偏好')
    await decision.fiber.dispose()
  })
})
