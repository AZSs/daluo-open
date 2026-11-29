import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { configFilePath, defaultConfigDir, loadConfig } from '../src/config.ts'
import type { WebSocketLike } from '../src/long-connection.ts'
import {
  apply,
  plugin,
  PLUGIN_NAME,
  type PluginPageSeam,
  type PopoApplyOverrides,
  type PopoChannelHostContext,
  type PopoUiRow,
} from '../src/index.ts'

/**
 * 插件对**假 ctx** 的注册面（真注册表在 `seam.integration.test.ts` 里用真装配验）。
 *
 * 钉住五件：① 8 行设置（含 4 个 text/secret 新行）；② 行 get/set 真落盘（0600）；
 * ③ 状态 JSON 现算且阶段如实（没配凭据 = unconfigured）；④ 配好凭据后**真启动运行时**（注入的
 * 假 fetch/socket 证明走了握手，不连网）；⑤ 注册中途抛 ⇒ 整体回滚；disposer/effect 幂等。
 */

const dirs: string[] = []
const savedXdg = process.env.XDG_CONFIG_HOME
let xdg: string

beforeEach(async () => {
  xdg = await mkdtemp(join(tmpdir(), 'daluo-popo-plugin-'))
  dirs.push(xdg)
  process.env.XDG_CONFIG_HOME = xdg
})
afterEach(async () => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

class FakeSocket implements WebSocketLike {
  readonly sent: string[] = []
  readonly listeners = new Map<string, Array<(event: unknown) => void>>()
  closed = false
  readyState = 1
  binaryType = 'blob'
  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }
  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed = true
  }
}

interface FakeHarness {
  ctx: PopoChannelHostContext
  warnings: string[]
  jsons: { id: string; name: string; get: () => unknown }[]
  rows: PopoUiRow[]
  sockets: FakeSocket[]
  effectDisposers: Array<() => void>
  tokenCalls: () => number
}

function harness(options: { failOnRegister?: number; loggerThrows?: boolean } = {}): FakeHarness & { overrides: PopoApplyOverrides } {
  const jsons: FakeHarness['jsons'] = []
  const rows: PopoUiRow[] = []
  const warnings: string[] = []
  const sockets: FakeSocket[] = []
  const effectDisposers: Array<() => void> = []
  let tokenCalls = 0
  const page: PluginPageSeam = {
    json(entry) {
      jsons.push(entry)
      let done = false
      return () => {
        if (done) return
        done = true
        const index = jsons.findIndex((item) => item === entry)
        if (index >= 0) jsons.splice(index, 1)
      }
    },
  }
  const ui = {
    register(row: PopoUiRow) {
      if (options.failOnRegister !== undefined && rows.length + 1 === options.failOnRegister) {
        throw new Error('注册表拒绝了第 N 行（判据用）')
      }
      rows.push(row)
      let done = false
      return () => {
        if (done) return
        done = true
        const index = rows.findIndex((item) => item === row)
        if (index >= 0) rows.splice(index, 1)
      }
    },
  }
  const effect = (setup: () => (() => void) | void): void => {
    const disposer = setup()
    if (typeof disposer === 'function') effectDisposers.push(disposer)
  }
  const ctx: PopoChannelHostContext = {
    pluginPage: page,
    pluginUi: ui,
    effect,
    logger: {
      warn(...args: unknown[]) {
        if (options.loggerThrows === true) throw new Error('logger 坏了')
        warnings.push(args.map(String).join(' '))
      },
      debug() {},
      info() {},
    },
  }
  const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
    const url = String(input)
    if (url.endsWith('/open-apis/robots/v1/token')) {
      tokenCalls += 1
      return new Response(JSON.stringify({ errcode: 0, data: { accessToken: 'tok', expiresIn: 7200 } }), { status: 200 })
    }
    if (url.endsWith('/open-apis/robots/v1/im/onceToken/get')) {
      return new Response(JSON.stringify({ errcode: 0, data: { onceToken: 'once', robotUid: 'r-1' } }), { status: 200 })
    }
    throw new Error(`用例未预期的请求：${url}`)
  }) as typeof fetch
  const overrides: PopoApplyOverrides = {
    fetchImpl,
    createSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
  }
  return { ctx, warnings, jsons, rows, sockets, effectDisposers, tokenCalls: () => tokenCalls, overrides }
}

