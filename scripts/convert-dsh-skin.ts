/**
 * **dsh 皮肤资产 → 大罗主题**转换器（`spec/dsh-plugin-adaptation.md` B 类车道）。
 *
 * 皮肤 = `skin.json` + `skin.css`（L1 token 重映射 + L2 语义选择器）+ `patches.css`（L3 自由选择器）
 * + 背景媒体 + 可选 hooks。dsh 的皮肤中心运行时（slot/remotes/index tap/hooks）大罗不照搬，
 * 但**皮肤资产本身可复用**：
 *
 * - **L1**：`--dsw-*` → 大罗 token（`:root` / `[data-theme="dark"]`），`var()` 引用解析；
 * - **L2/L3**：非 token 规则**保留**，每条选择器强制作用域到 `html[data-dsh-skin="<id>"]`
 *   （大罗页面在激活皮肤时置这个属性；L2 的目标由页面补 `data-dsh-surface/part/plugin` 属性）；
 *   `var(--dsw-*)` 引用改写成对应大罗 token（认不出的进报告，不猜）；
 * - **安全**：`@import` / `@font-face` / 外部或 `data:` URL 一律**拒绝并报告**（同皮肤中心安全管线口径）；
 *   `@media`/`@supports` 递归作用域；`@keyframes` 原样保留（皮肤自带动画名）。
 *
 * **不做**：hooks（受信逃逸舱）、皮肤中心的列表/试穿/持久化 UI。
 * **不复制皮肤内容进仓库**：转换在用户机器上跑，输出到用户指定路径。
 *
 * 退出码：0 成功 / 1 没有可映射的 token（不是色板皮肤）/ 2 输入非法。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** dsh L1 token → 大罗 token 的**显式**映射（宁缺毋滥：没把握的不猜，进「未映射」报告）。 */
export const TOKEN映射: Readonly<Record<string, string>> = {
  '--dsw-alias-bg-base': '--bg',
  '--dsw-alias-bg-layer-1': '--panel',
  '--dsw-alias-bg-layer-2': '--panel-2',
  '--dsw-alias-bg-layer-3': '--panel-2',
  '--dsw-alias-bg-overlay': '--panel',
  '--dsw-alias-border-l1': '--border',
  '--dsw-alias-border-l2': '--border',
  '--dsw-alias-border-l3': '--border-strong',
  '--dsw-alias-border-l4': '--border-strong',
  '--dsw-alias-label-primary': '--text',
  '--dsw-alias-label-primary-dimmed': '--text-2',
  '--dsw-alias-label-caption': '--text-3',
  '--dsw-alias-label-dimmed': '--text-3',
  '--dsw-alias-brand-primary': '--accent',
  '--dsw-alias-button-primary-fill': '--accent',
  '--dsw-alias-button-info-fill': '--accent',
  '--dsw-alias-interactive-bg-hover': '--accent-soft',
  '--dsw-alias-interactive-bg-active': '--accent-soft',
  // L2/L3 里会引用到、语义明确的几个（tooltip/侧栏/气泡等）
  '--dsw-alias-tooltip-fg': '--text',
  '--dsw-alias-tooltip-bg': '--panel',
  '--dsw-specific-sidebar-fill': '--panel',
  '--dsw-specific-bubble': '--panel-2',
  '--dsw-alias-state-business-primary': '--accent',
}

/** 反向表：dsh token → 大罗 token（作用域规则里的 var() 改写用）。 */
const 反查 = new Map(Object.entries(TOKEN映射))

/** 皮肤清单里我们真的用到/识别到的字段。 */
export interface SkinManifest {
  id: string
  name: string
  version?: string
  stylesheet: string
  /** L3 补丁（相对路径；缺省没有）。 */
  patches?: string
  hasPatches: boolean
  backgroundMedia: boolean
  /** 原样留给消费端（`sidecar`）：light/dark 的 src + scrim 渐变。 */
  background?: Record<string, unknown>
  /** 预览图（相对皮肤目录；设置页卡片用）。 */
  preview?: Record<string, unknown>
  hooks: boolean
}

export interface 映射条目 {
  dsh: string
  大罗: string
  light: string
  dark: string
}

