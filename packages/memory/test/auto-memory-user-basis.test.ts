/**
 * 「用户依据」闸（`无用户依据`）：自动提取**不许把助手自己的话记成记忆**。
 *
 * 为什么要它：真实日志里长出过这样一条——`release-verification-caveat`，`source:auto`，
 * `origin:{kind:'session', seq:7}`，正文是模型自己那句「发布前要再验一次」的总结。下一轮
 * 自动召回把它注入回去，模型于是把它当既有事实复述，再被抽一次。**自我强化回路**。
 *
 * 判据分两层：纯函数看拆词元重合（口径与召回打分同一份）；端到端看「提取器即使抽了，
 * 也进不了 store，且 `memory/extract` 里留得下拒绝理由」——只测纯函数会漏掉接线。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner, LlmClient, type EventLog } from '@daluo/core/internal'
import { 无用户依据 } from '../src/auto-memory.ts'
import { autoExtractBoundary } from '../src/boundary.ts'
import { MemoryLog } from '../src/memory.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('无用户依据（纯函数）', () => {
  it('用户说过的话里有词元重合 ⇒ 有依据（正常记忆照常过）', () => {
    expect(无用户依据('依赖一律用 pnpm 装', '以后装依赖都走 pnpm')).toBe(false)
  })

  it('★ 只在助手嘴里出现过的内容 ⇒ 无依据', () => {
    expect(无用户依据('发布前要再验一次，避免回滚', '这个功能做完了吗')).toBe(true)
  })

  it('用户一句实质的话都没有 ⇒ 什么都算无依据（「继续」之后抽出来的都不是他的记忆）', () => {
    expect(无用户依据('一律用 pnpm', '继续')).toBe(true)
    expect(无用户依据('一律用 pnpm', '')).toBe(true)
  })

  it('英文词元也认（大小写不敏感）', () => {
    expect(无用户依据('用 PNPM 装依赖', 'we should use pnpm here')).toBe(false)
  })

  it('虚词不把闸混过去（拆词元不产单字，所以「的/了」不算重合）', () => {
    expect(无用户依据('这件事的结论了', '继续')).toBe(true)
  })
})

/** 造一个假 LLM：第一次是主循环，第二次是提取。 */
function 假Llm(提取输出: string): LlmClient {
  let n = 0
  const fetchMock = vi.fn(async () => {
    const content = n === 0 ? '好的，我记一下。' : 提取输出
    n += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('端到端：无依据的候选进不了 store，也留得下理由', () => {
  it('★ 只由助手的话支撑的候选：不写库，但 memory/extract 的 rejected 里有它', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-user-basis-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    // 用户只问了个无关问题；提取器却把助手自己的总结抽成「记忆」。
    const llm = 假Llm(JSON.stringify([{
      key: 'release-verification-caveat',
      content: '发布前要再验一次，避免回滚',
      memoryType: 'project', confidence: 0.82, action: 'admit', transferableTo: ['同类发布流程'],
    }]))
    const decision = new Context()
    let log: EventLog | undefined
    try {
      await new AgentRunner().run({
        prompt: '记住我上次问的问题：这个功能做完了吗？', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
        onSessionLog: (l) => { log = l },
        autoExtract: autoExtractBoundary({ store }),
      })
    } finally {
      await decision.fiber.dispose()
    }

    expect([...store.state.facts.keys()], '★ 助手自己的话不许变成记忆').not.toContain('release-verification-caveat')
    const 提取事件 = log!.snapshot().filter((e) => e.type === 'memory/extract').at(-1) as
      | { rejected?: { key: string; reason: string }[] }
      | undefined
    expect(提取事件, '提取真发生过（否则下面两条是空判据）').toBeDefined()
    expect(提取事件?.rejected?.map((r) => r.key), '拒绝要留痕').toContain('release-verification-caveat')
    expect(提取事件?.rejected?.find((r) => r.key === 'release-verification-caveat')?.reason, '理由要说清「用户没说过」')
      .toContain('用户没说过')
  })

  it('有用户依据的候选照常写入（闸不能把正常路径一起关掉）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-user-basis-ok-'))
    dirs.push(dir)
    const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
    const llm = 假Llm(JSON.stringify([{
      key: '安装依赖走-pnpm',
      content: '装依赖一律用 pnpm，不要用 npm',
      memoryType: 'project', confidence: 0.8, action: 'admit', transferableTo: ['同类 Node 项目'],
      // `P0-7`：结构字段（quote 逐字来自用户原话）
      condition: '安装依赖时',
      evidence: [{ id: 'u1', quote: '以后装依赖都走 pnpm' }],
    }]))
    const decision = new Context()
    try {
      await new AgentRunner().run({
        prompt: '记住：以后装依赖都走 pnpm', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
        autoExtract: autoExtractBoundary({ store }),
      })
    } finally {
      await decision.fiber.dispose()
    }
    expect([...store.state.facts.keys()]).toContain('安装依赖走-pnpm')
  })
})
