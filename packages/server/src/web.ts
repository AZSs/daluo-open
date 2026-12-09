/**
 * Vite 前端的产物接入（`spec/web-frontend.md` 决策 3；P6 之后是**唯一**的前端形态）：
 * `GET /` 出注入后的 `index.html`、`GET /assets/<file>` 出带 hash 的静态资源。
 * 旧页（`page.js` / `page.css` / `html.ts` / `/ui.js`）已在 P6 删除，不再有第二条页面路径。
 *
 * **为什么资源前缀是根上的 `/assets`**：P6 之前收在 `/app/` 之下是为了共存期不截胡根静态面；
 * 旧页删掉之后那条理由消失，`/` + `/assets/*` 就是最终形态（Vite `base: '/'` 直接对齐）。
 *
 * **为什么单开一个文件**（同 `./plugin-page.ts` 的先例）：`server.ts` 顶在源码预算 ceiling 上，
 * 而这两条端点的行为细节（产物目录分档 / 注入点 / URL 路径门 / 长缓存头）全在这里，
 * 载体那边只留一行 spread 与选项声明。
 *
 * **注入顺序是契约，不是实现细节**（`spec/web-frontend.md` 决策 2）：主题 `<style>` 与页面侧插件的
 * 同源脚本都写在 **Vite 产物的第一个 `<script type="module">` 之前**——插件覆盖层要抢首帧，
 * React bundle 是 module（天然 defer），写在它后面的 classic script 就晚了。
 *
 * **路径基准（`./ui/assets.ts` 那次踩坑的同一课；`ui/` 已删除，教训保留）**：esbuild 打包会把目录结构**拍平**——
 * 源码态 `import.meta.url` 是 `packages/server/src/web.ts`（产物在 `<repo>/packages/web/dist`）；
 * bundled 之后是 `dist/run.js`，产物由 `scripts/build.ts` 拷到**与它同级**的 `dist/ui-web/`。
 * 所以这里**不写死一条相对路径**，按两种形态分档（测试 / 装配方用 `webDir` 覆盖）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { DecisionAssembly } from '@daluo/core'
import { escapeAttr, escapeHtml } from './copy.ts'
import type { RouteDef } from './routes.ts'
import { mimeOf, readStaticFile, resolveStaticTarget } from './static.ts'

/**
 * 带 hash 的产物可以长缓存：URL 指纹变了就换 URL（`spec/web-frontend.md` 决策 5）。
 * **外壳 HTML 仍是 `no-store`**（那条防线在 `GET /` 的响应头里，不是可优化项）。
 */
export const WEB_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable'

/** bundled 形态里产物的落点：与 `run.js` **同级**的 `ui-web/`（`scripts/build.ts` 拷到这里）。 */
const BUNDLED_WEB_SUBDIR = 'ui-web'

const 本文件 = fileURLToPath(import.meta.url)

/**
 * 源码态 ⇔ 打包态的分档依据：直接跑 TS（`file:` / vitest）时本模块就是
 * `packages/server/src/web.ts`；esbuild 拍平之后它就变成 `dist/run.js` 的一部分。
 */
function 源码态(): boolean {
  return 本文件.endsWith(join('packages', 'server', 'src', 'web.ts'))
}

/** 载体选项里属于本模块的那一条（`DaluoServerOptions extends WebServerOptions`，见 `server.ts`）。 */
export interface WebServerOptions {
  /**
   * **web dist 目录**（缺省按 `resolveWebDir()` 的规则分档）。
   *
   * 既给测试注入临时产物（判据不该依赖「本机先跑过 vite build」），也给嵌入方把前端产物摆到
   * 别处时用。相对路径按 `process.cwd()` 解析（与静态挂载「绝对路径」那条口径不同——这里是
   * **装配期**一次性解析成绝对路径，之后不再受 cwd 变化影响）。
   */
  webDir?: string
}

