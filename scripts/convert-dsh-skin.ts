/**
 * **dsh 皮肤资产 → 大罗主题（L1 token 层）转换器**（`spec/dsh-plugin-adaptation.md` B 类车道的第一笔真实吸收）。
 *
 * 背景：社区皮肤（如 skin-center 的 `blue-fantasy`）是「`skin.json` 清单 + `skin.css`」的数据包，
 * 其中 L1 层只是**把 dsh 的设计 token（`--dsw-*`）重映射成另一套色板**。dsh 的皮肤中心运行时
 * （slot/remotes/index tap/hooks）大罗不照搬（不是同一套壳），但**这套色板本身是可复用的资产**。
 * 本转换器只做一件确定的事：把 `skin.css` 里的 `--dsw-*` 声明解析出来，按映射表换成大罗的
 * `:root` / `[data-theme="dark"]` token。
 *
 * **明确不做**（报告里逐条计数，不假装覆盖）：
 * - L2/L3（语义选择器、`patches.css` 自由选择器）——依赖 dsh 的 DOM 结构与 `data-slot` 标记；
 * - `backgroundMedia`（壁纸/插画）、`hooks.mjs`（受信逃逸舱）、preview 资源——那是皮肤中心的运行时；
 * - 不改写、不复制皮肤内容进仓库：转换在**用户机器上**跑，输出到用户指定路径。
 *
 * 退出码：0 成功 / 1 没有可映射的 token（皮肤不是 L1 色板，转换没有意义）/ 2 输入非法（用法、路径、清单坏）。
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
}

/** 皮肤清单里我们真的用到/识别到的字段（其余字段原样忽略，报告里说明）。 */
export interface SkinManifest {
  id: string
  name: string
  version?: string
  stylesheet: string
  hasPatches: boolean
  backgroundMedia: boolean
  /** 原样留给消费端（`sidecar`）：light/dark 的 src + scrim 渐变（没有背景媒体 = 缺席）。 */
  background?: Record<string, unknown>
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
  /** 成功映射的 token（light/dark 各一份解析后的值）。 */
  映射: 映射条目[]
  /** 没映射的 dsh token（名字 + 计数；逐条列名字便于下一个人补表）。 */
  未映射: string[]
  /** 大罗 token 里拿不到值的（比如皮肤只在 dark 里声明了）：如实记，不补猜。 */
  缺值: Array<{ 大罗: string; 模式: 'light' | 'dark' }>
  /** 被丢弃的规则数（L2/L3 选择器、root/body 的基础色等）。 */
  丢弃规则: number
  说明: string[]
}

/** 读清单并校验最小形状（fail loud：皮肤中心用 schema，这里只校验转换必需的三项）。 */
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
  return {
    id,
    name,
    ...(typeof 记.version === 'string' ? { version: 记.version } : {}),
    stylesheet,
    hasPatches: typeof contributes.patches === 'string',
    backgroundMedia: contributes.backgroundMedia !== undefined,
    background: typeof contributes.backgroundMedia === 'object' && contributes.backgroundMedia !== null
      ? (contributes.backgroundMedia as Record<string, unknown>)
      : undefined,
    hooks: typeof 记.facets === 'object' && 记.facets !== null && (记.facets as Record<string, unknown>).client !== undefined,
  }
}

/** 从 CSS 文本里抠「每段 selector → token 声明表」（只收 `--dsw-*`）。 */
export function 解析token规则(css: string): Array<{ selector: string; tokens: Record<string, string> }> {
  const 结果: Array<{ selector: string; tokens: Record<string, string> }> = []
  for (const 匹配 of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selector = (匹配[1] ?? '').trim()
    const body = 匹配[2] ?? ''
    const tokens: Record<string, string> = {}
    for (const decl of body.matchAll(/(--dsw-[a-zA-Z0-9-]+)\s*:\s*([^;]+);/gu)) {
      tokens[decl[1] ?? ''] = (decl[2] ?? '').trim()
    }
    结果.push({ selector, tokens })
  }
  return 结果
}

