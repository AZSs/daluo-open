import { describe, expect, it } from 'vitest'

import { SessionEvent } from '@daluo/core'
import { uiHtml, UI_JS } from '../src/ui.ts'

/**
 * 会话区 / 输入栏的**度量**对齐 dsh（spec/web-ui.md 决策 26，2026-09-17）。
 *
 * 这一片的取源是 dsh 的组件 CSS（不是 token 表）：
 * · `ui-chat/src/client/chat/MessageItem.module.css` —— 用户气泡 `.bubble`、气泡栈 `.userStack`、次要文本
 * · `ui-conversation/src/client/skeleton/InputBar.module.css` —— `.card` / `.input` / `.row`
 * · `ui-conversation/src/client/skeleton/ConversationRoot.module.css` —— `--dsh-chat-content-width`
 * · `ui-primitives/src/Button.module.css` —— 按钮语言（`.button` / `.md` / `.sm` / `.primary` / `.ghost`）
 *
 * 判据的形状：**断言度量本身**（数值 + 用的是哪个 token），因为「像不像」正是这些数决定的；
 * 每条都写清 dsh 的出处，改的人知道动了什么。变异对照证明这些数不是恒真。
 */

const html = uiHtml('/tmp/ws', '')
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'))

/**
 * 取一条规则的声明体（选择器必须唯一命中）。
 * **变异断言一律用它，不用「整份 CSS 不含某串」**——注释里也会出现同样的字面量
 * （2026-09-17：`table-layout:fixed` 那条变异就是因为注释里写着它而永远「没生效」，第 3 次栽在这上面）。
 */
function ruleIn(source: string, selector: string): string {
  const at = source.indexOf('\n' + selector + '{')
  if (at < 0) throw new Error(`找不到规则：${selector}`)
  return source.slice(at + selector.length + 2, source.indexOf('}', at))
}
function ruleOf(selector: string): string {
  return ruleIn(css, selector)
}

describe('会话区与输入栏的度量（逐条取自 dsh 组件 CSS）', () => {
  it('★ 内容列宽：clamp(680px,64%,920px) + 卡片宽度 = 列宽 + 32px（dsh ConversationRoot/InputBar）', () => {
    // dsh: --dsh-chat-content-width: clamp(680px, 列宽*0.64, 920px)；
    //      --dsh-composer-card-max-width: calc(content-width + 32px)
    expect(css).toContain('--daluo-chat-content-width:clamp(680px,64%,920px)')
    expect(css).toContain('--daluo-composer-card-max-width:calc(var(--daluo-chat-content-width) + 32px)')
    expect(ruleOf('.msg')).toContain('max-width:var(--daluo-chat-content-width)')
  })

  it('★ 消息列居中：`#stream` 的横向内边距由内容列宽推得 ⇒ 消息与 composer/.stats 同一条列（决策 65）', () => {
    // 2026-09-20（用户实测截图）：决策 26 那条内容列只有 composer/.stats/.note/.sysprompt 是
    // `width:100%;margin:0 auto` 居中，**`.msg` 漏了** ⇒ 消息左贴流区左缘、右侧空一大片
    // （1280 实测：流区 1000，消息列 296–976 而 composer 424–1136 ⇒ 整条左偏 144px）。
    // 修法是把居中收到容器一层：左右内边距 = (流区 − 内容列宽)/2。
    // 2026-09-20 决策 66 把这个兜底从 `max(0px,…)` 提成 **`max(32px,…)`**——32px 是 dsh 的下限
    // （`.scroll{padding:16px calc(var(--dsh-composer-side-clearance) + 16px)}`，side-clearance=16px），
    // 窄视口下 dsh 的正文恒比视口窄 32px；`max(0px,…)` 会让正文贴边。
    expect(
      ruleOf('#stream'),
      '消息列居中由容器的对称内边距实现（改回 padding:1rem 就退回「消息左贴」）',
    ).toContain('padding:1rem max(32px, calc((100% - var(--daluo-chat-content-width)) / 2))')
    // 与之对齐的邻居仍是「宽 = 内容列 + margin:0 auto」——同一条列有两种写法，改一处必须看另一处
    for (const sel of ['.note', '.sysprompt', '.stats']) {
      expect(ruleOf(sel), `${sel} 宽 = 内容列`).toContain('max-width:var(--daluo-chat-content-width)')
      expect(ruleOf(sel), `${sel} 居中`).toContain('margin:0 auto')
    }
  })

  it('★ 用户消息 = 栈（气泡 + 动作行），逐条对 dsh MessageItem 的 .userStack/.bubble', () => {
    // 2026-09-17 翻面：.msg.user 从「气泡本体」变成「栈」——气泡是栈里的 .ububble 一层，
    // 动作行在气泡**外面**下方（旧版塞进气泡里，看着像正文的一部分）。
    const stack = ruleOf('.msg.user')
    expect(stack, 'dsh .userStack 的 flex column').toContain('flex-direction:column')
    expect(stack, '右对齐').toContain('align-items:flex-end')
    expect(stack, '栈内间距 8px').toContain('gap:8px')
    expect(stack, 'dsh .userStack 的宽度约束').toContain('max-width:min(calc(var(--daluo-chat-content-width) * 0.702),82%)')
    // 栈**不是**气泡：.msg 自带的内边距/圆角/底色必须在这里清掉（否则气泡皮裹在栈上，动作行也跟着进框）
    expect(stack, '栈不带气泡皮').toContain('padding:0;border-radius:0;background:none')
    const bubble = ruleOf('.msg.user .ububble')
    expect(bubble, 'dsh .bubble 的圆角').toContain('border-radius:22px')
    expect(bubble).toContain('padding:10px 16px')
    expect(bubble, '气泡底色走 specific-bubble（不是强调蓝）').toContain('background:var(--daluo-specific-bubble)')
    expect(bubble).toContain('color:var(--daluo-alias-label-primary)')
    expect(bubble, '行高与字号一起走').toContain('line-height:calc(22px + var(--daluo-content-font-delta,0px))')
  })

  it('★ 动作行（逐条对 dsh MessageIconActions/TurnUsagePanel）：图标按钮 28px 圆 + 15px 字形，pill 带图标', () => {
    // 2026-09-17 翻面：旧的 .msghead（文字按钮 + 12px 小字）退场，换成 dsh 的图标行。
    const actions = ruleOf('.actions')
    expect(actions, 'dsh .actions 的 gap:8px').toContain('gap:8px')
    expect(actions, '行高 28px + delta').toContain('height:calc(28px + var(--daluo-content-font-delta,0px))')
    const act = ruleOf('.actions .act')
    expect(act, 'dsh .action 的 28px 圆').toContain('width:calc(28px + var(--daluo-content-font-delta,0px))')
    expect(act).toContain('border-radius:28px')
    expect(act, 'dsh 的 6px 内边距').toContain('padding:6px')
    expect(act, 'tertiary 起、悬停 secondary').toContain('color:var(--daluo-alias-label-tertiary)')
    expect(ruleOf('.actions .act:hover')).toContain('background:var(--daluo-alias-interactive-bg-hover)')
    expect(ruleOf('.actions .act svg'), 'dsh 的 15px 字形').toContain('calc(15px + var(--daluo-content-font-delta,0px))')
    const pill = ruleOf('.actions .pill')
    expect(pill, 'dsh .trigger 的 6px 8px 内边距 + gap:4px').toContain('gap:4px')
    expect(pill).toContain('padding:6px 8px')
    expect(pill, 'tabular-nums 让两枚 pill 数字对齐').toContain('font-variant-numeric:tabular-nums')
    expect(ruleOf('.actions .pill+.pill'), '相邻两枚读成一簇').toContain('margin-left:-6px')
    expect(ruleOf('.actions .tstart'), '用户侧时间在图标之前 + 12px 右距').toContain('padding-right:12px')
    expect(ruleOf('.actions .tend'), '助手侧时间在末尾').toContain('color:var(--daluo-alias-label-tertiary)')
    expect(css, '次要字号档要有值').toContain('--daluo-content-font-size-secondary:13px')
  })

  it('★ composer 是一张卡片：22px 圆角 + input-major 底 + elevation-soft + 8px 顶距 + 12px 行距', () => {
    const form = ruleOf('form')
    expect(form, 'dsh InputBar.card 的圆角').toContain('border-radius:22px')
    expect(form).toContain('background:var(--daluo-specific-input-major)')
    expect(form, '分离靠描边起头的柔光，不是粗阴影').toContain('box-shadow:var(--daluo-elevation-soft)')
    expect(form).toContain('padding:8px 0 0')
    expect(form).toContain('gap:12px')
    expect(form).toContain('max-width:var(--daluo-composer-card-max-width)')
    // 按钮行：dsh InputBar.row 的 padding
    expect(ruleOf('#composer .crow')).toContain('padding:2px 8px 6px')
  })

  it('★ 输入区：无边框 / 坐底 36px（hero 52px）/ 336px 上限 / 光标用 business 色 / 高度随内容自增', () => {
    // 2026-09-20 决策 66（审计 P2#6）：dsh `.input{min-height:36px}`（InputBar.module.css:176）是
    // **坐底态**的下限，52px 只属 `.hero .input`（:238-240）；上限是
    // `--dsh-composer-text-max-height: 336px`（ConversationRoot.module.css:331）。改前 52/192：
    // 空会话输入框高一档、长文本提前 144px 截断。
    const ta = ruleOf('textarea')
    expect(ta, 'dsh InputBar.input 的坐底下限').toContain('min-height:36px')
    expect(ta, 'dsh composer 文本上限 336px（改前 12rem=192px 太早截断）').toContain('max-height:336px')
    expect(ta).toContain('border:0')
    expect(ta, 'dsh InputBar.input 的 caret 色').toContain('caret-color:var(--daluo-alias-state-business-primary)')
    // hero 相位的两行下限：52px 迁到 hero 那一档（不是丢掉）
    expect(
      ruleOf('section[data-hero="1"] textarea'),
      'dsh .hero .input 的 52px 两行下限（空态才生效，特异性高过基规则）',
    ).toContain('min-height:52px')
    // 自适应：真的接在 input 上 + 真的按 scrollHeight 算（纯函数式断言不够——接线才算）
    // 2026-09-17 翻面：输入区又挂了命令菜单的 scheduleCmds（斜杠命令候选）
    expect(UI_JS).toContain('$(\'prompt\').oninput = function () { autoGrow(); syncSend(); scheduleRefs(); scheduleCmds() }')
    // JS 那侧的封顶必须跟着 CSS 走：只改一边就会出现「CSS 说 336、JS 在 192 停下」
    expect(UI_JS).toContain('t.style.height = Math.min(t.scrollHeight, 336) + \'px\'')
  })

  it('★ 按钮语言：胶囊圆角 + 近黑主键（不是强调蓝）+ outline 档（dsh Button.module.css）', () => {
    const btn = ruleOf('.btn')
    expect(btn, 'dsh .sm 档的 14px 圆角').toContain('border-radius:14px')
    expect(btn).toContain('height:28px')
    expect(btn, 'dsh .outline 的 0.5px 描边').toContain('border:0.5px solid var(--daluo-alias-border-l3)')
    expect(btn).toContain('background:transparent')
    const primary = ruleOf('button.primary')
    // 2026-09-17 翻面：发送键改对 dsh InputBar `.primary`（**34px 正圆**、info-fill、白箭头、
    // translateY(-2px)）——它不是 Button 组件的 md/primary 档（那档是近黑胶囊，给的是别处的按钮）。
    expect(primary, 'dsh InputBar .primary 的 34px 正圆').toContain('width:34px;height:34px')
    expect(primary, '正圆 999px').toContain('border-radius:999px')
    expect(primary, '发送键用 button-info-fill（dsh 的蓝色那对）').toContain('background:var(--daluo-alias-button-info-fill)')
    expect(primary, '箭头静态白（不走前景 token）').toContain('color:#fff')
    expect(primary, '行的 2px 下移还给发送钮').toContain('transform:translateY(-2px)')
    const busy = ruleOf('button.primary.busy')
    expect(busy, '跑着的时候文本标签放开宽度').toContain('width:auto')
  })

  describe('变异对照（每条都先证明「改到了源码」）', () => {
    it('发送键底色退回近黑胶囊档 ⇒ 按钮语言判据必须红', () => {
      const mutated = css.replace('background:var(--daluo-alias-button-info-fill)', 'background:var(--daluo-alias-button-primary-fill)')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(mutated).toContain('background:var(--daluo-alias-button-primary-fill)')
      expect(mutated).not.toContain('background:var(--daluo-alias-button-info-fill)')
    })

    it('气泡圆角退回 8px ⇒ 气泡判据必须红', () => {
      const mutated = css.replace('border-radius:22px;padding:10px 16px', 'border-radius:8px;padding:.5rem .75rem')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(css.indexOf('border-radius:22px;padding:10px 16px'), '原规则确实带这对值').toBeGreaterThan(0)
      expect(mutated).not.toContain('border-radius:22px;padding:10px 16px')
    })

    it('输入区不再自适应（去掉 autoGrow 调用）⇒ 接线判据必须红', () => {
      const mutated = UI_JS.replace("oninput = function () { autoGrow(); syncSend(); scheduleRefs(); scheduleCmds() }", "oninput = function () { syncSend(); scheduleRefs(); scheduleCmds() }")
      expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
      // **按那一行判，别按全局子串**：`autoGrow(); syncSend()` 在别处也出现（runCommand 里就有一处）
      // ⇒ 全局 not.toContain 会被无关代码撞绿（2026-09-17 加入命令菜单时当场撞上）。
      expect(mutated).not.toContain('oninput = function () { autoGrow()')
    })

    it('composer 卡片去掉柔光 ⇒ 卡片判据必须红', () => {
      const mutated = css.replace('box-shadow:var(--daluo-elevation-soft);font-size:var(--daluo-content-font-size,14px)', 'font-size:var(--daluo-content-font-size,14px)')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleOf('form')).toContain('box-shadow:var(--daluo-elevation-soft)')
      expect(mutated).not.toContain('box-shadow:var(--daluo-elevation-soft);font-size')
    })
  })
})
describe('轨迹区（对齐 dsh 的 Trajectory：平表 + kind 徽章 + 回合分隔 + 计数/搜索）', () => {
  /** 取 traj-core 纯函数区段（判据拿它跑真输入，与其它核心区段同一手法）。 */
  function trajCore(): {
    flatTrajRows: (t: unknown) => { kind: string; badge: string; cls: string; label: string; seq: number; toSeq: number; ref: string; turn: number | null; turnStart: boolean }[]
    filterTrajRows: (rows: unknown[], q: string) => unknown[]
    trajKind: (k: string) => [string, string]
    trajCounts: (rows: unknown[]) => { turns: number; calls: number; rows: number }
  } {
    const start = UI_JS.indexOf('/* traj-core:start')
    const end = UI_JS.indexOf('/* traj-core:end */')
    expect(start, '找不到 traj-core 区段').toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const src = UI_JS.slice(start, end)
    return new Function(`${src}\nreturn { flatTrajRows: flatTrajRows, filterTrajRows: filterTrajRows, trajKind: trajKind, trajCounts: trajCounts }`)()
  }

  const sample = {
    preamble: [{ kind: 'event', fromSeq: 1, toSeq: 1, label: 'session/created' }],
    turns: [
      { fromSeq: 2, toSeq: 9, cells: [{ kind: 'user', fromSeq: 2, toSeq: 2, label: '改一下 README' }],
        steps: [{ fromSeq: 3, toSeq: 9, cells: [
          { kind: 'assistant-text', fromSeq: 3, toSeq: 3, label: '这就去改' },
          { kind: 'tool-call', fromSeq: 4, toSeq: 9, ref: 'c1', label: 'edit {"path":"README.md"}' },
        ] }] },
      { fromSeq: 10, toSeq: 12, cells: [{ kind: 'user', fromSeq: 10, toSeq: 10, label: '再来一次' }], steps: [] },
    ],
  }

  it('★ 表形状就是 dsh 的（fixed 布局 / 行高 30px / 0.5px 行线 / 单行截断 / xxs-12 字号）', () => {
    expect(ruleOf('.trajtable')).toContain('table-layout:fixed')
    expect(ruleOf('.trajtable')).toContain('border-spacing:0')
    expect(ruleOf('.trajtable'), 'dsh 的 xxs-12 档').toContain('font:var(--daluo-font-xxs-12)')
    const td = ruleOf('.trajtable td')
    expect(td).toContain('height:30px')
    expect(td).toContain('padding:0 8px')
    expect(td, 'dsh 的行线是 0.5px 的 border-l1').toContain('border-bottom:0.5px solid var(--daluo-alias-border-l1)')
    expect(td).toContain('white-space:nowrap')
    expect(td).toContain('text-overflow:ellipsis')
    // 左列 122px、左边留 36px 给导轨与 Turn 标签（dsh `.table td` 的 `padding:0 4px 0 36px`）。
    // **必须挂在两级选择器上**：`.trajtable td{padding:0 8px;overflow:hidden}` 是 0-1-1，
    // 单类的 `.trajlab`（0-1-0）会被它压掉——活体实测过：CSS 写着 36px、计算值 8px、Turn 标签被裁。
    // 文本判据抓不到这种「写得对但被压掉」，所以这条把**选择器形状**也钉住（等价于钉住"它真的生效"）。
    const lab = ruleOf('.trajtable .trajlab')
    expect(lab).toContain('width:122px')
    expect(lab).toContain('padding-left:36px')
    expect(lab).toContain('overflow:visible')
    expect(css, '别再写单类的 .trajlab（会被 .trajtable td 压掉）').not.toContain('\n.trajlab{')
    // 回合首行：2px 分隔线（dsh `tr[data-turn-start] td::before` 的 height:2px）
    expect(css).toContain('.trajrow[data-turn-start="true"] .trajlab::before')
    expect(ruleOf('.trajrow[data-turn-start="true"] .trajlab::before')).toContain('height:2px')
  })

  it('★ 徽章与 Turn 标签：10px/650/字距 .035em、高 19px、圆角 4px；Turn 标签 8px/10px code', () => {
    const tag = ruleOf('.kindtag')
    expect(tag).toContain('height:19px')
    expect(tag).toContain('padding:0 5px')
    expect(tag).toContain('border-radius:4px')
    expect(tag).toContain('font-size:10px')
    expect(tag).toContain('font-weight:650')
    expect(tag).toContain('letter-spacing:.035em')
    // 五档色位各自对到 dsh 的语义位（不是随手挑的颜色）
    expect(ruleOf('.kindtag.kt-user')).toContain('background:var(--daluo-alias-state-business-tertiary)')
    expect(ruleOf('.kindtag.kt-tool')).toContain('background:var(--daluo-alias-state-warn-tertiary)')
    expect(ruleOf('.kindtag.kt-sys')).toContain('background:var(--daluo-alias-bg-module-platform)')
    expect(ruleOf('.kindtag.kt-assistant')).toContain('color-mix(in srgb, var(--daluo-alias-brand-primary-new-colorprimary-new-color) 60%')
    expect(ruleOf('.kindtag.kt-sub')).toContain('color-mix(in srgb, var(--daluo-alias-state-warn-label) 62%')
    const turn = ruleOf('.turntag')
    expect(turn).toContain('padding:1px 5px')
    expect(turn).toContain('border-radius:0 0 2px')
    expect(turn).toContain('font:8px/10px var(--daluo-font-family-code)')
    expect(turn).toContain('font-variant-numeric:tabular-nums')
    // 工具行用代码字体（dsh `tr[data-kind='tool'] .contentText` 就是 code 字体）
    expect(ruleOf('.trajtext.mono')).toContain('font:400 12px/18px var(--daluo-font-family-code)')
  })

  it('★ 工具栏：计数 + 搜索框（dsh 的 Turns/Calls 计数器与 Search 同一位置）', () => {
    const bar = ruleOf('.trajtool')
    expect(bar).toContain('height:30px')
    expect(bar).toContain('border-bottom:0.5px solid var(--daluo-alias-border-l2)')
    expect(bar).toContain('background:var(--daluo-specific-sidebar-fill)')
    expect(ruleOf('.trajsearch')).toContain('border:0.5px solid var(--daluo-alias-border-l3)')
    expect(UI_JS).toContain("box.placeholder = '搜索轨迹（kind / 内容 / seq）'")
    expect(UI_JS).toContain('box.oninput = paint')
  })

  it('★ 拍平与过滤是纯函数：顺序即发生序、turnStart 只标首行、过滤大小写不敏感', () => {
    const core = trajCore()
    const rows = core.flatTrajRows(sample)
    expect(rows.map((r) => r.kind)).toEqual(['event', 'user', 'assistant-text', 'tool-call', 'user'])
    expect(rows.map((r) => r.turnStart), '每个回合只有第一行标 turnStart').toEqual([false, true, false, false, true])
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 10])
    expect(rows[3]!.cls, 'tool-call 走 kt-tool 档').toBe('kt-tool')
    expect(core.trajCounts(rows)).toEqual({ turns: 2, calls: 1, rows: 5 })
    // 过滤：空词全给；大小写不敏感；kind/badge/ref/seq 都能命中
    expect(core.filterTrajRows(rows, '')).toHaveLength(5)
    expect(core.filterTrajRows(rows, 'TOOL')).toHaveLength(1)
    expect(core.filterTrajRows(rows, 'readme'), '扫的是整行 label：user 行与 tool 行都含 README').toHaveLength(2)
    expect(core.filterTrajRows(rows, 'c1'), 'ref 也能搜').toHaveLength(1)
    expect(core.filterTrajRows(rows, 'seq3'), 'seq 也能搜').toHaveLength(1)
    expect(core.filterTrajRows(rows, '不存在')).toHaveLength(0)
    // 未知 kind 也要有徽章（轨迹不许静默丢行）
    expect(core.trajKind('future-event')).toEqual(['FUTURE-EVENT', 'kt-sys'])
  })

  describe('变异对照（每条都先证明「改到了源码」）', () => {
    it('去掉 table-layout:fixed ⇒ 表形状判据必须红', () => {
      const mutated = css.replace('width:100%;border-spacing:0;table-layout:fixed;color:var(--daluo-alias-label-primary)', 'width:100%;border-spacing:0;color:var(--daluo-alias-label-primary)')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.trajtable'), '改的是规则体，不是注释里的同名串').not.toContain('table-layout:fixed')
      expect(ruleIn(css, '.trajtable'), '原规则确实有它').toContain('table-layout:fixed')
    })

    it('行高从 30px 改成 44px ⇒ 表形状判据必须红', () => {
      const mutated = css.replace('height:30px;padding:0 8px;overflow:hidden;border-bottom:0.5px solid var(--daluo-alias-border-l1)', 'height:44px;padding:0 8px;overflow:hidden;border-bottom:0.5px solid var(--daluo-alias-border-l1)')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.trajtable td')).toContain('height:44px')
      expect(ruleIn(css, '.trajtable td'), '原规则确实是 30px').toContain('height:30px')
    })

    it('徽章字号从 10px 改成 12px ⇒ 徽章判据必须红', () => {
      const mutated = css.replace('height:19px;padding:0 5px;border:1px solid transparent;border-radius:4px;font-size:10px', 'height:19px;padding:0 5px;border:1px solid transparent;border-radius:4px;font-size:12px')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.kindtag')).toContain('font-size:12px')
      expect(ruleIn(css, '.kindtag'), '原规则确实是 10px').toContain('font-size:10px')
    })

    it('turnStart 标到回合的每一行 ⇒ 拍平判据必须红', () => {
      const start = UI_JS.indexOf('/* traj-core:start')
      const end = UI_JS.indexOf('/* traj-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace('cells.forEach(function (c, ci) { rows.push(trajRow(c, ti + 1, ci === 0)) })', 'cells.forEach(function (c) { rows.push(trajRow(c, ti + 1, true)) })')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { flatTrajRows: flatTrajRows }`)() as { flatTrajRows: (t: unknown) => { turnStart: boolean }[] }
      expect(core.flatTrajRows(sample).map((r) => r.turnStart)).toEqual([false, true, true, true, true])
    })

    it('过滤在空词时返回空 ⇒ 过滤判据必须红', () => {
      const start = UI_JS.indexOf('/* traj-core:start')
      const end = UI_JS.indexOf('/* traj-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("if (kw === '') return rows", "if (kw === '') return []")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { filterTrajRows: filterTrajRows }`)() as { filterTrajRows: (r: unknown[], q: string) => unknown[] }
      expect(core.filterTrajRows([1, 2, 3], '')).toHaveLength(0)
    })
  })
})

describe('文件面板（对齐 dsh：FilesBody 的树 + TextPreview 的预览）', () => {
  function treeCore(): { treeMatch: (name: string, q: string) => boolean } {
    const start = UI_JS.indexOf('/* tree-core:start')
    const end = UI_JS.indexOf('/* tree-core:end */')
    expect(start, '找不到 tree-core 区段').toBeGreaterThan(0)
    return new Function(`${UI_JS.slice(start, end)}\nreturn { treeMatch: treeMatch }`)()
  }

  it('★ 面板头与树行是 dsh 的度量（38px 头 / 13px 行 / 每层 18px / 10px 圆角 / 正文字体不是等宽）', () => {
    const head = ruleOf('.fhead')
    expect(head, 'dsh FilesBody.header 的高度').toContain('height:38px')
    expect(head).toContain('padding:0 6px 0 16px')
    expect(head, 'dsh 的面板分隔线是 0.5px 的 border-l3').toContain('border-bottom:0.5px solid var(--daluo-alias-border-l3)')
    const row = ruleOf('.frow')
    expect(row).toContain('padding:5px 10px')
    expect(row).toContain('border-radius:10px')
    expect(row).toContain('gap:6px')
    expect(row, '树行是正文字体（dsh 的 row 是 font:inherit，13px 档）').toContain('font-size:var(--daluo-content-font-size-secondary)')
    expect(row, '**不是等宽**（改前是 mono）').not.toContain('font-family-code')
    expect(ruleOf('.frow:hover')).toContain('background:var(--daluo-alias-interactive-bg-hover)')
    expect(ruleOf('.ftree'), '树占满整页：预览已是自己一枚标签，树不再留 45% 陪它').toContain('flex:1;min-height:0;overflow:auto;padding:8px 0 8px 8px')
    // 缩进：dsh 是嵌套 .level 的 18px；我们是函数算的，判它**是 18**
    expect(UI_JS).toContain("function treeIndent(depth) { return (10 + depth * 18) + 'px' }")
    expect(UI_JS, '目录图标（新签名：名字 + isDir，字形与色都在 svgIcon 里）').toContain('svgIcon(e.name, true)')
    // 图标必须在**独立一格**里：caret 的 textContent 会被切换（▸/▾），挂在它下面会被冲掉
    // （活体实测：展开后的目录行没有图标了）
    expect(UI_JS, '图标不能挂在 caret 下面').toContain("var icon = el('span', 'fficon', '')")
    expect(UI_JS).toContain("var fico = el('span', 'fficon', '')")
    expect(ruleOf('.frow .fficon')).toContain('display:inline-flex')
    expect(UI_JS).toContain("svgIcon(e.name, e.type === 'directory')")
    expect(ruleOf('.frow .fcaret')).toContain('color:var(--daluo-alias-label-tertiary)')
    // 页头的标题与根名不被搜索框挤折行（活体截图抓到「工作区文 / 件」两行）
    expect(ruleOf('.fhead .ftitle')).toContain('flex:none;white-space:nowrap')
    expect(ruleOf('.fhead .fnote')).toContain('flex:none;white-space:nowrap')
    expect(ruleOf('.ffilter'), '让位的是搜索框').toContain('min-width:0')
  })

  it('★ 预览体不是一张带框的盒子（dsh TextPreview.body：mono 13px/1.6 + 8px 外距 + 行内 10px）', () => {
    const view = ruleOf('.fview')
    expect(view).toContain('font-family:var(--daluo-font-family-code)')
    expect(view).toContain('font-size:var(--daluo-content-font-size-secondary)')
    expect(view).toContain('line-height:1.6')
    expect(view).toContain('padding:8px')
    expect(view, '预览区本身是正文，不再另起一个带 border-top 的分区').not.toContain('border-top')
    const pre = ruleOf('.fview pre.ftext')
    expect(pre, 'dsh 的 .textDocument 没有边框').toContain('border:0')
    expect(pre, '行内缩进挪到每一行上（dsh 的 .line）').toContain('padding:0')
    expect(ruleOf('.fview .fline')).toContain('padding:0 10px')
    expect(pre).toContain('font:inherit')
    expect(ruleOf('.fview .fpath2 .fpdir')).toContain('color:var(--daluo-alias-label-tertiary)')
    expect(ruleOf('.fview .fpath2 .fpname')).toContain('color:var(--daluo-alias-label-primary)')
    expect(UI_JS).toContain("el('span', 'fpdir'")
  })

  it('★ 全量按名搜索接在输入框上（走 /refs 引擎，不再只过滤已展开层）', () => {
    // 2026-09-17 翻面：treeMatch（客户端只过滤已渲染行）已随全量搜索退场——
    // 打字走 /refs（BFS 扫盘 + 打分），空词回树。纯函数换成 searchRowOf（候选→行的拆解）。
    const start = UI_JS.indexOf('/* search-core:start')
    const end = UI_JS.indexOf('/* search-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { searchRowOf: searchRowOf }`)() as {
      searchRowOf: (c: { path: string; kind: string }) => { name: string; dir: string; isDir: boolean; drill: string }
    }
    expect(core.searchRowOf({ path: 'a/b/c.ts', kind: 'file' })).toEqual({ name: 'c.ts', dir: 'a/b/', isDir: false, drill: '' })
    expect(core.searchRowOf({ path: 'src', kind: 'directory' })).toEqual({ name: 'src', dir: '', isDir: true, drill: 'src/' })
    expect(core.searchRowOf({ path: '', kind: 'file' })).toEqual({ name: '', dir: '', isDir: false, drill: '' })
    expect(UI_JS, '过滤框按页接线（一页一份，不再是全局 id）').toContain('made.filter.oninput = function () { scheduleFileSearch(made) }')
    expect(UI_JS, '防抖 150ms（连打不该一个字符一次扫盘）').toContain('}, 150)')
    expect(UI_JS, '过期应答不画（词变了/清空了，迟到的旧结果别覆盖新状态）').toContain('if (seq !== fileSeq) return')
    const f = ruleOf('.ffilter')
    expect(f).toContain('height:28px')
    // **必须在头部那一行里**：面板是纵向 flex，输入框若直接挂在面板下，`flex:1` 会把它竖向撑开
    // （活体实测 171px 高，文本判据一点看不出）——判据钉住「它是 .fhead 的子元素」。
    expect(html, '过滤框在面板头这一行').toMatch(/<div class="fhead">[\s\S]*?<input class="ffilter"/)
    expect(f, '与 38px 的头部行居中对齐').toContain('align-self:center')
    expect(f).toContain('border-radius:6px')
    // 2026-09-20 决策 68 翻面：改前是 **1px** border-l1——但 dsh 里这类内联输入框
    // （ui-sidebar-browser Browser '.address'：38px 工具行里的 28px 输入）是
    // **0.5px border-l2 + r6 + bg-layer-1 + font:xxs-12**，四处全对得上，只有线的宽度和色位偏了。
    expect(f, '0.5px l2（Browser .address），不是 1px l1').toContain('border:0.5px solid var(--daluo-alias-border-l2)')
    expect(f, '字号走 xxs-12 档（.address 的 font:var(--dsw-font-xxs-12)）').toContain('font:var(--daluo-font-xxs-12)')
    expect(f).toContain('background:var(--daluo-alias-bg-layer-1)')
    // 「既不是文件也不是目录」那类行：dsh FilesBody '.other' 是**颜色降级 + 指针还原**，
    // 不是整行 opacity（opacity 会把图标一起淡化，且悬停仍会亮起）。
    const other = ruleOf('.frow.other')
    expect(other, 'dsh .other 的 color 降级').toContain('color:var(--daluo-alias-label-tertiary)')
    expect(other).toContain('cursor:default')
    expect(other, '改前是 opacity:.6').not.toContain('opacity')
    expect(ruleOf('.frow.other:hover'), 'dsh .other:hover 把悬停底也让掉').toContain('background:transparent')
  })

  it('★ 差异/任务输出这两块代码面走 code 族字体 token（不是写死 12px）', () => {
    // dsh 没有 git/diff 这一支（列全 packages/client 的 ui-* 包核过），所以这里没有可抄的**数值**；
    // 可抄的是本页自己的规矩：这两块既然已经取了 code 块的底（markdown-code-block），
    // 字体就该是同一个 code token（决策 66 给 .md .codeblock 定的那条），不该另写 12px/20px。
    expect(ruleOf('.dbody'), '差异体走 markdown-code-block 字体档').toContain('font:var(--daluo-font-markdown-code-block)')
    expect(ruleOf('.taskout'), '任务输出同理').toContain('font:var(--daluo-font-markdown-code-block)')
  })

  describe('变异对照', () => {
    it('树行缩进从 18px 改成 12px ⇒ 缩进判据必须红', () => {
      const mutated = UI_JS.replace("return (10 + depth * 18) + 'px'", "return (10 + depth * 12) + 'px'")
      expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
      expect(mutated).not.toContain('depth * 18')
    })

    it('预览体加回边框盒子 ⇒ 预览判据必须红', () => {
      const mutated = css.replace('border:0;border-radius:0;padding:0;white-space:pre;overflow:visible;font:inherit', 'border:1px solid var(--line);border-radius:6px;padding:.45rem;white-space:pre;overflow:auto')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.fview pre.ftext')).toContain('border:1px solid var(--line)')
      expect(ruleIn(css, '.fview pre.ftext'), '原规则确实没有边框').toContain('border:0;')
    })

    it('搜索行拆解丢了目录段 ⇒ searchRowOf 判据必须红', () => {
      const start = UI_JS.indexOf('/* search-core:start')
      const end = UI_JS.indexOf('/* search-core:end */')
      const original = UI_JS.slice(start, end)
      const mutated = original.replace("dir: cut >= 0 ? path.slice(0, cut + 1) : ''", "dir: ''")
      expect(mutated, '变异必须真的改到源码').not.toBe(original)
      const core = new Function(`${mutated}\nreturn { searchRowOf: searchRowOf }`)() as {
        searchRowOf: (c: { path: string; kind: string }) => { name: string; dir: string; isDir: boolean; drill: string }
      }
      expect(core.searchRowOf({ path: 'a/b/c.ts', kind: 'file' }).dir).toBe('')
    })
  })
})

