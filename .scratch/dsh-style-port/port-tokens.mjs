#!/usr/bin/env node
/**
 * 把 dsh（DeepSeek Harness）的设计 token 层**逐字**移植成 daluo 的 token 层。
 *
 * 为什么不手抄：token 表 200+ 条、亮暗两套，手抄必然出转录错误，而且无法复核。
 * 本脚本读 dsh 的**源文件**，只做两件机械的事——①前缀改名 `--dsw-`→`--daluo-`
 * （外加 dsh 自己那三个零散前缀 `--ds-`/`--dsh-`），②选择器改名
 * （`body` → `:root`、`body[data-ds-dark-theme]` → `:root[data-theme="dark"]`，与 daluo 既有的主题接缝一致）。
 * 产物：①可直接贴进 `packages/server/src/ui.ts` 的 CSS 块；②`packages/server/tokens.dsh.json` 快照
 * （判据拿它跟 ui.ts 里的实际声明逐条比对，防止后续漂移）。
 *
 * 用法：node .scratch/dsh-style-port/port-tokens.mjs > .scratch/dsh-style-port/tokens.css
 *      node .scratch/dsh-style-port/port-tokens.mjs --json   # 只出快照
 *
 * 上游来源（dsh 仓，路径与行号见 SRC）：
 *   packages/client/ui-theme/src/styles/{design-platform,base,corner-shape,scrollbar}.css
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH = '/Users/zhangzhi/Documents/myproject/deepseek-harness/packages/client/ui-theme/src/styles'
export const SRC = {
  platform: join(DSH, 'design-platform.css'),
  base: join(DSH, 'base.css'),
  corner: join(DSH, 'corner-shape.css'),
  scrollbar: join(DSH, 'scrollbar.css'),
  shiki: join(DSH, 'shiki.css'),
  elevation: join(DSH, 'gradient-shadow-text.css'),
}

/** 模板字面量纪律：ui.ts 的 CSS 在 TS 反引号模板里 ⇒ 注释里的反引号会把模板提前闭合（栽过 12 次）。 */
const sanitize = (s) => s.replace(/`/g, "'")

/** token 改名：dsh 的三条前缀 + shiki 的调色板名，一并收编到 daluo 自己的命名空间。 */
const rename = (s) =>
  s
    .replace(/--shiki-token-/g, '--daluo-code-')
    .replace(/--shiki-foreground/g, '--daluo-code-fg')
    .replace(/--shiki-background/g, '--daluo-code-bg')
    .replace(/--dsw-/g, '--daluo-')
    .replace(/--dsh-scrollbar-/g, '--daluo-scrollbar-')
    // 运行时字号变量（dsh 由它的 theme-presenter 写在 body 上；我们由页面 JS 写在 :root 上，名字对齐）
    .replace(/--dsh-content-font-/g, '--daluo-content-font-')
    .replace(/--ds-font-family-code/g, '--daluo-font-family-code')
    .replace(/--ds-ease-in-out/g, '--daluo-ease-in-out')
    .replace(/--ds-transition-duration/g, '--daluo-transition-duration')

/**
 * 从一份 CSS 文本里按选择器取出 `--x: y;` 声明（保序，值原样，不解析 var() 链）。
 * **同一选择器可能出现多块**（dsh 的 design-platform.css 就是 static 一块、alias+specific 另一块，
 * 亮暗各两份）——所以是「取全部匹配块并按文档顺序合并」，不是只取第一处（第一版只取第一处，
 * 结果 alias/specific 各 0 条，幸好脚本自己把条数打出来了）。
 */
function declsOf(css, selector) {
  const out = new Map()
  let from = 0
  let seen = 0
  for (;;) {
    const i = css.indexOf(selector, from)
    if (i < 0) break
    // 选择器必须是块头（前面是行首/空白），避免把 `body *`、`@supports ... body,` 之类误当块头
    const prev = css[i - 1]
    if (i !== 0 && prev !== '\n' && prev !== '}' && prev !== ' ') {
      from = i + selector.length
      continue
    }
    const open = css.indexOf('{', i)
    const close = css.indexOf('}', open)
    if (open < 0 || close < 0) break
    seen += 1
    for (const m of css.slice(open + 1, close).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim())
    from = close
  }
  if (seen === 0) throw new Error(`selector not found: ${selector}`)
  return out
}

const platform = readFileSync(SRC.platform, 'utf8')
const base = readFileSync(SRC.base, 'utf8')
const corner = readFileSync(SRC.corner, 'utf8')
const scrollbar = readFileSync(SRC.scrollbar, 'utf8')
const shiki = readFileSync(SRC.shiki, 'utf8')
const elevation = readFileSync(SRC.elevation, 'utf8')

/**
 * 通用块扫描：返回 [{selector, decls}]（保序，剥注释）。
 * 为什么不用上面那个 declsOf：这份表的选择器是 `body` / `body, body *` / `body[data-ds-dark-theme]`，
 * 且**同一个 token 在不同块里各声明一次**（dsh 故意逐元素声明派生阴影，好让组件重绑描边色）——
 * 按选择器取块在这里不够用。
 */
function blocksOf(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const out = []
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({ selector: m[1].trim().replace(/\s+/g, ' '), decls: m[2] })
  return out
}
const ELEV3 = /^--dsw-(elevation|shadow|mask)-/
const FONT3 = /^--dsw-font-/
const elevTokens = (block) => {
  const out = new Map()
  for (const m of block.decls.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) if (ELEV3.test(m[1])) out.set(m[1], m[2].trim())
  return out
}
const elevBlocks = blocksOf(elevation).map((b) => ({ selector: b.selector, tokens: elevTokens(b) })).filter((b) => b.tokens.size > 0)
/** 排印 token（`--dsw-font-markdown-h1` 这种 `size/line-height family` 简写 + 拆开的各分量）。 */
const fontBlocks = blocksOf(elevation).map((b) => ({
  selector: b.selector,
  tokens: new Map([...b.decls.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].filter((m) => FONT3.test(m[1])).map((m) => [m[1], m[2].trim()])),
})).filter((b) => b.tokens.size > 0)

/** 只保留某一档（static/alias/specific）的 token。 */
/** 快照里存的是**改后**的名字——它要跟 ui.ts 里的实际声明逐条对上。 */
const renamedMap = (m) => Object.fromEntries([...m].map(([k, v]) => [rename(k), rename(v)]))

const tier = (m, name) => new Map([...m].filter(([k]) => k.startsWith(`--dsw-${name}-`)))

const TOKENS = {
  static: { light: tier(declsOf(platform, 'body {'), 'static'), dark: tier(declsOf(platform, 'body[data-ds-dark-theme] {'), 'static') },
  alias: {
    light: tier(declsOf(platform, 'body {'), 'alias'),
    dark: tier(declsOf(platform, 'body[data-ds-dark-theme] {'), 'alias'),
  },
  specific: {
    light: tier(declsOf(platform, 'body {'), 'specific'),
    dark: tier(declsOf(platform, 'body[data-ds-dark-theme] {'), 'specific'),
  },
}
// alias/specific 在同一块里（同两个 body 选择器）——上面两次 declsOf 各自解析一次同样内容，按前缀切开即可。
const lightAll = declsOf(platform, 'body {')
const darkAll = declsOf(platform, 'body[data-ds-dark-theme] {')

/** 整条声明改名（**键和值都要改**：alias 的值是 `var(--dsw-static-…)`，只改键会留下悬空引用）。 */
const cssBlocks = (m) => [...m].map(([k, v]) => rename(`  ${k}:${v};`)).join('\n')

const baseVars = [...declsOf(base, ':root {')].map(([k, v]) => '  ' + k + ':' + v + ';').join('\n')
const cornerVar = [...declsOf(corner, ':root {')][0]

const snapshot = {
  schema: 1,
  note:
    'dsh 设计 token 层的逐字快照（由 .scratch/dsh-style-port/port-tokens.mjs 从 dsh 源生成，只改前缀与选择器名）。' +
    'ui.test.ts 拿它跟 ui.ts 里声明的 token 逐条比对——任何漂移都会被这条判据抓住；重跑脚本可再同步上游。',
  source: {
    repo: 'deepseek-harness',
    files: [
      'packages/client/ui-theme/src/styles/design-platform.css',
      'packages/client/ui-theme/src/styles/base.css',
      'packages/client/ui-theme/src/styles/corner-shape.css',
      'packages/client/ui-theme/src/styles/scrollbar.css',
    ],
  },
  selectors: { light: ':root', dark: ':root[data-theme="dark"]' },
  counts: {
    static: TOKENS.static.light.size,
    alias: TOKENS.alias.light.size,
    specific: TOKENS.specific.light.size,
  },
  static: { light: renamedMap(TOKENS.static.light), dark: renamedMap(TOKENS.static.dark) },
  alias: { light: renamedMap(TOKENS.alias.light), dark: renamedMap(TOKENS.alias.dark) },
  specific: { light: renamedMap(TOKENS.specific.light), dark: renamedMap(TOKENS.specific.dark) },
  vars: renamedMap(declsOf(base, ':root {')),
  cornerShape: cornerVar ? { name: rename(cornerVar[0]), value: cornerVar[1] } : null,
  scrollbar: renamedMap(new Map([...declsOf(scrollbar, 'body {')].filter(([k]) => k.startsWith('--dsh-scrollbar-')))),
  code: { light: renamedMap(declsOf(shiki, ':root {')), dark: renamedMap(declsOf(shiki, 'body[data-ds-dark-theme] {')) },
  typography: {
    light: renamedMap(fontBlocks.find((b) => b.selector === 'body')?.tokens ?? new Map()),
    dark: renamedMap(fontBlocks.find((b) => b.selector === 'body[data-ds-dark-theme]')?.tokens ?? new Map()),
  },
  elevation: {
    light: renamedMap(elevBlocks.find((b) => b.selector === 'body')?.tokens ?? new Map()),
    dark: renamedMap(elevBlocks.find((b) => b.selector === 'body[data-ds-dark-theme]')?.tokens ?? new Map()),
    perElement: renamedMap(elevBlocks.find((b) => b.selector === 'body, body *')?.tokens ?? new Map()),
  },
}

if (process.argv.includes('--json')) {
  writeFileSync(join(process.cwd(), 'packages/server/tokens.dsh.json'), JSON.stringify(snapshot, null, 2) + '\n')
  console.error(`快照已写入 packages/server/tokens.dsh.json（static ${snapshot.counts.static} / alias ${snapshot.counts.alias} / specific ${snapshot.counts.specific}）`)
  process.exit(0)
}

process.stdout.write(`/* ─── dsh 设计 token 层（**逐字移植**，2026-09-17）───────────────────────────────
   来源：dsh 仓 packages/client/ui-theme/src/styles/design-platform.css（亮 4-78 / 暗 80-154 /
   alias+specific 亮 156-247 / 暗 249-340）、base.css（字体与动效）、corner-shape.css、scrollbar.css。
   移植方式**不是手抄**：.scratch/dsh-style-port/port-tokens.mjs 读源文件生成，只做两件机械改名——
   前缀 --dsw- → --daluo-（另含 dsh 自己的 --ds-/--dsh- 两个零散前缀），选择器 body → :root、
   body[data-ds-dark-theme] → :root[data-theme="dark"]（与 daluo 既有主题接缝同一套选择器）。
   三层结构照抄 dsh：static（色阶，只是颜色）/ alias（语义位，组件只该用这一层）/ specific（少数专用位）。
   packages/server/tokens.dsh.json 是同一次生成的快照，ui.test.ts 逐条比对——漂移会被判据抓住。 */
/* 字体与动效（dsh base.css）。代码字体栈**刻意不带裸 monospace 尾巴**——Windows 中文会掉到 SimSun。 */
:root{${rename(baseVars).replace(/^ {2}/gm, '').replace(/\n/g, '')}}
/* 静态色阶 —— 亮暗仅 neutral-bluish-60 一个值不同（dsh 设计如此）。 */
:root{
${cssBlocks(lightAll).split('\n').filter((l) => l.includes('--daluo-static-')).join('\n')}
}
:root[data-theme="dark"]{
${cssBlocks(darkAll).split('\n').filter((l) => l.includes('--daluo-static-')).join('\n')}
}
/* 语义别名 + 专用位（组件只消费这一层；值可以是 var()，也可以是字面 rgba）。 */
:root{
${cssBlocks(lightAll).split('\n').filter((l) => !l.includes('--daluo-static-')).join('\n')}
}
:root[data-theme="dark"]{
${cssBlocks(darkAll).split('\n').filter((l) => !l.includes('--daluo-static-')).join('\n')}
}
/* 圆角曲率：圆 → 超椭圆(1.5)（介于圆弧与 squircle 之间）。引擎不支持时 token 与规则都不存在 ⇒ 退回圆角。 */
@supports (corner-shape: superellipse(1.5)){
  :root{--daluo-corner-shape:superellipse(1.5)}
  *,*::before,*::after{corner-shape:var(--daluo-corner-shape)}
}
/* 排印 token（同一份表）：dsh 的 markdown 标题/正文/代码字号行高**全是** 'calc(Npx + delta)' 的简写，
   所以对话字号偏好一动，标题与正文一起缩放（这正是它排版稳的原因）。我们照抄，组件按角色取。 */
:root{
${rename([...fontBlocks.filter((b) => b.selector === 'body').flatMap((b) => [...b.tokens])].map((kv) => '  ' + kv[0] + ':' + kv[1] + ';').join('\n'))}
}
/* 高度/阴影/渐变（dsh gradient-shadow-text.css）：composer 卡片与浮层的分离靠「0.5px 描边 + 柔光」，
   而不是粗阴影。派生档 dsh 是**逐元素**声明的（继承会把 body 上替换好的值传下去，组件就重绑不了描边色）——
   我们没有重绑需求，但仍按它的形状声明在 ':root,:root *' 上，保持这份契约可复用。 */
:root{
${rename(elevBlocks.filter((b) => b.selector === 'body').map((b) => [...b.tokens].map(([k, v]) => '  ' + k + ':' + v + ';').join('\n')).join('\n'))}
}
:root[data-theme="dark"]{
${rename(elevBlocks.filter((b) => b.selector === 'body[data-ds-dark-theme]').map((b) => [...b.tokens].map(([k, v]) => '  ' + k + ':' + v + ';').join('\n')).join('\n'))}
}
:root,:root *{
${rename(elevBlocks.filter((b) => b.selector === 'body, body *').map((b) => [...b.tokens].map(([k, v]) => '  ' + k + ':' + v + ';').join('\n')).join('\n'))}
}
/* 代码高亮调色板（dsh shiki.css —— shiki 的 css-variables 主题吐的就是这些变量）。
   前后景**刻意别名到 markdown 代码块 token**：高亮块与纯代码块的底色才不会两样。 */
:root{
${rename([...declsOf(shiki, ':root {')].map(([k, v]) => '  ' + k + ':' + v + ';').join('\n'))}
}
:root[data-theme="dark"]{
${rename([...declsOf(shiki, 'body[data-ds-dark-theme] {')].map(([k, v]) => '  ' + k + ':' + v + ';').join('\n'))}
}
/* 滚动条皮肤（dsh scrollbar.css 唯一消费这四个 alias 的地方）：不铺它，暗色下就是系统亮色条。 */
:root{
${rename([...declsOf(scrollbar, 'body {')].filter(([k]) => k.startsWith('--dsh-scrollbar-')).map(([k, v]) => '  ' + k + ':' + v + ';').join('\n'))}
}
/* 两条路**互斥且门是承重的**（dsh 实测：非 auto 的 scrollbar-width/color 会让 Chromium/Safari
   丢弃该元素上所有 ::-webkit-scrollbar* 规则，**包括 thumb:hover**——而实现 hover 伪元素的引擎
   恰恰就是被标准属性噤声的那些）。故这里用 @supports not selector(::-webkit-scrollbar) 门住标准路，
   只让没实现该伪元素的引擎（Firefox）走它。 */
@supports not selector(::-webkit-scrollbar){
  body,body *{scrollbar-width:thin;scrollbar-color:var(--daluo-scrollbar-thumb) transparent}
}
::-webkit-scrollbar{width:var(--daluo-scrollbar-width);height:var(--daluo-scrollbar-width)}
::-webkit-scrollbar-track{margin-block:var(--daluo-scrollbar-track-margin);background:transparent}
::-webkit-scrollbar-thumb{border:var(--daluo-scrollbar-thumb-border) solid transparent;border-radius:999px;corner-shape:round;background:var(--daluo-scrollbar-thumb);background-clip:content-box}
::-webkit-scrollbar-thumb:hover{background-color:var(--daluo-scrollbar-thumb-hover)}
::-webkit-scrollbar-corner{background:transparent}
`)
console.error(`生成完成：static ${snapshot.counts.static} / alias ${snapshot.counts.alias} / specific ${snapshot.counts.specific}；快照未写（加 --json）`)
