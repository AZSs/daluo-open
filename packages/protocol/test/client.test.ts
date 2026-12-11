import { describe, expect, it } from 'vitest'

import { FrameDecoder, PROTOCOL_VERSION, attachFramedCarrier, createClient, decodeMessage, encodeFramedMessage, toBase64 } from '../src/index.ts'
import type { ByteTransport, ByteTransportFactory, ByteTransportHandlers, ProtocolMessage } from '../src/index.ts'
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

/** 包一层 close 计数（GitHub #127：握手失败必须真的断传输）。 */
function 计close(工厂: ByteTransportFactory): { factory: ByteTransportFactory; count: () => number } {
  let closes = 0
  return {
    factory: async (handlers) => {
      const t = await 工厂(handlers)
      const 原close = t.close.bind(t)
      t.close = () => {
        closes += 1
        原close()
      }
      return t
    },
    count: () => closes,
  }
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

  it('★ #110 send 失败 ⇒ 原子清在飞项并结束头部/块；迟到响应不再触发回调', async () => {
    const pair = createDuplexPair()
    let 左传输: ByteTransport | undefined
    const 左: ByteTransportFactory = async (handlers) => {
      左传输 = await pair.left(handlers)
      return 左传输
    }
    const carrier = attachFramedCarrier(左, {
      authority: '127.0.0.1',
      fetch: async () => new Response('ok', { status: 200 }),
    })
    let 发送数 = 0
    const 右: ByteTransportFactory = async (handlers) => {
      const t = await pair.right(handlers)
      const 原send = t.send.bind(t)
      t.send = async (chunk) => {
        发送数 += 1
        if (发送数 === 2) throw new Error('send failed')
        await 原send(chunk)
      }
      return t
    }
    const client = createClient({ transport: 右 })
    await client.ready()
    expect(client.pendingCount?.(), '握手不算请求').toBe(0)

    await expect(client.stream('GET', '/will-fail')).rejects.toThrow('send failed')
    expect(client.pendingCount?.(), 'send 失败必须清掉这一项').toBe(0)

    // 迟到响应：若旧实现还留着 id=1 的回调，这里会继续推块/结束；修复后应被忽略。
    expect(左传输).toBeDefined()
    await 左传输!.send(encodeFramedMessage({ type: 'response_start', id: '1', status: 200, headers: {} }))
    await 左传输!.send(encodeFramedMessage({ type: 'chunk', id: '1', data: toBase64(new TextEncoder().encode('late')) }))
    await 左传输!.send(encodeFramedMessage({ type: 'end', id: '1' }))
    await 让()
    expect(client.pendingCount?.()).toBe(0)

    // 后续请求照常可用（一次失败没有污染连接/队列）。
    const 应答 = await client.fetch('GET', '/after-send-failure')
    expect(应答.status).toBe(200)
    expect(new TextDecoder().decode(应答.body)).toBe('ok')
    expect(client.pendingCount?.()).toBe(0)

    client.close()
    carrier.close()
    pair.close()
  })

  it('★ #110 并发：一条 send 失败只清自己，另一条在飞请求不受影响', async () => {
    const pair = createDuplexPair()
    let 慢请求开始!: () => void
    const 慢请求已到 = new Promise<void>((r) => { 慢请求开始 = r })
    let 放慢!: () => void
    const 慢闸 = new Promise<void>((r) => { 放慢 = r })
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async (request) => {
        if (request.url.endsWith('/slow')) {
          慢请求开始()
          await 慢闸
          return new Response('slow-ok', { status: 200 })
        }
        return new Response('ok', { status: 200 })
      },
    })
    let 发送数 = 0
    let 失败已开始!: () => void
    const 失败开始 = new Promise<void>((r) => { 失败已开始 = r })
    let 拒send!: (e: Error) => void
    const 失败闸 = new Promise<void>((_, reject) => { 拒send = reject })
    const 右: ByteTransportFactory = async (handlers) => {
      const t = await pair.right(handlers)
      const 原send = t.send.bind(t)
      t.send = async (chunk) => {
        发送数 += 1
        if (发送数 === 2) {
          失败已开始()
          await 失败闸
        }
        await 原send(chunk)
      }
      return t
    }
    const client = createClient({ transport: 右 })
    await client.ready()

    const 失败请求 = client.stream('GET', '/send-fails')
    await 失败开始
    const 慢请求 = client.fetch('GET', '/slow')
    await 慢请求已到

    拒send(new Error('send failed'))
    await expect(失败请求).rejects.toThrow('send failed')
    expect(client.pendingCount?.(), '只能删失败那一条，慢请求仍在飞').toBe(1)

    放慢()
    const 应答 = await 慢请求
    expect(应答.status).toBe(200)
    expect(new TextDecoder().decode(应答.body)).toBe('slow-ok')
    expect(client.pendingCount?.()).toBe(0)

    client.close()
    carrier.close()
    pair.close()
  })

  it('★ 版本不符 ⇒ ready reject 且协议终态：transport 只 close 一次，后续 fetch 不再进载体', async () => {
    const pair = createDuplexPair()
    let 载体请求 = 0
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      version: 2,
      fetch: async () => {
        载体请求 += 1
        return new Response('', { status: 200 })
      },
    })
    const 右 = 计close(pair.right)
    const client = createClient({ transport: 右.factory }) // 缺省版本 = 协议版本
    await expect(client.ready()).rejects.toThrow(/版本/)
    await 让()
    expect(右.count(), 'hello_error 后必须关闭 transport').toBe(1)
    await expect(client.fetch('GET', '/after-fail')).rejects.toThrow(/版本|关闭/)
    expect(载体请求, '握手失败后不能再发出请求').toBe(0)
    client.close()
    await 让()
    expect(右.count(), '已致命后自行 close 必须幂等').toBe(1)
    carrier.close()
    pair.close()
  })

  it('★ 对端直接回错版本 hello：同样走致命路径并关闭 transport', async () => {
    const pair = createDuplexPair()
    let 客户端hello到 = false
    let 已回hello = false
    const 左: ByteTransportFactory = async (handlers) => {
      let t: Awaited<ReturnType<ByteTransportFactory>> | undefined
      const 回错版本 = (): void => {
        if (!客户端hello到 || 已回hello || t === undefined) return
        已回hello = true
        queueMicrotask(() => { void t!.send(encodeFramedMessage({ type: 'hello', version: 2 })) })
      }
      t = await pair.left({
        onData(chunk: Uint8Array) {
          handlers.onData(chunk)
          客户端hello到 = true
          回错版本()
        },
        onClose: handlers.onClose,
        onError: handlers.onError,
      })
      回错版本()
      return t
    }
    // 先把左侧挂上并发一帧错版本 hello；客户端建连后就能收到。
    await 左({ onData: () => undefined, onClose: () => undefined, onError: () => undefined })
    const 右 = 计close(pair.right)
    const client = createClient({ transport: 右.factory })
    await expect(client.ready()).rejects.toThrow(/版本/)
    await 让()
    expect(右.count()).toBe(1)
    client.close()
    await 让()
    expect(右.count()).toBe(1)
    pair.close()
  })

  it('★ 握手成功后 transport 断 ⇒ 后续 fetch 快速 reject，不永久等头部', async () => {
    const pair = createDuplexPair()
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async () => new Response('', { status: 200 }),
    })
    const client = createClient({ transport: pair.right })
    await client.ready()
    carrier.close()
    await 让()
    const 结果 = await Promise.race([
      client.fetch('GET', '/after-close').then(() => 'resolved', (e: Error) => `rejected:${e.message}`),
      new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 1000)),
    ])
    expect(结果).toMatch(/^rejected:/)
    expect(结果).not.toBe('timeout')
    client.close()
    pair.close()
  })

  it('★ 致命幂等：握手失败后迟到的 onError/onClose 不重复 close', async () => {
    const pair = createDuplexPair()
    let 右handlers: ByteTransportHandlers | undefined
    const 右 = 计close(async (handlers) => {
      右handlers = handlers
      return await pair.right(handlers)
    })
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      version: 2,
      fetch: async () => new Response('', { status: 200 }),
    })
    const client = createClient({ transport: 右.factory })
    await expect(client.ready()).rejects.toThrow(/版本/)
    await 让()
    expect(右.count()).toBe(1)
    右handlers?.onError(new Error('late error'))
    右handlers?.onClose()
    await 让()
    expect(右.count(), '致命后迟到回调不能再次 close transport').toBe(1)
    client.close()
    await 让()
    expect(右.count()).toBe(1)
    carrier.close()
    pair.close()
  })

  it('★ hello 与 onClose 同一 tick ⇒ ready 仍必须 reject（不能拿死连接返回成功）', async () => {
    let closes = 0
    const client = createClient({
      transport: async (handlers) => ({
        async send() {
          handlers.onData(encodeFramedMessage({ type: 'hello', version: PROTOCOL_VERSION }))
          handlers.onClose()
        },
        close() { closes += 1 },
      }),
    })
    await expect(client.ready(), '握手 resolve 后同 tick 的致命关闭必须让 ready 失败').rejects.toThrow(/关闭|断开/)
    await 让()
    expect(closes).toBe(1)
    client.close()
    expect(closes).toBe(1)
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

  it('★ #149 同 ID 在途重发 ⇒ 协议 fail(duplicate-id)，只跑一次 fetch，并立即 abort 首请求', async () => {
    const pair = createDuplexPair()
    let calls = 0
    let open = 0
    const signals: AbortSignal[] = []
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async (request) => {
        calls++
        open++
        signals.push(request.signal)
        return new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => {
            open--
            reject(new DOMException('Aborted', 'AbortError'))
          }, { once: true })
        })
      },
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
    await 裸.send(encodeFramedMessage({ type: 'hello', version: 1 }))
    await 让()
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'DUP', method: 'GET', path: '/slow' }))
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'DUP', method: 'GET', path: '/slow' }))
    await 让()
    expect(calls, '同 ID 在途第二次不能开第二个 fetch').toBe(1)
    const dupFails = 收到.filter((m) => m.type === 'fail' && m.id === 'DUP')
    expect(dupFails, '必须且只能明确回一次 fail').toHaveLength(1)
    expect(dupFails[0]).toMatchObject({ type: 'fail', id: 'DUP', error: { code: 'duplicate-id' } })
    expect(signals[0]?.aborted, '重复是协议错误：首请求必须被真正 abort，不能留下不可达 fetch').toBe(true)
    expect(open, '不可留下未结算 fetch').toBe(0)
    carrier.close()
    await 让()
    pair.close()
  })

  it('★ #149 旧请求已在流式输出时收到重复 ID：abort + cancel，不再漏旧 chunk/end', async () => {
    const pair = createDuplexPair()
    let calls = 0
    let 旧流被取消 = false
    const signals: AbortSignal[] = []
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async (request) => {
        calls++
        signals.push(request.signal)
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('旧块'))
          },
          cancel() { 旧流被取消 = true },
        }), { status: 200 })
      },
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
    await 裸.send(encodeFramedMessage({ type: 'hello', version: 1 }))
    await 让()
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'DUP-STREAM', method: 'GET', path: '/slow' }))
    await 让(20)
    expect(收到.filter((m) => m.type === 'chunk' && m.id === 'DUP-STREAM')).toHaveLength(1)
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'DUP-STREAM', method: 'GET', path: '/slow' }))
    await 让(20)
    expect(calls, '不能启动第二个 fetch').toBe(1)
    expect(signals[0]?.aborted).toBe(true)
    expect(旧流被取消, '旧响应体必须被 cancel').toBe(true)
    expect(收到.filter((m) => m.type === 'chunk' && m.id === 'DUP-STREAM'), '重复后不得再漏旧 chunk').toHaveLength(1)
    expect(收到.filter((m) => m.type === 'end' && m.id === 'DUP-STREAM'), '重复后不得漏旧 end').toHaveLength(0)
    expect(收到.filter((m) => m.type === 'fail' && m.id === 'DUP-STREAM')).toHaveLength(1)
    carrier.close()
    pair.close()
  })

  it('★ #149 首请求完成后允许复用同 ID（只拒绝**在途**重复）', async () => {
    const pair = createDuplexPair()
    let calls = 0
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async () => {
        calls++
        return new Response('ok', { status: 200 })
      },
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
    await 裸.send(encodeFramedMessage({ type: 'hello', version: 1 }))
    await 让()
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'REUSE', method: 'GET', path: '/a' }))
    await 让()
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'REUSE', method: 'GET', path: '/b' }))
    await 让()
    expect(calls).toBe(2)
    expect(收到.filter((m) => m.type === 'end' && m.id === 'REUSE')).toHaveLength(2)
    carrier.close()
    pair.close()
  })

  it('★ #149 cancel 后复用同 ID：旧请求迟到帧不污染新请求，close 仍 abort 新请求', async () => {
    const pair = createDuplexPair()
    let calls = 0
    let 放行旧!: (r: Response) => void
    const signals: AbortSignal[] = []
    let 新流被取消 = false
    const carrier = attachFramedCarrier(pair.left, {
      authority: '127.0.0.1',
      fetch: async (request) => {
        calls++
        signals.push(request.signal)
        if (calls === 1) {
          // 故意忽略 abort：验证出站帧靠身份守卫，而不是靠 fetch 自觉停止
          return new Promise<Response>((resolve) => { 放行旧 = resolve })
        }
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('新块'))
            // 不 close：留着流验证 close 会 cancel
          },
          cancel() { 新流被取消 = true },
        }), { status: 201 })
      },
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
    await 裸.send(encodeFramedMessage({ type: 'hello', version: 1 }))
    await 让()
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'REUSE2', method: 'GET', path: '/old' }))
    await 让()
    await 裸.send(encodeFramedMessage({ type: 'cancel', id: 'REUSE2' }))
    await 让()
    await 裸.send(encodeFramedMessage({ type: 'request', id: 'REUSE2', method: 'GET', path: '/new' }))
    await 让()
    // 旧 fetch 无视 abort，迟到 resolve：不得发 response_start(200)/end 污染新请求
    放行旧(new Response('旧内容', { status: 200 }))
    await 让(20)
    const starts = 收到.filter((m) => m.type === 'response_start' && m.id === 'REUSE2')
    expect(starts, '同 ID 只能有一套属于新请求的响应帧').toHaveLength(1)
    expect(starts[0]).toMatchObject({ type: 'response_start', id: 'REUSE2', status: 201 })
    expect(收到.filter((m) => m.type === 'end' && m.id === 'REUSE2'), '旧请求迟到不得发 end').toHaveLength(0)

    carrier.close()
    await 让()
    expect(signals[1]?.aborted, 'close 必须 abort 新请求（身份清理不能删错条目）').toBe(true)
    expect(新流被取消, 'close 也要 cancel 新响应体').toBe(true)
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
