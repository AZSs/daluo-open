import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { configFilePath, saveUserConfig, userConfigDir } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/chat` 的用户附图（模块 17，`spec/web-ui.md` 模块 17）：
 * Web 只给上传响应里的相对路径，服务端读字节、按字节头认类型/尺寸，
 * 图随请求发出去（`image_url` 分片），并落进 `message/user.images`；`/thread` 把它换成相对路径。
 */
const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 合成一张 1200×800 PNG 的**头**（33 B）：服务端只按头认类型/尺寸，不真的解码像素。 */
function 裸头PNG(width = 1200, height = 800): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  b.set([0, 0, 0, 13], 8)
  b.set([0x49, 0x48, 0x44, 0x52], 12) // IHDR
  const be32 = (at: number, value: number): void => {
    b[at] = (value >> 24) & 0xff
    b[at + 1] = (value >> 16) & 0xff
    b[at + 2] = (value >> 8) & 0xff
    b[at + 3] = value & 0xff
  }
  be32(16, width)
  be32(20, height)
  return b
}

interface Handle {
  readonly base: string
  readonly cookie: string
  readonly 请求体: unknown[]
  readonly close: () => Promise<void>
}

async function startServer(): Promise<Handle> {
  const home = await mkdtemp(join(tmpdir(), 'daluo-chat-images-'))
  dirs.push(home)
  process.env.HOME = home
  process.env.USERPROFILE = home
  await mkdir(join(home, '.config', 'daluo'), { recursive: true })
  await saveUserConfig(configFilePath(userConfigDir(process.env)), {
    providers: [
      {
        id: 'pv-img',
        name: '视觉',
        baseUrl: 'https://img.test/v1',
        apiKey: 'k1',
        model: 'v-model',
        models: [{ name: 'v-model', vision: true }],
      },
    ],
    activeProviderId: 'pv-img',
  })
  const 请求体: unknown[] = []
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input)
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'v-model' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (typeof init?.body === 'string') 请求体.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '图看完了' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://img.test/v1', apiKey: 'k1', model: 'v-model', vision: true }, fetchImpl)
  const server = createDaluoServer({ llm, cwd: home, guardian: false })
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
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

async function 上传(h: Handle, name: string, bytes: Uint8Array): Promise<{ path: string; bytes: number; textLike: boolean }> {
  const res = await fetch(`${h.base}/upload?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', cookie: h.cookie },
    body: bytes,
  })
  expect(res.status).toBe(200)
  return (await res.json()) as { path: string; bytes: number; textLike: boolean }
}

async function chat(h: Handle, body: unknown): Promise<Response> {
  return fetch(`${h.base}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify(body),
  })
}

describe('/chat 接入 image（模块 17）', () => {
  it('★ 上传的图随请求发给模型：image_url 分片真出现，字段来自服务端读字节（不是客户端报的）', async () => {
    const h = await startServer()
    try {
      const up = await 上传(h, 'shot.png', 裸头PNG())
      expect(up.textLike).toBe(false)
      const res = await chat(h, { prompt: '[图片 #1]', logFile: 'img.jsonl', sessionId: 'img', images: [{ path: up.path }] })
      expect(res.status).toBe(200)
      await res.text()
      // 找到那次请求里的 user 消息：正文后跟一个 image_url 分片
      const 带分片的 = h.请求体.find((body) => {
        const messages = (body as { messages?: { role?: string; content?: unknown }[] }).messages ?? []
        return messages.some((m) => Array.isArray(m.content) && m.content.some((part) => (part as { type?: string }).type === 'image_url'))
      }) as { messages: { role: string; content: unknown }[] } | undefined
      expect(带分片的, '请求里没有 image_url 分片——图没发出去').toBeDefined()
      const user = 带分片的!.messages.find((m) => m.role === 'user' && Array.isArray(m.content))!
      const parts = user.content as { type: string; text?: string; image_url?: { url: string } }[]
      expect(parts[0]).toMatchObject({ type: 'text' })
      expect(parts[1]?.type).toBe('image_url')
      expect(parts[1]?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true)
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 会话日志里记绝对路径 + 真媒体/尺寸；`/thread` 换成工作区相对路径（不泄露本机目录）', async () => {
    const h = await startServer()
    try {
      const up = await 上传(h, 'shot.png', 裸头PNG(1200, 800))
      const res = await chat(h, { prompt: '[图片 #1]', logFile: 'img.jsonl', sessionId: 'img', images: [{ path: up.path }] })
      await res.text()
      const thread = (await (await fetch(`${h.base}/thread?session=img.jsonl`, { headers: { cookie: h.cookie } })).json()) as {
        turns: { role: string; images?: { path: string; mediaType: string; bytes: number; width?: number; height?: number }[] }[]
      }
      const 用户 = thread.turns.find((turn) => turn.role === 'user')!
      expect(用户.images).toEqual([
        { path: up.path.replace(/^\.\//u, ''), mediaType: 'image/png', bytes: 33, width: 1200, height: 800 },
      ])
      expect(用户.images?.[0]?.path.includes('..')).toBe(false)
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 客户端说错也以字节为准：文本文件冒充图片 ⇒ 400（不是发出去让上游 400）', async () => {
    const h = await startServer()
    try {
      const up = await 上传(h, 'notes.txt', new TextEncoder().encode('这不是图'))
      const res = await chat(h, { prompt: '[图片 #1]', logFile: 'bad.jsonl', sessionId: 'bad', images: [{ path: up.path }] })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error: string }
      expect(body.error).toContain('不是支持的图片')
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 不存在的路径 / 越界路径 / 超过张数上限 ⇒ 400（图不是「传了就算」）', async () => {
    const h = await startServer()
    try {
      const up = await 上传(h, 'shot.png', 裸头PNG())
      const 缺 = await chat(h, { prompt: '看图', logFile: 'x.jsonl', sessionId: 'x', images: [{ path: '.daluo/uploads/没有这张.png' }] })
      expect(缺.status).toBe(404)
      const 越界 = await chat(h, { prompt: '看图', logFile: 'x.jsonl', sessionId: 'x', images: [{ path: '../etc/passwd' }] })
      expect(越界.status).toBe(400)
      const 太多 = await chat(h, { prompt: '看图', logFile: 'x.jsonl', sessionId: 'x', images: Array.from({ length: 5 }, () => ({ path: up.path })) })
      expect(太多.status).toBe(400)
      expect(((await 太多.json()) as { error: string }).error).toContain('最多随消息附 4 张图')
    } finally {
      await h.close()
    }
  }, 30_000)
})
