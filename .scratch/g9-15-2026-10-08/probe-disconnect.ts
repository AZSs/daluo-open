/** 临时探针：为什么载体提前 `关()` 了。跑法：node --experimental-strip-types <本文件> */
import { attachFramedCarrier } from '../../packages/protocol/src/carrier.ts'
import { createClient } from '../../packages/protocol/src/client.ts'
import { createDuplexPair } from '../../packages/protocol/test/duplex.ts'

const pair = createDuplexPair()
const 原工厂 = pair.left
const 包一层: typeof 原工厂 = (handlers) =>
  原工厂({
    onData: (c) => {
      console.error('[carrier 收到]', c.byteLength, new TextDecoder().decode(c).slice(0, 80))
      handlers.onData(c)
    },
    onClose: () => {
      console.error('[carrier onClose]')
      handlers.onClose()
    },
    onError: (e) => {
      console.error('[carrier onError]', e)
      handlers.onError(e)
    },
  })

const carrier = attachFramedCarrier(包一层, {
  authority: '127.0.0.1',
  fetch: async (request) => {
    console.error('[fetch]', request.method, request.url)
    return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'content-type': 'application/json' } })
  },
})

const 包客户端: typeof pair.right = (handlers) =>
  pair.right({
    onData: (c) => {
      console.error('[client 收到]', c.byteLength, new TextDecoder().decode(c).slice(0, 80))
      handlers.onData(c)
    },
    onClose: () => {
      console.error('[client onClose]')
      handlers.onClose()
    },
    onError: (e) => {
      console.error('[client onError]', e)
      handlers.onError(e)
    },
  })

const client = createClient({ transport: 包客户端 })

try {
  const 应答 = await client.fetch('POST', '/chat')
  console.error('[结果]', 应答.status, new TextDecoder().decode(应答.body))
} catch (错误) {
  console.error('[失败]', 错误)
}
carrier.close()
pair.close()
