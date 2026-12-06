import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { ThreadData, ThreadTurnData } from '../src/api.ts'
import { Thread } from '../src/components/Thread.tsx'

/**
 * **历史一律全量渲染，没有「更早的记录已折叠」**（`spec/web-ui-history.md` 决策 93）。
 *
 * 旧实现是回合窗口：默认只露最近 12 个回合，头顶一行「载入更早的 N 条 / 更早的记录已折叠（N 条）」。
 * 用户口径（2026-12-06）：「"更早的记录已折叠（25 条）"默认全展开，其他的不管」。
 *
 * 这条与别的折叠**不是一回事**：思考块 / 工具组 / 工具输出折的是**过程**，标题如实写着折了几条；
 * 这一层折的是**对话本身**——滚到顶上要看的正是「前面说了什么」，给个「已折叠」等于让人先点一下
 * 才能读自己的聊天记录。
 *
 * 这里真渲染一份 20 回合的会话，钉两件事：①最早那条也在；②「载入更早 / 已折叠」的字样彻底消失。
 */
const 用户 = (seq: number): ThreadTurnData => ({ seq, role: 'user', ts: '2026-12-06T10:00:00.000Z', text: `第 ${String(seq)} 句`, reasoning: '', toolCalls: [] })

/** 十个来回 = 20 个回合（旧窗口 `页大小 = 12`，它会把最早那 8 个藏起来）。 */
const 长会话 = (): ThreadData => ({
  session: 's-1.jsonl',
  turns: Array.from({ length: 20 }, (_, i) => 用户(i + 1)),
  planMode: false,
  todos: [],
  inbox: { pending: [] },
  asks: { pending: [] },
  total: 20,
})

const 画 = (view: ThreadData): string =>
  renderToStaticMarkup(
    createElement(Thread, {
      view,
      loading: false,
      error: null,
      liveText: '',
      onRetry: () => undefined,
      onBack: () => undefined,
      questions: [],
      expired: [],
      onAnswer: async () => undefined,
      busy: false,
    }),
  )

describe('[AC-38] 会话流：历史全量渲染，不折叠更早的记录', () => {
  it('★ 20 回合全画出来（第一句在、最后一句也在）', () => {
    const html = 画(长会话())
    expect(html).toContain('第 1 句')
    expect(html).toContain('第 20 句')
    // 中间的不抽查全部，抽一条「旧窗口会藏起来」的（13 是窗口外第一条）
    expect(html).toContain('第 13 句')
  })

  it('★ 没有「载入更早」按钮，也没有「更早的记录已折叠」', () => {
    const html = 画(长会话())
    expect(html).not.toContain('载入更早')
    expect(html).not.toContain('已折叠')
    expect(html).not.toContain('load-earlier')
  })

  it('空态仍按「有内容的回合」判：只有上下文注入块的会话画空态，不画一张空流', () => {
    const 只有上下文 = { ...长会话(), turns: [{ ...用户(1), source: 'context' as const }] }
    expect(画(只有上下文)).toContain('这个会话还没有消息')
  })
})
