import type { LlmClient } from '@daluo/core'
import type { DaluoFetchHandle } from '@daluo/server'
import { describe, expect, it } from 'vitest'

import { createDesktopHost } from '../src/host.ts'

/**
 * 桌面宿主（`spec/web-desktop-shell.md` AC-2/AC-3/AC-6）。
 *
 * 用注入的假句柄验「载体这一层」的语义：请求原样进、响应原样出、流不聚合、收尾幂等。
 * 真服务端（LLM/工具/持久化）不在这里——那是 `daluo web` 既有判据的地盘。
 */
function 假句柄(响应: (request: Request) => Promise<Response>): {
  handle: DaluoFetchHandle
  关闭次数: () => number
} {
  let 次数 = 0
  const handle = {
    fetch: 响应,
    launchToken: 'test-token',
    routes: [],
    runs: {} as never,
    maxBodyBytesFor: () => 1024,
    close: async (): Promise<void> => {
      次数 += 1
    },
  } as unknown as DaluoFetchHandle
  return { handle, 关闭次数: () => 次数 }
}

async function 起宿主(handle: DaluoFetchHandle): Promise<Awaited<ReturnType<typeof createDesktopHost>>> {
  return createDesktopHost({
    cwd: '/tmp',
    env: {},
    webDir: '/tmp/ui-web',
    llm: {} as unknown as LlmClient,
    造句柄: () => handle,
    收孤儿: false,
  })
}

describe('桌面宿主：请求透传与收尾', () => {
  it('[AC-2] 方法 / 请求体原样进，状态 / 头 / 体原样出', async () => {
    const 收到: { 值: Request | null } = { 值: null }
    const { handle } = 假句柄(async (request) => {
      收到.值 = request
      return new Response('{"ok":true}', { status: 201, headers: { 'content-type': 'application/json' } })
    })
    const host = await 起宿主(handle)

    const 响应 = await host.fetch(new Request('http://127.0.0.1/echo?a=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"x":1}',
    }))

    expect(响应.status).toBe(201)
    expect(响应.headers.get('content-type')).toBe('application/json')
    expect(await 响应.text()).toBe('{"ok":true}')
    expect(收到.值).not.toBeNull()
    expect(收到.值?.method).toBe('POST')
    expect(收到.值?.url).toBe('http://127.0.0.1/echo?a=1')
    expect(await 收到.值?.text()).toBe('{"x":1}')
  })

  it('[AC-3] 响应体是流时不被聚合：首块在第二块推入之前就能读到', async () => {
    const 编码 = new TextEncoder()
    let 推第二块: (() => void) | null = null
    const 流 = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(编码.encode('一'))
        推第二块 = () => {
          controller.enqueue(编码.encode('二'))
          controller.close()
        }
      },
    })
    const { handle } = 假句柄(async () => new Response(流, { headers: { 'content-type': 'text/plain' } }))
    const host = await 起宿主(handle)

    const 响应 = await host.fetch(new Request('http://127.0.0.1/stream'))
    const reader = 响应.body?.getReader()
    expect(reader).toBeDefined()

    const 首 = await Promise.race([
      reader!.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('首块被缓冲：流式响应没透传')), 1500)),
    ])
    expect(new TextDecoder().decode(首.value)).toBe('一')

    推第二块!()
    const 次 = await reader!.read()
    expect(new TextDecoder().decode(次.value)).toBe('二')
  })

  it('[AC-6] ★ 重复 dispose 只关一次，且等异步收尾完成', async () => {
    let 关完 = false
    let 关次数 = 0
    const { handle } = 假句柄(async () => new Response('ok'))
    handle.close = async (): Promise<void> => {
      关次数 += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      关完 = true
    }
    const host = await 起宿主(handle)

    await Promise.all([host.dispose(), host.dispose()])
    await host.dispose()

    expect(关次数).toBe(1)
    expect(关完).toBe(true)
  })
})