export interface 转换报告 {
  id: string
  name: string
  源目录: string
  源样式表: string
  映射: 映射条目[]
  未映射: string[]
  缺值: Array<{ 大罗: string; 模式: 'light' | 'dark' }>
  /** 作用域到 `html[data-dsh-skin]` 的 L2/L3 规则数（含 patches）。 */
  作用域规则: number
  /** 被安全管线拒绝的规则数（@import / @font-face / 外部 URL）。 */
  拒绝规则: number
  /** 作用域规则里认不出的 `var(--dsw-*)` 引用（名字去重）。 */
  未解析引用: string[]
  说明: string[]
}

export interface 皮肤主题Sidecar {
  id: string
  name: string
  version?: string
  源目录: string
  backgroundMedia: Record<string, unknown> | null
  /** 预览图（light/dark 相对路径，如 `preview/light.jpg`）。 */
  preview: Record<string, unknown> | null
}

/** 读清单并校验最小形状。 */
export function 读清单(skinDir: string): SkinManifest {
  const file = join(skinDir, 'skin.json')
  if (!existsSync(file)) throw new Error(`皮肤目录里没有 skin.json：${skinDir}`)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new Error(`skin.json 不是合法 JSON：${file}`)
  }
  if (typeof raw !== 'object' || raw === null) throw new Error(`skin.json 不是对象：${file}`)
  const 记 = raw as Record<string, unknown>
  const contributes = (typeof 记.contributes === 'object' && 记.contributes !== null ? 记.contributes : {}) as Record<string, unknown>
  const id = typeof 记.id === 'string' ? 记.id : ''
  const name = typeof 记.name === 'string' ? 记.name : ''
  const stylesheet = typeof contributes.stylesheet === 'string' ? contributes.stylesheet : ''
  if (id === '' || name === '' || stylesheet === '') {
    throw new Error(`skin.json 缺 id / name / contributes.stylesheet：${file}`)
  }
  const patches = typeof contributes.patches === 'string' ? contributes.patches : undefined
  return {
    id,
    name,
    ...(typeof 记.version === 'string' ? { version: 记.version } : {}),
    stylesheet,
    ...(patches === undefined ? {} : { patches }),
    hasPatches: patches !== undefined,
    backgroundMedia: contributes.backgroundMedia !== undefined,
    ...(typeof contributes.backgroundMedia === 'object' && contributes.backgroundMedia !== null
      ? { background: contributes.backgroundMedia as Record<string, unknown> }
      : {}),
    ...(typeof 记.preview === 'object' && 记.preview !== null ? { preview: 记.preview as Record<string, unknown> } : {}),
    hooks: typeof 记.facets === 'object' && 记.facets !== null && (记.facets as Record<string, unknown>).client !== undefined,
  }
}

/** CSS 规则（`prelude` 是选择器或 `@media …` 的头部）。 */
export interface Css规则 {
  prelude: string
  body: string
  atRule: boolean
}

/** 括号感知的顶层规则扫描（支持 `@media` 这种嵌套块；不做完整 CSS 语法，够转换用）。 */
export function 拆分规则(css: string): Css规则[] {
  const 出: Css规则[] = []
  let i = 0
  while (i < css.length) {
    while (i < css.length && /\s/u.test(css[i] ?? '')) i += 1
    if (i >= css.length) break
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      i = end < 0 ? css.length : end + 2
      continue
    }
    let depth = 0
    let 起 = i
    let 找到 = false
    while (i < css.length) {
      const ch = css[i]
      if (ch === '{') {
        if (depth === 0) 找到 = true
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          i += 1
          break
        }
      }
      i += 1
    }
    if (!找到) break
    const 整块 = css.slice(起, i)
    const brace = 整块.indexOf('{')
    const prelude = 整块.slice(0, brace).trim()
    let body = 整块.slice(brace + 1)
    if (body.endsWith('}')) body = body.slice(0, -1)
    出.push({ prelude, body, atRule: prelude.startsWith('@') })
  }
  return 出
}