const 行 = (h: FakeHarness, suffix: string): PopoUiRow => {
  const row = h.rows.find((item) => item.id === `${PLUGIN_NAME}:${suffix}`)
  if (row === undefined) throw new Error(`找不到设置行 ${suffix}`)
  return row
}

describe('注册面', () => {
  it('恰好 1 个状态 JSON + 8 行设置（text/secret 新行都在）', () => {
    const h = harness()
    apply(h.ctx, {}, h.overrides)
    expect(h.jsons).toHaveLength(1)
    expect(h.jsons[0]).toMatchObject({ id: PLUGIN_NAME, name: 'status.json' })
    expect(h.rows.map((row) => row.kind)).toEqual(['toggle', 'select', 'text', 'secret', 'secret', 'text', 'text', 'secret'])
    expect(h.rows.map((row) => row.id)).toEqual([
      'popo-channel:enabled',
      'popo-channel:transport',
      'popo-channel:app-key',
      'popo-channel:app-secret',
      'popo-channel:aes-key',
      'popo-channel:api-base-url',
      'popo-channel:daluo-base-url',
      'popo-channel:daluo-token',
    ])
  })

  it('行 get/set 真落盘（0600）；没配凭据时状态阶段 = unconfigured，且**不建连接**', async () => {
    const h = harness()
    apply(h.ctx, {}, h.overrides)
    await 行(h, 'app-key').set('ak-123456')
    expect(行(h, 'app-key').get()).toBe('ak-123456')

    const file = configFilePath(defaultConfigDir())
    expect(loadConfig(file).config.appKey).toBe('ak-123456')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readFile(file, 'utf8')).not.toContain('undefined')

    const status = h.jsons[0]!.get() as { phase: string; configured: boolean; config: { appSecretSet: boolean } }
    expect(status.phase).toBe('unconfigured')
    expect(status.configured).toBe(false)
    expect(status.config.appSecretSet).toBe(false)
    expect(h.sockets).toHaveLength(0)
    expect(h.tokenCalls()).toBe(0)
  })
})

describe('生命周期（配置齐 ⇒ 真启动；dispose/effect 收掉）', () => {
  it('★ 填齐凭据 ⇒ 走握手（token + onceToken + socket）；effect 的 disposer 把连接收掉', async () => {
    const h = harness()
    apply(h.ctx, {}, h.overrides)
    await 行(h, 'app-secret').set('as')
    await 行(h, 'app-key').set('ak')

    await vi.waitFor(() => expect(h.sockets).toHaveLength(1))
    expect(h.tokenCalls()).toBe(1)
    const status = h.jsons[0]!.get() as { phase: string; connection: { state: string } | null }
    expect(status.phase).toBe('connecting')
    expect(status.connection).not.toBeNull()

    for (const disposer of h.effectDisposers) disposer()
    expect(h.sockets[0]!.closed).toBe(true)
  })

  it('总开关关掉 ⇒ 不建连接（状态 phase=disabled）', async () => {
    const h = harness()
    apply(h.ctx, {}, h.overrides)
    await 行(h, 'enabled').set(false)
    const status = h.jsons[0]!.get() as { phase: string }
    expect(status.phase).toBe('disabled')
    expect(h.sockets).toHaveLength(0)
  })

  it('注册中途抛 ⇒ 已注册项整体回滚（JSON 与前面几行都不留）', () => {
    const h = harness({ failOnRegister: 3 })
    expect(() => apply(h.ctx, {}, h.overrides)).toThrow(/第 N 行/)
    expect(h.jsons).toHaveLength(0)
    expect(h.rows).toHaveLength(0)
  })

  it('logger 抛错不拖垮插件（日志是旁路）', () => {
    const h = harness({ loggerThrows: true })
    const 坏config = { transport: 'bad-transport' } as unknown as Parameters<typeof apply>[1]
    expect(() => apply(h.ctx, 坏config, h.overrides)).not.toThrow()
    expect(h.rows).toHaveLength(8)
  })
})

