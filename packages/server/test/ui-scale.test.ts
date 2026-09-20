import { describe, expect, it } from 'vitest'

import { normalizeUiScale, UI_SCALE_STEPS } from '@daluo/core'
import { uiHtml, UI_JS } from '../src/ui.ts'

/**
 * 界面缩放（spec/web-ui.md 决策 62，2026-09-18）。
 *
 * **从哪来**：用户在自己机器上跑起来后说「ui 样式得匹配当前电脑尺寸呀，你看现在整体多小」。
 * 复现量到的数（2560×1440 屏、100% 缩放、窗口 2560×1271）：侧栏 `aside` = 280px = 窗口的 **10.9%**，
 * 而本页的 px 是逐字对着 dsh 的 **1280×800** 视口比过的（那时同一栏占 21.9%）⇒ 整页只有一半视觉尺寸。
 *
 * **为什么是 root `zoom` 而不是把 px 改成 rem**：那些数字（280/800/320–720/clamp(680px,…)）是
 * 逐条在 dsh 上验过的结论，rem 化等于把它们全部重写一遍；`zoom` 一个属性就把整页（含 0.5px 线）
 * 按比例放大，一个设计数字都不动。
 *
 * **两条实测事实**（这两条决定了实现里的两个反常写法，都在这份判据里钉住）：
 * ① `zoom:1.5` 下裸 `100vw` 读到 **3840**（窗口才 2560）、`documentElement.scrollWidth` 也跟着 3840
 *    ⇒ 视口单位必须走 `--ui-vw/--ui-vh`（= 100vw ÷ 缩放，实测回 2560）。
 * ② 缩放后的坐标是**两套**：`getBoundingClientRect()` 返回缩放后的（fixed `left:100px` 读到 150），
 *    而 style 长度、`innerWidth`、`offsetWidth`、`scrollTop` 是缩放前的
 *    ⇒ 凡把坐标喂回 style 或与布局尺寸混算的地方，都要过 `toLayoutPx/toLayoutRect`。
 */

const html = uiHtml('/tmp/ws', '')
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'))

/** 取一条规则的声明体（选择器必须唯一命中；与 ui-dsh-metrics.test.ts 同一套取源方式）。 */
function ruleOf(selector: string): string {
  const at = css.indexOf('\n' + selector + '{')
  if (at < 0) throw new Error(`找不到规则：${selector}`)
  return css.slice(at + selector.length + 2, css.indexOf('}', at))
}

/** 纯函数区段（判据拿这段源码跑真输入——与 dock/order 那几段同一个办法）。 */
function scaleCore(): {
  resolveUiScale: (pref: unknown, winW: number, winH: number) => number
  normalizeUiScale: (v: unknown) => 'auto' | number
} {
  const start = UI_JS.indexOf('/* ui-scale-core:start')
  const end = UI_JS.indexOf('/* ui-scale-core:end */')
  expect(start, '标记恰好一处').toBe(UI_JS.lastIndexOf('/* ui-scale-core:start'))
  expect(end).toBeGreaterThan(start)
  return new Function(
    `${UI_JS.slice(start, end)}\nreturn { resolveUiScale: resolveUiScale, normalizeUiScale: normalizeUiScale }`,
  )() as never
}

