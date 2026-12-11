import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, open, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import {
  DEFAULT_STATIC_CSP,
  MAX_STATIC_BYTES,
  configRelPath,
  matchStaticMount,
  mimeOf,
  normalizeMountPrefix,
  readStaticFile,
  resolveStaticTarget,
  verifyOpenedStaticPath,
  staticSubPath,
  type StaticMount,
} from '../src/static.ts'
import { createDaluoServer } from '../src/server.ts'
import { webCsp } from '../src/web.ts'

/**
 * 静态资源托管 + SPA fallback + 可配 CSP（R2；spec/web-static.md）。
 *
 * 判据重心在**路径门**：这条路的入参是**百分号编码的 URL 路径**，它是唯一能把「URL 里的一串字符」
 * 变成「磁盘上某个文件的字节」的装置——越界一次就是把文件面送出去。所以门要逐条红过。
 *
 * **一处刻意的分工**（别以为漏了）：`../` 这类**字面**穿越在 HTTP 层测不出来——`fetch`/`new Request`
 * 走 WHATWG URL 解析，客户端就把点段归一掉了，服务器根本收不到原样。所以字面 `..` 用**纯函数**
 * （`staticSubPath` / `resolveStaticTarget`）验，**编码过**的（`%2e%2e%2f`）才走 HTTP 验——
 * 后者才是真正能穿过客户端的形态。
 */

const dirs: string[] = []
async function tempDir(prefix = 'daluo-static-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

/** 一个像样的静态产物目录：页面 / 脚本 / 样式 / 数据 / 图片 / 未知扩展名 / 子目录。 */
async function makeSite(root: string): Promise<void> {
  await writeFile(join(root, 'index.html'), '<!doctype html><title>壳</title><div id=app></div>')
  await writeFile(join(root, 'app.js'), 'console.log(1)')
  await writeFile(join(root, 'style.css'), 'body{}')
  await writeFile(join(root, 'data.json'), '{"a":1}')
  await writeFile(join(root, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  await writeFile(join(root, 'weird.daluox'), '认不出扩展名')
  await mkdir(join(root, 'nested'))
  await writeFile(join(root, 'nested', 'index.html'), '<!doctype html><title>子目录</title>')
}

/**
 * 判据用的**最小 Vite 产物夹具**（`test/fixtures/web-shell/`，提交进仓）：真产物 `packages/web/dist`
 * 是 gitignored，干净克隆没 build 过 web 时 `GET /` 会 500。外壳判据不该被本机构建状态绑架，
 * 所有起 server 处都注入这份同形夹具（`<div id="root">` + `/assets/` module 入口 + 外链 CSS）。
 */
const 判据外壳目录 = join(import.meta.dirname, 'fixtures/web-shell')

async function startServer(
  cwd: string,
  mounts: readonly StaticMount[],
  extra: Record<string, unknown> = {},
): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false, staticMounts: mounts, ...extra, webDir: 判据外壳目录 })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

type H = { base: string; cookie: string }
async function 取(h: H, path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie, ...(init.headers ?? {}) }, ...init })
}