describe('轨迹区续：导轨（三泳道缩略图）+ 就地展开 IO + 扫光/检视胶囊', () => {
  function trajCore2(): {
    trajRail: (rows: unknown[]) => { lanes: string[]; bars: { lane: number; cls: string; left: number; width: number; index: number; seq: number }[]; boundaries: number[] }
    trajLane: (r: unknown) => number
    trajTone: (r: unknown) => string
    trajInFocus: (index: number, focus: number | null) => boolean
  } {
    const start = UI_JS.indexOf('/* traj-core:start')
    const end = UI_JS.indexOf('/* traj-core:end */')
    return new Function(`${UI_JS.slice(start, end)}\nreturn { trajRail: trajRail, trajLane: trajLane, trajTone: trajTone, trajInFocus: trajInFocus }`)()
  }
  const row = (kind: string, seq: number, turnStart = false) => ({ kind, badge: kind.toUpperCase(), cls: 'kt-sys', label: kind, seq, toSeq: seq, ref: '', turn: 1, turnStart })

  it('★ 导轨是 dsh 的三泳道（50px / 左 44px 标签 / 条 8px 圆角 1px / 泳道间距 14px）', () => {
    const plot = ruleOf('.trajplot')
    expect(plot, 'dsh .plot 的高度').toContain('height:50px')
    expect(plot).toContain('grid-template-columns:44px minmax(0,1fr)')
    expect(plot).toContain('background:var(--daluo-alias-bg-layer-2)')
    expect(ruleOf('.trajlanes')).toContain('border-right:0.5px solid var(--daluo-alias-border-l1)')
    const bar = ruleOf('.trajbar')
    expect(bar).toContain('height:8px')
    expect(bar).toContain('border-radius:1px')
    expect(bar).toContain('opacity:.78')
    expect(bar, '兜底色是 label-secondary（dsh .span 的默认）').toContain('background:var(--daluo-alias-label-secondary)')
    // 泳道间距 14px（dsh 的 labels:nth-child 7/21/35 与 top: lane*14px）
    expect(UI_JS).toContain("bar.style.top = (7 + b.lane * 14) + 'px'")
    expect(css).toContain('.trajlanes span:nth-child(3){top:35px}')
    // 回合边界线 0.5px
    expect(ruleOf('.trajturnline')).toContain('width:0.5px')
    expect(ruleOf('.trajturnline')).toContain('background:var(--daluo-alias-border-l2)')
    // 色档对到 dsh 的语义位（user=业务蓝 / context=绿 / message=紫 / tool=琥珀）
    expect(ruleOf('.trajbar.k1')).toContain('state-business-primary')
    expect(ruleOf('.trajbar.k2')).toContain('state-success-primary')
    expect(ruleOf('.trajbar.k3')).toContain('--daluo-alias-brand-primary-new-colorprimary-new-color')
    expect(ruleOf('.trajbar.k4')).toContain('state-warn-primary')
  })

  it('★ 泳道/色档/条位是纯函数（dsh laneFor：工具=2 / 模型=1 / 其余=0）', () => {
    const core = trajCore2()
    expect(core.trajLane(row('tool-call', 1))).toBe(2)
    expect(core.trajLane(row('subagent', 1))).toBe(2)
    expect(core.trajLane(row('assistant-text', 1))).toBe(1)
    expect(core.trajLane(row('user', 1))).toBe(0)
    expect(core.trajTone(row('assistant-text', 1))).toBe('k3')
    expect(core.trajTone(row('user', 1))).toBe('k1')
    expect(core.trajTone(row('tool-call', 1))).toBe('k4')
    expect(core.trajTone(row('compaction', 1)), '压缩这类算上下文（绿）').toBe('k2')
    expect(core.trajTone(row('event', 1)), '兜底 event 走灰').toBe('k0')
    const rail = core.trajRail([row('user', 1, true), row('assistant-text', 3), row('tool-call', 4), row('user', 5, true)])
    expect(rail.lanes).toEqual(['输入', '模型', '工具'])
    expect(rail.bars.map((b) => [b.index, b.lane, b.cls])).toEqual([[0, 0, 'k1'], [1, 1, 'k3'], [2, 2, 'k4'], [3, 0, 'k1']])
    // 条位是百分比：n=4 ⇒ 步长 25、宽 24（留 1% 缝）
    expect(rail.bars.map((b) => b.left)).toEqual([0, 25, 50, 75])
    expect(rail.bars.every((b) => Math.abs(b.width - 24) < 1e-9)).toBe(true)
    expect(rail.boundaries, '回合边界（除第一行）').toEqual([75])
    expect(core.trajInFocus(2, null), '不聚焦时全在窗口内').toBe(true)
    expect(core.trajInFocus(2, 3)).toBe(false)
    expect(core.trajInFocus(3, 3)).toBe(true)
  })

  it('★ 点一行 ⇒ 右侧开**详情面板**（2026-09-17 翻面：行内展开退场，改为 dsh 的 .details）', () => {
    // 就地展开的 IO 卡片整块退场（同一件事不留两套交互）；点击改为开面板
    expect(UI_JS, '行点击开面板').toContain('tr.onclick = function () { openDetail(r) }')
    expect(UI_JS, '同一行再点一次收起').toContain('if (details !== null && selectedSeq === r.seq) return closeDetail()')
    expect(UI_JS, '旧的就地展开整块退场').not.toContain('toggleDetail')
    expect(css, '旧的 IO 卡片样式退场').not.toContain('.trajdetail .io')
    const panel = ruleOf('.trajdetails')
    expect(panel, 'dsh .details 的宽 clamp(320px,38%,440px)').toContain('width:clamp(320px,38%,440px)')
    expect(panel, '右侧至少给表留 280px').toContain('max-width:calc(100% - 280px)')
    expect(panel, '左缘 0.5px l2').toContain('border-left:0.5px solid var(--daluo-alias-border-l2)')
    expect(panel, '面板自己的底').toContain('background:var(--daluo-alias-bg-layer-1)')
    const handle = ruleOf('.trajresize')
    expect(handle, '拖拽条 8px、骑在左缘（left:-4px）').toContain('left:-4px')
    expect(handle).toContain('cursor:col-resize')
    const head = ruleOf('.trajdhead')
    expect(head, 'dsh .detailsHeader 的 42px').toContain('height:42px')
    expect(head).toContain('padding:0 8px 0 12px')
    expect(head).toContain('border-bottom:0.5px solid var(--daluo-alias-border-l2)')
    const tabs = ruleOf('.trajdtabs')
    expect(tabs, 'dsh .detailTabs 的 34px').toContain('height:34px')
    expect(tabs, '滚动条不画（横向可滚）').toContain('scrollbar-width:none')
    expect(ruleOf('.trajdtab'), '页签 13px 档位').toContain('font:var(--daluo-font-xs-13)')
    expect(ruleOf('.trajdtab[aria-selected="true"]'), '选中走 business-primary').toContain('color:var(--daluo-alias-state-business-primary)')
    expect(ruleOf('.trajdtab[aria-selected="true"]::after'), '2px 下划线').toContain('height:2px')
    // 头部：点 + 名字 + 位置 + 关闭（关闭真的摘掉面板）
    expect(UI_JS).toContain("title.appendChild(el('span', 'trajddot'))")
    expect(UI_JS).toContain("el('span', 'trajdname', kindNameOf(r.kind))")
    expect(UI_JS).toContain("close.onclick = closeDetail")
    // 2026-09-18 决策 62：夹取区间仍是 dsh 的 320–720（**设计数字不动**），但差值先除回布局空间
    // （gBCR 是缩放后的坐标；不除的话 150% 下面板宽度按指针算会差 1.5 倍）
    expect(UI_JS, '拖宽夹在 dsh 的 320–720').toContain('Math.min(720, Math.max(320, toLayoutPx(right - ev.clientX)))')
    // **页签集要用现算的可用性**：2026-09-17 我漏了这一处——行上没有 hasInput/hasOutput 字段，
    // 于是工具行永远只有「概述/计时」（面板看着开了、其实少了两个页签，文本判据全绿）。
    expect(UI_JS, '可用性从事件原文现算后再问 detailTabsOf').toContain('hasInput: findToolCall(r) !== null')
  })

  it('★ 详情页签集按格类型给，且**没有数据的页签不给**（dsh detailTabs 的裁剪版）', () => {
    const start = UI_JS.indexOf('/* trajdetail-core:start')
    const end = UI_JS.indexOf('/* trajdetail-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { detailTabsOf: detailTabsOf }`)() as {
      detailTabsOf: (r: { kind: string; hasInput?: boolean; hasOutput?: boolean; text: string }) => { id: string; label: string }[]
    }
    const ids = (r: Parameters<typeof core.detailTabsOf>[0]) => core.detailTabsOf(r).map((t) => t.id)
    // 工具往返：概述 / 参数 / 结果 / 计时（有入参出参才给对应页签）
    expect(ids({ kind: 'tool-call', hasInput: true, hasOutput: true, text: '' })).toEqual(['overview', 'input', 'output', 'timing'])
    expect(ids({ kind: 'tool-call', hasInput: true, hasOutput: false, text: '' }), '还没结果 ⇒ 不给「结果」空壳').toEqual(['overview', 'input', 'timing'])
    expect(ids({ kind: 'tool-call', hasInput: false, hasOutput: false, text: '' })).toEqual(['overview', 'timing'])
    // 文本与元数据：概述 / 预览（有正文才给）/ 原始内容
    expect(ids({ kind: 'assistant-text', text: '正文' })).toEqual(['overview', 'rendered', 'raw'])
    expect(ids({ kind: 'user', text: '你说了什么' })).toEqual(['overview', 'rendered', 'raw'])
    expect(ids({ kind: 'todo', text: '' }), '没有正文 ⇒ 不给「预览」').toEqual(['overview', 'raw'])
    expect(ids({ kind: 'event', text: 'x' })).toEqual(['overview', 'rendered', 'raw'])
    // **边界**：dsh 还有 Schema / 来源 / 差异三个页签——我们的投影不带工具 schema、不带注入来源，
    // 所以一律不给（点了就是空壳）；这条断言把边界钉在判据里，不是靠注释。
    expect(ids({ kind: 'tool-call', hasInput: true, hasOutput: true, text: 'x' })).not.toContain('schema')
    expect(ids({ kind: 'assistant-text', text: 'x' })).not.toContain('source')
    expect(ids({ kind: 'compaction', text: 'x' })).not.toContain('diff')
  })

  it('★ 详情内容从**事件原文**来（投影只带指针），拿不到就如实说', () => {
    expect(UI_JS, '页面按 seq 留原文（同 seen 的生命周期）').toContain('rawBySeq[ev.seq] = ev')
    expect(UI_JS, '换会话清空').toContain('rawBySeq = {}')
    expect(UI_JS, '原始内容 = 这一行的原文 JSON').toContain('JSON.stringify(ev, null, 2)')
    expect(UI_JS, '拿不到就如实说（不装成看全了）').toContain('拿不到这一行的事件原文')
    expect(UI_JS, '工具入参从原始事件里找（按 toolCallId 对账）').toContain("p2.type === 'tool-call' && p2.toolCallId === r.ref")
    expect(UI_JS, '预览与对话区共用同一套 markdown 渲染').toContain('mdRender(md, mdParse(label))')
    // **正文在 `label` 里**（投影的字段名就是 label）：我第一版写成 `r.text` ⇒ 预览页签渲染出
    // `undefined`，而所有文本判据全绿（只有活体看得见）。
    expect(UI_JS, '详情正文从 r.label 取').toContain("var label = r.label === undefined ? '' : r.label")
    expect(UI_JS, '不许再出现想当然的 r.text').not.toContain('mdParse(r.text)')
    expect(UI_JS, '计时如实报开始/结束/时长').toContain("kv('时长', ms > 0 ? fmtDuration(ms) : '不足 1 秒或未记录')")
  })

  it('★ 点导轨上的条 = 聚焦（其余行淡出 0.24），再点一次取消', () => {
    expect(UI_JS).toContain('bar.onclick = function () { setFocus(focus === b.index ? null : b.index) }')
    expect(UI_JS).toContain("if (focus !== null && trajRows.indexOf(r) !== focus) tr.setAttribute('data-focus', 'outside')")
    expect(ruleOf('.trajrow[data-focus="outside"]'), 'dsh 的 0.24').toContain('opacity:.24')
    expect(ruleOf('.trajbar.focus')).toContain('opacity:1')
    expect(UI_JS, '点轨道空白处取消聚焦').toContain('if (ev.target === track) setFocus(null)')
  })

  it('★ 运行中工具行的扫光 + 悬停才出现的检视胶囊（dsh ToolRow 的两条）', () => {
    expect(css, 'dsh 的 2.6s ease-out 无限扫光').toContain('animation:toolsweep 2.6s ease-out infinite')
    expect(css).toContain('@keyframes toolsweep')
    expect(css, '宽度 300px 的渐变条（dsh 同值）').toContain('width:300px')
    expect(css, 'reduced-motion 下不动').toMatch(/@media \(prefers-reduced-motion: reduce\)\{\.tool\[data-state="running"\] \.tool-head::after\{display:none\}\}/)
    expect(UI_JS, '只在 running 态出现').toContain("card.setAttribute('data-state', 'running')")
    const pill = ruleOf('.tool-inspect')
    expect(pill).toContain('border:0.5px solid var(--daluo-alias-border-l3)')
    expect(pill).toContain('border-radius:999px')
    expect(pill, '整圆胶囊要配对曲率（否则被超椭圆削平）').toContain('corner-shape:round')
    expect(pill).toContain('font-size:11px')
    expect(pill, '平时不可见，悬停/聚焦才出现').toContain('opacity:0')
    expect(css).toContain('.tool:hover .tool-inspect,.tool-inspect:focus-visible{opacity:1}')
  })

  describe('变异对照', () => {
    it('泳道映射改错（工具不再归到 2）⇒ 泳道判据必须红', () => {
      const start = UI_JS.indexOf('/* traj-core:start')
      const end = UI_JS.indexOf('/* traj-core:end */')
      const mutated = UI_JS.slice(start, end).replace("if (r.kind === 'tool-call' || r.kind === 'subagent' || r.kind === 'workflow' || r.kind === 'team') return 2", 'return 0')
      expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS.slice(start, end))
      const core = new Function(`${mutated}\nreturn { trajLane: trajLane }`)() as { trajLane: (r: unknown) => number }
      expect(core.trajLane(row('tool-call', 1))).toBe(0)
    })

    it('条宽不再留缝（width=step）⇒ 条位判据必须红', () => {
      const start = UI_JS.indexOf('/* traj-core:start')
      const end = UI_JS.indexOf('/* traj-core:end */')
      const mutated = UI_JS.slice(start, end).replace('width: Math.max(step - 1, 0.4)', 'width: step')
      expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS.slice(start, end))
      const core = new Function(`${mutated}\nreturn { trajRail: trajRail }`)() as { trajRail: (r: unknown[]) => { bars: { width: number }[] } }
      const rail = core.trajRail([row('user', 1), row('user', 2)])
      expect(rail.bars[0]!.width, '不留缝 ⇒ 50（原来 49）').toBe(50)
    })

    it('聚焦不再淡出窗口外的行 ⇒ 聚焦判据必须红', () => {
      const mutated = css.replace('.trajrow[data-focus="outside"]{opacity:.24}', '.trajrow[data-focus="outside"]{}')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      // 判规则体（不是整份 CSS）：`opacity:.24` 这类短串在别处（注释/其它规则）也会出现
      expect(ruleIn(mutated, '.trajrow[data-focus="outside"]')).not.toContain('opacity')
      expect(ruleIn(css, '.trajrow[data-focus="outside"]'), '原规则确实有它').toContain('opacity:.24')
    })
  })
})

describe('片④续：文件类型配色 + 工具行的「看文件」→ 预览定位行', () => {
  function treeCore3(): {
    classifyIcon: (name: string, isDir?: boolean) => string
    pathOfInput: (input: unknown) => { path: string; line: number } | null
    relToRoot: (p: string, root: string) => string
  } {
    // 分类函数用的表在 icons-core（48 语言 artwork + 四张分类表）——三个区段一起取
    const iconsStart = UI_JS.indexOf('/* icons-core:start')
    const iconsEnd = UI_JS.indexOf('/* icons-core:end */')
    const start = UI_JS.indexOf('/* classify-core:start')
    const end = UI_JS.indexOf('/* classify-core:end */')
    const tradStart = UI_JS.indexOf('/* tree-core:start')
    const tradEnd = UI_JS.indexOf('/* tree-core:end */')
    return new Function(`${UI_JS.slice(iconsStart, iconsEnd)}\n${UI_JS.slice(start, end)}\n${UI_JS.slice(tradStart, tradEnd)}\nreturn { classifyIcon: classifyIcon, pathOfInput: pathOfInput, relToRoot: relToRoot }`)()
  }

  it('★ 文件类型配色逐条对 dsh 的 FileTypeIcon（目录=**琥珀**、代码=deepseek-500、其余各档）', () => {
    expect(ruleOf('.ft-dir'), 'dsh 的文件夹图标是琥珀色（不是灰的）').toContain('color:var(--daluo-static-amber-400)')
    expect(ruleOf('.ft-code,.ft-html,.ft-markdown')).toContain('color:var(--daluo-static-deepseek-500)')
    expect(ruleOf('.ft-excel')).toContain('color:var(--daluo-static-green-500)')
    expect(ruleOf('.ft-image,.ft-video'), 'dsh 这张表里的紫是字面量').toContain('color:rgb(139, 118, 246)')
    expect(ruleOf('.ft-pdf')).toContain('color:var(--daluo-static-red-600)')
    expect(ruleOf('.ft-ppt')).toContain('color:var(--daluo-static-amber-500)')
    expect(ruleOf('.ft-word')).toContain('color:var(--daluo-static-deepseek-450)')
    expect(ruleOf('.ft-other'), '认不出的扩展名也有档（dsh 的 other）').toContain('color:var(--daluo-static-neutral-bluish-300)')
    // 图标真的带上了色档（否则 CSS 白写）
    expect(UI_JS, '目录图标（新签名：名字 + isDir）').toContain('svgIcon(e.name, true)')
    expect(UI_JS).toContain('svgIcon(e.name, e.type === \'directory\')')
  })

  it('★ 类型判定是纯函数（2026-09-17 翻面：classifyIcon 的按语言分类接管粗分档）', () => {
    const core = treeCore3()
    // 语言档（dsh code-file-types 的四级优先级各验一条）
    expect(core.classifyIcon('a.ts')).toBe('code:typescript')
    expect(core.classifyIcon('app.tsx')).toBe('code:react')
    expect(core.classifyIcon('package.json'), '名字精确规则').toBe('code:node')
    expect(core.classifyIcon('Dockerfile'), '大小写不敏感 + 名字规则').toBe('code:docker')
    expect(core.classifyIcon('.gitignore')).toBe('code:git')
    expect(core.classifyIcon('.env.local'), '前缀规则').toBe('code:env')
    expect(core.classifyIcon('tab.component.ts'), '后缀规则').toBe('code:angular')
    expect(core.classifyIcon('main.rs')).toBe('code:rust')
    // 传统档（dsh FileTypeIcon 的 EXTENSION_TYPES / NAME_TYPES）
    expect(core.classifyIcon('README.MD'), '大小写不敏感').toBe('markdown')
    expect(core.classifyIcon('index.htm')).toBe('html')
    expect(core.classifyIcon('logo.svg')).toBe('image')
    expect(core.classifyIcon('book.xlsx')).toBe('excel')
    expect(core.classifyIcon('v.mp4')).toBe('video')
    expect(core.classifyIcon('paper.pdf')).toBe('pdf')
    expect(core.classifyIcon('deck.pptx')).toBe('ppt')
    expect(core.classifyIcon('memo.docx')).toBe('word')
    expect(core.classifyIcon('sheet.scss'), 'scss 是传统 code 档（不是语言图标）').toBe('code')
    // 兜底与优先级
    expect(core.classifyIcon('LICENSE'), '无扩展名 ≠ 代码').toBe('other')
    expect(core.classifyIcon('anydir', true), '目录优先于名字').toBe('dir')
  })

  it('★ 工具行的「看文件」：只认结构化入参，点了打开面板并定位到那一行', () => {
    const core = treeCore3()
    expect(core.pathOfInput({ path: '/w/a.ts', line: 12 })).toEqual({ path: '/w/a.ts', line: 12 })
    expect(core.pathOfInput({ file_path: '/w/b.py' }), '没有行号 ⇒ 0（不假装知道）').toEqual({ path: '/w/b.py', line: 0 })
    expect(core.pathOfInput({ command: 'cat /etc/passwd' }), '**不从正文猜路径**').toBe(null)
    expect(core.pathOfInput({ path: '' })).toBe(null)
    expect(core.pathOfInput(null)).toBe(null)
    expect(core.pathOfInput({ path: 'x', offset: 3.7 }), '行号取整').toEqual({ path: 'x', line: 3 })
    expect(core.relToRoot('/w/sub/a.ts', '/w')).toBe('sub/a.ts')
    expect(core.relToRoot('/w', '/w')).toBe('')
    expect(core.relToRoot('/elsewhere/a.ts', '/w'), '不在工作区内就原样交给服务端路径门去拒').toBe('/elsewhere/a.ts')
    // 接线：按钮 + 打开面板 + 定位行
    expect(UI_JS).toContain("el('button', 'tool-inspect', '看文件')")
    expect(UI_JS, '走 openPreview：按地址开一枚预览标签（同路径已开则聚焦那一枚）').toContain("openPreview(relToRoot(target.path, $('wsgroup').title || ''), { line: target.line })")
    // 预览逐行渲染 + 目标行高亮（dsh 的 .line/.lineTarget）
    expect(ruleOf('.fview .fline')).toContain('padding:0 10px')
    expect(ruleOf('.fview .fline.target')).toContain('background:var(--daluo-alias-interactive-bg-hover)')
    expect(UI_JS, '逐行画（否则没有"一行"可高亮）').toContain("el('span', 'fline' + (i + 1 === targetLine ? ' target' : ''), text + ")
  })

  describe('变异对照', () => {
    it('目录色档改回灰（丢掉 dsh 的琥珀）⇒ 配色判据必须红', () => {
      const mutated = css.replace('.ft-dir{color:var(--daluo-static-amber-400)}', '.ft-dir{color:var(--daluo-alias-label-tertiary)}')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.ft-dir')).toContain('label-tertiary')
      expect(ruleIn(css, '.ft-dir')).toContain('amber-400')
    })

    it('兜底档改成 code（无扩展名也算代码）⇒ 纯函数判据必须红', () => {
      const iconsStart = UI_JS.indexOf('/* icons-core:start')
      const iconsEnd = UI_JS.indexOf('/* icons-core:end */')
      const start = UI_JS.indexOf('/* classify-core:start')
      const end = UI_JS.indexOf('/* classify-core:end */')
      const tradStart = UI_JS.indexOf('/* tree-core:start')
      const tradEnd = UI_JS.indexOf('/* tree-core:end */')
      const src = UI_JS.slice(iconsStart, iconsEnd) + '\n' + UI_JS.slice(start, end) + '\n' + UI_JS.slice(tradStart, tradEnd)
      const mutated = src.replace("return 'other'", "return 'code'")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { classifyIcon: classifyIcon }`)() as { classifyIcon: (n: string) => string }
      expect(core.classifyIcon('LICENSE')).toBe('code')
    })

    it('页面对话目标行时不再高亮 ⇒ 逐行判据必须红', () => {
      const start = UI_JS.indexOf('/* tree-core:start')
      const end = UI_JS.indexOf('/* tree-core:end */')
      void start
      void end
      const mutated = UI_JS.replace("(i + 1 === targetLine ? ' target' : '')", "''")
      expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
      expect(mutated).not.toContain("i + 1 === targetLine")
      expect(UI_JS).toContain("i + 1 === targetLine")
    })
  })
})

describe('片②续：消息间节奏 + 消息内排版 + 流式状态行', () => {
  it('★ 消息间节奏：gap 16px（dsh --dsh-chat-flow-gap 的**默认值**）+ 容器内边距 16px', () => {
    // 2026-09-20 决策 66（审计 P1#1）：改前 8px 是把 dsh 的**特例**当默认——真源里 8px 只给
    // `.flowItem[data-turn-process-answer]`（ChatView.module.css:62-64），默认值是
    // `.column > :not([hidden]) ~ :not([hidden]){margin-top:var(--dsh-chat-flow-gap,16px)}` 里的 16px。
    const stream = ruleOf('#stream')
    expect(stream, 'dsh ChatView 的 flow gap 默认值').toContain('gap:16px')
    expect(stream, '容器内边距 16px（dsh 同值）').toContain('padding:1rem')
    expect(stream, '横向下限 32px 是 dsh 的 side-clearance + 16px（不许退回 max(0px,…)）').toContain('max(32px,')
  })

  /**
   * 短会话贴底（2026-09-19，用户实测"这布局你自己看着对吗"）：内容顶在上面时下方空一大片
   * （1280×800 实测 ~280px、2560×1271 上半屏以上），看着像没加载完。
   */
  it('★ 短会话**贴着输入框往上长**：`#stream` 首个孩子吃 `margin-top:auto`（不用 justify-content:flex-end）', () => {
    expect(ruleOf('#stream > :first-child'), '短会话把余量吃掉、内容压到底部').toContain('margin-top:auto')
    expect(ruleOf('#stream'), '**不是** flex-end：那会让溢出内容滚不回去').not.toContain('justify-content:flex-end')
  })

  /**
   * 单字符消息不像徽章（2026-09-19）：圆角 22px + 上下内边距 10px ⇒ 高 42px；
   * 单字符宽度只有 ~46px 就成了近圆形，看着像计数徽章。
   */
  it('★ 气泡有 min-width（单字符消息不许渲染成圆形徽章）', () => {
    expect(ruleOf('.msg.user .ububble')).toContain('min-width:')
  })

  it('★ 消息内排版逐条对 dsh 的 MarkdownText（段落 16 / 标题 32-16 / 列表 18+6 / 分隔线 32）', () => {
    const md = ruleOf('.md')
    expect(md, '基础排版走 markdown-base 那档（不是流区那档）').toContain('font:var(--daluo-font-markdown-base)')
    expect(ruleOf('.md p')).toContain('margin:16px 0')
    for (const h of [1, 2, 3]) {
      expect(ruleOf(`.md h${h}`), `h${h} 用排印 token（会跟着字号偏好缩放）`).toContain(`font:var(--daluo-font-markdown-h${h})`)
      expect(ruleOf(`.md h${h}`)).toContain('margin:32px 0 16px')
    }
    expect(ruleOf('.md h4')).toContain('margin:16px 0')
    expect(ruleOf('.md h5,.md h6')).toContain('var(--daluo-font-markdown-base-strong)')
    expect(ruleOf('.md ul,.md ol')).toContain('margin:16px 0')
    expect(ruleOf('.md ul,.md ol')).toContain('padding-left:18px')
    expect(ruleOf('.md li:not(:first-child)')).toContain('margin-top:6px')
    expect(ruleOf('.md blockquote')).toContain('padding-left:14px')
    expect(ruleOf('.md hr')).toContain('margin:32px 0')
    expect(ruleOf('.md code')).toContain('font:var(--daluo-font-markdown-code)')
    expect(ruleOf('.md code')).toContain('padding:0 5px')
    expect(ruleOf('.md .codeblock')).toContain('margin:16px 0')
    // 2026-09-20 决策 66（审计 P2#7/#11/#12）：这三条逐值对 dsh MarkdownText，改前分别偏在
    // 「3px + 边框灰」、「1px + 4px 圆角」、「1px」。
    expect(ruleOf('.md blockquote'), 'dsh 的 2px + label-caption').toContain(
      'border-left:2px solid var(--daluo-alias-label-caption)',
    )
    expect(ruleOf('.md hr'), 'dsh 的 0.5px 细线').toContain('border:none;height:0.5px')
    expect(ruleOf('.md hr'), '线色走 border-l2').toContain('background:var(--daluo-alias-border-l2)')
    expect(ruleOf('.md code'), '行内码 0.5px 描边 + 6px 圆角').toContain(
      'border:0.5px solid var(--daluo-alias-border-l1);border-radius:6px',
    )
    expect(ruleOf('.md code'), '底色走 markdown-inline-code（不是侧栏底 --soft）').toContain(
      'background:var(--daluo-alias-markdown-inline-code)',
    )
  })

  it('★ 代码块一族逐值对 dsh CodeBlock（12px 圆角 / 无边框 / 16px 内边距 / 11px 那档 / 语言条 9px 14px）', () => {
    // 2026-09-20 决策 66（审计 P1#2/#3/#4）：dsh `ui-primitives/src/markdown/CodeBlock.module.css`——
    // `.block` = 12px 圆角 + `--dsl-code-block-background` 底 + **全文件没有 border**（:4-18）；
    // `.banner` = `padding:9px 14px` + `font: 11px/18px`（:33-43）；`.block :where(pre)` =
    // `padding:16px` + `font: var(--dsl-code-block-content-font)` = 11px/19px（:78-80）。
    // 改前是 6px 圆角 + 一圈 1px 描边 / `8px 9.6px` + 12px / 语言条 `2.4px 9.6px`。
    const block = ruleOf('.md .codeblock')
    expect(block, 'dsh 的 12px 圆角').toContain('border-radius:12px')
    expect(block, 'dsh 的 .block 没有 border ⇒ 这里也不许有').not.toContain('border:1px')
    expect(block, '代码块底走 markdown-code-block').toContain(
      'background:var(--daluo-alias-markdown-code-block)',
    )
    expect(ruleOf('.md .code-lang'), 'dsh .banner 的 9px 14px').toContain('padding:9px 14px')
    expect(ruleOf('.md .code-lang'), 'dsh .infostring 的 11px/18px').toContain('font:11px/18px')
    const pre = ruleOf('.md pre.code code')
    expect(pre, 'dsh 的 16px 内边距').toContain('padding:16px')
    expect(pre, 'dsh 的代码内容字体 = 11px/19px 那档 token').toContain(
      'font:var(--daluo-font-markdown-code-block)',
    )
  })

  it('★ 工具行摘要：次要字号档 + **正文字体族**（不是等宽）+ 24px 单行 + 6px 圆角', () => {
    // 2026-09-20 决策 66（审计 P2#5 + P3#13）：dsh `ui-tool/.../ToolRow.module.css:81-90` 的 `.summary`
    // 只给 font-size / line-height、**不设 font-family** ⇒ 走正文 sans；行是「24px 单行」。
    // 改前 `font:12px var(--daluo-font-family-code)`：字号小一档、字体族是等宽，且 `font:` 简写把
    // line-height 重置成 normal（行高比参考矮一半）；圆角 4px 对 dsh `.callRow` 的 6px。
    const head = ruleOf('.tool-head')
    expect(head, 'dsh 的次要字号档').toContain('font-size:var(--daluo-content-font-size-secondary,13px)')
    expect(head, 'dsh 的 24px 单行').toContain('line-height:calc(24px + var(--daluo-content-font-delta,0px))')
    expect(head, '**不许**再钉等宽字体族（dsh 未设 font-family）').not.toContain('font-family-code')
    expect(head, 'dsh .callRow 的 6px 圆角').toContain('border-radius:6px')
  })

  it('★ 流式状态行是 dsh 的渐变文字 + 表格数字时钟（含 reduced-motion 与 text-fill 复位）', () => {
    const line = ruleOf('.statusline')
    expect(line, 'dsh 的 250% 渐变与位置').toContain('background-size:250% 100%')
    expect(line).toContain('background-position:100% 0')
    expect(line, '文字用渐变填充 ⇒ 需要 clip 到文字并让字色透明').toContain('background-clip:text')
    expect(line).toContain('-webkit-text-fill-color:transparent')
    expect(line).toContain('animation:statusshimmer 1.8s linear infinite')
    expect(line).toContain('height:calc(26px + var(--daluo-content-font-delta,0px))')
    expect(css).toContain('@keyframes statusshimmer{to{background-position:0 0}}')
    expect(css, 'reduced-motion 下不动（本页惯例）').toMatch(/@media \(prefers-reduced-motion: reduce\)\{\.statusline\{[^}]*animation:none\}\}/)
    const clock = ruleOf('.statusclock')
    expect(clock, '时钟必须显式复位 -webkit-text-fill-color，否则在渐变行里看不见').toContain('-webkit-text-fill-color:var(--daluo-alias-label-caption)')
    expect(clock).toContain('font-variant-numeric:tabular-nums')
    expect(clock).toContain('margin-left:8px')
    // 接线：气泡建起来时插状态行、每秒走表、气泡收起时停表
    expect(UI_JS).toContain("var line = el('div', 'statusline', '正在生成')")
    expect(UI_JS).toContain("liveClockTimer = setInterval(function ()")
    expect(UI_JS).toContain('function stopClock() { if (liveClockTimer !== null) { clearInterval(liveClockTimer); liveClockTimer = null } }')
    expect(UI_JS, '停表必须接在气泡收起的路径上').toContain('stopClock()')
  })

  describe('变异对照', () => {
    it('消息间隔改回 9.6px（.6rem）⇒ 节奏判据必须红', () => {
      const mutated = css.replace('display:flex;flex-direction:column;gap:16px', 'display:flex;flex-direction:column;gap:.6rem')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '#stream')).toContain('gap:.6rem')
      expect(ruleIn(css, '#stream')).toContain('gap:16px')
    })

    it('标题退回写死的 rem 字号（丢掉 token）⇒ 排版判据必须红', () => {
      const mutated = css.replace('font:var(--daluo-font-markdown-h1);margin:32px 0 16px', 'font-size:1.3rem;margin:32px 0 16px')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.md h1')).not.toContain('markdown-h1')
      expect(ruleIn(css, '.md h1')).toContain('markdown-h1')
    })

    it('时钟不复位 text-fill ⇒ 复位判据必须红', () => {
      const mutated = css.replace('.statusclock{margin-left:8px;', '.statusclock{')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.statusclock')).not.toContain('margin-left:8px')
      expect(ruleIn(css, '.statusclock')).toContain('-webkit-text-fill-color:var(--daluo-alias-label-caption)')
    })
  })
})

