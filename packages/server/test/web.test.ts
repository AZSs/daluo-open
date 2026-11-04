import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { DEFAULT_STATIC_CSP } from '../src/static.ts'
import { resolveWebDir, webCsp } from '../src/web.ts'

/**
 * Vite 前端的载体接入（`spec/web-frontend.md` 决策 3 的 P0–P5 共存形态）：`GET /` 出注入后的产物外壳、
 * `GET /assets/:file` 出带 hash 的静态资源（旧页（`/ui.js`、`page.js`）已删。
 *
 * 判据重心在**五处静默失效**：
 * ①**注入位置**——主题 `<style>` 与插件脚本必须落在第一个 module script **之前**（插件覆盖层抢首帧；
 *   写在后面等于没写）；
 * ②**CSP 按需**——没装页面素材时与旧 `/` **逐字同一串**（加接缝 ≠ 给所有部署悄悄放宽 `media-src`）；
 * ③**外壳不缓存**——`/` 是 `no-store`（「重装后刷新还是旧界面」那条老 bug 的防线）；
 * ④**路径门**——`%2e%2e%2f` 这类编码穿越是真能穿过客户端解析的形态，必须逐条红过；
 * ⑤**fail loud**——缺 `index.html` 时 500 且**说清缺哪个 + 最可能的原因**（不许退化成空白页）。
 *
 * 产物目录由 `webDir` 注入临时目录（**不依赖本机先跑过 `vite build`**，同 `configHome` 那条先例）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做。 */
const savedUserProfile = process.env.USERPROFILE
const savedXdg = process.env.XDG_CONFIG_HOME
const savedPluginsFile = process.env.DALUO_PLUGINS_FILE
const savedPlugins = process.env.DALUO_PLUGINS

afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
  for (const [键, 值] of Object.entries({ DALUO_PLUGINS_FILE: savedPluginsFile, DALUO_PLUGINS: savedPlugins })) {
    if (值 === undefined) delete process.env[键]
    else process.env[键] = 值
  }
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(prefix = 'daluo-web-'): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  dirs.push(dir)
  return dir
}

/** 把 `HOME` / `XDG_CONFIG_HOME` 指到临时目录（主题文件与用户设置都不许落到真机上）。 */
async function isolateHome(): Promise<string> {
  const home = join(await tempDir('daluo-web-home-'), 'home')
  await mkdir(home, { recursive: true })
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.XDG_CONFIG_HOME = join(home, '.config')
  return home
}

const 产物BUNDLE = 'globalThis.__WEB_BUNDLE__ = 1\n'
const 产物CSS = '#root{color:rgb(1,2,3)}\n'
const 越界标记 = 'TOP_SECRET_OUTSIDE_ASSETS'

/**
 * 手造一份 Vite 产物目录（形状照 `vite build` 的真实输出）：
 * `index.html`（**module script 在 stylesheet 之前**——Vite 7 的实际顺序）+ `assets/index-<hash>.{js,css}`；
 * 目录里另放一个 `secret.txt` 当「界外的真文件」，穿越用例要证明它读不到。
 */
async function makeWebDir(options: { index?: string } = {}): Promise<string> {
  const webDir = await tempDir('daluo-web-dist-')
  await mkdir(join(webDir, 'assets'), { recursive: true })
  await writeFile(
    join(webDir, 'index.html'),
    options.index
      ?? '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><title>fixture web</title>\n'
        + '<script type="module" crossorigin src="/assets/index-TESTHASH.js"></script>\n'
        + '<link rel="stylesheet" crossorigin href="/assets/index-TESTHASH.css">\n'
        + '</head><body><div id="root"></div><p id="web-fixture-marker">fixture</p></body></html>\n',
  )
  await writeFile(join(webDir, 'assets', 'index-TESTHASH.js'), 产物BUNDLE)
  await writeFile(join(webDir, 'assets', 'index-TESTHASH.css'), 产物CSS)
  await writeFile(join(webDir, 'secret.txt'), 越界标记)
  return webDir
}

