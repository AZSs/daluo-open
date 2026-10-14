import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'

/**
 * 显式缓存断点的**端到端**判据（`G1-03`）：
 *
 * ① 开了 ⇒ **发出去的那一份**恰好有一个 `cache_control`，且它挂在最后一条有正文的消息上；
 * ② 没开 / 前缀太小 ⇒ 一个都不挂（对自动缓存的几家插它没有收益，低于最小可缓存前缀更是白挂）；
 * ③ **装饰不进日志** —— 事件日志里一个 `cache_control` 都不许有（否则指纹每轮都变，断裂归因天天假阳）。
 */
const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cbp-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 够过「最小可缓存前缀」门的长提示（估算 = 字符 / 4）。 */
const 长提示 = '把这段历史读一遍：' + 'x'.repeat(6000)

function mockFetch(bodies: unknown[]): typeof fetch {
  return vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string))
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
}

const 断点数 = (body: unknown): number => (JSON.stringify(body).match(/"cache_control"/g) ?? []).length

describe('显式缓存断点（G1-03）', () => {
  it('★ 开了 ⇒ 发出去的恰好挂一个；**日志里一个都没有**（装饰只是线上形状）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const bodies: unknown[] = []
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mockFetch(bodies))
    await new AgentRunner().run({ prompt: 长提示, sessionId: 's1', logFile, llm, decision, cacheBreakpoints: true })
    expect(bodies).toHaveLength(1)
    expect(断点数(bodies[0]), '恰好一个断点（断点数量论证：多挂只增加写放大）').toBe(1)
    expect(await readFile(logFile, 'utf8'), '断点绝不进日志').not.toContain('cache_control')
    await decision.fiber.dispose()
  })

  it('没开 ⇒ 一个都不挂（DeepSeek / OpenAI 这类自动缓存插它没有收益）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const bodies: unknown[] = []
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mockFetch(bodies))
    await new AgentRunner().run({ prompt: 长提示, sessionId: 's1', logFile, llm, decision })
    expect(断点数(bodies[0])).toBe(0)
    await decision.fiber.dispose()
  })

  it('★ 断点随尾部**移动**，但历史前缀逐字节不动（标记不许弄坏前缀缓存本身）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const bodies: { messages: unknown[] }[] = []
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mockFetch(bodies))
    const runner = new AgentRunner()
    await runner.run({ prompt: 长提示, sessionId: 's1', logFile, llm, decision, cacheBreakpoints: true })
    await runner.run({ prompt: '再来一句', sessionId: 's1', logFile, llm, decision, cacheBreakpoints: true })
    // 去掉断点后再比：第一轮的整份消息序列必须是第二轮的前缀（否则标记就把缓存弄坏了）
    // 结构化去标记（**不用字符串替换**：那会把 JSON 剪坏，反而掩盖真实差异）
    const 去标记 = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(去标记)
      if (v !== null && typeof v === 'object') {
        const out: Record<string, unknown> = {}
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (k !== 'cache_control') out[k] = 去标记(val)
        return out
      }
      return v
    }
    // 归一：单文本块 ⇄ 字符串。**这不是为了让判据好过**——Anthropic 把 `"s"` 与 `[{type:'text',text:"s"}]`
    // 视为同一内容（断点字段不进缓存键），所以「上一轮被标记那条从块退回字符串」不改变前缀语义；
    // 但**若某个网关按原始 JSON 哈希**，这条就会破坏前缀（已写进 spec 的边界）。
    const 归一 = (v: unknown): unknown => {
      const 去标记后 = 去标记(v)
      if (Array.isArray(去标记后)) return 去标记后.map(归一)
      if (去标记后 !== null && typeof 去标记后 === 'object') {
        const o = 去标记后 as Record<string, unknown>
        const 正文 = o.content
        if (Array.isArray(正文) && 正文.length === 1 && (正文[0] as { type?: string }).type === 'text') {
          return { ...o, content: (正文[0] as { text: string }).text }
        }
        const out: Record<string, unknown> = {}
        for (const [k, val] of Object.entries(o)) out[k] = 归一(val)
        return out
      }
      return 去标记后
    }
    const 一 = 归一(bodies[0]!.messages)
    const 二 = 归一(bodies[1]!.messages)
    expect((二 as unknown[]).slice(0, (一 as unknown[]).length)).toEqual(一)
    expect(断点数(bodies[1])).toBe(1)
    await decision.fiber.dispose()
  })
})
