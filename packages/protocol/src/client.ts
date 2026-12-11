/**
 * 传输中立客户端（`spec/framed-transport.md` §4）：**只依赖 `ByteTransport`**。
 *
 * 它不知道也不关心底下是 HTTP、unix socket、stdio 还是别的——那是 `ByteTransportFactory` 的事。
 * 这正是「客户端不感知载体」这条主张的可执行形态（上游 `pi/packages/client/src/transport.ts` 同款收窄）。
 *
 * 三条约定的口径：
 * ① **流式与非流式一条路**：应答一律是 `response_start` → 0..n `chunk` → `end`，
 *    所以这里只有**一份**状态机（`fetch` 只是把块收齐）；
 * ② 握手**前置**：`request` 会先 `await ready()`，调用方不必自己排顺序；
 * ③ 坏帧 / 传输断 / 显式 `fail` 都要**落到调用方的 reject 上**——被静默吞掉的错，
 *    在分布式形态里等于「对端看起来什么都没说」。
 */
import { FrameDecoder } from './framing.ts'
import { PROTOCOL_VERSION, decodeMessage, encodeFramedMessage, fromBase64, toBase64 } from './messages.ts'
import type { ClientMessage, ServerMessage } from './messages.ts'
import type { ByteTransport, ByteTransportFactory } from './transport.ts'

export interface RequestOptions {
  headers?: Record<string, string>
  body?: Uint8Array
}

export interface FramedResponse {
  status: number
  headers: Record<string, string>
  body: Uint8Array
}

export interface FramedStream {
  status: number
  headers: Record<string, string>
  chunks: AsyncIterable<Uint8Array>
  /** 取消：载体侧必须**真的停**（`spec/web-transport.md:110` 同款要求）。 */
  cancel(): void
}

export interface ClientOptions {
  transport: ByteTransportFactory
  version?: number
}

export interface FramedClient {
  /** 等握手完成；版本不符 **reject**（fail loud）。 */
  ready(): Promise<void>
  fetch(method: string, path: string, opts?: RequestOptions): Promise<FramedResponse>
  stream(method: string, path: string, opts?: RequestOptions): Promise<FramedStream>
  /** 当前在飞请求数（诊断）：send 失败/结束/取消后必须回落，不许泄漏回调。 */
  pendingCount?(): number
  close(): void
}

interface 头部 {
  status: number
  headers: Record<string, string>
}

interface 待办请求 {
  收到头部(头部: 头部): void
  收到块(块: Uint8Array): void
  结束(): void
  中止(错误: Error): void
}

/** 块队列：把「载体推块」与「调用方异步迭代」接起来（背压不做——会话事件是低频流）。 */
function 建块队列(): { 推(块: Uint8Array): void; 收(): void; 败(错误: Error): void; 迭代(): AsyncIterable<Uint8Array> } {
  const 缓冲: Uint8Array[] = []
  const 等待者: (() => void)[] = []
  let 结束 = false
  let 错误: Error | undefined
  const 唤醒 = (): void => {
    while (等待者.length > 0) 等待者.shift()!()
  }
  return {
    推(块) {
      缓冲.push(块)
      唤醒()
    },
    收() {
      结束 = true
      唤醒()
    },
    败(e) {
      错误 = e
      结束 = true
      唤醒()
    },
    迭代() {
      const 迭代器: AsyncIterator<Uint8Array> & AsyncIterable<Uint8Array> = {
        [Symbol.asyncIterator]() {
          return 迭代器
        },
        async next(): Promise<IteratorResult<Uint8Array>> {
          for (;;) {
            const 块 = 缓冲.shift()
            if (块 !== undefined) return { done: false, value: 块 }
            if (错误 !== undefined) throw 错误
            if (结束) return { done: true, value: undefined }
            await new Promise<void>((r) => 等待者.push(r))
          }
        },
      }
      return 迭代器
    },
  }
}