/**
 * 解析 web dist 目录（绝对路径）：源码态 = `<repo>/packages/web/dist`；打包态 = `<run.js 同目录>/ui-web/`。
 *
 * **2026-11-03 起 `packages/web` 源码已删除**（用户决定转入 dsh 源码整体重构，见 `spec/web-ui.md`）：
 * 目录与产物暂时都不存在，`readWebIndex` 会 fail loud；路由代码保留到重构落地，届时按同一路径接入。
 *
 * **空字符串是配置错误**：它会被 `resolve('')` 悄悄当成 cwd（于是页面读 `<cwd>/index.html`）——
 * 那种「写错了但看起来配上了」的形态最难查，所以在这里就抛（装配期 fail loud）。
 */
export function resolveWebDir(override?: string): string {
  if (override !== undefined) {
    if (override.trim() === '') throw new Error('webDir 不能是空字符串：要覆盖产物目录就写一个真实路径')
    return resolve(override)
  }
  if (源码态()) return resolve(dirname(本文件), '..', '..', '..', 'packages', 'web', 'dist')
  return join(dirname(本文件), BUNDLED_WEB_SUBDIR)
}

/**
 * 读产物 `index.html`。读不到就**说清缺哪个 + 最可能的原因**（同 `./ui/assets.ts` 的 fail-loud）：
 * 这条路径失效的症状是「页面 500」，绝不允许退化成一张空白页。
 */
export function readWebIndex(webDir: string = resolveWebDir()): string {
  const file = join(webDir, 'index.html')
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(
      `web 页面产物读不到：${file}（${(error as Error).message}）。`
      + '2026-11-03 起 Web 前端源码已删除（转入 dsh 源码重构），产物目录暂不存在：'
      + 'API 端点仍可用；重构后的前端重建产物后，这里按原路径自动接入。',
    )
  }
}

/**
 * 注入锚点之一：Vite 产物的**第一个** module script（外壳里的唯一脚本入口）。
 *
 * **两个注入点的位置不同，各有理由**（2026-11-02 真跑 `vite build` 后定的）：
 * - **插件脚本**必须排在第一个 module script **之前**：`spec/plugin-page.md` 的契约是
 *   parser-blocking——覆盖层要抢在 React 首帧之前跑，写在后面等于没写；
 * - **主题 `<style>`** 排到 `</head>`（即 `page.css` 的 `<link rel="stylesheet">` **之后**）：
 *   Vite 7 把 module script 放在 stylesheet 之前，而用户暗色 token 的 `:root[data-theme]` 与
 *   `page.css` 的 `:root[data-theme="dark"]` **特异性相同**——「靠后的赢」。注在 script 前会让
 *   page.css 盖掉用户暗色 token；注到 head 尾才是「用户优先」这条既有语义的等价物。
 *   两条注入互不影响：它们锚在两个不同的字符串上。
 */
const MODULE_SCRIPT = '<script type="module"'
/** 主题 `<style>` 的注入锚点：`</head>` 之前（= 页面自带样式之后）。 */
const HEAD_END = '</head>'

/**
 * 新前端的 CSP = 旧内建页面的 CSP + **三条**放宽（每条都对应一个真跑抓到的能力缺口，
 * 不多放一条；差集本身在 `web.test.ts` 逐条钉住）：
 *
 * ① `style-src` 加 `'self'`（真跑抓到，2026-11-02）：Vite 产物把 CSS 拆成
 *    `<link rel="stylesheet" href="/assets/index-*.css">`，而旧 CSP 的 `style-src 'unsafe-inline'`
 *    **不允许外部样式表**（'unsafe-inline' 只管内联 `<style>`）。结果：HTML 与 JS 都 200、React 也挂上了，
 *    但整页**没有任何 CSS**（截图就是「浏览器默认样式」）。这不是「顺手放宽」：新工程形态的样式面就是外链文件。
 * ② `img-src` 加 `'self'`（模块 10 P1）：图片预览走同源 `GET /file/raw`（`data:` 保留给内联 favicon）。
 * ③ `frame-src` 加 `'self'`（模块 10 P2）：PDF 预览用同源 `<iframe src="/file/raw?path=…pdf">` 内嵌
 *    Chrome 的 PDF 查看器；`frame-src` 未显式设置时回落到 `default-src 'none'` ⇒ 实测被拦。只加 iframe
 *    这一条：`<embed>` 那条路要再放宽 `object-src`（实测也能渲），没必要多开一个面。
 *
 * 三条都靠**锚点等价替换**实现（旧 `/` 仍是内联 `<style>`，它的 CSP 一字不动）；
 * 识别不到锚点就**抛错**：说明契约变了（有人改了 `DEFAULT_STATIC_CSP` 的写法），
 * 静默 `replace` 失败会让 CSP 少一条且无人察觉——那种失败模式是「样式/图片/PDF 悄悄全被拦」。
 */
