import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 设计 token 层：**dsh 逐字移植**（spec/web-ui.md 决策 25 / 2026-09-17）。
 *
 * 判据的形状与别的判据不同：这里不比「有没有某个字符串」，而是**逐条比对值**——
 * `tokens.dsh.json` 是用 `.scratch/dsh-style-port/port-tokens.mjs` 从 dsh 源文件生成的一次快照
 * （三层 token + 字体/动效 + 圆角曲率 + 滚动条 + 代码调色板，亮暗各一份），
 * 本判据拿它跟 web 侧 `styles/page.css` 对账（P6 旧页删除后，token 的真相 = 这份样式表：
 * 它是 P0 迁移时从旧 `ui/page.css` **逐字搬过来**的，`packages/web/src/main.tsx:7` 直接 import 它）。
 * **任何一处值被改动/漏掉/写错都会红**，
 * 而「以后要跟新版 dsh 同步」只要重跑脚本 + 看这一条的 diff。
 *
 * 为什么不写「包含 --daluo-alias-label-primary」这种断言：那种断言在值被改错时照样绿
 * （本仓栽过多次：判据只证明"这个名字存在"，不证明它"是什么"）。
 */

const SNAPSHOT = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'tokens.dsh.json'), 'utf8'),
) as {
  counts: { static: number; alias: number; specific: number }
  static: { light: Record<string, string>; dark: Record<string, string> }
  alias: { light: Record<string, string>; dark: Record<string, string> }
  specific: { light: Record<string, string>; dark: Record<string, string> }
  code: { light: Record<string, string>; dark: Record<string, string> }
  typography: { light: Record<string, string>; dark: Record<string, string> }
  elevation: { light: Record<string, string>; dark: Record<string, string>; perElement: Record<string, string> }
  vars: Record<string, string>
  cornerShape: { name: string; value: string }
  scrollbar: Record<string, string>
  selectors: { light: string; dark: string }
}

const css = readFileSync(
  join(import.meta.dirname, '..', '..', 'web', 'src', 'styles', 'page.css'),
  'utf8',
)

const norm = (v: string): string => v.replace(/\s+/g, ' ').trim()

/** daluo 自己的名字（**不在 dsh 快照里**，各有专门判据）：过渡层短名 + 布局 token。 */
const LOCAL_TOKENS = [
  '--fg', '--muted', '--line', '--soft', '--bg', '--accent', '--warn', '--warnbg', '--danger',
  '--hover', '--active', '--user', '--hl-kw', '--hl-str', '--hl-com', '--hl-num',
  // 会话区度量（dsh 的对应值写在各规则的注释里：内容列宽 = clamp(680px,列宽*0.64,920px) 的等价物，
  // 两档字号来自 MessageItem/ChatView 的 content-font-size-secondary）
  '--daluo-content-font-size-secondary', '--daluo-content-font-delta-secondary',
  '--daluo-chat-content-width', '--daluo-composer-card-max-width',
  // 界面缩放（spec/web-ui.md 决策 62）：整页 scaling 的三件套——dsh 没有这一层（它是桌面壳窗口，
  // 尺寸由窗口管），所以是 daluo 自己的名字；判据在 ui-dsh-metrics.test.ts 的缩放那节。
  '--ui-scale', '--ui-vw', '--ui-vh',
]

/** `@supports` 条件清单——**先剥注释**：注释里也会出现同样的字面量（我第一版就被自己的注释骗过）。 */
const supportsConditions = (source: string): string[] =>
  [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@supports\s*([^{]+)\{/g)].map((m) => m[1]!.trim())

/** 字体栈里有没有**裸 monospace 条目**（不是子串匹配——dsh 的栈里 monospace 后面还跟空格）。 */
const hasBareMonospace = (stack: string): boolean =>
  stack.split(',').map((s) => s.trim()).includes('monospace')

/**
 * 取某一档的声明表。**同一选择器会有多块**（静态色阶一块、语义位一块、过渡层一块……），
 * 所以是「扫全部块并按顺序合并」，不是只取第一处。
 */
function tokensOf(source: string, selector: string): Map<string, string> {
  const out = new Map<string, string>()
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '')
  let from = 0
  for (;;) {
    const i = clean.indexOf(selector + '{', from)
    if (i < 0) break
    const close = clean.indexOf('}', i)
    for (const m of clean.slice(i, close).matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
      out.set(m[1]!, norm(m[2]!))
    }
    from = close
  }
  return out
}

