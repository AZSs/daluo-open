import { describe, expect, it } from 'vitest'

import { uiHtml, UI_JS } from '../src/ui.ts'

/**
 * 侧栏布局（spec/web-ui.md 决策 63，2026-09-19 用户指定参考图）。
 *
 * **从哪来**：用户贴了一张参考侧栏（顶部一列动作、分段页签、项目树、底部任务段）说「抄一下这个布局」。
 * 本片抄的是**布局**，不是把参考图的条目照单全收——仓库红线「摆一个点不动的入口比不摆更坏」
 * （同一天刚因为「菜单里摆着却点不动的工作区」吃过这条）。所以：
 *
 * | 参考图 | daluo 有没有那能力 | 怎么落 |
 * |---|---|---|
 * | `✕` 关闭 / `←` `→` 前进后退 | ✗（那是桌面窗口控件，网页没有导航历史） | **不抄** |
 * | `⊕ 新建任务 Ctrl+N` | ✓ 新会话 | 动作行「新建会话」+ Ctrl+N |
 * | `🔍 搜索 Ctrl+K` | ✓ 会话搜索（段头那颗放大镜） | 动作行「搜索会话」+ Ctrl+K |
 * | `🕐 自动化` | ✗ 没有这个能力 | **不抄** |
 * | `🧩 插件市场` | △ 有插件（设置里的插件页），**没有市场** | 动作行「插件」→ 设置·插件页 |
 * | `# 分组` / `📁 项目` 页签 | △ 只有「按工作区分组」一种真分组 | 两档真视图：项目（分组树）/ 会话（平铺） |
 * | 项目行 + 会话行（相对时间） | ✓ 已有 | 保留（并给当前项目行补上文件夹字形） |
 * | `任务` 段 | ✓ 后台任务（`GET /tasks`） | 底部常驻任务段 |
 *
 * 判据钉的是**布局与接线**（形态变了哪些、动作为什么在），加上一条**反方向的**：
 * 顶部不许长出第四个没接线的动作（那正是假入口的形状）。
 */

const html = uiHtml('/tmp/ws', '')
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'))
const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, '')

/** 取一条规则的声明体（与 ui-dsh-metrics.test.ts 同一套取源方式）。 */
function ruleOf(selector: string): string {
  const at = css.indexOf('\n' + selector + '{')
  if (at < 0) throw new Error(`找不到规则：${selector}`)
  return css.slice(at + selector.length + 2, css.indexOf('}', at))
}

/** 顶部动作列的 id 表（从真发出去的 HTML 里抽——不是照着源码猜）。 */
function navRowIds(): string[] {
  return [...html.matchAll(/class="navRow" id="([^"]+)"/g)].map((m) => m[1]!)
}

/** 顶部动作列那一段 markup（**判据要限定在它里面**：注释里会提到「自动化」正是为了说明不摆它）。 */
function navListBlock(): string {
  const at = html.indexOf('class="navList"')
  if (at < 0) throw new Error('找不到 .navList')
  const end = html.indexOf('class="regionArea"', at)
  return html.slice(at, end)
}

