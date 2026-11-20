/**
 * 页面侧插件接缝（`spec/plugin-page.md`）：插件向页面贡献**同源脚本 / 静态素材挂载 / 动态 JSON**。
 *
 * **为什么需要第三条贡献面**：`spec/plugin-ui.md` 只能贡献「设置行」（数据 + 宿主侧行为），
 * 而「启动画面」这类能力必须在页面脚本之前执行、并且要能把视频素材喂给浏览器——两者都不是
 * 「一行设置」能表达的。本文件补的只是**接缝**，不引入客户端插件体系：
 * 没有模块加载器、没有 slot、没有第三方 bundle；插件交的要么是一个**同源 URL**，
 * 要么是一个**目录**，要么是一个**序列化成 JSON 的取值函数**——页面里跑不跑插件代码由 CSP
 * （`script-src 'self'`）和「只允许同源绝对路径」这两道门共同约束。
 *
 * **信任面如实记**：这不扩大信任域。daluo 插件本来就在宿主进程里执行任意代码（能读配置、
 * 能 spawn 子进程），页面脚本只是它的另一个执行面；「装不装这个插件」才是信任决定。
 * 红线原文见 `spec/web-desktop.md` 的三态登记；这一次的用户拍板与理由见 `spec/plugin-page.md`。
 *
 * **与 `pluginUi` / `pluginTools` 同款**：注册表是 cordis Service，生命周期**就是**装配的
 * 生命周期——插件用 `inject: ['pluginPage']` 表达「注册表不在时我不装」，卸载时注册项随 disposer
 * 消失。装配顺序上它必须在用户插件**之前**提供（否则 `inject` 的插件会停在 PENDING，
 * 审计会把缺失的服务名报出来）。
 */
import { isAbsolute } from 'node:path'

import { Context, Service } from '@daluo/cordis'

/** 服务名（插件 `inject: ['pluginPage']` 与载体都认它）。 */
export const PLUGIN_PAGE_SERVICE = 'pluginPage'

declare module '@daluo/cordis' {
  interface Context {
    /** 页面侧贡献注册表（由装配在用户插件之前提供，见 `assembly.ts`）。 */
    pluginPage: PluginPageRegistry
  }
}

/** 一条同源脚本贡献：宿主把它作为 `<script src>` 注入内建页面**第一个 module script（React 入口）之前**。 */
export interface PluginPageScript {
  /** 全局唯一（重复 = 报错，不静默覆盖——同 loader / pluginUi 的口径）。 */
  id: string
  /** 同源绝对路径（以 `/` 开头，不带协议/主机）。 */
  src: string
}

/** 一个静态素材挂载：`GET /plugin-assets/<id>/<mount>/<file>`。 */
export interface PluginPageAsset {
  /** 同一条挂载的身份（`id` + `mount` 全局唯一）。 */
  id: string
  /** 挂载在 `/plugin-assets/<id>/<mount>` 下的子名（不得为空、不得含 `/`）。 */
  mount: string
  /** 磁盘目录（必须是绝对路径；不存在/不是目录由载体在服务时如实报 500，不在注册期猜）。 */
  dir: string
}

/** 一条**客户端模块**贡献（`spec/plugin-client.md`）：同源 ESM 入口，页面启动时动态 `import()`。 */
export interface PluginPageClientModule {
  /** 全局唯一（重复 = 报错，同 script/asset/json 的口径）。 */
  id: string
  /** 同源绝对路径（校验与脚本同一道门：`pageScriptProblem`）。 */
  src: string
}

/** 一个动态 JSON 端点：`GET /plugin-data/<id>/<name>` 时现调 `get()`。 */
export interface PluginPageJson {
  id: string
  name: string
  /** 同步或异步都可以（宿主 `await`）。返回值被 `JSON.stringify`——不可序列化会在响应时如实报错。 */
  get(): unknown
}

/** 注册项形状不合法（注册期即抛，别等页面来拉才发现）。 */
export class PluginPageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginPageError'
  }
}

/** URL 段名（`id` / `mount` / `name`）：只允许 URL 里不用转义的那批字符。 */
const 段名形状 = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u

/** 段长上限：再长也不会是「插件名」，只会是配置错误或想撑爆日志。 */
export const PLUGIN_PAGE_SEGMENT_MAX = 64