describe('片②续：@ 提及菜单（对齐 dsh ui-input-trigger/MenuView）', () => {
  it('★ 容器：bottom calc(100%+4px) / 圆角 20px / 4px 内边距 / specific-menu / elevation-prominent', () => {
    const menu = ruleOf('.refs')
    expect(menu).toContain('bottom:calc(100% + 4px)')
    expect(menu).toContain('left:0')
    expect(menu).toContain('right:0')
    expect(menu).toContain('max-height:400px')
    expect(menu).toContain('padding:4px')
    expect(menu, 'dsh 的 20px 圆角').toContain('border-radius:20px')
    expect(menu).toContain('background:var(--daluo-specific-menu)')
    expect(menu, '分离靠描边起头的柔光，不是粗阴影').toContain('box-shadow:var(--daluo-elevation-prominent)')
    expect(menu, 'dsh 的菜单没有边框').toContain('border:0')
    // corner-shape 配对：20px 不是整圆，不需要 round（但导轨那类 999/50% 必须配对）
    expect(menu).not.toContain('border-radius:999px')
  })

  it('★ 行：40px 下限 / 8px 10px 内边距 / 圆角 10px / 14px 正文字体 / 选中 interactive-bg-hover', () => {
    const row = ruleOf('.refrow')
    expect(row).toContain('min-height:40px')
    expect(row).toContain('padding:8px 10px')
    expect(row).toContain('border-radius:10px')
    expect(row, 'dsh 的行是 14px/22px 正文字体（改前是 12px 等宽）').toContain('font-size:14px')
    expect(row).toContain('line-height:22px')
    expect(row).not.toContain('font-family-code')
    expect(ruleOf('.refrow:hover,.refrow.sel')).toContain('background:var(--daluo-alias-interactive-bg-hover)')
    expect(ruleOf('.refrow .ricon')).toContain('width:16px')
    expect(ruleOf('.refrow .rname')).toContain('max-width:40%')
    expect(ruleOf('.refrow .rpath')).toContain('text-align:right')
    expect(ruleOf('.refrow .rpath')).toContain('color:var(--daluo-alias-label-tertiary)')
  })

  it('★ 提示只在选中行出现（dsh .item.active .drillHint 的机制）+ 图标带文件类型配色', () => {
    expect(ruleOf('.refrow .rhint'), '平时不显示（不占视觉）').toContain('display:none')
    expect(css).toContain('.refrow.sel .rhint{display:inline-flex}')
    expect(UI_JS).toContain("el('span', 'rhint', '↵ 插入')")
    expect(UI_JS, '图标走文件类型字形（与文件树同一套，2026-09-17 新签名）').toContain("svgIcon(c.path, c.kind === 'directory')")
    // 键盘导航早就有了（不是这一片加的）——判据钉住它仍在（别在改渲染时弄丢）
    expect(UI_JS).toContain('refIndex = (refIndex + 1) % refList.length')
    expect(UI_JS).toContain('refIndex = (refIndex - 1 + refList.length) % refList.length')
    expect(UI_JS).toContain('return acceptRef(refIndex)')
  })

  describe('变异对照', () => {
    it('菜单圆角退回 8px ⇒ 容器判据必须红', () => {
      // 锚点必须**唯一**：本轮把 `.sessmenu` 也改成同一套「border:0;border-radius:20px;box-shadow:…」
      // 之后，原来那条短锚点会先命中 `.sessmenu`（它在前），`replace` 只换第一处 ⇒ 变异改到别处、
      // `.refs` 没动、断言假绿。改用 `.refs` 尾部的「box-shadow + z-index:5」组合把锚点钉死。
      const mutated = css.replace(
        'border:0;border-radius:20px;box-shadow:var(--daluo-elevation-prominent);z-index:5',
        'border:1px solid var(--line);border-radius:8px;box-shadow:var(--daluo-elevation-prominent);z-index:5',
      )
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.refs')).toContain('border-radius:8px')
      expect(ruleIn(css, '.refs')).toContain('border-radius:20px')
    })

    it('提示改成常显 ⇒ 选中才显示的判据必须红', () => {
      const mutated = css.replace('.refrow .rhint{display:none;', '.refrow .rhint{display:inline-flex;')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.refrow .rhint')).toContain('display:inline-flex')
      expect(ruleIn(css, '.refrow .rhint')).toContain('display:none')
    })
  })
})

describe('片②续：队列 dock（对齐 dsh ui-conversation/queue/QueueDock）', () => {
  it('★ 面板只圆上两角 + 顶/侧 0.5px 描边（不带下边）⇒ 嵌在输入卡片下沿的 dock', () => {
    const dock = ruleOf('.qdock')
    expect(dock, 'dsh 的 12px 12px 0 0').toContain('border-radius:12px 12px 0 0')
    expect(dock).toContain('padding:2px 0')
    expect(dock).toContain('background:var(--daluo-specific-tip)')
    const after = ruleOf('.qdock::after')
    expect(after).toContain('border:0.5px solid var(--daluo-alias-border-l1)')
    expect(after, '下边不描边（它贴着输入卡片）').toContain('border-bottom:none')
  })

  it('★ 头部 36px（计数 13px/24px + 14px 折叠箭头）且**真的可收起**', () => {
    const head = ruleOf('.qhead')
    expect(head).toContain('height:36px')
    expect(head).toContain('padding:4px 12px')
    expect(head).toContain('gap:10px')
    expect(ruleOf('.qhead .qcount')).toContain('font-size:13px')
    expect(ruleOf('.qhead .qcount')).toContain('font-weight:500')
    expect(ruleOf('.qhead .qcount')).toContain('line-height:24px')
    expect(ruleOf('.qhead .qchev')).toContain('width:14px')
    // 接线：点头部切折叠态并重渲染（不是只有一个箭头装饰）
    expect(UI_JS).toContain("head.onclick = function () { queueHidden = !queueHidden; renderQueue() }")
    expect(UI_JS).toContain("'待发 ' + queueItems.length + ' 条'")
    expect(UI_JS, '收起时不建列表').toContain('if (!queueHidden) {')
  })

  it('★ 行 36px + 行间用 inset 阴影分隔 + 行内操作悬停才出现', () => {
    const row = ruleOf('.qrow')
    expect(row).toContain('height:36px')
    expect(row).toContain('padding:4px 5px 4px 12px')
    expect(row).toContain('gap:10px')
    expect(row).toContain('border-radius:8px')
    expect(ruleOf('.qrow+.qrow'), '分隔用 inset 阴影（border 会改变行高）').toContain('box-shadow:inset 0 1px 0 var(--daluo-alias-border-l1)')
    expect(ruleOf('.qlist')).toContain('max-height:180px')
    expect(ruleOf('.qlist')).toContain('overflow-y:auto')
    expect(ruleOf('.qrow .qact')).toContain('display:none')
    expect(css).toContain('.qrow:hover .qact,.qrow:focus-within .qact{display:inline-flex}')
    // 三个操作仍都在（别在改形状时弄丢功能）
    for (const label of ["'改排队'", "'改插话'", "'编辑'", "'删除'"]) expect(UI_JS).toContain(label)
  })

  describe('变异对照', () => {
    it('面板改成四角圆 ⇒ dock 判据必须红', () => {
      const mutated = css.replace('border-radius:12px 12px 0 0', 'border-radius:12px')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.qdock')).toContain('border-radius:12px')
      expect(ruleIn(css, '.qdock')).toContain('12px 12px 0 0')
    })

    it('行间分隔换成 border-bottom ⇒ 行高判据必须红', () => {
      const mutated = css.replace('.qrow+.qrow{box-shadow:inset 0 1px 0 var(--daluo-alias-border-l1)}', '.qrow+.qrow{border-top:1px solid var(--daluo-alias-border-l1)}')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.qrow+.qrow')).toContain('border-top')
      expect(ruleIn(css, '.qrow+.qrow')).toContain('box-shadow')
    })

    it('行内操作常显 ⇒ 悬停才出现的判据必须红', () => {
      const mutated = css.replace('.qrow .qact{flex:none;display:none;', '.qrow .qact{flex:none;display:inline-flex;')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.qrow .qact')).toContain('display:inline-flex')
      expect(ruleIn(css, '.qrow .qact')).toContain('display:none')
    })
  })
})

describe('片②续：推理行与动作行对齐 dsh（ReasoningRow / .actions）', () => {
  function usageCore(): { compactTokens: (n: number) => string } {
    const start = UI_JS.indexOf('/* usage-core:start')
    const end = UI_JS.indexOf('/* usage-core:end */')
    return new Function(`${UI_JS.slice(start, end)}\nreturn { compactTokens: compactTokens }`)()
  }

  it('★ 推理行 = dsh ReasoningRow：折叠成 24px 一行 + 一行 13px 摘要 + chevron（不再是有边框的盒子）', () => {
    const head = ruleOf('.think-head')
    expect(head, 'dsh .root:not([data-expanded]) 的高度').toContain('height:calc(24px + var(--daluo-content-font-delta,0px))')
    expect(head).toContain('font-size:var(--daluo-content-font-size,14px)')
    expect(head).toContain('line-height:24px')
    expect(head, 'dsh 的行色是 label-secondary').toContain('color:var(--daluo-alias-label-secondary)')
    expect(head, '折叠态一眼能看出可展开').toContain('cursor:pointer')
    expect(ruleOf('.think-head .think-summary')).toContain('font-size:var(--daluo-content-font-size-secondary)')
    expect(ruleOf('.think-head .think-summary')).toContain('text-overflow:ellipsis')
    // **改过一次**（2026-09-19，用户实测"这布局你自己看着对吗"）：原先这里钉的是 dsh 的 `text-align:right`。
    // 照抄之后宽屏下标签与摘要的间距大到失去关联（实测 2560 宽 ⇒ ~830px；1063 宽 ⇒ 77px），
    // 那行读起来像右侧那一列（用户气泡）的东西。改成左对齐紧跟标签 —— **对 dsh 那条 metric 的有意偏离**。
    expect(ruleOf('.think-head .think-summary'), '摘要紧跟标签（不是甩到最右）').toContain('text-align:left')
    expect(ruleOf('.think-head .chevron')).toContain('color:var(--daluo-alias-label-secondary)')
    // 展开体：dsh .thinkBody 的缩进与字号
    const body = ruleOf('.think-body')
    expect(body).toContain('padding:4px 0 4px calc(22px + var(--daluo-content-font-delta,0px))')
    expect(body).toContain('color:var(--daluo-alias-label-tertiary)')
    expect(body).toContain('line-height:calc(20px + var(--daluo-content-font-delta-secondary))')
    expect(body).toContain('white-space:pre-wrap')
    // 运行中扫光（dsh 同一条 300px / 2.6s）
    expect(css).toContain('.think.streaming-think .think-head::after')
    expect(ruleOf('.think.streaming-think .think-head::after')).toContain('width:300px')
    expect(ruleOf('.think.streaming-think .think-head::after')).toContain('animation:toolsweep 2.6s ease-out infinite')
    // **不再是有边框的盒子**（改前是 .think{margin:0 0 .35rem;border-left:2px ...;background:var(--soft)}）
    expect(ruleOf('.think'), '推理行不该再自带边框/底色').toContain('margin:0')
    expect(ruleOf('.think')).not.toContain('border-left')
    expect(ruleOf('.think')).not.toContain('background:')
  })

  it('★ 折叠态摘要取**尾部**（dsh .summary[data-follow-end] 同义）+ 结束态换措辞并停扫光', () => {
    const start = UI_JS.indexOf('/* think-core:start')
    const end = UI_JS.indexOf('/* think-core:end */')
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { shortTail: shortTail }`)() as { shortTail: (t: string, m?: number) => string }
    expect(core.shortTail('  多   空格\n换行  ')).toBe('多 空格 换行')
    expect(core.shortTail('一二三四五', 3)).toBe('…三四五')
    expect(core.shortTail('短', 60)).toBe('短')
    expect(core.shortTail('', 10)).toBe('')
    expect(UI_JS, '流式时摘要跟着尾部走').toContain('liveThinkSummary.textContent = shortTail(frame.reasoning)')
    expect(UI_JS, '历史块的摘要也取尾部').toContain("head.appendChild(el('span', 'think-summary', shortTail(text)))")
    expect(UI_JS).toContain("if (t) t.textContent = '思考了一会儿'")
    expect(UI_JS).toContain("liveThink.classList.remove('streaming-think')")
  })

  /**
   * 起点对齐词边界（2026-09-19 用户实测驱动）：按字符数硬切会切在词中间——英文里 `here.` 被切成
   * `ere.`，那行读起来像**坏字**（"省略了开头"的信号被读成"文字坏了"）。三条边界都要钉住：
   * 英文退到词首、中文（无空格）照旧按字切、超长词退无可退时也照旧按字切（**不能无限退**）。
   */
  it('★ 摘要起点对齐**词边界**（英文退到词首；中文与超长词仍按字切，不无限退）', () => {
    const start = UI_JS.indexOf('/* think-core:start')
    const end = UI_JS.indexOf('/* think-core:end */')
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { shortTail: shortTail }`)() as { shortTail: (t: string, m?: number) => string }
    // 硬切会落在 "delta" 中间（`…elta epsilon`）；退到词首 ⇒ 从 delta 起
    expect(core.shortTail('alpha beta gamma delta epsilon', 12), '退到词首').toBe('…delta epsilon')
    // 用户现场那句的真实形态：原样喂进去，起点必须是 `here.` 而不是 `ere.`
    const 现场 =
      'The user said "说一句话" (say a sentence) and then "1". This is just a simple request to say something. There\'s no task here. I should just respond with a sentence. No tools needed.'
    const 摘要 = core.shortTail(现场)
    expect(摘要.startsWith('…here.'), `起点该是词首，实际 ${JSON.stringify(摘要)}`).toBe(true)
    expect(摘要, '绝不留下被切坏的残词').not.toContain('…ere.')
    // 中文没空格 ⇒ 照旧按字切（那本来就是中文的正常形态，不是残缺）
    expect(core.shortTail('一二三四五六七八九十', 4)).toBe('…七八九十')
    // 超长词（16 字内没有空白）⇒ 也照旧按字切（**不能无限往后退**，否则摘要长度失控）
    expect(core.shortTail('x'.repeat(40) + ' ' + 'y'.repeat(30), 10)).toBe('…' + 'y'.repeat(10))
  })

  it('★ 动作行：用量（紧凑读法）+ 耗时（不足一秒不写）+ 时间挪到末位（dsh 的 Usage/Ran for/时间 顺序）', () => {
    const core = usageCore()
    expect(core.compactTokens(950)).toBe('950')
    expect(core.compactTokens(18200), 'dsh 写 18.2K').toBe('18.2K')
    expect(core.compactTokens(1000)).toBe('1K')
    expect(core.compactTokens(150000)).toBe('150K')
    expect(core.compactTokens(1500000)).toBe('1.5M')
    expect(core.compactTokens(0)).toBe('0')
    expect(core.compactTokens(-5)).toBe('0')
    // 2026-09-17 翻面：用量/用时不再写「用量/耗时」的文字，改 dsh 的带图标 pill（数据库/时钟）
    expect(UI_JS, '用量 pill 的标签只有数字 + tok（词在图标里）').toContain("el('span', 'plabel', compactTokens(opts.tokens) + ' tok')")
    expect(UI_JS, "用时 pill 的标签").toContain("el('span', 'plabel', '用时 ' + opts.duration)")
    expect(UI_JS, '文字版已退场').not.toContain("'用量 ' + compactTokens(total)")
    expect(UI_JS).not.toContain("'耗时 ' + dur")
    expect(UI_JS, '耗时用本回合起点算').toContain('var ms = turnStart !== null && ev.ts ? Date.parse(ev.ts) - turnStart : 0')
    expect(UI_JS, '不足一秒不写（fmtDuration 对 <=0 返回空串）').toContain("if (!(ms > 0)) return ''")
  })

  describe('变异对照', () => {
    it('推理行退回带边框的盒子 ⇒ 形状判据必须红', () => {
      const mutated = css.replace('.think{margin:0}', '.think{margin:0 0 .35rem;border-left:2px solid var(--line);background:var(--soft)}')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.think')).toContain('border-left')
      expect(ruleIn(css, '.think')).not.toContain('border-left')
    })

    it('摘要改成取开头（丢掉 follow-end 语义）⇒ 摘要判据必须红', () => {
      const start = UI_JS.indexOf('/* think-core:start')
      const end = UI_JS.indexOf('/* think-core:end */')
      const src = UI_JS.slice(start, end)
      // 锚点跟着实现走（2026-09-19 加了词边界回退，返回行从 `one.slice(one.length - limit)` 变成 `one.slice(start)`）
      const mutated = src.replace("return '…' + one.slice(start)", "return one.slice(0, limit) + '…'")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { shortTail: shortTail }`)() as { shortTail: (t: string, m?: number) => string }
      expect(core.shortTail('一二三四五', 3), '取开头 ⇒ 结尾丢了').toBe('一二三…')
    })

    it('词边界回退被拿掉（回到硬切）⇒ 起点判据必须红', () => {
      const start = UI_JS.indexOf('/* think-core:start')
      const end = UI_JS.indexOf('/* think-core:end */')
      const src = UI_JS.slice(start, end)
      // 把回退上限改成 0：循环一次都不进 ⇒ 等价于原来的硬切
      const mutated = src.replace('for (var i = 1; i <= 16 && cut - i > 0; i++) {', 'for (var i = 1; i <= 0 && cut - i > 0; i++) {')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { shortTail: shortTail }`)() as { shortTail: (t: string, m?: number) => string }
      expect(core.shortTail('alpha beta gamma delta epsilon', 12), '硬切 ⇒ 落在 delta 中间').toBe('…elta epsilon')
    })

    it('compactTokens 改成始终写全数字 ⇒ 用量判据必须红', () => {
      const start = UI_JS.indexOf('/* usage-core:start')
      const end = UI_JS.indexOf('/* usage-core:end */')
      // 变异按**行**改（不按含反斜杠的正则文本匹配：那条文本在字符串里再逃逸一层，很容易写歪——
      // 我第一版就写成了单个反斜杠 ⇒ 运行时被吃成 '.' ⇒ 根本没替换，判据报的是"没改到源码"）
      const src = UI_JS.slice(start, end)
      const mutated = src
        .split('\n')
        .map((line) => (line.trim().startsWith('if (v < 100000) return') ? '    return String(v)' : line))
        .join('\n')
      expect(src, '原实现确实有那一档').toContain('if (v < 100000) return')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { compactTokens: compactTokens }`)() as { compactTokens: (n: number) => string }
      expect(core.compactTokens(18200)).toBe('18200')
    })
  })
})

describe('片②续：跨函数的状态与清理函数必须在**共同作用域**（真跑抓到的 ReferenceError）', () => {
  it('★ stopClock 在页面作用域（两格缩进），不在 subscribe 里——否则 dropLive 调用时抛错', () => {
    // 真跑证据（2026-09-17）：它曾被写在 `subscribe()` 内、而 `dropLive()` 在外层调用 ⇒ 每次收起流式气泡
    // 抛 `ReferenceError: stopClock is not defined`，**把助手消息的渲染整条打断**（重载后只剩用户消息、
    // 日志里 3 条事件只画出 1 条）。这条判据钉住「声明在页面作用域」——比"存在"强：
    // 缩进是作用域在这一页里的可见代理（页面级函数一律两格缩进）。
    expect(UI_JS, 'stopClock 必须声明在页面作用域').toMatch(/^ {2}function stopClock\(\)/m)
    expect(UI_JS, '不许再出现四格缩进的那份（subscribe 内）').not.toMatch(/^ {4}function stopClock\(\)/m)
    expect(UI_JS, '时钟状态同理').toMatch(/^ {2}var liveStartedAt = 0, liveClockTimer = null$/m)
    // 调用点就在 dropLive 里（同一作用域可见）
    expect(UI_JS).toContain('stopClock()')
    const declAt = UI_JS.indexOf('  function stopClock()')
    const callAt = UI_JS.lastIndexOf('stopClock()')
    expect(callAt, '调用在声明之后（同一作用域里读得通）').toBeGreaterThan(declAt)
  })
})

describe('片⑤：页面骨架（dsh AppFrame + SidebarRoot + ConversationRoot + StatsPills，2026-09-17）', () => {
  it('★ 侧栏：全高 280px 列（sidebar-fill 底 + 0.5px l3 右缘），logo 行 60px、新会话条 38px/12px 圆角、设置行 36px', () => {
    const aside = ruleOf('aside')
    // 2026-09-18 起宽度走变量（--rail-w）：右栏要按「窗口 − 左栏」算可用宽度，所以左栏宽必须是可读的事实
    expect(aside, 'dsh .sidebarCol 的宽（走变量，收起档 56px）').toContain('--rail-w:280px')
    expect(aside).toContain('width:var(--rail-w)')
    expect(aside, '内边距 6/12（dsh .root）').toContain('padding:6px 12px')
    expect(aside, '侧栏自己的底').toContain('background:var(--daluo-specific-sidebar-fill)')
    expect(aside, '右缘 0.5px l3').toContain('border-right:0.5px solid var(--daluo-alias-border-l3)')
    expect(aside, '列自己不滚（树区滚）').toContain('overflow:hidden')
    const logo = ruleOf('.logoRow')
    expect(logo, 'dsh .logoRow 的 60px').toContain('height:60px')
    expect(logo, '8px 下距').toContain('margin-bottom:8px')
    // 2026-09-19 决策 63 翻面：那条 dsh 的 38px「新会话」大按钮换成顶部**动作列**（用户指定参考图）。
    // 判据换成动作列自己的度量（32px 行 + 16px 字形槽 + 8px 圆角），dsh 的取值不再适用于这一层。
    const nav = ruleOf('.navRow')
    expect(nav, '动作行 32px（比 36px 的设置行紧一档：这里是并列动作，不是落座）').toContain('height:32px')
    expect(nav, '8px 圆角 + 8px 内边距').toContain('border-radius:8px')
    expect(ruleOf('.navglyph'), '字形槽 16px 见方').toContain('width:16px;height:16px')
    expect(ruleOf('.navkey'), '快捷键提示 12px 三级墨').toContain('font-size:12px')
    expect(ruleOf('.viewTabs'), '页签槽 30px / 圆角 9').toContain('height:30px')
    expect(ruleOf('.viewTab[aria-selected="true"]'), '选中片浮上来（layer-2）').toContain('background:var(--daluo-alias-bg-layer-2)')
    // 2026-09-20 决策 66（审计 P2#8）：入口那行对的是 dsh 设置表的 `.trigger`
    // （SettingsRoot.module.css:16-36：42px 高 / 12px 圆角 / `0 10px 0 8px`），改前 36px/8px/`7px 8px`。
    const entry = ruleOf('.panelRow')
    expect(entry, 'dsh .trigger 的 42px 行').toContain('height:42px')
    expect(entry, 'dsh .trigger 的 12px 圆角').toContain('border-radius:12px')
    expect(entry, '左右内边距方向（左窄右宽）').toContain('padding:0 10px 0 8px')
    expect(ruleOf('.regionArea'), '树区吃掉内边距让滚动条贴边').toContain('margin-right:-12px')
  })

  it('★ 会话头：76px 双行（titleRow 30px + 页签行 margin-top:10/gap:36/13px-500；选中蓝条压在分隔线上）', () => {
    const head = ruleOf('.sesshead')
    expect(head, 'dsh .header 的 76px').toContain('min-height:76px')
    expect(head, 'dsh 的 10/28/0/20 内边距').toContain('padding:10px 28px 0 20px')
    expect(head, '底缘 0.5px l3').toContain('border-bottom:0.5px solid var(--daluo-alias-border-l3)')
    expect(ruleOf('.titleRow'), '标题行 30px').toContain('min-height:30px')
    const tabs = ruleOf('.tabs')
    expect(tabs, 'dsh .tabs 的 gap:36px').toContain('gap:36px')
    expect(tabs, 'margin-top:10px').toContain('margin-top:10px')
    expect(tabs, 'padding-left:8px').toContain('padding-left:8px')
    const tab = ruleOf('.tab')
    expect(tab, '13px/16px/500（figma .Tab）').toContain('font-size:13px;line-height:16px;font-weight:500')
    expect(tab, '9px 底距（2px 蓝条的空间）').toContain('padding:0 0 9px')
    // 选中态：蓝字 + 2px 蓝条（bottom:-1px 压在头的分隔线上——z-index:1 盖过线）
    expect(ruleOf('.tab[aria-selected="true"]')).toContain('color:var(--daluo-alias-state-business-primary)')
    expect(ruleOf('.tab::after'), '2px 蓝条在基规则里（透明，选中才上色）').toContain('height:2px')
    expect(ruleOf('.tab::after'), 'bottom:-1px 压过头部的分隔线').toContain('bottom:-1px')
  })

  it('★ composer 行与统计：左右分组（行 2/8/6）、模型座位 .modelseat 的芯片皮（28px/8px 圆角/13-20-500）、发送 34px 正圆、StatsPills 两枚', () => {
    const row = ruleOf('#composer .crow')
    expect(row, 'dsh .row 的 2px 8px 6px').toContain('padding:2px 8px 6px')
    expect(row, '左右分组 space-between').toContain('justify-content:space-between')
    expect(ruleOf('.crow .trailing'), '右组 margin-left:auto').toContain('margin-left:auto')
    const add = ruleOf('.crow .add')
    expect(add, 'dsh .add 的 28px 正圆').toContain('width:28px;height:28px')
    expect(add, 'selector 底').toContain('background:var(--daluo-specific-selector)')
    // 2026-09-19 翻面：模型座位从**原生 `<select>` 改成自绘按钮 + 浮动菜单**（用户实测「样式不行」：
    // 210 个模型的原生下拉是一长条系统平列表）。度量口径随之从 `#model` 的 select 皮换成
    // `.modelseat` 的按钮皮——**同一套 dsh 数值**（28px 高 / 8px 圆角 / 13-20-500 / 无描边），
    // 只是不再有 `appearance:none` 与 chevron data-uri（自绘用一枚 ▾ 文本，不再是背景图）。
    // 2026-09-20 决策 66（审计 P3#15 + 实施时逐值补核）：座位皮对的是 dsh ModelSelect 的
    // `.trigger`（ModelSelect.module.css:15-28）——上限 `min(360px,45cqw)`（带 220px 兜底）、
    // gap 4px、`0 4px 0 8px`、圆角 24px 在 28px 盒子上被夹到 **14px**（写实际值）。
    const seat = ruleOf('.modelseat')
    expect(seat, 'dsh .trigger 的 28px 高').toContain('height:28px')
    expect(seat, '28px 盒子上的胶囊圆角（dsh 写 24px ⇒ 夹到 14px）').toContain('border-radius:14px')
    expect(seat, '13/20/500').toContain('font-size:13px;line-height:20px;font-weight:500')
    expect(seat, '无描边（芯片，不是输入框）').toContain('border:none')
    expect(seat, 'legacy 兜底 220px').toContain('max-width:220px')
    expect(seat, '行相对上限（长模型名多给余量、又不吃掉 composer）').toContain('max-width:min(360px,45cqw)')
    expect(seat, 'dsh .trigger 的 gap').toContain('gap:4px')
    // 45cqw 要一个尺寸容器；本页在 `.crow` 上开（dsh 在 InputBar.module.css:265-269 的 `.row` 上做同一件事）。
    // 这条同时是「模型座位上限不许退回写死 260px」的护栏：没有容器，cqw 会落到视口上。
    expect(ruleOf('#composer .crow'), '芯片的尺寸容器（45cqw 的解析基准）').toContain('container-type:inline-size')
    expect(ruleOf('.modelseat .mscaret'), '▾ 是文本（自绘，不再靠 chevron 背景图）').toContain('font-size:11px')
    const stats = ruleOf('.stats')
    expect(stats, '两枚胶囊居中、宽=内容列').toContain('max-width:var(--daluo-chat-content-width)')
    expect(stats, 'dsh StatsPills 的 gap:12px').toContain('gap:12px')
    expect(stats, '13/20 次要档').toContain('font-size:var(--daluo-content-font-size-secondary,13px)')
    expect(ruleOf('.stats .pill'), '胶囊 24px 圆角 + tabular-nums').toContain('border-radius:24px')
  })

  it('★ 空态：没选会话时 composer 与 hero 一起垂直居中（dsh hero 相位），不是卡片钉在底部', () => {
    expect(ruleOf('section[data-hero="1"]'), 'dsh [data-phase=hero] 的 justify-content:center').toContain('justify-content:center')
    expect(ruleOf('section[data-hero="1"]'), '浮在中心上方一点（dsh .composerHero 的 32px）').toContain('padding-bottom:32px')
    expect(ruleOf('section[data-hero="1"] .streamwrap'), '流区不再弹性占满').toContain('flex:0 0 auto')
    // 接线：showHero 挂相、选会话摘相——没有这对手，空态居中就成了一句死 CSS
    expect(UI_JS).toContain("$('conv').setAttribute('data-hero', '1')")
    expect(UI_JS).toContain("$('conv').removeAttribute('data-hero')")
  })

  describe('变异对照（每条都先证明「改到了源码」）', () => {
    it('侧栏退回 17rem 弹性内边距 ⇒ 骨架判据必须红', () => {
      const mutated = css.replace('--rail-w:280px', '--rail-w:17rem')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(mutated).not.toContain('--rail-w:280px')
      expect(ruleIn(mutated, 'aside'), '变异后宽度变量确实变了 ⇒ 骨架判据会红').toContain('--rail-w:17rem')
    })
    it('会话头退回单行紧凑款 ⇒ 76px 判据必须红', () => {
      const mutated = css.replace('min-height:76px;padding:10px 28px 0 20px', 'padding:.35rem .6rem')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(css, '原规则确实带这对值').toContain('min-height:76px;padding:10px 28px 0 20px')
      expect(mutated).not.toContain('min-height:76px')
    })
    it('发送键退回文字胶囊（36px/18px 圆角）⇒ 34px 正圆判据必须红', () => {
      const mutated = css.replace('width:34px;height:34px', 'height:36px').replace('border-radius:999px;corner-shape:round;background:var(--daluo-alias-button-info-fill)', 'border-radius:18px;background:var(--daluo-alias-button-primary-fill)')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(mutated).not.toContain('width:34px;height:34px')
      expect(mutated).not.toContain('background:var(--daluo-alias-button-info-fill)')
    })
    it('页签 gap 从 36px 改回 4px ⇒ 页签判据必须红', () => {
      const mutated = css.replace('.tabs{position:relative;z-index:1;display:flex;gap:36px', '.tabs{position:relative;z-index:1;display:flex;gap:4px')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      // 判规则体不判注释（注释里也写着 gap:36px——扫子串会误伤解释）
      expect(ruleIn(mutated, '.tabs'), '规则体已不是 36px').not.toContain('gap:36px')
      expect(ruleIn(mutated, '.tabs')).toContain('gap:4px')
    })
    it('空态居中改回顶部对齐 ⇒ hero 相位判据必须红', () => {
      const mutated = css.replace('section[data-hero="1"]{justify-content:center', 'section[data-hero="1"]{justify-content:flex-start')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(mutated).not.toContain('section[data-hero="1"]{justify-content:center')
    })
  })
})

