/**
 * 渲染层判据（`spec/web-frontend.md` 决策 6）：组件树的**真输出**（`react-dom/server`）里包含
 * 应有的结构与语义。这里不测交互（交互判据按批次随组件补，需要 jsdom），先钉住两件最容易被
 * 「换渲染层」悄悄改坏的事：
 * ①Markdown 块/行内语法走的是 core 的同一份分词（标题、粗体、代码块、表格、链接安全）；
 * ②会话流的事件类型各自画成对的形态（用户气泡 / 助手正文 / 工具卡 / 审批条 / 系统行）。
 *
 * 为什么用 server render 而不是 jsdom：这一段是**纯函数式渲染**，不需要浏览器环境；
 * 交互面（滚动、菜单、拖拽）另有判据，别把两件事混在一个环境里。
 */
import { readFileSync } from 'node:fs'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { AskBar } from '../src/components/AskBar.tsx'
import { Markdown } from '../src/components/Markdown.tsx'
import { Stream } from '../src/components/Stream.tsx'
import type { Ev, PendingAsk } from '../src/lib/types.ts'

function render(node: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(node)
}

describe('Markdown 渲染：与 core 分词同一份（真输出）', () => {
  it('标题 / 粗体 / 行内代码 / 链接 → 对应元素；不安全 scheme 不产出 href', () => {
    const html = render(
      createElement(Markdown, { text: '## 小标题\n\n这是 **粗体** 与 `代码`，还有 [链接](https://example.com/a)。' }),
    )
    expect(html).toContain('<h2>小标题</h2>')
    expect(html).toContain('<strong>粗体</strong>')
    expect(html).toContain('<code>代码</code>')
    expect(html).toContain('<a href="https://example.com/a"')

    // 不安全的 scheme：**不留 href**，但把目标原样写成文本（内容不丢，出站面没有）
    const unsafe = render(createElement(Markdown, { text: '[点我](javascript:alert(1))' }))
    expect(unsafe).not.toContain('href="javascript')
    expect(unsafe).toContain('点我')
  })

  it('代码块：认得出的语言写着色 span，认不出的按纯文本画（不假装会）', () => {
    const html = render(createElement(Markdown, { text: '```ts\nconst x = 1\n```' }))
    expect(html).toContain('class="codeblock"')
    expect(html).toContain('class="code-lang">ts')
    expect(html).toContain('hl-kw')

    const plain = render(createElement(Markdown, { text: '```no-such-lang\nconst x = 1\n```' }))
    expect(plain).toContain('no-such-lang')
    expect(plain).not.toContain('hl-kw')
  })

  it('表格：dsh 的 wrapper（<4 列填满列宽）+ 表头/表体/对齐内联样式都在', () => {
    const html = render(createElement(Markdown, { text: '| a | b |\n| --- | ---: |\n| 1 | 2 |' }))
    expect(html).toContain('class="dsh-md-tableScroll dsh-md-tableFill"')
    expect(html).toContain('<table class="mtable">')
    expect(html).toContain('<th>a</th>')
    expect(html).toContain('text-align:right')
    // ≥4 列的对比矩阵保持自然宽（悬停才出横向滚动条），带稳定 hook 且可键盘聚焦
    const wide = render(createElement(Markdown, { text: '| a | b | c | d |\n| --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 |' }))
    expect(wide).toContain('class="dsh-md-tableScroll md-table-wide"')
    expect(wide).toContain('tabindex="0"')
  })

  it('markdown 排印：根类仍是 .md，strong/行内码走 dsh 声明（vendored markdown.css）', () => {
    const html = render(createElement(Markdown, { text: '**粗** 和 `code`' }))
    expect(html).toContain('<div class="md">')
    expect(html).toContain('<strong>粗</strong>')
    expect(html).toContain('<code>code</code>')
  })
})

describe('会话流渲染：事件 → 形态（真输出）', () => {
  const events: Ev[] = [
    { type: 'message/user', seq: 1, ts: '2026-11-02T00:00:00.000Z', content: '你好' },
    {
      type: 'message/assistant',
      seq: 2,
      ts: '2026-11-02T00:00:01.000Z',
      // 工具调用是 assistant 消息的 ContentPart，**不是**独立的 /events 事件（真契约如此）
      content: [
        { type: 'text', text: '**在**。' },
        { type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: { command: 'ls' } },
      ],
    },
    { type: 'tool/result', seq: 3, ts: '2026-11-02T00:00:03.000Z', toolCallId: 't1', output: 'a.txt' },
  ]

  it('用户气泡 / 助手 Markdown / 工具卡都在；工具结果回挂到调用卡', () => {
    const html = render(createElement(Stream, { events, pendingUser: null, running: false, session: 's-1.jsonl' }))
    expect(html).toContain('class="msg user"')
    expect(html).toContain('你好')
    expect(html).toContain('<strong>在</strong>')
    expect(html).toContain('class="dsh-tool-root"')
    expect(html).toContain('data-tool="bash"')
    // 收起态：dsh DisclosureRow 不挂载正文 ⇒ 摘要（`$ ls`）在行上，结果文本不在 DOM
    expect(html).toContain('$ ls')
    expect(html).not.toContain('dsh-tool-bodyWrap')
  })

  it('乐观待发气泡：pendingUser 存在时渲染，且不重复画成正式消息', () => {
    const html = render(createElement(Stream, { events, pendingUser: '下一句', running: true, session: 's-1.jsonl' }))
    expect(html).toContain('class="msg user pending"')
    expect(html).toContain('下一句')
  })

})