/** 解析值里的 `var(--dsw-*)` 引用（多趟；`--dsw-skin-scrim` 固定当 0）。 */
export function 解析值(value: string, tokens: Record<string, string>, depth = 0, keepScrim = true): { value: string; unresolved: boolean } {
  if (depth > 8) return { value, unresolved: true }
  let 变 = false
  let unresolved = false
  const 出 = value.replace(/var\(\s*(--dsw-[a-zA-Z0-9-]+)\s*(?:,\s*([^)]*))?\)/gu, (_all, name: string, fallback?: string) => {
    变 = true
    // scrim 是「背景遮罩强度」：dsh 运行时按滑杆写；大罗这边由主题自己给缺省值，
    // 保留 `var()` 引用并在产出里定义 `--dsw-skin-scrim`（有壁纸时 1 = 半透明面板，否则 0）。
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

/** 一次转换：清单 + CSS 文本 → 报告 + 输出 CSS。纯函数（判据不需要磁盘）。 */
export function 转换皮肤(input: { manifest: SkinManifest; css: string; 源目录: string }): {
  report: 转换报告
  css: string
  theme: {
    id: string
    name: string
    version?: string
    源目录: string
    backgroundMedia: Record<string, unknown> | null
  }
} {
  const { manifest } = input
  const 规则 = 解析token规则(input.css)
  const light: Record<string, string> = {}
  const dark: Record<string, string> = {}
  let 丢弃规则 = 0
  for (const 条 of 规则) {
    const 暗 = /dark/i.test(条.selector)
    const 根 = /:root|html|body/.test(条.selector) && !暗
    if (!根 && !暗) {
      丢弃规则 += 1 // L2/L3 选择器：依赖 dsh DOM 标记，大罗不照搬
      continue
    }
    Object.assign(暗 ? dark : light, 条.tokens)
  }

  const 映射: 映射条目[] = []
  const 未映射 = new Set<string>()
  const 缺值: 转换报告['缺值'] = []
  for (const [dsh, 大罗] of Object.entries(TOKEN映射)) {
    const 原值 = light[dsh] ?? dark[dsh]
    if (原值 === undefined) continue
    const 亮 = light[dsh] === undefined ? undefined : 解析值(light[dsh], light).value
    const 暗 = dark[dsh] === undefined ? undefined : 解析值(dark[dsh], dark).value
    if (亮 === undefined) 缺值.push({ 大罗, 模式: 'light' })
    if (暗 === undefined) 缺值.push({ 大罗, 模式: 'dark' })
    if (亮 !== undefined || 暗 !== undefined) {
      映射.push({ dsh, 大罗, light: 亮 ?? '', dark: 暗 ?? '' })
    }
  }
  for (const 条 of 规则) {
    for (const name of Object.keys(条.tokens)) {
      if (TOKEN映射[name] === undefined) 未映射.add(name)
    }
  }

  // 同一大罗 token 被多个 dsh token 映射：**显式映射表里靠前的赢**（Object.entries 保持插入序）。
  const 亮表 = new Map<string, string>()
  const 暗表 = new Map<string, string>()
  for (const 项 of 映射) {
    if (项.light !== '' && !亮表.has(项.大罗)) 亮表.set(项.大罗, 项.light)
    if (项.dark !== '' && !暗表.has(项.大罗)) 暗表.set(项.大罗, 项.dark)
  }
  // 有壁纸 ⇒ 面板半透明（scrim=1）；没有 ⇒ 不透明（0）。消费者的背景层只在有背景时启用。
  const scrim = manifest.backgroundMedia ? 1 : 0
  const 亮声明 = [...亮表].map(([key, value]) => `  ${key}: ${value};`).join('\n')
  const 暗声明 = [...暗表].map(([key, value]) => `  ${key}: ${value};`).join('\n')
  const css = [
    `/* 由 scripts/convert-dsh-skin.ts 生成；源：${manifest.id}${manifest.version === undefined ? '' : `@${manifest.version}`}（${manifest.name}） */`,
    `/* 吸收 L1 token + 背景媒体；L2/L3 选择器与 hooks 未吸收（见转换报告）。 */`,
    亮声明 === '' ? '' : `:root {\n  --dsw-skin-scrim: ${String(scrim)};\n${亮声明}\n}`,
    暗声明 === '' ? '' : `[data-theme="dark"] {\n${暗声明}\n}`,
  ].filter((段) => 段 !== '').join('\n\n')

  const 说明: string[] = []
  if (manifest.hasPatches) 说明.push('皮肤带 patches.css（L3 自由选择器）：未吸收')
  if (manifest.backgroundMedia) 说明.push('皮肤带 backgroundMedia（壁纸/插画）：未吸收')
  if (manifest.hooks) 说明.push('皮肤带 hooks.mjs（受信逃逸舱）：未吸收')

  return {
    theme: {
      id: manifest.id,
      name: manifest.name,
      ...(manifest.version === undefined ? {} : { version: manifest.version }),
      源目录: input.源目录,
      backgroundMedia: manifest.background ?? null,
    },
    report: {
      id: manifest.id,
      name: manifest.name,
      源目录: input.源目录,
      源样式表: manifest.stylesheet,
      映射,
      未映射: [...未映射].sort(),
      缺值,
      丢弃规则,
      说明,
    },
    css,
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
  if (report.丢弃规则 > 0) 行.push(`丢弃 ${String(report.丢弃规则)} 段非 token 规则（L2/L3/基础色）`)
  for (const 说明 of report.说明) 行.push(`未吸收：${说明}`)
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
  const { report, css, theme } = 转换皮肤({ manifest, css: readFileSync(cssFile, 'utf8'), 源目录: 皮肤目录 })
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
