/**
 * 插件管理页的服务端（模块 11，`spec/plugin-system.md` 演进节 + `spec/web-ui.md` 模块 11）。
 *
 * 三件事，**都不在本文件里另存真相**：
 * ① `GET /plugins`：把**当前这次装配**（`DecisionAssembly`：条目 + 审计行 + 三个注册表）翻成页面
 *    能画的卡片——来源、状态、贡献面、页面入口；内置/注册表带 `locked:true`（用户 2026-11-04 定稿：
 *    「内置插件不允许停止」），只有用户插件可停；
 * ② `POST /plugins/toggle`：**只写设置** `plugins.disabled`（用户偏好，不进仓库里的 `daluo.plugins.ts`），
 *    然后让载体弃掉按根缓存的装配 ⇒ 下一条消息重新装配，**不用重启 serve**（用户定稿「立即生效」）。
 *    内置/注册表 id 直接 403——不是把开关藏起来，是服务端也拒绝（关掉 policy 等于拆安全门）；
 * ③ 失败如实：装配抛 `PluginLoadError` 时把 loader 的原话行交回页面（不显示空列表、不吞原因）。
 *
 * **贡献面归因口径**（如实记）：只展示**与插件 id 同名**的贡献（`pluginPage.script/assets/json` 的 id、
 * `pluginUi` 行的 `id` 前缀、以及 `mount === 'plugin'` 的页面入口）。这是插件包的既有约定
 * （`boot-animation` / 夹具都这么写），不做跨 fiber 的 owner 追踪——那需要改注册表生命周期，
 * 收益只是「猜对一个归属」，与「不伪造」相悖：对不上就**不列**，不硬塞给某个插件。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { PluginLoadError, type DecisionAssembly, type PluginAuditRow, type PluginEntry } from '@daluo/core'
import {
  loadSettingsSync,
  setSetting,
  updateSettings,
  stringListSetting,
  SETTING_PLUGINS_DISABLED,
} from '@daluo/core/internal'
import { classifiedErrorResponse } from './error-classify.ts'
import type { RouteDef } from './routes.ts'

/** 一条贡献面（页面按 `type` 分组画，值是可复制的路径/端点）。 */
export interface PluginContributionView {
  readonly type: '同源脚本' | '素材挂载' | '动态 JSON' | '设置行' | '页面入口'
  readonly value: string
  readonly note?: string
}

/** 页面卡片（`GET /plugins` 的行）。 */
export interface PluginCardView {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly kind: 'registry' | 'builtin' | 'user'
  /** 开关能不能点：只有用户插件为 false。 */
  readonly locked: boolean
  state: 'active' | 'failed' | 'pending' | 'disabled'
  readonly source: string
  /** 装配顺序（页面按它排，与 agent 实际吃到的顺序一致）。 */
  readonly order: number
  /** `failed`/`pending` 的原话；`active`/`disabled` 时没有。 */
  detail?: string
  /** 装载日志原文（与 loader 的汇报同一措辞）。 */
  readonly log: string
  /** 插件自己提供的页面（同源新标签；`mount === 'plugin'` 且目录里真有 index.html 才有）。 */
  pageUrl?: string
  readonly contributions: readonly PluginContributionView[]
}

export interface PluginsResponse {
  readonly ok: boolean
  readonly error?: string
  /** 装配失败时的 loader 原始行（`ok:false` 才有；页面照抄，不二次解释）。 */
  readonly rows?: readonly PluginAuditRow[]
  readonly sources?: readonly string[]
  readonly disabled?: readonly string[]
  readonly counts?: { readonly active: number; readonly failed: number; readonly pending: number; readonly disabled: number }
  readonly builtin?: readonly PluginCardView[]
  readonly user?: readonly PluginCardView[]
}

export interface PluginManagementDeps {
  /** 当前根的决策点装配（载体里按根缓存；与 agent 吃到的是同一份）。 */
  readonly assembly: () => Promise<DecisionAssembly>
  readonly settingsFile: () => string
  /** 设置写完后弃掉旧装配（载体提供；这样「立即生效」= 下一条消息，不用重启进程）。 */
  readonly reload: () => Promise<void>
}