describe('界面缩放：档位解算（纯函数，真输入）', () => {
  it('★ 设计参照视口上**必须是 1**（1280×800 的行为与改前逐字一致，既有 dsh 比对结论不受影响）', () => {
    const { resolveUiScale } = scaleCore()
    expect(resolveUiScale('auto', 1280, 800), '参照视口').toBe(1)
    expect(resolveUiScale('auto', 1024, 768), '比参照小：不缩（缩了反而更看不清）').toBe(1)
    expect(resolveUiScale('auto', 1440, 900), '只大一点：保守档不介入').toBe(1)
  })

  it('★ 用户那台机器（2560×1271）⇒ 1.5：宽高比取**更小**的那个，且只落保守档位', () => {
    const { resolveUiScale } = scaleCore()
    // min(2560/1280, 1271/800) = min(2.00, 1.589) = 1.589 ⇒ 1.5
    expect(resolveUiScale('auto', 2560, 1271)).toBe(1.5)
    // 只看宽的话这种「又宽又扁」的窗口会被放大到装不下（竖向溢出）——高度比把它按住
    expect(resolveUiScale('auto', 2560, 800), '宽够高不够 ⇒ 不放大').toBe(1)
    expect(resolveUiScale('auto', 3840, 2160), '4K：min(3, 2.7) ⇒ 2').toBe(2)
    expect(resolveUiScale('auto', 1920, 1080), '1080p 笔电：min(1.5, 1.35) ⇒ 1（自动档不猜中间值）').toBe(1)
    expect(resolveUiScale('auto', 2560, 1600), '1440p 竖着多一点：min(2, 2) ⇒ 2').toBe(2)
  })

  it('★ 手动档优先于自动，坏值一律回 auto（手改坏一个 99 不该把页面放大 99 倍）', () => {
    const { resolveUiScale, normalizeUiScale } = scaleCore()
    expect(resolveUiScale(1.25, 2560, 1271), '钉死 125%：窗口再大也听用户的').toBe(1.25)
    expect(resolveUiScale(2, 1280, 800), '钉死 200%：小窗口也听').toBe(2)
    expect(resolveUiScale('1.5', 1280, 800), '字符串数字（settings.json 手写的）也认').toBe(1.5)
    expect(resolveUiScale('乱写', 2560, 1271), '坏值 → auto 的解').toBe(1.5)
    expect(resolveUiScale(99, 2560, 1271), '档位外 → auto 的解').toBe(1.5)
    expect(resolveUiScale(0.5, 2560, 1271), '小于 1 的档不接受（0.5 是缩小，不是本能力）').toBe(1.5)
    expect(resolveUiScale(NaN, 1280, 800)).toBe(1)
    expect(normalizeUiScale('auto')).toBe('auto')
    expect(normalizeUiScale(1.5)).toBe(1.5)
    expect(normalizeUiScale('1.25')).toBe(1.25)
    expect(normalizeUiScale(99)).toBe('auto')
    expect(normalizeUiScale('')).toBe('auto')
  })

  it('★ core 的档位表与页面侧的解算**同一组值**（两边各写一份必然漂移）', () => {
    // 服务端归一化用的 UI_SCALE_STEPS 与页面 normalizeUiScale 认的档必须一致——
    // 否则会出现「服务端存进去了、页面当坏值丢掉」（或反过来）
    expect(UI_SCALE_STEPS).toEqual([1, 1.25, 1.5, 2])
    for (const step of UI_SCALE_STEPS) {
      expect(normalizeUiScale(step), `服务端认 ${step}`).toBe(step)
      expect(scaleCore().normalizeUiScale(step), `页面也认 ${step}`).toBe(step)
    }
    expect(normalizeUiScale(3), '两边都不认 3').toBe('auto')
    expect(scaleCore().normalizeUiScale(3)).toBe('auto')
  })
})

/** 取**缩放的**那个 :root 块（页里有两块 :root：先过渡层别名、再缩放三件套，取第一块会取错）。 */
function scaleRootBlock(): string {
  const at = css.indexOf('--ui-scale:1')
  if (at < 0) throw new Error('找不到缩放那一块 :root')
  const start = css.lastIndexOf(':root{', at)
  return css.slice(start + ':root{'.length, css.indexOf('}', at))
}

/** 去掉注释后的样式表（**判据一律扫它**：注释里也会出现同样的字面量——本仓栽过 3 次）。 */
const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, '')

