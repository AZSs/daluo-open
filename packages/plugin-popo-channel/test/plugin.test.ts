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
  closed = false
  readyState = 1
  binaryType = 'blob'
  addEventListener(): void {}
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
