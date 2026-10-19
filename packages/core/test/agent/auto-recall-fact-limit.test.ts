/**
 * 自动召回的**按条**截断（评审 P2「单条记忆正文没有硬上限」的注入侧兜底）。
 *
 * 为什么不能只靠整块的 4000 字符预算：整块是**从尾部砍**——一条写坏的超长记忆会把同块里排在它后面
 * 的那几条（往往正是需要的）整段切掉，而模型只看到「块被截断了」这个尾巴，根本不知道自己少了什么。
 * 所以两层各管一段：写入侧 2000 字硬上限（`MAX_MEMORY_CONTENT_CHARS`）挡住新写；
 * 注入侧 400 字按条截断兜住**存量日志里的超长条目**（那些改不动）。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { MAX_AUTO_RECALL_FACT_CHARS, truncateAutoRecallFact } from '../../src/agent/context-block.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { MemoryLog, USER_ORIGIN } from '../../src/memory/memory.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('truncateAutoRecallFact（纯函数）', () => {
  it('不超上限原样返回（不偷偷加尾巴）', () => {
    const 短 = '运行测试用 npm run check'
    expect(truncateAutoRecallFact(短)).toBe(短)
  })

  it(`刚好 ${MAX_AUTO_RECALL_FACT_CHARS} 字不截（边界不是 off-by-one）`, () => {
    const 正好 = '甲'.repeat(MAX_AUTO_RECALL_FACT_CHARS)
    expect(truncateAutoRecallFact(正好)).toBe(正好)
  })

  it('★ 超一个字就截，并说清「全文去哪看」——不是无声地少一截', () => {
    const 出 = truncateAutoRecallFact('乙'.repeat(MAX_AUTO_RECALL_FACT_CHARS + 1))
    expect(出.length).toBeGreaterThan(MAX_AUTO_RECALL_FACT_CHARS)
    expect(出.startsWith('乙'.repeat(MAX_AUTO_RECALL_FACT_CHARS))).toBe(true)
    expect(出).toContain('已截断')
    expect(出, '要指出去哪看全文').toContain('记忆检索')
  })
})

describe('注入块里的按条截断（真跑一轮）', () => {
  it('★ 一条超长记忆不再把同块的其它条挤掉（整块 4000 是从尾部砍，救不了排在后面的）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-fact-limit-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    // 两条都与 query（「测试」）相关：一条 1500 字的超长条目、一条短条目。
    // 顺序上短条目排在后面 —— 整块从尾部截断正是会把它砍掉的形态。
    await store.remember({ key: '长条目', content: `测试相关的长文：${'甲'.repeat(1500)}`, origin: USER_ORIGIN })
    await store.remember({ key: '短条目', content: '测试命令：npm run check', origin: USER_ORIGIN })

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
    expect(块).toContain('长条目')
    expect(块, '★ 短条目要在（旧实现里它可能被整块尾部截断吃掉）').toContain('npm run check')
    expect(块, '长条目被按条截断').toContain('已截断')
    expect(块.length, '整块远小于 4000（说明是按条截的，不是靠整块硬砍）').toBeLessThan(1500)

    await decision.fiber.dispose()
  })
})