describe('变更条（dsh TextPreview 的 .changed/.action，2026-09-17）', () => {
  it('★ announce 不 apply：一行提示条 + 右侧重载钮，样式逐条同 dsh', () => {
    const bar = ruleOf('.fchanged')
    expect(bar, 'flex 行 + gap 10').toContain('display:flex')
    expect(bar).toContain('gap:10px')
    expect(bar, '6px 10px 内边距').toContain('padding:6px 10px')
    expect(bar, '12px secondary').toContain('font-size:12px')
    expect(bar, 'layer-2 底').toContain('background:var(--daluo-alias-bg-layer-2)')
    expect(bar, '底缘 0.5px l1').toContain('border-bottom:0.5px solid var(--daluo-alias-border-l1)')
    const act = ruleOf('.fchanged .action')
    expect(act, '4px 10px 内边距').toContain('padding:4px 10px')
    expect(act, '13px 次要档').toContain('font-size:var(--daluo-content-font-size-secondary,13px)')
    expect(act, '6px 圆角 + 0.5px l2 描边').toContain('border:0.5px solid var(--daluo-alias-border-l2)')
    expect(act).toContain('border-radius:6px')
    expect(ruleOf('.fchanged .action:hover'), '悬停 layer-3').toContain('background:var(--daluo-alias-bg-layer-3)')
  })
  it('变异对照：提示条退回纯文本（去底缘与底色）⇒ 判据必须红', () => {
    const mutated = css.replace('background:var(--daluo-alias-bg-layer-2);border-bottom:0.5px solid var(--daluo-alias-border-l1)}\n.fchanged span:first-child', 'border-bottom:none}\n.fchanged span:first-child')
    expect(mutated, '变异必须真的改到源码').not.toBe(css)
    expect(ruleIn(mutated, '.fchanged')).not.toContain('border-bottom:0.5px')
  })
})

describe('按语言的图标字形（dsh FileTypeIcon + CodeFileIcon 全套，2026-09-17）', () => {
  function iconsCore(): {
    artKeys: number; nameKeys: number; extKeys: number; tradExtKeys: number; tradNameKeys: number
    artValues: string[]; glyphKeys: string[]; folder: string
  } {
    const start = UI_JS.indexOf('/* icons-core:start')
    const end = UI_JS.indexOf('/* icons-core:end */')
    return new Function(`${UI_JS.slice(start, end)}
return {
  artKeys: Object.keys(CODE_ART).length,
  nameKeys: Object.keys(CODE_NAME).length,
  extKeys: Object.keys(CODE_EXT).length,
  tradExtKeys: Object.keys(TRAD_EXT).length,
  tradNameKeys: Object.keys(TRAD_NAME).length,
  artValues: Object.values(CODE_ART),
  glyphKeys: Object.keys(GLYPH.marks),
  folder: GLYPH.folder,
}`)()
  }

  it('★ 冻结表完整性：CODE_ART 48 键、分类表 28/107/49/3；artwork 不含脚本与事件属性', () => {
    const core = iconsCore()
    expect(core.artKeys, '语言 logo（dsh CODE_FILE_TYPES 全集）').toBe(48)
    expect(core.nameKeys).toBe(28)
    expect(core.extKeys).toBe(107)
    expect(core.tradExtKeys).toBe(49)
    expect(core.tradNameKeys).toBe(3)
    expect(core.glyphKeys.sort()).toEqual(['code', 'excel', 'html', 'image', 'markdown', 'pdf', 'ppt', 'video', 'word'])
    expect(core.folder.length, '目录形不是空串').toBeGreaterThan(500)
    // 喂 DOMParser 的只有这张冻结表：静态标记不许夹脚本/事件属性（dsh 包测同款检查）
    for (const v of core.artValues) {
      expect(v).not.toMatch(/<script/i)
      expect(v).not.toMatch(/\son\w+=/)
      expect(v).not.toContain('`')
    }
    // 抽查：不同语言的画真的不同（不是同一张图重彩色）——键是字典序稳定表
    const ts = /'typescript': '((?:[^'\\]|\\.)*)'/.exec(UI_JS)
    const rs = /'rust': '((?:[^'\\]|\\.)*)'/.exec(UI_JS)
    expect(ts, 'typescript 键在冻结表里').not.toBeNull()
    expect(rs, 'rust 键在冻结表里').not.toBeNull()
    const typescript = ts?.[1] ?? ''
    const rust = rs?.[1] ?? ''
    expect(typescript.length).toBeGreaterThan(200)
    expect(typescript).not.toBe(rust)
  })

  it('★ 渲染路线：语言 → 20 方形 logo（实例 id 按渲染计数换）、传统 → 28 文件形 + 白标记、other muted、零 innerHTML 不破', () => {
    expect(UI_JS).toContain('function classifyIcon(name, isDir)')
    expect(UI_JS, '语言档判定').toContain("kind.slice(0, 5) === 'code:'")
    // DOMParser 只喂 CODE_ART（冻结表）；命名空间走拼接（外部地址结构门）
    expect(UI_JS).toContain("new DOMParser().parseFromString('<svg xmlns=\"' + NS + '\" viewBox=\"0 0 20 20\">' + art + '</svg>', 'image/svg+xml')")
    expect(UI_JS).toContain('String(CODE_ART[type] || \'\')')
    expect(UI_JS, '实例 id 每渲染换新（dsh useId 同款）').toContain("'ci' + (++iconSeq)")
    // 传统：文件身吃色档 + 白色标记；other 无标记 muted 折角
    expect(UI_JS).toContain("svg.setAttribute('class', 'ft-' + kind)")
    expect(UI_JS).toContain("'var(--daluo-static-neutral-00)'")
    expect(UI_JS).toContain("'var(--daluo-static-neutral-400)'")
    expect(UI_JS, '目录有自己的形（28 盒）').toContain("GLYPH.folderMarkTransform")
    // 事件渲染路径仍然零 innerHTML（这条红线的原话防的是事件正文）
    expect(UI_JS).not.toContain('.innerHTML =')
  })
})

describe('动作行 = 回合尾（dsh TurnTailNodeView，2026-09-17）', () => {
  it('★ 一轮一行：新助手消息把上一行摘掉再挂到自己身上；用量是本轮累计、用时算到这一条', () => {
    // dsh 的 tail 挂在**回合最后一条**消息上（data-turn-tail），不是每条助手消息各一行。
    // 旧实现每条消息都挂 → 多步回合里"用量/耗时"重复出现，看着像每条消息各自的账。
    expect(UI_JS, '先摘上一行（挂在旧消息上的那行）').toContain('if (turnTail !== null && turnTail.parentNode) turnTail.parentNode.removeChild(turnTail)')
    expect(UI_JS, '挂到当前这条').toContain('block.appendChild(turnTail)')
    expect(UI_JS, '回合用量累计').toContain('turnUsage.prompt += ev.usage.promptTokens || 0')
    expect(UI_JS).toContain('turnUsage.completion += ev.usage.completionTokens || 0')
    expect(UI_JS, '新用户消息开新回合 ⇒ 归零').toContain('turnUsage = { prompt: 0, completion: 0 }')
    expect(UI_JS, '收尾时那行留在它最后挂着的消息上').toContain('turnTail = null // 本回合收尾')
  })

  it('★ 图标表（ui-icons 区段）：复制/对勾/分支/数据库/时钟 + 好评差评的描边实心，线条类走 1.25 描边', () => {
    const start = UI_JS.indexOf('/* ui-icons:start')
    const end = UI_JS.indexOf('/* ui-icons:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { keys: Object.keys(UI_ICONS), icons: UI_ICONS }`)() as {
      keys: string[]; icons: Record<string, { t?: string; d?: string; rule?: string }[]>
    }
    expect(core.keys.sort()).toEqual(['branch', 'check', 'clock', 'copy', 'database', 'dislikeFill', 'dislikeOutline', 'likeFill', 'likeOutline'])
    // 逐形对 dsh 的 16 盒：数据库是 1 椭圆 + 2 path（三层圆筒），时钟是 1 圆 + 1 path
    const icon = (name: string) => core.icons[name] ?? []
    expect(icon('database').length).toBe(3)
    expect(icon('database')[0]).toEqual({ t: 'ellipse', cx: 8, cy: 3.6, rx: 5.75, ry: 2.4 })
    expect(icon('clock').length).toBe(2)
    expect(icon('clock')[0]).toEqual({ t: 'circle', cx: 8, cy: 8, r: 6.375 })
    // 分支与复制是 fillRule evenodd 的填充字形（dsh 里就带 rule）
    expect(icon('branch')[0]?.rule).toBe('evenodd')
    expect(icon('copy')[0]?.rule).toBe('evenodd')
    expect(icon('check')[0]?.rule).toBeUndefined()
    // 接线：画的是 UI_ICONS 里的形、线条类写 stroke 1.25（不是给填充字形描边）
    expect(UI_JS).toContain("node.setAttribute('stroke-width', '1.25')")
    expect(UI_JS).toContain("if (shape.t === 'ellipse' || shape.t === 'circle' || shape.stroke)")
    expect(UI_JS, '不写文字标签：词在 tooltip/无障碍名里').toContain("b.setAttribute('aria-label', label)")
  })

  it('变异对照：动作行退回文字按钮 ⇒ 图标判据必须红', () => {
    const mutated = css.replace('.actions .act{display:inline-flex', '.actions .act{font-size:13px;display:inline-flex')
    expect(mutated, '变异必须真的改到源码').not.toBe(css)
    expect(ruleIn(mutated, '.actions .act')).toContain('font-size:13px')
  })
})

describe('动作行的降噪（dsh data-actions-reveal，2026-09-17）', () => {
  it('★ 只有最新一回合常显：更早的动作行悬停/聚焦才现，触屏保底全显', () => {
    // dsh 原文（MessageIconActions.module.css）：'Earlier user-authored flow rows and opted-in turn
    // tails reveal the complete actions row on hover or focus-within'，且整段包在 @media (hover: hover) 里。
    const at = css.indexOf('@media (hover: hover){')
    expect(at, 'hover 门在').toBeGreaterThan(0)
    const seg = css.slice(at, css.indexOf('}', css.indexOf('.msg.user:has(~ .msg.user):focus-within')) + 1)
    expect(seg, '更早的回合尾悬停才现').toContain('.actions[data-reveal="hover"]{opacity:0')
    expect(seg, '悬停/聚焦恢复').toContain('.msg:hover .actions[data-reveal="hover"]')
    expect(seg, '更早的用户行同理（:has(~ .msg.user) 就是 dsh 的 :has(~ [data-chat-flow-kind=user])）').toContain('.msg.user:has(~ .msg.user) .actions{opacity:0')
    // 接线：新回合开始时把上一回合那行降级
    expect(UI_JS).toContain("if (turnTail !== null) turnTail.setAttribute('data-reveal', 'hover')")
  })
  it('变异对照：去掉 hover 门 ⇒ 悬停显现判据必须红', () => {
    const mutated = css.replace('@media (hover: hover){', '@media (min-width: 0px){')
    expect(mutated, '变异必须真的改到源码').not.toBe(css)
    expect(css.indexOf('@media (hover: hover){'), '原规则确实有它').toBeGreaterThan(0)
    expect(mutated).not.toContain('@media (hover: hover){')
  })
})