export function webCsp(base: string): string {
  const 旧样式 = "style-src 'unsafe-inline'"
  if (!base.includes(旧样式)) {
    throw new Error(`web 页面 CSP 的基线里没有 ${旧样式}（基线：${base}）—— 契约变了，先更新 webCsp 的等价替换`)
  }
  /**
   * 模块 10 P1：文件预览要显示工作区里的图片，字节走同源 `GET /file/raw`，所以 `img-src` 必须放行
   * `'self'`（`data:` 保留给内联 favicon）。只放宽这一档——外链图片仍然不许，脚本/连接口径不动。
   * 找不到该指令同样抛错：静默 replace 失败会让图片预览在真浏览器里被 CSP 拦成「加载失败」。
   */
  const 旧图 = 'img-src data:'
  if (!base.includes(旧图)) {
    throw new Error(`web 页面 CSP 的基线里没有 ${旧图}（基线：${base}）—— 契约变了，先更新 webCsp 的等价替换`)
  }
  /**
   * 模块 10 P2：PDF 预览用同源 iframe（`frame-src` 管；`<embed>` 由 `object-src` 管，没用它就不开那条）。
   * 插在 `default-src 'none'` 之后：所有基线都有这一段（连自定义 `uiCsp` 基线也保留它），
   * 而 `connect-src` 在自定义基线里可能还带着额外来源——按整串末尾追加虽然也行，但这里选**锚定插入**，
   * 保持「只多一条指令、既有指令逐字不动」的读法。
   */
  const 旧底 = "default-src 'none'"
  if (!base.includes(旧底)) {
    throw new Error(`web 页面 CSP 的基线里没有 ${旧底}（基线：${base}）—— 契约变了，先更新 webCsp 的等价替换`)
  }
  return base
    .replace(旧样式, "style-src 'self' 'unsafe-inline'")
    .replace(旧图, "img-src 'self' data:")
    .replace(旧底, "default-src 'none'; frame-src 'self'")
}

export interface WebHtmlOptions {
  /** 主题 token（`themeStyleTag(homedir()).css`；与旧 `uiHtml` 同款，`<style id="user-theme">` 承载）。 */
  themeCss: string
  /** 页面侧插件贡献的同源脚本（`spec/plugin-page.md`；注册表侧已过「同源绝对路径」那道门）。 */
  pageScripts: readonly string[]
  /** 产物目录（缺省 `resolveWebDir()`；判据注入用）。 */
  dir?: string
  /** 宿主注入的版本（`daluo serve` 传 `cliVersion()`）；不注入 = 页面不显示版本。 */
  version?: string
}

/**
 * 产出的 `index.html` + 两段注入（主题 `<style>`、插件脚本），注入点是**第一个 module script 之前**。
 *
 * 属性值在这里**再做一次转义**：注册表侧已经拒了引号/尖括号/空白，但模板拼接这层是最后一道
 * （`./copy.ts` 的 `escapeAttr`，与旧 `uiHtml` 共用同一份）。
 *
 * 找不到锚点 ⇒ **抛错**（不说「就当没有」）：Vite 产物必有那条脚本，缺了意味着外壳不是这份产物
 * （或被人改坏），静默返回原文会让「插件脚本没注入」变成一件要靠猜的事。
 */