/** 从 CSS 文本里抠「每段 selector → token 声明表」（只收 `--dsw-*`；兼容旧判据）。 */
export function 解析token规则(css: string): Array<{ selector: string; tokens: Record<string, string> }> {
  const 结果: Array<{ selector: string; tokens: Record<string, string> }> = []
  for (const 条 of 拆分规则(css)) {
    if (条.atRule) continue
    const tokens: Record<string, string> = {}
    for (const decl of 条.body.matchAll(/(--dsw-[a-zA-Z0-9-]+)\s*:\s*([^;]+);/gu)) {
      tokens[decl[1] ?? ''] = (decl[2] ?? '').trim()
    }
    结果.push({ selector: 条.prelude, tokens })
  }
  return 结果
}

/** 解析值里的 `var(--dsw-*)` 引用（多趟；`--dsw-skin-scrim` 按 `keepScrim` 保留/固定 0）。 */
export function 解析值(value: string, tokens: Record<string, string>, depth = 0, keepScrim = true): { value: string; unresolved: boolean } {
  if (depth > 8) return { value, unresolved: true }
  let 变 = false
  let unresolved = false
  const 出 = value.replace(/var\(\s*(--dsw-[a-zA-Z0-9-]+)\s*(?:,\s*([^)]*))?\)/gu, (_all, name: string, fallback?: string) => {
    变 = true
    if (name === '--dsw-skin-scrim') return keepScrim ? `var(${name}, 0)` : '0'
    const 目标 = tokens[name]
    if (目标 !== undefined && 目标 !== value) {
      const 内 = 解析值(目标, tokens, depth + 1, keepScrim)
      if (!内.unresolved) return 内.value
    }
    if (fallback !== undefined) return fallback.trim()
    unresolved = true
    return 'initial'
  })
  return { value: 变 ? 出 : value, unresolved }
}

/** 逗号拆分选择器列表（括号感知：`:not(a, b)` 不能被拆开）。 */
export function 拆选择器(selector: string): string[] {
  const 出: string[] = []
  let depth = 0
  let 起 = 0
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      出.push(selector.slice(起, i).trim())
      起 = i + 1
    }
  }
  出.push(selector.slice(起).trim())
  return 出.filter((项) => 项 !== '')
}

/** 单条选择器作用域化到 `html[data-dsh-skin="<id>"]`（已在作用域内的不重复加）。 */
export function 作用域选择器(selector: string, skinId: string): string {
  const 根 = `html[data-dsh-skin="${skinId}"]`
  const 干 = selector.trim()
  if (干 === '' ) return 根
  if (干.includes('html[data-dsh-skin')) return 干
  if (干 === ':root' || 干 === 'html') return 根
  return `${根} ${干}`
}

