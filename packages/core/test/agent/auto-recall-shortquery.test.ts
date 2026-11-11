/**
 * 短句轮次的自动召回（评审 P1「自动召回的 query 只取最后一条 user 消息」）。
 *
 * 这条判据只能在**真跑一轮**上量：旧实现的问题不是函数算错，而是它在多轮会话里拿到的 query
 * 根本不含关键词（「继续」），于是 recallRanked 返回空 —— 单测纯函数只能证明「拼对了」，
 * 证明不了「拼对之后确实召回得到」。所以这里续跑同一个 logFile，看第二轮请求里有没有记忆块。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { SkillRegistry } from '../../src/skill/registry.ts'
import { MemoryLog, USER_ORIGIN } from '@daluo/memory'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(): { llm: LlmClient; requests: () => { role: string; content: unknown }[][] } {
  const 请求: { role: string; content: unknown }[][] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }
    请求.push(body.messages)
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), requests: () => 请求 }
}

describe('短句轮次的自动召回（query 回溯）', () => {
  it('★ 第二轮只说「继续」⇒ 仍能召回上一轮提到的测试命令（旧实现这里是空的）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-short-query-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    // 记忆内容是**上一轮话题**的约定：与「继续」二字毫无字面重合
    await store.remember({ key: 'test-cmd', content: '运行测试：npm run check（不要用 npm test）', origin: USER_ORIGIN })
    const { llm, requests } = mockLlm()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()

    const 第一轮 = new Context()
    const 第一轮记忆 = { injected: new Set<string>(), used: 0 }
    await runner.run({
      prompt: '这个仓库的测试怎么跑？我在提交前想跑一遍全量',
      sessionId: 's1', logFile, llm, decision: 第一轮,
      autoRecall: { store, limit: 5, session: 第一轮记忆 },
    })
    const 第二轮 = new Context()
    // 第二轮用一份**新的**注入账：`used/injected` 只统计这一轮注入了什么。
    // （不能拿「第二次请求的 messages 里有没有 test-cmd」当判据——第一轮注入的块作为
    //  `context/injected` 事件留在日志里，会随历史一起投影进第二次请求，那断言恒真 = 假绿。
    //  这一条是本文件第一版真撞上的坑。）
    const 第二轮记忆 = { injected: new Set<string>(), used: 0 }
    await runner.run({
      prompt: '继续',
      sessionId: 's1', logFile, llm, decision: 第二轮,
      autoRecall: { store, limit: 5, session: 第二轮记忆 },
    })

    const 全部 = requests()
    expect(全部.length, '两轮各一次请求').toBe(2)
    expect(第一轮记忆.injected.has('test-cmd'), '第一轮自己就该召回（完整提问）').toBe(true)
    expect(第二轮记忆.used, '★ 第二轮只说了「继续」，回溯上文之后仍召回得到').toBe(1)
    expect([...第二轮记忆.injected]).toEqual(['test-cmd'])

    await 第一轮.fiber.dispose()
    await 第二轮.fiber.dispose()
  })

  /**
   * 动态上下文块**不是**「人说的话」（2026-11-11 真跑实测的缺陷，见 `auto-recall-query.ts` 的文件头）。
   *
   * 判据必须有分辨力：技能描述里的词能命中记忆，而用户提问**一个字都不沾**。
   * 旧实现（query 取 wire 形态的末条 user = 上下文块）在这里会注入 `release-checklist`；
   * 修好之后 query 是提问，注入必须为 0。
   */
  it('★ 上下文块（日期/技能清单/工作区）不许冒充用户提问去召回', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-ctx-query-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({
      key: 'release-checklist',
      content: '每次提交前，维护者要看一遍三件事：测试是否新增、文档是否更新、变更是否写进 NOTES-release.md',
      origin: USER_ORIGIN,
    })
    // 技能清单里**故意**留下能撞上这条记忆的词（真跑里这是 product 技能目录的常态）
    const skills = new SkillRegistry({ warn: () => {} })
    skills.registerProvider({
      name: 'test',
      list: async () => [{
        name: 'release-helper',
        description: '跑测试、更新文档、检查变更清单', // 「测试」「文档」都能撞上记忆正文
        provider: 'test',
        source: 'test',
      }],
      get: async () => {
        throw new Error('本判据不加载正文')
      },
    })
    const { llm } = mockLlm()
    const logFile = join(dir, 's.jsonl')
    const runner = new AgentRunner()
    const 提问 = '读一下 scratch/queue.txt，然后告诉我这批活儿交给团队合并之前还漏哪一环。'

    const 轮s = [1, 2].map(() => new Context())
    const 账s = [1, 2].map(() => ({ injected: new Set<string>(), used: 0 }))
    for (const i of [0, 1] as const) {
      await runner.run({
        // 第二轮**必须用短句**：短句才会向前回溯（`短句上限`=12），而回溯正是
        // 「上下文块被当成用户句」显形的路径 —— 长句时末条 user 就是提问本身，两种实现无法区分。
        prompt: i === 0 ? 提问 : '继续',
        sessionId: 's1', logFile, llm, decision: 轮s[i]!,
        env: { cwd: dir },
        skills,
        autoRecall: { store, limit: 5, session: 账s[i]! },
      })
    }

    expect(账s[0]!.injected.size, '第一轮：提问与记忆零词面重叠 ⇒ 不注入').toBe(0)
    expect([...账s[1]!.injected], '★ 第二轮：上下文块里的「测试/文档」不许把记忆召回来').toEqual([])
    expect(账s[1]!.used).toBe(0)

    for (const 轮 of 轮s) await 轮.fiber.dispose()
  })
})
