import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { parseRange, servePluginJson } from '../src/plugin-page.ts'
import { createDaluoServer } from '../src/server.ts'
import { DEFAULT_STATIC_CSP } from '../src/static.ts'
import { webCsp } from '../src/web.ts'

/**
 * 页面侧插件贡献的载体端（`spec/plugin-page.md`）：`/` 注入脚本、`/plugin-assets` 素材（Range）、
 * `/plugin-data` 动态 JSON。
 *
 * 判据重心在**两处静默失效**：
 * ①**注入位置**——脚本必须写在 React 外壳的**第一个 module script 之前**（P6 前锚点是旧页 `/ui.js`；
 *   覆盖层要抢在页面脚本之前跑，写在后面等于没写）；
 * ②**Range 与路径门**——几十 MB 的视频靠 206 分段取；而 URL 路径里的 `%2e%2e%2f` 是真能穿过
 *   客户端解析的穿越形态，必须逐条红过。
 *
 * **阳性对照写在同一个文件里**：没装页面插件时 `/` 的输出与 CSP 必须**逐字不变**（不注入、不放宽
 * `media-src`）——否则「加了接缝」就变成了「给所有部署悄悄放宽 CSP」。P6 之后「不变」的基准是
 * 新外壳的唯一基线 `webCsp(DEFAULT_STATIC_CSP)`（旧页删了，`/` 的形态变了；差集本身在 web.test.ts 钉住）。
 */

const dirs: string[] = []
async function tempDir(prefix = 'daluo-plugin-page-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const 原env = { DALUO_PLUGINS_FILE: process.env.DALUO_PLUGINS_FILE, DALUO_PLUGINS: process.env.DALUO_PLUGINS }
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  for (const [键, 值] of Object.entries(原env)) {
    if (值 === undefined) delete process.env[键]
    else process.env[键] = 值
  }
})

/** 一个插件：注册同源脚本 + 两个素材挂载（clips / plugin）+ 一个 JSON 端点。 */
async function makeFixture(): Promise<{ cwd: string; 配置: string; 插件目录: string }> {
  const cwd = await tempDir()
  const 插件目录 = join(cwd, 'pkg')
  const clips = join(cwd, 'clips')
  await mkdir(插件目录, { recursive: true })
  await mkdir(clips, { recursive: true })
  await writeFile(join(插件目录, 'boot.js'), 'globalThis.__DEMO__ = 1\n')
  await writeFile(join(插件目录, 'client.js'), 'export default { id: "fixture", apply() {} }\n')
  await writeFile(join(clips, 'clip.mp4'), Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)))
  await writeFile(join(clips, 'empty.mp4'), '')

  const 插件文件 = join(插件目录, 'index.ts')
  await writeFile(
    插件文件,
    `export default {
  name: 'page-fixture',
  inject: ['pluginPage'],
  apply(ctx, config) {
    ctx.effect(() => () => { globalThis.__PAGE_DISPOSED__ = true })
    ctx.pluginPage.script({ id: 'fixture', src: '/plugin-assets/fixture/plugin/boot.js' })
    ctx.pluginPage.assets({ id: 'fixture', mount: 'clips', dir: config.clips })
    ctx.pluginPage.assets({ id: 'fixture', mount: 'plugin', dir: config.pluginDir })
    ctx.pluginPage.json({ id: 'fixture', name: 'boot.json', get: () => ({ clips: ['clip.mp4'], ok: true }) })
    ctx.pluginPage.clientModule({ id: 'fixture', src: '/plugin-assets/fixture/plugin/client.js' })
  },
}
`,
  )
  const 配置 = join(cwd, 'daluo.plugins.ts')
  await writeFile(
    配置,
    `export default [{ id: 'page-fixture', name: ${JSON.stringify(插件文件)}, config: { clips: ${JSON.stringify(clips)}, pluginDir: ${JSON.stringify(插件目录)} } }]\n`,
  )
  return { cwd, 配置, 插件目录 }
}