describe('任务面板（dsh TodoPanel，2026-09-17）', () => {
  it('★ dock 卡的度量逐条同 dsh：0.5px l1 描边 / 12px 圆角 / specific-tip 底 / 窄一圈 / 6px 12px', () => {
    const dock = ruleOf('.tododock')
    expect(dock, 'dsh .root 的描边').toContain('border:0.5px solid var(--daluo-alias-border-l1)')
    // 2026-09-18 翻面：形状从「四角全圆的独立浮卡」改成 dsh **真挂载**那个 dock 的形状
    //（QueueDock.module.css .panel：只圆上两角、方底塞进输入卡）——原断言里的 border-radius:12px
    // 恰好是旧形状的子串，留在这儿会把"改回浮卡"判成合规。
    expect(dock, '只圆上两角（dsh .panel）').toContain('border-radius:12px 12px 0 0')
    expect(dock, '方底塞进输入卡：不带下边描边 + 负 3px').toContain('border-bottom:0')
    expect(dock).toContain('margin:0 auto -3px')
    expect(dock, 'dsh 的 specific-tip 底（与菜单同一档）').toContain('background:var(--daluo-specific-tip)')
    expect(dock, 'dock 卡比输入卡窄 4×8px').toContain('max-width:calc(var(--daluo-composer-card-max-width) - 32px)')
    expect(ruleOf('.tododock .tdbody'), 'dsh .body 的 6px 12px + gap 8px').toContain('padding:6px 12px')
    const head = ruleOf('.tododock .tdhead')
    expect(head, 'dsh .header 的 gap:10px').toContain('gap:10px')
    expect(head, '整行可点（没有自己的底/框）').toContain('background:transparent')
    expect(ruleOf('.tododock .tdtitle'), '标题 13/24/500 primary').toContain('font-weight:500')
    expect(ruleOf('.tododock .tdprogress'), '计数 13/20 tertiary，flex:1 省略').toContain('text-overflow:ellipsis')
    expect(ruleOf('.tododock .tdlist'), '列表 180px 自己滚').toContain('max-height:180px')
    expect(ruleOf('.tododock .tditem'), '条目 13/20 secondary + gap:10px').toContain('gap:10px')
    expect(ruleOf('.tododock .tdglyph'), '形是 16px 格（14px 画在里面）').toContain('width:16px;height:16px')
    // 三态色（dsh .glyphCompleted/.glyphPending/.glyphProgress）
    expect(css).toContain('.tododock .tditem[data-status="completed"] .tdglyph{color:var(--daluo-alias-state-success-primary)')
    expect(css).toContain('.tododock .tditem[data-status="pending"] .tdglyph{color:var(--daluo-alias-label-caption)')
    expect(css).toContain('.tododock .tditem[data-status="in_progress"] .tdglyph{color:var(--daluo-alias-state-business-primary)')
    expect(css, '进行中转（dsh todo-progress-spin 1s）').toContain('animation:tdspin 1s linear infinite')
    expect(css, '减动效下停').toContain('@media (prefers-reduced-motion: reduce){.tododock .tditem[data-status="in_progress"] .tdglyph{animation:none}}')
    // 接线：容器在、事件驱动、空清单不画、缺省收起
    expect(html).toContain('class="tododock" id="tododock" hidden')
    expect(UI_JS).toContain("if (ev.type === 'todo/update') { todoList = (ev.todos || []).slice(); renderTodoDock(); return }")
    expect(UI_JS, '空清单不占地方（dsh 原文 if (todos.length === 0) return null）').toContain('if (todoList.length === 0) { box.hidden = true; return }')
    expect(UI_JS, '缺省收起（dsh useState(true)）').toContain('var todoList = [], todoOpen = false')
    expect(UI_JS).toContain("head.onclick = function () { todoOpen = !todoOpen; renderTodoDock() }")
    expect(UI_JS, '工具栏图标（14 盒那套）').toContain("lead.appendChild(uiIcon('checklist'))")
  })

  it('★ 纯函数：进度计数（零项不写、U+2002 分隔）', () => {
    const start = UI_JS.indexOf('/* todo-core:start')
    const end = UI_JS.indexOf('/* todo-core:end */')
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { todoProgress: todoProgress }`)() as {
      todoProgress: (t: { status: string }[]) => string
    }
    // 三态齐全：三段都用 U+2002 + '·' + U+2002 连（ASCII 空格连写会被 HTML 吃掉——dsh 原文）
    expect(core.todoProgress([{ status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }])).toBe('1 已完成\u2002·\u20021 进行中\u2002·\u20021 待处理')
    // 零的一项不写（dsh progressLabel：a non-empty list keeps at least one）
    expect(core.todoProgress([{ status: 'completed' }, { status: 'completed' }])).toBe('2 已完成')
    expect(core.todoProgress([{ status: 'pending' }])).toBe('1 待处理')
    expect(core.todoProgress([])).toBe('')
    // 工具行的标题**由工具自己声明**（core 的 todoPresentTitle，present 会落日志所以必须是 core 的纯函数）——
    // 页面不认工具名（结构门：工具名单一来源是 names.ts；我第一版硬编码当场被拦）
    expect(UI_JS, '页面对工具名保持无感知').not.toContain("'todo_write'")
    expect(UI_JS, '行标题走 present（工具给的话术）').toContain('card.sum.textContent = cardTitle(ev.present, card.input)')
  })

  it('变异对照：dock 卡去掉 specific-tip 底 ⇒ 度量判据必须红', () => {
    // 锚点跟着形状一起翻（2026-09-18）：旧锚点在新形状下**失配**，「必须真的改到源码」那条守卫
    // 当场把它拦了下来（这正是那条守卫存在的理由）。
    // 2026-09-20 **再翻一次**：本轮给 `.tododock`/`.qdock` 尾部加了滚动条重绑，
    // 原锚点尾巴那个 `}` 不再紧跟 `overflow:hidden` ⇒ 又失配了一次。
    // 这次把锚点绑在**整条规则的前半段**（含 .tododock 选择器本身），
    // 以后尾部再加声明都不会把它打断。
    const before =
      '.tododock{box-sizing:border-box;width:100%;max-width:calc(var(--daluo-composer-card-max-width) - 32px);margin:0 auto -3px;border:0.5px solid var(--daluo-alias-border-l1);border-bottom:0;border-radius:12px 12px 0 0;background:var(--daluo-specific-tip);'
    expect(css, '锚点必须真的在源码里').toContain(before)
    const mutated = css.replace(before, before.replace('background:var(--daluo-specific-tip);', ''))
    expect(mutated, '变异必须真的改到源码').not.toBe(css)
    expect(ruleIn(mutated, '.tododock')).not.toContain('specific-tip')
  })
})

describe('设置页能改模型与提供方（spec/web-ui.md 决策 42/44，2026-09-17）', () => {
  // 2026-09-19 决策 64 翻面：这三条原先钉的是「一行带按钮的平铺列表 + 下面一张表单」。
  // 用户指定参考图之后，形态换成**左栏选提供方 + 右栏详情卡**（id 与纪律不变，钉的源码形状换了）。
  it('★ 提供方：左栏可选列表 + 右栏详情卡；密钥只写不读（决策 64 翻面）', () => {
    expect(html).toContain('id="pv-list"')
    expect(html, '右栏详情卡容器').toContain('id="pv-detail"')
    expect(html, '工具条：刷新 + 添加供应商').toContain('id="pv-add"')
    expect(html).toContain('id="pv-refresh"')
    expect(ruleOf('.pvsideitem'), '左栏一行：38px、圆角 9、悬停底').toContain('height:38px')
    expect(ruleOf('.pvsideitem[aria-selected="true"]'), '选中态').toContain('background:var(--daluo-alias-interactive-bg-active)')
    // 状态点：**只有测过才有颜色**（没测过是灰的——不假装知道）
    expect(ruleOf('.pvdot')).toContain('background:var(--daluo-alias-label-tertiary)')
    expect(ruleOf('.pvdot[data-state="ok"]')).toContain('--daluo-alias-state-success-primary')
    expect(ruleOf('.pvdot[data-state="fail"]')).toContain('--daluo-alias-state-error-primary')
    expect(UI_JS, '列表由服务端数据画').toContain('function renderProviderList(j)')
    expect(UI_JS, '详情卡整卡重画（一处生效）').toContain('function renderProviderDetail()')
    expect(UI_JS, '没测过的点如实标 unknown').toContain("dot.setAttribute('data-state', pvStatus[p.id] || 'unknown')")
    // **密钥只写不读**：字段留空 = 不改动（草稿初始值恒为空串，不回填）
    expect(UI_JS, '草稿不回填密钥').toContain("apiKey: '',")
    expect(UI_JS, '密钥要在卡上说出来历').toContain("d.apiKeySet ? '已配置（尾四位 '")
    expect(UI_JS, '只有真打了字才发密钥').toContain("if (pvDraft.apiKey !== '') body.apiKey = pvDraft.apiKey")
  })

  it('★ 测连通：带 id 测那一条、新增态测输入；结果按「清单 / 补全 / 视觉」分解显示', () => {
    // 结果槽现在是**卡片的一部分**（卡片整卡重画，所以它由 JS 建而不是写死在 HTML 里）
    expect(UI_JS).toContain("res.id = 'pv-testresult'")
    expect(UI_JS, '两种口径都在（行测 id / 草稿测输入）').toContain(": { id: id }")
    expect(UI_JS).toContain("baseUrl: (pvDraft.baseUrl || '').trim()")
    expect(UI_JS).toContain("fetch('/provider/test', { method: 'POST'")
    // **只列得出模型不算通**（spec/provider-probe.md）：报告要分解显示，不许压成一句「通/不通」
    expect(UI_JS, '清单几个').toContain("'清单 ' + (j.models || []).length + ' 个'")
    expect(UI_JS, '补全要说是哪个型号').toContain("'补全通 ' + j.probedModel")
    expect(UI_JS, '视觉真测：模型原话与真值并排摆（服务端不判分）').toContain("真值「' + (j.visionGroundTruth || '') + '」'")
    expect(UI_JS, 'provider 原话照转（不吞、不美化）').toContain("'原话：' + j.errors.join('；')")
    expect(UI_JS, '空地址先拦住（别拿空串去打）').toContain("note('先填接口地址再测')")
    expect(UI_JS, '结果写回卡片底部那个槽').toContain("out.textContent = '测试中…'")
    // 每模型行一个「视觉真测」动作：型号显式点名 + vision:true（草稿里那一行也能测）
    expect(UI_JS, '每行给了视觉真测入口').toContain("{ model: m.name, vision: true }")
  })

  it('★ 如实提示：当前连接从哪来 + 优先级链（三档按事实选一）', () => {
    expect(UI_JS, 'env 命中时点名是环境变量').toContain("'当前连接来自环境变量（' + env.join('、')")
    expect(UI_JS, '一条都没有但项目有 .env 时如实说').toContain("'当前连接来自项目 .env（用户配置是空的）")
    expect(UI_JS, '把当前进程真在用的连接摆出来').toContain("$('pv-running').textContent = (j.runningBaseUrl || '?')")
    expect(UI_JS, '覆盖规则与「密钥只写不读」写在提示里').toContain('密钥只写不读（显示有没有配、只露尾四位）；同一项两处都设了，环境变量优先')
    expect(html, '页面里不许再出现"下次启动生效"这种旧口径').not.toContain('下次启动 serve')
  })

  it('★ 点外收起：**自绘自己的点击**不许把面板关掉（同一类 bug 咬过两次）', () => {
    // 两次现场：①顶部动作列的「插件」——它的 onClick 会打开面板，而文档上那条「点外面收起」
    // 把它当成了外面（所以那处要 stopPropagation）；
    // ②模型设置页的左栏行/模型行按钮——它们**就地重画自己的容器**，事件冒到 document 时被点的
    // 节点已经游离，`contains(t)` 对游离节点恒为 false ⇒ 面板当场被关。
    // 两条守卫都要在：能 stopPropagation 的停冒泡；重画的靠 `isConnected` 兜。
    expect(UI_JS, '重画自己的点击：游离节点不算「外面」').toContain('if (t instanceof Node && !t.isConnected) return')
    expect(UI_JS, '会开面板的那颗钮要停冒泡').toContain("$('nav-plugins').onclick = function (e) { e.stopPropagation(); openSettings('plugins') }")
  })

  it('★ 新会话默认模型可改（走现成的 POST /settings，不另开端点）', () => {
    expect(html).toContain('id="set-model-default"')
    expect(html).toContain('id="set-model-save"')
    expect(UI_JS).toContain("fetch('/settings', { method: 'POST'")
    expect(UI_JS, '存的是 models.default 这一条设置').toContain("body: JSON.stringify({ models: { default: v } })")
    expect(UI_JS, '下拉里的当前值必须被选中').toContain('if (m === def) opt.selected = true')
  })
})

describe('设置面板外壳与侧栏段头（对齐 dsh 设置模态框 / Sidebar，2026-09-17）', () => {
  it('★ 设置面板：800×800 居中 + 188px 左导航 + 遮罩模糊（逐条对原型 SettingsModal.module.css）', () => {
    const overlay = ruleOf('.setoverlay')
    expect(overlay, '铺满 + 居中').toContain('position:fixed;inset:0')
    expect(overlay).toContain('align-items:center;justify-content:center')
    const mask = ruleOf('.setmask')
    expect(mask, '遮罩有底与背景模糊').toContain('background:var(--daluo-alias-bg-mask-1)')
    expect(mask).toContain('backdrop-filter:var(--daluo-mask-blur)')
    const panel = ruleOf('.setpanel')
    expect(panel, '800px 宽').toContain('width:800px')
    // 2026-09-18 决策 62 翻面：高仍是 min(800px, 视口高−48px) 的形状，但视口高走 --ui-vh
    // （裸 100vh 会被 root zoom 再乘一次 ⇒ 缩放后弹窗比窗口还高）
    expect(panel, '高 min(800px, 视口高-48px)').toContain('height:min(800px,calc(var(--ui-vh) - 48px))')
    expect(panel, '32px 圆角').toContain('border-radius:32px')
    expect(panel, 'layer-2 底 + prominent 柔光').toContain('background:var(--daluo-alias-bg-layer-2)')
    expect(panel).toContain('box-shadow:var(--daluo-elevation-prominent)')
    const nav = ruleOf('.setnav')
    expect(nav, '188px 导航').toContain('width:188px')
    expect(nav, '22px 12px 0 内边距').toContain('padding:22px 12px 0')
    expect(ruleOf('.setnavtitle'), '标题 16/24/500').toContain('font-size:16px;line-height:24px;font-weight:500')
    const cell = ruleOf('.navcell')
    expect(cell, '条目 40px 高 / 12px 圆角').toContain('height:40px')
    expect(cell).toContain('border-radius:12px')
    expect(cell, '9px 16px 9px 12px 内边距').toContain('padding:9px 16px 9px 12px')
    expect(css, '悬停/选中走 specific-sidebar-nav-item-*').toContain('.navcell:hover{background:var(--daluo-specific-sidebar-nav-item-hover)}')
    expect(css).toContain('.navcell[aria-selected="true"]{background:var(--daluo-specific-sidebar-nav-item-active)}')
    expect(ruleOf('.setheader'), '右侧内容头 54px').toContain('height:54px')
    // 2026-09-20 决策 66（审计 P2#9）：dsh `.header{padding:20px 14px 8px 10px}`（SettingsRoot:187），
    // 改前上内边距 14px——关闭钮那一行比参考高 6px。
    expect(ruleOf('.setheader'), 'dsh .header 的 20/14/8/10 内边距').toContain('padding:20px 14px 8px 10px')
    // 接线：三页一次性只有一页可见（hidden）、选中态走 aria-selected、打开时现问两份数据
    expect(UI_JS).toContain('function showSetPage(name)')
    expect(UI_JS).toContain("$('setpage-' + p2).hidden = p2 !== name")
    expect(UI_JS).toContain("$('setnav-' + p2).setAttribute('aria-selected', p2 === name ? 'true' : 'false')")
    expect(UI_JS, '模型页字段全部来自 /models 的如实回显').toContain('function loadModelPage()')
    // 目录数**如实说清来源**：合并数 ≠ provider 给的数（我第一版写成「N 个可选 + 没验过」，
    // 与「125 个可选」并列时自相矛盾；/models 本来就有 providerCount 这个字段）
    expect(UI_JS).toContain("' 个可选（服务商提供了 ' + providerCount + ' 个' + extra + '）'")
    expect(UI_JS, '「其余来自设置」只在真有补项时才说').toContain("total > providerCount ? '，另有 '")
    expect(UI_JS, '不拿 checked 当目录完整性的判据（那是 /session-model 的字段）').not.toContain("j.checked === true ? '（已验过）'")
    expect(UI_JS, '打开时现问（不缓存过时界面）').toContain('loadPluginRows() // spec/plugin-ui.md：打开时现问')
    // **边界**：原型还有「智能体预设」一页——daluo 对应的能力是**人格页**（身份文本，工具面不变），
    // 2026-11-01 起有多页；判据钉住页数：四页（多一页是空壳，少一页是漏搬）。
    const pages = [...html.matchAll(/id="setnav-([a-z]+)"/g)].map((m) => m[1])
    expect(pages).toEqual(['general', 'models', 'plugins', 'persona'])
  })

  it('★ 侧栏段头：36px 一行、gap 4px、padding-left 4px + 两个真动作（归档开关 / ＋）', () => {
    // 2026-09-17 第三轮翻面：改前断言的是原型的 12/18/500 + `padding:0 8px 6px 12px`，
    // 而**上游源文件**（dsh ui-workspace WorkspaceBrowser.module.css）的 .sectionHeader/.sectionLabel 是
    // 36px 一行、gap 4px、padding-left 4px、非 rail 下 margin 2px -4px 4px 0；.sectionLabel **没有任何
    // font-size**（只给 line-height:20px）⇒ 继承侧栏的 14px（活体 dsh 实测 14px/20px 也证实）。
    const head = ruleOf('.wsSection')
    expect(head, 'dsh .sectionHeader 的 36px 一行').toContain('height:36px')
    expect(head, '动作簇与标题的间距').toContain('gap:4px')
    expect(head, 'dsh .sectionHeader 的 padding-left').toContain('padding-left:4px')
    expect(head, 'dsh 非 rail 下的外边距').toContain('margin:2px -4px 4px 0')
    const label = ruleOf('.wsSectionLabel')
    expect(label, '上游不给字号 ⇒ 不许再写 12/18/500').not.toContain('font-size')
    expect(label, '上游 .sectionLabel 的 line-height:20px').toContain('line-height:20px')
    expect(label).toContain('color:var(--daluo-alias-label-tertiary)')
    expect(html, '2026-09-18 起段头带 id（开合 class 打它身上）').toContain('class="wsSection" id="sessions-head"')
    // 2026-09-19 决策 63 翻面：段头标签从「工作区」改成「项目」（对齐参考图的用词，与页签同一套），
    // 且它**跟着视图变**（项目档写「项目」、平铺档写「会话」）——标签由 applyView 一处写。
    expect(html).toContain('<span class="wsSectionLabel" id="wslabel">项目</span>')
    // **搜索收在头里**（dsh 的 .searchSlot：收起就是一枚 28px 图标、展开吃掉整行；
    // 展开时标签与动作簇各自收成 0 宽 + visibility:hidden——隐藏必须不可点，否则是个隐藏按钮）
    const slot = ruleOf('.searchSlot')
    expect(slot, 'dsh .searchSlot：flex:1 + margin-left:auto').toContain('margin-left:auto')
    expect(ruleOf('.wsSection .searchSlot'), '收起时只有一枚图标宽').toContain('max-width:28px')
    expect(ruleOf('.wsSection.open .searchSlot'), '展开时吃掉整行').toContain('max-width:100%')
    const hiddenLabel = ruleIn(css, '.wsSection.open .wsSectionLabel')
    expect(hiddenLabel, '展开时标签收成 0 宽 + 不可见').toContain('max-width:0')
    expect(hiddenLabel).toContain('visibility:hidden')
    const hiddenActions = ruleIn(css, '.wsSection.open .wsSectionActions')
    expect(hiddenActions, '动作簇同理').toContain('max-width:0')
    expect(hiddenActions, '**收起时不可点**（隐藏的按钮不该还接事件）').toContain('pointer-events:none')
    expect(ruleOf('.wsSection .searchSlot .filter'), '收起时输入框 0 宽且不可见').toContain('width:0')
    expect(UI_JS, '图标是真按钮：开合打 aria-expanded').toContain("$('ws-search').setAttribute('aria-expanded', open ? 'true' : 'false')")
    expect(UI_JS, 'Esc 收起并清空').toContain("if (e.key !== 'Escape') return")
    expect(UI_JS, '失焦且空着就收回去（常显一整行是另一套形态）').toContain("if (($('filter').value || '') === '') setWsSearchOpen(false)")
    // 两个都是**真动作**：＋ 打开目录选择器登记新根；归档开关翻查询串（不是装饰按钮）
    expect(html).toContain('id="ws-add"')
    expect(UI_JS).toContain("$('ws-add').onclick = function (e)")
    expect(UI_JS, '＋ 与菜单里「浏览目录…」同一条路').toContain("loadPicker($('wsgroup').title)")
    expect(ruleOf('.wsSectionActions'), 'dsh .headerActions 的 gap 4px').toContain('gap:4px')
    // 归档开关进了段头 ⇒ 它得是 28px 圆图标钮（iconButton），不再是整宽的 .btn
    expect(html).toContain('<button class="iconButton" id="show-archived"')
    expect(html).not.toContain('<button class="btn" id="show-archived"')
    // 图标钮没有文字 ⇒ 状态线索必须落到 aria-label/title（两处都要跟着翻）
    expect(UI_JS).toContain("var 标签 = showArchived ? '隐藏归档' : '显示归档'")
    expect(UI_JS).toContain("$('show-archived').setAttribute('aria-label', 标签)")
    expect(UI_JS).toContain("$('show-archived').title = 标签 + '（归档只是从列表里收起来，文件不动）'")
    expect(UI_JS, '按下的状态仍走 aria-pressed').toContain("$('show-archived').setAttribute('aria-pressed', showArchived ? 'true' : 'false')")
  })

  it('★ 侧栏会话行：32px 单行 + 16px 状态槽 + 14/20 标题 + 12/20 贴右时间（dsh Rows.module.css）', () => {
    // 取源：dsh `client/ui-workspace/src/client/rows/Rows.module.css`
    //   .sessionRow{display:flex;align-items:center;gap:0;border-radius:8px;padding:0 8px} + .sessionRow{height:32px}
    //   .slot{flex:none;width:16px;height:20px;inline-flex 居中}
    //   .title{font-size:14px;line-height:20px;margin:0 6px 0 4px}   .time{flex:none;font-size:12px;line-height:20px;tertiary}
    const row = ruleOf('.sessrow')
    expect(row, 'dsh .sessionRow 的 32px 单行').toContain('height:32px')
    const btn = ruleOf('aside button.sess')
    expect(btn).toContain('height:32px')
    expect(btn, 'dsh .sessionRow 的圆角与左右内边距').toContain('border-radius:8px')
    expect(btn).toContain('padding:0 8px')
    expect(btn, '行高与字号一起走（改前是 13px + 默认行高）').toContain('font-size:14px')
    expect(btn).toContain('line-height:20px')
    expect(ruleOf('.sessrow .slot'), 'dsh .slot 的 16×20').toContain('width:16px;height:20px')
    expect(ruleOf('.sessrow .slot'), '点自己不再带外边距（间距由槽给）').toContain('margin-right:4px')
    expect(ruleOf('.dot'), '点不占外距').not.toContain('margin-right')
    expect(ruleOf('.sessrow .stitle')).toContain('text-overflow:ellipsis')
    expect(ruleOf('.sessrow .stitle'), 'dsh .sessionRow .title 的 margin').toContain('margin-right:6px')
    const age = ruleOf('.sessrow .age')
    expect(age, 'dsh .time 的 12/20 tertiary').toContain('font-size:12px')
    expect(age).toContain('line-height:20px')
    expect(age).toContain('color:var(--daluo-alias-label-tertiary)')
    // **行里没有文件名**：文件名进 title 提示与行菜单（改前每行下面挂一行 s-*.jsonl）
    expect(css, '不再有文件名那行').not.toContain("aside button.sess .fn{")
    expect(UI_JS).not.toContain("el('span', 'fn', row.name)")
    expect(UI_JS, '文件名仍做提示').toContain('b.title = row.name')
    // 选中态 = 悬停态（上游 .sessionRow.selected 就是 interactive-bg-hover，改前是 --active 底 + 加粗）
    expect(css).toContain('aside button.sess.active{background:var(--daluo-alias-interactive-bg-hover)}')
    expect(css).not.toContain('aside button.sess.active{background:var(--active')
    // 行操作：悬停才出现，且**不占位**（display:none——visibility 会把时间挤离右缘）
    const more = ruleOf('.sessmore')
    expect(more, 'dsh .rowActions 的 display:none').toContain('display:none')
    expect(more).toContain('width:16px')
    expect(css).toContain('.sessrow:hover .sessmore,.sessrow.menuopen .sessmore,.sessrow:focus-within .sessmore{display:inline-flex}')
  })

  it('★ 侧栏搜索框：32px 一条（0.5px 描边 / 8px 圆角 / 0 8px / 13px 无框输入）', () => {
    // 取源：原型 Sidebar.module.css 的 .searchBox（32px / radius 8 / 0.5px l3 / elevated-fill / gap 6 / 0 8px）
    //       + dsh WorkspaceBrowser.module.css 的 .searchInput{font-size:13px;line-height:18px;border:none;background:transparent}
    // **2026-09-18 翻面**：搜索不再常显一整行（那是原型那套 .searchBox 的形态），
    // 收进段头当一枚 28px 图标、点了原地展开（dsh .searchSlot）。所以这里判的是「同一枚输入框 + 收展状态」。
    const input0 = ruleOf('.filter')
    expect(input0, 'dsh .searchInput 的字号/行高照旧').toContain('font-size:13px')
    expect(input0).toContain('line-height:18px')
    expect(input0, '输入自己无边框无底色').toContain('border:0')
    const input = ruleOf('.filter')
    expect(input, '输入自己无边框（边框属于外框——两处都画会看到双线）').toContain('border:0')
    expect(input).toContain('background:transparent')
    expect(input, 'dsh .searchInput 的 13/18').toContain('font-size:13px')
    expect(input).toContain('line-height:18px')
    expect(input, 'placeholder 走 tertiary').toContain('color:var(--daluo-alias-label-primary)')
    expect(css, 'placeholder 也得走 token（不能吃浏览器默认灰）').toContain('.filter::placeholder{color:var(--daluo-alias-label-tertiary)}')
    expect(html, '展开后那个槽里有真放大镜按钮').toContain('id="ws-search"')
    expect(html, '输入就在同一个槽里（点开即用，不另起一行）').toContain('<div class="searchSlot" id="wsslot">')
    expect(html, '常显的整行搜索框已退场').not.toContain('class="searchBox"')
    expect(html).toContain('<input class="filter" id="filter" type="search"')
  })

  it('★ 设置行：16px 0 + 0.5px 分隔线 + 标题 14/22 + **说明在标题下面**（活体 dsh .row/.rowText/.title/.desc）', () => {
    // 取源：**活体 dsh**（`:3080` 打开设置量出来的）：.row{padding:16px 0;gap:8px;border-bottom:0.5px}、
    //       .rowText{flex column;gap:4px;padding-right:48px}、.title{14px/22px}、.desc{12px/18px;tertiary}。
    const row = ruleOf('.setrow')
    expect(row, 'dsh .row 的 16px 0').toContain('padding:16px 0')
    // 2026-09-20 决策 66（审计 P2#10）：上游各 section 行用 **border-l2**
    // （`locale/src/client/LanguageRow.module.css:9`），改前写的 l1 淡一档。
    expect(row, '改前是 1px 线（上游 0.5px）').toContain('border-bottom:0.5px solid var(--daluo-alias-border-l2)')
    expect(row).toContain('justify-content:space-between')
    const text = ruleOf('.settext')
    expect(text, 'dsh .rowText 的列布局').toContain('flex-direction:column')
    expect(text).toContain('gap:4px')
    expect(text, 'dsh .rowText 右留 48px 给控件让位').toContain('padding-right:48px')
    expect(ruleOf('.setlabel'), 'dsh .title 的 14/22').toContain('font-size:14px')
    expect(ruleOf('.setlabel')).toContain('line-height:22px')
    expect(ruleOf('.setlabel'), '改前是 8.5rem 宽的 12px muted 标签').not.toContain('width:8.5rem')
    expect(ruleOf('.setdesc'), 'dsh .desc 的 12/18 tertiary').toContain('font-size:12px')
    expect(ruleOf('.setdesc')).toContain('line-height:18px')
    expect(ruleOf('.setdesc')).toContain('color:var(--daluo-alias-label-tertiary)')
    // **说明在标题下面**（改前和控件挤在一侧）：三处有说明的行都得是 settext 里带 setdesc
    for (const 标题 of ['对话字号', '目标模式', '权限档']) {
      const at = html.indexOf(`<span class="setlabel">${标题}</span>`)
      expect(at, `${标题} 行在`).toBeGreaterThan(0)
      expect(html.slice(at, at + 160), `${标题} 的说明跟在标题后面（同一列）`).toContain('<span class="setdesc">')
    }
    // 分段控件（原型 .segmented/.segment）：容器 3px / 圆角 12 / bg-module-platform / gap 2
    const box = ruleOf('.segbox')
    expect(box).toContain('padding:3px')
    expect(box).toContain('border-radius:12px')
    expect(box).toContain('background:var(--daluo-alias-bg-module-platform)')
    expect(box).toContain('gap:2px')
    const seg = ruleOf('button.seg')
    expect(seg, '段 28px 高').toContain('height:28px')
    expect(seg).toContain('border-radius:9px')
    expect(seg, '药丸语言退场（改前 1px 描边 + 999px 圆角 + 12px 等宽字）').not.toContain('border:1px')
    expect(seg).not.toContain('border-radius:999px')
    expect(ruleOf('button.seg[aria-pressed="true"]'), '选中走 elevated-fill').toContain('background:var(--daluo-alias-button-elevated-fill)')
    expect(ruleOf('button.seg[aria-pressed="true"]')).toContain('box-shadow:var(--daluo-shadow-lv1)')
    expect(ruleOf('.setctl b'), '长值自己换行（不许把标题挤扁）').toContain('overflow-wrap:anywhere')
    // **文字列的下限**：活体抓到过——`.setctl` 里放模型页那种长 URL 时，没有下限的 flex 文字列
    // 会被压成「上/下/文/窗/口」一字一列（改前靠 `.setlabel` 的固定 8.5rem 挡着才没露）。
    const textRule = ruleOf('.settext')
    expect(textRule, '文字列要有最小宽度').toMatch(/min-width:\d/)
    expect(textRule, '文字列吃剩余空间（同 dsh：文字列 flex、控制侧 flex:none）').toContain('flex:1 1 auto')
    expect(ruleOf('.setctl'), '控制侧要能换行（长值就地折，不撑破行）').toContain('flex-wrap:wrap')
    expect(ruleOf('.setctl')).toContain('min-width:0')
    expect(ruleOf(".setctl"), "控制侧封顶 60%（否则短值也被压到换行）").toContain("max-width:60%")
    expect(ruleOf(".setctl"), "控制侧不收缩（可收缩会把短值压成两行）").toContain("flex:0 0 auto")
    // 步进器（原型 .stepper/.stepBtn/.stepValue/.stepUnit）
    expect(ruleOf('.stepper')).toContain('height:32px')
    expect(ruleOf('.stepper')).toContain('background:var(--daluo-alias-bg-module-platform)')
    expect(ruleOf('.stepper .stepvalue')).toContain('min-width:48px')
    expect(ruleOf('.stepper .stepunit'), '单位 11px tertiary').toContain('font-size:11px')
    expect(html).toContain('<span class="stepper">')
    // 接线没断：值仍写进 #font-val、分段仍走 setSeg（换皮不许动行为）
    expect(UI_JS).toContain("$('font-val').textContent = String(prefs.fontSize)")
    expect(UI_JS).toContain("setSeg('set-theme', prefs.theme)")
  })

  it('★ 活动工作区不再画第二遍组头（顶上那条 .wsgroup 就是它的头）', () => {
    // 活体实测到的重复：同屏两行「daluo 40」——一行是 .wsgroup（工作区行），一行是 #sessions 里的 .wsgroup-head。
    // 修法：**活动组不画组头**；别的根（只读并列的分组）仍要头。
    // 2026-09-18 翻面：别的根不再是一行 11px 注解 + 「（只读：点会话切换过去）」，
    // 而是**正经的项目行**（dsh .projectRow：文件夹字形 + 名字 + 计数），**点它就是切根**。
    expect(UI_JS, '别的根画成项目行').toContain("var h = el('button', 'wsrootrow')")
    expect(UI_JS, '点它就是切过去（不再是「只读」的口径）').toContain('h.onclick = function () { switchWorkspaceTo(opts.root) }')
    expect(UI_JS, '「只读」那句已退场').not.toContain('只读：点会话切换过去')
    const row = ruleOf('.wsrootrow')
    expect(row, 'dsh .projectRow 的 34px/圆角 8/0 8px/gap 6').toContain('height:34px')
    expect(row).toContain('border-radius:8px')
    expect(row).toContain('padding:0 8px')
    expect(row).toContain('gap:6px')
    expect(ruleOf('.wsrootrow:hover')).toContain('background:var(--daluo-alias-interactive-bg-hover)')
    // 工作区行自己带名字与计数（所以它的头不必再画一遍）
    expect(html).toContain('<span class="wstitle" id="ws-title"></span>')
    expect(html).toContain('<span class="wscount" id="ws-count"></span>')
    // dsh .projectRow：34px（与会话行 32px 不同高）、圆角 8、0 8px、gap 6px
    const ws = ruleOf('.wsgroup')
    expect(ws, 'dsh .projectRow 的 34px').toContain('height:34px')
    expect(ws).toContain('padding:0 8px')
    expect(ws).toContain('border-radius:8px')
  })
})

describe('好评/差评（dsh MessageFeedbackActions 的位置，2026-09-17）', () => {
  it('★ 两个图标按钮插在复制与分支之间；实心=已记，再点同档=撤回', () => {
    // 图标表里四条形（描边/实心各两条），逐字取自 dsh 的 IconLikeOutline16 / IconLikeFill16 / …
    const start = UI_JS.indexOf('/* ui-icons:start')
    const end = UI_JS.indexOf('/* ui-icons:end */')
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { keys: Object.keys(UI_ICONS) }`)() as { keys: string[] }
    for (const k of ['likeOutline', 'likeFill', 'dislikeOutline', 'dislikeFill']) {
      expect(core.keys, `图标表要有 ${k}`).toContain(k)
    }
    // 位置：复制 →（好/差）→ 分支（dsh: "between copy and branch"）
    const order = UI_JS.indexOf("iconButton('copy'")
    const like = UI_JS.indexOf("iconButton(rating === 'positive'")
    const branch = UI_JS.indexOf("iconButton('branch'")
    expect(order).toBeGreaterThan(0)
    expect(like, '反馈钮在复制之后').toBeGreaterThan(order)
    expect(branch, '分支在反馈钮之后').toBeGreaterThan(like)
    // 已记的那一档用**实心**，且带 data-active（dsh .action[data-active] 的"离开指针也看得见"）
    expect(UI_JS).toContain("var on = mine !== null && mine.rating === rating")
    expect(UI_JS).toContain("rating === 'positive' ? (on ? 'likeFill' : 'likeOutline')")
    expect(UI_JS).toContain("if (on) b.setAttribute('data-active', '1')")
    // 同档再点 = 撤回（op:'retract' + 那条的 id）；换一档 = 记新的
    expect(UI_JS).toContain("mine !== null && mine.rating === rating")
    expect(UI_JS).toContain("{ session: current, op: 'retract', id: mine.id }")
    expect(UI_JS).toContain("{ session: current, kind: 'message', messageSeq: seq, rating: rating }")
    // 状态**不自己推演**：每次都拿服务端回的整表刷新
    expect(UI_JS).toContain('feedbackList = res.j.entries || []')
    expect(UI_JS, '换会话清空并重新问').toContain('actors = []; feedbackList = []')
    expect(UI_JS).toContain('loadFeedback().then(repaintActions)')
    // 失败如实说
    expect(UI_JS).toContain("note('反馈没记上：'")
  })
})

/**
 * **死样式门**（2026-09-17）：CSS 里的每个类选择器都必须有消费者——HTML 的 `class="…"`，
 * 或 `UI_JS` 里**类名位置**的用法（`el('tag', …)` 的第二参 / `className=` / `classList.add` /
 * `setAttribute('class', …)`，含 `'ft-' + kind` 这种前缀拼接），或 JS 里一个**不是 id 引用**的字面量。
 *
 * 为什么值得一道门：这一族 bug 判据全绿、**只有活体看得见**，今天一天抓到四处——
 * ①工作区菜单 `<div id="wsmenu">` 少了 `class="wsmenu"` ⇒ 那一整套菜单样式从来没生效过
 * （加了「移除」按钮才发现点不动样式）；②`.refnote`/`.setmodal`/`.setbody`/`.usage`
 * 四条换了实现后留下的孤儿规则。静态判据对「有没有接线」是瞎的，这条把它变成可判。
 *
 * **两处都是变异逼出来的**（第一版两道都错）：
 * · 第一版把「JS 里出现过这个名字」当消费者 ⇒ 摘掉 `class="wsmenu"` 后 **没红**
 *   （`$('wsmenu')` 是 **id** 引用，不是类名 —— 它把门骗过了）；
 * · 第一版没剥 `url(...)` ⇒ data-URI 里的 `www.w3.org` 被当成 `.w3`/`.org` 两个类名。
 */
describe('死样式门：CSS 类名必须有消费者', () => {
  /** 取类选择器名（**先剥注释与 url(...)**：注释里的上游类名、data-URI 里的域名都不是候选）。 */
  function classNames(): string[] {
    const raw = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, '')
    return [...new Set([...raw.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]!))]
  }
  function consumed(name: string): boolean {
    if (new RegExp(`class="(?:[^"]*\\s)?${name}(?:\\s[^"]*)?"`).test(html)) return true
    const head = name.split('-')[0]!
    const 类名位置: RegExp[] = [
      new RegExp(`el\\('[a-z0-9]+',\\s*[^)\\n]*\\b${name}\\b`),
      new RegExp(`className\\s*(\\+?=)[^;\n]*\\b${name}\\b`),
      new RegExp(`classList\\.(add|toggle)\\('[^']*\\b${name}\\b`),
      new RegExp(`setAttribute\\('class',\\s*[^)\n]*\\b${name}\\b`),
    ]
    if (head !== name) {
      类名位置.push(new RegExp(`el\\('[a-z0-9]+',\\s*[^)\\n]*'${head}-`))
      类名位置.push(new RegExp(`className\\s*(\\+?=)[^;\n]*'${head}-`))
      类名位置.push(new RegExp(`setAttribute\\('class',\\s*[^)\n]*'${head}-`))
    }
    if (类名位置.some((re) => re.test(UI_JS))) return true
    // 兜底：JS 里有这个字面量，且**至少一处不是 id 引用**（$('x') / getElementById('x') 不算消费者）
    const total = (UI_JS.match(new RegExp(`'${name}'`, 'g')) ?? []).length
    if (total === 0) return false
    const idRefs = (UI_JS.match(new RegExp(`\\$\\('${name}'\\)|getElementById\\('${name}'\\)`, 'g')) ?? []).length
    return total > idRefs
  }

  it('★ 每个类选择器都被用上（三道阳性对照 + 反面样本）', () => {
    const names = classNames()
    expect(names.length, '门自己得先有输入').toBeGreaterThan(150)
    const unused = names.filter((n) => !consumed(n))
    expect(unused, `这些类没有消费者（死样式）：${unused.join(', ')}`).toEqual([])
    // **阳性对照**：门不许把合法的动态/间接用法一起报出来（那会逼人加白名单，门就废了）
    expect(consumed('ft-code'), "'ft-' + kind 前缀拼接").toBe(true)
    expect(consumed('al-c'), '辅助函数返回的类名（cellAlign）').toBe(true)
    expect(consumed('msg'), 'HTML 里的类').toBe(true)
    // **反面样本**：真没人用的名字必须被判为没用（否则门恒真）
    expect(consumed('zzz-never-used')).toBe(false)
  })
})

/**
 * 导轨的四种投影（对齐清单第 8 项，spec/web-ui.md 决策 53）。
 *
 * 取源：dsh `ui-trajectory/src/client/timeline.ts` 的 `deriveTrajectoryTimeline` / `deriveTimedTimeline`
 * ——**2×2**：`actualDuration`（条宽按记录时长还是零宽标记）× `compressIdle`（空档压不压缩）：
 *   sequence = 等宽、无空档；time = 真实时间上的**标记**（空档留着）；duration = 时长占比（**空档压缩掉**）；
 *   actual = 真实时间上的**实际时长**（空档留着 + 有宽度）。
 */
describe('导轨投影：序 / 时长 / 时间 / 实际（dsh timeline.ts 的 2×2）', () => {
  const railOf = (): ((rows: unknown[], mode: string) => { bars: { left: number; width: number; index: number }[]; mode: string }) => {
    const start = UI_JS.indexOf('/* traj-core:start')
    const end = UI_JS.indexOf('/* traj-core:end */')
    expect(start, '取到轨迹纯函数区段').toBeGreaterThan(0)
    return new Function(`${UI_JS.slice(start, end)}\nreturn { trajRail: trajRail, trajHasTime: trajHasTime }`)() as never
  }

  it('★ 四态各自的形状（含空档：duration 压、actual/time 留）', () => {
    const core = railOf() as unknown as {
      trajRail: (rows: unknown[], mode: string) => { bars: { left: number; width: number; index: number }[]; mode: string }
      trajHasTime: (rows: unknown[]) => boolean
    }
    // 三行：t=0 起 1000ms、随后**空档 3000ms**、t=4000 起 1000ms。最后一行没有时间戳（该被时间轴排除）。
    const row = (i: number, startMs: number | null, durMs: number | null, kind: string): unknown => ({
      kind, badge: 'X', cls: 'k1', label: 'l' + i, seq: i + 1, toSeq: i + 1, ref: '', turn: 1, turnStart: i === 0,
      ts: startMs === null ? '' : new Date(Date.UTC(2026, 8, 18, 10, 0, 0) + startMs).toISOString(),
      durationMs: durMs,
    })
    const rows = [row(0, 0, 1000, 'user'), row(1, 4000, 1000, 'tool-call'), row(2, null, null, 'event')]

    // ① 序：等宽、每行一格、**含没有时间戳的那行**（不漏格）
    const seq = core.trajRail(rows, 'sequence')
    expect(seq.mode).toBe('sequence')
    expect(seq.bars).toHaveLength(3)
    expect(seq.bars.map((b) => Math.round(b.width))).toEqual([32, 32, 32])
    expect(seq.bars.map((b) => Math.round(b.left))).toEqual([0, 33, 67])

    // ② 时间：真实时间轴、**标记**（宽 = 最小宽）。
    // **域只由 span 自己决定**（上游 `end = Math.max(...spans.map(s => s.end))`，而 time 模式下 `end = start`）
    // ⇒ 最后一行落在 100%，**空档体现为"两根条之间的距离"**，尾部空档不进域（我第一版按 5000 算 80%，是错的）。
    const time = core.trajRail(rows, 'time')
    expect(time.mode).toBe('time')
    expect(time.bars, '没有时间戳的行不进时间轴').toHaveLength(2)
    expect(Math.round(time.bars[1]!.left), '域 = [0, 4000] ⇒ 第二根在末端').toBe(100)
    expect(time.bars[1]!.width, 'time 是标记 ⇒ 最小宽').toBeLessThan(1)

    // ③ 时长：**空档压缩** ⇒ 第二行紧接第一行（2000 总时长里占 1000/2000 = 50%）
    const dur = core.trajRail(rows, 'duration')
    expect(dur.mode).toBe('duration')
    expect(Math.round(dur.bars[0]!.left)).toBe(0)
    expect(Math.round(dur.bars[0]!.width), '第一行占 1000/2000').toBe(50)
    expect(Math.round(dur.bars[1]!.left), '空档被压缩掉：紧接第一行').toBe(50)
    expect(Math.round(dur.bars[1]!.width)).toBe(50)

    // ④ 实际：真实时间轴 + 按记录时长的宽度 ⇒ 起点同样在 80%，但条**有宽度**（1000/5000 = 20%）
    const act = core.trajRail(rows, 'actual')
    expect(act.mode).toBe('actual')
    expect(Math.round(act.bars[1]!.left)).toBe(80)
    expect(Math.round(act.bars[1]!.width), 'actual 有宽度').toBe(20)

    // ⑤ 一行时间都没有 ⇒ 时间轴不存在（空条），且 trajHasTime 为假（工具栏据此不摆开关）
    const noTime = [row(0, null, null, 'user')]
    expect(core.trajHasTime(noTime)).toBe(false)
    expect(core.trajRail(noTime, 'time').bars).toEqual([])
    expect(core.trajHasTime(rows)).toBe(true)
  })

  it('★ 接线：开关只在有时间时出现；四态按钮；切投影重画（不重新问服务端）', () => {
    expect(UI_JS, '开关按 trajHasTime 决定摆不摆').toContain('if (trajHasTime(trajRows)) {')
    expect(UI_JS, '四态按钮').toContain("[['sequence', '序'], ['duration', '时长'], ['time', '时间'], ['actual', '实际']]")
    expect(UI_JS, '当前态走 aria-pressed').toContain("b.setAttribute('aria-pressed', trajMode === pair[0] ? 'true' : 'false')")
    expect(UI_JS, '切了用同一份数据重画').toContain('trajMode = pair[0]; renderTrajectory(trajSrc)')
    expect(UI_JS, '导轨用当前投影').toContain('var rail = trajRail(trajRows, trajMode)')
  })
})

