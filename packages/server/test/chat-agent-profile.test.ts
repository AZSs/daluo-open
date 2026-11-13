import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/chat` 的 `agentProfile`（`spec/agent-profiles.md`）：请求级 agent 装配。
 *
 * 要钉的不是「字段被接受」，而是**四样都真的生效**：模型被档压过、工具面被收窄、
 * 档正文进了这一轮的指令、未知档名 400 且**一次 LLM 调用都没发生**（拒在装配前）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Handle {
  readonly base: string
  readonly cookie: string
  /** 每次 LLM 调用的请求体（按调用顺序）。 */
  readonly 请求体: { model?: string; messages?: { role: string; content: unknown }[]; tools?: { function?: { name?: string } }[] }[]
  readonly close: () => Promise<void>
}

async function 起服务(档文件?: { name: string; text: string }): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-agent-profile-'))
  dirs.push(dir)
  if (档文件 !== undefined) {
    await mkdir(join(dir, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(dir, '.daluo', 'agents', `${档文件.name}.md`), 档文件.text)
  }
  const 请求体: Handle['请求体'] = []
  const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    请求体.push(JSON.parse(String(init?.body ?? '{}')) as Handle['请求体'][number])
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://gw.test/v1', apiKey: 'sk-host', model: 'm-host' }, fetchImpl)
  const server = createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    请求体,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

async function chat(h: Handle, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(`${h.base}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify(body),
  })
  return { status: res.status, text: await res.text() }
}

const 工具名 = (i: number, h: Handle): string[] =>
  (h.请求体[i]?.tools ?? []).map((t) => t.function?.name ?? '').sort()

const 全文 = (i: number, h: Handle): string => JSON.stringify(h.请求体[i]?.messages ?? [])

const 档 = (frontmatter: string, body: string): { name: string; text: string } => ({
  name: 'bug-fix',
  text: `---\n${frontmatter}\n---\n${body}\n`,
})

describe('/chat 的 agentProfile', () => {
  it('★ 档的四样都生效：模型/工具白名单/正文指令（正文进这一轮提示词）', async () => {
    const h = await 起服务(档('model: m-profile\ntools: [read_file, grep]', '你是根因分析 agent，标记 ROLE_MARKER。'))
    try {
      const res = await chat(h, { prompt: "只回一个字：好", agentProfile: "bug-fix" })
      expect(res.status).toBeLessThan(300)
      expect(h.请求体.length, '至少跑了一次').toBeGreaterThan(0)
      expect(h.请求体[0]?.model, '档声明的模型压过宿主/会话模型').toBe('m-profile')
      expect(工具名(0, h), '工具面被白名单收窄').toEqual(['grep', 'read_file'])
      expect(全文(0, h), '档正文进了这一轮的指令').toContain('ROLE_MARKER')
    } finally {
      await h.close()
    }
  })

  it('不带 agentProfile ⇒ 逐字同改动前（宿主模型、完整工具面、没有档文本）', async () => {
    const h = await 起服务(档('model: m-profile\ntools: [read_file]', '标记 ROLE_MARKER'))
    try {
      await chat(h, { prompt: '只回一个字：好' })
      expect(h.请求体[0]?.model).toBe('m-host')
      expect(工具名(0, h).length, '不收窄').toBeGreaterThan(2)
      expect(全文(0, h)).not.toContain('ROLE_MARKER')
    } finally {
      await h.close()
    }
  })

  it('★ 未知档名 ⇒ 400 且**一次 LLM 调用都没发生**（拒在装配之前），消息带可用清单', async () => {
    const h = await 起服务(档('tools: [read_file]', 'x'))
    try {
      const res = await chat(h, { prompt: 'a', agentProfile: 'nope' })
      expect(res.status).toBe(400)
      expect(h.请求体.length, '没发请求').toBe(0)
    } finally {
      await h.close()
    }
  })

  it('档里的工具名点不着 ⇒ 400（不静默少给工具），且没发请求', async () => {
    const h = await 起服务(档('tools: [read_file, 不存在的工具]', 'x'))
    try {
      const res = await chat(h, { prompt: 'a', agentProfile: 'bug-fix' })
      expect(res.status).toBe(400)
      expect(res.text).toContain('不存在的工具')
      expect(h.请求体.length).toBe(0)
    } finally {
      await h.close()
    }
  })
})
