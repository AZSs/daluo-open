import { describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_LONG_CONNECTION,
  PopoLongConnection,
  type Timers,
  type WebSocketLike,
} from '../src/long-connection.ts'
import type { PopoApi } from '../src/popo-api.ts'
import type { PopoEvent } from '../src/popo-crypto.ts'

/**
 * 长连接（WebSocket + STOMP）：用**假 socket / 假定时器**离线跑，不连真 POPO。
 *
 * 判据钉四件：① 握手链路（onceToken → URL 带 auth_token → CONNECT → SUBSCRIBE 到 destination）；
 * ② MESSAGE 帧 → 事件解密/回调；③ 同 messageId 去重；④ stop 断开且不再重连。
 */

class FakeSocket {
  readonly sent: string[] = []
  readonly listeners = new Map<string, Array<(event: unknown) => void>>()
  readyState = 1
  binaryType = 'blob'
  closed = false

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close', { code: 1000, reason: 'closed' })
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

interface FakeTimers extends Timers {
  timeouts: Array<{ handle: number; callback: () => void; ms: number }>
  runAllTimeouts(): void
}

function fakeTimers(): FakeTimers {
  let next = 1
  const timeouts: FakeTimers['timeouts'] = []
  return {
    timeouts,
    setTimeout(callback, ms) {
      const handle = next++
      timeouts.push({ handle, callback, ms })
      return handle
    },
    clearTimeout() {},
    setInterval() {
      return next++
    },
    clearInterval() {},
    runAllTimeouts() {
      const pending = timeouts.splice(0)
      for (const item of pending) item.callback()
    },
  }
}

function fakeApi(): PopoApi {
  return {
    getOnceToken: async () => ({ onceToken: 'once-1', robotUid: 'r-1' }),
    invalidateToken: () => undefined,
  } as unknown as PopoApi
}

const 连接 = (options: {
  sockets: FakeSocket[]
  onEvent?: (event: PopoEvent) => void
  timers?: Timers
}): PopoLongConnection =>
  new PopoLongConnection({
    config: DEFAULT_LONG_CONNECTION,
    api: fakeApi(),
    aesKey: '',
    onEvent: options.onEvent ?? (() => undefined),
    createSocket: (url) => {
      const socket = new FakeSocket()
      options.sockets.push(socket)
      expect(url).toContain('/stomp?')
      expect(url).toContain('auth_type=ROBOT_ONCE_TOKEN')
      expect(url).toContain('auth_token=once-1')
      return socket as unknown as WebSocketLike
    },
    ...(options.timers === undefined ? {} : { timers: options.timers }),
  })

const 帧 = (command: string, headers: Record<string, string>, body = ''): string =>
  `${command}\n${Object.entries(headers).map(([key, value]) => `${key}:${value}`).join('\n')}\n\n${body}\0`

const 事件帧 = (messageId: string, event: unknown): string =>
  帧('MESSAGE', { destination: '/robots/msg/OpenClaw/r-1', 'message-id': messageId }, JSON.stringify({
    messageId,
    messageType: 'ROBOT_EVENT',
    timestamp: Date.now(),
    data: event,
  }))

describe('长连接', () => {
  it('★ 握手：CONNECT → CONNECTED → SUBSCRIBE 到 <前缀>/<robotUid>；状态 connected', async () => {
    const sockets: FakeSocket[] = []
    const connection = 连接({ sockets })
    connection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const socket = sockets[0]!

    socket.emit('open', {})
    expect(socket.sent[0]).toContain('CONNECT\n')
    socket.emit('message', { data: 帧('CONNECTED', { version: '1.2' }) })
    await vi.waitFor(() => expect(socket.sent.join('\n')).toContain('SUBSCRIBE'))
    expect(socket.sent.join('\n')).toContain('/robots/msg/OpenClaw/r-1')
    expect(connection.status).toMatchObject({ state: 'connected', connected: true, robotUid: 'r-1' })
    connection.stop()
  })

  it('MESSAGE 帧 → 事件回调；同 messageId 去重（第二次不再回调）', async () => {
    const sockets: FakeSocket[] = []
    const events: PopoEvent[] = []
    const connection = 连接({ sockets, onEvent: (event) => events.push(event) })
    connection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const socket = sockets[0]!
    socket.emit('open', {})
    socket.emit('message', { data: 帧('CONNECTED', {}) })

    const event = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { sessionId: 'u1', notify: 'hi' } }
    socket.emit('message', { data: 事件帧('m-1', event) })
    await vi.waitFor(() => expect(events).toHaveLength(1))
    socket.emit('message', { data: 事件帧('m-1', event) })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual(event)
    connection.stop()
  })

  it('stop：状态 stopped、socket 关闭、不再重连（没有待执行的 timeout）', async () => {
    const sockets: FakeSocket[] = []
    const timers = fakeTimers()
    const connection = 连接({ sockets, timers })
    connection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    connection.stop()
    expect(connection.status.state).toBe('stopped')
    expect(sockets[0]!.closed).toBe(true)
    expect(timers.timeouts).toHaveLength(0)
  })

  it('断线 → 按退避重连（下一次 getOnceToken/new socket），stop 后不再重连', async () => {
    const sockets: FakeSocket[] = []
    const timers = fakeTimers()
    const connection = 连接({ sockets, timers })
    connection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    sockets[0]!.emit('close', { code: 1006 })
    expect(connection.status.state).toBe('reconnecting')
    expect(timers.timeouts.length).toBeGreaterThan(0)
    timers.runAllTimeouts()
    await vi.waitFor(() => expect(sockets.length).toBeGreaterThanOrEqual(2))
    connection.stop()
  })
})