describe('插件对象', () => {
  it('name/inject 固定（注册表缺席时停 PENDING 而不是静默什么都不做）', () => {
    expect(plugin.name).toBe(PLUGIN_NAME)
    expect(plugin.inject).toEqual(['pluginUi', 'pluginPage'])
    expect(typeof plugin.apply).toBe('function')
  })
})

/**
 * **让路：装配级判据**（`spec/popo-channel.md` 决策 7 / AC-7）。
 *
 * 纯函数判据（`instance-lock.test.ts` / `status.test.ts`）证明不了「插件真的去抢了锁」——
 * 第一版就漏了这一层：把 `index.ts` 里的抢锁整段删掉，18 条判据**全绿**。
 * 这里用假 ctx 真 `apply`，预先把锁写成「另一个活着的进程持有」，断言：
 * ①**不建连接**（注入的 `createSocket` 一次都没被调）；②状态面是 `held-elsewhere`；
 * ③日志里有一句「让路」（用户排障时看得到）。
 */
describe('让路（AC-7）', () => {
  it('[AC-7] ★ 锁被别人（活 pid）持有 ⇒ 不建连接、状态 held-elsewhere、日志出声', async () => {
    const { writeFile, mkdir } = await import('node:fs/promises')
    const { acquireInstanceLock } = await import('../src/instance-lock.ts')
    // 预置：一个「活着的」持有者（用本进程 pid 之外的号码，判活靠 kill(pid,0) ⇒ 用真存在的 pid）
    const 锁文件 = join(defaultConfigDir(), 'popo-channel.lock')
    await mkdir(defaultConfigDir(), { recursive: true })
    // 用一个真存在但**不是本进程**的 pid：拿 `process.ppid`（vitest worker 的父进程）最稳
    const 别的pid = process.ppid > 0 ? process.ppid : 1
    await writeFile(锁文件, `${JSON.stringify({ pid: 别的pid, startedAt: '2026-11-26T00:00:00.000Z' })}\n`, 'utf8')

    const h = harness()
    const dispose = apply(
      h.ctx,
      { enabled: true, appKey: 'ak', appSecret: 'as' },
      h.overrides,
    )
    // **同步**就断言：`getAccessToken()` 在第一个 await 之前就调了 `fetchImpl`，所以「一次 token 请求
    // 都没发」是能在**同一 tick** 上看见的（第二轮审查 P1-2：只断言 `sockets` 是空断言——建连是异步的）
    expect(h.tokenCalls(), '★ 让路 ⇒ 连取 token 都不该发（同步可见）').toBe(0)
    expect(h.sockets, '★ 让路 ⇒ 一条连接都不许建（这正是重复回复的根）').toHaveLength(0)
    await new Promise((r) => setTimeout(r, 20))
    expect(h.sockets, '★ 等一个 tick 之后仍然一条都没有（排除「只是还没建出来」）').toHaveLength(0)
    const status = h.jsons[0]!.get() as { phase: string; note: string; lastError: string }
    expect(status.phase).toBe('held-elsewhere')
    expect(status.note).toContain('已有另一个 daluo 实例')
    expect(status.lastError, '让路不是错误').toBe('')
    expect(h.warnings.join('\n'), '要让用户/排障者看得到谁在跑').toContain(`pid ${String(别的pid)}`)
    // 收尾：本进程并未持有锁 ⇒ 别把别人的锁删了
    expect(JSON.parse(await readFile(锁文件, 'utf8')).pid).toBe(别的pid)
    dispose() // 收掉让路时的 60s 定时器，别在别的用例里醒来
  })

  it('[AC-7] ★ 没人持有 ⇒ 抢到锁并建连接（正控：别把「抢」修成「永不让连」）', async () => {
    const h = harness()
    apply(h.ctx, { enabled: true, appKey: 'ak', appSecret: 'as' }, h.overrides)
    // 连接是**异步**建的（先取 token 再开 socket）⇒ 等它真建出来
    await vi.waitFor(() => expect(h.sockets.length, '正控：该连的时候要连').toBeGreaterThan(0))
    const status = h.jsons[0]!.get() as { phase: string }
    expect(status.phase).not.toBe('held-elsewhere')
  })

  it('[AC-7] ★ dispose 放锁 ⇒ 下一个进程能接（不靠重启）', async () => {
    const { readFile: rf } = await import('node:fs/promises')
    const h = harness()
    const dispose = apply(h.ctx, { enabled: true, appKey: 'ak', appSecret: 'as' }, h.overrides)
    const 锁文件 = join(defaultConfigDir(), 'popo-channel.lock')
    expect(JSON.parse(await rf(锁文件, 'utf8')).pid, '自己持有').toBe(process.pid)
    dispose()
    await expect(rf(锁文件, 'utf8')).rejects.toThrow()
  })
})

