#!/usr/bin/env node
/**
 * 把 dsh **桌面应用产物**（DeepSeek Harness 0.2.1-rc.5，asar 解包目录）里的 token 层
 * **逐字**重移植成 daluo 的 token 层（2026-11-03，第二批：对齐 0.2.1-rc.5 的 190 条 + 其余 token 家族）。
 *
 * 与 `port-tokens.mjs`（读 dsh 源码仓）的分工：那份是 2026-09 的初版移植；本份是**应用产物为准**的重移植——
 * 用户要求「以本机可启动的 dsh web（0.2.1-rc.5）为准」。应用里的主题 CSS 已内联进
 * `@deepseek-ai/dsh-client-ui-theme/lib/client.js`，每个源文件一段 `//#region \0dsh-inline-css:<path>.mjs`
 * 注释，紧跟 `var X_css_default = "<css>"`。本脚本按这两条线索把 8 份 CSS 原文取出来。
 *
 * 只做机械改名（不做任何「顺手改好看」）：
 *   --shiki-token-* → --daluo-code-*；--shiki-foreground/background → --daluo-code-fg/bg
 *   --dsw-  → --daluo-
 *   --dsh-  → --daluo-（含 --dsh-scrollbar-、--dsh-content-font-、--dsh-code-font-、--dsh-font-family-*）
 *   --ds-font-family-code / --ds-ease-in-out / --ds-transition-duration* → --daluo-* 同名
 * 选择器：body → :root；body[data-ds-dark-theme] → :root[data-theme="dark"]；
 *         body,body * → :root,:root *；body[data-ds-dark-theme] [data-menu-material] → [data-theme="dark"] [data-menu-material]
 *
 * 用法：
 *   DSH_APP_ASAR=/tmp/asar-out node .scratch/dsh-web-style/port-tokens-app.mjs --css > /tmp/page-tokens-app.css
 *   DSH_APP_ASAR=/tmp/asar-out node .scratch/dsh-web-style/port-tokens-app.mjs --json   # 写 packages/server/tokens.dsh.json
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ASAR = process.env.DSH_APP_ASAR ?? '/tmp/asar-out'
const CLIENT = join(ASAR, 'dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/lib/client.js')
const css = readFileSync(CLIENT, 'utf8')

/** JS 字符串字面量解转义（CSS 原文里只有 \\n \\t \\" \\\\ 这几种）。 */
const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\')

/** 按 `//#region \0dsh-inline-css:<file>.mjs` 切段，取段内第一个 `= "..."` 字符串。 */
function extractFiles() {
  const out = new Map()
  const marks = [...css.matchAll(/\/\/#region \\0dsh-inline-css:([^\n]+?)\.mjs/g)]
  marks.forEach((m, i) => {
    const from = m.index + m[0].length
    const to = i + 1 < marks.length ? marks[i + 1].index : css.length
    const chunk = css.slice(from, to)
    const hit = /=\s*"((?:[^"\\]|\\.)*)"/.exec(chunk)
    if (hit === null) throw new Error(`解不出 CSS 字符串：${m[1]}`)
    out.set(m[1].split('/').pop(), unescape(hit[1]))
  })
  return out
}

const files = extractFiles()
const need = ['base.css', 'corner-shape.css', 'design-platform.css', 'focus.css', 'onboarding.css', 'scrollbar.css', 'gradient-shadow-text.css', 'shiki.css']
for (const name of need) if (!files.has(name)) throw new Error(`产物里缺 ${name}（解包目录：${ASAR}）`)

const RENAME = [
  ['--shiki-token-', '--daluo-code-'],
  ['--shiki-foreground', '--daluo-code-fg'],
  ['--shiki-background', '--daluo-code-bg'],
  ['--dsw-', '--daluo-'],
  ['--dsh-', '--daluo-'],
  ['--ds-', '--daluo-'],
]
/** 用户偏好那两条**运行时**变量要单独改名：dsh 里 `--dsh-font-family-code`（JS 写的偏好）与
 *  `--dsw-font-family-code`（token）前缀不同、不会撞名；本仓把 --dsh-/--dsw- 都收成 --daluo-，
 *  照搬就会让 token 声明引用**自己**（自引用环 ⇒ 计算值变空，紧跟其后的代码字体 token 全被带空）。
 *  所以运行时变量落成 --daluo-user-font-family-*；它们只作为 var() 的兜底名出现，不进 token 快照。 */
