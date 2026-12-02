import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { BundledSkillProvider, LlmClient, SkillRegistry } from '@daluo/core'
import { chatLoop, createChatCommandRegistry } from '../src/chat.ts'

/**
 * 技能斜杠命令（`spec/builtin-skills.md` §2）：`/code-review --fix` 要**进模型回合**，
 * 而不是被当成宿主动作吞掉；宿主命令同名时宿主优先。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-slash-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}

describe('chat 里的技能斜杠命令', () => {
  it('`/code-review --fix` 改写成提示词并真的发给模型（不是宿主动作）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const 请求: string[] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: unknown }[] }
      请求.push(JSON.stringify(body.messages ?? []))
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '收到' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const skills = new SkillRegistry({ warn: () => {} })
    skills.registerProvider(new BundledSkillProvider())

    const inputs = ['/code-review --fix', null]
    let i = 0
    await chatLoop({
      logFile,
      llm,
      decision,
      tools: [],
      skills,
      commands: createChatCommandRegistry({}),
      ask: async () => inputs[i++] ?? null,
      write: () => undefined,
    })

    expect(请求).toHaveLength(1) // 技能斜杠行进模型，不是宿主动作
    expect(请求[0]).toContain('使用 code-review 技能执行这次任务。参数：--fix')
    await decision.fiber.dispose()
  })

  it('宿主命令同名时宿主优先：`/help` 不会被叫 help 的技能抢走', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 调用 = 0
    const fetchMock = vi.fn(async () => {
      调用++
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const skills = new SkillRegistry({ warn: () => {} })
    skills.registerProvider(new BundledSkillProvider())

    const inputs = ['/help', null]
    let i = 0
    const out: string[] = []
    await chatLoop({
      logFile,
      llm,
      decision,
      tools: [],
      skills,
      commands: createChatCommandRegistry({}),
      ask: async () => inputs[i++] ?? null,
      write: (s) => out.push(s),
    })
    // createChatCommandRegistry 是否注册 help 取决于实现；这条只钉「宿主命令存在时不发请求」这件事
    expect(调用).toBe(0)
    await decision.fiber.dispose()
  })
})
