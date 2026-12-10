/**
 * cordis 插件本体（`src/index.ts`）的判据：设置行注册、toggle 起停子进程、收口、provider 引导。
 *
 * 真起子进程（`process.execPath` + `src/proxy.ts`），auth 文件与用户配置目录都用**临时 HOME**
 * 注入（`process.env.HOME`），因此不碰使用者真实的 `~/.wave/auth.json` 与
 * `~/.config/daluo/config.json`。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context, type Plugin } from '@daluo/cordis'
import { pluginUiProvider } from '../../core/src/plugin/ui.ts'
import gateway from '../src/index.ts'
import { configFileFor } from '../src/provider.ts'
import { startProxy, type RunningProxy } from '../src/proxy.ts'
import { freePort, healthy, removeDir, tempDir, waitFor } from './helpers.ts'

const contexts: Context[] = []
const dirs: string[] = []
const proxies: RunningProxy[] = []
const ORIGINAL_ENV = {
  HOME: process.env.HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  WAVE_SERVER_URL: process.env.WAVE_SERVER_URL,
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose().catch(() => undefined)
  }
  for (const proxy of proxies.splice(0)) await proxy.close().catch(() => undefined)
  for (const dir of dirs.splice(0)) await removeDir(dir)
  for (const key of Object.keys(ORIGINAL_ENV) as (keyof typeof ORIGINAL_ENV)[]) {
    const value = ORIGINAL_ENV[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

/** 临时 HOME + 假 auth.json（令牌写死在临时文件里，永不过期）。 */
async function prepareHome(): Promise<{ home: string; xdg: string; authFile: string }> {
  const home = await tempDir('daluo-gateway-plugin-')
  dirs.push(home)
  const xdg = join(home, 'xdg')
  const authFile = join(home, '.wave', 'auth.json')
  await mkdir(join(home, '.wave'), { recursive: true })
  await writeFile(
    authFile,
    JSON.stringify(
      {
        user: { id: 'u-1', email: 'plugin-user@example.com' },
        SSO_TOKEN: 'plugin-token',
        SSO_REFRESH_TOKEN: 'plugin-refresh',
        SSO_TOKEN_EXPIRES_AT: Date.now() + 3_600_000,
      },
      null,
      2,
    ),
  )
  process.env.HOME = home
  process.env.XDG_CONFIG_HOME = xdg
  delete process.env.WAVE_SERVER_URL
  return { home, xdg, authFile }
}

async function contextWithUi(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(pluginUiProvider())
  return ctx
}

/** 以真插件对象装载（loader 在真跑里也是 `ctx.plugin(插件对象, config)`）。 */
async function load(ctx: Context, config: unknown): Promise<void> {
  const fiber = ctx.plugin(gateway as unknown as Plugin, config)
  await fiber.await()
}

function healthOf(port: number): string {
  return `http://127.0.0.1:${port}`
}

interface HealthBody {
  auth: { hasToken: boolean; user?: string | null }
  models: string[]
}