export function createClient(options: ClientOptions): FramedClient {
  const 版本 = options.version ?? PROTOCOL_VERSION
  const 解码器 = new FrameDecoder()
  const 在飞 = new Map<string, 待办请求>()
  let 传输: ByteTransport | undefined
  let 已关 = false
  let 已致命 = false
  let 致命错误: Error | undefined
  let 序号 = 0

  let 握手解: (() => void) | undefined
  let 握手拒: ((e: Error) => void) | undefined
  const 握手 = new Promise<void>((resolve, reject) => {
    握手解 = resolve
    握手拒 = reject
  })
  握手.catch(() => {}) // 调用方没 await ready() 时也不制造 unhandled rejection

  const 全失败 = (错误: Error): void => {
    for (const 请求 of 在飞.values()) 请求.中止(错误)
    在飞.clear()
  }

  /** 协议层的致命错：先让在飞的请求都 reject，再断传输（**不许留下等不到的挂起**）。 */
  const 致命 = (错误: Error): void => {
    if (已致命) return
    已致命 = true
    已关 = true
    致命错误 = 错误
    const 拒 = 握手拒
    握手拒 = undefined
    握手解 = undefined
    拒?.(错误)
    全失败(错误)
    const t = 传输
    传输 = undefined
    try {
      t?.close()
    } catch {
      /* 已经关了 */
    }
  }

  const 处理 = (消息: ServerMessage): void => {
    switch (消息.type) {
      case 'hello':
        if (消息.version !== 版本) {
          // 握手失败 = 协议终态：不能只 reject 一个 promise 还把活连接留在手里。
          致命(new Error(`协议版本不符：本端 ${版本} / 对端 ${消息.version}`))
        } else {
          const 解 = 握手解
          握手解 = undefined
          握手拒 = undefined
          解?.()
        }
        return
      case 'hello_error':
        致命(new Error(`对端拒绝握手：${消息.error.code}：${消息.error.message}`))
        return
      case 'response_start':
        在飞.get(消息.id)?.收到头部({ status: 消息.status, headers: 消息.headers })
        return
      case 'chunk':
        在飞.get(消息.id)?.收到块(fromBase64(消息.data))
        return
      case 'end': {
        const 请求 = 在飞.get(消息.id)
        if (请求 !== undefined) {
          在飞.delete(消息.id)
          请求.结束()
        }
        return
      }
      case 'fail': {
        const 请求 = 在飞.get(消息.id)
        if (请求 !== undefined) {
          在飞.delete(消息.id)
          请求.中止(new Error(`${消息.error.code}：${消息.error.message}`))
        }
        return
      }
    }
  }

  const 收字节 = (chunk: Uint8Array): void => {
    if (已关) return
    let 帧s: Uint8Array[]
    try {
      帧s = 解码器.push(chunk)
    } catch (错误) {
      致命(错误 instanceof Error ? 错误 : new Error(String(错误)))
      return
    }
    for (const 帧 of 帧s) {
      let 消息: ServerMessage
      try {
        消息 = decodeMessage(帧) as ServerMessage
      } catch (错误) {
        致命(错误 instanceof Error ? 错误 : new Error(String(错误)))
        return
      }
      处理(消息)
    }
  }

  let 连接: Promise<ByteTransport> | undefined
  const 建连 = (): Promise<ByteTransport> => {
    if (致命错误 !== undefined) return Promise.reject(致命错误)
    if (连接 !== undefined) return 连接
    连接 = (async () => {
      const t = await options.transport({
        onData: 收字节,
        onClose: () => 致命(new Error('传输已关闭（对端先关或连接断了）')),
        onError: (错误) => 致命(错误),
      })
      if (已关) {
        t.close()
        throw new Error('客户端已关闭')
      }
      传输 = t
      await t.send(encodeFramedMessage({ type: 'hello', version: 版本 }))
      return t
    })()
    return 连接
  }

  const ready = async (): Promise<void> => {
    if (致命错误 !== undefined) throw 致命错误
    await 建连()
    if (致命错误 !== undefined) throw 致命错误
    await 握手
    // 握手 resolve 之后仍可能被 onClose/onError 致命关闭；不能拿着已关连接往下走。
    if (致命错误 !== undefined) throw 致命错误
  }

  const stream = async (method: string, path: string, opts?: RequestOptions): Promise<FramedStream> => {
    await ready()
    const t = 传输
    if (t === undefined) throw 致命错误 ?? new Error('客户端未连接')

    const id = String((序号 += 1))
    const 队列 = 建块队列()
    let 解头部: ((头部: 头部) => void) | undefined
    let 拒头部: ((e: Error) => void) | undefined
    const 头部就绪 = new Promise<头部>((resolve, reject) => {
      解头部 = resolve
      拒头部 = reject
    })
    头部就绪.catch(() => {}) // 头部没到就取消时，别制造 unhandled rejection

    const 待办: 待办请求 = {
      收到头部(头部) {
        解头部?.(头部)
      },
      收到块(块) {
        队列.推(块)
      },
      结束() {
        队列.收()
      },
      中止(错误) {
        拒头部?.(错误)
        队列.败(错误)
      },
    }
    在飞.set(id, 待办)

    const 消息: ClientMessage = {
      type: 'request',
      id,
      method,
      path,
      ...(opts?.headers !== undefined ? { headers: opts.headers } : {}),
      ...(opts?.body !== undefined ? { body: toBase64(opts.body) } : {}),
    }
    try {
      await t.send(encodeFramedMessage(消息))
    } catch (错误) {
      const e = 错误 instanceof Error ? 错误 : new Error(String(错误))
      // 只清自己这一项（id 唯一，但别误删未来同 id 的替代者）：迟到响应随即找不到回调。
      if (在飞.get(id) === 待办) 在飞.delete(id)
      待办.中止(e)
      throw e
    }

    const 头部 = await 头部就绪
    return {
      status: 头部.status,
      headers: 头部.headers,
      chunks: 队列.迭代(),
      cancel() {
        在飞.delete(id)
        队列.收()
        void t.send(encodeFramedMessage({ type: 'cancel', id })).catch(() => {})
      },
    }
  }

  const fetch = async (method: string, path: string, opts?: RequestOptions): Promise<FramedResponse> => {
    const 流 = await stream(method, path, opts)
    const 块s: Uint8Array[] = []
    for await (const 块 of 流.chunks) 块s.push(块)
    const 总长 = 块s.reduce((n, b) => n + b.byteLength, 0)
    const body = new Uint8Array(总长)
    let 偏移 = 0
    for (const 块 of 块s) {
      body.set(块, 偏移)
      偏移 += 块.byteLength
    }
    return { status: 流.status, headers: 流.headers, body }
  }

  const close = (): void => {
    if (已关) return
    致命(new Error('客户端已关闭'))
  }

  return { ready, fetch, stream, close, pendingCount: () => 在飞.size }
}
