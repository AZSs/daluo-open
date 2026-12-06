import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { AskData, ThreadData, ThreadTurnData } from '../src/api.ts'
import { PinnedQuestions } from '../src/components/AskCards.tsx'
import { Thread } from '../src/components/Thread.tsx'

/**
 * **提问卡钉在输入卡上方，流里只留占位**（`spec/web-ui.md` 决策 95）。
 *
 * 截图现场：一轮跑了 161 秒，`需要你回答 · 单选` 那张卡被正文顶到几十屏之前，用户得往上翻着答、
 * 答完再翻回来；同在等用户的审批卡（`PermissionBar`）却一直贴着输入卡。这里钉三件事：
 * ①钉住的那份**可交互**（选项按钮 + 自由输入都在）；②多条 pending 时先画第一条并如实报还剩几条；
 * ③流里那条占位**不可交互**（不许出现第二份能点的卡，否则两份选中态互相打架）。
 */
const 提问 = (id: string, 问题: string, 多选 = false): AskData => ({
  id,
  kind: 'question',
  question: 问题,
  options: [
    { label: '选项甲', description: '甲的解释' },
    { label: '选项乙' },
    { label: '选项丙' },
  ],
  ...(多选 ? { multiSelect: true } : {}),
})

const 画钉住的 = (asks: readonly AskData[]): string =>
  renderToStaticMarkup(createElement(PinnedQuestions, { asks, onAnswer: async () => undefined }))

const 用户 = (seq: number, ts: string): ThreadTurnData => ({ seq, role: 'user', ts, text: '干个活', reasoning: '', toolCalls: [] })

const 视图 = (): ThreadData => ({
  session: 's-1.jsonl',
  turns: [用户(5, '2026-11-28T10:00:00.000Z')],
  planMode: false,
  todos: [],
  inbox: { pending: [] },
  asks: { pending: [] },
  total: 5,
})

const 画流 = (questions: readonly AskData[]): string =>
  renderToStaticMarkup(
    createElement(Thread, {
      view: 视图(),
      loading: false,
      error: null,
      liveText: '',
      onRetry: () => undefined,
      onBack: () => undefined,
      questions,
      expired: [],
      onAnswer: async () => undefined,
      busy: true,
    }),
  )

describe('提问卡钉在输入卡上方（决策 95）', () => {
  it('★ 钉住的那份是可交互的：选项按钮 + 自由输入都在', () => {
    const html = 画钉住的([提问('a1', '先改哪一块？')])
    expect(html).toContain('ask-pinned')
    expect(html).toContain('先改哪一块？')
    expect(html).toContain('需要你回答')
    // 三个选项 + 自由输入（Enter 提交）
    expect((html.match(/class="opt"/g) ?? []).length).toBe(3)
    expect(html).toContain('class="free"')
    expect(html).toContain('Enter 提交')
  })

  it('没有待答就不画（不多占一条空带）', () => {
    expect(画钉住的([])).toBe('')
  })

  it('★ 多条 pending：只画第一条，并如实报还剩几条', () => {
    const html = 画钉住的([提问('a1', '第一个问题？'), 提问('a2', '第二个问题？', true)])
    expect(html).toContain('第一个问题？')
    expect(html).not.toContain('第二个问题？')
    expect(html).toContain('还有 1 条待你回答')
    // 只剩一条时不说"还有 N 条"
    expect(画钉住的([提问('a1', '只有一个？')])).not.toContain('还有')
  })

  it('★ 流里只留占位：说清搬去哪了，且**不许**出现第二份能点的卡', () => {
    const html = 画流([提问('a1', '先改哪一块？')])
    expect(html).toContain('ask-moved')
    expect(html).toContain('先改哪一块？')
    expect(html).toContain('已固定到输入框上方')
    // 流里不该再有选项按钮 / 自由输入（两份都能点就会各维护一份选中态）
    expect(html).not.toContain('class="opt"')
    expect(html).not.toContain('class="free"')
    expect(html).not.toContain('ask-pinned')
  })
})