/** 段名的公共校验（三处注册共用同一套规则）。 */
function 段名问题(值: unknown, 字段: string): string | undefined {
  if (typeof 值 !== 'string' || 值 === '') return `${字段} 必须是非空字符串`
  if (值.length > PLUGIN_PAGE_SEGMENT_MAX) return `${字段} 超过 ${PLUGIN_PAGE_SEGMENT_MAX} 字符：${值}`
  if (!段名形状.test(值)) return `${字段} 只允许字母/数字/点/下划线/连字符且以字母或数字开头：${值}`
  return undefined
}

/**
 * 同源脚本路径的校验。
 *
 * 放行的只有「以 `/` 开头的绝对路径」：不以 `/` 开头会被浏览器当**相对路径**（`../../x` 出界，
 * `https://…` 直接出网），协议相对 `//host` 更是外部 URL 的常见写法。其余几条都对应
 * 「把 URL 拼进 HTML 属性」这一层：引号/尖括号/反引号/空白会把属性提前闭合，控制字符让头与日志解析出岔子。
 * 段里的 `.` / `..`（含百分号编码形态）一律拒——那是路径穿越的通用写法，合法的同源资源不需要它。
 */
export function pageScriptProblem(src: unknown): string | undefined {
  if (typeof src !== 'string' || src === '') return '脚本 src 必须是非空字符串'
  if (!src.startsWith('/')) return `脚本 src 必须是同源绝对路径（以 / 开头）：${src}`
  if (src.startsWith('//')) return `脚本 src 不能是协议相对 URL（// 开头）：${src}`
  if (src.includes('\\')) return `脚本 src 不能含反斜杠：${src}`
  if (/[\u0000-\u001f\u007f]/u.test(src)) return `脚本 src 不能含控制字符：${src}`
  if (/[\s"'<>`]/u.test(src)) return `脚本 src 不能含空白、引号、尖括号或反引号：${src}`
  const 段表 = src.split('/')
  for (const [i, 段] of 段表.entries()) {
    if (段 === '') {
      // 首段的空 = 绝对路径的开头（`/a`）；其余空段（`/a//b`）是拼错了，**不宽容**——宽容会让
      // 「浏览器实际解析出的路径」与「注册时看到的路径」出现第二种写法，而这道门只该有一个答案。
      if (i === 0) continue
      return `脚本 src 不能含空段（//）：${src}`
    }
    let 解: string
    try {
      解 = decodeURIComponent(段)
    } catch {
      return `脚本 src 含坏百分号编码：${src}`
    }
    if (解 === '.' || 解 === '..') return `脚本 src 不能含 . / .. 段：${src}`
    if (解.includes('/') || 解.includes('\\')) return `脚本 src 的段里不能含分隔符：${src}`
  }
  return undefined
}

/** 页面侧贡献注册表（挂在 ctx 上；生命周期归提供它的 fiber）。 */
export class PluginPageRegistry extends Service<never> {
  private readonly scriptEntries = new Map<string, PluginPageScript>()
  private readonly assetEntries = new Map<string, PluginPageAsset>()
  private readonly jsonEntries = new Map<string, PluginPageJson>()
  private readonly clientEntries = new Map<string, PluginPageClientModule>()

  constructor(ctx: Context) {
    super(ctx, PLUGIN_PAGE_SERVICE)
  }

  /** 注册一条同源脚本。返回 disposer（幂等）。重复 id / 形状不合法 → 抛错。 */
  script(entry: PluginPageScript): () => void {
    const id问题 = 段名问题(entry?.id, 'script.id')
    if (id问题 !== undefined) throw new PluginPageError(id问题)
    const src问题 = pageScriptProblem(entry.src)
    if (src问题 !== undefined) throw new PluginPageError(src问题)
    if (this.scriptEntries.has(entry.id)) throw new PluginPageError(`脚本 id 重复：${entry.id}`)
    this.scriptEntries.set(entry.id, entry)
    let done = false
    return () => {
      if (done) return
      done = true
      if (this.scriptEntries.get(entry.id) === entry) this.scriptEntries.delete(entry.id)
    }
  }

  /** 注册一个静态素材挂载。返回 disposer（幂等）。`id/mount` 重复或 dir 非绝对路径 → 抛错。 */
  assets(entry: PluginPageAsset): () => void {
    const id问题 = 段名问题(entry?.id, 'asset.id')
    if (id问题 !== undefined) throw new PluginPageError(id问题)
    const mount问题 = 段名问题(entry.mount, 'asset.mount')
    if (mount问题 !== undefined) throw new PluginPageError(mount问题)
    if (typeof entry.dir !== 'string' || !isAbsolute(entry.dir)) {
      throw new PluginPageError(`asset.dir 必须是绝对路径：${String(entry.dir)}`)
    }
    const key = `${entry.id}/${entry.mount}`
    if (this.assetEntries.has(key)) throw new PluginPageError(`素材挂载重复：${key}`)
    this.assetEntries.set(key, entry)
    let done = false
    return () => {
      if (done) return
      done = true
      if (this.assetEntries.get(key) === entry) this.assetEntries.delete(key)
    }
  }

  /** 注册一个动态 JSON 端点。返回 disposer（幂等）。`id/name` 重复或 `get` 不是函数 → 抛错。 */
  json(entry: PluginPageJson): () => void {
    const id问题 = 段名问题(entry?.id, 'json.id')
    if (id问题 !== undefined) throw new PluginPageError(id问题)
    const name问题 = 段名问题(entry.name, 'json.name')
    if (name问题 !== undefined) throw new PluginPageError(name问题)
    if (typeof entry.get !== 'function') throw new PluginPageError(`json.get 必须是函数：${entry.id}/${entry.name}`)
    const key = `${entry.id}/${entry.name}`
    if (this.jsonEntries.has(key)) throw new PluginPageError(`JSON 端点重复：${key}`)
    this.jsonEntries.set(key, entry)
    let done = false
    return () => {
      if (done) return
      done = true
      if (this.jsonEntries.get(key) === entry) this.jsonEntries.delete(key)
    }
  }

  /**
   * 注册一个客户端模块（同源 ESM；页面启动时由内建运行时动态 `import()` 并 `apply`）。
   *
   * 与 `script` 的区别：`script` 是**页面脚本**（parser-blocking、早于 React 入口、没有 React 实例）；
   * 客户端模块是**组件面**（运行时在 React 起来之后加载，宿主把 React 与 slot 注册表交给它）。
   * 两条门一致：同源绝对路径 + 段名/id —— 不扩大信任域（插件本来就在宿主进程里跑）。
   */
  clientModule(entry: PluginPageClientModule): () => void {
    const id问题 = 段名问题(entry?.id, 'client.id')
    if (id问题 !== undefined) throw new PluginPageError(id问题)
    const src问题 = pageScriptProblem(entry.src)
    if (src问题 !== undefined) throw new PluginPageError(src问题)
    if (this.clientEntries.has(entry.id)) throw new PluginPageError(`客户端模块 id 重复：${entry.id}`)
    this.clientEntries.set(entry.id, entry)
    let done = false
    return () => {
      if (done) return
      done = true
      if (this.clientEntries.get(entry.id) === entry) this.clientEntries.delete(entry.id)
    }
  }

  /** 已注册的客户端模块（注册顺序；页面启动时按这个顺序 import/apply）。 */
  listClientModules(): readonly PluginPageClientModule[] {
    return [...this.clientEntries.values()]
  }

  /** 注入页面的脚本（**注册顺序**，宿主按序写 `<script>`——「先注册的先跑」是可预期的）。 */
  listScripts(): readonly PluginPageScript[] {
    return [...this.scriptEntries.values()]
  }

  /** 已注册的素材挂载（诊断/判据用；载体只在命中挂载时才动磁盘）。 */
  listAssets(): readonly PluginPageAsset[] {
    return [...this.assetEntries.values()]
  }

  /** 已注册的动态 JSON 端点（插件页「贡献面」列出用；载体只在请求时现调 `get()`）。 */
  listJsons(): readonly PluginPageJson[] {
    return [...this.jsonEntries.values()]
  }

  /** 按 URL 段找挂载（没注册过 → `undefined`，载体据此回 404）。 */
  findAsset(id: string, mount: string): PluginPageAsset | undefined {
    return this.assetEntries.get(`${id}/${mount}`)
  }

  /**
   * 取一个 JSON 端点的当前值。`id/name` 没注册 → 抛 `PluginPageError`（载体回 404）；
   * `get` 抛的错**不吞**（载体回 500 并带上原因——「这个端点坏了」要能指名道姓）。
   */
  async readJson(id: string, name: string): Promise<unknown> {
    const entry = this.jsonEntries.get(`${id}/${name}`)
    if (entry === undefined) throw new PluginPageError(`没有这个插件 JSON 端点：${id}/${name}`)
    return await entry.get()
  }
}

/** 把注册表挂到 ctx 上（装配在**用户插件之前**装载它，同 `pluginUi` / `pluginTools`）。 */
export function pluginPageProvider(): { name: string; apply(ctx: Context): void } {
  return {
    name: 'plugin-page',
    apply(ctx: Context) {
      // Service 子类在构造时自行 provide；这里只是拿它来保证「构造即注册」。
      new PluginPageRegistry(ctx)
    },
  }
}