describe('侧栏布局：顶部动作列（照参考图的形态，只摆真有的动作）', () => {
  it('★ 动作列恰好三行，各有字形与标签（形态：一列并列动作，不是一个主按钮）', () => {
    expect(html).toContain('class="navList"')
    expect(navRowIds(), '三行：新建 / 搜索 / 插件').toEqual(['new-session', 'nav-search', 'nav-plugins'])
    // 每行都有字形与标签（两截分开才藏得掉——收起草成 rail 时只留字形）
    expect([...html.matchAll(/class="navglyph"/g)]).toHaveLength(3)
    expect(html).toContain('<span class="navlabel">新建会话</span>')
    expect(html).toContain('<span class="navlabel">搜索会话</span>')
    expect(html).toContain('<span class="navlabel">插件</span>')
    // 旧的那条 38px 大按钮退场（不然同屏两个新会话入口）
    expect(cssNoComment, '老的大按钮规则已删').not.toContain('.newSession{')
    expect(html).not.toContain('class="nsicon"')
  })

  it('★ 反方向：顶部**不许**出现没接线的第四行（假入口的形状）', () => {
    // 参考图里「自动化」「插件市场」在 daluo 没有对应能力 ⇒ 不摆。这条是**行为断言**：
    // 谁往后往 navList 里塞一个只有外观、没有 onclick 的行，这里就红。
    for (const id of navRowIds()) {
      expect(UI_JS, `${id} 必须真的接了处理函数`).toMatch(new RegExp(`\\$\\('${id}'\\)\\.onclick`))
    }
    expect(navRowIds()).toHaveLength(3)
    // 断言限定在动作列那一段里（源码注释会提到「自动化」——那正是为了说明**为什么不摆它**）
    expect(navListBlock(), '不摆「自动化」（没有这个能力）').not.toContain('自动化')
    expect(navListBlock(), '不摆「插件市场」（我们只有已装插件的列表，没有市场）').not.toContain('插件市场')
  })

  it('★ 快捷键提示与服务端无关，是**键盘真能按**的那两个键', () => {
    expect(html, 'Ctrl+N 写在新建会话那一行').toMatch(/id="new-session"[\s\S]*?class="navkey">Ctrl\+N</)
    expect(html, 'Ctrl+K 写在搜索会话那一行').toMatch(/id="nav-search"[\s\S]*?class="navkey">Ctrl\+K</)
    expect(UI_JS, 'Ctrl/Cmd+N 走 newSession').toContain("if (k === 'n') { e.preventDefault(); newSession() }")
    expect(UI_JS, 'Ctrl/Cmd+K 走 openSessionSearch').toContain("else if (k === 'k') { e.preventDefault(); openSessionSearch() }")
    // 守卫：正在输入时不抢键（输入框/文本域/可编辑区——终端那个 input 也在这道门内，Ctrl+K 要留给 shell）
    expect(UI_JS, '输入中不抢').toContain("t.closest('input, textarea, select, [contenteditable=\"true\"]') !== null")
    expect(UI_JS, '别人先认领的不抢').toContain('e.defaultPrevented')
    expect(UI_JS, '设置面板开着时不抢').toContain("if (!$('settings-panel').hidden) return")
    // 只认 ctrl/meta，且不带 alt（带 alt 的组合是输入法/系统的地盘）
    expect(UI_JS).toContain('if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return')
  })

  it('★ 搜索与插件是**既有能力的第二个入口**（不新开状态）', () => {
    // 搜索：与段头那颗放大镜同一个函数（一处状态）
    expect(UI_JS, '搜索只有一个入口函数').toContain('function openSessionSearch() { setWsSearchOpen(true) }')
    expect(UI_JS).toContain("$('nav-search').onclick = function () { openSessionSearch() }")
    expect(UI_JS, '段头那颗也走同一条').toContain("$('ws-search').onclick = function () {")
    // 插件：与底部「设置」同一个打开器（不各写一份）
    expect(UI_JS).toContain("$('nav-plugins').onclick = function (e) { e.stopPropagation(); openSettings('plugins') }")
    // **stopPropagation 是承重的**（活体验收抓到的真 bug）：文档上那条「点外面收起设置面板」的监听
    // 把这个点击当成「外面」⇒ 面板刚开就被关掉，用户看到的是「点了没反应」。底部那颗 #settings 同理。
    expect(UI_JS, '两处都要挡住冒泡').toContain("$('settings').onclick = function (e) {\n    e.stopPropagation()")
    expect(UI_JS, '设置与插件共用一个打开器').toContain('function openSettings(name) {')
    expect(UI_JS, '底部设置走它').toContain("openSettings(setPage)")
  })
})

