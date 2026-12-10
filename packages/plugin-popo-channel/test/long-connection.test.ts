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
  onEvent?: (event: PopoEvent, meta?: { messageId?: string }) => void
  timers?: Timers
  /** 覆盖 token 客户端（迟到 token / 重配竞态的判据要自己控制落定时机）。 */
  api?: PopoApi
}): PopoLongConnection =>
  new PopoLongConnection({
    config: DEFAULT_LONG_CONNECTION,
    api: options.api ?? fakeApi(),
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

  it('★ #128 把平台 messageId 透传给 onEvent（桥按它做重投幂等）', async () => {
    const sockets: FakeSocket[] = []
    const metas: Array<{ messageId?: string } | undefined> = []
    const connection = 连接({ sockets, onEvent: (_event, meta) => metas.push(meta) })
    connection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const socket = sockets[0]!
    socket.emit('open', {})
    socket.emit('message', { data: 帧('CONNECTED', {}) })
    const event = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { sessionId: 'u1', notify: 'meta' } }
    socket.emit('message', { data: 事件帧('m-meta', event) })
    await vi.waitFor(() => expect(metas).toHaveLength(1))
    expect(metas[0], 'messageId 是平台重投的稳定身份，必须传到桥').toEqual({ messageId: 'm-meta' })
    connection.stop()
  })

  it('★ #151 畸形/过期首帧不消费 messageId，合法重推仍回调', async () => {
    const sockets: FakeSocket[] = []
    const events: PopoEvent[] = []
    const connection = 连接({ sockets, onEvent: (event) => events.push(event) })
    connection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const socket = sockets[0]!
    socket.emit('open', {})
    socket.emit('message', { data: 帧('CONNECTED', {}) })

    const event = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { sessionId: 'u1', notify: 'retry-ok' } }
    // 畸形首帧：data 认不出 ⇒ decodeEventPayload=null，不得占用 messageId
    socket.emit('message', { data: 事件帧('m-bad', { nope: true }) })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(events).toHaveLength(0)
    socket.emit('message', { data: 事件帧('m-bad', event) })
    await vi.waitFor(() => expect(events).toHaveLength(1))

    // 过期首帧：同样不得占用 messageId
    const expired = 帧('MESSAGE', { destination: '/robots/msg/OpenClaw/r-1', 'message-id': 'm-old' }, JSON.stringify({
      messageId: 'm-old',
      messageType: 'ROBOT_EVENT',
      timestamp: Date.now() - 31 * 60 * 1000,
      data: event,
    }))
    socket.emit('message', { data: expired })
    socket.emit('message', { data: 事件帧('m-old', event) })
    await vi.waitFor(() => expect(events).toHaveLength(2))

    // 成功后才进入去重：同 ID 再次合法重推不再回调
    socket.emit('message', { data: 事件帧('m-bad', event) })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(events).toHaveLength(2)
    connection.stop()
  })

  it('★ #151 onEvent 同步抛错/异步 reject 不占 messageId，合法重推仍回调', async () => {
    const sockets: FakeSocket[] = []
    let syncAttempts = 0
    const syncEvents: PopoEvent[] = []
    const syncConnection = 连接({
      sockets,
      onEvent: (event) => {
        syncAttempts++
        if (syncAttempts === 1) throw new Error('同步处理失败')
        syncEvents.push(event)
      },
    })
    syncConnection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const syncSocket = sockets[0]!
    syncSocket.emit('open', {})
    syncSocket.emit('message', { data: 帧('CONNECTED', {}) })
    const event = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { sessionId: 'u1', notify: 'retry' } }
    syncSocket.emit('message', { data: 事件帧('m-sync-fail', event) })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(syncAttempts).toBe(1)
    syncSocket.emit('message', { data: 事件帧('m-sync-fail', event) })
    await vi.waitFor(() => expect(syncEvents).toHaveLength(1))
    expect(syncAttempts, '同步失败后必须允许同 ID 重试').toBe(2)
    syncConnection.stop()

    const sockets2: FakeSocket[] = []
    let asyncAttempts = 0
    const asyncEvents: PopoEvent[] = []
    const asyncConnection = 连接({
      sockets: sockets2,
      onEvent: async (event) => {
        asyncAttempts++
        if (asyncAttempts === 1) throw new Error('异步处理失败')
        asyncEvents.push(event)
      },
    })
    asyncConnection.start()
    await vi.waitFor(() => expect(sockets2).toHaveLength(1))
    const asyncSocket = sockets2[0]!
    asyncSocket.emit('open', {})
    asyncSocket.emit('message', { data: 帧('CONNECTED', {}) })
    asyncSocket.emit('message', { data: 事件帧('m-async-fail', event) })
    await vi.waitFor(() => expect(asyncAttempts).toBe(1))
    asyncSocket.emit('message', { data: 事件帧('m-async-fail', event) })
    await vi.waitFor(() => expect(asyncEvents).toHaveLength(1))
    expect(asyncAttempts, '异步 reject 后必须允许同 ID 重试').toBe(2)
    asyncConnection.stop()
  })

  it('★ #151 首个合法事件处理中时的同 ID 重推，首个失败后会重试', async () => {
    const sockets: FakeSocket[] = []
    let attempts = 0
    let 拒绝首个!: (e: Error) => void
    const events: PopoEvent[] = []
    const connection = 连接({
      sockets,
      onEvent: (event) => {
        attempts++
        if (attempts === 1) return new Promise<void>((_resolve, reject) => { 拒绝首个 = reject })
        events.push(event)
        return undefined
      },
    })
    connection.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    const socket = sockets[0]!
    socket.emit('open', {})
    socket.emit('message', { data: 帧('CONNECTED', {}) })
    const event = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { sessionId: 'u1', notify: 'in-flight-retry' } }
    socket.emit('message', { data: 事件帧('m-inflight', event) })
    await vi.waitFor(() => expect(attempts).toBe(1))
    socket.emit('message', { data: 事件帧('m-inflight', event) }) // 首个仍在处理中
    await new Promise((r) => setTimeout(r, 5))
    expect(attempts, '首个未结束前，同 ID 重推不能立刻重入').toBe(1)
    拒绝首个(new Error('首个处理失败'))
    await vi.waitFor(() => expect(attempts).toBe(2))
    expect(events).toHaveLength(1)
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

  /**
   * 回归（2026-11-25，真机缺陷）：`daluo tools` 装完插件、把目录打完**却不退出**（exit 124）。
   *
   * 根因不在宿主「忘了 dispose」（`tools.ts` 已 `await plugins.dispose()`），而在 `connect()`：
   * `start()` 会立刻发起一次 `getOnceToken()` 网络往返，而一次性命令往往在这之前就 dispose。
   * 旧实现 `await` 之后**不重查 `stopped`** ⇒ token 迟到时照样 `createSocket()`，那个 socket
   * 已经没人负责关闭，它 ref 着事件循环 ⇒ 命令做完也不退（与 `postmortem/0011` 的
   * 「后台任务用 libuv 句柄替进程决定寿命」同一类：**句柄寿命没跟着生命周期走**）。
   */
  it('★ stop 落在 token 未落定时：token 迟到后不再建 socket（一次性命令不被吊住）', async () => {
    const sockets: FakeSocket[] = []
    let release: (value: { onceToken: string; robotUid: string }) => void = () => undefined
    const api = {
      getOnceToken: () =>
        new Promise<{ onceToken: string; robotUid: string }>((resolve) => {
          release = resolve
        }),
      invalidateToken: () => undefined,
    } as unknown as PopoApi
    const connection = 连接({ sockets, api })
    connection.start()
    connection.stop()
    release({ onceToken: 'once-1', robotUid: 'r-1' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(
      sockets,
      'stop 之后迟到的 token 不该再建 socket——建了就等于泄漏一个永不关闭的连接，事件循环永远不空',
    ).toHaveLength(0)
  })

  it('★ stop 后立刻重配（start）：上一轮的迟到 token 不建 socket，只有新一轮建', async () => {
    const sockets: FakeSocket[] = []
    const pending: Array<(value: { onceToken: string; robotUid: string }) => void> = []
    const api = {
      getOnceToken: () =>
        new Promise<{ onceToken: string; robotUid: string }>((resolve) => {
          pending.push(resolve)
        }),
      invalidateToken: () => undefined,
    } as unknown as PopoApi
    const connection = 连接({ sockets, api })
    connection.start() // 第一轮：token 挂起
    connection.stop() // 设置改了 ⇒ stopRuntime
    connection.start() // 立刻按新配置重连：第二轮 token 挂起
    pending[0]!({ onceToken: 'once-1', robotUid: 'r-1' }) // 旧 token 迟到
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sockets, '上一轮（已 stop）的 token 不该建 socket').toHaveLength(0)
    pending[1]!({ onceToken: 'once-1', robotUid: 'r-1' })
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    connection.stop()
  })
})