export function webHtml(options: WebHtmlOptions): string {
  const dir = options.dir ?? resolveWebDir()
  const html = readWebIndex(dir)
  const 脚本 = options.pageScripts.map((src) => `<script src="${escapeAttr(src)}"></script>`).join('')
  // 版本由宿主注入（`daluo serve` 的 cliVersion）；React 页面是客户端渲染，服务端只能把读数放进
  // 启动脚本，Sidebar 启动时读它显示（不注入 ⇒ 两个全局都不存在，页面不报版本）。
  // 注入用 `<meta>` 而不是内联 `<script>`：CSP 是 `script-src 'self'`（没有 unsafe-inline），
  // 内联脚本会被浏览器拦掉（真跑暴露：页面白屏）。meta 不含可执行内容，XSS 面也不变。
  const 版本 = options.version === undefined || options.version === ''
    ? ''
    : `<meta name="daluo-version" content="${escapeAttr(options.version)}" /><meta name="daluo-version-label" content="${escapeAttr(`daluo v${options.version}`)}" />`
  const 主题 = `<style id="user-theme">${escapeHtml(options.themeCss)}</style>`
  const 脚本锚 = html.indexOf(MODULE_SCRIPT)
  if (脚本锚 < 0) {
    throw new Error(
      `web 页面产物里没有 <script type="module" ...> 锚点：${join(dir, 'index.html')}。`
      + '这通常意味着 index.html 不是 Vite 产物（或外壳被改坏了）。',
    )
  }
  const 主题锚 = html.indexOf(HEAD_END)
  if (主题锚 < 0) {
    throw new Error(
      `web 页面产物里没有 </head> 锚点：${join(dir, 'index.html')}。`
      + '主题 <style> 必须落在页面样式之后（用户暗色 token 才能赢过 page.css 的同特异性规则）。',
    )
  }
  // 先插脚本（位置靠前），再插主题：主题锚点不会被前一步挪动（脚本锚点在前、head 尾在后）
  const 带脚本 = html.slice(0, 脚本锚) + 脚本 + 版本 + html.slice(脚本锚)
  const 主题锚2 = 带脚本.indexOf(HEAD_END)
  return 带脚本.slice(0, 主题锚2) + 主题 + 带脚本.slice(主题锚2)
}

/** 失败响应（形状与 `server.ts` 的 `json()` 同口径：`{ error, code }` + 禁嗅探 + 不缓存）。 */
function 问题(status: number, error: string, code: string): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  })
}

/**
 * 服务一个 Vite 产物资源：从 `<webDir>/assets/` 取。
 *
 * `fileRaw` 是 URL 上**未解码**的那一段——路径门要的就是原始形态（`staticSubPath` 先解码再逐段拒，
 * `%2e%2e` / `%2f` / `%00` 只有一份正确答案，所以复用 `static.ts` 那套门，不另写第二份）。
 *
 * 分档与 `static.ts` 同口径：`400` = 路径形状不对（可自查）；`404` = 门过了但没这个文件；
 * `500` = 产物目录本身不在（没构建 / 没分发，运维看）。
 */
export async function serveWebAsset(fileRaw: string, webDir: string = resolveWebDir()): Promise<Response> {
  const assetsDir = join(webDir, 'assets')
  const 子路径 = fileRaw === '' ? '/' : '/' + fileRaw
  const 解析 = await resolveStaticTarget({ prefix: '/', dir: assetsDir, auth: 'any' }, 子路径)
  if (!解析.ok) {
    if (解析.status === 500) {
      return 问题(500, `web 资源目录不可用：${解析.原因}（产物没构建/没分发？跑一次 \`npm run build\`）`, 'internal')
    }
    if (解析.status === 400) return 问题(400, `web 资源路径不合法：${解析.原因}`, 'bad-request')
    return 问题(404, `没有这个资源：${fileRaw}`, 'not-found')
  }
  const 读 = await readStaticFile(解析.hit.file, assetsDir)
  if (!读.ok) {
    if (读.原因 === 'too-large') return 问题(413, '资源超过静态上限', 'payload-too-large')
    return 问题(404, `没有这个资源：${fileRaw}`, 'not-found')
  }
  return new Response(读.bytes, {
    status: 200,
    headers: {
      'content-type': mimeOf(解析.hit.file),
      'cache-control': WEB_ASSET_CACHE_CONTROL,
      'x-content-type-options': 'nosniff',
      'content-length': String(读.bytes.byteLength),
    },
  })
}