describe('侧栏布局：视图页签（两档都是真视图，同一份数据）', () => {
  it('★ 页签两档 + 选中态走 aria-selected（语义先于样式）', () => {
    expect(html).toContain('class="viewTabs" id="viewtabs" role="tablist"')
    expect(html).toContain('role="tab" data-view="projects" aria-selected="true"')
    expect(html).toContain('role="tab" data-view="sessions" aria-selected="false"')
    expect(ruleOf('.viewTab[aria-selected="true"]'), '选中片浮上来').toContain('background:var(--daluo-alias-bg-layer-2)')
  })

  it('★ `flatRows` 纯函数：跨组拉直 + **按创建时间倒序**（活跃变了也不跳）+ 坏值不乱插队', () => {
    const start = UI_JS.indexOf('/* sidebar-view-core:start')
    const end = UI_JS.indexOf('/* sidebar-view-core:end */')
    expect(start, '标记恰好一处').toBe(UI_JS.lastIndexOf('/* sidebar-view-core:start'))
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { flatRows: flatRows }`)() as {
      flatRows: (g?: unknown) => { row: { name: string }; root: string; wsname: string; active: boolean }[]
    }
    const groups = [
      { name: '甲', root: '/r/a', active: true, sessions: [{ name: 'a1', createdAtMs: 100, lastActiveMs: 9_999 }, { name: 'a2', createdAtMs: 900, lastActiveMs: 1 }] },
      { name: '乙', root: '/r/b', active: false, sessions: [{ name: 'b1', createdAtMs: 500, lastActiveMs: 7 }, { name: 'b2' }] },
    ]
    // ★ 注意 a1 的**活跃时间最大**（9999）却排在最后：缺省排序键是创建时间（G3-23），活跃不再让行跳
    expect(core.flatRows(groups).map((e) => e.row.name), '按创建时间倒序，没有时间的排最后').toEqual(['a2', 'b1', 'a1', 'b2'])
    // ★ 并列时按文件名码点序（确定性：同输入同输出，刷新不换序）
    const 并列 = [
      { name: 'w', root: '/r/w', active: false, sessions: [{ name: 'b', createdAtMs: 5 }, { name: 'a', createdAtMs: 5 }] },
    ]
    expect(core.flatRows(并列).map((e) => e.row.name)).toEqual(['a', 'b'])
    expect(core.flatRows(groups)[0]!.wsname, '行里带着它属于哪个工作区').toBe('甲')
    expect(core.flatRows(groups)[0]!.active, '活动根的标记跟着行走').toBe(true)
    // 坏输入不炸（服务端字段缺失时页面不该白屏）
    expect(core.flatRows([])).toEqual([])
    expect(core.flatRows([{ name: 'x', root: '/r/x', sessions: null }])).toEqual([])
    expect(core.flatRows(undefined)).toEqual([])
  })

  it('★ 切档：写 localStorage（布局选择，只记这台浏览器）+ 只藏「当前项目」那一行', () => {
    expect(UI_JS).toContain("localStorage.setItem('daluo.view', name)")
    expect(UI_JS, '载入时读回').toContain("localStorage.getItem('daluo.view') === 'sessions' ? 'sessions' : 'projects'")
    expect(UI_JS, '坏值回缺省（projects）').toContain("return localStorage.getItem('daluo.view') === 'sessions' ? 'sessions' : 'projects'")
    // 段头**两档都在**（搜索/归档/添加在平铺档同样成立）：只藏那行「当前项目」——
    // 这是设计决定，不是疏忽：连段头一起藏的话，平铺档就没有搜索入口了。
    expect(UI_JS).toContain("$('wsgroup').hidden = 会话视图 !== 'projects'")
    expect(UI_JS, '段头不藏').not.toContain("$('sessions-head').hidden = 会话视图")
    expect(UI_JS, '标签跟着档位换').toContain("$('wslabel').textContent = 会话视图 === 'projects' ? '项目' : '会话'")
    expect(UI_JS, '切档后重列').toContain('applyView()\n    loadSessions()')
    expect(UI_JS, '平铺档走 renderFlat').toContain("if (会话视图 === 'sessions') {")
    expect(UI_JS, '平铺行里有工作区标签').toContain("el('span', 'sws', e.wsname")
  })

  it('★ 平铺档不是「丢掉别的项目」：点别的根的会话仍是先切根再打开', () => {
    expect(UI_JS, '别的根：记下要看哪条 → 切根 → 重载').toMatch(/rememberSession\(row\.name, e\.root\)\s*\n\s*switchWorkspaceTo\(e\.root, row\.name\)/)
    expect(UI_JS, '活动根：直接订').toContain('if (e.active) return subscribe(row.name)')
  })
})

describe('侧栏布局：底部任务段（同一份 /tasks 的第二处画法）', () => {
  it('★ 段头 + 空态如实写「还没有任务」（不画空框、不留空高度）', () => {
    expect(html).toContain('class="taskArea" id="taskarea"')
    expect(html).toContain('<span class="taskTitle">任务</span>')
    expect(html).toContain('<span class="taskCount" id="task-head-count"></span>')
    expect(UI_JS, '空态一行如实说').toContain("box.appendChild(el('div', 'taskEmpty', '还没有任务'))")
    expect(ruleOf('.taskEmpty'), '空态 28px 一行').toContain('line-height:28px')
  })

  it('★ 一处空转两处都空：菜单与底部段由同一个 renderTasks 画', () => {
    expect(UI_JS, 'renderTasks 里同时画两处').toMatch(/renderTaskSection\(tasks\)\s*\n\s*syncTaskPoll\(\)/)
    expect(UI_JS).toContain('function renderTaskSection(tasks) {')
    // 底部段的行**收一档**（没有展开输出/停止按钮）——那两件事在会话头那颗钮里做，不两处各写一套
    const 段 = UI_JS.slice(UI_JS.indexOf('function renderTaskSection(tasks) {'), UI_JS.indexOf('function syncTaskPoll'))
    expect(段, '不摆停止按钮（那在会话头菜单里）').not.toContain("'停止'")
    expect(段, '不摆输出展开（同上）').not.toContain('taskout')
  })

  it('★ 轮询只在有人看的时候转（菜单开着，或还有在跑的任务）', () => {
    // 先前只有「菜单开着」一个条件；底部段常驻之后，跑完不停会每 3 秒空转
    expect(UI_JS).toContain("var 需要 = !$('taskmenu').hidden || lastTasks.some(function (t) { return t.status === 'running' })")
    expect(UI_JS, '不需要就停').toContain('if (!需要) stopTaskPoll()')
    expect(UI_JS, '菜单关掉时重算（不能只看菜单）').toContain("$('tasks').setAttribute('aria-expanded', 'false'); syncTaskPoll(); return")
    expect(UI_JS, '首屏就画一次').toContain('loadTasks()\n  loadSessions()')
  })

  it('★ 任务段的滚动高度也走 --ui-vh（决策 62 的纪律：不许有裸视口单位）', () => {
    expect(ruleOf('#tasklist')).toContain('max-height:calc(var(--ui-vh) * 0.3)')
  })
})

describe('侧栏布局：当前项目行与别的根同形（一枚文件夹字形）', () => {
  it('★ 当前项目行补上文件夹字形（与 `.wsrootrow` 的行同一个字形，只是取法不同）', () => {
    expect(html).toContain('<span class="wsrglyph" id="ws-glyph"></span>')
    expect(UI_JS, '字形在首屏填上（与别的根同一支字形工厂）').toContain("$('ws-glyph').appendChild(dockKindGlyph('files', 14))")
    expect(ruleOf('.wsgroup .wsrglyph'), '行内字形不挤（flex:none）').toBeTruthy()
  })
})

describe('变异对照（每条都必须证明「改到了源码」）', () => {
  it('把「插件」那行的 onclick 去掉（变成假入口）⇒ 接线判据必须红', () => {
    const mutated = UI_JS.replace("$('nav-plugins').onclick = function (e) { e.stopPropagation(); openSettings('plugins') }", '')
    expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
    // 变异后 navRowIds 里仍有 nav-plugins，但源码里没有它的 onclick ⇒ 「每行都要接线」那条会红
    const ids = ['new-session', 'nav-search', 'nav-plugins']
    const 没接线的 = ids.filter((id) => !new RegExp(`\\$\\('${id}'\\)\\.onclick`).test(mutated))
    expect(没接线的, '变异后恰好暴露一个没接线的行').toEqual(['nav-plugins'])
  })

  it('`flatRows` 不排序 / 排序键退回「最近活动」⇒ 原判据必须红', () => {
    const start = UI_JS.indexOf('/* sidebar-view-core:start')
    const end = UI_JS.indexOf('/* sidebar-view-core:end */')
    const src = UI_JS.slice(start, end)
    const groups = [
      { name: '甲', root: '/a', active: true, sessions: [{ name: 'a1', createdAtMs: 100, lastActiveMs: 9_999 }, { name: 'a2', createdAtMs: 900, lastActiveMs: 1 }] },
      { name: '乙', root: '/b', sessions: [{ name: 'b1', createdAtMs: 500, lastActiveMs: 7 }] },
    ]
    // M1：排序键恒 0（等于不按创建时间排，只剩文件名收尾）⇒ 跨组拉直的原序（甲 a1、a2，乙 b1）
    const 不排 = src.replace('var d = (b.row.createdAtMs || 0) - (a.row.createdAtMs || 0)', 'var d = 0')
    expect(不排, '变异必须真的改到源码').not.toBe(src)
    const core1 = new Function(`${不排}\nreturn { flatRows: flatRows }`)() as { flatRows: (g: unknown[]) => { row: { name: string } }[] }
    expect(core1.flatRows(groups).map((e) => e.row.name), '变异后不再按创建时间倒序 ⇒ 原判据会红').toEqual(['a1', 'a2', 'b1'])

    // M2：排序键退回**最近活动**（`G3-23` 之前的写法）⇒ 刚活跃过的 a1 会跳到最前，原判据必然红
    const 退回活跃 = src.replace(
      'var d = (b.row.createdAtMs || 0) - (a.row.createdAtMs || 0)',
      'var d = (b.row.lastActiveMs || 0) - (a.row.lastActiveMs || 0)',
    )
    expect(退回活跃, '变异必须真的改到源码').not.toBe(src)
    const core2 = new Function(`${退回活跃}\nreturn { flatRows: flatRows }`)() as { flatRows: (g: unknown[]) => { row: { name: string } }[] }
    expect(core2.flatRows(groups).map((e) => e.row.name), '退回活跃时间 ⇒ a1（活跃 9999）插到最前，原判据红').toEqual(['a1', 'b1', 'a2'])
  })

  it('轮询条件退回「只看菜单」⇒ 空转判据必须红', () => {
    const mutated = UI_JS.replace(
      "var 需要 = !$('taskmenu').hidden || lastTasks.some(function (t) { return t.status === 'running' })",
      "var 需要 = !$('taskmenu').hidden",
    )
    expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
    expect(mutated).not.toContain("lastTasks.some(function (t) { return t.status === 'running' })")
  })
})

describe('侧栏三态分明（G8-28：加载中 / 失败可重试 / 真的没有）', () => {
  it('★ 加载态**画在发请求之前**（否则它不是「加载中」）；失败可见且可重试；空态文案仍在', () => {
    const 加载 = UI_JS.indexOf('正在加载会话…')
    const 拉取 = UI_JS.indexOf("fetch('/sessions?grouped=1'")
    expect(加载, '要有加载态文案').toBeGreaterThan(-1)
    expect(拉取, '要有那次拉取').toBeGreaterThan(-1)
    expect(加载, '加载态必须出现在 fetch 之前——空白的「还在拉」与「卡住了」分不开').toBeLessThan(拉取)
    // 失败**不得**让「正在加载…」永远停在那儿：要有原因 + 出口
    expect(UI_JS).toContain('会话列表加载失败：')
    expect(UI_JS).toContain("el('button', '', '重试')")
    // 第三态：拉完了且真没有 —— 如实空态（不是把「还在拉」画成「没有」）
    expect(UI_JS).toContain('还没有会话——在下面提问就会创建第一个')
  })
})