const RENAME_RUNTIME = [
  [/--dsh-font-family-code(?![\w-])/g, '--daluo-user-font-family-code'],
  [/--dsh-font-family-text(?![\w-])/g, '--daluo-user-font-family-text'],
]
const rename = (s) =>
  RENAME.reduce((acc, [a, b]) => RENAME_RUNTIME.reduce((inner, [re, to]) => inner.replace(re, to), acc).split(a).join(b), s)

const norm = (v) => v.replace(/\s+/g, ' ').trim()

/** 剥注释 + 按花括号深度扫**顶层块**（`@supports` 里嵌套的规则也算：递归进去找同名选择器）。
 *  为什么不能 indexOf：dsh 的 design-platform.css 里有 `html[data-platform=darwin] body{…}` 这种
 *  **复合选择器**，indexOf('body{') 会把它当 body 块合进来（第一版就错了：macOS 的 platform 覆盖把
 *  specific-menu 顶成了不透明 --dsw-specific-menu:#f8f9faf0，而 dsh Web GUI 的 html 上没有 data-platform，
 *  浏览器实际走的是磨砂的 menu-surface-fill）。 */
function topBlocks(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = []
  let i = 0
  while (i < clean.length) {
    const open = clean.indexOf('{', i)
    if (open < 0) break
    const selector = clean.slice(i, open).trim().replace(/\s+/g, ' ')
    if (selector === '') {
      i = open + 1
      continue
    }
    let depth = 1
    let j = open + 1
    while (j < clean.length && depth > 0) {
      if (clean[j] === '{') depth += 1
      else if (clean[j] === '}') depth -= 1
      j += 1
    }
    out.push({ selector, body: clean.slice(open + 1, j - 1), text: clean.slice(i, j) })
    i = j
  }
  return out
}

/** 取某个选择器的全部块（同选择器可能多块；按 CSS 层叠取最后一次声明的值、按最后出现的位置排序）。 */
function declsOf(text, selector) {
  const out = new Map()
  const walk = (blocks) => {
    for (const block of blocks) {
      if (block.selector === selector) {
        for (const m of block.body.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
          if (out.has(m[1])) out.delete(m[1])
          out.set(m[1], norm(m[2]))
        }
      } else if (block.selector.startsWith('@')) {
        walk(topBlocks(block.body))
      }
    }
  }
  walk(topBlocks(text))
  return [...out]
}

const platLight = declsOf(files.get('design-platform.css'), 'body')
const platDark = declsOf(files.get('design-platform.css'), 'body[data-ds-dark-theme]')
const tierOf = (decls, tier) => decls.filter(([k]) => k.startsWith(`--dsw-${tier}-`))
const extraOf = (decls) => decls.filter(([k]) => !/^--dsw-(static|alias|specific)-/.test(k))

const baseRoot = declsOf(files.get('base.css'), ':root')
const baseBody = declsOf(files.get('base.css'), 'body')
const focusRoot = declsOf(files.get('focus.css'), ':root')
const onbLight = declsOf(files.get('onboarding.css'), 'body')
const onbDark = declsOf(files.get('onboarding.css'), 'body[data-ds-dark-theme]')
const shikiLight = declsOf(files.get('shiki.css'), ':root')
const shikiDark = declsOf(files.get('shiki.css'), 'body[data-ds-dark-theme]')
const scroll = declsOf(files.get('scrollbar.css'), 'body').filter(([k]) => k.startsWith('--dsh-scrollbar-'))

const gLight = declsOf(files.get('gradient-shadow-text.css'), 'body')
const gDark = declsOf(files.get('gradient-shadow-text.css'), 'body[data-ds-dark-theme]')
const gPerEl = declsOf(files.get('gradient-shadow-text.css'), 'body,body *')
const FONT = /^--dsw-font-/
const DERIVED = /^--dsh-(content|code)-font-/
const GRAD = /^--dsw-linear-/
const ELEV = /^--dsw-(elevation|shadow|mask|menu-backdrop)/
const fontTokens = gLight.filter(([k]) => FONT.test(k))
const derivedTokens = gLight.filter(([k]) => DERIVED.test(k))
const gradLight = gLight.filter(([k]) => GRAD.test(k))
const elevLight = gLight.filter(([k]) => ELEV.test(k))

const blocks = (sel, decls) => `${sel}{\n${decls.map(([k, v]) => '  ' + rename(k) + ':' + rename(v) + ';').join('\n')}\n}`

