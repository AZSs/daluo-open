/**
 * 分帧载体适配器（`spec/framed-transport.md` §5）：双向字节流 ↔ 任意 `(Request) => Promise<Response>`。
 *
 * 它是 `spec/web-transport.md:20` 那句「node:http 只是其中一个适配器」的**第二个**适配器：
 * 上层路由（`createDaluoFetch`）对它一无所知，本文件也不认识任何 daluo 概念——
 * 只认识「一个收 `Request` 回 `Response` 的函数」。⇒ 换载体**不动上层**，这正是那条设计目标的验收。
 *
 * 两端形状对称：客户端与载体**都**从 `ByteTransportFactory` 拿传输（`(handlers) => transport`），
 * 所以「谁提供 handlers」不因端而异（上游 `pi/packages/client/src/transport.ts` 同款）。
 */
import { FrameDecoder } from './framing.ts'
import { PROTOCOL_VERSION, decodeMessage, encodeFramedMessage, fromBase64, toBase64 } from './messages.ts'
import type { ProtocolMessage, ServerMessage } from './messages.ts'
import type { ByteTransport, ByteTransportFactory } from './transport.ts'

export interface FramedCarrierOptions {
  /** 载体无关的请求处理器（如 `createDaluoFetch(opts).fetch`）。 */
  fetch(request: Request): Promise<Response>
  /** 本载体的 authority：写进 `host` header，让信任围栏照常工作（`spec/web-transport.md:43`）。 */
  authority: string
  version?: number
}

export interface FramedCarrier {
  close(): void
}

function 描述(错误: unknown): string {
  return 错误 instanceof Error ? 错误.message : String(错误)
}

function 头表(headers: Headers): Record<string, string> {
  const 出: Record<string, string> = {}
  headers.forEach((值, 键) => {
    出[键] = 值
  })
  return 出
}

interface 在飞请求 {
  控制器: AbortController
  读?: ReadableStreamDefaultReader<Uint8Array>
}

