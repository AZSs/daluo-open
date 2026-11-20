/**
 * dsh 皮肤加载器（示例插件，`spec/dsh-plugin-adaptation.md` B 类吸收）：**完整版**——
 * L1 token 色板 + 背景媒体（壁纸/插画）+ 简单皮肤选择器；L2/L3 语义选择器与 hooks 不吸收。
 *
 * 仓库不复制皮肤内容：用户先在自己机器上跑
 * `node scripts/convert-dsh-skin.ts <皮肤目录> --out <skinsDir>/<id>.css --theme-json <skinsDir>/<id>.json`
 * 本插件扫描 `<skinsDir>/*.json`（sidecar），把 CSS 与背景信息经 `pluginPage.json` 给客户端半，
 * 用 `pluginPage.assets` 把皮肤目录的 `assets/` 挂成同源静态资源（壁纸只走同源 URL）。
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
  /** 素材挂载名（`<id>` 或 `<id>-assets`）——URL 段不允许斜杠，所以 assets 子目录要单独挂。 */
  mount: string
  /** 背景 URL 前缀（`/plugin-assets/dsh-skin/<mount>/`）。 */
  assetBase: string
}

const 插件名 = 'dsh-skin'

/** 皮肤 id → URL 段（mount 只允许字母/数字/点/下划线/连字符，且以字母数字开头）。 */
function mountOf(id: string): string {
  const 清洗 = id.replace(/[^A-Za-z0-9._-]/g, '-')
  return /^[A-Za-z0-9]/.test(清洗) ? 清洗 : `s${清洗}`
}

function 默认皮肤目录(): string {
  return join(homedir(), '.config', 'daluo', 'skins')
}

/** 扫描 sidecar（转换器 `--theme-json` 的产物）；同目录同名 `.css` 必须存在。 */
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
    const 资产目录 = sourceDir === '' ? '' : join(sourceDir, 'assets')
    const 有资产子目录 = 资产目录 !== '' && existsSync(资产目录)
    const mount = 有资产子目录 ? `${mountOf(id)}-assets` : mountOf(id)
    skins.push({
      id,
      name: typeof 记.name === 'string' ? 记.name : id,
      css: readFileSync(cssFile, 'utf8'),
      sourceDir,
      backgroundMedia: typeof 记.backgroundMedia === 'object' && 记.backgroundMedia !== null
        ? (记.backgroundMedia as Record<string, unknown>)
        : null,
      mount,
      assetBase: `/plugin-assets/${插件名}/${mount}/`,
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
  apply(ctx: { pluginPage: 页面接缝; pluginUi: { register(row: 设置行): () => void } }, config?: { skinsDir?: unknown; logger?: { warn(message: string): void } }) {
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

    // 每个皮肤的素材目录挂成同源静态资源。**挂 assets 子目录**：`/plugin-assets/:id/:mount/:file`
    // 只认一段文件名（路由模式钉死），`assets/x.jpg` 这种带斜杠的路径匹配不上，所以子目录要单独挂。
    for (const 皮肤 of skins) {
      const 资产目录 = 皮肤.sourceDir === '' ? '' : join(皮肤.sourceDir, 'assets')
      const 挂载目录 = existsSync(资产目录) ? 资产目录 : 皮肤.sourceDir
      if (挂载目录 === '' || !existsSync(挂载目录)) continue
      try {
        ctx.pluginPage.assets({ id: 插件名, mount: 皮肤.mount, dir: 挂载目录 })
      } catch (error) {
        config?.logger?.warn(`[dsh-skin] 挂载失败（${皮肤.id}）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    ctx.pluginPage.assets({ id: 插件名, mount: 'plugin', dir: fileURLToPath(new URL('./dsh-skin-client', import.meta.url)) })
    ctx.pluginPage.clientModule({ id: 插件名, src: `/plugin-assets/${插件名}/plugin/client.js` })

    ctx.pluginPage.json({
      id: 插件名,
      name: 'theme.json',
      // 现读：每次 GET 都按 active.json + 磁盘上的 CSS/sidecar 算（换皮肤刷新页面即可，不做 HMR）
      get: () => {
        const active = 读active(目录)
        const 皮肤 = 按id.get(active)
        if (皮肤 === undefined) return { active, css: '', backgroundMedia: null, assetBase: '', skins: skins.map((item) => ({ id: item.id, name: item.name })) }
        // 背景 src 在 skin.json 里是 `assets/x.jpg`（相对皮肤根）；挂载点已经是 assets 子目录 ⇒ 去掉前缀。
        const 规范背景 = (媒体: Record<string, unknown> | null): Record<string, unknown> | null => {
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
        return {
          active,
          css: 皮肤.css,
          backgroundMedia: 规范背景(皮肤.backgroundMedia),
          assetBase: 皮肤.assetBase,
          skins: skins.map((item) => ({ id: item.id, name: item.name })),
        }
      },
    })

    // 皮肤选择：写插件自己的 `<skinsDir>/active.json`（0600；宿主不替插件存值）
    ctx.pluginUi.register({
      id: `${插件名}:active`,
      label: '皮肤（dsh 皮肤资产）',
      kind: 'select',
      options: [{ value: 'off', label: '关闭皮肤' }, ...skins.map((皮肤) => ({ value: 皮肤.id, label: 皮肤.name }))],
      note: `皮肤目录：${目录}（转换产出 <id>.css + <id>.json；换肤后刷新页面生效）`,
      get: () => 读active(目录),
      set: (value: string) => {
        const file = join(目录, 'active.json')
        writeFileSync(file, `${JSON.stringify({ active: value }, null, 2)}\n`, { mode: 0o600 })
      },
    })
  },
}
