import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { ThreadData, ThreadToolCallData, ThreadTurnData } from '../src/api.ts'
import { Thread } from '../src/components/Thread.tsx'
import type { 运行快照 } from '../src/toolState.ts'

/**
 * **[AC-64] 工具行状态**真的画出来，且**逐条**判（`D-29`，`U-33` P1-1）。
 *
 * 为什么要真渲染：第一版 `[AC-64]` 四条判据全是纯函数，接线（`Thread.tsx:613` 把会话级 `busy`
 * 传给每一条工具行）没有任何判据盯着——正是本仓记过的「纯函数判据管不到接线」。
 *
 * 场景就是对抗审查的反例：**同一会话**里，第一轮留下一条悬挂 `tool/intent`（seq 10），
 * 第二轮正在跑（seq 30 的工具调用在集合里，水位 20）。旧实现（会话级 `busy`）会让两条
 * 都显示「进行中」；正确行为是旧行「中断」、新行「进行中」。
 */
const 工具调用 = (toolCallId: string, command: string): ThreadToolCallData => ({
  toolCallId,
  toolName: 'bash',
  input: { command },
  state: 'running',
})

const 用户 = (seq: number, text: string): ThreadTurnData => ({ seq, role: 'user', text, reasoning: '', toolCalls: [] })

const 助手 = (seq: number, call: ThreadToolCallData): ThreadTurnData => ({
  seq,
  role: 'assistant',
  text: '我看看',
  reasoning: '',
  toolCalls: [call],
})

const 视图 = (): ThreadData => ({
  session: 's-1.jsonl',
  turns: [
    用户(5, '第一轮'),
    助手(10, 工具调用('call-old', 'old-cmd')),
    用户(20, '再来一轮'),
    助手(30, 工具调用('call-new', 'new-cmd')),
  ],
  planMode: false,
  todos: [],
  inbox: { pending: [] },
  asks: { pending: [] },
  total: 30,
})

const 画 = (快照: 运行快照): string =>
  renderToStaticMarkup(
    createElement(Thread, {
      view: 视图(),
      loading: false,
      error: null,
      liveText: '',
      visible: 4,
      onLoadEarlier: () => undefined,
      onRetry: () => undefined,
      onBack: () => undefined,
      questions: [],
      expired: [],
      onAnswer: async () => undefined,
      busy: true,
      运行快照: 快照,
    }),
  )

/** 取某条工具行附近的 HTML（状态文案与目标在同一个 `.tool-row` 里）。 */
const 行 = (html: string, command: string): string => {
  const at = html.indexOf(command)
  expect(at, `渲染结果里找不到 ${command}`).toBeGreaterThanOrEqual(0)
  return html.slice(at, at + 800)
}

describe('[AC-64] 工具行状态渲染（每调用判定）', () => {
  it('★ 第二轮在跑时：第一轮的悬挂调用显示「中断」，第二轮当前的显示「进行中」', () => {
    const html = 画({ 会话在跑: true, 在跑调用: new Set(['call-new']), 水位: 20 })
    expect(行(html, 'old-cmd')).toContain('中断')
    expect(行(html, 'new-cmd')).toContain('进行中')
  })

  it('★ 会话没在跑时：两条 running 都显示「中断」（不把旧调用说成在跑）', () => {
    const html = 画({ 会话在跑: false, 在跑调用: new Set() })
    expect(行(html, 'old-cmd')).toContain('中断')
    expect(行(html, 'new-cmd')).toContain('中断')
    expect(html).not.toContain('进行中')
  })

  it('★ 没给快照（子会话只读视图）⇒ 不当成进行中（缺省 = 中断，不是会话级 busy）', () => {
    const html = renderToStaticMarkup(
      createElement(Thread, {
        view: 视图(),
        loading: false,
        error: null,
        liveText: '',
        visible: 4,
        onLoadEarlier: () => undefined,
        onRetry: () => undefined,
        onBack: () => undefined,
        questions: [],
        expired: [],
        onAnswer: async () => undefined,
        // busy=true 也**不许**把 running 的调用说成进行中：判定只能来自每调用快照
        busy: true,
      }),
    )
    expect(html).not.toContain('进行中')
    expect(行(html, 'old-cmd')).toContain('中断')
  })
})