describe('静态挂载：纯函数层（前缀 / 匹配 / 路径门 / MIME）', () => {
  it('★ 前缀归一：规范形收下，配置期能看出写错的（相对 / 编码 / 反斜杠 / 点段 / 空段）', () => {
    expect(normalizeMountPrefix('/')).toBe('/')
    expect(normalizeMountPrefix('/app')).toBe('/app')
    expect(normalizeMountPrefix('/app/')).toBe('/app')
    expect(normalizeMountPrefix('/a/b/')).toBe('/a/b')
    for (const 坏 of ['app', 'app/', '', '/app?x', '/app#x', '/a\\b', '/a%2fb', '/a//b', '/a/../b', '/./a', '/a\u0000b', '/私', '/a b']) {
      expect(normalizeMountPrefix(坏), `${JSON.stringify(坏)} 该拒`).toBeUndefined()
    }
    // **前缀限 ASCII 直给字符**（非 ASCII 与百分号编码都不收）：匹配发生在**原始** URL 路径上，
    // `'/私'` 在线上是 `'/%E7%A7%81'` ⇒ 永远配不上；而收 `'/%E7%A7%81'` 又只在客户端恰好送出
    // 同样大小写的十六进制时才配得上（`%e7%a7%81` 就不行）——那是个只在线上才暴露的陷阱。
    // 前缀之后的**文件名**不受此限：`/app/%E4%B8%AD.txt` 照常解得出来。
    expect(normalizeMountPrefix('/%E7%A7%81'), '编码形态的前缀也不收（大小写不可控）').toBeUndefined()
  })

  it('★ 段对齐：`/app` **不**匹配 `/apple`；最长前缀赢；同长度按登记顺序', () => {
    const 根: StaticMount = { prefix: '/', dir: 'D:/a' }
    const 应用: StaticMount = { prefix: '/app', dir: 'D:/b' }
    const 深: StaticMount = { prefix: '/app/deep', dir: 'D:/c' }
    const 表 = [根, 应用, 深]
    expect(matchStaticMount(表, '/app')?.mount.dir, '/app 精确命中').toBe('D:/b')
    expect(matchStaticMount(表, '/app')?.subPath, '前缀之后是空子路径').toBe('')
    expect(matchStaticMount(表, '/app/x/y')?.mount.dir).toBe('D:/b')
    expect(matchStaticMount(表, '/app/x/y')?.subPath).toBe('/x/y')
    expect(matchStaticMount(表, '/app/deep/x')?.mount.dir, '长的赢').toBe('D:/c')
    expect(matchStaticMount(表, '/apple')?.mount.dir, '/apple 落到 / 而不是 /app').toBe('D:/a')
    expect(matchStaticMount(表, '/apple')?.subPath).toBe('/apple')
    // 同长度并列：先登记的赢（可预测，不是"看谁先被 JS 遍历到"的玄学）
    expect(matchStaticMount([应用, { prefix: '/app', dir: 'D:/d' }], '/app/x')?.mount.dir).toBe('D:/b')
    // 前缀写错的挂载**整条跳过**（不当成 '/' 静默兜住整个站点）
    expect(matchStaticMount([{ prefix: 'app', dir: 'D:/bad' }], '/x')).toBeUndefined()
    expect(matchStaticMount([], '/x')).toBeUndefined()
  })

  it('★ 路径门（纯函数）：`..` / 编码后的分隔符与点段 / 反斜杠 / 冒号 / NUL / 空段 / 坏编码 逐个拒', () => {
    // 正常形状
    expect(staticSubPath('')).toEqual({ ok: true, segments: [] })
    expect(staticSubPath('/')).toEqual({ ok: true, segments: [] })
    expect(staticSubPath('/a/b.txt')).toEqual({ ok: true, segments: ['a', 'b.txt'] })
    expect(staticSubPath('/a/')).toEqual({ ok: true, segments: ['a'] }) // 目录请求
    expect(staticSubPath('/%E4%B8%AD.txt'), '合法编码要能解出来').toEqual({ ok: true, segments: ['中.txt'] })
    // 逐条拒（每条都带原因，便于对着日志排）
    const 拒: [string, string][] = [
      ['/../secret', '.. 段'],
      ['/a/../../secret', '.. 段'],
      ['/%2e%2e/secret', '.. 段'], // 编码的点段——**先解码再判**就为这条
      ['/%2E%2E%2Fsecret', '解码后含 /'], // 大写点段 + 编码斜杠：先撞上分隔符那条
      ['/a/%2f/b', '解码后含 /'],
      ['/a%5cb', '含反斜杠（Windows 上是分隔符）'],
      ['/a%3ab', '含冒号（NTFS 数据流）'],
      ['/a%00b', 'NUL'],
      ['/a//b', '空段（//）'],
      ['/a/.', '. 段'],
      ['/%zz', '坏百分号编码'],
      ['/%2', '坏百分号编码'],
      ['/a%0ab', '含控制字符'],
      ['relative/path', '子路径不以 / 开头'],
    ]
    for (const [输入, 期望原因] of 拒) {
      const r = staticSubPath(输入)
      expect(r.ok, `${输入} 该拒`).toBe(false)
      expect(r.ok ? '' : r.原因, 输入).toBe(期望原因)
    }
  })

  it('★ 落盘解析：字面 `..` 到不了挂载目录之外（HTTP 层测不到的那类，在这里验）', async () => {
    const 根 = await tempDir()
    const 外面 = await tempDir('daluo-static-out-')
    await writeFile(join(外面, 'secret.txt'), '不该被读到')
    await writeFile(join(根, 'ok.txt'), 'ok')
    const mount: StaticMount = { prefix: '/s', dir: 根 }
    expect((await resolveStaticTarget(mount, '/ok.txt')).ok).toBe(true)
    // 字面点段：门直接拒（400），**根本不进 IO**
    const 逃 = await resolveStaticTarget(mount, '/../' + 外面.split(/[\\/]/).pop() + '/secret.txt')
    expect(逃.ok).toBe(false)
    expect(逃.ok ? 0 : 逃.status).toBe(400)
    // 目录不存在 = **运维**的事（500），不是伪装成用户的 404
    const 缺 = await resolveStaticTarget({ prefix: '/s', dir: join(根, '没有这个目录') }, '/x')
    expect(缺.ok ? 0 : 缺.status).toBe(500)
    // 相对路径 = 配置错误（500）
    const 相对 = await resolveStaticTarget({ prefix: '/s', dir: 'relative/dir' }, '/x')
    expect(相对.ok ? 0 : 相对.status).toBe(500)
    // fallback 也过门：装配方写 '../../x' 不能把文件面送出去
    expect(configRelPath('index.html')).toEqual(['index.html'])
    expect(configRelPath('sub/index.html')).toEqual(['sub', 'index.html'])
    expect(configRelPath('../../etc/passwd')).toBeUndefined()
  })

  it('★ #143 解析后把 symlink 换成外部目标：readStaticFile 必须拒绝，不许回吐 secret', async () => {
    const 根 = await tempDir()
    const 外面 = await tempDir('daluo-static-out-')
    const 安全 = join(根, 'safe.txt')
    const 秘密 = join(外面, 'secret.txt')
    const 枢轴 = join(根, 'pivot.txt')
    await writeFile(安全, 'SAFE')
    await writeFile(秘密, 'STATIC_OUTSIDE_SECRET')
    await symlink(安全, 枢轴)
    const mount: StaticMount = { prefix: '/s', dir: 根 }
    const 解 = await resolveStaticTarget(mount, '/pivot.txt')
    expect(解.ok).toBe(true)
    if (!解.ok) return
    const 内读 = await readStaticFile(解.hit.file, 根)
    expect(内读.ok, '内部软链仍应可读（不能为修 TOCTOU 把正常软链全禁）').toBe(true)
    if (内读.ok) expect(new TextDecoder().decode(内读.bytes)).toBe('SAFE')

    // 校验已通过；现在把枢轴原子换成外部目标（等价于攻击者的 rename 窗口）
    await rm(枢轴)
    await symlink(秘密, 枢轴)

    const 读 = await readStaticFile(解.hit.file, 根)
    expect(读.ok, '身份复核失败时必须拒绝读取').toBe(false)
    if (读.ok) expect(new TextDecoder().decode(读.bytes)).not.toContain('STATIC_OUTSIDE_SECRET')
  })

  it('★ MIME 白名单：认识的给准，**认不出的一律 octet-stream**（绝不猜 text/html）', () => {
    expect(mimeOf('a.html')).toBe('text/html; charset=utf-8')
    expect(mimeOf('a.js')).toBe('application/javascript; charset=utf-8')
    expect(mimeOf('a.css')).toBe('text/css; charset=utf-8')
    expect(mimeOf('a.svg')).toBe('image/svg+xml')
    expect(mimeOf('a.png')).toBe('image/png')
    expect(mimeOf('a.woff2')).toBe('font/woff2')
    expect(mimeOf('a.json')).toBe('application/json; charset=utf-8')
    expect(mimeOf('a.txt')).toBe('text/plain; charset=utf-8')
    expect(mimeOf('A.HTML'), '大小写不敏感').toBe('text/html; charset=utf-8')
    expect(mimeOf('a.daluox'), '认不出的').toBe('application/octet-stream')
    expect(mimeOf('没有扩展名')).toBe('application/octet-stream')
    expect(mimeOf('.gitignore')).toBe('application/octet-stream')
  })

  it('★ 缺省 CSP 与本改动前的内建 UI 字面量**逐字相同**（这条钉住"没顺手放松任何一条"）', () => {
    expect(DEFAULT_STATIC_CSP).toBe(
      "default-src 'none'; img-src data:; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    )
  })
})

describe('静态挂载：接在 seam 上（真 HTTP + 真目录）', () => {
  it('★ 真文件按 MIME 回；未知扩展名 octet-stream + nosniff；目录回 index.html', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    const h = await startServer(await tempDir(), [{ prefix: '/s', dir: 根 }])
    try {
      const html = await 取(h, '/s/index.html')
      expect(html.status).toBe(200)
      expect(html.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(html.headers.get('x-content-type-options'), 'nosniff 必须在').toBe('nosniff')
      expect(await html.text()).toContain('壳')

      expect((await 取(h, '/s/app.js')).headers.get('content-type')).toBe('application/javascript; charset=utf-8')
      expect((await 取(h, '/s/style.css')).headers.get('content-type')).toBe('text/css; charset=utf-8')
      expect((await 取(h, '/s/data.json')).headers.get('content-type')).toBe('application/json; charset=utf-8')
      expect((await 取(h, '/s/pic.png')).headers.get('content-type')).toBe('image/png')

      const 怪 = await 取(h, '/s/weird.daluox')
      expect(怪.status).toBe(200)
      expect(怪.headers.get('content-type'), '绝不猜 html').toBe('application/octet-stream')

      // 目录请求两种写法都回 index.html（决策 6）
      for (const p of ['/s/nested', '/s/nested/']) {
        const r = await 取(h, p)
        expect(r.status, p).toBe(200)
        expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8')
        expect(await r.text()).toContain('子目录')
      }
    } finally {
      await h.close()
    }
  })

  it('★ SPA fallback：未命中回 index.html（前端路由刷新不再 404）；**没声明 fallback 就是真 404**', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    const h = await startServer(await tempDir(), [
      { prefix: '/spa', dir: 根, fallback: 'index.html' },
      { prefix: '/bare', dir: 根 }, // 没 fallback
    ])
    try {
      const 前端路由 = await 取(h, '/spa/records/42/categories/7')
      expect(前端路由.status, 'SPA 深链').toBe(200)
      expect(前端路由.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(await 前端路由.text()).toContain('壳')

      const 没有 = await 取(h, '/bare/records/42')
      expect(没有.status, '没声明 fallback ⇒ 真 404').toBe(404)
      expect(((await 没有.json()) as { code?: string }).code).toBe('not-found')
    } finally {
      await h.close()
    }
  })

  it('★ **API 优先**：静态挂在 `/` 上时，`/sessions`、`/health` 仍走路由表（不被 SPA 吃掉）', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    // 最凶的配置：静态占满 `/` 且带 fallback（任何未命中都会回 HTML）
    const h = await startServer(await tempDir(), [{ prefix: '/', dir: 根, fallback: 'index.html' }])
    try {
      const 会话 = await 取(h, '/sessions')
      expect(会话.status, '表命中就跑，静态抢不走').toBe(200)
      expect(会话.headers.get('content-type')).toContain('application/json')
      const 健康 = await 取(h, '/health')
      expect(健康.status).toBe(200)
      expect(健康.headers.get('content-type')).toContain('application/json')
      // 表没命中的路径才落到静态（这里 fallback 生效）
      const 静态 = await 取(h, '/静态页')
      expect(静态.status).toBe(200)
      expect(静态.headers.get('content-type')).toBe('text/html; charset=utf-8')
    } finally {
      await h.close()
    }
  })

  it('★ 授权：缺省 `any`（无凭证 401 / cookie 200）；显式 `public` 才免认证', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    const h = await startServer(await tempDir(), [
      { prefix: '/private', dir: 根 },
      { prefix: '/public', dir: 根, auth: 'public' },
    ])
    try {
      // 缺省档：不带任何凭证 ⇒ 401（**不默认 public**）
      const 无凭证 = await fetch(`${h.base}/private/index.html`)
      expect(无凭证.status, '缺省 any ⇒ 无凭证 401').toBe(401)
      expect((await 取(h, '/private/index.html')).status, '带 cookie ⇒ 200').toBe(200)
      // 显式 public：免认证（产品的登录壳就靠它）
      const 公开 = await fetch(`${h.base}/public/index.html`)
      expect(公开.status, '声明 public 才免认证').toBe(200)
      // 未授权时**连文件存不存在都不说**（反泄漏：不存在的静态路径也是 401，不是 404）
      const 不存在 = await fetch(`${h.base}/private/没有这个文件.html`)
      expect(不存在.status, '未授权优先于 404（不泄漏有哪些文件）').toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ CSP / cache-control 可按挂载覆盖；缺省值与基座缺省逐字相同', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    const h = await startServer(await tempDir(), [
      { prefix: '/plain', dir: 根 },
      { prefix: '/custom', dir: 根, csp: "default-src 'none'; img-src https:", cacheControl: 'public, max-age=31536000, immutable' },
    ])
    try {
      expect((await 取(h, '/plain/app.js')).headers.get('content-security-policy')).toBe(DEFAULT_STATIC_CSP)
      expect((await 取(h, '/plain/app.js')).headers.get('cache-control'), '缺省不缓存').toBe('no-store')
      const 定制 = await 取(h, '/custom/app.js')
      expect(定制.headers.get('content-security-policy')).toBe("default-src 'none'; img-src https:")
      expect(定制.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    } finally {
      await h.close()
    }
  })

  it('★ 内建 UI 的 CSP 可配（`uiCsp`）：缺省 = `webCsp(基线)`，传了就以传的为准；让位后不溢出到静态面', async () => {
    // P6：`/` 是 Vite 产物（CSS 是外链文件）⇒ `style-src` 必须加 `'self'`（`webCsp`，判据见 web.test.ts）。
    // 这里钉「载体确实把它接上了」：忘了套 `webCsp` 就会回裸基线（外链 CSS 被拦 = 整页没样式）。
    const 缺省 = await startServer(await tempDir(), [])
    try {
      expect((await 取(缺省, '/')).headers.get('content-security-policy')).toBe(webCsp(DEFAULT_STATIC_CSP))
    } finally {
      await 缺省.close()
    }
    // 头值只能是 ByteString ⇒ CSP 里写 ASCII 域名（非 ASCII 会让 Response 构造直接抛）。
    // 自定义基线里**必须**留着 `style-src 'unsafe-inline'`、`img-src data:` 与 `default-src 'none'` 三段：
    // `webCsp` 的等价替换靠它们定位，找不到就 fail-loud（静默少一条 = 外链 CSS/图片/PDF 被拦且无人察觉；
    // 契约见 web.ts 的 webCsp）。`connect-src` 在这份基线里带着额外来源——P2 的 frame-src 插在
    // `default-src` 之后，所以**不会**把这里的额外来源挪到别的指令上。
    const 自定义基线 = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; connect-src 'self' https://api.example.cn"
    const 改过 = await startServer(await tempDir(), [], { uiCsp: 自定义基线 })
    try {
      const r = await 取(改过, '/')
      expect(r.status).toBe(200)
      expect(r.headers.get('content-security-policy')).toBe(webCsp(自定义基线))
      // 自定义基线上第三条放宽同样生效，且 `connect-src` 的额外来源原样留在原指令里（不被误挪）
      expect(r.headers.get('content-security-policy')).toContain("frame-src 'self'")
      expect(r.headers.get('content-security-policy')).toContain("connect-src 'self' https://api.example.cn")
    } finally {
      await 改过.close()
    }
    // spec/web-static.md 决策 8 的等价物（P6 旧页删掉之后）：内建页面的 CSP **只属于内建外壳**。
    // 旧形态是「`/ui.js` 不跟着放宽」；旧页删了之后同一件事的活形态是：`ui: false` 让位给产品 SPA 时，
    // `/` 的响应带的是**静态挂载自己的 CSP**（缺省基线），不是上面那条 `uiCsp` override。
    const 根 = await tempDir()
    await writeFile(join(根, 'index.html'), '<!doctype html><title>产品 SPA</title>')
    const 让位 = await startServer(
      await tempDir(),
      [{ prefix: '/', dir: 根, fallback: 'index.html', auth: 'public' as const }],
      { ui: false, uiCsp: 自定义基线 },
    )
    try {
      const sp = await 取(让位, '/')
      expect(sp.status).toBe(200)
      expect(await sp.text()).toContain('产品 SPA')
      expect(sp.headers.get('content-security-policy'), '内建页面的 uiCsp 不许跟着让位').toBe(DEFAULT_STATIC_CSP)
    } finally {
      await 让位.close()
    }
  })

  it('★ 编码过的穿越走 HTTP 也拒（400）：`%2e%2e%2f`、`%5c`、`%3a`、`%00`、`//`', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    const h = await startServer(await tempDir(), [{ prefix: '/s', dir: 根, fallback: 'index.html' }])
    try {
      // 注意**不含** `%zz`：`fetch` 会把裸 `%` 重新编码成 `%25`，服务器收到的是合法路径——
      // 坏编码只能走纯函数那条路验（上面已验），HTTP 这条路上它根本不是坏编码
      const 形状 = ['/s/%2e%2e%2fsecret', '/s/a%2f..%2f..%2fsecret', '/s/a%5cb', '/s/a%3ab', '/s/a%00b', '/s/a//b']
      for (const p of 形状) {
        const r = await 取(h, p)
        expect(r.status, `${p} 该 400（不是 200/404——形状不对是客户端的事）`).toBe(400)
        const body = (await r.json()) as { code?: string }
        expect(body.code, p).toBe('bad-request')
      }
    } finally {
      await h.close()
    }
  })

  it('★ 链接指向挂载目录之外 ⇒ 读不到（且响应里没有外面的内容、也没有磁盘路径）', async (ctx) => {
    const 根 = await tempDir()
    const 外面 = await tempDir('daluo-static-out-')
    await makeSite(根)
    await writeFile(join(外面, 'secret.txt'), '挂载目录外的秘密')
    // **平台差异要如实处理**：POSIX 建软链随便；Windows 上文件软链要特权（EPERM），
    // 但**目录 junction 不需要**——所以这里退一步用 junction 把最危险的那条（穿目录读外面文件）验上，
    // 而不是整条判据 skip 掉（那会让第 5 道门在这台机器上**完全没被验过**）。
    let 文件链 = false
    let 目录链 = false
    try {
      await symlink(join(外面, 'secret.txt'), join(根, 'escape.txt'))
      文件链 = true
    } catch {
      /* 需要特权：跳过这一条形状，接着试 junction */
    }
    try {
      await symlink(外面, join(根, 'escape-dir'), process.platform === 'win32' ? 'junction' : 'dir')
      目录链 = true
    } catch {
      /* 这台机器连 junction 都不行 */
    }
    if (!文件链 && !目录链) {
      ctx.skip()
      return
    }
    // **不配 fallback**：有 fallback 时"未命中"会回 index.html（200），那就分不清
    // 「第 5 道门挡住了」与「fallback 兜住了」——判据要的是前者，所以这里故意不带 fallback
    const h = await startServer(await tempDir(), [{ prefix: '/s', dir: 根 }])
    try {
      if (文件链) {
        const 文件 = await 取(h, '/s/escape.txt')
        expect(文件.status, '文件链指向外面 ⇒ 当"没有这个文件"').toBe(404)
        expect(await 文件.text(), '绝不吐出外面那个文件的内容').not.toContain('挂载目录外的秘密')
      }
      if (目录链) {
        const 穿目录 = await 取(h, '/s/escape-dir/secret.txt')
        expect(穿目录.status, '穿目录链读外面 ⇒ 404（realpath 包含判定这道门挡住了）').toBe(404)
        expect(await 穿目录.text()).not.toContain('挂载目录外的秘密')
        // 目录本身也读不到（列目录不是我们的功能，落到"没有这个文件"）
        expect((await 取(h, '/s/escape-dir')).status).toBe(404)
      }
    } finally {
      await h.close()
    }
    // 另一个对照：**配了 fallback 时也不能漏内容**——那时回的是 fallback 本体（200 + index.html），
    // 不是外面那个文件。这条防的是"将来有人把 fallback 的实现写成'先读目标、读不到再兜'"。
    const 带兜 = await startServer(await tempDir(), [{ prefix: '/s', dir: 根, fallback: 'index.html' }])
    try {
      for (const p of [文件链 ? '/s/escape.txt' : '', 目录链 ? '/s/escape-dir/secret.txt' : ''].filter(Boolean)) {
        const r = await 取(带兜, p)
        expect(await r.text(), `${p} 即使被 fallback 兜住也不能漏外面的内容`).not.toContain('挂载目录外的秘密')
      }
    } finally {
      await 带兜.close()
    }
  })

  it('★ 404 的正文**不含磁盘路径**（别把服务器目录结构告诉调用方）；HEAD 回空体；POST 走"没有这条路"', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    const h = await startServer(await tempDir(), [{ prefix: '/s', dir: 根 }])
    try {
      const 没有 = await 取(h, '/s/没有这个文件.txt')
      expect(没有.status).toBe(404)
      const 正文 = await 没有.text()
      expect(正文).not.toContain(根)
      expect(正文).not.toContain(tmpdir().replace(/\\/gu, '\\\\'))
      // 回的是 **URL**（百分号编码形态，与它收到的那个请求一致），便于调用方自查；不是磁盘路径
      expect(正文).toContain(encodeURIComponent('没有这个文件.txt'))

      const head = await fetch(`${h.base}/s/app.js`, { method: 'HEAD', headers: { cookie: h.cookie } })
      expect(head.status).toBe(200)
      expect(head.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
      expect(await head.text(), 'HEAD 无响应体').toBe('')

      const post = await fetch(`${h.base}/s/app.js`, { method: 'POST', headers: { cookie: h.cookie } })
      expect(post.status, '静态只认 GET/HEAD（与表同口径：不造 405）').toBe(404)
      expect(((await post.json()) as { code?: string }).code).toBe('not-found')
    } finally {
      await h.close()
    }
  })

  it('★ 文件上限可按挂载配：超过 `maxBytes` 回 413（不静默整块读进内存）', async () => {
    const 根 = await tempDir()
    await writeFile(join(根, 'big.txt'), 'x'.repeat(1024))
    await writeFile(join(根, 'small.txt'), 'y'.repeat(8))
    // 用 8 字节的上限验这条分支（真写 16MB 只是让判据变慢，不增加证明力）
    const h = await startServer(await tempDir(), [{ prefix: '/s', dir: 根, maxBytes: 8 }])
    try {
      const 超了 = await 取(h, '/s/big.txt')
      expect(超了.status).toBe(413)
      expect(((await 超了.json()) as { code?: string }).code, 'R3：同上').toBe('payload-too-large')
      const 没超 = await 取(h, '/s/small.txt')
      expect(没超.status).toBe(200)
      expect(没超.headers.get('content-length')).toBe('8')
    } finally {
      await h.close()
    }
    // 缺省上限是 16 MiB（装配方不写 maxBytes 时的行为）
    expect(MAX_STATIC_BYTES).toBe(16 * 1024 * 1024)
  })

  it('★ **谁占 `/` 由装配方定**：`ui: false` 摘掉内建 UI 两条（`/` 与 `/assets/:file`），`/` 归产品 SPA；缺省仍归内建 UI', async () => {
    const 根 = await tempDir()
    await writeFile(join(根, 'index.html'), '<!doctype html><title>产品 SPA</title>')
    // 静态面里放一个与内建资源路由**同路径形态**的探针：`/assets/` 归谁接住，一眼可辨。
    await mkdir(join(根, 'assets'), { recursive: true })
    await writeFile(join(根, 'assets', 'probe.js'), 'console.log("PROBE-ASSET")')
    const 表 = [{ prefix: '/', dir: 根, fallback: 'index.html', auth: 'public' as const }]
    // 缺省：内建 UI 占着 `/` 与 `/assets/:file`（自己的 CSP + no-store + 长缓存），静态挂载拿不到
    const 缺省 = await startServer(await tempDir(), 表)
    try {
      const r = await 取(缺省, '/')
      expect(r.status).toBe(200)
      expect(r.headers.get('cache-control'), '内建 UI 是 no-store').toBe('no-store')
      const 正文 = await r.text() // 体只能读一次
      expect(正文).toContain('<!doctype html>')
      expect(正文, '缺省时 `/` 是内建 UI，不是产品 SPA').not.toContain('产品 SPA')
      // 旧页脚本端点 `/ui.js` 已在 P6 删除：它现在落到静态 fallback（正是 SPA 语义），**不是**内建端点。
      // 旧实现下这里回的是旧页脚本（`application/javascript`）；现在回 HTML ⇒ 端点真没了，不是被拒。
      const 旧脚本 = await 取(缺省, '/ui.js')
      expect(旧脚本.status).toBe(200)
      expect(旧脚本.headers.get('content-type'), '旧页脚本端点已删，接住它的是静态面').toContain('text/html')
      expect(await 旧脚本.text()).toContain('产品 SPA')
      // `/assets/:file` 是内建资源路由（`web.ts` 的 `webRoutes`）：缺省档由它接住 ⇒
      // 探针文件取不到（它只在静态目录里），回 JSON 404 而不是静态面的那个文件。
      const 内建资源 = await 取(缺省, '/assets/probe.js')
      expect(内建资源.status, '内建资源路由占着 `/assets/`').toBe(404)
      expect(内建资源.headers.get('content-type')).toContain('application/json')
      expect(await 内建资源.text(), '不该是静态面的探针').not.toContain('PROBE-ASSET')
    } finally {
      await 缺省.close()
    }
    // `ui: false`：两条从表里摘掉（`/` 与 `webRoutes` 的 `/assets/:file`）⇒ 真归 SPA/静态面
    const 让位 = await startServer(await tempDir(), 表, { ui: false })
    try {
      const r = await 取(让位, '/')
      expect(r.status, '`/` 归静态挂载了').toBe(200)
      expect(await r.text()).toContain('产品 SPA')
      expect((await 取(让位, '/records/42')).status, 'SPA 深链').toBe(200)
      // 摘表之后 `/ui.js` 不再是端点：落到静态（这里 fallback 成 index.html——正是 SPA 语义）
      expect(await (await 取(让位, '/ui.js')).text()).toContain('产品 SPA')
      // 资源面同理让位：`/assets/probe.js` 由静态挂载出**真文件**（内建路由整组跟着 `uiEnabled` 摘掉）
      const 探针 = await 取(让位, '/assets/probe.js')
      expect(探针.status, '`/assets/` 归静态挂载').toBe(200)
      expect(探针.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
      expect(await 探针.text()).toContain('PROBE-ASSET')
    } finally {
      await 让位.close()
    }
    // `ui: false` 且没有静态挂载：`/` 就是 404（让位了没人接，如实报）
    const 空 = await startServer(await tempDir(), [], { ui: false })
    try {
      expect((await 取(空, '/')).status).toBe(404)
    } finally {
      await 空.close()
    }
  })

  it('★ 段对齐走 HTTP 也成立：挂在 `/app` 的站点不吃掉 `/apple`', async () => {
    const 根 = await tempDir()
    await makeSite(根)
    const h = await startServer(await tempDir(), [{ prefix: '/app', dir: 根, fallback: 'index.html' }])
    try {
      expect((await 取(h, '/apple')).status, '/apple 不在 /app 里 ⇒ 表没命中、静态没命中 ⇒ 404').toBe(404)
      expect((await 取(h, '/app')).status).toBe(200)
    } finally {
      await h.close()
    }
  })

  it('★ #143 fd 身份复核：路径与 fd 不符 / realpath 后末段换软链都必须拒', async () => {
    // 必须用规范路径：macOS 的 /var 是 /private/var 软链；用非规范路径会让“越界”先拒，identity 判据空转。
    const 根 = await realpath(await tempDir())
    const 外面 = await realpath(await tempDir('daluo-static-out-'))
    const 安全 = join(根, 'safe.txt')
    const 秘密 = join(外面, 'secret.txt')
    await writeFile(安全, 'SAFE')
    await writeFile(秘密, 'STATIC_OUTSIDE_SECRET')

    // ① fd 是 secret、路径是根内 safe：identity 必须对不上
    const 外fd = await open(秘密, 'r')
    try {
      const 判 = await verifyOpenedStaticPath(外fd, 安全, 根)
      expect(判.ok, 'fd 与路径不是同一个 inode ⇒ 拒').toBe(false)
    } finally {
      await 外fd.close()
    }

    // ② realpath 已给出 safe；随后末段被换成软链：lstat 必须看见并拒（stat 会跟过去）
    const 内fd = await open(安全, 'r')
    try {
      await rm(安全)
      await symlink(秘密, 安全)
      const 判 = await verifyOpenedStaticPath(内fd, 安全, 根)
      expect(判.ok, 'realpath 之后末段被换链 ⇒ 拒').toBe(false)
    } finally {
      await 内fd.close()
    }
  })

  it.skipIf(process.platform === 'win32')('★ #143 FIFO 不能把静态读取吊死（O_NONBLOCK + 非普通文件拒绝）', async () => {
    const 根 = await tempDir()
    const 管道 = join(根, 'pipe')
    await promisify(execFile)('mkfifo', [管道])
    const 起 = Date.now()
    const 读 = await readStaticFile(管道, 根)
    expect(读.ok).toBe(false)
    expect(Date.now() - 起, 'FIFO 必须在打开/检查阶段立即拒，不能等写端').toBeLessThan(1000)
  })

  it('★ #143 中间目录换软链：fd 与末段 identity 相同时仍要拒（realpath(real) 必须仍在根内）', async () => {
    const 根 = await realpath(await tempDir())
    const 外面 = await realpath(await tempDir('daluo-static-out-'))
    await writeFile(join(外面, 'secret.txt'), 'STATIC_OUTSIDE_SECRET')
    const 桥 = join(根, 'sub')
    await symlink(外面, 桥)
    const fd = await open(join(外面, 'secret.txt'), 'r')
    try {
      // real 字符串在根内，但中间 sub 是指向外的软链；fd 与末段 identity 相同也不能放行。
      const 判 = await verifyOpenedStaticPath(fd, join(桥, 'secret.txt'), 根)
      expect(判.ok).toBe(false)
    } finally {
      await fd.close()
    }
  })
})
