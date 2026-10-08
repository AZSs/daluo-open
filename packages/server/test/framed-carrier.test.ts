import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { attachFramedCarrier, createClient } from '@daluo/protocol'

// 测试用的内存双工对是**协议包的测试件**（不是生产适配器，见 `spec/framed-transport.md` 的 Out of Scope）。
// 跨包相对导入：本文件要证的是「服务端换成第二个载体、上层一字不改」，双工对只是搭台子。
import { createDuplexPair } from '../../protocol/test/duplex.ts'
import { createDaluoFetch } from '../src/server.ts'

/**
 * 分帧载体跑**真 seam**（`spec/framed-transport.md` 的「真消费方」）：
 * `createDaluoFetch`（脚本化 LLM 的真会话）→ `attachFramedCarrier` → `createClient`，
 * **全程只有分帧字节**（不碰 `fetch` / node:http）。
 *
 * 这一条是 `spec/web-transport.md:20` 那句「node:http 只是其中一个适配器」的可执行形态：
 * 换载体而**上层路由一字未改**。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 脚本化 LLM：一次文本收尾（与 `body-limit.test.ts` 同款——**每次都新建 Response**，body 只能读一次）。 */
function 脚本化Llm(): LlmClient {
  const fetchMock = async (): Promise<Response> =>
    new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '分帧里跑通了' } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

async function 起载体() {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-framed-'))
  dirs.push(dir)
  const handle = createDaluoFetch({ llm: 脚本化Llm(), cwd: dir, configHome: join(dir, 'cfg'), guardian: false })
  const pair = createDuplexPair()
  const carrier = attachFramedCarrier(pair.left, { authority: '127.0.0.1', fetch: (request) => handle.fetch(request) })
  const client = createClient({ transport: pair.right })
  return {
    dir,
    client,
    换cookie: async (): Promise<string> => {
      const 应答 = await client.fetch('POST', '/auth', {
        headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify({ token: handle.launchToken })),
      })
      expect(应答.status).toBe(200)
      const cookie = (应答.headers['set-cookie'] ?? '').split(';')[0] ?? ''
      expect(cookie.startsWith('daluo_session='), `没拿到会话 cookie：${cookie}`).toBe(true)
      return cookie
    },
    关: (): void => {
      client.close()
      carrier.close()
      pair.close()
      void handle.close()
    },
  }
}

const 编码 = (值: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(值))

describe('分帧载体跑真 seam（G9-15）', () => {
  it('★ 真会话端到端：换 cookie → `/chat` 跑一轮 → 拿真 `reply`（全程分帧字节）', async () => {
    const h = await 起载体()
    try {
      const cookie = await h.换cookie()
      const 应答 = await h.client.fetch('POST', '/chat', {
        headers: { 'content-type': 'application/json', cookie },
        body: 编码({ prompt: '你好', logFile: 's-framed.jsonl' }),
      })
      expect(应答.status).toBe(200)
      expect(JSON.parse(new TextDecoder().decode(应答.body))).toMatchObject({
        reply: '分帧里跑通了',
        logFile: 's-framed.jsonl',
      })
    } finally {
      h.关()
    }
  })

  it('★ 同一条通道也能流式：`GET /events` 连续拿到事件帧，取消后迭代**结束**（不挂着）', async () => {
    const h = await 起载体()
    try {
      const cookie = await h.换cookie()
      const 会话 = 's-framed-live.jsonl'
      await h.client.fetch('POST', '/chat', {
        headers: { 'content-type': 'application/json', cookie },
        body: 编码({ prompt: '你好', logFile: 会话 }),
      })

      const 流 = await h.client.stream('GET', `/events?session=${会话}&since=0`, { headers: { cookie } })
      expect(流.status).toBe(200)
      expect(流.headers['content-type']).toContain('text/event-stream')

      // **不按传输块边界断言**：帧怎么切是传输层的事（一次读可能给半个帧，也可能给好几个），
      // 所以只把字节**拼起来**看内容。攒到「回放的第一条事件」为止——它**在流还开着的时候**到达，
      // 这一步就是「流式」本身（攒完再一次性给的实现过不了：那时 `cancel()` 之前什么都拿不到）。
      const 迭代 = 流.chunks[Symbol.asyncIterator]()
      let 全文 = ''
      for (let i = 0; i < 8 && !全文.includes('"type":"session/created"'); i++) {
        const 块 = await 迭代.next()
        expect(块.done, '还没拿到回放事件，流就不该结束').toBe(false)
        全文 += new TextDecoder().decode(块.value)
      }
      expect(全文).toContain('id: ') // SSE 帧头（`/events` 不写 `: live`——那是 `/live` 的标记）
      expect(全文).toContain('"type":"session/created"') // 真会话事件，经真日志回放出来

      流.cancel()
      const 尾 = await 迭代.next()
      expect(尾.done, '取消之后迭代应当结束').toBe(true)
    } finally {
      h.关()
    }
  })

  it('★ 未换 cookie 就访问受保护端点 ⇒ 载体照常回 401（鉴权在 seam 上，不在载体里）', async () => {
    const h = await 起载体()
    try {
      const 应答 = await h.client.fetch('POST', '/chat', {
        headers: { 'content-type': 'application/json' },
        body: 编码({ prompt: '你好', logFile: 's-noauth.jsonl' }),
      })
      expect(应答.status).toBe(401)
    } finally {
      h.关()
    }
  })
})
