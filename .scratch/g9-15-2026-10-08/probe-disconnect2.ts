/** 临时探针 2：给「谁调了 transport.close() / send 被拒」都打上调用栈。 */
import { attachFramedCarrier } from '../../packages/protocol/src/carrier.ts'
import { createClient } from '../../packages/protocol/src/client.ts'
import { createDuplexPair } from '../../packages/protocol/test/duplex.ts'
import type { ByteTransportFactory } from '../../packages/protocol/src/transport.ts'

const pair = createDuplexPair()

function 包一侧(名: string, 原: ByteTransportFactory): ByteTransportFactory {
  return (handlers) => {
    const t = 原({
      onData: (c) => {
        console.error(`[${名} 收到]`, c.byteLength)
        handlers.onData(c)
      },
      onClose: () => {
        console.error(`[${名} onClose]`)
        handlers.onClose()
      },
      onError: (e) => {
        console.error(`[${名} onError]`, e)
        handlers.onError(e)
      },
    })
    return {
      send: (c) => {
        console.error(`[${名} 发]`, c.byteLength)
        return t.send(c).catch((e: unknown) => {
          console.error(`[${名} 发 被拒]`, e)
          throw e
        })
      },
      close: () => {
        console.error(`[${名} transport.close() 调用栈]\n${new Error().stack}`)
        t.close()
      },
    }
  }
}

const carrier = attachFramedCarrier(包一侧('carrier', pair.left), {
  authority: '127.0.0.1',
  fetch: async (request) => {
    console.error('[fetch]', request.method, request.url)
    return new Response(JSON.stringify({ ok: true }), { status: 201 })
  },
})

const client = createClient({ transport: 包一侧('client', pair.right) })

try {
  const 应答 = await client.fetch('POST', '/chat')
  console.error('[结果]', 应答.status)
} catch (错误) {
  console.error('[失败]', (错误 as Error).message)
}