/** 第一轮审查 P1-2：**关通道要放锁**（否则「持有者不收、别人永远让路」）。 */
describe('关通道放锁（AC-7）', () => {
  it('[AC-7] ★ 关掉总开关 ⇒ 锁被放掉（下一个进程能接）', async () => {
    const { readFile: rf } = await import('node:fs/promises')
    const h = harness()
    apply(h.ctx, { enabled: true, appKey: 'ak', appSecret: 'as' }, h.overrides)
    const 锁文件 = join(defaultConfigDir(), 'popo-channel.lock')
    expect(JSON.parse(await rf(锁文件, 'utf8')).pid).toBe(process.pid)

    await 行(h, 'enabled').set(false)
    await expect(rf(锁文件, 'utf8'), '关通道之后不该还攥着锁').rejects.toThrow()
    const status = h.jsons[0]!.get() as { phase: string }
    expect(status.phase).toBe('disabled')
  })

  it('[AC-7] ★ 重新打开 ⇒ 又把锁拿回来（不是「关一次就再也不连」）', async () => {
    const { readFile: rf } = await import('node:fs/promises')
    const h = harness()
    apply(h.ctx, { enabled: true, appKey: 'ak', appSecret: 'as' }, h.overrides)
    await 行(h, 'enabled').set(false)
    await 行(h, 'enabled').set(true)
    const 锁文件 = join(defaultConfigDir(), 'popo-channel.lock')
    expect(JSON.parse(await rf(锁文件, 'utf8')).pid).toBe(process.pid)
    await vi.waitFor(() => expect(h.sockets.length).toBeGreaterThan(0))
  })
})

/**
 * **让路后的有界重试**（第二轮审查 P1-3：`HELD_RETRY_MS` 那段一行判据都没有，改坏也不红）。
 *
 * 为什么要有这条：持有者可能是个**短命进程**（`daluo run` 跑完就退）。没有重试，常驻的 `serve`
 * 会一分钱不收地一直让路，直到有人想起去重启它——那在用户体感上就是「机器人时好时坏」。
 */