/**
 * 一个页面侧插件（`spec/plugin-page.md`）：注册同源脚本，`withAssets` 时再挂一个素材目录
 * （`media-src` 的按需判据要两种装配各验一次）。
 */
async function makeFixture(withAssets: boolean): Promise<{ cwd: string; 配置: string }> {
  const cwd = await tempDir()
  const 插件目录 = join(cwd, 'pkg')
  const clips = join(cwd, 'clips')
  await mkdir(插件目录, { recursive: true })
  await mkdir(clips, { recursive: true })
  await writeFile(join(插件目录, 'boot.js'), 'globalThis.__WEB_INJECTED__ = 1\n')
  const 插件文件 = join(插件目录, 'index.ts')
  await writeFile(
    插件文件,
    `export default {
  name: 'web-fixture',
  inject: ['pluginPage'],
  apply(ctx, config) {
    ctx.pluginPage.script({ id: 'fixture', src: '/plugin-assets/fixture/plugin/boot.js' })
    ${withAssets ? "ctx.pluginPage.assets({ id: 'fixture', mount: 'clips', dir: config.clips })" : ''}
  },
}
`,
  )
  const 配置 = join(cwd, 'daluo.plugins.ts')
  await writeFile(
    配置,
    `export default [{ id: 'web-fixture', name: ${JSON.stringify(插件文件)}, config: { clips: ${JSON.stringify(clips)} } }]\n`,
  )
  process.env.DALUO_PLUGINS_FILE = 配置
  delete process.env.DALUO_PLUGINS
  return { cwd, 配置 }
}

/** 无关的假 LLM（这两个端点不跑会话；`guardian: false` 避免多一次装配）。 */
function fakeLlm(): LlmClient {
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch)
}

interface 句柄 {
  base: string
  cookie: string
  close: () => Promise<void>
}