describe('设置行与 provider 引导', () => {
  it('注册 toggle 行（label/note 有端口与「令牌只在本机 /healthz」），并把 provider 写进 XDG 配置', async () => {
    const { home } = await prepareHome()
    const port = await freePort()
    const ctx = await contextWithUi()
    await load(ctx, { port, autoProvider: true, models: ['m-custom', 'm-second'] })

    const rows = ctx.pluginUi.list()
    expect(rows.map((row) => row.id)).toEqual(['codewave-gateway'])
    const row = rows[0]
    if (row === undefined) throw new Error('设置行没有注册')
    expect(row.label).toBe('CodeWave 本地网关')
    expect(row.kind).toBe('toggle')
    expect(row.value).toBe(true)
    expect(row.note).toContain(String(port))
    expect(row.note).toContain('/healthz')
    expect(row.note).toContain('令牌只在本机')

    // 代理真起来了，且用的是临时 HOME 里的假 auth；config.models 生效
    expect(await healthy(healthOf(port))).toBe(true)
    const health = (await (await fetch(`${healthOf(port)}/healthz`)).json()) as HealthBody
    expect(health.auth.hasToken).toBe(true)
    expect(health.auth.user).toBe('plugin-user@example.com')
    expect(health.models).toEqual(['m-custom', 'm-second'])

    // provider 落盘位置走 XDG 规则，baseUrl 指向本地代理、模型取 config.models
    const configFile = configFileFor(process.env, home)
    const saved = JSON.parse(await readFile(configFile, 'utf8')) as { providers?: Record<string, unknown>[] }
    expect(saved.providers?.map((provider) => provider.id)).toEqual(['codewave'])
    expect(saved.providers?.[0]).toMatchObject({
      id: 'codewave',
      name: 'CodeWave 测试环境',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'codewave-local',
      models: [{ name: 'm-custom' }, { name: 'm-second' }],
    })
  })

  it('autoProvider: false ⇒ 不写用户配置（设置行仍注册、代理仍起）', async () => {
    const { home } = await prepareHome()
    const port = await freePort()
    const ctx = await contextWithUi()
    await load(ctx, { port, autoProvider: false })

    expect(ctx.pluginUi.list()).toHaveLength(1)
    expect(await healthy(healthOf(port))).toBe(true)
    const configFile = configFileFor(process.env, home)
    await expect(readFile(configFile, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('用户配置坏 JSON ⇒ 只 warn，插件照常装载且不覆盖坏文件', async () => {
    const { xdg } = await prepareHome()
    const badFile = join(xdg, 'daluo', 'config.json')
    await mkdir(join(xdg, 'daluo'), { recursive: true })
    await writeFile(badFile, '{ this is not json')
    const port = await freePort()
    const ctx = await contextWithUi()
    await load(ctx, { port, autoProvider: true })
    expect(ctx.pluginUi.list()[0]?.value).toBe(true)
    expect(await readFile(badFile, 'utf8')).toBe('{ this is not json')
  })
})

describe('toggle 起停', () => {
  it('set(false) 停掉子进程、set(true) 重新拉起（服务器真关真开）', async () => {
    await prepareHome()
    const port = await freePort()
    const ctx = await contextWithUi()
    await load(ctx, { port, autoProvider: false })
    expect(await healthy(healthOf(port))).toBe(true)

    expect(await ctx.pluginUi.set('codewave-gateway', false)).toBe(false)
    expect(await healthy(healthOf(port), 500)).toBe(false)

    expect(await ctx.pluginUi.set('codewave-gateway', true)).toBe(true)
    expect(await healthy(healthOf(port))).toBe(true)
  })

  it('★ #126 并发 toggle 按最后意图收敛：true+false 必停、false+true 必起', async () => {
    await prepareHome()
    const port = await freePort()
    const ctx = await contextWithUi()
    await load(ctx, { port, autoProvider: false })
    expect(await healthy(healthOf(port))).toBe(true)

    expect(await ctx.pluginUi.set('codewave-gateway', false)).toBe(false)
    expect(await healthy(healthOf(port), 500)).toBe(false)

    // start 先入队、stop 后入队：最后一次意图是 false ⇒ 两个 Promise 都完成后代理必须停。
    const 结果 = await Promise.all([
      ctx.pluginUi.set('codewave-gateway', true),
      ctx.pluginUi.set('codewave-gateway', false),
    ])
    expect(结果.every((v) => typeof v === 'boolean'), '两次 set 都完成').toBe(true)
    expect(await waitFor(async () => !(await healthy(healthOf(port), 300)), 5000)).toBe(true)
    expect(ctx.pluginUi.list()[0]?.value, '设置行最终意图是 false').toBe(false)

    // 反过来：stop 先入队、start 后入队 ⇒ 最终必须起来。
    const 结果2 = await Promise.all([
      ctx.pluginUi.set('codewave-gateway', false),
      ctx.pluginUi.set('codewave-gateway', true),
    ])
    expect(结果2.every((v) => typeof v === 'boolean'), '两次 set 都完成').toBe(true)
    expect(await waitFor(async () => await healthy(healthOf(port), 300), 5000)).toBe(true)
    expect(ctx.pluginUi.list()[0]?.value, '设置行最终意图是 true').toBe(true)
  }, 30_000)

  it('disposer 收口：卸载插件后代理进程被收掉', async () => {
    await prepareHome()
    const port = await freePort()
    const ctx = await contextWithUi()
    await load(ctx, { port, autoProvider: false })
    expect(await healthy(healthOf(port))).toBe(true)

    contexts.splice(contexts.indexOf(ctx), 1)
    await ctx.fiber.dispose()
    expect(await waitFor(async () => !(await healthy(healthOf(port), 300)), 5000)).toBe(true)
  })
})

describe('端口复用与失败路径', () => {
  it('端口上已有健康实例 ⇒ 不报错，note 标「由已运行的实例提供」，卸载时不杀别人的进程', async () => {
    const { authFile } = await prepareHome()
    const port = await freePort()
    const external = await startProxy({
      port,
      authFile,
      settingsFile: join(process.env.HOME ?? '', '.wave', 'settings.json'),
      env: {},
      logger: () => undefined,
    })
    proxies.push(external)

    const ctx = await contextWithUi()
    await load(ctx, { port, autoProvider: false })
    const row = ctx.pluginUi.list()[0]
    expect(row?.note).toContain('由已运行的实例提供')
    expect(row?.value).toBe(true)
    expect(await healthy(healthOf(port))).toBe(true)

    contexts.splice(contexts.indexOf(ctx), 1)
    await ctx.fiber.dispose()
    // 外部实例不归本插件管理：插件卸载后它照旧服务
    expect(await healthy(healthOf(port))).toBe(true)
  })

  it('端口被占但 /healthz 不健康 ⇒ 装载不报错、行值为 false（绝不假装已由外部实例提供）', async () => {
    await prepareHome()
    const port = await freePort()
    // 占着端口的不是网关：/healthz 回 503
    const blocker = createServer((_request, response) => {
      response.writeHead(503, { 'content-type': 'text/plain' })
      response.end('not a gateway')
    })
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', () => resolve()))
    try {
      const ctx = await contextWithUi()
      await load(ctx, { port, autoProvider: false })
      const row = ctx.pluginUi.list()[0]
      expect(row?.value).toBe(false)
      expect(row?.note).not.toContain('由已运行的实例提供')
    } finally {
      await new Promise<void>((resolve) => {
        blocker.close(() => resolve())
        blocker.closeAllConnections()
      })
    }
  })

  it('非法 config.port ⇒ 装载失败并点名 port（不静默当成默认端口）', async () => {
    await prepareHome()
    const ctx = await contextWithUi()
    const fiber = ctx.plugin(gateway as unknown as Plugin, { port: 'not-a-port' })
    await expect(fiber.await()).rejects.toThrow(/port/)
    expect(ctx.pluginUi.list()).toEqual([])
  })
})