/** 不安全声明：外部/协议相对/data URL（皮肤中心安全管线同口径：皮肤只能引用包内素材）。 */
function 不安全声明(body: string): string | undefined {
  const url = /url\(\s*['"]?((?:https?:)?\/\/|data:)[^)]*/iu.exec(body)
  if (url !== null) return `外部/内联 URL：${url[0].slice(0, 60)}`
  if (/@import/u.test(body)) return '@import'
  return undefined
}

/**
 * 先剥掉**语句级/不可作用域**的 at 规则：`@import`（外部样式）、`@font-face`（字体资产）。
 * 它们没有「选择器可作用域」，皮肤中心的安全管线同样是拒绝；这里如实计数而不是静默吞。
 */
export function 剥离不支持at规则(css: string): { css: string; rejected: string[] } {
  const rejected: string[] = []
  let 出 = css.replace(/@import[^;]*;/giu, (all) => {
    rejected.push(`@import：${all.trim().slice(0, 80)}`)
    return ''
  })
  出 = 出.replace(/@font-face\s*\{[^{}]*\}/giu, () => {
    rejected.push('@font-face')
    return ''
  })
  return { css: 出, rejected }
}

/** 把 L2/L3 规则作用域化（含 patches 拼接）；返回 CSS 与统计。 */
export function 作用域规则(
  rules: readonly Css规则[],
  skinId: string,
  options: { 已用token选择器?: (selector: string) => boolean; 保留引用?: boolean } = {},
): { css: string; 规则数: number; 拒绝: string[]; 未解析: string[] } {
  const 段: string[] = []
  const 拒绝: string[] = []
  const 未解析: string[] = []
  let 规则数 = 0
  /** 改写声明里的 `var(--dsw-*)`：映射到的换成大罗 token；认不出的留下并在报告里点名。 */
  const 改写声明 = (body: string): string =>
    body.replace(/var\(\s*(--dsw-[a-zA-Z0-9-]+)\s*(?:,\s*([^)]*))?\)/gu, (_all, name: string, fallback?: string) => {
      const 大罗 = 反查.get(name)
      if (大罗 !== undefined) return `var(${大罗}${fallback === undefined ? '' : `, ${fallback.trim()}`})`
      if (!未解析.includes(name)) 未解析.push(name)
      return fallback === undefined ? 'initial' : fallback.trim()
    })
  const 处理 = (list: readonly Css规则[]): void => {
    for (const 条 of list) {
      if (条.atRule) {
        const 头 = 条.prelude.toLowerCase()
        if (头.startsWith('@media') || 头.startsWith('@supports')) {
          const 内 = 作用域规则(拆分规则(条.body), skinId, options)
          拒绝.push(...内.拒绝)
          for (const 名 of 内.未解析) if (!未解析.includes(名)) 未解析.push(名)
          if (内.css.trim() !== '') {
            段.push(`${条.prelude} {\n${内.css}\n}`)
            规则数 += 内.规则数
          }
          continue
        }
        if (头.startsWith('@keyframes')) {
          段.push(`${条.prelude} {${条.body}}`) // 动画名沿用皮肤命名（冲突概率低；不做改名）
          continue
        }
        拒绝.push(`${条.prelude.split(/\s/u)[0] ?? '(at-rule)'}（不支持）`)
        continue
      }
      if (options.已用token选择器?.(条.prelude) === true) continue // 纯 token 的 :root/暗色块已单独产出
      const 问题 = 不安全声明(条.body)
      if (问题 !== undefined) {
        拒绝.push(`${条.prelude}（${问题}）`)
        continue
      }
      const 选择器s = 拆选择器(条.prelude)
      if (选择器s.length === 0) continue
      const 作用域 = 选择器s.map((选择器) => 作用域选择器(选择器, skinId)).join(', ')
      段.push(`${作用域} {${改写声明(条.body)}}`)
      规则数 += 1
    }
  }
  处理(rules)
  return { css: 段.join('\n'), 规则数, 拒绝, 未解析 }
}

/** 一次转换：清单 + CSS（+ patches CSS）→ 报告 + 输出 CSS + sidecar。 */
export function 转换皮肤(input: { manifest: SkinManifest; css: string; patchesCss?: string; 源目录: string }): {
  report: 转换报告
  css: string
  theme: 皮肤主题Sidecar
} {
  const { manifest } = input
  const 清洗后 = 剥离不支持at规则(input.css)
  const 规则 = 拆分规则(清洗后.css)
  const light: Record<string, string> = {}
  const dark: Record<string, string> = {}
  for (const 条 of 规则) {
    if (条.atRule) continue
    const 暗 = /dark/i.test(条.prelude)
    const 根 = /:root|html|body/.test(条.prelude) && !暗
    if (!根 && !暗) continue
    for (const decl of 条.body.matchAll(/(--dsw-[a-zA-Z0-9-]+)\s*:\s*([^;]+);/gu)) {
      const 目标 = 暗 ? dark : light
      目标[decl[1] ?? ''] = (decl[2] ?? '').trim()
    }
  }

  const 映射: 映射条目[] = []
  const 未映射 = new Set<string>()
  const 缺值: 转换报告['缺值'] = []
  for (const [dsh, 大罗] of Object.entries(TOKEN映射)) {
    const 原值 = light[dsh] ?? dark[dsh]
    if (原值 === undefined) continue
    const 亮 = light[dsh] === undefined ? undefined : 解析值(light[dsh]!, light).value
    const 暗 = dark[dsh] === undefined ? undefined : 解析值(dark[dsh]!, dark).value
    if (亮 === undefined) 缺值.push({ 大罗, 模式: 'light' })
    if (暗 === undefined) 缺值.push({ 大罗, 模式: 'dark' })
    if (亮 !== undefined || 暗 !== undefined) 映射.push({ dsh, 大罗, light: 亮 ?? '', dark: 暗 ?? '' })
  }
  for (const 条 of 规则) {
    if (条.atRule) continue
    for (const decl of 条.body.matchAll(/(--dsw-[a-zA-Z0-9-]+)\s*:/gu)) {
      const name = decl[1] ?? ''
      if (TOKEN映射[name] === undefined) 未映射.add(name)
    }
  }

  const 亮表 = new Map<string, string>()
  const 暗表 = new Map<string, string>()
  for (const 项 of 映射) {
    if (项.light !== '' && !亮表.has(项.大罗)) 亮表.set(项.大罗, 项.light)
    if (项.dark !== '' && !暗表.has(项.大罗)) 暗表.set(项.大罗, 项.dark)
  }
  const scrim = manifest.backgroundMedia ? 1 : 0
  const 亮声明 = [...亮表].map(([key, value]) => `  ${key}: ${value};`).join('\n')
  const 暗声明 = [...暗表].map(([key, value]) => `  ${key}: ${value};`).join('\n')
  const tokenCss = [
    `/* 由 scripts/convert-dsh-skin.ts 生成；源：${manifest.id}${manifest.version === undefined ? '' : `@${manifest.version}`}（${manifest.name}） */`,
    `/* L1 token + L2/L3（作用域 html[data-dsh-skin]）；hooks 与皮肤中心运行时未吸收。 */`,
    亮声明 === '' ? '' : `:root {\n  --dsw-skin-scrim: ${String(scrim)};\n${亮声明}\n}`,
    暗声明 === '' ? '' : `[data-theme="dark"] {\n${暗声明}\n}`,
  ].filter((段) => 段 !== '').join('\n\n')

  // L2：skin.css 里非 token 的规则；L3：patches.css 全量。两者都作用域到皮肤 id。
  const token选择器 = (选择器: string): boolean => 拆选择器(选择器).every((单条) => 单条 === ':root' || 单条 === 'html' || 单条 === 'body' || /^body\[data-ds-dark-theme\]$/u.test(单条) || /^:root$/u.test(单条))
  const l2 = 作用域规则(
    // at 规则（@media/@keyframes）要进作用域器递归处理；纯 token 的 :root/暗色块已单独产出
    规则.filter((条) => 条.atRule || !token选择器(条.prelude)),
    manifest.id,
    { 已用token选择器: token选择器 },
  )
  const 补丁清洗 = input.patchesCss === undefined ? { css: '', rejected: [] as string[] } : 剥离不支持at规则(input.patchesCss)
  const patches规则 = 补丁清洗.css === '' && 补丁清洗.rejected.length === 0
    ? { css: '', 规则数: 0, 拒绝: [] as string[], 未解析: [] as string[] }
    : 作用域规则(拆分规则(补丁清洗.css), manifest.id)
  const scopedCss = [
    l2.css,
    patches规则.css,
    `html[data-dsh-skin="${manifest.id}"] { --dsw-skin-scrim: ${String(scrim)}; }`,
  ].filter((段) => 段 !== '').join('\n\n')

  const 说明: string[] = []
  if (manifest.hasPatches) 说明.push('patches.css（L3）已作用域吸收；其中的 dsh 专属类名不会命中大罗 DOM（无害）')
  if (manifest.backgroundMedia) 说明.push('backgroundMedia 已吸收（客户端插件铺背景层）')
  if (manifest.hooks) 说明.push('hooks.mjs（受信逃逸舱）：未吸收')

  return {
    theme: {
      id: manifest.id,
      name: manifest.name,
      ...(manifest.version === undefined ? {} : { version: manifest.version }),
      源目录: input.源目录,
      backgroundMedia: manifest.background ?? null,
      preview: manifest.preview ?? null,
    },
    report: {
      id: manifest.id,
      name: manifest.name,
      源目录: input.源目录,
      源样式表: manifest.stylesheet,
      映射,
      未映射: [...未映射].sort(),
      缺值,
      作用域规则: l2.规则数 + patches规则.规则数,
      拒绝规则: 清洗后.rejected.length + 补丁清洗.rejected.length + l2.拒绝.length + patches规则.拒绝.length,
      未解析引用: [...new Set([...l2.未解析, ...patches规则.未解析])].sort(),
      说明,
    },
    css: `${tokenCss}\n\n${scopedCss}\n`,
  }
}

/** 格式化报告（CLI 文本输出）。 */
export function 格式化报告(report: 转换报告): string {
  const 行 = [
    `皮肤：${report.name}（${report.id}）  ${report.源样式表}`,
    `映射 ${String(report.映射.length)} 个 token：`,
    ...report.映射.map((项) => `  ${项.dsh} → ${项.大罗}  light=${项.light || '—'}  dark=${项.dark || '—'}`),
  ]
  if (report.未映射.length > 0) 行.push(`未映射 ${String(report.未映射.length)} 个（不猜，留给人补表）：${report.未映射.slice(0, 12).join(', ')}${report.未映射.length > 12 ? ' …' : ''}`)
  if (report.缺值.length > 0) 行.push(`缺值 ${String(report.缺值.length)} 处：${report.缺值.map((项) => `${项.大罗}(${项.模式})`).join(', ')}`)
  行.push(`作用域规则 ${String(report.作用域规则)} 条（L2/L3，作用域 html[data-dsh-skin]）`)
  if (report.拒绝规则 > 0) 行.push(`安全管线拒绝 ${String(report.拒绝规则)} 条（@import/@font-face/外部 URL）`)
  if (report.未解析引用.length > 0) 行.push(`未解析引用 ${String(report.未解析引用.length)} 个：${report.未解析引用.join(', ')}`)
  for (const 说明 of report.说明) 行.push(`说明：${说明}`)
  return 行.join('\n')
}

const 用法 = '用法：node scripts/convert-dsh-skin.ts <皮肤目录> [--out <css>] [--theme-json <sidecar>] [--report <报告>]'

async function main(): Promise<void> {
  const 参数 = process.argv.slice(2)
  const 位置: string[] = []
  let out: string | undefined
  let reportFile: string | undefined
  let themeFile: string | undefined
  for (let i = 0; i < 参数.length; i += 1) {
    const 项 = 参数[i]!
    if (项 === '--out') out = 参数[++i]
    else if (项 === '--report') reportFile = 参数[++i]
    else if (项 === '--theme-json') themeFile = 参数[++i]
    else if (项.startsWith('--')) {
      console.error(`✗ 未知参数：${项}\n${用法}`)
      process.exit(2)
    } else 位置.push(项)
  }
  const 皮肤目录 = 位置[0]
  if (皮肤目录 === undefined || 位置.length > 1) {
    console.error(用法)
    process.exit(2)
  }
  if (!existsSync(皮肤目录)) {
    console.error(`✗ 目录不存在：${皮肤目录}`)
    process.exit(2)
  }
  let manifest: SkinManifest
  try {
    manifest = 读清单(皮肤目录)
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const cssFile = join(皮肤目录, manifest.stylesheet)
  if (!existsSync(cssFile)) {
    console.error(`✗ 清单声明的样式表不存在：${cssFile}`)
    process.exit(2)
  }
  const patchesFile = manifest.patches === undefined ? undefined : join(皮肤目录, manifest.patches)
  if (patchesFile !== undefined && !existsSync(patchesFile)) {
    console.error(`✗ 清单声明的 patches 不存在：${patchesFile}`)
    process.exit(2)
  }
  const { report, css, theme } = 转换皮肤({
    manifest,
    css: readFileSync(cssFile, 'utf8'),
    ...(patchesFile === undefined ? {} : { patchesCss: readFileSync(patchesFile, 'utf8') }),
    源目录: 皮肤目录,
  })
  if (report.映射.length === 0) {
    console.error(`✗ 没有可映射的 L1 token（不是色板皮肤？）：${皮肤目录}`)
    process.exit(1)
  }
  if (out !== undefined) writeFileSync(out, `${css}\n`)
  else process.stdout.write(`${css}\n`)
  if (themeFile !== undefined) writeFileSync(themeFile, `${JSON.stringify(theme, null, 2)}\n`)
  if (reportFile !== undefined) writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`)
  else process.stderr.write(`${格式化报告(report)}\n`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