const out = []
out.push(`/* ─── dsh 设计 token 层（**逐字移植**，2026-09-17；2026-11-03 按 0.2.1-rc.5 应用产物重移植）──────────
   上游：DeepSeek Harness 0.2.1-rc.5 桌面应用（asar 解包：@deepseek-ai/dsh-client-ui-theme/lib/client.js，
        原文件 packages/client/ui-theme/src/styles/{base,corner-shape,design-platform,focus,onboarding,scrollbar,gradient-shadow-text,shiki}.css）。
   移植方式**不是手抄**：.scratch/dsh-web-style/port-tokens-app.mjs 从应用产物读源生成，只做机械改名——
   前缀 --dsw-/--dsh-/--ds-/--shiki- → --daluo-*；选择器基本照抄（body 仍是 body），只有「主题接缝」换成
   daluo 既有的那套：body[data-ds-dark-theme] → :root[data-theme="dark"]（本页主题开关在 html 上）。
   **元素层级照抄是承重的**：字体链与整张排印表在 dsh 里声明在 body 上（html 档 → body 档二次声明），
   照搬到 html 上会因同名变量自引用而解析成空/单层（对账见 packages/server/test/theme-tokens.test.ts）。
   三层结构照抄 dsh：static（色阶，只是颜色）/ alias（语义位，组件只该用这一层）/ specific（少数专用位）；
   dsh 另有一个**不带层前缀**的 menu-surface-fill（浮层磨砂面），按原样放在 alias 块尾部。
   packages/server/tokens.dsh.json 是同一次生成的快照，theme-tokens.test.ts 逐条比对——漂移会被判据抓住。 */
/* 字体与动效（dsh base.css）：字号/字体栈是**变量链**——dsh 的 theme presenter 往 body 写
   --dsh-font-family-text / --dsh-font-family-code（用户偏好）时整条链跟着换；我们用 :root 承接同一套。 */
${blocks(':root', baseRoot)}
/* dsh 的 body 档覆盖（同一个 token 在 body 上**二次声明**，用运行时变量兜住偏好）。
   这一档**必须留在 body 上**：--dsh-font-family-code: var(--dsh-font-family-code, …) 在同元素上
   就是自引用环（计算值变空，紧跟其后的字体/排印 token 全被带空）。dsh 靠 html→body 的继承把环解开，
   照抄元素层级即照抄语义。 */
${blocks('body', baseBody)}
/* 静态色阶 —— 亮暗仅 neutral-bluish-60 一个值不同（dsh 设计如此）。 */
${blocks(':root', tierOf(platLight, 'static'))}
${blocks(':root[data-theme="dark"]', tierOf(platDark, 'static'))}
/* 语义别名 + 专用位（组件只消费这一层；值可以是 var()，也可以是字面 rgba/hex/color-mix）。 */
${blocks(':root', [...tierOf(platLight, 'alias'), ...tierOf(platLight, 'specific'), ...extraOf(platLight)])}
${blocks(':root[data-theme="dark"]', [...tierOf(platDark, 'alias'), ...tierOf(platDark, 'specific'), ...extraOf(platDark)])}
/* onboarding（dsh onboarding.css）：dsh 登录/引导页的 token 面。daluo 没有 onboarding 页，
   但 token 层要求「全量映射」——缺了它，将来接引导页就得再摸一遍应用产物。 */
${blocks(':root', onbLight)}
${blocks(':root[data-theme="dark"]', onbDark)}
/* 焦点环（dsh focus.css）：宽度是 token，颜色**按输入模态条件覆盖**（指针操作时不画环）。 */
${blocks(':root', focusRoot)}
/* 圆角曲率：圆 → 超椭圆(1.5)（介于圆弧与 squircle 之间）。引擎不支持时 token 与规则都不存在 ⇒ 退回圆角。 */
@supports (corner-shape: superellipse(1.5)){
  :root{--daluo-corner-shape:superellipse(1.5)}
  *,*::before,*::after{corner-shape:var(--daluo-corner-shape)}
}
/* 排印 token（同一份表）：dsh 的 markdown 标题/正文/代码字号行高**全是** 'calc(Npx + delta)' 的简写，
   所以对话字号偏好一动，标题与正文一起缩放（这正是它排版稳的原因）。我们照抄，组件按角色取。
   **必须声明在 body 上**：这一档里全是 var(--daluo-font-family) 引用，而字体链在 body 上才解析成
   dsh 那串双层栈（在 html 上解析只剩单层，见 packages/server/test/theme-tokens.test.ts 的对账）。 */
${blocks('body', [...fontTokens, ...derivedTokens])}
/* 高度/阴影/渐变（dsh gradient-shadow-text.css）：composer 卡片与浮层的分离靠「0.5px 描边 + 柔光」，
   而不是粗阴影。派生档 dsh 是**逐元素**声明的（继承会把 body 上替换好的值传下去，组件就重绑不了描边色）——
   我们没有重绑需求，但仍按它的形状声明在 body,body * 上，保持这份契约可复用。 */
${blocks('body', [...gradLight, ...elevLight])}
${blocks('body,body *', gPerEl)}
${blocks(':root[data-theme="dark"] body', gDark)}
[data-theme="dark"] [data-menu-material]{--daluo-elevation-stroke-color:var(--daluo-alias-border-l3)}
/* 代码高亮调色板（dsh shiki.css —— shiki 的 css-variables 主题吐的就是这些变量）。
   前后景**刻意别名到 markdown 代码块 token**：高亮块与纯代码块的底色才不会两样。 */
${blocks(':root', shikiLight)}
${blocks(':root[data-theme="dark"]', shikiDark)}
/* 滚动条皮肤（dsh scrollbar.css 唯一消费这四个 alias 的地方）：不铺它，暗色下就是系统亮色条。 */
${blocks(':root', scroll)}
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

const cssText = out.join('\n')

if (process.argv.includes('--json')) {
  const renamed = (decls) => Object.fromEntries(decls.map(([k, v]) => [rename(k), rename(v)]))
  const snapshot = {
    schema: 2,
    note:
      'dsh 设计 token 层的逐字快照（由 .scratch/dsh-web-style/port-tokens-app.mjs 从 **DeepSeek Harness 0.2.1-rc.5 桌面应用产物**生成，只改前缀与选择器名）。' +
      'theme-tokens.test.ts 拿它跟 packages/web/src/styles/page.css 逐条比对——任何漂移都会被判据抓住；重跑脚本可再同步上游。',
    source: {
      app: 'DeepSeek Harness 0.2.1-rc.5（asar 解包：/tmp/asar-out）',
      files: need.map((n) => `packages/client/ui-theme/src/styles/${n}`),
      extractor: '.scratch/dsh-web-style/port-tokens-app.mjs',
    },
    selectors: { light: ':root', dark: ':root[data-theme="dark"]' },
    counts: {
      static: tierOf(platLight, 'static').length,
      alias: tierOf(platLight, 'alias').length,
      specific: tierOf(platLight, 'specific').length,
      extra: extraOf(platLight).length,
    },
    static: { light: renamed(tierOf(platLight, 'static')), dark: renamed(tierOf(platDark, 'static')) },
    alias: { light: renamed(tierOf(platLight, 'alias')), dark: renamed(tierOf(platDark, 'alias')) },
    specific: { light: renamed(tierOf(platLight, 'specific')), dark: renamed(tierOf(platDark, 'specific')) },
    extra: { light: renamed(extraOf(platLight)), dark: renamed(extraOf(platDark)) },
    vars: renamed(baseRoot),
    varsBody: renamed(baseBody),
    focus: renamed(focusRoot),
    onboarding: { light: renamed(onbLight), dark: renamed(onbDark) },
    typography: { light: renamed([...fontTokens, ...derivedTokens]) },
    gradients: { light: renamed(gradLight), dark: renamed(gDark.filter(([k]) => GRAD.test(k))) },
    elevation: {
      light: renamed(elevLight),
      dark: renamed(gDark.filter(([k]) => !GRAD.test(k))),
      perElement: renamed(gPerEl),
    },
    code: { light: renamed(shikiLight), dark: renamed(shikiDark) },
    scrollbar: renamed(scroll),
    cornerShape: { name: '--daluo-corner-shape', value: 'superellipse(1.5)' },
  }
  writeFileSync(join(process.cwd(), 'packages/server/tokens.dsh.json'), JSON.stringify(snapshot, null, 2) + '\n')
  console.error(
    `快照已写：static ${snapshot.counts.static} / alias ${snapshot.counts.alias} / specific ${snapshot.counts.specific} / extra ${snapshot.counts.extra}` +
      `；typography ${snapshot.typography.light ? Object.keys(snapshot.typography.light).length : 0}`,
  )
  process.exit(0)
}

// 只把 CSS 写到 stdout：摘要走 stderr。**别用 `--css > 文件 2>&1`**——把 stderr 混进 CSS 会让
// 文件末尾多出一行非 CSS 文本，紧跟其后的规则（历史上是 `[hidden]{display:none!important}`）会被
// CSS 解析器当成无效选择器整条丢掉（2026-11-03 真踩过，见 postmortem/0006）。
process.stdout.write(cssText)
console.error(
  `生成完成：static ${tierOf(platLight, 'static').length} / alias ${tierOf(platLight, 'alias').length} / specific ${tierOf(platLight, 'specific').length} / extra ${extraOf(platLight).length}`,
)
