import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/chat` 的技能斜杠改写（`spec/builtin-skills.md` §2、AC-11）：**端到端**。
 *
 * 判据不是「有个函数能改写」，而是：请求真的进了模型、内容是被改写后的提示词；
 * 非技能行（`/model`）原样透传（服务端不抢宿主动作的语义）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
afterEach(async () => {
  process.env.HOME = savedHome
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
})

interface Handle {
  readonly base: string
  readonly cookie: string
  readonly 请求: string[]
  readonly close: () => Promise<void>
}

async function 起服务(): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-chat-slash-'))
  dirs.push(dir)
  process.env.HOME = dir
  const 请求: string[] = []
  const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    请求.push(JSON.stringify(JSON.parse(String(init?.body ?? '{}')).messages ?? []))
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  const server = createDaluoServer({
    llm: new LlmClient({ baseUrl: 'https://gw.test/v1', apiKey: 'k', model: 'm' }, fetchImpl),
    cwd: dir,
    configHome: join(dir, 'cfg'),
    guardian: false,
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    请求,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

async function 聊(h: Handle, prompt: string, logFile: string): Promise<void> {
  const res = await fetch(`${h.base}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: h.cookie },
    body: JSON.stringify({ prompt, logFile, stream: false }),
  })
  expect(res.status).toBe(200)
  await res.text()
}

describe('[AC-11] /chat 的技能斜杠（端到端）', () => {
  it('`/code-review --fix` 被改写成提示词并真的发给模型；`/model` 原样透传', async () => {
    const h = await 起服务()
    try {
      await 聊(h, '/code-review --fix', 'a.jsonl')
      expect(h.请求).toHaveLength(1)
      expect(h.请求[0]).toContain('使用 code-review 技能执行这次任务。参数：--fix')

      await 聊(h, '/model', 'b.jsonl')
      expect(h.请求).toHaveLength(2)
      expect(h.请求[1]).toContain('/model')
      expect(h.请求[1]).not.toContain('使用 model 技能')
    } finally {
      await h.close()
    }
  }, 60_000)
})
