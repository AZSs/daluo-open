/**
 * 记忆的**年龄**（`G4-53`）：注入文本与检索输出都要说清「这条是多久以前的」。
 *
 * 为什么必须有：召回打分是 `命中分 × confidence`，`ts`/`validFrom` **完全不参与**；注入又只给
 * `key: content`。于是「2026-09 的约定」和「上周的约定」在模型眼里一样新——而这两条冲突时该信谁，
 * 恰恰是长期记忆最容易骗人的地方。claudecode 的 memdir 同样把 mtime 翻成 `47 days ago`，
 * 理由一致：**模型不擅长日期算术**，给绝对日期它得先减今天。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { 语义时间, formatMemoryAge, 记忆年龄后缀 } from '../../src/session/memory-facts.ts'
import { MemoryLog, USER_ORIGIN } from '@daluo/memory'

const 一天 = 86_400_000
const 现在 = Date.parse('2026-11-10T12:00:00.000Z')

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('formatMemoryAge（纯函数，固定 now 消除时间依赖）', () => {
  it('今天 / 昨天 / 天数边界', () => {
    expect(formatMemoryAge(现在, 现在)).toBe('今天')
    expect(formatMemoryAge(现在 - 一天, 现在)).toBe('昨天')
    expect(formatMemoryAge(现在 - 47 * 一天, 现在)).toBe('47 天前')
    // 边界：59 天还是天，60 天换月（不是 off-by-one）
    expect(formatMemoryAge(现在 - 59 * 一天, 现在)).toBe('59 天前')
    expect(formatMemoryAge(现在 - 60 * 一天, 现在)).toBe('2 个月前')
  })

  it('月 / 年', () => {
    expect(formatMemoryAge(现在 - 200 * 一天, 现在)).toBe('6 个月前')
    expect(formatMemoryAge(现在 - 400 * 一天, 现在)).toBe('1 年前')
  })

  it('未来时间（时钟漂移/回填写错）不报负数；NaN 不显示', () => {
    expect(formatMemoryAge(现在 + 5 * 一天, 现在)).toBe('今天')
    expect(formatMemoryAge(Number.NaN, 现在)).toBeUndefined()
  })
})

describe('语义时间与年龄后缀', () => {
  it('★ 语义时间优先于落盘时刻（回填场景：ts 是现在、事实是三个月前的）', () => {
    const 事实 = { ts: new Date(现在).toISOString(), validFrom: 现在 - 90 * 一天 }
    expect(语义时间(事实)).toBe(现在 - 90 * 一天)
    expect(记忆年龄后缀(事实, 现在)).toBe('（3 个月前记录）')
  })

  it('缺时间字段 → 不显示年龄（不编造）', () => {
    expect(记忆年龄后缀({}, 现在)).toBe('')
    expect(记忆年龄后缀({ ts: '不是时间' }, 现在)).toBe('')
  })
})

describe('注入块里的年龄（真跑一轮）', () => {
  it('★ 自动召回的记忆在模型看到的块里带年龄', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-age-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    // `ts` 是现在（刚写），但这条**事实**是 47 天前的 ⇒ 注入文本要报 47 天，不是「今天」。
    await store.remember({
      key: '测试命令', content: '这个项目的测试用 npm run check', origin: USER_ORIGIN,
      validFrom: Date.now() - 47 * 一天,
    })

    const 请求: { role: string; content: unknown }[][] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      请求.push((JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }).messages)
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const decision = new Context()

    await new AgentRunner().run({
      prompt: '这个项目的测试命令是什么？', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      autoRecall: { store, limit: 5, session: { injected: new Set<string>(), used: 0 } },
    })

    const 块 = 请求.at(-1)!
      .filter((m) => m.role === 'user' && String(m.content).includes('[context:memory]'))
      .map((m) => String(m.content))
      .join('\n')
    expect(块.length, '有记忆条').toBeGreaterThan(0)
    expect(块, '★ 年龄要在模型可见处').toContain('（47 天前记录）')

    await decision.fiber.dispose()
  })
})
