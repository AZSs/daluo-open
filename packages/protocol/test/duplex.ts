/**
 * 测试用的内存双工对：把 `ByteTransport` 的三件事（收 / 发 / 断开）在两块缓冲之间接起来。
 *
 * 为什么**真的异步投递**而不是直接透传：真实传输**不保证帧边界**（一次 `send` 可能被对端读成
 * 两个 chunk，反之亦然），而且「收到数据后立刻回一发」是常态。用 microtask 队列排空既保住顺序，
 * 又不会把 `send` 变成递归调用（那会让「跨 chunk」这类性质在测试里永远测不出来）。
 *
 * 它**不是**生产适配器：真正的适配器（unix socket / stdio）由消费方按证据加（`spec/framed-transport.md`
 * 的 Out of Scope）。这里只求把「两端 + 一条字节通道」这个形态摆出来。
 */
import type { ByteTransport, ByteTransportFactory, ByteTransportHandlers } from '../src/index.ts'

interface Side {
  handlers: ByteTransportHandlers | undefined
  queue: Uint8Array[]
  draining: boolean
  closed: boolean
  transport: ByteTransport | undefined
}

export interface DuplexPair {
  /** 左侧：**工厂**（与客户端 / 载体同款，`(handlers) => transport`）。 */
  left: ByteTransportFactory
  /** 右侧：同款工厂。 */
  right: ByteTransportFactory
  /** 两侧一起关掉（用例收尾用）。 */
  close(): void
}

export function createDuplexPair(): DuplexPair {
  const sides: Side[] = [
    { handlers: undefined, queue: [], draining: false, closed: false, transport: undefined },
    { handlers: undefined, queue: [], draining: false, closed: false, transport: undefined },
  ]

  const 排空 = (index: number): void => {
    const side = sides[index]!
    if (side.draining) return
    side.draining = true
    queueMicrotask(() => {
      side.draining = false
      // handlers 还没接上（对端工厂尚未被调用）⇒ 留着，等接上时再排（见下面工厂里那次 排空）。
      if (side.handlers === undefined || side.closed) return
      const chunk = side.queue.shift()
      if (chunk === undefined) return
      side.handlers.onData(chunk)
      if (side.queue.length > 0) 排空(index)
    })
  }

  const 工厂 = (index: number): ByteTransportFactory => (handlers) => {
    const side = sides[index]!
    const peerIndex = index === 0 ? 1 : 0
    side.handlers = handlers
    const transport: ByteTransport = {
      async send(chunk) {
        if (side.closed) return
        sides[peerIndex]!.queue.push(chunk)
        排空(peerIndex)
      },
      close() {
        if (side.closed) return
        side.closed = true
        queueMicrotask(() => {
          if (!sides[peerIndex]!.closed) sides[peerIndex]!.handlers?.onClose()
        })
      },
    }
    side.transport = transport
    排空(index) // 对端在握手之前就发过东西 ⇒ 现在补投
    return transport
  }

  return {
    left: 工厂(0),
    right: 工厂(1),
    close() {
      for (const side of sides) {
        if (side.closed) continue
        side.closed = true
      }
      for (const side of sides) side.handlers?.onClose()
    },
  }
}
