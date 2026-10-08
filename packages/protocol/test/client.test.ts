import { describe, expect, it } from 'vitest'

import { FrameDecoder, attachFramedCarrier, createClient, decodeMessage, encodeFramedMessage, toBase64 } from '../src/index.ts'
import type { ProtocolMessage } from '../src/index.ts'
import { createDuplexPair } from './duplex.ts'

/**
 * 传输中立客户端 ↔ 分帧载体（`spec/framed-transport.md` §4 §5）。
 *
 * 这里用**假 fetch**（一个收 `Request` 回 `Response` 的函数）当上层——因为本文件要证的是
 * **协议这一层**的性质，而不是 daluo 语义；真 seam 的端到端在
 * `packages/server/test/framed-carrier.test.ts`。
 */

/** 让事件循环转几轮（双工对是 microtask 投递；不给它机会就断言等于没等）。 */
const 让 = async (轮 = 8): Promise<void> => {
  for (let i = 0; i < 轮; i++) await new Promise((r) => setTimeout(r, 0))
}

describe('分帧客户端 ↔ 载体', () => {
  it('★ 握手 + 请求/应答往返（方法 / 路径 / 头 / 体 / 状态 / 响应头都对）', async () => {
    const pair = createDuplexPair()
    const 见到的: Request[] = []
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async (request) => {
        见到的.push(request)
        return new Response(JSON.stringify({ ok: true }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    const client = createClient({ transport: pair.right })

    const 体 = new TextEncoder().encode('{"prompt":"hi"}')
    const 应答 = await client.fetch('POST', '/chat', { headers: { cookie: 'a=b' }, body: 体 })

    expect(应答.status).toBe(201)
    expect(应答.headers['content-type']).toBe('application/json')
    expect(JSON.parse(new TextDecoder().decode(应答.body))).toEqual({ ok: true })

    expect(见到的).toHaveLength(1)
    expect(见到的[0]!.method).toBe('POST')
    expect(见到的[0]!.url).toBe('http://127.0.0.1/chat')
    expect(见到的[0]!.headers.get('cookie')).toBe('a=b')
    expect(见到的[0]!.headers.get('host')).toBe('127.0.0.1') // 载体自己把 authority 写成 host
    expect(await 见到的[0]!.text()).toBe('{"prompt":"hi"}')

    client.close()
    carrier.close()
    pair.close()
  })

  it('★ 二进制原样往返（请求体 0x00..0xff → 响应体逐字节相同）', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async (request) => new Response(await request.arrayBuffer(), { status: 200 }),
    })
    const client = createClient({ transport: pair.right })

    const 体 = Uint8Array.from({ length: 256 }, (_, i) => i)
    const 应答 = await client.fetch('POST', '/echo', { body: 体 })
    expect([...应答.body]).toEqual([...体])

    client.close()
    carrier.close()
    pair.close()
  })

  it('★ 流式：`stream()` 逐块拿到（不是攒完再给），且顺序不乱', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const 块 of ['一', '二', '三']) controller.enqueue(new TextEncoder().encode(块))
              controller.close()
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    })
    const client = createClient({ transport: pair.right })

    const 流 = await client.stream('GET', '/events')
    expect(流.status).toBe(200)
    expect(流.headers['content-type']).toBe('text/event-stream')
    const 收到: string[] = []
    for await (const 块 of 流.chunks) 收到.push(new TextDecoder().decode(块))
    expect(收到).toEqual(['一', '二', '三'])

    client.close()
    carrier.close()
    pair.close()
  })

  it('★ 版本不符 ⇒ `ready()` **reject**（不许「先跑起来再说」）', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      version: 2,
      fetch: async () => new Response('', { status: 200 }),
    })
    const client = createClient({ transport: pair.right }) // 缺省版本 = 协议版本
    await expect(client.ready()).rejects.toThrow(/版本/)
    client.close()
    carrier.close()
    pair.close()
  })

  it('★ 上层抛错 ⇒ 客户端收到 `fail` 而 reject（**不是静默断连**）', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async () => {
        throw new Error('远端炸了')
      },
    })
    const client = createClient({ transport: pair.right })
    await expect(client.fetch('GET', '/x')).rejects.toThrow(/远端炸了/)
    client.close()
    carrier.close()
    pair.close()
  })

  it('★ 版本不符 ⇒ 载体回 `hello_error`（**明确拒绝**，而不是回一个别的版本让客户端自己去发现）', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      version: 2,
      fetch: async () => new Response('不该被调到'),
    })
    // 用**裸**客户端（不做握手逻辑）看载体**原样回了什么**：这一格客户端自己的版本校验兜不住
    // （它只保证「ready() 会 reject」，不保证载体说的是 `hello_error`——两者都 reject 得出来）。
    const 收到: ProtocolMessage[] = []
    const 解 = new FrameDecoder()
    const 裸 = await pair.right({
      onData: (chunk) => {
        for (const 帧 of 解.push(chunk)) 收到.push(decodeMessage(帧))
      },
      onClose: () => {},
      onError: () => {},
    })
    await 裸.send(encodeFramedMessage({ type: 'hello', version: 1 }))
    await 让()
    expect(收到).toHaveLength(1)
    expect(收到[0]).toMatchObject({ type: 'hello_error', error: { code: 'version' } })

    carrier.close()
    pair.close()
  })

  it('★ `cancel()` 让载体侧**真的停**（fetch 拿到的 signal 被 abort，且不再有块）', async () => {
    const pair = createDuplexPair()
    let 信号: AbortSignal | undefined
    let 已取消 = false
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async (request) => {
        信号 = request.signal
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('第一块'))
            },
            cancel() {
              已取消 = true
            },
          }),
          { status: 200 },
        )
      },
    })
    const client = createClient({ transport: pair.right })

    const 流 = await client.stream('GET', '/events')
    const 迭代 = 流.chunks[Symbol.asyncIterator]()
    expect(new TextDecoder().decode((await 迭代.next()).value)).toBe('第一块')
    流.cancel()
    await 让()
    expect(信号?.aborted, 'fetch 的 signal 应被 abort').toBe(true)
    expect(已取消, '响应体应被 cancel（否则心跳/轮询会泄漏）').toBe(true)

    client.close()
    carrier.close()
    pair.close()
  })

  it('★ `hello` 必须是第一帧：没过握手就来 `request` ⇒ 回 `fail`（不装作能服务）', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async () => new Response('不该被调到'),
    })
    const 收到: ProtocolMessage[] = []
    const 解 = new FrameDecoder()
    const 裸 = await pair.right({
      onData: (chunk) => {
        for (const 帧 of 解.push(chunk)) 收到.push(decodeMessage(帧))
      },
      onClose: () => {},
      onError: () => {},
    })
    await 裸.send(encodeFramedMessage({ type: 'request', id: '1', method: 'GET', path: '/x' }))
    await 让()
    expect(收到).toHaveLength(1)
    expect(收到[0]).toMatchObject({ type: 'fail', id: '1' })

    carrier.close()
    pair.close()
  })

  it('★ 坏帧不崩载体：喂一段非法帧 ⇒ 传输被关掉（而不是进程炸）', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async () => new Response('不该被调到'),
    })
    let 已关 = false
    const 裸 = await pair.right({ onData: () => {}, onClose: () => { 已关 = true }, onError: () => {} })
    await 裸.send(encodeFramedMessage({ type: 'hello', version: 1 }))
    await 让()
    await 裸.send(new TextEncoder().encode('这不是一个合法帧')) // 裸文本：前 4 字节当长度 ⇒ 远超上限
    await 让()
    expect(已关, '非法帧应让载体关闭这条传输').toBe(true)

    carrier.close()
    pair.close()
  })

  it('base64 助手在客户端这一侧也一致（`toBase64` 与消息层同一份）', () => {
    const 字节 = Uint8Array.from([0, 1, 2, 255])
    expect(toBase64(字节)).toBe('AAEC/w==')
  })
})
