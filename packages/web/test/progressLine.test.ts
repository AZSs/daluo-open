import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { ThreadData, ThreadTurnData } from '../src/api.ts'
import { Thread } from '../src/components/Thread.tsx'

/**
 * **「思考中」是一行淡字，不是盒子；收尾原位换「已完成 · 用时 N 秒」**（`D-24`，`U-33` 观感问题）。
 *
 * 旧实现 `{busy ? <思考中/> : null}` 另画一个块（`.working`：inline-flex + 上下 margin），
 * 运行时出现、结束消失 ⇒ 用户看到"分成几块，结束突然合并"。这里真渲染两种态，钉三件事：
 * ①同一个 `.progress-line` class；②都在内容末尾（同一位置）；③CSS 无边框/无背景/固定行高（同一高度）。
 */
const 用户 = (seq: number, ts: string): ThreadTurnData => ({ seq, role: 'user', ts, text: '干个活', reasoning: '', toolCalls: [] })

const 助手 = (seq: number, ts: string): ThreadTurnData => ({ seq, role: 'assistant', ts, text: '干完了', reasoning: '', toolCalls: [] })

const 视图 = (): ThreadData => ({
  session: 's-1.jsonl',
  turns: [用户(5, '2026-11-28T10:00:00.000Z'), 助手(10, '2026-11-28T10:00:05.000Z')],
  planMode: false,
  todos: [],
  inbox: { pending: [] },
  asks: { pending: [] },
  total: 10,
})

const 画 = (busy: boolean): string =>
  renderToStaticMarkup(
    createElement(Thread, {
      view: 视图(),
      loading: false,
      error: null,
      liveText: '',
      visible: 2,
      onLoadEarlier: () => undefined,
      onRetry: () => undefined,
      onBack: () => undefined,
      questions: [],
      expired: [],
      onAnswer: async () => undefined,
      busy,
    }),
  )

describe('[AC-66] 进度行：运行时与收尾同位同高', () => {
  it('★ 运行中：一行「思考中」，class 是 `progress-line`（不是盒子 `.working`）', () => {
    const html = 画(true)
    expect(html).toContain('class="progress-line"')
    expect(html).toContain('data-progress="running"')
    expect(html).toContain('思考中，用时')
    expect(html, '不许再出现旧盒子 class').not.toContain('class="working"')
    expect(html).not.toContain('turn-done')
  })

  it('★ 收尾：「已完成 · 用时 N 秒」用**同一个 class**（原位替换，不换容器）', () => {
    const html = 画(false)
    expect(html).toContain('class="progress-line"')
    expect(html).toContain('data-progress="done"')
    expect(html).toContain('已完成 · 用时 5 秒')
    expect(html).not.toContain('class="working"')
  })

  it('[AC-69] ★ 流式正文并进助手块：只有一个块、一条进度行（收尾不再合并/推挤）', () => {
    const html = renderToStaticMarkup(
      createElement(Thread, {
        view: 视图(), loading: false, error: null, liveText: '流式正文正在写', visible: 2,
        onLoadEarlier: () => undefined, onRetry: () => undefined, onBack: () => undefined,
        questions: [], expired: [], onAnswer: async () => undefined, busy: true,
      }),
    )
    expect((html.match(/class="progress-line"/g) ?? []).length, '★ 进度行只许一条（两条会上下各跳一次）').toBe(1)
    expect(html, '★ 流式正文不许另起 live-tail 块').not.toContain('live-tail')
    expect(html).toContain('流式正文正在写')
    expect(html.indexOf('流式正文正在写'), '★ 进度行在流式正文之后（正文之下，同一块内）').toBeLessThan(html.indexOf('class="progress-line"'))
  })

  it('★ 终止态（`run/aborted`）：显示「已终止 · 应用退出」，**不**显示「已完成」', () => {
    const 终止 = { ...视图(), aborted: { seq: 11, ts: '2026-11-28T10:00:09.000Z', reason: 'app-exit' as const } }
    const html = renderToStaticMarkup(
      createElement(Thread, {
        view: 终止, loading: false, error: null, liveText: '', visible: 2,
        onLoadEarlier: () => undefined, onRetry: () => undefined, onBack: () => undefined,
        questions: [], expired: [], onAnswer: async () => undefined, busy: false,
      }),
    )
    expect(html).toContain('data-progress="aborted"')
    expect(html).toContain('已终止 · 应用退出')
    expect(html, '★ 终止 ≠ 完成（不许盖「已完成」章）').not.toContain('已完成')
    expect(html).not.toContain('思考中')
  })

  it('★ 没有时间戳也算收尾（只写「已完成」）——不能因为没算出秒数就让整行消失、内容上跳', () => {
    const 无时刻 = { ...视图(), turns: [{ ...用户(5, ''), ts: undefined }, { ...助手(10, ''), ts: undefined }] } as ThreadData
    const html = renderToStaticMarkup(
      createElement(Thread, {
        view: 无时刻, loading: false, error: null, liveText: '', visible: 2,
        onLoadEarlier: () => undefined, onRetry: () => undefined, onBack: () => undefined,
        questions: [], expired: [], onAnswer: async () => undefined, busy: false,
      }),
    )
    expect(html).toContain('data-progress="done"')
    expect(html).toContain('已完成')
  })

  it('★ 两种态都在**内容末尾**（同一位置），不在助手块开头', () => {
    const 运行 = 画(true)
    const 完成 = 画(false)
    for (const html of [运行, 完成]) {
      const 进度 = html.indexOf('class="progress-line"')
      expect(进度, '必须画出来').toBeGreaterThan(0)
      expect(进度, '★ 在最后一段正文之后（同一位置）').toBeGreaterThan(html.lastIndexOf('assistant-part'))
      expect(html.slice(进度).includes('assistant-part'), '★ 进度行之后没有正文块（它就在末尾）').toBe(false)
    }
  })

  it('★ CSS 钉住「同一高度、不是盒子」：固定行高、无边框、无背景', () => {
    const css = readFileSync(new URL('../src/styles/app-cards.css', import.meta.url), 'utf8')
    const 规则 = /\.progress-line\s*\{([^}]*)\}/u.exec(css)?.[1] ?? ''
    expect(规则, '找不到 .progress-line 规则').not.toBe('')
    expect(规则).toContain('height: 20px')
    expect(规则).toContain('border: 0')
    expect(规则).toContain('background: transparent')
    expect(css, '旧盒子样式必须删掉（留着就会被别的分支复用回来）').not.toContain('.working {')
    expect(css).not.toContain('.turn-done')
  })
})