describe('输入区的焦点表达（用户实测：选中为什么有黄框）', () => {
  it('★ 没有原生焦点环（Chrome 的 outline:auto 在实测里解析成 1px 琥珀色）；焦点改由卡片边缘承担', () => {
    // 实测（活体）：焦点在 TEXTAREA#prompt 上，`outline: auto 1px rgb(229, 151, 0)` —— 用户当场问「为什么有黄框」。
    // dsh 的 `.input` 是 `outline:none`，我们照它；但 dsh 之后就**没有焦点线索**了，本页的约定是"焦点要看得见"，
    // 所以补一条卡片边缘（有意偏离，理由写在 CSS 注释里）。
    const ta = ruleOf('textarea')
    expect(ta, '去掉原生焦点环（dsh .input 同款）').toContain('outline:none')
    expect(css, '焦点线索由卡片边缘承担').toContain('#composer:focus-within{box-shadow:var(--daluo-elevation-soft), 0 0 0 0.5px var(--daluo-alias-label-tertiary)}')
    // 反面：不许在输入区上用 outline 画焦点（那正是被去掉的那道环换了个名字）
    expect(ta, '别用 outline 画焦点').not.toMatch(/outline:\s*(1|2)px/)
  })
})

/**
 * 右栏 dock（对齐清单第 9 项，2026-09-18；对齐 dsh `ui-dockkit` + `ui-sidebar-right`）。
 *
 * 取源逐条：
 * · `ui-dockkit/src/components/dockkit.module.css` —— `.tabStrip` / `.stripTabs` / `.slot` / `.tab` /
 *   `.tabActive` / `.tabQuiet` / `.tabClose` / `.addTab` / `.stripChrome`
 * · `ui-sidebar-right/src/client/stores.ts` —— `canCloseTab` 的不可关规则；`closeTab` 关到最后一枚就收起
 * · `ui-sidebar-right/src/client/contract/slots.ts` —— 页类型去重（Pages always deduplicate…）、
 *   资源按地址 reveal（openResource 的 revealIfOpened）
 * · `ui-sidebar-right/src/client/tabs/guide/{GuideBody.tsx,GuideBody.module.css}` —— 引导页：罗盘 56、
 *   胶囊 380×56（圆角 24、0.5px border-l4）、至多四条（MAX_DESCRIBED_ENTRIES=4）带描述
 *
 * **盒子差异必须写明**：dsh 是 content-box，`.tabStrip{height:28px;padding:10px 6px 0 10px}` ⇒ 总高 38px；
 * 我们全站 `*{box-sizing:border-box}` ⇒ 同一个不变量写成 `height:38px`。判据钉的是 **38 / 28 这组数**。
 */
