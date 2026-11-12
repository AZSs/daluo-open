/**
 * 记忆**索引**真的进了请求（`kind=memory-index` 的接线判据）。
 *
 * 要证的是**索引补上了词法召回的盲区**，不是「块出现了」这么弱：
 * 构造一条与提问毫无词汇重合的记忆——它**不该**出现在 `[context:memory]`（词法命中不到），
 * 但**必须**出现在 `[context:memory-index]`（模型得知道库里有这条，才可能去调回忆工具）。
 * 只断言「块存在」的话，把索引内容渲染成空串或者直接把 memory 块复制一份都能绿。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { MemoryLog, USER_ORIGIN } from '@daluo/memory'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 一条 user 消息里可以并排多个 `[context:kind]` 块，按标记切开取指定 kind 的正文。 */
function 取块(内容: string, kind: string): string {
  const 段 = 内容.split(/\[context:([a-z-]+)\]\n/)
  const 出: string[] = []
  for (let i = 1; i + 1 < 段.length; i += 2) {
    if (段[i] === kind) 出.push(段[i + 1]!)
  }
  return 出.join('\n')
}

async function 跑一轮(store: MemoryLog | undefined, 授权?: (s: 'projects' | 'global') => { allowed: boolean }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-index-inject-'))
  dirs.push(dir)
  const 请求: string[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const msgs = (JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }).messages
    请求.push(msgs.map((m) => String(m.content)).join('\n'))
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  const decision = new Context()
  try {
    await new AgentRunner().run({
      prompt: '这个项目的测试命令是什么？', sessionId: 's1', logFile: join(dir, 's.jsonl'),
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), decision,
      ...(store
        ? {
            autoRecall: {
              store, limit: 5, session: { injected: new Set<string>(), used: 0 },
              ...(授权 ? { authorization: 授权 } : {}),
            },
          }
        : {}),
    })
  } finally {
    await decision.fiber.dispose()
  }
  return 请求.at(-1) ?? ''
}

describe('记忆索引的注入接线', () => {
  it('★ 词法命中不到的长尾条目只出现在索引里（这正是加索引的理由）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-index-store-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    // 与提问毫无词汇重合（换个词就零命中 = 词法召回的天然盲区）。
    // 正文刻意避开 query 的任何一个中文 bigram——`令是` 这种跨词双字也算命中，踩过。
    await store.remember({ key: '青苔七号部署暗号', content: '苔痕上阶绿，草色入帘青', origin: USER_ORIGIN })
    // 与提问直接相关（应当走 autoRecall 的正文注入）
    await store.remember({ key: '测试命令', content: '测试一律跑 npm run check', origin: USER_ORIGIN })

    const 全 = await 跑一轮(store)
    const 正文块 = 取块(全, 'memory')
    const 索引块 = 取块(全, 'memory-index')

    expect(正文块, '相关条目走正文注入').toContain('npm run check')
    expect(正文块, '★ 目录外的东西不该混进正文块').not.toContain('青苔七号部署暗号')
    expect(索引块, '★ 长尾条目必须在索引里——不然模型永远不知道它存在').toContain('青苔七号部署暗号')
    expect(索引块, '索引是目录，别把正文也塞进来（预算）').not.toContain('苔痕上阶绿')
    expect(索引块, '总数口径').toContain('共 2 条')
  })

  it('空库不推空块（context 块每条都是要花 token 的）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-index-empty-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const 全 = await 跑一轮(store)
    expect(全).not.toContain('[context:memory-index]')
  })

  it('★ 撤销 projects 授权后索引也不读（工具面停了、注入面不能照旧）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-index-auth-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    await store.remember({ key: '青苔七号部署暗号', content: '苔痕上阶绿，草色入帘青', origin: USER_ORIGIN })
    const 全 = await 跑一轮(store, () => ({ allowed: false }))
    expect(全).not.toContain('[context:memory-index]')
    expect(全).not.toContain('青苔七号部署暗号')
  })
})
