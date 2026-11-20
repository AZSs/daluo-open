/**
 * dsh 皮肤加载器（示例插件，`spec/dsh-plugin-adaptation.md` B 类吸收）：L1 token + L2/L3 + 背景媒体 +
 * **设置页「皮肤」分区**（卡片切换 / 试穿 / 应用 / 恢复默认）。
 *
 * 仓库不复制皮肤内容：用户先在自己机器上跑
 * `node scripts/convert-dsh-skin.ts <皮肤目录> --out <skinsDir>/<id>.css --theme-json <skinsDir>/<id>.json`
 * 本插件扫描 `<skinsDir>/*.json`（sidecar），把 CSS/背景/预览经 `pluginPage.json` 交给客户端半；
 * `pluginPage.assets` 把皮肤目录的 `assets/`、`preview/` 挂成同源静态资源。
 *
 * 写操作沿用宿主既有接缝：设置页/客户端插件对 `POST /plugin-ui` 写 `dsh-skin:active` 行。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

interface 页面接缝 {
  assets(entry: { id: string; mount: string; dir: string }): () => void
  clientModule(entry: { id: string; src: string }): () => void
  json(entry: { id: string; name: string; get: () => unknown }): () => void
}

interface 设置行 {
  id: string
  label: string
  kind: 'select'
  options: readonly { value: string; label: string }[]
  get(): unknown
  set(value: string): void
  note?: string
}

interface 皮肤 {
  id: string
  name: string
  css: string
  sourceDir: string
  backgroundMedia: Record<string, unknown> | null
  preview: Record<string, unknown> | null
  mount: string
  previewMount: string
  assetBase: string
  previewBase: string
}

const 插件名 = 'dsh-skin'

function mountOf(id: string): string {
  const 清洗 = id.replace(/[^A-Za-z0-9._-]/g, '-')
  return /^[A-Za-z0-9]/.test(清洗) ? 清洗 : `s${清洗}`
}

function 默认皮肤目录(): string {
  return join(homedir(), '.config', 'daluo', 'skins')
}

/** 背景 src（相对皮肤根，如 `assets/x.jpg`）→ 相对 assets 挂载点的路径。 */
function 规范背景(媒体: Record<string, unknown> | null): Record<string, unknown> | null {
  if (媒体 === null) return null
  const 出: Record<string, unknown> = { ...媒体 }
  for (const 模式 of ['light', 'dark'] as const) {
    const 项 = 出[模式]
    if (typeof 项 !== 'object' || 项 === null) continue
    const 记 = { ...(项 as Record<string, unknown>) }
    if (typeof 记.src === 'string') 记.src = 记.src.replace(/^\.?\//, '').replace(/^assets\//, '')
    出[模式] = 记
  }
  return 出
}

/** 预览 src（相对皮肤根，如 `preview/light.jpg`）→ 相对 preview 挂载点的路径。 */
function 规范预览(预览: Record<string, unknown> | null): Record<string, unknown> | null {
  if (预览 === null) return null
  const 出: Record<string, unknown> = {}
  for (const 模式 of ['light', 'dark'] as const) {
    const 值 = 预览[模式]
    if (typeof 值 === 'string') 出[模式] = 值.replace(/^\.?\//, '').replace(/^preview\//, '')
  }
  return 出
}

function 扫描皮肤(目录: string): { skins: 皮肤[]; warnings: string[] } {
  const skins: 皮肤[] = []
  const warnings: string[] = []
  if (!existsSync(目录)) return { skins, warnings: [`皮肤目录不存在：${目录}`] }
  for (const file of readdirSync(目录)) {
    if (!file.endsWith('.json') || file === 'active.json') continue
    const sidecar = join(目录, file)
    let 记: Record<string, unknown>
    try {
      记 = JSON.parse(readFileSync(sidecar, 'utf8')) as Record<string, unknown>
    } catch {
      warnings.push(`sidecar 不是合法 JSON：${sidecar}`)
      continue
    }
    const id = typeof 记.id === 'string' ? 记.id : ''
    const cssFile = join(目录, `${basename(file, '.json')}.css`)
    const sourceDir = typeof 记.源目录 === 'string' ? 记.源目录 : ''
    if (id === '' || !existsSync(cssFile)) {
      warnings.push(`sidecar 缺 id 或同名 .css 不存在：${sidecar}`)
      continue
    }
    const mount = mountOf(id)
    skins.push({
      id,
      name: typeof 记.name === 'string' ? 记.name : id,
      css: readFileSync(cssFile, 'utf8'),
      sourceDir,
      backgroundMedia: typeof 记.backgroundMedia === 'object' && 记.backgroundMedia !== null
        ? (记.backgroundMedia as Record<string, unknown>)
        : null,
      preview: typeof 记.preview === 'object' && 记.preview !== null ? (记.preview as Record<string, unknown>) : null,
      mount: `${mount}-assets`,
      previewMount: `${mount}-preview`,
      assetBase: `/plugin-assets/${插件名}/${mount}-assets/`,
      previewBase: `/plugin-assets/${插件名}/${mount}-preview/`,
    })
  }
  return { skins, warnings }
}

function 读active(目录: string): string {
  const file = join(目录, 'active.json')
  if (!existsSync(file)) return 'off'
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { active?: unknown }
    return typeof raw.active === 'string' ? raw.active : 'off'
  } catch {
    return 'off'
  }
}

export default {
  name: 插件名,
  inject: ['pluginPage', 'pluginUi'],
  apply(
    ctx: { pluginPage: 页面接缝; pluginUi: { register(row: 设置行): () => void } },
    config?: { skinsDir?: unknown; logger?: { warn(message: string): void } },
  ) {
    const 目录 = typeof config?.skinsDir === 'string' ? config.skinsDir : 默认皮肤目录()
    const { skins, warnings } = 扫描皮肤(目录)
    for (const 警告 of warnings) {
      try {
        config?.logger?.warn(`[dsh-skin] ${警告}`)
      } catch {
        // 日志坏了不影响加载
      }
    }
    const 按id = new Map(skins.map((皮肤) => [皮肤.id, 皮肤]))

    for (const 皮肤 of skins) {
      // `assets/` 与 `preview/` 各自单独挂：`/plugin-assets/:id/:mount/:file` 只认一段文件名
      const 资产目录 = 皮肤.sourceDir === '' ? '' : join(皮肤.sourceDir, 'assets')
      const 预览目录 = 皮肤.sourceDir === '' ? '' : join(皮肤.sourceDir, 'preview')
      for (const [mount, 目录2] of [[皮肤.mount, 资产目录], [皮肤.previewMount, 预览目录]] as const) {
        if (目录2 === '' || !existsSync(目录2)) continue
        try {
          ctx.pluginPage.assets({ id: 插件名, mount, dir: 目录2 })
        } catch (error) {
          config?.logger?.warn(`[dsh-skin] 挂载失败（${皮肤.id}/${mount}）：${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    ctx.pluginPage.assets({ id: 插件名, mount: 'plugin', dir: fileURLToPath(new URL('./dsh-skin-client', import.meta.url)) })
    ctx.pluginPage.clientModule({ id: 插件名, src: `/plugin-assets/${插件名}/plugin/client.js` })

    const 皮肤卡片 = (皮肤: 皮肤): Record<string, unknown> => ({
      id: 皮肤.id,
      name: 皮肤.name,
      previewLight: 皮肤.preview === null || typeof 皮肤.preview.light !== 'string' ? '' : `${皮肤.previewBase}${皮肤.preview.light.replace(/^\.?\//, '').replace(/^preview\//, '')}`,
      previewDark: 皮肤.preview === null || typeof 皮肤.preview.dark !== 'string' ? '' : `${皮肤.previewBase}${皮肤.preview.dark.replace(/^\.?\//, '').replace(/^preview\//, '')}`,
    })

    ctx.pluginPage.json({
      id: 插件名,
      name: 'theme.json',
      get: () => {
        const active = 读active(目录)
        const 皮肤 = 按id.get(active)
        const 列表 = skins.map(皮肤卡片)
        if (皮肤 === undefined) return { active, css: '', backgroundMedia: null, assetBase: '', skins: 列表 }
        return {
          active,
          css: 皮肤.css,
          backgroundMedia: 规范背景(皮肤.backgroundMedia),
          assetBase: 皮肤.assetBase,
          skins: 列表,
        }
      },
    })
    // 每个皮肤一个「试穿」端点（不落盘；客户端拿到后本地套用）
    for (const 皮肤 of skins) {
      ctx.pluginPage.json({
        id: 插件名,
        name: `skin-${皮肤.id}.json`,
        get: () => ({
          active: 皮肤.id,
          css: 皮肤.css,
          backgroundMedia: 规范背景(皮肤.backgroundMedia),
          assetBase: 皮肤.assetBase,
        }),
      })
    }

    // 写入口：客户端插件与设置页都走 `POST /plugin-ui` 写这一行（宿主不另开写通道）
    ctx.pluginUi.register({
      id: `${插件名}:active`,
      label: '皮肤（dsh 皮肤资产）',
      pluginTitle: '皮肤',
      kind: 'select',
      options: [{ value: 'off', label: '官方默认' }, ...skins.map((皮肤) => ({ value: 皮肤.id, label: 皮肤.name }))],
      note: `皮肤目录：${目录}；详情/试穿见「设置 → 皮肤」`,
      get: () => 读active(目录),
      set: (value: string) => {
        writeFileSync(join(目录, 'active.json'), `${JSON.stringify({ active: value }, null, 2)}\n`, { mode: 0o600 })
      },
    })
  },
}