/**
 * 判据用的**最小 Vite 产物夹具**（`test/fixtures/web-shell/`，提交进仓）：真产物 `packages/web/dist`
 * 是 gitignored，干净克隆没 build 过 web 时 `GET /` 会 500。外壳判据不该被本机构建状态绑架，
 * 起 server 处注入这份同形夹具（`<div id="root">` + `/assets/` module 入口 + 外链 CSS）。
 */
const 判据外壳目录 = join(import.meta.dirname, 'fixtures/web-shell')

async function startServer(cwd: string): Promise<{ base: string; cookie: string; dispose: () => Promise<void>; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false, webDir: 判据外壳目录 })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    // 程序化关闭：`dispose` 是装配级资源（插件 ctx.effect）的显式收口入口
    dispose: () => server.dispose(),
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

async function 取(h: { base: string; cookie: string }, path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${h.base}${path}`, { ...init, headers: { cookie: h.cookie, ...(init.headers ?? {}) } })
}

describe('Range 解析（纯函数）', () => {
  it('★ 单段/后缀/开区间/越界：该 206 的给区间，该 416 的回 null，多段与非 bytes 忽略', () => {
    expect(parseRange(null, 100)).toBeUndefined()
    expect(parseRange('', 100)).toBeUndefined()
    expect(parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 })
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=90-200', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRange('bytes=100-', 100)).toBeNull()
    expect(parseRange('bytes=5-1', 100)).toBeNull()
    expect(parseRange('bytes=-0', 100)).toBeNull()
    expect(parseRange('bytes=0-', 0)).toBeNull()
    // 多段请求按 RFC 9110 §14.2 允许服务端忽略 Range（回整文件）；不是错误
    expect(parseRange('bytes=0-1,3-4', 100)).toBeUndefined()
    expect(parseRange('items=0-1', 100)).toBeUndefined()
  })
})

describe('装载插件后的页面（注入 / 素材 / JSON）', () => {
  it('★ `/` 把脚本注入在 React 外壳的 module script 之前，并按需放宽 media-src；素材与 JSON 端点真能用', async () => {
    const { cwd, 配置 } = await makeFixture()
    process.env.DALUO_PLUGINS_FILE = 配置
    const h = await startServer(cwd)
    try {
      const html = await (await 取(h, '/')).text()
      const 脚本位 = html.indexOf('<script src="/plugin-assets/fixture/plugin/boot.js"></script>')
      expect(脚本位, '注入了插件脚本').toBeGreaterThan(0)
      // P6 的锚点 = Vite 产物的第一个 module script（React 入口）。插件脚本必须排在它**之前**：
      // module 天然 defer，parser-blocking 的插件脚本写在后面就抢不到 React 首帧（契约见 web.ts:93-105）。
      const 锚位 = html.indexOf('<script type="module"')
      expect(锚位, '外壳里必须有 module 脚本（React 入口）').toBeGreaterThan(0)
      expect(脚本位, '插件脚本在 React 入口之前').toBeLessThan(锚位)
      expect(html, '旧页单文件脚本（P6 已删）不该还在').not.toContain('/ui.js')

      const 页面 = await 取(h, '/')
      expect(页面.headers.get('content-security-policy')).toContain("media-src 'self'")
      expect(页面.headers.get('content-security-policy')).toContain("script-src 'self'")

      // 整文件
      const 整 = await 取(h, '/plugin-assets/fixture/clips/clip.mp4')
      expect(整.status).toBe(200)
      expect(整.headers.get('content-type')).toBe('video/mp4')
      expect(整.headers.get('accept-ranges')).toBe('bytes')
      expect(new Uint8Array(await 整.arrayBuffer())).toEqual(new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 256)))

      // 分段
      const 段 = await 取(h, '/plugin-assets/fixture/clips/clip.mp4', { headers: { Range: 'bytes=10-19' } })
      expect(段.status).toBe(206)
      expect(段.headers.get('content-range')).toBe('bytes 10-19/1000')
      expect(段.headers.get('content-length')).toBe('10')
      expect(new Uint8Array(await 段.arrayBuffer())).toEqual(new Uint8Array(Array.from({ length: 10 }, (_, i) => (i + 10) % 256)))

      // 后缀
      const 尾 = await 取(h, '/plugin-assets/fixture/clips/clip.mp4', { headers: { Range: 'bytes=-5' } })
      expect(尾.status).toBe(206)
      expect(尾.headers.get('content-range')).toBe('bytes 995-999/1000')

      // 不可满足
      const 越界 = await 取(h, '/plugin-assets/fixture/clips/clip.mp4', { headers: { Range: 'bytes=9999-' } })
      expect(越界.status).toBe(416)
      expect(越界.headers.get('content-range')).toBe('bytes */1000')

      // 空文件：整文件 200、任何 Range 都 416
      const 空 = await 取(h, '/plugin-assets/fixture/clips/empty.mp4')
      expect(空.status).toBe(200)
      expect((await 取(h, '/plugin-assets/fixture/clips/empty.mp4', { headers: { Range: 'bytes=0-' } })).status).toBe(416)

      // 另一个挂载（插件包自身目录）
      const 脚本 = await 取(h, '/plugin-assets/fixture/plugin/boot.js')
      expect(脚本.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
      expect(await 脚本.text()).toContain('__DEMO__')

      // 动态 JSON
      const 数据 = await 取(h, '/plugin-data/fixture/boot.json')
      expect(数据.status).toBe(200)
      expect(await 数据.json()).toEqual({ clips: ['clip.mp4'], ok: true })
      expect(数据.headers.get('cache-control')).toBe('no-store')
    } finally {
      await h.close()
    }
  })
})

describe('门与失败档（没挂载 / 穿越 / 未知端点 / 未授权）', () => {
  it('★ 未声明挂载 404；编码穿越 400/404；未知 JSON 端点 404；未授权 401', async () => {
    const { cwd, 配置 } = await makeFixture()
    process.env.DALUO_PLUGINS_FILE = 配置
    const h = await startServer(cwd)
    try {
      expect((await 取(h, '/plugin-assets/fixture/nope/clip.mp4')).status).toBe(404)
      expect((await 取(h, '/plugin-assets/other/clips/clip.mp4')).status).toBe(404)
      expect((await 取(h, '/plugin-assets/fixture/clips/missing.mp4')).status).toBe(404)

      // **编码过**的穿越才是真能穿过客户端的形态；`%2e%2e%2f` 解码后是 `../`
      for (const 路径 of [
        '/plugin-assets/fixture/clips/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
        '/plugin-assets/fixture/clips/%2e%2e%2fsecret.txt',
        '/plugin-assets/fixture/clips/%2fetc%2fpasswd',
      ]) {
        const 响应 = await 取(h, 路径)
        expect(响应.status, 路径).toBeGreaterThanOrEqual(400)
        expect(响应.status, 路径).toBeLessThan(500)
      }

      expect((await 取(h, '/plugin-data/fixture/nope.json')).status).toBe(404)
      // 未授权：**凭证先于路径存在性**（反泄漏，spec/web-routing.md 决策 1）
      expect((await fetch(`${h.base}/plugin-assets/fixture/clips/clip.mp4`)).status).toBe(401)
      expect((await fetch(`${h.base}/plugin-data/fixture/boot.json`)).status).toBe(401)
    } finally {
      await h.close()
    }
  })
})

describe('装配级资源收口（服务关闭 ⇒ 插件 ctx.effect 真收）', () => {
  it('★ 关闭服务时插件装配被 dispose；没关之前不触发（否则 spawn 的子进程/监听会成孤儿）', async () => {
    const { cwd, 配置 } = await makeFixture()
    process.env.DALUO_PLUGINS_FILE = 配置
    const h = await startServer(cwd)
    try {
      ;(globalThis as Record<string, unknown>).__PAGE_DISPOSED__ = false
      await 取(h, '/') // 首屏装配（真装载插件）
      expect((globalThis as Record<string, unknown>).__PAGE_DISPOSED__, '没关之前不该触发').toBe(false)
      await h.dispose()
      expect((globalThis as Record<string, unknown>).__PAGE_DISPOSED__, '关掉后必须真收').toBe(true)
    } finally {
      await h.close()
    }
  })
})

describe('阳性对照：没装页面插件时页面逐字不变', () => {
  it('★ 不注入脚本、不放宽 media-src（CSP = 新外壳唯一基线 `webCsp(旧基线)`，一个字节不多）', async () => {
    const { cwd, 配置 } = await makeFixture()
    // 显式给一个空插件表，避免读到跑测试这台机器上的真实用户配置
    process.env.DALUO_PLUGINS_FILE = 配置
    const 空配置 = join(cwd, 'empty.plugins.ts')
    await writeFile(空配置, 'export default []\n')
    process.env.DALUO_PLUGINS_FILE = 空配置
    const h = await startServer(cwd)
    try {
      const 页面 = await 取(h, '/')
      const html = await 页面.text()
      expect(html).not.toContain('/plugin-assets/')
      // P6：`/` 是 React 外壳（Vite 产物 + `webShell` 注入）。没装页面插件时**不注入任何页面脚本**，
      // 外壳本身仍在（挂载点 + 唯一的 module 入口）。
      expect(html).toContain('<div id="root"></div>')
      expect(html).not.toContain('<script src="/plugin-assets/')
      expect(html, '旧页脚本已删').not.toContain('/ui.js')
      const csp = 页面.headers.get('content-security-policy') ?? ''
      expect(csp).not.toContain('media-src')
      // P6 的「逐字不变」= 内建外壳基线经 `webCsp` 的唯一放宽（`style-src 'self'`，外链 CSS 必需；
      // 差集本身在 web.test.ts 逐条钉住）。没插件 ⇒ 一个字节都不多。
      expect(csp).toBe(webCsp(DEFAULT_STATIC_CSP))
    } finally {
      await h.close()
    }
  })
})

describe('servePluginJson 的直接判据（不经过 HTTP 的失败档）', () => {
  it('★ 未注册 → 404；get 抛错 → 500 且带原因（插件 bug 不当成「没这个端点」）', async () => {
    const ctx = new (await import('@daluo/cordis')).Context()
    const { pluginPageProvider } = await import('../../core/src/plugin/page.ts')
    await ctx.plugin(pluginPageProvider())
    ctx.pluginPage.json({ id: 'boom', name: 'x.json', get: () => { throw new Error('插件自己炸了') } })
    expect((await servePluginJson(ctx.pluginPage, 'nope', 'x.json')).status).toBe(404)
    const 坏 = await servePluginJson(ctx.pluginPage, 'boom', 'x.json')
    expect(坏.status).toBe(500)
    expect(((await 坏.json()) as { error: string }).error).toContain('插件自己炸了')
  })
})

describe('客户端插件清单（pluginPage.clientModule，spec/plugin-client.md）', () => {
  it('装了模块 ⇒ 清单给同源 ESM 的 {id,src}（页面运行时据此 import）', async () => {
    const { cwd, 配置 } = await makeFixture()
    process.env.DALUO_PLUGINS_FILE = 配置
    const h = await startServer(cwd)
    try {
      expect(await (await 取(h, '/plugin-client/manifest')).json()).toEqual({
        modules: [{ id: 'fixture', src: '/plugin-assets/fixture/plugin/client.js' }],
      })
    } finally {
      await h.dispose()
      await h.close()
    }
  })

  it('没装插件 ⇒ modules 空表（不伪造成「有一个空模块」）', async () => {
    const cwd = await tempDir()
    const 空配置 = join(cwd, 'plugins.ts')
    await writeFile(空配置, 'export default []\n')
    process.env.DALUO_PLUGINS_FILE = 空配置
    const h = await startServer(cwd)
    try {
      expect(await (await 取(h, '/plugin-client/manifest')).json()).toEqual({ modules: [] })
    } finally {
      await h.dispose()
      await h.close()
    }
  })
})