export function attachFramedCarrier(工厂: ByteTransportFactory, options: FramedCarrierOptions): FramedCarrier {
  const 版本 = options.version ?? PROTOCOL_VERSION
  const 解码器 = new FrameDecoder()
  const 在飞 = new Map<string, 在飞请求>()
  let 已关 = false
  let 握手过 = false

  // 传输用**一个先建好的 promise** 表达：`工厂` 可能同步回调（真实 socket 会在 attach 前就把数据递过来），
  // 那时若用「赋值给 let」的写法会读到 undefined。promise 在函数声明之前就位 ⇒ 任何时点都能安全引用。
  let 连接解: ((t: ByteTransport) => void) | undefined
  let 连接拒: ((e: Error) => void) | undefined
  const 连接 = new Promise<ByteTransport>((resolve, reject) => {
    连接解 = resolve
    连接拒 = reject
  })
  连接.catch(() => {}) // 没人等它时也不制造 unhandled rejection

  function 关(): void {
    if (已关) return
    已关 = true
    for (const 项 of 在飞.values()) {
      项.控制器.abort()
      void 项.读?.cancel().catch(() => {})
    }
    在飞.clear()
    void 连接
      .then((t) => t.close())
      .catch(() => {})
  }

  function 发(消息: ServerMessage): void {
    void 连接
      .then((t) => t.send(encodeFramedMessage(消息)))
      .catch(() => 关())
  }

  /** 只摘自己那一条：完成/失败的旧请求不得删掉同 id 的新条目。 */
  function 摘除(id: string, 项: 在飞请求): void {
    if (在飞.get(id) === 项) 在飞.delete(id)
  }

  function 取消(id: string): void {
    const 项 = 在飞.get(id)
    if (项 === undefined) return
    摘除(id, 项)
    项.控制器.abort()
    void 项.读?.cancel().catch(() => {})
  }

  async function 跑一次(
    id: string,
    method: string,
    path: string,
    headers?: Record<string, string>,
    body?: string,
  ): Promise<void> {
    // 同一 id 只能有一个在途请求：重复是协议错误 ⇒ 先真正取消首请求，再回一次 fail。
    // 只回 fail 不 abort 会留下一个不可达 fetch，且客户端会误以为原请求失败但服务端仍在跑。
    const 前项 = 在飞.get(id)
    if (前项 !== undefined) {
      在飞.delete(id)
      前项.控制器.abort()
      void 前项.读?.cancel().catch(() => {})
      发({ type: 'fail', id, error: { code: 'duplicate-id', message: `同一请求 id 已在途：${id}` } })
      return
    }
    const 控制器 = new AbortController()
    const 项: 在飞请求 = { 控制器 }
    在飞.set(id, 项)
    /** 出站帧只能由「仍是当前条目且未取消」的请求发：防 cancel→复用 id 后旧请求污染新请求。 */
    const 仍有效 = (): boolean => !控制器.signal.aborted && 在飞.get(id) === 项

    const init: RequestInit = {
      method,
      // `host` 由**本载体**给出（HTTP 适配器取 Host header；自定义载体自行决定——`spec/web-transport.md:43`）。
      headers: { host: options.authority, ...(headers ?? {}) },
      signal: 控制器.signal,
    }
    if (body !== undefined) init.body = fromBase64(body)

    let 应答: Response
    try {
      应答 = await options.fetch(new Request(`http://${options.authority}${path}`, init))
    } catch (错误) {
      const 有效 = 仍有效()
      摘除(id, 项)
      if (!有效) return // 取消/替换是正常路径，不回 fail
      发({ type: 'fail', id, error: { code: 'fetch', message: 描述(错误) } })
      return
    }

    if (!仍有效()) {
      void 应答.body?.cancel().catch(() => {})
      摘除(id, 项)
      return
    }
    发({ type: 'response_start', id, status: 应答.status, headers: 头表(应答.headers) })

    const 读 = 应答.body?.getReader()
    if (读 === undefined) {
      if (仍有效()) 发({ type: 'end', id })
      摘除(id, 项)
      return
    }
    项.读 = 读

    try {
      for (;;) {
        const { done, value } = await 读.read()
        if (!仍有效()) {
          void 读.cancel().catch(() => {})
          摘除(id, 项)
          return
        }
        if (done) break
        if (value !== undefined && value.byteLength > 0) 发({ type: 'chunk', id, data: toBase64(value) })
      }
      if (仍有效()) 发({ type: 'end', id })
      摘除(id, 项)
    } catch (错误) {
      const 有效 = 仍有效()
      摘除(id, 项)
      if (!有效) return // 同上：取消不回 fail
      发({ type: 'fail', id, error: { code: 'stream', message: 描述(错误) } })
    }
  }

  function 处理(消息: ProtocolMessage): void {
    if (!握手过 && 消息.type !== 'hello' && 消息.type !== 'hello_error') {
      // 没过握手就来干活 ⇒ 明确拒（**不装作能服务**；客户端拿到可判定的 fail 而不是悬着）
      if (消息.type === 'request') {
        发({ type: 'fail', id: 消息.id, error: { code: 'no-hello', message: '第一帧必须是 hello' } })
      }
      return
    }
    switch (消息.type) {
      case 'hello':
        if (消息.version !== 版本) {
          发({
            type: 'hello_error',
            error: { code: 'version', message: `版本不符：本载体 ${版本} / 客户端 ${消息.version}` },
          })
          return
        }
        握手过 = true
        发({ type: 'hello', version: 版本 })
        return
      case 'request':
        void 跑一次(消息.id, 消息.method, 消息.path, 消息.headers, 消息.body)
        return
      case 'cancel':
        取消(消息.id)
        return
      default:
        return // 客户端不该发服务端消息；真正的坏帧在上面就抛了
    }
  }

  function 收字节(chunk: Uint8Array): void {
    let 帧s: Uint8Array[]
    try {
      帧s = 解码器.push(chunk)
    } catch {
      关() // 坏帧 ⇒ 关掉这条传输（**不是**让进程炸）
      return
    }
    for (const 帧 of 帧s) {
      let 消息: ProtocolMessage
      try {
        消息 = decodeMessage(帧)
      } catch {
        关()
        return
      }
      处理(消息)
    }
  }

  void (async () => {
    try {
      const t = await 工厂({ onData: 收字节, onClose: 关, onError: 关 })
      if (已关) {
        try {
          t.close()
        } catch {
          /* 已经关了 */
        }
        连接拒?.(new Error('载体已关闭'))
        return
      }
      连接解?.(t)
    } catch (错误) {
      连接拒?.(错误 instanceof Error ? 错误 : new Error(String(错误)))
    }
  })()

  return { close: 关 }
}