/** 亮档 = `:root{…}` ∪ `:root,:root *{…}`（dsh 把派生阴影**逐元素**声明，好让组件重绑描边色；
    我们没有重绑需求，但仍按它的形状声明——所以解析时两块都要收）。 */
const light = (): Map<string, string> => new Map([...tokensOf(css, ':root'), ...tokensOf(css, ':root,:root *')])
const dark = (): Map<string, string> => tokensOf(css, ':root[data-theme="dark"]')

/** 逐条比对：返回「快照里有、而页面不是这个值」的条目（空数组 = 完全一致）。 */
function compare(map: Map<string, string>, want: Record<string, string>): string[] {
  const bad: string[] = []
  for (const [k, v] of Object.entries(want)) {
    const got = map.get(k)
    if (got !== norm(v)) bad.push(`${k}: 期望 ${norm(v)}，实际 ${got ?? '（缺失）'}`)
  }
  return bad
}

/** 反方向：页面里出现的 token 必须都在快照里（防「自己造一个 dsh 没有的 token」）。 */
function unknownTokens(map: Map<string, string>, known: Record<string, string>[]): string[] {
  const names = new Set(known.flatMap((k) => Object.keys(k)))
  return [...map.keys()].filter((k) => !names.has(k))
}

describe('设计 token 层（dsh 逐字移植）', () => {
  it('★ 三层 token 逐条对上 dsh 快照（亮暗各 163 条：static 73 / alias 79 / specific 11）', () => {
    expect(light().size).toBeGreaterThan(0)
    expect(compare(light(), SNAPSHOT.static.light)).toEqual([])
    expect(compare(light(), SNAPSHOT.alias.light)).toEqual([])
    expect(compare(light(), SNAPSHOT.specific.light)).toEqual([])
    expect(compare(dark(), SNAPSHOT.static.dark)).toEqual([])
    expect(compare(dark(), SNAPSHOT.alias.dark)).toEqual([])
    expect(compare(dark(), SNAPSHOT.specific.dark)).toEqual([])
    // 条数也钉住：漏抄一整档（比如 dark 的 specific 11 条）光靠 compare 是发现不了的
    // ——compare 只查「快照里有的」在不在，少了一整档就等于「快照里那些键全缺失」，那会红；
    //    但反过来「多抄了几条 dsh 没有的」得靠下面这行。
    const known = [
      SNAPSHOT.static, SNAPSHOT.alias, SNAPSHOT.specific, SNAPSHOT.code,
      { light: SNAPSHOT.vars }, { light: SNAPSHOT.scrollbar },
      { light: SNAPSHOT.elevation.light }, { light: SNAPSHOT.elevation.perElement },
      { light: SNAPSHOT.typography.light },
      { light: { [SNAPSHOT.cornerShape.name]: SNAPSHOT.cornerShape.value } },
      { light: Object.fromEntries(LOCAL_TOKENS.map((k) => [k, ''])) },
    ]
    expect(unknownTokens(light(), known.map((t) => t.light)), '亮档不该有 dsh 与本地清单之外的 token').toEqual([])
  })

  it('★ 静态色阶：亮暗只差一个值（dsh 设计如此——色阶本身不随主题变）', () => {
    const lightStatic = SNAPSHOT.static.light
    const darkStatic = SNAPSHOT.static.dark
    const diff = Object.keys(lightStatic).filter((k) => lightStatic[k] !== darkStatic[k])
    expect(diff, '唯一该不同的是 neutral-bluish-60（245,246,247 → 249,250,251）').toEqual(['--daluo-static-neutral-bluish-60'])
    // 页面上（改名前）这个值也要真的分档
    expect(light().get('--daluo-static-neutral-bluish-60')).toBe('rgb(245, 246, 247)')
    expect(dark().get('--daluo-static-neutral-bluish-60')).toBe('rgb(249, 250, 251)')
  })

  it('★ 字体与动效：dsh 的两套字体栈，且代码栈**不带裸 monospace 尾巴**', () => {
    expect(compare(light(), SNAPSHOT.vars)).toEqual([])
    const code = light().get('--daluo-font-family-code') ?? ''
    expect(hasBareMonospace(code), 'dsh 注释点名的坑：带裸 monospace ⇒ Windows 中文掉 SimSun').toBe(false)
    expect(code).toContain("'SF Mono'")
    expect(light().get('--daluo-font-family')).toContain("'PingFang SC'")
    // **接线**：栈定义了但没人用 = 白定义（本页 39 处字体声明都该走它）
    expect(css, '页面里不该再有裸 ui-monospace').not.toContain('ui-monospace')
    expect(css.match(/var\(--daluo-font-family-code\)/g)?.length ?? 0).toBeGreaterThan(20)
  })

  it('★ 圆角曲率与滚动条皮肤：两处 @supports 门都在（门是承重的）', () => {
    expect(css, '超椭圆曲率').toContain('@supports (corner-shape: superellipse(1.5))')
    expect(light().get(SNAPSHOT.cornerShape.name)).toBe(SNAPSHOT.cornerShape.value)
    expect(compare(light(), SNAPSHOT.scrollbar)).toEqual([])
    expect(css, 'thumb 用我们的 token').toContain('background:var(--daluo-scrollbar-thumb)')
    // 标准路与伪元素路**互斥**：非 auto 的 scrollbar-width/color 会让 Chromium 丢弃
    // ::-webkit-scrollbar-thumb:hover（dsh 实测）——所以标准路必须被门住
    expect(supportsConditions(css), '标准路必须门在 @supports not selector(::-webkit-scrollbar) 里').toContain(
      'not selector(::-webkit-scrollbar)',
    )
  })

  it('★ 代码高亮调色板走 dsh shiki 那张表（亮暗各一套），旧的四类短名只是别名', () => {
    expect(compare(light(), SNAPSHOT.code.light)).toEqual([])
    expect(compare(dark(), SNAPSHOT.code.dark)).toEqual([])
    for (const [short, long] of [
      ['--hl-kw', '--daluo-code-keyword'],
      ['--hl-str', '--daluo-code-string'],
      ['--hl-com', '--daluo-code-comment'],
      ['--hl-num', '--daluo-code-constant'],
    ]) {
      expect(light().get(short!), `${short} 必须是别名`).toBe(`var(${long})`)
    }
  })

  it('★ 过渡层：旧短名一律指向 alias（不许写字面色）——这是「整页换肤」的唯一开关', () => {
    const legacy = ['--fg', '--muted', '--line', '--soft', '--bg', '--accent', '--warn', '--warnbg', '--danger', '--hover', '--active', '--user']
    for (const name of legacy) {
      const v = light().get(name)
      expect(v, `${name} 缺失`).toBeDefined()
      expect(v, `${name} 必须是 var(--daluo-…) 而不是字面色`).toMatch(/^var\(--daluo-(alias|specific)-/)
    }
    expect(dark().has('--fg'), '暗色不该再单独覆盖短名（别名自己会翻）').toBe(false)
  })

  it('★ 排印：dsh 的 180 条 `--dsw-font-*` 逐条对上（标题/正文/代码，全是 calc(Npx + delta)）', () => {
    expect(compare(light(), SNAPSHOT.typography.light)).toEqual([])
    expect(Object.keys(SNAPSHOT.typography.light).length, 'dsh 的排印表条数').toBeGreaterThan(150)
    // 语义：字号必须跟着对话字号偏好走（calc + delta），不是写死的 px —— 这是 dsh 排版稳的机制
    expect(light().get('--daluo-font-markdown-h1')).toContain('calc(21px + var(--daluo-content-font-delta))')
    expect(light().get('--daluo-font-xxs-12')).toBe('12px/18px var(--daluo-font-family)')
    // 六档字号梯（xxs-12 … xl-24）+ 代码排印档都在；**没有** `--dsw-font-mono` 这条
    // （dsh 自己在 TextPreview 里写成 `var(--dsw-font-mono, ui-monospace, monospace)` 的带回退形态 ⇒ 上游就没有它）
    for (const k of ['--daluo-font-xxs-12', '--daluo-font-xs-13', '--daluo-font-s-14', '--daluo-font-m-18', '--daluo-font-l-20', '--daluo-font-xl-24']) {
      expect(light().has(k), k).toBe(true)
    }
    expect(light().get('--daluo-font-markdown-code')).toContain('--daluo-font-family-code')
    expect(Object.keys(SNAPSHOT.typography.light).some((k) => /mono/.test(k)), '上游没有 font-mono（它在组件里带回退）').toBe(false)
  })

  it('★ 阴影/描边（composer 卡片与浮层的分离靠它）：逐条对 dsh 的 elevation 表', () => {
    expect(compare(light(), SNAPSHOT.elevation.light)).toEqual([])
    expect(compare(light(), SNAPSHOT.elevation.perElement)).toEqual([])
    // 语义：柔光阴影**必须**由 0.5px 描边起头（dsh 的设计：分离靠描边，不靠粗阴影）
    expect(light().get('--daluo-elevation-soft')).toMatch(/^var\(--daluo-elevation-stroke\)/)
    expect(light().get('--daluo-elevation-stroke')).toBe('0 0 0 0.5px var(--daluo-elevation-stroke-color)')
  })

  describe('圆角曲率与整圆形状的**配对**（判据取自 dsh 自己的 spec，不是我们发明的）', () => {
    // dsh `ui-theme/tests/corner-shape-styles.client.spec.ts` 的原文约束：
    // *a superellipse deforms a circle into a squircle (a spinner would visibly wobble) and squares off
    //  capsule ends* ⇒ 每条「整圆」半径都必须在自己那条规则里配一个 `corner-shape: round`。
    // 移植时**先栽了一次**：整页状态点被揉成方点、胶囊两端被削平（活体截图里看得见）——
    // 所以这条判据连同「整圆」的判定函数一起照抄过来，免得下次再栽。

    /** 整圆判定（逐字照抄 dsh）：50%/100%，或 ≥99px 的胶囊半径。 */
    function isFullRound(value: string): boolean {
      return value.split(/\s+/).some((part) => part === '50%' || part === '100%' || (part.endsWith('px') && Number.parseFloat(part) >= 99))
    }

    /** 页面样式表里所有规则（扁平扫描：本页 CSS 没有嵌套）。 */
    function rulesOf(source: string): { selector: string; decls: string }[] {
      const clean = source.replace(/\/\*[\s\S]*?\*\//g, ' ')
      return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), decls: m[2]! }))
    }

    /** 缺配对的整圆规则（返回选择器）。 */
    function unpairedFullRound(source: string): string[] {
      return rulesOf(source)
        .filter((r) => r.decls.split(';').some((d) => {
          const [k, v] = d.split(':')
          return k?.trim() === 'border-radius' && isFullRound(v ?? '')
        }))
        .filter((r) => !/corner-shape\s*:\s*round/.test(r.decls))
        .map((r) => r.selector)
    }

    it('★ 页面里没有「整圆却没配对 corner-shape:round」的规则（动过的 8 条各有一处）', () => {
      expect(unpairedFullRound(css)).toEqual([])
      // 正面对照：这些整圆规则确实存在（否则上面那条空数组是「一个整圆都没有」的假绿）
      const full = rulesOf(css).filter((r) => /border-radius\s*:\s*(999px|50%)/.test(r.decls))
      expect(full.length, '整圆规则数（少了说明扫描本身失锚）').toBeGreaterThanOrEqual(7)
    })

    it('★ 曲率只在 @supports 门里声明与应用（不支持 corner-shape 的引擎保持圆弧）', () => {
      expect(supportsConditions(css)).toContain('(corner-shape: superellipse(1.5))')
      // token 与应用都在同一个门里：门一关，两者一起消失（不留半截）
      const guardStart = css.indexOf('@supports (corner-shape: superellipse(1.5))')
      const guardBody = css.slice(guardStart, css.indexOf('}', css.indexOf('*,*::before,*::after')))
      expect(guardBody).toContain('--daluo-corner-shape:superellipse(1.5)')
      expect(guardBody).toContain('corner-shape:var(--daluo-corner-shape)')
    })

    it('变异：去掉一条配对 ⇒ 配对判据必须红（且只红这一条规则）', () => {
      const src = css
      // 锚点要**唯一**，这只靶子已经换过两次，两次栽的都是同一件事：拿别的规则的后半截当锚点。
      // ① 起初写 `.hero .hero-tips span` 那条的后半截，而那条规则在 2026-09-17 的 hero 对齐里被撤掉了；
      // ② 改打 `button.chip` 后，2026-09-20 决策 68 又把 chip 从 999px 胶囊改成 r8（dsh 的 chip 本就不是
      //    胶囊）⇒ 它不再属于「整圆」，锚点失配。现在直接打 `.tobottom`（回到底部那条胶囊按钮，
      //    它的 `corner-shape:round` 写在规则开头，片段天然唯一）。
      const mutated = src.replace('.tobottom{corner-shape:round;', '.tobottom{')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      expect(unpairedFullRound(mutated)).toEqual(['.tobottom'])
    })
  })

  describe('变异对照（每条都必须证明「改到了源码」）', () => {
    it('改一条 alias 暗档的值 ⇒ 快照比对必须报出差异', () => {
      const src = css
      const mutated = src.replace('--daluo-alias-label-primary:var(--daluo-static-neutral-bluish-50);', '--daluo-alias-label-primary:var(--daluo-static-neutral-bluish-100);')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      expect(compare(tokensOf(mutated, ':root[data-theme="dark"]'), SNAPSHOT.alias.dark).length).toBeGreaterThan(0)
    })

    it('把短名改成字面色 ⇒ 过渡层判据必须红', () => {
      const src = css
      const mutated = src.replace('--fg:var(--daluo-alias-label-primary);', '--fg:#1f2328;')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      expect(tokensOf(mutated, ':root').get('--fg')).not.toMatch(/^var\(/)
    })

    it('去掉滚动条那道 @supports 门 ⇒ 结构判据必须红', () => {
      const src = css
      const mutated = src.replace('@supports not selector(::-webkit-scrollbar){', '@supports (display: block){')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      // 判在**条件清单**上，不是子串：注释里也写着这串字面量（第一版就是这么被骗过去的）
      expect(supportsConditions(mutated)).not.toContain('not selector(::-webkit-scrollbar)')
    })

    it('给代码字体栈加回裸 monospace 尾巴 ⇒ 字体判据必须红', () => {
      const src = css
      const mutated = src.replace("'PingFang SC', 'Microsoft YaHei';", "'PingFang SC', 'Microsoft YaHei', monospace;")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      expect(hasBareMonospace(tokensOf(mutated, ':root').get('--daluo-font-family-code') ?? '')).toBe(true)
    })

    it('造一个 dsh 没有的 token ⇒ 反方向判据必须红', () => {
      const src = css
      const mutated = src.replace('--daluo-alias-bg-base:var(--daluo-static-neutral-bluish-00);', '--daluo-alias-bg-base:var(--daluo-static-neutral-bluish-00);\n  --daluo-alias-invented:rgb(1, 2, 3);')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const known = [SNAPSHOT.static, SNAPSHOT.alias, SNAPSHOT.specific, SNAPSHOT.code]
      expect(unknownTokens(tokensOf(mutated, ':root'), known.map((t) => t.light))).toContain('--daluo-alias-invented')
    })
  })
})