/** 页面外壳 / 资源两处共用的装配来源（回调注入：按根缓存的装配与主题读取都属于载体，本文件不该知道它们怎么建）。 */
export interface WebRoutesDeps {
  /**
   * 页面侧装配来源（与 `/chat`、`/plugin-ui` **同一份按根缓存**）：
   * 首屏注入的脚本清单与 agent 实际吃的策略必须来自同一次装配，分两份就是静默漂移。
   */
  assembly: () => Promise<DecisionAssembly>
  /** 主题 CSS（载体算：`themeStyleTag(homedir()).css`，单一来源）。 */
  themeCss: () => string
  /** 内建 UI 页面的 CSP（`opts.uiCsp ?? DEFAULT_STATIC_CSP`）。 */
  uiCsp: string
  /** 产物目录（缺省按 `resolveWebDir()` 分档）。 */
  webDir?: string
  /** 宿主版本（`opts.version`；不传 = 页面不显示版本）。 */
  version?: () => string
}

/**
 * `GET /` 的响应：注入后的产物外壳（`text/html`、**`no-store`**、按需 `media-src`）。
 *
 * 与 P6 之前的旧 `/` 只差两处，都是新前端形态带来的：
 * ①CSP 的 `style-src` 加 `'self'`（Vite 的 CSS 是外链文件，见 `webCsp`）；
 * ②注入的是「主题 `<style>` + 插件脚本」而不是单文件页面的脚本标签。
 * 其余（`no-store` / `nosniff` / `media-src` 只在真有素材挂载时放开）逐字沿用旧 `/` 的口径。
 */
export async function webShell(deps: WebRoutesDeps): Promise<Response> {
  const asm = await deps.assembly()
  // `media-src` 只在真有素材挂载时放开：没装页面插件时 CSP 与旧 `/` 只差 `style-src` 那一档。
  const 基线 = webCsp(deps.uiCsp)
  const csp = asm.page.listAssets().length > 0 ? `${基线}; media-src 'self'` : 基线
  return new Response(
    webHtml({
      themeCss: deps.themeCss(),
      pageScripts: asm.page.listScripts().map((脚本) => 脚本.src),
      dir: resolveWebDir(deps.webDir),
      ...(deps.version === undefined ? {} : { version: deps.version() }),
    }),
    {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': csp,
        // 外壳 URL 没有版本指纹：不许缓存（「重装/重启后刷新还是旧界面」那条老 bug 的防线）
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    },
  )
}

/**
 * 带 hash 的产物资源：`GET /assets/:file`（Vite 的产物是平的，单段 `:file` 足够；
 * 真出现子目录时这条不匹配会如实 404，不静默回落成外壳——那会让「资源 404」看起来像「页面正常」）。
 *
 * 装配来源用回调注入而不是写在 `server.ts` 的端点表里，理由同 `pluginPageRoutes`：
 * 行为细节都在本文件，载体只留一行 spread。
 */
export function webRoutes(deps: WebRoutesDeps): RouteDef[] {
  const dir = resolveWebDir(deps.webDir)
  return [
    {
      method: 'GET',
      path: '/assets/:file',
      auth: 'any',
      run: async (_request, ctx) => serveWebAsset(ctx.params.file ?? '', dir),
    },
  ]
}