const 头 = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
} as const

function 响应(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: 头 })
}

/** `plugins.disabled` 读成干净的 id 数组（脏项逐条丢——设置文件是用户手写的）。 */
export function 停用列表(file: string): string[] {
  const raw = stringListSetting(loadSettingsSync(file), SETTING_PLUGINS_DISABLED) ?? []
  return [...new Set(raw.filter((id) => typeof id === 'string' && id.trim() !== ''))]
}

function 来源(entry: PluginEntry): string {
  return entry.name ?? '(inline)'
}

function 日志(entry: PluginEntry, row: PluginAuditRow | undefined): string {
  if (row === undefined) return `插件：${entry.id} 已装载`
  if (row.state === 'active') return `插件：${entry.id} 已装载`
  return `插件：${entry.id} (${row.source})：${row.detail ?? row.state}`
}

/** 三个注册表里**与插件 id 同名**的贡献（口径见文件头）。一个都没有就返回空数组，不硬凑。 */
function 贡献面(asm: DecisionAssembly, entry: PluginEntry): PluginContributionView[] {
  const out: PluginContributionView[] = []
  try {
    for (const script of asm.page.listScripts()) {
      if (script.id === entry.id) out.push({ type: '同源脚本', value: script.src, note: '注入页面 React 入口之前' })
    }
    for (const asset of asm.page.listAssets()) {
      const 路径 = `/plugin-assets/${asset.id}/${asset.mount}/`
      const note = asset.mount === 'plugin' ? '插件页自己的静态文件' : '支持 Range（视频可拖）'
      if (asset.id === entry.id) out.push({ type: '素材挂载', value: 路径, note })
    }
    for (const endpoint of asm.page.listJsons()) {
      if (endpoint.id === entry.id) out.push({ type: '动态 JSON', value: `/plugin-data/${endpoint.id}/${endpoint.name}`, note: '现问插件要值' })
    }
    // UI 行约定：`<plugin id>:<row>`（boot-animation 等）；对不上就 不列
    for (const row of asm.ui.list()) {
      if (row.id === entry.id || row.id.startsWith(`${entry.id}:`)) {
        out.push({ type: '设置行', value: row.id, note: row.label })
      }
    }
  } catch {
    // 插件自己的 `get()` 抛了：这里只画列表，不因为一行读不出来就让整页 500
    return out
  }
  return out
}

function 页面入口(asm: DecisionAssembly, entry: PluginEntry): string | undefined {
  try {
    const mount = asm.page.listAssets().find((asset) => asset.id === entry.id && asset.mount === 'plugin')
    if (mount === undefined) return undefined
    // 目录里真有 index.html 才给入口——不画一个点了会 404 的按钮
    if (!existsSync(join(mount.dir, 'index.html'))) return undefined
    return `/plugin-assets/${mount.id}/${mount.mount}/index.html`
  } catch {
    return undefined
  }
}

function 卡片(asm: DecisionAssembly, entry: PluginEntry, order: number, row: PluginAuditRow | undefined): PluginCardView {
  const kind = entry.kind ?? 'user'
  const 停用 = entry.disabled === true
  const card: PluginCardView = {
    id: entry.id,
    title: entry.title ?? entry.id,
    description: entry.description ?? '',
    kind,
    locked: kind !== 'user',
    state: 停用 ? 'disabled' : (row?.state ?? 'active'),
    source: 来源(entry),
    order,
    log: 日志(entry, row),
    contributions: 贡献面(asm, entry),
  }
  if (row?.detail !== undefined) card.detail = row.detail
  const url = 页面入口(asm, entry)
  if (url !== undefined) card.pageUrl = url
  return card
}