async function startServer(input: { cwd: string; webDir?: string; ui?: boolean }): Promise<句柄> {
  const server = createDaluoServer({
    llm: fakeLlm(),
    cwd: input.cwd,
    guardian: false,
    ...(input.webDir !== undefined ? { webDir: input.webDir } : {}),
    ...(input.ui !== undefined ? { ui: input.ui } : {}),
  })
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
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

async function 取(h: 句柄, path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${h.base}${path}`, { ...init, headers: { cookie: h.cookie, ...(init.headers ?? {}) } })
}

/**
 * 注入位置的公共断言（两个锚点各管一件事）：
 * ①插件脚本在**第一个 module script 之前**（覆盖层抢首帧，parser-blocking 才有意义）；
 * ②主题 `<style>` 在 `</head>` 之前、且在页面自带 `<link rel="stylesheet">` **之后**
 *   （Vite 7 把 script 排在 link 前；暗色 token 与 page.css 同特异性 ⇒ 靠后的赢，用户优先）。
 */
function 断言注入顺序(html: string): void {
  const 脚本锚 = html.indexOf('<script type="module"')
  expect(脚本锚, '产物外壳里必须有 module script（插件脚本注入点）').toBeGreaterThan(0)
  const 主题位 = html.indexOf('<style id="user-theme">')
  expect(主题位, '主题 style 注入了').toBeGreaterThan(-1)
  expect(主题位, '主题 style 在 </head> 之前').toBeLessThan(html.indexOf('</head>'))
  const 样式表位 = html.indexOf('<link rel="stylesheet"')
  if (样式表位 >= 0) expect(主题位, '主题 style 在页面样式之后（用户暗色 token 才能赢）').toBeGreaterThan(样式表位)
  const 脚本位 = html.indexOf('<script src="/plugin-assets/fixture/plugin/boot.js"></script>')
  expect(脚本位, '插件脚本注入了').toBeGreaterThan(-1)
  expect(脚本位, '插件脚本在第一个 module script 之前（覆盖层抢首帧）').toBeLessThan(脚本锚)
}

describe('dist 目录解析（源码态 / 覆盖值）', () => {
  it('★ 源码态缺省 = `<repo>/packages/web/dist`；`webDir` 覆盖值按 cwd 解析成绝对路径；空串是配置错误', () => {
    const 缺省 = resolveWebDir()
    expect(isAbsolute(缺省), '缺省必须解析成绝对路径').toBe(true)
    expect(缺省.endsWith(join('packages', 'web', 'dist')), `源码态应指向 packages/web/dist，实到 ${缺省}`).toBe(true)
    const 覆盖 = resolveWebDir('packages/web/dist')
    expect(isAbsolute(覆盖)).toBe(true)
    expect(覆盖).toBe(resolve('packages/web/dist'))
    expect(() => resolveWebDir('   '), '空字符串不许被 resolve 成 cwd').toThrow(/webDir/)
  })
})

describe('webCsp（新前端的 CSP 差集）', () => {
  it('★ 放宽且只放宽三条：style-src/img-src 加 self、frame-src 加 self（同源 /file/raw 图片 + PDF 预览）；其余逐字不动', () => {
    const csp = webCsp(DEFAULT_STATIC_CSP)
    expect(csp).toContain("style-src 'self' 'unsafe-inline'")
    expect(csp).not.toContain("style-src 'unsafe-inline';")
    // 模块 10 P1：图片预览走同源 /file/raw，所以页面 CSP 必须放行 img-src 'self'（data: 保留给 favicon）
    expect(csp).toContain("img-src 'self' data:")
    // 模块 10 P2：PDF 预览用同源 `<iframe src="/file/raw?path=…pdf">`，受 frame-src 管
    // （未显式设置时回落到 default-src 'none' ⇒ 实测被拦，见 spec/web-files.md 决策 8 的 PDF 段）。
    expect(csp, 'PDF 预览要 iframe ⇒ frame-src 必须放行同源').toContain("frame-src 'self'")
    // 只加 iframe 这一条：`<embed>` 那条路要再放宽 `object-src`，没必要（客户端用 iframe）
    expect(csp, '不为 <embed> 多放宽 object-src').not.toContain('object-src')
    // 除了这三段，其余逐字相同（翻面：谁把旧值塞回来，这里立刻不相等）
    const 还原 = csp
      .replace("style-src 'self' 'unsafe-inline'", "style-src 'unsafe-inline'")
      .replace("img-src 'self' data:", 'img-src data:')
      .replace("; frame-src 'self'", '')
    expect(还原, '除三处放宽外必须逐字回到基线（放宽面不许悄悄扩大）').toBe(DEFAULT_STATIC_CSP)
    // 显式翻面：`webCsp` 的返回值不能是「旧值原样」（旧值 = 只做 style/img 两条的 P1 形态）
    expect(csp).not.toBe(DEFAULT_STATIC_CSP)
  })

  it('基线里找不到锚点 ⇒ 抛错（静默 replace 失败会让样式/图片/PDF 悄悄全被拦）', () => {
    expect(() => webCsp("default-src 'none'")).toThrow(/style-src/)
    // img-src 锚点缺失（P1 图片预览靠它）
    expect(() => webCsp("default-src 'none'; style-src 'unsafe-inline'")).toThrow(/img-src/)
    // frame-src 的插入锚点缺失（P2 PDF 预览靠它）——基线的 `default-src 'none'` 是它
    expect(() => webCsp("style-src 'unsafe-inline'; img-src data:")).toThrow(/default-src/)
  })
})

describe('GET /（React 外壳 + 注入）', () => {
  it('★ 200 + 主题 style 与插件脚本都注入在第一个 module script 之前；CSP 按需 media-src；no-store', async () => {
    const home = await isolateHome()
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(join(home, '.config', 'daluo', 'theme.css'), '--daluo-accent: rgb(18, 52, 86);\n')
    const { cwd } = await makeFixture(true)
    const webDir = await makeWebDir()
    const h = await startServer({ cwd, webDir })
    try {
      const r = await 取(h, '/')
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(r.headers.get('cache-control'), '外壳 URL 无版本指纹 ⇒ 不许缓存').toBe('no-store')
      expect(r.headers.get('x-content-type-options')).toBe('nosniff')
      const html = await r.text()
      断言注入顺序(html)
      // 主题 CSS 逐字（`themeStyleTag` 生成的外壳 + 用户 token）
      expect(html).toContain('<style id="user-theme">:root[data-theme]{ --daluo-accent: rgb(18, 52, 86); }</style>')
      // 原产物的内容原样保留（注入不是整页替换）
      expect(html).toContain('/assets/index-TESTHASH.js')
      expect(html).toContain('id="web-fixture-marker"')
      // 装了页面素材挂载 ⇒ CSP 才追加 media-src；script-src 不放宽
      const csp = r.headers.get('content-security-policy') ?? ''
      // ★ 外链样式表必须放行（真跑抓到的：旧 CSP 只给 'unsafe-inline'，Vite 的 <link rel=stylesheet> 被拒 ⇒ 整页无 CSS）
      expect(csp, 'Vite 的 CSS 是外链文件，style-src 必须有 self').toContain("style-src 'self' 'unsafe-inline'")
      expect(csp, 'script-src 一个字不放宽').toContain("script-src 'self'")
      expect(csp).toContain(`media-src 'self'`)
      expect(csp.startsWith(webCsp(DEFAULT_STATIC_CSP))).toBe(true)
      // P6：`/` 就是这份外壳（旧页已删，`/ui.js` 不再存在——路由摘表后落到根静态面/404）
      expect((await 取(h, '/ui.js')).status).toBe(404)
    } finally {
      await h.close()
    }
  })

  it('★ 阳性对照：没装素材挂载 ⇒ 不注入素材、CSP 与旧 `/` 逐字同一串（不追加 media-src）', async () => {
    await isolateHome()
    const { cwd } = await makeFixture(false)
    const webDir = await makeWebDir()
    const h = await startServer({ cwd, webDir })
    try {
      const r = await 取(h, '/')
      expect(r.status).toBe(200)
      expect(r.headers.get('content-security-policy')).toBe(webCsp(DEFAULT_STATIC_CSP))
      const html = await r.text()
      断言注入顺序(html)
      expect(html).not.toContain('media-src')
    } finally {
      await h.close()
    }
  })
})

describe('GET /assets/:file（真资源面）', () => {
  it('★ 200 + MIME 按扩展名 + 一年 immutable 长缓存 + nosniff；缺文件 404', async () => {
    await isolateHome()
    const { cwd } = await makeFixture(false)
    const webDir = await makeWebDir()
    const h = await startServer({ cwd, webDir })
    try {
      const js = await 取(h, '/assets/index-TESTHASH.js')
      expect(js.status).toBe(200)
      expect(js.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
      expect(js.headers.get('cache-control'), '带 hash 的产物可长缓存').toBe('public, max-age=31536000, immutable')
      expect(js.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await js.text()).toBe(产物BUNDLE)

      const css = await 取(h, '/assets/index-TESTHASH.css')
      expect(css.status).toBe(200)
      expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8')
      expect(await css.text()).toBe(产物CSS)

      expect((await 取(h, '/assets/nope.js')).status, '门过了但没这个文件').toBe(404)
      expect((await 取(h, '/assets/')).status, '空段不匹配').toBe(404)
      expect((await 取(h, '/assets/foo/bar.js')).status, '产物是平铺的，多段不匹配').toBe(404)
    } finally {
      await h.close()
    }
  })
})

describe('路径门（穿越）', () => {
  it('★ 编码穿越 `%2e%2e%2f` 等一律 400/404（绝不 200、绝不 500），界外真文件读不到', async () => {
    await isolateHome()
    const { cwd } = await makeFixture(false)
    const webDir = await makeWebDir()
    const h = await startServer({ cwd, webDir })
    try {
      const 穿越形态 = [
        '/assets/%2e%2e%2fsecret.txt', // 解码后 ../secret.txt（段内含 /）
        '/assets/..%2fsecret.txt',
        '/assets/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
        '/assets/%2fetc%2fpasswd', // 解码后段首 /
        '/assets/%00x', // NUL
        '/assets/a%2Fb.js', // 解码后含 /
        '/assets/%2e%2e%2f%2e%2e%2fWEB-BUNDLE.js',
      ]
      for (const 路径 of 穿越形态) {
        const r = await 取(h, 路径)
        expect(r.status, 路径).toBeGreaterThanOrEqual(400)
        expect(r.status, 路径).toBeLessThan(500)
        expect(await r.text(), `${路径} 不许泄漏界外内容`).not.toContain(越界标记)
      }
    } finally {
      await h.close()
    }
  })
})

describe('失败档（未认证 / 缺产物）', () => {
  it('★ 未认证一律 401（凭证先于「路径存不存在」，不泄漏有哪些路径）', async () => {
    await isolateHome()
    const { cwd } = await makeFixture(false)
    const webDir = await makeWebDir()
    const h = await startServer({ cwd, webDir })
    try {
      for (const 路径 of ['/', '/assets/index-TESTHASH.js', '/assets/nope.js']) {
        expect((await fetch(`${h.base}${路径}`)).status, `${路径} 未认证`).toBe(401)
      }
    } finally {
      await h.close()
    }
  })

  it('★ 缺 index.html ⇒ 500 fail loud（说清缺哪个 + 最可能的原因），资源面不受影响', async () => {
    await isolateHome()
    const { cwd } = await makeFixture(false)
    const webDir = await tempDir('daluo-web-broken-')
    await mkdir(join(webDir, 'assets'), { recursive: true })
    await writeFile(join(webDir, 'assets', 'index-TESTHASH.js'), 产物BUNDLE)
    const h = await startServer({ cwd, webDir })
    try {
      const r = await 取(h, '/')
      expect(r.status).toBe(500)
      const body = (await r.json()) as { error: string }
      expect(body.error, '缺哪个文件要说清').toContain('index.html')
      expect(body.error, '最可能的原因要说清').toMatch(/Web 前端源码已删除|重构/)
      // 只是外壳缺：资源面照常（诊断时能分开这两件事）
      expect((await 取(h, '/assets/index-TESTHASH.js')).status).toBe(200)
    } finally {
      await h.close()
    }
  })

  it('★ 外壳里没有 module script 锚点 ⇒ 500 fail loud（不当成「没有插件脚本」静默放行）', async () => {
    await isolateHome()
    const { cwd } = await makeFixture(false)
    const webDir = await makeWebDir({ index: '<!doctype html><html><body><div id="root"></div></body></html>\n' })
    const h = await startServer({ cwd, webDir })
    try {
      const r = await 取(h, '/')
      expect(r.status).toBe(500)
      expect(((await r.json()) as { error: string }).error).toContain('module')
    } finally {
      await h.close()
    }
  })
})

describe('让位边界（`ui: false`）', () => {
  it('★ `ui: false` 时 `/` 与 `/assets/*` 都不注册（产品 SPA 占 `/`，内建前端不许截走）', async () => {
    await isolateHome()
    const { cwd } = await makeFixture(false)
    const webDir = await makeWebDir()
    const h = await startServer({ cwd, webDir, ui: false })
    try {
      expect((await 取(h, '/')).status).toBe(404)
      expect((await 取(h, '/assets/index-TESTHASH.js')).status).toBe(404)
    } finally {
      await h.close()
    }
  })
})