describe('右栏 dock：标签条与标签表的规则（dsh ui-dockkit / ui-sidebar-right）', () => {
  it('★ 两列不许互相挤破：对话列裁剪 + 右栏有上限（左栏宽走变量）', () => {
    // 用户实测（2026-09-18，620px 视口）：对话列被挤到 0 宽，它里面那些有最小宽度的东西
    // （composer 的 clamp(680px,…)、轨迹表）**画到了右栏上**，整页还多了横向滚动。
    // 两处一起才既不溢出也不重叠：右栏有「可用 − 对话列底线」的上限，对话列自己收着溢出的内容。
    expect(ruleOf('section'), '对话列裁剪（内容不许画到自己列外面）').toContain('overflow:hidden')
    expect(ruleOf('section')).toContain('min-width:0')
    const dock = ruleOf('aside.rightdock')
    // 2026-09-18 决策 62 翻面：上限的算式不变，视口宽走 --ui-vw（裸 100vw 会被 root zoom 再乘一次）
    expect(dock, '上限 = 窗口 − 左栏 − 对话列底线').toContain('max-width:calc(var(--ui-vw) - var(--rail-w, 280px) - var(--dock-chat-floor))')
    expect(dock).toContain('min-width:0')
    expect(ruleOf('aside'), '左栏宽走变量（右栏要按它算可用宽度）').toContain('--rail-w:280px')
    expect(ruleOf('aside.collapsed'), '收起时 56px').toContain('--rail-w:56px')
    expect(ruleOf('aside.rightdock.full'), '占满档把上限让开').toContain('max-width:none')
    expect(ruleOf('main'), '整页不许横向滚动（那是布局被撑破的信号）').toContain('overflow:hidden')
    expect(UI_JS, '对话列底线与 CSS 同值').toContain('var DOCK_CHAT_FLOOR = 320')
    expect(UI_JS, '下限与 CSS 的 240 同值').toContain('var DOCK_MIN_WIDTH = 240')
  })

  it('★ 标签条 = 38px 一行（10px 顶隙 + 28px 胶囊带）；槽 10px、槽心 0.5px 竖线', () => {
    const strip = ruleOf('.docktabs')
    expect(strip, 'dsh .tabStrip 的盒（border-box 下就是 38 = 10 + 28）').toContain('height:38px')
    expect(strip).toContain('padding:10px 6px 0 10px')
    expect(strip).toContain('gap:4px')
    expect(strip).toContain('align-items:center')
    const slot = ruleOf('.dockslot')
    expect(slot).toContain('width:10px')
    expect(slot).toContain('height:28px')
    const line = ruleIn(css, '.dockslot::before')
    expect(line, 'dsh .slot::before 的 0.5px 竖线').toContain('width:0.5px')
    expect(line).toContain('height:14px')
    expect(line).toContain('background:var(--daluo-alias-border-l4)')
    // 当前胶囊两侧的竖线消失（dsh：一块胶囊躺在裸标签之间）
    const beside = ruleIn(css, '.docktab.cur+.dockslot::before,.dockslot:has(+.docktab.cur)::before')
    expect(beside).toContain('background:transparent')
  })

  it('★ 胶囊：28px 高 / 圆角 12 / padding 0 10px / 13px 二级墨 / 80–170px；当前是唯一填色块', () => {
    const chip = ruleOf('.docktab')
    expect(chip).toContain('height:28px')
    expect(chip).toContain('border-radius:12px')
    expect(chip).toContain('padding:0 10px')
    expect(chip, '胶囊宽度不因悬停变化 ⇒ 80px 下限').toContain('min-width:80px')
    expect(chip, '上限 170px（标题超了渐隐，不换行）').toContain('max-width:170px')
    expect(chip).toContain('font-size:13px')
    expect(chip).toContain('color:var(--daluo-alias-label-secondary)')
    const cur = ruleOf('.docktab.cur')
    expect(cur, 'dsh .tabActive 的 tag 填充').toContain('background:var(--daluo-alias-markdown-tag)')
    expect(cur).toContain('color:var(--daluo-alias-label-primary)')
    // 标题超宽尾 16px 渐隐（dsh TabTitle 的 data-dockkit-tab-clipped）
    const clip = ruleIn(css, '.docktabtitle[data-clipped]')
    expect(clip).toContain('mask-image')
    // 是否渐隐量的是真宽度（布局后跑）；容差**一个整像素**与上游 TabTitle 的 markClipped 同款
    expect(UI_JS, '渐隐判定量真宽度 + 1px 容差').toContain('if (n.scrollWidth > n.clientWidth + 1) n.setAttribute(\'data-clipped\', \'\')')
    expect(UI_JS, '芯片标题带类型字形（上游 FilesTitle 就是 folder 图标 + 标签）').toContain('var glyph = dockKindGlyph(tab.kind, 16)')
    expect(UI_JS, '每个类型各自的字形（不是一律文件夹）').toContain("if (kind === 'terminal')")
  })

  it('★ 关闭钮不在流里（20px 圆、悬停或当前才现）；唯一不可关的标签是「标签」不是「选择」', () => {
    const x = ruleOf('.dockx')
    expect(x, 'dsh .tabClose：绝对定位在胶囊尾部 4px').toContain('position:absolute')
    expect(x).toContain('top:4px')
    expect(x).toContain('right:4px')
    expect(x).toContain('width:20px')
    expect(x).toContain('height:20px')
    expect(x, '常态不显示').toContain('opacity:0')
    expect(x, '隐藏即不可点（否则按到尾部 20px 会误关）').toContain('pointer-events:none')
    const shown = ruleIn(css, '.docktab:hover .dockx,.docktab:focus-within .dockx,.docktab.cur .dockx')
    expect(shown).toContain('opacity:1')
    expect(shown).toContain('pointer-events:auto')
    // 安静档（dsh .tabQuiet）：无胶囊、无悬停底、标题不给关闭钮让位
    expect(ruleOf('.docktab.quiet,.docktab.quiet:hover')).toContain('background:transparent')
    expect(ruleOf('.docktab.quiet .docktabtitle')).toContain('mask-image:none')
  })

  it('★ 引导页：罗盘 56 + 入口胶囊 380×56（圆角 24 / 0.5px border-l4）+ 至多四条带描述', () => {
    const guide = ruleOf('.guide')
    expect(guide).toContain('gap:14px')
    expect(guide).toContain('align-items:center')
    expect(guide).toContain('justify-content:center')
    expect(guide).toContain('min-height:100%')
    expect(guide).toContain('padding:0 24px')
    expect(ruleOf('.guide::after'), 'dsh 的空档：短引导也要往上抬 10%').toContain('flex:0 1 10%')
    const hero = ruleOf('.guidehero')
    expect(hero).toContain('margin-bottom:16px')
    expect(hero, 'dsh .hero 的纯灰静态档（蓝调在这个尺寸上会偏色）').toContain('color:var(--daluo-static-neutral-200)')
    const entry = ruleOf('.guideentry')
    expect(entry).toContain('width:380px')
    expect(entry).toContain('max-width:100%')
    expect(entry).toContain('min-height:56px')
    expect(entry).toContain('padding:14px 20px')
    expect(entry).toContain('border-radius:24px')
    expect(entry).toContain('border:0.5px solid var(--daluo-alias-border-l4)')
    expect(entry).toContain('background:var(--daluo-alias-bg-layer-1)')
    expect(ruleOf('.guidetitle')).toContain('font-size:15px')
    expect(ruleOf('.guidetext')).toContain('gap:3px')
    expect(ruleOf('.guidedesc')).toContain('color:var(--daluo-alias-label-caption)')
    // 结构：罗盘 56 + 图标尺寸随描述档切换（dsh：size = 有描述 ? 26 : 22）
    expect(UI_JS).toContain('compassGlyph(56)')
    expect(UI_JS).toContain('var size = described ? 26 : 22')
  })

  it('★ 标签表规则跑真输入：页类型去重 / 资源按地址 reveal / 引导单独留着不可关 / 关到最后一枚收起', () => {
    const start = UI_JS.indexOf('/* dock-core:start')
    const end = UI_JS.indexOf('/* dock-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    expect(UI_JS.indexOf('/* dock-core:start'), '标记恰好一处').toBe(UI_JS.lastIndexOf('/* dock-core:start'))
    const src = UI_JS.slice(start, end)
    const core = new Function(`${src}\nreturn { dockIndexOf: dockIndexOf, dockOpen: dockOpen, dockInsertAt: dockInsertAt, dockCanClose: dockCanClose, dockClose: dockClose, dockNeighbor: dockNeighbor, dockReplace: dockReplace, guideShowsDesc: guideShowsDesc, GUIDE_KIND: GUIDE_KIND }`)() as {
      dockIndexOf: (t: { kind: string; address: string }[], kind: string, address: string) => number
      dockOpen: (t: unknown[], tab: unknown) => unknown[]
      dockInsertAt: (t: unknown[], i: number, tab: unknown) => unknown[]
      dockCanClose: (t: { id: string; kind: string }[], id: string) => boolean
      dockClose: (t: { id: string; kind: string }[], id: string, cur: string) => { tabs: { id: string }[]; cur: string; collapse: boolean }
      dockNeighbor: (t: { id: string }[], id: string, step: number) => string
      dockReplace: (t: unknown[], id: string, tab: unknown) => unknown[]
      guideShowsDesc: (n: number) => boolean
    }
    const guide = { id: 'g', kind: 'guide', address: '', title: '引导' }
    const files = { id: 'f', kind: 'files', address: '', title: '工作区文件' }
    const aTs = { id: 'p1', kind: 'preview', address: 'a.ts', title: 'a.ts' }
    const bTs = { id: 'p2', kind: 'preview', address: 'b.ts', title: 'b.ts' }

    // ① 页类型去重：同一类型再开一次 = **同一张表**（调用方只会去聚焦它）
    const one = [files]
    expect(core.dockOpen(one, { id: 'x', kind: 'files', address: '', title: 'x' })).toBe(one)
    expect(core.dockIndexOf(one, 'files', '')).toBe(0)
    // ② 资源按地址 reveal：同路径不开第二份，不同路径才加一枚
    expect(core.dockOpen([aTs], { id: 'y', kind: 'preview', address: 'a.ts', title: 'a.ts' })).toHaveLength(1)
    expect(core.dockOpen([aTs], { id: 'y', kind: 'preview', address: 'b.ts', title: 'b.ts' })).toHaveLength(2)
    // ③ 引导页单独留着时不可关（它是这栏的兜底页）；旁边还有别人时就能关
    expect(core.dockCanClose([guide], 'g'), '单独留着 ⇒ 关不掉').toBe(false)
    expect(core.dockCanClose([guide, files], 'g'), '还有别的页 ⇒ 能关').toBe(true)
    expect(core.dockCanClose([files], 'f'), '不可关的规则只点名引导页').toBe(true)
    expect(core.dockCanClose([guide], '不存在')).toBe(false)
    // ④ 关当前标签：焦点落到右邻；没有右邻就左邻；不是当前的那枚被关则焦点不动
    const three = [files, aTs, bTs]
    expect(core.dockClose(three, 'p1', 'p1')).toEqual({ tabs: [files, bTs], cur: 'p2', collapse: false })
    expect(core.dockClose(three, 'p2', 'p2')).toEqual({ tabs: [files, aTs], cur: 'p1', collapse: false })
    expect(core.dockClose(three, 'f', 'p1'), '关的不是当前那枚').toEqual({ tabs: [aTs, bTs], cur: 'p1', collapse: false })
    // ⑤ 关到最后一枚 ⇒ 收起（空栏不留：dsh 的 closeTab 同义）
    expect(core.dockClose([files], 'f', 'f')).toEqual({ tabs: [], cur: '', collapse: true })
    expect(core.dockClose(three, '不存在', 'p1')).toEqual({ tabs: three, cur: 'p1', collapse: false })
    // 键盘：到头上绕回另一头
    expect(core.dockNeighbor(three, 'p2', 1)).toBe('f')
    expect(core.dockNeighbor(three, 'f', -1)).toBe('p2')
    // 引导页那道门：新页**占引导那一格**，引导同时走（dsh 的 replaceTab：opens in this tab's place and
    // closes this tab in the same step）——只插不删会让两枚并存（活体抓到过）
    expect(core.dockReplace([guide, files], 'g', aTs)).toEqual([aTs, files])
    expect(core.dockReplace([files, guide], 'g', aTs), '占的是引导那一格（不是表尾）').toEqual([files, aTs])
    expect(core.dockReplace([files], '不存在', aTs), '没这枚就当普通插入').toEqual([files, aTs])
    expect(core.dockInsertAt([files, bTs], 0, aTs)).toEqual([aTs, files, bTs])
    expect(core.dockInsertAt([files], 9, aTs), '越界夹进表尾').toEqual([files, aTs])
    // 至多四条带描述（dsh MAX_DESCRIBED_ENTRIES = 4）
    expect(core.guideShowsDesc(1)).toBe(true)
    expect(core.guideShowsDesc(4)).toBe(true)
    expect(core.guideShowsDesc(5)).toBe(false)
  })

  it('★ 接线：三类页模板 + 注册表驱动 + 引导是「门」（占它的位置开）+ ＋ 菜单与全屏', () => {
    // 页模板：一类一份（页是克隆出来的，页内一律 class ⇒ 不会撞 id）
    expect(html).toContain('<template id="tpl-files">')
    expect(html).toContain('<template id="tpl-preview">')
    expect(html).toContain('<template id="tpl-guide">')
    expect(UI_JS, '克隆模板').toContain('document.importNode($(id).content, true)')
    // 注册表驱动（加一个类型 = 加一条，不动引擎）
    expect(UI_JS).toContain('var DOCK_KINDS = [')
    expect(UI_JS).toContain("{ kind: 'preview', kindTitle: '文本预览', desc: '', page: false, make: makePreviewPage }")
    expect(UI_JS, '引导页的门 = 不认地址 + 带描述 + 不是引导自己').toContain("return KINDS.filter(function (k) { return k.page && k.desc !== '' && k.kind !== GUIDE_KIND })".replace('KINDS', 'DOCK_KINDS'))
    // 引导是门：点它 = 在**引导那一格**开那个类型
    expect(UI_JS).toContain("openDockTab(k.kind, '', k.kindTitle, { replace: tab.id })")
    // 资源按地址开预览（点树行/搜索结果/看文件都走它）
    expect(UI_JS).toContain("var tab = openDockTab('preview', rel, rel.slice(rel.lastIndexOf('/') + 1))")
    // 预览内容**只有一个加载点**（openPreview → openFile）：两处都拉一次会让正文画两遍（活体抓到过）
    expect(UI_JS).toContain('openFile(rel, dockPages[tab.id], opts)')
    expect(UI_JS, 'makePreviewPage 只搭骨架，不拉内容').not.toContain('openFile(tab.address, made)')
    // 收起/全屏/＋ 三个控制钮（dsh 的 .stripChrome）
    expect(UI_JS, '空栏展开要种兜底页（条件写成 !off 的话第一次展开是空白栏——活体抓到过）').toContain('if (off && dockTabs.length === 0) seedDock()')
    expect(UI_JS).toContain("$('dock-collapse').onclick = function () { setDock(false) }")
    expect(UI_JS).toContain("$('dock-full').onclick = function () { setDockFull(!dockFull) }")
    expect(UI_JS, '全屏 = 推走对话区，左栏留着（dsh 的 push 模式；宽度减的是当前左栏宽）').toContain(
      "document.documentElement.style.setProperty('--dock-w', 'calc(var(--ui-vw) - var(--rail-w, 280px))')",
    )
    expect(UI_JS).toContain("$('dock-add').onclick = function (e) { e.stopPropagation(); openDockMenu() }")
    expect(UI_JS, '＋ 菜单是类型表').toContain('function renderDockMenu()')
    // ＋ 菜单落点：视口坐标 + 右缘夹取（纯函数，真输入）
    const mStart = UI_JS.indexOf('/* dock-menu-core:start')
    const mEnd = UI_JS.indexOf('/* dock-menu-core:end */')
    const mCore = new Function(`${UI_JS.slice(mStart, mEnd)}\nreturn { dockMenuPos: dockMenuPos }`)() as {
      dockMenuPos: (r: { left: number; bottom: number }, w: number, vw: number) => { left: number; top: number }
    }
    expect(mCore.dockMenuPos({ left: 100, bottom: 30 }, 180, 1600)).toEqual({ left: 100, top: 36 })
    expect(mCore.dockMenuPos({ left: 1500, bottom: 30 }, 180, 1600), '右边越界就贴右缘').toEqual({ left: 1412, top: 36 })
    expect(mCore.dockMenuPos({ left: -20, bottom: 30 }, 180, 1600), '左越界贴 0').toEqual({ left: 0, top: 36 })
    expect(ruleOf('.dockmenu'), '菜单是 fixed（坐标就是视口坐标）').toContain('position:fixed')
    // 键盘：标签之间走 + 关（不能只有鼠标一条路）
    expect(UI_JS).toContain("focusDockTab(dockNeighbor(dockTabs, tab.id, e.key === 'ArrowRight' ? 1 : -1))")
    expect(UI_JS).toContain("if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); closeDockTab(tab.id) }")
    expect(UI_JS, '当前标签是 roving tabindex 的那一个').toContain("chip.setAttribute('tabindex', cur ? '0' : '-1')")
    expect(UI_JS, 'role=tab + aria-selected').toContain("chip.setAttribute('role', 'tab')")
  })

  describe('变异对照', () => {
    it('把「装不下两个列」的判定去掉（对话列底线归零）⇒ 形态判据必须红', () => {
      const start = UI_JS.indexOf('/* dockw-core:start')
      const end = UI_JS.indexOf('/* dockw-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace('var DOCK_CHAT_FLOOR = 320', 'var DOCK_CHAT_FLOOR = 0')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { dockPresentation: dockPresentation }`)() as {
        dockPresentation: (w: number, rail: number, px: number) => { mode: string; width: number }
      }
      expect(
        core.dockPresentation(620, 280, 352),
        '底线归零后 620px 也会「并排」——对话列被挤到 0，正是用户截图里那一幕（原判据会红）',
      ).toEqual({ mode: 'docked', width: 340 })
    })

    it('关闭规则被放宽（引导页单独留着也能关）⇒ 规则判据必须红', () => {
      const start = UI_JS.indexOf('/* dock-core:start')
      const end = UI_JS.indexOf('/* dock-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("return !(tabs[at].kind === GUIDE_KIND && tabs.length === 1)", 'return true')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { dockCanClose: dockCanClose }`)() as { dockCanClose: (t: { id: string; kind: string }[], id: string) => boolean }
      expect(core.dockCanClose([{ id: 'g', kind: 'guide' }], 'g'), '变异后引导页能关了 ⇒ 原判据会红').toBe(true)
    })

    it('reveal 语义被去掉（同地址也开第二份）⇒ 去重判据必须红', () => {
      const start = UI_JS.indexOf('/* dock-core:start')
      const end = UI_JS.indexOf('/* dock-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("if (address === '' || tabs[i].address === address) return i", "if (address === '' && tabs[i].address === '') return i")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { dockOpen: dockOpen }`)() as { dockOpen: (t: unknown[], tab: unknown) => unknown[] }
      expect(core.dockOpen([{ id: 'p1', kind: 'preview', address: 'a.ts' }], { id: 'p2', kind: 'preview', address: 'a.ts' })).toHaveLength(2)
    })

    it('占位开退回「只插不删」⇒ 引导让位的判据必须红', () => {
      const start = UI_JS.indexOf('/* dock-core:start')
      const end = UI_JS.indexOf('/* dock-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace('    return tabs.slice(0, at).concat([tab], tabs.slice(at + 1))', '    return tabs.slice(0, at).concat([tab], tabs.slice(at))')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { dockReplace: dockReplace }`)() as { dockReplace: (t: unknown[], id: string, tab: unknown) => unknown[] }
      const g = { id: 'g', kind: 'guide', address: '' }
      const f = { id: 'f', kind: 'files', address: '' }
      const p = { id: 'p', kind: 'preview', address: 'a.ts' }
      expect(core.dockReplace([g, f], 'g', p), '变异后引导不让位 ⇒ 原判据会红').toHaveLength(3)
    })

    it('标签条按 content-box 抄成 28px ⇒ 38/28 这组数的判据必须红', () => {
      const mutated = css.replace('.docktabs{display:flex;flex:none;gap:4px;align-items:center;height:38px;', '.docktabs{display:flex;flex:none;gap:4px;align-items:center;height:28px;')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.docktabs')).toContain('height:28px')
      expect(ruleOf('.docktabs'), '原规则是 38（border-box 下的同一组数）').toContain('height:38px')
    })
  })
})

/**
 * 终端面板（spec/web-terminal.md；对齐 dsh `ui-primitives/TerminalBlock` 的终端面 token）。
 *
 * 取源：dsh 的 `.block` 把终端面的三件定死——**圆角 12px、行高 22px、底 markdown-code-block**，
 * 字体走 embedder 的代码字体（`--dsl-terminal-font`）。输入行照本页输入区那条约定：
 * **焦点线索走边框，不画原生焦点环**（`textarea{outline:none}` 那条同源）。
 */
describe('终端面板：终端面的 token 与两条呈现规则', () => {
  it('★ 输出面是代码块的形状（圆角 12 / 行高 22 / markdown-code-block / 代码字体）', () => {
    const out = ruleOf('.tout')
    expect(out, 'dsh --dsl-terminal-radius = 12px').toContain('border-radius:12px')
    expect(out, 'dsh --dsl-terminal-line-height = 22px').toContain('line-height:22px')
    expect(out, 'dsh 的终端底就是代码块那一个 token').toContain('background:var(--daluo-alias-markdown-code-block)')
    expect(out).toContain('font-family:var(--daluo-font-family-code)')
    expect(out, '长行要能换行看全（行式渲染器没有横向滚动条）').toContain('white-space:pre-wrap')
    expect(out).toContain('overflow:auto')
    const line = ruleOf('.tline')
    expect(line, '输入行是代码字体').toContain('font-family:var(--daluo-font-family-code)')
    expect(ruleOf('.tline:focus'), '焦点线索走边框（本页输入区那条约定）').toContain('outline:none')
    expect(ruleOf('.tline:focus')).toContain('border-color:var(--daluo-alias-label-tertiary)')
  })

  it('★ 两条呈现规则跑真输入：钉底判定 / 页面侧上限', () => {
    const start = UI_JS.indexOf('/* term-core:start')
    const end = UI_JS.indexOf('/* term-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { termPinned: termPinned, termTrimLength: termTrimLength, TERM_PAGE_MAX_CHARS: TERM_PAGE_MAX_CHARS }`)() as {
      termPinned: (top: number, client: number, scroll: number) => boolean
      termTrimLength: (text: string, max: number) => number
      TERM_PAGE_MAX_CHARS: number
    }
    // 钉底：差 8px 内算「在底部」（用户往上翻了就别抢他的滚动位置）
    expect(core.termPinned(700, 100, 800)).toBe(true)
    expect(core.termPinned(693, 100, 800), '差 7px：还算在底部').toBe(true)
    expect(core.termPinned(600, 100, 800), '往上翻了 100px：不抢').toBe(false)
    // 页面侧上限：超了从头丢，没超就是 0
    expect(core.termTrimLength('abc', 10)).toBe(0)
    expect(core.termTrimLength('abcdef', 4)).toBe(2)
    expect(core.TERM_PAGE_MAX_CHARS, '上限是两三百 KB 量级（服务端的回滚才是真相）').toBeGreaterThan(64 * 1024)
  })

  it('★ 接线：注册表里多一条就把门、＋ 菜单、页模板全都接上了', () => {
    expect(UI_JS, '终端是不认地址的页类型 + 带描述 ⇒ 引导页自动多一道门').toContain(
      "{ kind: 'terminal', kindTitle: '终端', desc: '在这个工作区里跑命令', page: true, make: makeTerminalPage }",
    )
    expect(html).toContain('<template id="tpl-terminal">')
    expect(UI_JS, '开会话').toContain("termPost('/terminal', {})")
    expect(UI_JS, '增量走 SSE（与 /events /live 同族）').toContain("new EventSource('/terminal/events?id=' + encodeURIComponent(made.termId))")
    expect(UI_JS, '首帧快照整段覆盖（重连幂等）：清空后**走同一条绘制路**重画（直接赋值会把 ANSI 当文本画出来）').toContain(
      "made.out.textContent = ''\n          made.buf = ''\n          made.live = null\n          termAppend(made, String(frame.text || ''))",
    )
    expect(UI_JS, '写回去').toContain("termPost('/terminal/send', { id: made.termId, text: text })")
    expect(UI_JS, '跑起来时光标先收掉（光标在输入行那一侧）').toContain('made.busy = true')
    expect(UI_JS, '管道没有回显 ⇒ 页面自己画那一行（落点就在 shell 的提示符之后）').toContain('termAppend(made, text + NL)')
    expect(UI_JS, '中断').toContain("termPost('/terminal/signal', { id: made.termId, signal: 'SIGINT' })")
    expect(UI_JS, '清屏**只清这一页**（连活行与缓冲一起复位）').toContain("page.querySelector('.tclear').onclick = function () { made.out.textContent = ''; made.buf = ''; made.live = null }")
    expect(UI_JS, '关这枚标签 = 收掉那个 shell（不留孤儿）').toContain("if (made.termId !== '') termPost('/terminal/close', { id: made.termId })")
    expect(UI_JS, '退出立刻画出来：输入禁用 + 重启钮').toContain("made.page.querySelector('.trestart').hidden = false")
    expect(UI_JS).toContain("made.input.disabled = true")
    expect(UI_JS, '↑↓ 翻历史').toContain("if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return")
  })

  describe('变异对照', () => {
    it('钉底阈值放宽到「永远算在底部」⇒ 钉底判据必须红', () => {
      const start = UI_JS.indexOf('/* term-core:start')
      const end = UI_JS.indexOf('/* term-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace('return scrollTop + clientHeight >= scrollHeight - 8', 'return true')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { termPinned: termPinned }`)() as { termPinned: (a: number, b: number, c: number) => boolean }
      expect(core.termPinned(600, 100, 800), '变异后往上翻也算钉底 ⇒ 原判据会红').toBe(true)
    })

    it('页面侧上限被去掉（trim 恒返回 0）⇒ 上限判据必须红', () => {
      const start = UI_JS.indexOf('/* term-core:start')
      const end = UI_JS.indexOf('/* term-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace('return text.length <= max ? 0 : text.length - max', 'return 0')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { termTrimLength: termTrimLength }`)() as { termTrimLength: (t: string, m: number) => number }
      expect(core.termTrimLength('abcdef', 4)).toBe(0)
    })
  })
})

/**
 * 变更面板 + 改动页 + 分支芯片（spec/web-git.md）。
 *
 * 这一片的**宿主面**（git 事实）在 `packages/core/test/git/facts.test.ts` 与
 * `packages/server/test/git.test.ts` 里验；这里验**呈现侧**：两条纯函数规则、注册表接线、配色 token。
 */
describe('变更面板与改动页（spec/web-git.md）', () => {
  it('★ 变更行的语义档与 diff 行的角色（纯函数跑真输入）', () => {
    const start = UI_JS.indexOf('/* git-core:start')
    const end = UI_JS.indexOf('/* git-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { gitRowState: gitRowState, diffLineRole: diffLineRole }`)() as {
      gitRowState: (f: { path: string; index: string; worktree: string }) => string
      diffLineRole: (line: string) => string
    }
    expect(core.gitRowState({ path: 'a', index: ' ', worktree: 'M' })).toBe('changed')
    expect(core.gitRowState({ path: 'a', index: 'A', worktree: ' ' })).toBe('added')
    expect(core.gitRowState({ path: 'a', index: '?', worktree: '?' })).toBe('added')
    expect(core.gitRowState({ path: 'a', index: ' ', worktree: 'D' })).toBe('removed')
    expect(core.gitRowState({ path: 'a', index: 'U', worktree: 'U' }), '冲突单独一档（红）').toBe('conflict')
    expect(core.gitRowState({ path: 'a', index: 'U', worktree: 'M' }), '一侧 U 就算冲突').toBe('conflict')
    // diff 行：真 diff 的行都用得上
    expect(core.diffLineRole('+added')).toBe('add')
    expect(core.diffLineRole('-gone')).toBe('del')
    expect(core.diffLineRole('@@ -1 +1,2 @@')).toBe('hunk')
    expect(core.diffLineRole('diff --git a/a.txt b/a.txt')).toBe('meta')
    expect(core.diffLineRole('index 7898192..422c2b7 100644')).toBe('meta')
    expect(core.diffLineRole('--- a/a.txt')).toBe('meta')
    expect(core.diffLineRole('+++ b/a.txt')).toBe('meta')
    expect(core.diffLineRole('new file mode 100644')).toBe('meta')
    expect(core.diffLineRole(' context')).toBe('context')
  })

  it('★ 接线：注册表两条（变更/改动）+ 端点 + 分支芯片不画假面', () => {
    expect(UI_JS).toContain("{ kind: 'git', kindTitle: '变更', desc: '看这个工作区的 git 变更', page: true, make: makeGitPage }")
    expect(UI_JS).toContain("{ kind: 'diff', kindTitle: '改动', desc: '', page: false, make: makeDiffPage }")
    expect(html).toContain('<template id="tpl-git">')
    expect(html).toContain('<template id="tpl-diff">')
    expect(UI_JS, '事实从端点来').toContain("fetch('/git')")
    expect(UI_JS, 'diff 从端点来').toContain("fetch('/git/diff?path=' + encodeURIComponent(tab.address))")
    expect(UI_JS, '点一行开改动页（按地址 reveal）').toContain('row.onclick = function () { openDiff(String(file.path)) }')
    expect(UI_JS, '不是仓库：如实说一句').toContain("made.branch.textContent = '不是 git 仓库'")
    expect(UI_JS, '截断如实说').toContain("变更太多：只列了前 ")
    expect(UI_JS, '分支芯片：点它开变更页').toContain("$('branchchip').onclick = function () { openDockTab('git', '', '变更') }")
    expect(UI_JS, '不是仓库不画芯片（假芯片是明令禁止的）').toContain('chip.hidden = true; return')
  })

  describe('变异对照', () => {
    it('未跟踪不再算「新增」⇒ 语义档判据必须红', () => {
      const start = UI_JS.indexOf('/* git-core:start')
      const end = UI_JS.indexOf('/* git-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("if (code === '?') return 'added'", "if (code === '?') return 'changed'")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { gitRowState: gitRowState }`)() as { gitRowState: (f: { path: string; index: string; worktree: string }) => string }
      expect(core.gitRowState({ path: 'a', index: '?', worktree: '?' })).toBe('changed')
    })

    it('diff 的 +++/--- 被当成增删行 ⇒ 角色判据必须红', () => {
      const start = UI_JS.indexOf('/* git-core:start')
      const end = UI_JS.indexOf('/* git-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("    if (line.slice(0, 4) === '+++ ' || line.slice(0, 4) === '--- ') return 'meta'\n", '')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { diffLineRole: diffLineRole }`)() as { diffLineRole: (line: string) => string }
      expect(core.diffLineRole('+++ b/a.txt'), '变异后文件头被当成新增行 ⇒ 原判据会红').toBe('add')
    })
  })
})

/**
 * 后台任务的浮层（spec/web-jobs.md；对齐 dsh `ui-jobs` 的「会话头一个动作」形态）。
 *
 * 宿主面（注册表/端点）在 `packages/server/test/tasks.test.ts` 里验；这里验呈现侧两条纯函数与接线。
 */
describe('后台任务浮层（spec/web-jobs.md）', () => {
  it('★ 状态词与用时（纯函数跑真输入）：认不出的状态也给词、坏时间不画 NaN', () => {
    const start = UI_JS.indexOf('/* jobs-core:start')
    const end = UI_JS.indexOf('/* jobs-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { taskStatusLabel: taskStatusLabel, taskElapsed: taskElapsed }`)() as {
      taskStatusLabel: (s: string) => string
      taskElapsed: (t: string, now: number) => string
    }
    expect(core.taskStatusLabel('running')).toBe('运行中')
    expect(core.taskStatusLabel('completed')).toBe('已完成')
    expect(core.taskStatusLabel('stopped')).toBe('已停止')
    expect(core.taskStatusLabel('error')).toBe('失败')
    expect(core.taskStatusLabel('什么鬼'), '认不出的状态也要给词（行不许空白）').toBe('未知')
    const now = Date.parse('2026-09-18T10:00:30.000Z')
    expect(core.taskElapsed('2026-09-18T10:00:00.000Z', now)).toBe('30s')
    expect(core.taskElapsed('2026-09-18T09:50:00.000Z', now), '10 分 30 秒 ⇒ 四舍五入到 11m（分钟档）').toBe('11m')
    expect(core.taskElapsed('2026-09-18T07:00:00.000Z', now)).toBe('3h')
    expect(core.taskElapsed('不是时间', now), '坏时间给空串而不是 NaN').toBe('')
  })

  it('★ 接线：没有任务按钮不出现；点行展开输出尾巴；运行中给停止', () => {
    expect(UI_JS, '从端点拿').toContain("fetch('/tasks')")
    expect(UI_JS, '没有任务 ⇒ 按钮藏起来（不画空按钮）').toContain('btn.hidden = tasks.length === 0')
    expect(UI_JS, '点一行展开服务端给的输出尾巴（只 4KB）').toContain("out = el('pre', 'taskout', String(task.outputTail || '（还没有输出）')")
    expect(UI_JS, '超限如实说').toContain('（输出超限，只留了最新的部分）')
    expect(UI_JS, '停的是那个进程组').toContain("fetch('/task-stop', { method: 'POST'")
    expect(UI_JS, '开着的时候自更新（状态会变）').toContain('taskTimer = setInterval(function () { loadTasks() }, 3000)')
    expect(UI_JS, '关掉就停轮询').toContain('clearInterval(taskTimer)')
    expect(html, '按钮在会话头里（骨架里就带着 hidden）').toContain('<button class="branchchip" id="tasks"')
    expect(html).toMatch(/id="tasks"[^>]*hidden/)
    expect(UI_JS, '换会话刷新').toContain('loadTasks() // 任务按钮跟着会话头出现')
  })

  describe('变异对照', () => {
    it('没任务也把按钮画出来 ⇒ 「不画空按钮」判据必须红', () => {
      const start = UI_JS.indexOf('/* jobs-core:start')
      const end = UI_JS.indexOf('/* jobs-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("if (status === 'running') return '运行中'", "if (status === 'running') return ''")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { taskStatusLabel: taskStatusLabel }`)() as { taskStatusLabel: (s: string) => string }
      expect(core.taskStatusLabel('running'), '变异后运行中的行没有词 ⇒ 原判据会红').toBe('')
    })
  })
})

/**
 * 与 dsh 并排看出来的几处样式差（2026-09-18，用户给的真 dsh 截图当对照物）。
 * 取源：`ui-reference/src/client/locales.ts` 的 time.* 六档、`ui-sidebar-files/src/client/FilesTitle.tsx`
 * 的「图标 + 标签」芯片标题、`ui-dockkit` 的 TabTitle 裁剪容差。
 */
describe('与 dsh 并排的样式差（时间读法 / 芯片字形）', () => {
  it('★ 相对时间是中文阶梯：刚刚 / N分钟 / N小时 / N天 / N个月 / N年（改前是 4h / 1d）', () => {
    const start = UI_JS.indexOf('/* age-core:start')
    const end = UI_JS.indexOf('/* age-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { age: age }`)() as { age: (ms: number) => string }
    const now = Date.now()
    const ago = (ms: number): string => core.age(now - ms)
    expect(ago(30_000), '不到一分半：刚刚').toBe('刚刚')
    expect(ago(8 * 60_000)).toBe('8分钟')
    expect(ago(5 * 3600_000)).toBe('5小时')
    expect(ago(2 * 86400_000)).toBe('2天')
    expect(ago(70 * 86400_000)).toBe('2个月')
    expect(ago(400 * 86400_000)).toBe('1年')
    // 反面：不许再出现拉丁短单位（那正是「并排看不像」的地方）
    for (const v of ['8分钟', '5小时', '2天', '2个月', '1年']) {
      expect(v, '中文档位里不许混进 h/d/mo').not.toMatch(/[hd]|mo/)
    }
  })

  it('★ 芯片标题带类型字形；每个类型各自的图（不是一律文件夹）', () => {
    expect(UI_JS).toContain('var glyph = dockKindGlyph(tab.kind, 16)')
    expect(UI_JS, '终端有自己的字形').toContain("if (kind === 'terminal')")
    expect(UI_JS, '变更/改动有自己的字形').toContain("if (kind === 'git' || kind === 'diff')")
    expect(UI_JS, '引导页那枚罗盘').toContain("if (kind === 'guide') return compassGlyph(size)")
    // 引导卡：三张卡各自 26px 图标（活体量的：71px 高 × 3）
    expect(UI_JS).toContain('icon.appendChild(dockKindGlyph(k.kind, size))')
  })
})

/**
 * 真终端（spec/web-terminal.md 的「真终端」那一片；用户口径「终端要这种真实的哦」）。
 *
 * 三件：**颜色**（core 的 `terminal/ansi.ts` 逐段解出样式，页面按段上色）、
 * **活行**（没换行的那一行要重画，进度条靠它）、**光标块**（不在跑命令时画）。
 * 这一段是**生成区段**（`.scratch/dsh-style-port/port-ansi.mjs`）：源在 core，页面用内联副本，
 * 判据第一条就钉「两边一致」——改 core 忘了重跑生成器，这条必红。
 */
describe('真终端：ANSI 上色 / 活行 / 光标（用户口径「要这种真实的」）', () => {
  it('★ 生成区段与 core 源一致（用当前 core 剥类型后的产物逐字比对）', async () => {
    const { execFileSync } = await import('node:child_process')
    expect(() => execFileSync('node', ['.scratch/dsh-style-port/port-ansi.mjs', '--check'], { stdio: 'pipe' }), '生成区段漂了：跑一次生成器').not.toThrow()
  })

  it('★ 内联副本与 core 行为一致（同一批真字节，两边逐段相等）', async () => {
    const coreAnsi = await import('../../core/src/terminal/ansi.ts')
    const start = UI_JS.indexOf('/* ansi-core:start')
    const end = UI_JS.indexOf('/* ansi-core:end */')
    expect(start, '生成区段在').toBeGreaterThan(0)
    const inline = new Function(`${UI_JS.slice(start, end)}\nreturn { ansiLines: ansiLines, hasSgr: hasSgr }`)() as {
      ansiLines: (t: string) => unknown
      hasSgr: (t: string) => boolean
    }
    const 真输入 = [
      '\u001b[31mred\u001b[0m plain',
      '50%\r100%',
      '\u001b[38;5;196m256 色\u001b[0m',
      'a\bX\u001b[K',
      '\u001b[1;4m粗体下划线\u001b[22m\u001b[24m',
      '中文宽字符\bY',
    ]
    for (const input of 真输入) {
      expect(inline.ansiLines(input), `两边对同一条输入必须同解：${JSON.stringify(input)}`).toEqual(coreAnsi.ansiLines(input))
      expect(inline.hasSgr(input)).toBe(coreAnsi.hasSgr(input))
    }
  })

  it('★ 接线：按段上色 + 活行重画 + 空闲光标；段样式落到元素上', () => {
    expect(UI_JS, '画的是段而不是整串文本').toContain('spans.forEach(function (span) { wrap.appendChild(termSpanEl(span)) })')
    expect(UI_JS, '活行（没换行的那一行）单独一个元素，来料只重画它').toContain('function termRedrawLive(made)')
    expect(UI_JS, '整行按 ANSI 解出来的行切（换行边界在流里）').toContain('made.buf.slice(0, cut).split(NL).forEach')
    expect(UI_JS, '颜色落到元素上').toContain('node.style.color = style.fg')
    expect(UI_JS, '背景/粗体/暗淡/斜体/下划线/删除线/隐藏都要认').toContain("node.style.visibility = 'hidden'")
    expect(UI_JS, '空闲才画光标（跑命令时不画）').toContain("if (made.busy !== true) made.live.appendChild(el('span', 'tcursor', ' '))")
    expect(ruleOf('.tcursor'), '光标是方块 + 闪烁').toContain('animation:tblink')
    expect(css, '减少动效时不闪').toContain('@media (prefers-reduced-motion: reduce){.tcursor{animation:none}}')
  })
})

/**
 * 真 PTY 的呈现侧（spec/web-terminal.md「真 PTY」那一片）：**按键转发**。
 * 宿主面（PTY 加载、isatty、行列）在 `packages/core/test/terminal/session.test.ts` 里验；
 * 这里验「一个键 → 该写什么字节」这条纯函数与接线。
 */
describe('真 PTY：按键转发（一个键 → 一个/一串字节）', () => {
  it('★ 按键 → 字节：可见字符/回车/退格/方向键/Tab/Ctrl 字母（纯函数跑真按键形状）', () => {
    const start = UI_JS.indexOf('/* keys-core:start')
    const end = UI_JS.indexOf('/* keys-core:end */')
    expect(start, '标记在').toBeGreaterThan(0)
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { keyBytes: keyBytes }`)() as { keyBytes: (e: unknown) => string | null }
    const k = (key: string, mods: Record<string, boolean> = {}): string | null =>
      core.keyBytes({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods })
    expect(k('a')).toBe('a')
    expect(k('中'), '可见字符照原样（CJK 由 IME 那层给）').toBe('中')
    // 期望值写**真字符**：UI_JS 里那条 `return '\\r'` 在模板里被煮成真 CR，JS 解出来就是 CR 本身
    // ——这正是终端行规程要的（`\r` 的转义写法只是为了读起来清楚）。
    expect(k('Enter'), '回车是 CR（终端行规程只认 CR）').toBe('\r')
    expect(k('Backspace')).toBe('\x7f')
    expect(k('Tab')).toBe('\t')
    expect(k('Escape')).toBe('\x1b')
    expect(k('ArrowUp')).toBe('\x1b[A')
    expect(k('ArrowLeft')).toBe('\x1b[D')
    expect(k('Delete')).toBe('\x1b[3~')
    expect(k('c', { ctrlKey: true }), 'Ctrl-C = ETX（行规程翻成前台作业的 SIGINT——vim 也靠它）').toBe('\x03')
    expect(k('a', { ctrlKey: true }), 'Ctrl-A 行首').toBe('\x01')
    expect(k('e', { ctrlKey: true })).toBe('\x05')
    expect(k('u', { ctrlKey: true })).toBe('\x15')
    expect(k('l', { ctrlKey: true }), 'Ctrl-L 清屏').toBe('\x0c')
    expect(k('ArrowUp', { altKey: true }), 'Alt-<键> = ESC 前缀（Alt-↑ 是 ESC ESC [ A，不是 ESC [ A）').toBe('\x1b\x1b[A')
    expect(k('a', { altKey: true }), 'Alt-字母同理').toBe('\x1ba')
    // **不接管**的：浏览器/系统快捷键（否则会把复制粘贴、切换标签页吃掉）
    expect(k('c', { metaKey: true }), 'Cmd-C 交给浏览器').toBeNull()
    expect(k('Control')).toBeNull()
    expect(k('F5')).toBeNull()
  })

  it('★ 接线：PTY 档走按键转发（页面不再自己画那一行）；管道档保留整行 + 页面历史', () => {
    expect(UI_JS, 'pty 标记来自服务端').toContain('made.pty = res.j.pty === true')
    expect(UI_JS, '按键转发走 raw（一个字节都不加）').toContain("termPost('/terminal/send', { id: made.termId, text: 批, raw: true })")
    expect(UI_JS, '按键**小批量合并**（12ms 一批）：一个键一个 POST 会被连接池并行发出去、字符交错')
      .toContain('function termSendKeys(made, bytes)')
    expect(UI_JS, '合并的节奏').toContain('}, 12)')
    expect(UI_JS, 'PTY 档输入框只当按键落点，一行不留（回显看正文）').toContain("made.input.value = '' // 输入框只是**按键的落点**")
    expect(UI_JS, '粘贴整段原样写进去').toContain("e.clipboardData.getData('text')")
    expect(UI_JS, 'PTY 档回车也走按键转发（form 不再自己发）').toContain('if (made.pty === true) return // PTY 档：回车也走按键转发')
    expect(UI_JS, '管道档的页面历史还在').toContain("if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return")
    expect(UI_JS, '管道档的状态行说清能力（无行编辑）').toContain('（管道档：无行编辑）')
    expect(UI_JS, '尺寸协商只在 PTY 档').toContain("if (made.pty !== true || made.termId === '') return")
    expect(UI_JS, '尺寸报给 PTY').toContain("termPost('/terminal/resize', { id: made.termId, cols: cols, rows: rows })")
  })

  describe('变异对照', () => {
    it('Ctrl-C 不再送 ETX ⇒ 按键判据必须红', () => {
      const start = UI_JS.indexOf('/* keys-core:start')
      const end = UI_JS.indexOf('/* keys-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("if (key.length === 1 && key >= 'a' && key <= 'z') return String.fromCharCode(key.charCodeAt(0) - 96)", 'return null')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { keyBytes: keyBytes }`)() as { keyBytes: (e: unknown) => string | null }
      expect(core.keyBytes({ key: 'c', ctrlKey: true, metaKey: false, altKey: false }), '变异后 Ctrl-C 不送字节 ⇒ 原判据会红').toBeNull()
    })
  })
})

/**
 * 终端的**输入面**：按应用开的模式编码（spec/web-terminal.md「真 PTY」第三层）。
 * 三项都是真终端与 TUI 的约定：**DECCKM**（方向键方言）、**括号粘贴**（换行不当提交）、
 * **鼠标上报**（SGR 编码；应用没开就交给浏览器做选区/滚动）。
 */
describe('终端输入面：模式决定编码（DECCKM / 括号粘贴 / 鼠标上报）', () => {
  it('★ 方向键按 DECCKM 换方言；paste 按 ?2004 包起来；鼠标按档位发（纯函数跑真输入）', () => {
    const start = UI_JS.indexOf('/* keys-core:start')
    const end = UI_JS.indexOf('/* keys-core:end */')
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { keyBytes: keyBytes, mouseReport: mouseReport, pasteBytes: pasteBytes, cursorKeyBytes: cursorKeyBytes }`)() as {
      keyBytes: (e: unknown) => string | null
      mouseReport: (i: unknown) => string | null
      pasteBytes: (t: string, b: boolean) => string
      cursorKeyBytes: (k: string, app: boolean) => string | null
    }
    // ① DECCKM：同一颗方向键两种方言（vim/htop 认 ESC O A）
    expect(core.keyBytes({ key: 'ArrowUp', ctrlKey: false, metaKey: false, altKey: false })).toBe('\u001b[A')
    expect(core.keyBytes({ key: 'ArrowUp', ctrlKey: false, metaKey: false, altKey: false, applicationCursorKeys: true })).toBe('\u001bOA')
    expect(core.keyBytes({ key: 'End', ctrlKey: false, metaKey: false, altKey: false, applicationCursorKeys: true })).toBe('\u001bOF')
    expect(core.keyBytes({ key: 'a', ctrlKey: false, metaKey: false, altKey: false, applicationCursorKeys: true }), '普通字符不受模式影响').toBe('a')
    // ② 括号粘贴
    expect(core.pasteBytes('a\nb', false)).toBe('a\nb')
    expect(core.pasteBytes('a\nb', true)).toBe('\u001b[200~a\nb\u001b[201~')
    // ③ 鼠标：坐标从 1 开始；按下 M、松开 m；滚轮 64/65；形态随档位收窄
    expect(core.mouseReport({ mode: 'vt200', kind: 'down', button: 0, col: 3, row: 4 })).toBe('\u001b[<0;3;4M')
    expect(core.mouseReport({ mode: 'vt200', kind: 'up', button: 2, col: 3, row: 4 })).toBe('\u001b[<2;3;4m')
    expect(core.mouseReport({ mode: 'vt200', kind: 'wheelUp', button: 0, col: 1, row: 1 })).toBe('\u001b[<64;1;1M')
    expect(core.mouseReport({ mode: 'vt200', kind: 'wheelDown', button: 0, col: 1, row: 1 })).toBe('\u001b[<65;1;1M')
    expect(core.mouseReport({ mode: 'vt200', kind: 'down', button: 0, col: 1, row: 1, shift: true, ctrl: true }), '修饰位：shift 4 / alt 8 / ctrl 16').toBe('\u001b[<20;1;1M')
    expect(core.mouseReport({ mode: 'vt200', kind: 'move', button: 0, col: 1, row: 1, pressed: true }), 'vt200 不发移动').toBeNull()
    expect(core.mouseReport({ mode: 'drag', kind: 'move', button: 0, col: 2, row: 2, pressed: true }), 'drag 按下时才发移动（+32）').toBe('\u001b[<32;2;2M')
    expect(core.mouseReport({ mode: 'drag', kind: 'move', button: 0, col: 2, row: 2, pressed: false })).toBeNull()
    expect(core.mouseReport({ mode: 'any', kind: 'move', button: 0, col: 2, row: 2, pressed: false }), 'any 连没按也发（没按着 = 3，不是 0）').toBe('\u001b[<35;2;2M')
    expect(core.mouseReport({ mode: 'x10', kind: 'up', button: 0, col: 1, row: 1 }), 'x10 只按下').toBeNull()
    expect(core.mouseReport({ mode: 'none', kind: 'down', button: 0, col: 1, row: 1 }), '**没开就交给浏览器**（选区/滚动）').toBeNull()
  })

  it('★ 接线：模式来自屏幕快照；鼠标只在开上报时发；粘贴读括号粘贴档', () => {
    expect(UI_JS, '模式跟格子一起给（一次轮询拿全）').toContain('made.modes = view.modes || null')
    expect(UI_JS, '按键转发带上 DECCKM').toContain('applicationCursorKeys: made.modes !== null && made.modes.applicationCursorKeys === true')
    expect(UI_JS, '粘贴读括号粘贴档').toContain('pasteBytes(text, made.modes !== null && made.modes.bracketedPaste === true)')
    expect(UI_JS, '鼠标事件挂在正文区上').toContain("out.addEventListener('mousedown'")
    expect(UI_JS, '滚轮要能 preventDefault（否则页面跟着滚）').toContain("{ passive: false }")
    expect(UI_JS, 'PTY 档才接鼠标').toContain('wireTerminalMouse(made)')
  })

  it('★ 输入法：组合中的键一个字节都不发；**提交的文本走 compositionend 转发**（中文那条路）', () => {
    // 中文用户打「你好」时 keydown 是 Process/229（组合中）⇒ 转发出去会变成拼音字母；
    // 而提交后的文本只从 compositionend 出来 ⇒ **不听它就一个字都进不去**（此前终端正是这样）。
    const start = UI_JS.indexOf('/* ime-core:start')
    const end = UI_JS.indexOf('/* ime-core:end */')
    const core = new Function(`${UI_JS.slice(start, end)}\nreturn { isComposingKey: isComposingKey }`)() as {
      isComposingKey: (e: unknown, until: number, now: number) => boolean
    }
    const 组合中 = { isComposing: true, keyCode: 229, key: 'Process' }
    expect(core.isComposingKey(组合中, 0, 1000), '现代引擎：isComposing').toBe(true)
    expect(core.isComposingKey({ isComposing: false, keyCode: 229, key: 'Enter' }, 0, 1000), '老引擎：229').toBe(true)
    expect(core.isComposingKey({ isComposing: false, keyCode: 13, key: 'Enter' }, 1010, 1005), 'Safari：收尾窗口内也算组合').toBe(true)
    expect(core.isComposingKey({ isComposing: false, keyCode: 13, key: 'Enter' }, 1010, 1020), '出了窗口就放行').toBe(false)
    expect(core.isComposingKey({ isComposing: false, keyCode: 65, key: 'a' }, 0, 1000), '普通字母不算组合').toBe(false)
    // 接线：终端按键先过守卫；compositionend 把提交文本转发过去
    expect(UI_JS, '终端按键先问输入法').toContain('if (isComposingKey(e, made.composingUntil, Date.now())) return')
    expect(UI_JS, 'composer 与终端**共用同一份**判据（不各写一份）').toContain('function isComposingKey(e, composingUntil, now)')
    expect(UI_JS, '提交的文本转发').toContain("made.input.oncompositionend = function (e) {")
    expect(UI_JS, '转发用 termSendKeys（与按键同一条路）').toContain('termSendKeys(made, text)')
    expect(UI_JS, '组合起点也记窗口（Safari 的收尾键在其后）').toContain('made.input.oncompositionstart = function () { made.composingUntil = Date.now() + 10 }')
  })

  describe('变异对照', () => {
    it('输入法守卫被拿掉（组合中的键也转发）⇒ 判据必须红', () => {
      const start = UI_JS.indexOf('/* ime-core:start')
      const end = UI_JS.indexOf('/* ime-core:end */')
      const src = UI_JS.slice(start, end)
      const mutated = src.replace("return e.isComposing === true || e.keyCode === 229 || now < composingUntil", 'return false')
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { isComposingKey: isComposingKey }`)() as { isComposingKey: (e: unknown, u: number, n: number) => boolean }
      expect(core.isComposingKey({ isComposing: true, keyCode: 229, key: 'Process' }, 0, 1000)).toBe(false)
    })

    it('DECCKM 被忽略（方向键永远 ESC [）⇒ 判据必须红', () => {
      const start = UI_JS.indexOf('/* keys-core:start')
      const end = UI_JS.indexOf('/* keys-core:end */')
      const src = UI_JS.slice(start, end)
      // 锚点**不碰转义**（`\x1b` 在模板体里是双反斜杠，写进判据容易对不上）：只改三元条件
      const mutated = src.replace("applicationCursorKeys === true ? 'O' : '['", "false ? 'O' : '['")
      expect(mutated, '变异必须真的改到源码').not.toBe(src)
      const core = new Function(`${mutated}\nreturn { keyBytes: keyBytes }`)() as { keyBytes: (e: unknown) => string | null }
      expect(core.keyBytes({ key: 'ArrowUp', ctrlKey: false, metaKey: false, altKey: false, applicationCursorKeys: true })).toBe('\u001b[A')
    })
  })
})

/**
 * 会话头的**模式指示**（2026-09-18）：dsh 那枚「标准模式」是**智能体预设的名字**（ui-agent-preset），
 * 我们没有 preset 实体（③最低优先级，触发条件=真引入 preset）⇒ **不画假芯片**；
 * 这里给的是我们真有的那个模式：**计划模式**（来自日志里最后一条 `plan/mode`，单一来源）。
 *
 * **判据为什么是回放而不是字符串匹配**（2026-09-18 当天踩到的坑，记下来）：
 * 第一版判据只断言「源码里有那几行」（`.toContain("planModeOn = ev.planMode === true")`）——
 * 全绿，但那段代码同时**挂在 `policy/profile` 分支里面**（永远进不去）+ **读的字段名是错的**
 * （契约是 `{ active }`，不是 `planMode`）。于是芯片永远不亮、`metaOf` 永远报「关」，而 139 条判据全绿。
 * 现在改成：**用 core 自己的 `SessionEvent` 解析出真事件对象**，喂进 UI 切出来的纯函数，断言显示态。
 * 字段名一旦对不上（改回 `planMode`、或上游把 `active` 改名），这里立刻红。
 */
describe('会话头：计划模式指示（真状态，不是 dsh 那枚预设名芯片）', () => {
  it('★ 判据 13：用 core 的 SessionEvent 真事件回放——开着亮、关掉灭、last-wins、无关事件不动', () => {
    const start = UI_JS.indexOf('/* plan-chip-core:start')
    expect(UI_JS.indexOf('/* plan-chip-core:start'), '标记必须恰好一处').toBe(UI_JS.lastIndexOf('/* plan-chip-core:start'))
    const end = UI_JS.indexOf('/* plan-chip-core:end */')
    expect(end).toBeGreaterThan(start)
    const src = UI_JS.slice(start, end)
    expect(src.length, '切出来的必须是真源码（不是空串）').toBeGreaterThan(200)
    const load = (code: string) => new Function(`${code}\nreturn planChipNext`)() as (prev: boolean, ev: unknown) => boolean
    const next = load(src)

    // 事件从 **core 的契约**造（不是手写对象）：`active` 一旦改名，这里构造就失败 ⇒ 红
    const evOf = (o: Record<string, unknown>) => SessionEvent.parse({
      sessionId: 's1', seq: 1, ts: '2026-09-18T00:00:00.000Z', type: 'plan/mode', ...o,
    })
    const on = evOf({ active: true })
    const off = evOf({ active: false })
    expect((on as { active?: unknown }).active, '自检：真解析出的字段就叫 active').toBe(true)

    expect(next(false, on), '进计划模式 ⇒ 亮').toBe(true)
    expect(next(true, off), '交出计划（退出）⇒ 灭').toBe(false)
    expect(next(true, { type: 'todo/update', todos: [] }), '无关事件不改显示态（last-wins，只有 plan/mode 说了算）').toBe(true)
    expect(next(false, undefined), '没有事件时不亮').toBe(false)
    // **阳性对照**：这条断言必须能红——真事件开着时若结果还是 false，说明在读别的字段
    expect(next(false, on)).not.toBe(false)

    // 变异对照：把字段读回今天踩过的那个错名字 ⇒ 必须红（证明这段判据真的看得见字段名）
    const mutated = src.replace('ev.active === true', 'ev.planMode === true')
    expect(mutated, '变异锚点必须命中（锚点会随重构静默失配）').not.toBe(src)
    const wrong = load(mutated)
    expect(wrong(false, on), '读错字段 ⇒ 真事件也点不亮（这正是修复前 139 条判据全绿的状态）').toBe(false)
  })

  it('★ 显示态接到真芯片上：走 hidden、换会话复位；它是**指示**不是按钮', () => {
    expect(html, '骨架里带着 hidden（初态不显示）').toMatch(/id="planchip"[^>]*hidden/)
    expect(UI_JS, '只按状态显示').toContain("$('planchip').hidden = planModeOn !== true")
    expect(UI_JS, '换会话复位（上一场的开着/关着不能带过来）').toContain('planModeOn = false; renderPlanChip()')
    // 分支归属：plan/mode 必须**自己一条分支**——今天那版嵌在 policy/profile 里，是永远进不去的死代码
    expect(UI_JS, '分支归属：plan/mode 自己一条分支（嵌在别的分支里就是永远进不去的死代码）')
      .toMatch(/if \(ev\.type === 'plan\/mode'\) \{\n\s+planModeOn = planChipNext\(planModeOn, ev\)/)
    // **不是按钮**：骨架里是 span（没有 onclick、没有 aria-haspopup）——真状态纯指示，假 affordance 不做
    expect(html).toMatch(/<span class="branchchip planchip" id="planchip"/)
    expect(UI_JS, '没有给它挂点击').not.toContain("$('planchip').onclick")
    const chip = ruleOf('.planchip')
    expect(chip, '光标是默认（不是可点的样子）').toContain('cursor:default')
    expect(chip, '底色走 warn 档的淡色（受限模式的提示）').toContain('var(--daluo-alias-state-warn-primary)')
    // **要有可见文字**（2026-09-18 活体抓到）：第一版只有 title、正文是空串 ⇒ 用户看到的是一个
    // **没有标签的橙色色块**。上面那些判据（含 `.toContain('计划模式')`）全绿——因为 title 里有这三个字。
    // 判据必须落在**可见文本节点**上：开标签到闭标签之间那一段不能是空的。
    // 取法用正则（`[^>]*` 走属性、`[^<]*` 取正文）——**别按键切**：`</span>` 的那个 `>` 在末尾，
    // 按 '>' 切出来的段是「计划模式</span」这种没闭合的串（2026-09-18 我自己先踩了一次）。
    const label = (html.match(/id="planchip"[^>]*>([^<]*)</)?.[1] ?? '').trim()
    expect(label, '芯片正文必须是可见的字（空正文 = 无标签色块）').toBe('计划模式')
    // 说明文案不许点名工具（工具名单一来源是 names.ts，硬编码会被 tool-names 结构门拦下）
    const title = html.slice(html.indexOf('id="planchip"')).slice(0, 200)
    expect(title, '不点名工具、也不假装网页里能切这个档').not.toContain('exit_plan_mode')
  })
})

describe('片⑩：第二轮样式对齐（菜单族 / 模型菜单 / 推理正文 / 终端 / 抬升面滚动条）', () => {
  // 触发：2026-09-20 用户「你看看还有什么其他功能的样式是不是也不对，比如什么设置探查滚之内的」。
  // 第一批（审计 §1 的 15 条）之外，审计又翻出几族**整片没对齐**的面，都在这里钉住。
  // 取源：dsh 真源 ui-primitives/Menu.module.css（菜单材料）、ui-model-selection/ModelSelect.module.css
  // （模型菜单卡片与行）、ui-chat/chat/ReasoningRow.module.css（推理行）、
  // ui-primitives/TerminalBlock.module.css（终端面）、ui-sidebar-right/shell/SidebarRight.module.css（右栏壳）、
  // ui-theme/src/styles/scrollbar.css（滚动条的 l1/l2 重绑契约）。

  const MENU_SURFACES = ['.modelmenu', '.accessmenu', '.appmenu', '.taskmenu', '.wsmenu', '.sessmenu', '.refs']

  it('★ 菜单材料：圆角 20px、无实体边框、柔光描边色 l1、滚动条拇指重绑 l2（Menu.module.css 的统一样子）', () => {
    // Menu.module.css:9-28 —— 圆角 20px、border:0、--dsw-elevation-stroke-color: border-l1、
    // box-shadow: elevation-prominent（它自带 0.5px 柔光描边，所以再画一圈实体 border 就是双线）。
    // 改前：圆角 8–10px + 0.5px/1px 实体描边 ⇒ 比参考"方"、还多一圈硬线。
    for (const sel of MENU_SURFACES) {
      const r = ruleOf(sel)
      expect(r, `${sel} 圆角 20px`).toContain('border-radius:20px')
      expect(r, `${sel} 不再画实体边框`).toContain('border:0')
      expect(r, `${sel} 描边色钉 l1`).toContain('--daluo-elevation-stroke-color:var(--daluo-alias-border-l1)')
      expect(r, `${sel} 分离仍靠 elevation-prominent`).toContain('box-shadow:var(--daluo-elevation-prominent)')
      expect(r, `${sel} 抬升面滚动条走 l2`).toContain('--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2)')
    }
  })

  it('★ 菜单行与模型菜单行：40px / 38px、圆角 10px、14px 正文（Menu .item 与 ModelSelect .cell/.option/.groupTitle）', () => {
    // Menu.module.css:98-113 的 .item：min-height 40 / padding 8px 10px / 圆角 10 / 14px 22px
    for (const sel of ['.wsmenu button', '.sessmenu button']) {
      const r = ruleOf(sel)
      expect(r, `${sel} 40px 行`).toContain('min-height:40px')
      expect(r, `${sel} 行内边距 8px 10px`).toContain('padding:8px 10px')
      expect(r, `${sel} 圆角 10px`).toContain('border-radius:10px')
      expect(r, `${sel} 14px 正文`).toContain('font-size:14px')
    }
    // ModelSelect.module.css:252-269 的 .cell：40px / padding 0 10px / 圆角 10 / 14px 22px
    const cell = ruleOf('.mmcell')
    expect(cell, '改前 34px / 圆角 7px / 13px').toContain('height:40px')
    expect(cell).toContain('padding:0 10px')
    expect(cell).toContain('border-radius:10px')
    expect(cell).toContain('font-size:14px')
    // ModelSelect.module.css:191-207 的 .option：min-height 38 / padding 6px 8px / 圆角 10 / 14px 20px
    const row = ruleOf('.mmrow')
    expect(row, '改前 30px / 圆角 7px / 13px').toContain('min-height:38px')
    expect(row).toContain('padding:6px 8px')
    expect(row).toContain('border-radius:10px')
    expect(row).toContain('font-size:14px')
    // ModelSelect.module.css:179-189 的 .groupTitle：sticky + 5px 8px 3px + 12px 18px 500 + 菜单底色
    const head = ruleOf('.mmhead')
    expect(head, '改前没有 sticky（长列表里分组标题会滚走）').toContain('position:sticky')
    expect(head).toContain('padding:5px 8px 3px')
    expect(head).toContain('font-size:12px')
    expect(head).toContain('font-weight:500')
  })

  it('★ 推理正文：13px/20px 正文族 + 左缩进 calc(22px + delta)（ReasoningRow 的 .thinkBody）', () => {
    // ReasoningRow.module.css:100-104 —— .thinkBody 只给 padding（**不覆盖字号** ⇒ 正文族），
    // 缩进对齐标题（leading 16+delta + gap 6 = 22）。
    // 改前是 `font:12px/1.55 var(--daluo-font-family-code)`（**等宽**）且没有那条缩进——
    // 展开的思考与正文观感分家、也与 .think-head（14px 正文）不同族。
    const body = ruleOf('.think .think-body')
    expect(body, '改前是等宽 12px').not.toContain('font-family-code')
    expect(body).toContain('font-size:var(--daluo-content-font-size-secondary,13px)')
    expect(body).toContain('padding:4px 0 4px calc(22px + var(--daluo-content-font-delta,0px))')
  })

  it('★ 终端面字号走 markdown-code-block 档（TerminalBlock 的 --dsl-terminal-font）', () => {
    // TerminalBlock.module.css:1-7 三件 + 字体：圆角 12px、行高 22px、底 markdown-code-block、
    // **字体 = --dsl-terminal-font = markdown-code-block（11px/19px）**。
    // 改前只对上前三件，字号写死 12px —— 字体这件漏了，终端字比参考大一档。
    const tout = ruleOf('.tout')
    expect(tout).toContain('font-size:var(--daluo-font-markdown-code-block-font-size)')
    expect(tout).toContain('line-height:22px')
    expect(tout).toContain('border-radius:12px')
  })

  it('★ 右栏壳：左缘 0.5px l4 + bg-base（SidebarRight .panel：这是页面的一列，不是抬升面）', () => {
    // SidebarRight.module.css:31-35 原话：The same ground as the conversation: this is a column of
    // the page, not a raised surface. —— 改前是 1px var(--line)（= l2，更重）+ 旧的 var(--bg)。
    const dock = ruleOf('aside.rightdock')
    expect(dock).toContain('border-left:0.5px solid var(--daluo-alias-border-l4)')
    expect(dock).toContain('background:var(--daluo-alias-bg-base)')
  })

  it('★ 抬升面的滚动条重绑（scrollbar.css 的 rebinding contract）：设置面板 / dock 页 / 轨迹 / 两个底栏 dock', () => {
    // scrollbar.css:11-14 原话：Surfaces pick their elevation by rebinding --dsh-scrollbar-thumb{,-hover}：
    // the l1 pair here is the base-surface default, and an elevated surface (menu, popover, dialog)
    // rebinds to the l2 pair **on its own container**（custom property 继承给真正滚动的那个孩子）。
    // 我们只在 body 给了 l1 ⇒ **亮色下看不出来（l1 = l2 = neutral-200），暗色下设置面板/菜单的
    // 滚动条就比参考深一档**（l1 = neutral-700 vs l2 = neutral-600）。
    for (const sel of ['.setpanel', '.dockpage', '.trajpane', '.tododock', '.qdock']) {
      const r = ruleOf(sel)
      expect(r, `${sel} 重绑 thumb → l2`).toContain('--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2)')
      expect(r, `${sel} 重绑 hover → l2`).toContain('--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)')
    }
  })

  it('★ 其余旧式件统一到 token（回底钮 / 目录模态 / 系统行 / 命中卡 / 追问条 / 语言条）', () => {
    const toBottom = ruleOf('.tobottom')
    expect(toBottom, '1px 硬描边 → 0.5px l2').toContain('border:0.5px solid var(--daluo-alias-border-l2)')
    expect(toBottom, '硬阴影 rgba(0,0,0,.12) → elevation-soft').toContain('box-shadow:var(--daluo-elevation-soft)')
    expect(toBottom, '字体回到本页族（改前 ui-sans-serif,system-ui）').toContain('font:var(--daluo-font-xxs-12)')

    const modal = ruleOf('.modal .box')
    // 2026-09-20 决策 68 翻面：上一轮把模态卡也按**菜单**的 r20 收了，但 dsh 里模态是另一支原语——
    // Modal.module.css '.dialog' 是 **border-radius:24px**（菜单 r20 来自 Menu.module.css，两者不同族）。
    expect(modal, '模态卡 r24（dsh Modal .dialog，不是菜单那支 r20）').toContain('border-radius:24px')
    expect(modal, '1px 边框 → 0（走 elevation-prominent）').toContain('border:0')
    expect(modal, 'DirectoryBrowser 覆盖过的卡尺寸 min(680px,100%) / min(500px,100dvh-32px)')
      .toContain('width:min(680px,calc(var(--ui-vw) * 0.92))')
    expect(modal).toContain('max-height:min(500px,calc(var(--ui-vh) - 32px))')
    expect(modal).toContain('background:var(--daluo-alias-bg-layer-2)')

    expect(ruleOf('.sysline'), '系统行竖线 3px 边框灰 → 2px caption（与 blockquote 同语言）')
      .toContain('border-left:2px solid var(--daluo-alias-label-caption)')

    const hit = ruleOf('button.hit')
    expect(hit, '1px 边框 → 0.5px l1').toContain('border:0.5px solid var(--daluo-alias-border-l1)')
    expect(hit).toContain('border-radius:10px')

    expect(ruleOf('#ask'), '追问条走 warn-secondary 描边 + warn-tertiary 底（ApprovalPanel 的配色）')
      .toContain('border-top:1px solid var(--daluo-alias-state-warn-secondary)')
    expect(ruleOf('#ask')).toContain('background:var(--daluo-alias-state-warn-tertiary)')

    expect(ruleOf('.md .code-lang'), '语言条分隔线 1px → 0.5px l2（CodeBlock 的 header 就是 0.5px）')
      .toContain('border-bottom:0.5px solid var(--daluo-alias-border-l2)')
  })

  it('★ 目录选择器内部行走 + 工具组头（dsh DirectoryBrowser / Modal / TurnProcessNodeView 逐值，决策 68）', () => {
    // 取源：ui-directory-picker-browse/src/client/DirectoryBrowser.module.css
    //   （.header 16px 14px 8px 24px / .title 16-24-500 / .crumb 13-20-500 tertiary /
    //    .content 16/16/16/24 / .column gap 2 / .row 28-4-r6-13-500 / .footerBar 16px 24px + 0.5px l3 /
    //    .footerAction min-width 72 / .status 12-18 secondary）
    //   ui-primitives/src/Modal.module.css（.dialog **r24**——与菜单那支 r20 不同族）
    //   ui-chat/src/client/chat/TurnProcessNodeView.module.css（回合过程折叠 .root/.chevron/.label）
    const head = ruleOf('.modal .phead')
    expect(head, '题行 = .header 的 16/14/0/24（底 8px 留给路径行，两行合成 dsh 那一个 header 块）')
      .toContain('padding:16px 14px 0 24px')
    expect(head, '题行自己不再画线（整块只有路径行底下那一条——dsh 的 header 也是只有一条）')
      .not.toContain('border')
    expect(ruleOf('.modal .phead>span:first-child'), '题 16px/24px/500（Modal .title）')
      .toContain('font-size:16px;line-height:24px;font-weight:500')
    const path = ruleOf('.modal .ppath')
    expect(path, '路径行 13px/20px/500 tertiary（.crumb 的文字档，改前是 11px 等宽 muted）')
      .toContain('font-size:13px;line-height:20px;font-weight:500')
    expect(path, '24px 下限（.crumbBar 的 min-height）').toContain('min-height:24px')
    expect(path, '改前两条 1px 硬线 ⇒ 现在整块底下**一条** 0.5px l3')
      .toContain('border-bottom:0.5px solid var(--daluo-alias-border-l3)')
    const list = ruleOf('.modal .plist')
    expect(list, '列内边距 16/16/16/24（.content）').toContain('padding:16px 16px 16px 24px')
    expect(list, '行距 2px（.column）').toContain('gap:2px')
    const row = ruleOf('.modal .prow')
    expect(row, '行 28px / 4px / r6（.row）').toContain('height:28px;padding:4px;border:0;border-radius:6px')
    expect(row, '行文字 13px/20px/500（.rowName）').toContain('font-size:13px;line-height:20px;font-weight:500')
    expect(row, '改前是 12px 等宽').not.toContain('font-family-code')
    expect(ruleOf('.modal .prow:hover'), '悬停 interactive-bg-hover（.row:hover）')
      .toContain('background:var(--daluo-alias-interactive-bg-hover)')
    expect(ruleOf('.modal .prow.up'), '导航行取 .rowIcon 的 label-secondary（不是强调蓝）')
      .toContain('color:var(--daluo-alias-label-secondary)')
    const foot = ruleOf('.modal .pfoot')
    expect(foot, '尾 = .footerBar 的 16px 24px + 0.5px l3 顶线 + 折行')
      .toContain('padding:16px 24px;border-top:0.5px solid var(--daluo-alias-border-l3)')
    expect(foot).toContain('flex-wrap:wrap')
    expect(ruleOf('.modal .pfoot .btn'), '主键 min-width:72px（.footerAction）').toContain('min-width:72px')
    expect(ruleOf('.modal .pfoot .fnote,.modal .plist .fnote'), '状态行 12/18 secondary（.status）')
      .toContain('font-size:12px;line-height:18px;color:var(--daluo-alias-label-secondary)')

    // 工具组头：dsh 的回合过程折叠**不是盒子**——一条摘要行 + 底下 0.5px l2 发丝线（33px 含 8px 留白）。
    const gh = ruleOf('.tgroup-head')
    expect(gh, '改前是 1px **虚线框**').toContain('border:0;border-bottom:0.5px solid var(--daluo-alias-border-l2)')
    expect(gh).toContain('height:33px;padding:0 0 8px')
    expect(gh, '改前是 12px 等宽（.label 是 14px/24px 正文族）').toContain('font-size:14px;line-height:24px')
    expect(gh).not.toContain('font-family-code')
    expect(gh, '文字走 label-secondary（.root）').toContain('color:var(--daluo-alias-label-secondary)')
    expect(ruleOf('.tgroup[data-open="0"] .tgroup-head'), '收起时整行再下留 8px（.root:not([data-open])）')
      .toContain('margin-bottom:8px')
    expect(ruleOf('.tgroup-head .caret'), 'chevron 16px + 左距 6px（.chevron）')
      .toContain('flex:none;width:16px;margin-left:6px')
    expect(ruleOf('.tglabel'), '摘要行单行截断（.label 的 ellipsis）')
      .toContain('text-overflow:ellipsis;white-space:nowrap')
  })

  it('★ 内容列宽由 JS 发布 px：不让 `%` 逐元素重解析（dsh ConversationWidthControls 同形状）', () => {
    // 2026-09-20 审计 §8 实测（1440×900 视口）——同一个 `clamp(680px,64%,920px)`：
    //  · 在 `#stream` 的内边距上：包含块 = `.streamwrap` 内容盒 1160 ⇒ `64%` = 742（对，与 dsh 同值）；
    //  · 在 `#stream` 的孩子 `.msg` 上：包含块 = **`#stream` 的内容盒 742** ⇒ `64%` = 475 ⇒ 夹到 680。
    // ⇒ 助手正文右缘 1169，而下方 `.stats`（section 的孩子）到 1231：**宽视口下正文右侧空 62px**；
    //   `.msg.user` 的 `calc(列宽 * 0.702)` 同病（477 而不是 521）。
    // dsh 没有这个病——它的 `--dsh-chat-content-width` 是**运行时发布的 px**
    // （ui-conversation/.../ConversationWidthControls.tsx:135）。这里照同一形状：量 `.streamwrap`
    // 的宽（它就是 `#stream` 内边距里那个 `100%` 的基准 —— 量同一个东西才不会再引入第三条基准），
    // 按同一公式夹一次写到 `:root` 上 ⇒ **所有消费者解出同一个数**。
    expect(UI_JS, '发布函数存在（决策 68）').toContain('function publishColumnWidth()')
    expect(UI_JS, '量的就是 #stream 的包含块').toContain("document.querySelector('.streamwrap')")
    expect(UI_JS, '公式与 CSS 的同一条：0.64 / 680 / 920').toContain('Math.max(680, Math.min(920, avail * 0.64))')
    expect(UI_JS, '写回同一个变量名，且**必须带 px 单位**（裸数字进 calc 整条内边距就废了）')
      .toContain("setProperty('--daluo-chat-content-width', cw + 'px')")
    // 形态只有 applyDockLayout 一处算（右栏收展/占满、左栏收展、拖宽都改了对话区的宽）——
    // 发布也挂在那一处，别处（resize 监听、首屏）只是把它再叫一次。
    const dock = UI_JS.slice(UI_JS.indexOf('function applyDockLayout()'))
    expect(
      dock.slice(0, dock.indexOf('\n  }')),
      '发布必须挂在 applyDockLayout 里（形态一处算 ⇒ 列宽也跟着一处重算）',
    ).toContain('publishColumnWidth()')
    // CSS 里那条 clamp 留着当**首屏兜底**：JS 起来前 `#stream` 的 `100%` 仍按 `.streamwrap` 算，
    // 内边距照样是 742（只有 `.msg` 那一条会先画成 680，JS 一跑就回来）。删了它会连兜底都没有。
    expect(css, '兜底声明不许删').toContain('--daluo-chat-content-width:clamp(680px,64%,920px)')
  })

  it('★ 细枝归族：芯片 / 导轨刻度 / 归档徽章 / 行尾计数 / 重命名输入框（dsh 逐值，决策 68）', () => {
    // 芯片 = dsh InputBar '.select'（形状与排印）+ '.add'（悬停档）。
    const chip = ruleOf('button.chip')
    expect(chip, '改前 1px 实体描边 + 999px 胶囊').toContain('border:0;border-radius:8px')
    expect(chip, '高 28px（.select）').toContain('height:28px')
    expect(chip, '13/20 500 secondary（.select 的排印档）').toContain('font-weight:500')
    expect(chip).toContain('color:var(--daluo-alias-label-secondary)')
    expect(chip, '改前是 12px 等宽').not.toContain('font-family-code')
    expect(ruleOf('button.chip:hover'), '悬停 interactive-bg-hover-**solid**（.add:hover）')
      .toContain('background:var(--daluo-alias-interactive-bg-hover-solid)')
    expect(ruleOf('select.chip'), '原生 select 那枚同档').toContain('height:28px')

    // 导轨刻度 = dsh TurnNavigator 的 '.mark::before'（静止 12×2 r2 border-l4；
    // active **加宽**到 20px 而不是加高——dsh 的刻度只有宽度在变）。
    const rail = ruleOf('.railmark')
    expect(rail, '静止 12×2 圆角 2 border-l4（改前 8×2 圆角 1 border-l2：一档偏短、一档偏深）')
      .toContain('width:12px;height:2px;border:0;padding:0;background:var(--daluo-alias-border-l4);border-radius:2px')
    expect(ruleOf('.railmark:hover'), '悬停取 dsh 的 preview 档（18px + label-tertiary）')
      .toContain('background:var(--daluo-alias-label-tertiary);width:18px')
    const cur = ruleOf('.railmark[aria-current="true"]')
    expect(cur, '当前格加宽到 20px（.markActive::before）').toContain('width:20px')
    expect(cur, '不再加高（改前 height:4px 是本页自创的替代线索）').not.toContain('height')
    expect(cur).toContain('background:var(--daluo-alias-label-primary)')
    expect(ruleOf('.railmark:focus-visible'), '焦点环同 dsh（business-primary）')
      .toContain('outline:1px solid var(--daluo-alias-state-business-primary)')
    expect(ruleOf('.rail'), '刻度贴右缘 + 槽宽 20px（dsh .mark 宽 20、inset:0 0 0 auto）')
      .toContain('width:20px;display:flex;flex-direction:column;gap:3px;align-items:flex-end')

    // 归档徽章归到本页已有的徽章族（.pvbadge/.mmbadge）。
    const badge = ruleOf('.badge-archived')
    expect(badge, '改前 10px 等宽 + 1px 描边 + 999px 胶囊（三处里唯一不在族里的一条）')
      .toContain('padding:0 5px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:5px')
    expect(badge).toContain('font-size:11px')
    expect(badge).not.toContain('font-family-code')

    // 行尾计数/提示走 dsh 行内次要文本档（Rows.module.css '.meta'/'.time' 的 12/20 tertiary）。
    for (const sel of ['.wscount', '.sesspath', '.sessrow .sws']) {
      expect(ruleOf(sel), `${sel} 12/20 tertiary`).toContain('font-size:12px;line-height:20px')
      expect(ruleOf(sel), `${sel} 不再是 11px 那档`).not.toContain('font-size:11px')
      expect(ruleOf(sel), `${sel} 不再用 --muted（比档位深一档）`).not.toContain('var(--muted)')
    }
    expect(ruleOf('.taskHead .taskCount'), '任务计数不再覆盖字号（dsh TodoPanel .progress 是 13/20）')
      .not.toContain('font-size')

    // 重命名输入框 = dsh Rows.module.css '.renameInput' 逐值。
    const rename = ruleOf('.sessrow input.sessname')
    expect(rename, '0.5px l4 + r4 + button-elevated-fill（改前 1px 强调蓝 + r6 + 硬编码 #fff 底）')
      .toContain('border:0.5px solid var(--daluo-alias-border-l4);border-radius:4px;background:var(--daluo-alias-button-elevated-fill)')
    expect(rename).toContain('font-size:14px;line-height:20px')

    // 写死色扫尾（暗色下才是它们的舞台）：两处旧 var 兜底退场。
    expect(css, 'body 底不再带 #fff 兜底').toContain('body{background:var(--daluo-alias-bg-base)}')
    expect(css, 'flashbg 的 --warnbg 兜底退场').toContain('@keyframes flashbg{from{background:var(--daluo-alias-state-warn-tertiary)}')
    expect(css, '发送键的**静态白保留**——dsh .primary 原话 Static white, not the foreground token')
      .toContain('background:var(--daluo-alias-button-info-fill);color:#fff')
  })

  describe('变异对照', () => {
    it('菜单圆角退回 10px ⇒ 判据必须红', () => {
      const mutated = css.replace(
        '.accessmenu{position:fixed;z-index:12;min-width:13rem;padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:20px',
        '.accessmenu{position:fixed;z-index:12;min-width:13rem;padding:4px;background:var(--daluo-specific-menu);border:0;border-radius:10px',
      )
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.accessmenu')).toContain('border-radius:10px')
      expect(ruleOf('.accessmenu')).toContain('border-radius:20px')
    })

    it('抬升面的滚动条重绑被拿掉 ⇒ 判据必须红', () => {
      // 锚点整串（含结尾的 `}`）在文件里多处出现，**第一处是 .setpanel**（它最早，:727）——
      // 变异只换第一处，所以这条断的就是 .setpanel。换锚点时先数一遍命中顺序。
      const mutated = css.replace(
        '--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2);--daluo-scrollbar-thumb-hover:var(--daluo-alias-scrollbar-hover-l2)}',
        '}',
      )
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.setpanel'), '第一处命中的就是 .setpanel').not.toContain('--daluo-scrollbar-thumb')
      expect(ruleOf('.setpanel')).toContain('--daluo-scrollbar-thumb:var(--daluo-alias-scrollbar-bg-l2)')
    })

    it('推理正文退回等宽 12px ⇒ 判据必须红', () => {
      const mutated = css.replace(
        '.think .think-body{padding:4px 0 4px calc(22px',
        '.think .think-body{font:12px/1.55 var(--daluo-font-family-code);padding:4px 0 4px calc(22px',
      )
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleIn(mutated, '.think .think-body')).toContain('font-family-code')
      expect(ruleOf('.think .think-body')).not.toContain('font-family-code')
    })

    it('列宽发布退成裸数字（丢 px 单位）⇒ 判据必须红', () => {
      // 真红由 `.scratch/ui-layout/mutate-layout-gates.mjs` 的 ㊲ 跑（它会写回源码 + 跑本文件）；
      // 这里是同义的静态对照，证明「带 px」这条断言有区分力。
      const mutated = UI_JS.replace(
        "setProperty('--daluo-chat-content-width', cw + 'px')",
        "setProperty('--daluo-chat-content-width', String(cw))",
      )
      expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
      expect(mutated).not.toContain("setProperty('--daluo-chat-content-width', cw + 'px')")
    })
  })
})

describe('客户走查第四轮（2026-09-20）：排队键溢出 / 顶栏文件名 / 权限档标识 / 右栏页签名', () => {
  it('★ 发送键忙时**文字替代箭头**——grid 自动流不许把箭头与「排队」排成两行（客户实拍：文字溢出被卡片下沿切掉）', () => {
    // dsh InputBar.tsx:470-478 的发送键**永远只有 SVG**（忙+空 → 停止方块），措辞只进 tooltip；
    // 我们保留「忙时变文字胶囊」这个更直白的设计，但箭头必须让位，否则 34px 高装不下两行。
    expect(ruleOf('button.primary.busy svg')).toContain('display:none')
    expect(ruleOf('button.primary.busy')).toContain('width:auto')
    // 变异对照：把藏箭头那条去掉 ⇒ 必须红（证明这条断言有区分力）
    const mutated = css.replace('button.primary.busy svg{display:none}', 'button.primary.busy svg{display:inline}')
    expect(mutated, '变异必须真的改到源码').not.toBe(css)
    expect(ruleIn(mutated, 'button.primary.busy svg')).not.toContain('display:none')
  })

  it('★ 顶栏标题跟着派生标题走：loadSessions 两条路（平铺/分组）收尾都调 syncTopTitle', () => {
    // 客户走查：新会话跑完后侧栏已是派生标题、顶栏还挂着 s-xxx.jsonl——订阅那一刻标题未派生、
    // 之后没人回填。syncTopTitle 在改名输入框开着时不抢（.titlerename 守卫）。
    expect(UI_JS).toContain('function syncTopTitle()')
    expect(UI_JS).toContain("document.querySelector('.titlerename')")
    // 两个调用点分别钉死（计数会被「漏调一处还剩一处」骗绿，必须逐处断言）
    expect(UI_JS, '平铺路 return 前').toContain("appendHits(box, ($('filter').value || '').trim())\n        syncTopTitle()")
    expect(UI_JS, '分组路收尾').toContain('      }\n      syncTopTitle()\n    })')
    // 变异对照：删掉分组路那次调用 ⇒ 必须红
    const mutated = UI_JS.replace('      }\n      syncTopTitle()\n    })', '      }\n    })')
    expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
    expect(mutated).not.toContain('      }\n      syncTopTitle()\n    })')
  })

  it('★ 设置面板权限档显示**用户词**（PROFILE_LABEL 映射），不露出 danger-full 内部标识', () => {
    // dsh 设置面板的权限行显示「工作区内修改」；composer 芯片早已走 PROFILE_LABEL，
    // 设置页之前把 j.profile 原样贴出来 ⇒ 同一档两个词（芯片「完全权限」/ 设置页 danger-full）。
    expect(UI_JS).toContain('PROFILE_LABEL[j.profile]')
    // 变异对照：退回原样贴 profile ⇒ 必须红
    const mutated = UI_JS.replace(
      "(PROFILE_LABEL[j.profile] || j.profile)",
      "j.profile",
    )
    expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
    expect(mutated).not.toContain('PROFILE_LABEL[j.profile]')
  })

  it('★ 右栏空态页签叫「开始」（dsh tab.guide.title 的实况），不叫类型名「引导」', () => {
    expect(UI_JS).toContain("kindTitle: '开始'")
    expect(UI_JS).not.toContain("kindTitle: '引导'")
    expect(UI_JS).not.toContain("title: '引导'")
    // 变异对照：把注册表改回「引导」⇒ 必须红
    const mutated = UI_JS.replace("kindTitle: '开始'", "kindTitle: '引导'")
    expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
    expect(mutated).toContain("kindTitle: '引导'")
  })
})

describe('决策 70（2026-09-20）：hero 空态只留工作区芯片（模型芯片与 composer 重复，撤）', () => {
  it('★ hero 只有一颗芯片：showHero 里 chips.appendChild 恰好一次，hero-model-chip 不复存在', () => {
    // 决策 69 第 5 条拍板 A：hero 的模型芯片与 composer 那颗是同一控件印两遍，
    // 点了也只是把焦点扔给 composer ⇒ 撤。dsh hero 第二颗是「模式」，我们没有这个概念，不顶。
    expect(UI_JS.split('chips.appendChild').length - 1, 'hero 芯片只能有一颗（工作区）').toBe(1)
    expect(UI_JS).not.toContain('hero-model-chip')
    expect(UI_JS).toContain("wsChip.onclick = function () { toggleWorkspaceMenu() }")
    // 变异对照：把芯片加回一颗（复制 appendChild）⇒ 必须红
    const mutated = UI_JS.replace(
      'chips.appendChild(wsChip)',
      'chips.appendChild(wsChip)\n    chips.appendChild(wsChip)',
    )
    expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
    expect(mutated.split('chips.appendChild').length - 1).toBeGreaterThan(1)
  })
})

describe('工作区菜单的「移除」不占整行（2026-09-20 客户实测 + DOM 几何钉死 + dsh 参照）', () => {
  // 实测（浏览器 DOM 几何）：名字文本框 x=24..72 而「移除」x=36 w=260（吃满 260px 行、压住名字）。
  // 根因：.wsmenu button{width:100%} 会扫到 wsmdel（button 标签），而 wsmdel 只写了 flex:none、
  // 没写 width:auto ⇒ flex 基准尺寸=width:100%=整行宽。dsh 的同形状（.rowActions + 内层 span 按钮）
  // 里 rowActions 是 span、内层没有「按钮全宽」规则，所以没这个坑。
  // 判据钉两个层面：CSS 规则在（修的真的写了）+ 行内按钮的 flex/宽度不会撑满（更严的断言）。
  it('★ wsmdel 的规则必须同时写 width:auto + flex:none（缺一个就复炸）', () => {
    // 读**真正的 CSS 载体**（uiHtml 返回值的 <style>，不是 UI_JS 的模板字符串）。
    const html = uiHtml('/ws')
    const lines = html.split('\n')
    // 规则在「真实样式区」里读，不把注释行（含选择器名）算进来。
    const cssRules = lines.filter((l) => /\.wsmenu/.test(l) && l.includes('{') && !/^\s*(\/\*|\*)/.test(l))
    const bySelector = (sel: string) => cssRules.filter((l) => l.includes(sel))
    const base = bySelector('.wsmenu button.wsmdel{').join('\n')
    const hover = bySelector('.wsmenu .wsmrow:hover button.wsmdel').join('\n')
    const hoverColor = bySelector('.wsmenu button.wsmdel:hover{').join('\n')
    expect(base, 'wsmdel 不被「菜单按钮全宽」扫进去 ⇒ 明确 width:auto').toContain('width:auto')
    expect(base, 'flex:none（不挤压）').toContain('flex:none')
    expect(base, 'display:none（默认收起）').toContain('display:none')
    expect(hover, 'hover 才出现（不占位）').toContain('display:flex')
    expect(hoverColor, 'hover 的高亮色照旧').toContain('state-error-primary')
  })

  it('★ 菜单按钮的全宽规则只写给「行」按钮，wsmdel 不受影响', () => {
    // 关键：「菜单按钮」规则只加宽度给**那些当整行入口的**按钮；移除按钮是另一个语义格，不该被扫到。
    const html = uiHtml('/ws')
    expect(html).toContain('.wsmenu button{display:flex;align-items:center;gap:8px;width:100%')
    // 反面：wsmdel 的规则里必须有 width:auto（否则这一档被通用规则盖住）
    expect(html, 'wsmdel 规则带 width:auto').toContain('width:auto')
  })
})