describe('界面缩放：CSS 落点与视口单位', () => {
  it('★ 缩放走 root 的三个变量 + zoom（页面里唯一写 --ui-scale 的地方是 applyUiScale）', () => {
    const root = scaleRootBlock()
    expect(root, '倍数变量').toContain('--ui-scale:1')
    expect(root, '视口宽 ÷ 缩放（裸 100vw 会被 zoom 再乘一次）').toContain('--ui-vw:calc(100vw / var(--ui-scale))')
    expect(root, '视口高 ÷ 缩放').toContain('--ui-vh:calc(100vh / var(--ui-scale))')
    expect(root, '整页缩放').toContain('zoom:var(--ui-scale)')
    expect(UI_JS, '唯一写入处').toContain("document.documentElement.style.setProperty('--ui-scale', String(uiScale))")
    expect(UI_JS.split("setProperty('--ui-scale'").length - 1, '--ui-scale 只在这一处写').toBe(1)
  })

  it('★ 页面里**不许有裸的 100vw/100vh**（除了 --ui-vw/--ui-vh 的定义处）——这正是会撑破的那类写法', () => {
    // 取自实测：zoom:1.5 时一条 `height:100vh` 让 body 比窗口高 50%（scrollHeight 1907 vs 1271）
    expect(cssNoComment, '阴性对照：注释里那几行必须已经被剥掉（本仓栽过 3 次的那种假红/假绿）').not.toContain('100vw/100vh')
    const 违规 = cssNoComment
      .split('\n')
      .filter((line) => !line.includes('--ui-vw:') && !line.includes('--ui-vh:'))
      .filter((line) => /\b100(vw|vh)\b/.test(line) || /\b(9[0-9]|[1-9][0-9])(vw|vh)\b/.test(line))
    expect(违规, '视口尺寸一律走 --ui-vw/--ui-vh').toEqual([])
    // 阳性对照：同一条扫描必须抓到真的会撑破的写法（否则这判据是恒真的）
    const 假 = '.foo{height:100vh;max-width:92vw}'
    expect(假.split('\n').filter((l) => /\b100(vw|vh)\b/.test(l) || /\b(9[0-9]|[1-9][0-9])(vw|vh)\b/.test(l))).toHaveLength(1)
  })

  it('★ 用了视口尺寸的三处都改了（设置面板 / 右栏上限 / 任务菜单 / 模态框）', () => {
    expect(ruleOf('.setpanel')).toContain('height:min(800px,calc(var(--ui-vh) - 48px))')
    expect(ruleOf('.setpanel')).toContain('max-width:calc(var(--ui-vw) - 48px)')
    expect(ruleOf('aside.rightdock')).toContain('max-width:calc(var(--ui-vw) - var(--rail-w, 280px) - var(--dock-chat-floor))')
    expect(ruleOf('.taskmenu')).toContain('width:min(30rem,calc(var(--ui-vw) - 2rem))')
    // 2026-09-20 决策 68：模态卡对齐 dsh Modal 后改成 `width:min(…);max-height:min(…)`（原先是
    // `width:32rem` + `max-width:92vw` + `max-height:70vh`）。断言随之改形——本条管的仍是
    // 「视口尺寸不许写死」，故核对的是两个 `var(--ui-v*)` 引用还在，不是旧的字面值。
    expect(ruleOf('.modal .box')).toContain('width:min(680px,calc(var(--ui-vw) * 0.92))')
    expect(ruleOf('.modal .box')).toContain('max-height:min(500px,calc(var(--ui-vh) - 32px))')
    expect(ruleOf('body'), '整页高度也走 --ui-vh（否则 body 比窗口高一截）').toContain('height:var(--ui-vh)')
  })
})

describe('界面缩放：坐标换算（两套坐标不许混算）', () => {
  it('★ 换算只有一处定义：toLayoutPx / toLayoutRect / layoutViewport', () => {
    expect(UI_JS).toContain('function toLayoutPx(px) { return px / uiScale }')
    expect(UI_JS).toContain('function layoutViewport()')
    expect(UI_JS).toContain('function toLayoutRect(r)')
    expect(UI_JS, '视口尺寸按缩放除回来').toContain('return { w: window.innerWidth / uiScale, h: window.innerHeight / uiScale }')
  })

  it('★ 把缩放后坐标喂回 style 的每一处都过了换算（漏一处就是一个跑偏的浮层/面板）', () => {
    // 菜单（三个浮层的落点都写进 style）
    expect(UI_JS).toContain("var off = menuOffset(toLayoutRect($('openwith').getBoundingClientRect())")
    expect(UI_JS).toContain("var off = menuOffset(toLayoutRect($('more').getBoundingClientRect())")
    expect(UI_JS).toContain("var off = menuOffsetUp(toLayoutRect($('accesschip').getBoundingClientRect()), layoutViewport().h, 208)")
    expect(UI_JS).toContain("var pos = dockMenuPos(btn, 180, layoutViewport().w)")
    expect(UI_JS).toContain("var rect = toLayoutRect($('tasks').getBoundingClientRect())")
    // dock 拖拽 / 键盘调宽（clientX 是缩放后的，innerWidth 是布局的）
    expect(UI_JS).toContain('var vw = layoutViewport().w')
    expect(UI_JS).toContain('clampDockWidth(vw - toLayoutPx(ev.clientX), vw, railWidthNow())')
    // 左栏宽 / 右栏宽：走 offsetWidth（布局空间），不用 gBCR
    expect(UI_JS).toContain('return Math.round(aside.offsetWidth)')
    expect(UI_JS).toContain("clampDockWidth($('rightdock').offsetWidth, vw, railWidthNow())")
    expect(UI_JS, '拖完记的宽度也要是布局空间的').toContain("var px = $('rightdock').offsetWidth")
    // 侧栏详情面板拖宽
    expect(UI_JS).toContain('toLayoutPx(right - ev.clientX)')
    // 终端格坐标（点错格的量级 = 指针偏移 × (缩放−1)）
    expect(UI_JS).toContain('toLayoutPx(e.clientX - r.left)')
    expect(UI_JS).toContain('toLayoutPx(e.clientY - r.top)')
    // 回合标记的滚动定位（scrollTop 是布局的）
    expect(UI_JS).toContain('toLayoutPx(node.getBoundingClientRect().top - stream().getBoundingClientRect().top)')
    expect(UI_JS).toContain('toLayoutPx(n.getBoundingClientRect().top - sr.top) + stream().scrollTop')
  })

  it('★ dock 形态按**布局空间**的窗口宽判（拿 innerWidth 直接判会在缩放窗口上把两列硬塞）', () => {
    expect(UI_JS).toContain('var pres = dockPresentation(layoutViewport().w, rail, 存的宽)')
    expect(UI_JS, '全屏宽度的视口部分也要走 --ui-vw').toContain("'calc(var(--ui-vw) - var(--rail-w, 280px))'")
  })
})