async function 列表(deps: PluginManagementDeps): Promise<PluginsResponse> {
  const disabled = 停用列表(deps.settingsFile())
  let asm: DecisionAssembly
  try {
    asm = await deps.assembly()
  } catch (error) {
    if (error instanceof PluginLoadError) {
      return { ok: false, error: error.message, rows: error.rows, disabled }
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error), disabled }
  }
  const audit = new Map(asm.audit.map((row) => [row.id, row]))
  const cards = asm.entries.map((entry, order) => 卡片(asm, entry, order, audit.get(entry.id)))
  const counts = {
    active: cards.filter((c) => c.state === 'active').length,
    failed: cards.filter((c) => c.state === 'failed').length,
    pending: cards.filter((c) => c.state === 'pending').length,
    disabled: cards.filter((c) => c.state === 'disabled').length,
  }
  return {
    ok: true,
    sources: asm.sources,
    disabled,
    counts,
    builtin: cards.filter((c) => c.kind !== 'user'),
    user: cards.filter((c) => c.kind === 'user'),
  }
}

/** 内置 / 注册表的「停止」话术（403 用；把后果说清，不只是「不允许」）。 */
const 内置停用文案 =
  '内置插件不允许停止：注册表是三条贡献面的接缝（停掉 = 页面/工具插件一起废），决策插件是安全/省钱硬闸（关掉 policy 等于拆掉路径门与权限档）。要改行为请改它的配置，而不是停掉它。'

export function pluginManagementRoutes(deps: PluginManagementDeps): readonly RouteDef[] {
  return [
    {
      method: 'GET',
      path: '/plugins',
      auth: 'any',
      run: async () => {
        try {
          return 响应(200, await 列表(deps))
        } catch (error) {
          return 响应(500, { error: `插件列表读不出来：${error instanceof Error ? error.message : String(error)}` })
        }
      },
    },
    {
      method: 'POST',
      path: '/plugins/toggle',
      auth: 'any',
      run: async (request, ctx) => {
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) {
          return 响应(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）`, code: 'payload-too-large' })
        }
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return 响应(400, { error: 'body 非 JSON', code: 'bad-request' })
        }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        if (typeof patch.id !== 'string' || patch.id.trim() === '') return 响应(400, { error: '缺 id', code: 'bad-request' })
        if (typeof patch.enabled !== 'boolean') return 响应(400, { error: '缺 enabled（true / false）', code: 'bad-request' })
        const id = patch.id
        let asm: DecisionAssembly
        try {
          asm = await deps.assembly()
        } catch (error) {
          return 响应(409, { error: `装配现在读不出来，先修好装载失败再启停：${error instanceof Error ? error.message : String(error)}`, code: 'conflict' })
        }
        const entry = asm.entries.find((item) => item.id === id)
        if (entry === undefined) return 响应(404, { error: `没有这个插件：${id}`, code: 'not-found' })
        if ((entry.kind ?? 'user') !== 'user') return 响应(403, { error: 内置停用文案, code: 'forbidden' })
        const file = deps.settingsFile()
        let 停用: string[] = []
        try {
          // 读改写整段在 updateSettings 的锁内；响应从**已提交设置**重读，不依赖 mutator 的副作用。
          const 提交后 = await updateSettings(file, (当前) => {
            const 现 = new Set(stringListSetting(当前, SETTING_PLUGINS_DISABLED) ?? [])
            if (patch.enabled) 现.delete(id)
            else 现.add(id)
            return setSetting(当前, SETTING_PLUGINS_DISABLED, [...现])
          })
          停用 = stringListSetting(提交后, SETTING_PLUGINS_DISABLED) ?? []
        } catch (error) {
          const 分类 = classifiedErrorResponse(error)
          if (分类 !== undefined) return 分类
          return 响应(500, { error: `写设置失败：${error instanceof Error ? error.message : String(error)}`, code: 'internal' })
        }
        try {
          await deps.reload()
        } catch {
          // 弃旧装配失败不该把「设置已写」说成失败；下一次请求还会重建
        }
        return 响应(200, { ok: true, id, enabled: patch.enabled, applied: 'next-turn', disabled: 停用 })
      },
    },
  ]
}