describe('让路后的自动接回（AC-9）', () => {
  it('[AC-9] ★ 持有者退出 ⇒ 推进 60s ⇒ 自己抢到锁并建连接（不必重启）', async () => {
    const { mkdir, rm, writeFile: wf } = await import('node:fs/promises')
    const 锁文件 = join(defaultConfigDir(), 'popo-channel.lock')
    await mkdir(defaultConfigDir(), { recursive: true })
    const 别的pid = process.ppid > 0 ? process.ppid : 1
    await wf(锁文件, `${JSON.stringify({ pid: 别的pid, startedAt: '2026-11-26T00:00:00.000Z' })}\n`, 'utf8')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const h = harness()
      apply(h.ctx, { enabled: true, appKey: 'ak', appSecret: 'as' }, h.overrides)
      expect(h.sockets, '先让路').toHaveLength(0)
      expect((h.jsons[0]!.get() as { phase: string }).phase).toBe('held-elsewhere')

      // 那个实例退出了（锁被放掉），本进程在 60s 后的重试里应该抢到
      await rm(锁文件, { force: true })
      // `advanceTimersByTimeAsync`：建连是**异步**的（先取 token 再开 socket），同步版推进不会等
      // 那些 await 落地 ⇒ 断言会在「什么都没发生」上假通过（第一版就踩了这个坑）
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(h.sockets.length, '★ 重试之后要真连上').toBeGreaterThan(0))
      expect((h.jsons[0]!.get() as { phase: string }).phase, '不再是让路').not.toBe('held-elsewhere')
      expect(JSON.parse(await readFile(锁文件, 'utf8')).pid, '锁现在归本进程').toBe(process.pid)
    } finally {
      vi.useRealTimers()
    }
  })

  it('[AC-9] ★ 还没到 60s ⇒ 抢不到（把间隔钉在 60s 上，不是随便一个数）', async () => {
    const { mkdir, rm, writeFile: wf } = await import('node:fs/promises')
    const 锁文件 = join(defaultConfigDir(), 'popo-channel.lock')
    await mkdir(defaultConfigDir(), { recursive: true })
    await wf(锁文件, `${JSON.stringify({ pid: process.ppid > 0 ? process.ppid : 1, startedAt: 'x' })}\n`, 'utf8')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const h = harness()
      apply(h.ctx, { enabled: true, appKey: 'ak', appSecret: 'as' }, h.overrides)
      // **把锁放掉**再推进 59s：间隔若被改成 1s / 5s，这时早就连上了 ⇒ 这条判据会红
      await rm(锁文件, { force: true })
      await vi.advanceTimersByTimeAsync(59_000)
      expect(h.sockets, '59s 时还没到重试点').toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})


/** STOMP / 事件帧（与 long-connection.test.ts 同形；aesKey 留空时事件是明文 JSON）。 */
const 帧 = (command: string, headers: Record<string, string>, body = ''): string =>
  `${command}\n${Object.entries(headers).map(([key, value]) => `${key}:${value}`).join('\n')}\n\n${body}\0`

const 事件帧 = (messageId: string, event: unknown): string =>
  帧('MESSAGE', { destination: '/robots/msg/OpenClaw/r-1', 'message-id': messageId }, JSON.stringify({
    messageId,
    messageType: 'ROBOT_EVENT',
    timestamp: Date.now(),
    data: event,
  }))

/**
 * `V-05` P1-2：**回复路径真走渠道契约**。
 *
 * 用注入 `channelAdapter` + 假 socket 驱动一条真实入站：bridge 的 sendText 依赖必须落到
 * `ChannelAdapter.send`。若 `apply` 退回内联 `api.sendText`（本轮审查点名的退化），这个 spy
 * 收不到调用、断言直接红——这正是「接线」而不是「多导出一个类」的判据。
 */
describe('V-05：POPO 回复路径走渠道契约（apply 真接线）', () => {
  it('入站消息 → 跑一轮 → 回复经注入的 ChannelAdapter.send（conversationId + text）', async () => {
    const h = harness()
    const 发送s: { conversationId: string; text: string }[] = []
    const 渠道 = {
      name: 'spy',
      async send(to: { conversationId: string; text: string }): Promise<void> {
        发送s.push(to)
      },
    }
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      if (url.endsWith('/chat')) {
        return new Response(JSON.stringify({ reply: '契约回复', logFile: 's-1.jsonl' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return h.overrides.fetchImpl!(input, init)
    }) as typeof fetch

    const dispose = apply(
      h.ctx,
      { enabled: true, appKey: 'ak', appSecret: 'as' },
      { ...h.overrides, fetchImpl, channelAdapter: 渠道 },
    )
    try {
      await vi.waitFor(() => expect(h.sockets).toHaveLength(1))
      const socket = h.sockets[0]!
      socket.emit('open', {})
      socket.emit('message', { data: 帧('CONNECTED', {}) })
      await vi.waitFor(() => expect(socket.sent.join('\n')).toContain('SUBSCRIBE'))
      socket.emit('message', {
        data: 事件帧('m-1', { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { sessionId: 'u1', notify: '你好' } }),
      })
      await vi.waitFor(() => expect(发送s).toHaveLength(1))
      expect(发送s[0]).toEqual({ conversationId: 'u1', text: '契约回复' })
    } finally {
      dispose()
    }
  })
})