describe('审批条（#ask 常驻位）：先「看得见」，再「答得对」', () => {
  // 【可见性契约】#ask 的 CSS 是「缺省 display:none、`.on` 才 flex」（旧页切换 className）。
  // 组件只画一个 id 不带 on ⇒ 整条永远不可见，而旧的纯结构断言照样绿 —— 2026-11-03 用户实测
  // 就是这样「唤起了提问、却看不到审批条」（ask 5 分钟超时后按拒绝收尾）。这条闸把两层钉在一起：
  // ①渲染输出带 on 类；②page.css 的可见态确实是 `.on`。任一被改坏都会红。
  const css = readFileSync(new URL('../src/styles/page.css', import.meta.url), 'utf8')
  const ask: PendingAsk = {
    id: 'ask-1',
    kind: 'permission',
    question: '要不要跑？',
    options: [],
    permissionOptions: [
      { optionId: 'allow-once', label: '跑', effect: { kind: 'allow' } },
      { optionId: 'deny', label: '不跑', effect: { kind: 'deny' } },
    ],
    input: undefined,
    multiSelect: false,
    allowModify: false,
  }

  it('可见性：page.css 的可见态是 #ask.on{display:flex}，渲染就必须带 on 类', () => {
    expect(css).toMatch(/#ask\.on\s*\{[^}]*display:\s*flex/)
    const html = render(createElement(AskBar, { ask, running: true }))
    expect(html).toMatch(/<div[^>]*id="ask"[^>]*class="on"/)
  })

  it('权限档 + 选项表 → data-opts="1"、每枚按钮一项，不再画固定允许/拒绝', () => {
    const html = render(createElement(AskBar, { ask, running: true }))
    expect(html).toContain('要不要跑？')
    expect(html).toContain('data-opts="1"')
    expect(html).toContain('跑')
    expect(html).toContain('不跑')
    expect(html).not.toContain('允许')
  })

  it('风险档与来源（对象）→ data-risk + 两枚徽章（来源文案含子代理身份）', () => {
    const html = render(
      createElement(AskBar, {
        ask: {
          ...ask,
          riskLevel: 'high',
          origin: { kind: 'subagent', agentId: 'sa-1', description: '整理目录' },
        },
        running: true,
      }),
    )
    expect(html).toContain('data-risk="high"')
    expect(html).toContain('风险·高')
    expect(html).toContain('子代理 sa-1：整理目录')
  })

  it('不在跑（历史重放）→ on stale 可见、只说失效，不给按钮', () => {
    const html = render(createElement(AskBar, { ask, running: false }))
    expect(html).toMatch(/<div[^>]*id="ask"[^>]*class="on stale"/)
    expect(html).toContain('已失效')
    expect(html).not.toContain('<button')
  })

  it('提问档（kind=question）→ data-mode="question" + 候选按钮；点一项即答（label 原样回传）', () => {
    const question: PendingAsk = {
      ...ask,
      kind: 'question',
      question: '你指的是哪个？',
      options: [{ label: '继续下一步' }, { label: '换一个话题', description: '从头来' }],
    }
    const html = render(createElement(AskBar, { ask: question, running: true }))
    expect(html).toContain('data-mode="question"')
    expect(html).toContain('继续下一步')
    expect(html).toContain('换一个话题')
    expect(html).not.toContain('允许')
    expect(html).not.toContain('id="ask-text"')
  })

  it('提问档 + multiSelect → 勾选态（aria-pressed）+ 提交按钮；提交按钮在勾选前禁用', () => {
    const multi: PendingAsk = {
      ...ask,
      kind: 'question',
      question: '选几个',
      options: [{ label: 'A' }, { label: 'B' }],
      multiSelect: true,
    }
    const html = render(createElement(AskBar, { ask: multi, running: true }))
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('id="ask-send"')
    expect(html).toMatch(/id="ask-send"[^>]*disabled/)
    expect(html).toContain('id="ask-text"')
  })

  it('提问档无候选 → 自由输入 + 提交（空输入禁用）', () => {
    const free: PendingAsk = { ...ask, kind: 'question', question: '随便说点', options: [] }
    const html = render(createElement(AskBar, { ask: free, running: true }))
    expect(html).toContain('data-mode="question"')
    expect(html).toContain('id="ask-text"')
    expect(html).toContain('id="ask-send"')
    expect(html).not.toContain('允许')
  })

  it('权限档无选项表 → 允许/拒绝兜底', () => {
    const html = render(createElement(AskBar, { ask: { ...ask, permissionOptions: [] }, running: true }))
    expect(html).toContain('允许')
    expect(html).toContain('拒绝')
  })
})