describe('界面缩放：设置面板接线（读 / 画 / 写三处都要在）', () => {
  it('★ 「界面缩放」那一行：五档（自动 + 四档）且缺省高亮自动', () => {
    expect(html).toContain('id="set-scale"')
    expect(html, '档位与 core 的 UI_SCALE_STEPS 对齐').toContain(
      '<button class="seg" data-v="auto">自动</button><button class="seg" data-v="1">100%</button><button class="seg" data-v="1.25">125%</button><button class="seg" data-v="1.5">150%</button><button class="seg" data-v="2">200%</button>',
    )
    expect(html, '说明要写清自动档什么时候介入').toContain('自动档只在窗口明显大于设计参照')
    expect(UI_JS).toContain("scale: 'auto'")
    // 三处接线（漏一处就会「改了没反应」或「刷新回旧值」）
    expect(UI_JS).toContain('applyUiScale()')
    expect(UI_JS).toContain("setSeg('set-scale', String(prefs.scale))")
    expect(UI_JS).toContain('prefs.scale = j.values.scale')
    expect(UI_JS).toContain('prefs.scale = res.j.values.scale')
    expect(UI_JS).toContain("segClick('set-scale', 'scale')")
    expect(UI_JS, '改窗时自动档要跟着变（且先于形态）').toContain('applyUiScale(); applyDockLayout()')
  })
})

describe('变异对照（每条都必须证明「改到了源码」）', () => {
  it('把 --ui-vw 的除法去掉（退回裸 100vw）⇒ 视口单位判据必须红', () => {
    const mutated = css.replace('--ui-vw:calc(100vw / var(--ui-scale))', '--ui-vw:100vw')
    expect(mutated, '变异必须真的改到源码').not.toBe(css)
    // 变异后「裸 100vw」会重新出现在声明里 ⇒ 判据 4 那条循环必须抓到它
    const 违规 = mutated
      .split('\n')
      .filter((l) => !l.includes('--ui-vw:') && !l.includes('--ui-vh:') && /\b100(vw|vh)\b/.test(l))
    expect(违规.length, '变异后必须至少有一条违规').toBeGreaterThan(0)
  })

  it('把 toLayoutPx 改成恒等（不除缩放）⇒ 坐标换算判据必须红', () => {
    const mutated = UI_JS.replace('function toLayoutPx(px) { return px / uiScale }', 'function toLayoutPx(px) { return px }')
    expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
    expect(mutated).not.toContain('function toLayoutPx(px) { return px / uiScale }')
  })

  it('把自动档改成恒返回 1（大屏不再放大）⇒ 用户那台机器的判据必须红', () => {
    const start = UI_JS.indexOf('/* ui-scale-core:start')
    const end = UI_JS.indexOf('/* ui-scale-core:end */')
    const src = UI_JS.slice(start, end)
    const mutated = src.replace('var pick = 1', 'var pick = 1; if (true) return 1')
    expect(mutated, '变异必须真的改到源码').not.toBe(src)
    const core = new Function(`${mutated}\nreturn { resolveUiScale: resolveUiScale }`)() as {
      resolveUiScale: (p: unknown, w: number, h: number) => number
    }
    expect(core.resolveUiScale('auto', 2560, 1271), '变异后不再放大 ⇒ 原判据会红').toBe(1)
  })

  it('只看宽不看高（宽高比取更大者）⇒ 「又宽又扁的窗口」那条判据必须红', () => {
    const start = UI_JS.indexOf('/* ui-scale-core:start')
    const end = UI_JS.indexOf('/* ui-scale-core:end */')
    const src = UI_JS.slice(start, end)
    const mutated = src.replace('Math.min(winW / UI_SCALE_REF_W, winH / UI_SCALE_REF_H)', 'winW / UI_SCALE_REF_W')
    expect(mutated, '变异必须真的改到源码').not.toBe(src)
    const core = new Function(`${mutated}\nreturn { resolveUiScale: resolveUiScale }`)() as {
      resolveUiScale: (p: unknown, w: number, h: number) => number
    }
    expect(core.resolveUiScale('auto', 2560, 800), '只看宽 ⇒ 扁窗口被放大到装不下').toBe(2)
  })
})
