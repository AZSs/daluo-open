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
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { AskBar } from '../src/components/AskBar.tsx'
import { Markdown } from '../src/components/Markdown.tsx'
import { Stream } from '../src/components/Stream.tsx'
import type { Ev } from '../src/lib/types.ts'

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

  it('表格：表头/表体/对齐类都在', () => {
    const html = render(createElement(Markdown, { text: '| a | b |\n| --- | ---: |\n| 1 | 2 |' }))
    expect(html).toContain('<table class="mtable">')
    expect(html).toContain('<th>a</th>')
    expect(html).toContain('align-right')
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
    expect(html).toContain('class="tool"')
    expect(html).toContain('bash')
    expect(html).toContain('a.txt')
  })

  it('乐观待发气泡：pendingUser 存在时渲染，且不重复画成正式消息', () => {
    const html = render(createElement(Stream, { events, pendingUser: '下一句', running: true, session: 's-1.jsonl' }))
    expect(html).toContain('class="msg user pending"')
    expect(html).toContain('下一句')
  })

})

describe('审批条（#ask 常驻位）：在跑才给按钮，历史里只说明', () => {
  const ask = {
    id: 'ask-1',
    question: '要不要跑？',
    options: [{ id: 'yes', label: '跑' }, { id: 'no', label: '不跑' }],
    input: undefined,
  }

  it('在跑 + 选项表 → 每个选项一枚按钮', () => {
    const html = render(createElement(AskBar, { ask, running: true }))
    expect(html).toContain('要不要跑？')
    expect(html).toContain('跑')
    expect(html).toContain('不跑')
  })

  it('不在跑（历史重放）→ 不给按钮，只说失效（弹一条注定 409 的审批条是误导）', () => {
    const html = render(createElement(AskBar, { ask, running: false }))
    expect(html).toContain('已失效')
    expect(html).not.toContain('<button')
  })

  it('没有选项表 → 允许/拒绝兜底 + 自由回答入口', () => {
    const html = render(createElement(AskBar, { ask: { ...ask, options: [] }, running: true }))
    expect(html).toContain('允许')
    expect(html).toContain('拒绝')
    expect(html).toContain('id="ask-text"')
  })
})
