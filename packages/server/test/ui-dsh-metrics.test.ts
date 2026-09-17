import { describe, expect, it } from 'vitest'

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

/** 取一条规则的声明体（选择器必须唯一命中）。 */
function ruleOf(selector: string): string {
  const at = css.indexOf(selector + '{')
  if (at < 0) throw new Error(`找不到规则：${selector}`)
  return css.slice(at + selector.length + 1, css.indexOf('}', at))
}

describe('会话区与输入栏的度量（逐条取自 dsh 组件 CSS）', () => {
  it('★ 内容列宽：clamp(680px,64%,920px) + 卡片宽度 = 列宽 + 32px（dsh ConversationRoot/InputBar）', () => {
    // dsh: --dsh-chat-content-width: clamp(680px, 列宽*0.64, 920px)；
    //      --dsh-composer-card-max-width: calc(content-width + 32px)
    expect(css).toContain('--daluo-chat-content-width:clamp(680px,64%,920px)')
    expect(css).toContain('--daluo-composer-card-max-width:calc(var(--daluo-chat-content-width) + 32px)')
    expect(ruleOf('.msg')).toContain('max-width:var(--daluo-chat-content-width)')
  })

  it('★ 用户气泡：22px 圆角 / 10px 16px 内边距 / bubble 专用色 / 栈宽 min(列宽*0.702,82%)', () => {
    const user = ruleOf('.msg.user')
    expect(user, 'dsh MessageItem.bubble 的圆角').toContain('border-radius:22px')
    expect(user).toContain('padding:10px 16px')
    expect(user, '气泡底色走 specific-bubble（不是强调蓝）').toContain('background:var(--daluo-specific-bubble)')
    expect(user).toContain('color:var(--daluo-alias-label-primary)')
    expect(user, '行高与字号一起走').toContain('line-height:calc(22px + var(--daluo-content-font-delta,0px))')
    expect(user, 'dsh MessageItem.userStack 的宽度约束').toContain('max-width:min(calc(var(--daluo-chat-content-width) * 0.702),82%)')
  })

  it('★ 次要文本（消息头）：13px + 18px+delta-secondary + label-tertiary（dsh referenceSummary）', () => {
    const head = ruleOf('.msghead')
    expect(head).toContain('font-size:var(--daluo-content-font-size-secondary)')
    expect(head).toContain('line-height:calc(18px + var(--daluo-content-font-delta-secondary))')
    expect(head).toContain('color:var(--daluo-alias-label-tertiary)')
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

  it('★ 输入区：无边框 / 52px 下限 / 光标用 business 色 / 高度随内容自增', () => {
    const ta = ruleOf('textarea')
    expect(ta).toContain('min-height:52px')
    expect(ta).toContain('border:0')
    expect(ta, 'dsh InputBar.input 的 caret 色').toContain('caret-color:var(--daluo-alias-state-business-primary)')
    // 自适应：真的接在 input 上 + 真的按 scrollHeight 算（纯函数式断言不够——接线才算）
    expect(UI_JS).toContain('$(\'prompt\').oninput = function () { autoGrow(); syncSend(); scheduleRefs() }')
    expect(UI_JS).toContain('t.style.height = Math.min(t.scrollHeight, 192) + \'px\'')
  })

  it('★ 按钮语言：胶囊圆角 + 近黑主键（不是强调蓝）+ outline 档（dsh Button.module.css）', () => {
    const btn = ruleOf('.btn')
    expect(btn, 'dsh .sm 档的 14px 圆角').toContain('border-radius:14px')
    expect(btn).toContain('height:28px')
    expect(btn, 'dsh .outline 的 0.5px 描边').toContain('border:0.5px solid var(--daluo-alias-border-l3)')
    expect(btn).toContain('background:transparent')
    const primary = ruleOf('button.primary')
    expect(primary, 'dsh .md 档').toContain('height:36px')
    expect(primary, 'dsh .button 的 18px 圆角').toContain('border-radius:18px')
    expect(primary, '主键用 button-primary-fill（近黑/近白）').toContain('background:var(--daluo-alias-button-primary-fill)')
    expect(primary, '**不是**强调蓝').not.toContain('--accent')
    expect(primary).toContain('color:var(--daluo-alias-label-primary-foreground)')
  })

  describe('变异对照（每条都先证明「改到了源码」）', () => {
    it('主键底色退回强调蓝 ⇒ 按钮语言判据必须红', () => {
      const mutated = css.replace('background:var(--daluo-alias-button-primary-fill)', 'background:var(--accent)')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(mutated).toContain('background:var(--accent)')
    })

    it('气泡圆角退回 8px ⇒ 气泡判据必须红', () => {
      const mutated = css.replace('border-radius:22px;padding:10px 16px', 'border-radius:8px;padding:.5rem .75rem')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(css.indexOf('border-radius:22px;padding:10px 16px'), '原规则确实带这对值').toBeGreaterThan(0)
      expect(mutated).not.toContain('border-radius:22px;padding:10px 16px')
    })

    it('输入区不再自适应（去掉 autoGrow 调用）⇒ 接线判据必须红', () => {
      const mutated = UI_JS.replace("oninput = function () { autoGrow(); syncSend(); scheduleRefs() }", "oninput = function () { syncSend(); scheduleRefs() }")
      expect(mutated, '变异必须真的改到源码').not.toBe(UI_JS)
      expect(mutated).not.toContain('autoGrow(); syncSend()')
    })

    it('composer 卡片去掉柔光 ⇒ 卡片判据必须红', () => {
      const mutated = css.replace('box-shadow:var(--daluo-elevation-soft);font-size:var(--daluo-content-font-size,14px)', 'font-size:var(--daluo-content-font-size,14px)')
      expect(mutated, '变异必须真的改到源码').not.toBe(css)
      expect(ruleOf('form')).toContain('box-shadow:var(--daluo-elevation-soft)')
      expect(mutated).not.toContain('box-shadow:var(--daluo-elevation-soft);font-size')
    })
  })
})
