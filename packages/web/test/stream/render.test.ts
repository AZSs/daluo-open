/**
 * 对话流渲染判据（`renderToStaticMarkup`，不装 jsdom——判据是"结构/属性对得上"，不是浏览器行为）。
 *
 * 覆盖：用户气泡与系统行、思维链（先想后答 / 尾部摘要 / 默认收起）、工具卡（标题/状态/失败默认展开/
 * exitSemantics/diff/ANSI）、回合折叠（摘要、内容不丢、展开同一份内容、运行中不折）、斜杠命令配对、
 * 空态、待发气泡，以及四块 chrome（raol/dock/stats/回到底部）的结构。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { JumpToBottom, SessionStats, Stream, TodoDock, TurnRail } from '../../src/components/Stream.tsx'
import { ToolOutput } from '../../src/stream/blocks.tsx'
import type { Ev } from '../../src/lib/types.ts'
import { buildStreamModel, foldOfTurn } from '../../src/stream/stream-model.ts'
import { TurnView } from '../../src/stream/turn-view.tsx'

const T0 = Date.UTC(2026, 10, 2, 0, 0, 0)
let seq = 0
function ev(type: string, extra: Record<string, unknown> = {}): Ev {
  seq += 1
  return { type, seq, ts: new Date(T0 + (seq - 1) * 1000).toISOString(), ...extra }
}
function assistant(content: unknown[], extra: Record<string, unknown> = {}): Ev {
  return ev('message/assistant', { content, ...extra })
}
function toolCall(id: string, name = 'shell', input: unknown = { command: 'ls' }): {
  type: 'tool-call'
  toolCallId: string
  toolName: string
  input: unknown
} {
  return { type: 'tool-call', toolCallId: id, toolName: name, input }
}
function result(id: string, output: unknown, extra: Record<string, unknown> = {}): Ev {
  return ev('tool/result', { toolCallId: id, output, ...extra })
}

function render(node: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(node)
}
function streamOf(events: Ev[], extra: { running?: boolean; processDisplay?: 'fold' | 'expand'; focusSeq?: number | null; pendingUser?: string | null; session?: string | null } = {}): string {
  return render(
    createElement(Stream, {
      events,
      pendingUser: extra.pendingUser ?? null,
      running: extra.running ?? false,
      session: extra.session === undefined ? 's-1.jsonl' : extra.session,
      ...(extra.processDisplay === undefined ? {} : { processDisplay: extra.processDisplay }),
      ...(extra.focusSeq === undefined ? {} : { focusSeq: extra.focusSeq }),
    }),
  )
}
function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

describe('用户消息 / 系统注入 / 待发气泡 / 空态', () => {
  it('用户消息：气泡 + dsh 动作行（时间 + 复制）；流没有额外包裹层（#stream 的直接孩子才是消息）', () => {
    const html = streamOf([ev('message/user', { content: '你好呀' })])
    expect(html.startsWith('<div class="msg user" data-seq="1" data-chat-flow-kind="user">')).toBe(true)
    expect(html).toContain('<div class="ububble">你好呀</div>')
    // dsh MessageIconActions：行 data-clock=start，时间在前、28px 图标按钮（复制）在后
    expect(html).toContain('class="dsh-ma-actions" data-clock="start"')
    expect(html).toContain('class="dsh-ma-timeStart"')
    expect(html).toContain('class="dsh-ma-action"')
    expect(html).toContain('aria-label="复制这条消息"')
  })

  it('系统注入的用户消息 → 系统行（不用用户气泡装）', () => {
    const html = streamOf([ev('message/user', { content: '[system 完成门纠正] 还差一步' })])
    expect(html).toContain('class="sysline"')
    expect(html).toContain('系统注入')
    expect(html).not.toContain('class="ububble"')
  })

  it('待发气泡：乐观显示，带 pending 标记', () => {
    const html = streamOf([], { pendingUser: '还没落盘的一句' })
    expect(html).toContain('class="msg user pending"')
    expect(html).toContain('还没落盘的一句')
  })

  it('空态：没选会话给"怎么开始"，选了会话说还没消息', () => {
    expect(streamOf([], { session: null })).toContain('左栏选一个会话')
    expect(streamOf([], { session: 's-1.jsonl' })).toContain('这个会话还没有消息')
  })

  it('在跑但还没有第一帧 ⇒ 一条会消失的"正在生成"状态行（不是赖着不走的 note）', () => {
    const html = streamOf([ev('message/user', { content: '问' })], { running: true })
    expect(html).toContain('msg assistant streaming')
    expect(html).toContain('正在生成')
    expect(streamOf([ev('message/user', { content: '问' })], { running: false })).not.toContain('正在生成')
  })
})

describe('助手正文与思维链', () => {
  it('思维链块：dsh ReasoningRow 结构（图标 +「思考」+ 分隔点 + 首行摘要），默认收起且正文不挂载', () => {
    const reasoning = '开头先想一下\n第二行正文\n\n第二段'
    const html = streamOf([
      ev('message/user', { content: '问' }),
      assistant([{ type: 'reasoning', text: reasoning }, { type: 'text', text: '答案' }]),
    ])
    // 外层：dsh 的 .root[data-variant=think][data-state=ok][data-preview]
    expect(html).toContain('class="dsh-think-root"')
    expect(html).toContain('data-variant="think"')
    expect(html).toContain('data-state="ok"')
    expect(html).toContain('data-preview="true"')
    // 标题 = dsh locale 的「思考」（不是旧页的「思考了一会儿」）
    expect(html).toContain('dsh-dr-title')
    expect(html).toContain('>思考<')
    expect(html).not.toContain('思考了一会儿')
    // 收起态摘要 = firstLine（dsh 非流式口径）；流式才取「最近完成段落」
    expect(html).toContain('class="dsh-think-summary"')
    expect(html).toContain('>开头先想一下<')
    expect(html).not.toContain('第二段')
    // 收起时正文根本不进 DOM（dsh `{open && children}`），不是 hidden
    expect(html).not.toContain('thinkraw')
    expect(html).toContain('答案')
  })

  it('先想后答：思维链块在正文前面（历史日志里 reasoning 追加在末尾也要摆正）', () => {
    const html = streamOf([
      ev('message/user', { content: '问' }),
      assistant([{ type: 'text', text: '正文在这里' }, { type: 'reasoning', text: '理由' }]),
    ])
    expect(html.indexOf('class="dsh-think-root"')).toBeGreaterThan(-1)
    expect(html.indexOf('class="dsh-think-root"')).toBeLessThan(html.indexOf('class="md"'))
  })

  it('空正文不留空气泡（只画思维链）', () => {
    const html = streamOf([
      ev('message/user', { content: '问' }),
      assistant([{ type: 'reasoning', text: '只想不说' }, { type: 'text', text: '   ' }]),
    ])
    expect(html).not.toContain('class="md"')
    expect(html).toContain('class="dsh-think-root"')
  })

  it('正文走 core 的 Markdown 子集（粗体等）', () => {
    const html = streamOf([
      ev('message/user', { content: '问' }),
      assistant([{ type: 'text', text: '这是**粗体**正文' }]),
    ])
    expect(html).toContain('<strong>粗体</strong>')
  })
})

describe('工具卡（dsh ToolRow：24px 单行 + IN/OUT ioCard）', () => {
  it('成功卡：标题/摘要拆自工具的 present.title、状态「已完成」、输入/输出两段、默认收起', () => {
    const html = streamOf([
      ev('message/user', { content: '跑' }),
      assistant([toolCall('a', 'shell', { command: 'ls -la' })]),
      result('a', '文件列表', { present: { title: '运行命令：ls -la', kind: 'shell' } }),
    ])
    expect(html).toContain('class="dsh-tool-root"')
    expect(html).toContain('data-state="ok"')
    expect(html).toContain('data-tool="shell"')
    expect(html).toContain('data-variant="shell"')
    expect(html).toContain('class="dsh-shimmer-text dsh-dr-title dsh-tool-title">运行命令<')
    expect(html).toContain('class="dsh-tool-summary">ls -la<')
    expect(html).toContain('class="dsh-tool-visuallyHidden">已完成<')
    // 收起：行在（24px 单行）、正文不挂载
    expect(html).toContain('class="dsh-dr-row dsh-tool-row"')
    expect(html).not.toContain('class="dsh-tool-bodyWrap"')
    expect(html).not.toContain('dsh-tool-ioCard')
  })

  it('没有 present 时标题退回参数猜（core 的 toolSummary：命令给 $ 前缀），摘要留空不重复', () => {
    const html = streamOf([
      ev('message/user', { content: '跑' }),
      assistant([toolCall('a', 'shell', { command: 'ls -la' })]),
      result('a', 'ok'),
    ])
    expect(html).toContain('class="dsh-shimmer-text dsh-dr-title dsh-tool-title">$ ls -la<')
    expect(html).toContain('class="dsh-tool-summary"><')
  })

  it('运行中的卡：状态「运行中」（不是假装成功）', () => {
    const html = streamOf([
      ev('message/user', { content: '跑' }),
      assistant([toolCall('a')]),
    ])
    expect(html).toContain('data-state="running"')
    expect(html).toContain('class="dsh-tool-visuallyHidden">运行中<')
  })

  it('★ 失败的卡默认展开（错误就该吵），成功卡仍收起', () => {
    const html = streamOf([
      ev('message/user', { content: '跑两个' }),
      assistant([toolCall('ok1'), toolCall('bad1')]),
      result('ok1', '成功输出'),
      result('bad1', { error: '炸了' }),
    ])
    expect(html).toContain('data-state="err"')
    expect(html).toContain('class="dsh-tool-summary dsh-tool-errorSummary"')
    expect(html).toContain('class="dsh-tool-visuallyHidden">失败<')
    expect(count(html, 'dsh-tool-bodyWrap"')).toBe(1) // 只有失败那张是展开的
    expect(html).toContain('class="dsh-tool-ioLabel">输入<')
    expect(html).toContain('class="dsh-tool-ioLabel">输出<')
  })

  it('exitSemantics 走 dsh ExitCodeBadge（圆点 + 标签），非失败语义 ≠ 失败', () => {
    const html = streamOf([
      ev('message/user', { content: '搜' }),
      assistant([toolCall('a', 'search', { query: 'x' })]),
      result('a', '没有匹配', { exitSemantics: { code: 1, label: '无匹配' } }),
    ])
    expect(html).toContain('class="dsh-exit-badge dsh-tool-summarySuffix"')
    expect(html).toContain('class="dsh-exit-dot"')
    expect(html).toContain('无匹配')
    expect(html).toContain('data-state="ok"')
  })

  it('diff 输出：每行按 core 的 diffLineRole 带 data-role（add/del/hunk）', () => {
    const diff = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new'
    const html = render(createElement(ToolOutput, { text: diff }))
    expect(html).toContain('class="dbody"')
    expect(html).toContain('data-role="hunk"')
    expect(html).toContain('data-role="add"')
    expect(html).toContain('data-role="del"')
    expect(html).toContain('data-role="meta"')
  })

  it('ANSI 输出：一行一个 trow，颜色来自 core 的语义 token（不另造上色表）', () => {
    const html = render(createElement(ToolOutput, { text: '\u001b[31m红字\u001b[0m\n第二行' }))
    expect(html).toContain('class="tout tscreen"')
    expect(count(html, 'class="trow"')).toBe(2)
    expect(html).toContain('color:var(--daluo-alias-state-error-primary)')
    expect(html).toContain('红字')
  })

  it('超长结果截断（6000 字）而不是把页面塞爆', () => {
    const long = 'x'.repeat(7000)
    const html = render(createElement(ToolOutput, { text: long }))
    expect(html).toContain('…')
    expect(html.length).toBeLessThan(12000)
  })
})

describe('回合折叠 / 回合用时行（dsh turn-process）', () => {
  function twoTurns(): Ev[] {
    return [
      ev('message/user', { content: '第一轮' }),
      assistant([toolCall('t1'), toolCall('t2')]),
      result('t1', '输出一'),
      result('t2', '输出二'),
      ev('message/user', { content: '第二轮' }),
      assistant([{ type: 'text', text: '第二轮的答案' }]),
    ]
  }

  it('★ 过去的回合：dsh 的「已完成，用时 …」行出现，工具卡 hidden（正文按 dsh 不挂载）', () => {
    const html = streamOf(twoTurns())
    expect(html).toContain('class="dsh-tp-root"')
    expect(html).toContain('class="dsh-tp-label"')
    expect(html).toContain('已完成，用时 ')
    // durationNumber：数字走等宽 tabular（dsh `.durationNumber`）
    expect(html).toContain('class="dsh-tp-durationNumber"')
    expect(html).toContain('秒')
    expect(count(html, 'class="dsh-tool-root"')).toBe(2)
    // 折叠回合里工具卡是 hidden 的收起行；dsh 的 DisclosureRow 正文只在展开态挂载 ⇒ 正文不在 DOM
    expect(html).not.toContain('输出一')
    expect(html).not.toContain('输出二')
    // 收起态卡片带 hidden（答复正文不受影响）
    expect(html).toContain('data-state="ok" hidden=""')
  })

  it('★ 展开后与折叠前是同一份内容（节点数一致、每个工具卡都在）', () => {
    const model = buildStreamModel(twoTurns())
    const turn = model.turns[0]
    if (turn === undefined) throw new Error('missing turn')
    const folded = render(createElement(TurnView, { turn, folded: true }))
    const opened = render(createElement(TurnView, { turn, folded: true, initialOpen: true }))
    expect(count(opened, 'data-seq=')).toBe(count(folded, 'data-seq='))
    expect(count(opened, 'class="dsh-tool-root"')).toBe(count(folded, 'class="dsh-tool-root"'))
    // dsh DisclosureRow 的正文只在展开态挂载 ⇒ 折叠/展开两态都不含工具正文（内容在事件日志里，不在 DOM）
    expect(opened).not.toContain('输出一')
    expect(folded).not.toContain('输出一')
    // 折叠态卡片带 hidden，展开后不带；用时行用 data-open 标记展开态（dsh 同款）
    expect(folded).toContain('data-state="ok" hidden=""')
    expect(opened).not.toContain('data-state="ok" hidden=""')
    expect(opened).toContain('data-open="true"')
    expect(folded).not.toContain('data-open="true"')
  })

  it('★ 最后一个回合（还没被下一条 user 封口）：不画用时行，过程摊开', () => {
    const html = streamOf([
      ev('message/user', { content: '问' }),
      assistant([toolCall('a'), toolCall('b')]),
      result('a', '一'),
      result('b', '二'),
    ])
    expect(html).not.toContain('class="dsh-tp-root"')
    expect(count(html, 'class="dsh-tool-root"')).toBe(2)
    expect(html).not.toContain('data-state="ok" hidden=""')
  })

  it('★ 运行中：只有过去回合收起（用时行在、卡片 hidden），当前回合过程摊开', () => {
    const events = [
      ...twoTurns(),
      ev('message/user', { content: '第三轮' }),
      assistant([toolCall('u1'), toolCall('u2')]),
      result('u1', '三'),
      result('u2', '四'),
    ]
    const html = streamOf(events, { running: true })
    // 两个已封口回合各有一行（dsh：closed 回合都有 turn-process 行，含无可折内容的 disabled 行）
    expect(count(html, 'class="dsh-tp-root"')).toBe(2)
    expect(count(html, 'class="dsh-tool-root"')).toBe(4)
  })

  it('有失败的回合：行文案是「处理失败」，过程不收起（错误不该被折叠吞掉）', () => {
    const events = [
      ev('message/user', { content: '第一轮' }),
      assistant([toolCall('t1'), toolCall('t2')]),
      result('t1', 'ok'),
      result('t2', { error: '炸' }),
      ev('message/user', { content: '第二轮' }),
      assistant([{ type: 'text', text: '回答' }]),
    ]
    const html = streamOf(events)
    expect(html).toContain('class="dsh-tp-root"')
    expect(html).toContain('处理失败')
    expect(html).not.toContain('已完成，用时 ')
    expect(html).not.toContain('data-state="ok" hidden=""')
  })

  it('偏好 expand ⇒ 过程都摊开（行仍在，只是 data-open）', () => {
    const html = streamOf(twoTurns(), { processDisplay: 'expand' })
    expect(html).toContain('class="dsh-tp-root"')
    expect(html).toContain('data-open="true"')
    expect(html).not.toContain('data-state="ok" hidden=""')
  })

  it('刚跳中的回合展开；跳到别处照旧收起', () => {
    const events = twoTurns()
    const firstTurnSeq = buildStreamModel(events).turns[0]?.user?.event.seq
    if (firstTurnSeq === undefined) throw new Error('missing user seq')
    const jumped = streamOf(events, { focusSeq: firstTurnSeq })
    expect(jumped).toContain('data-open="true"')
    expect(jumped).not.toContain('data-state="ok" hidden=""')
    const elsewhere = streamOf(events, { focusSeq: 999_999 })
    expect(elsewhere).toContain('data-state="ok" hidden=""')
  })

  it('回合尾动作行：turn-tail + data-clock=end，只有复制动作与收尾时间', () => {
    const html = streamOf([ev('message/user', { content: '问' }), assistant([{ type: 'text', text: '答' }])])
    expect(html).toContain('data-chat-flow-kind="turn-tail"')
    expect(html).toContain('class="dsh-tt-root" data-actions-reveal="always"')
    expect(html).toContain('data-clock="end"')
    expect(html).toContain('class="dsh-ma-timeEnd"')
    expect(html).toContain('aria-label="复制这条消息"')
  })
})

describe('斜杠命令 / 过程行', () => {
  it('command/run 与 command/done 按 commandId 接成一行；配不到的 done 如实标出来', () => {
    const html = streamOf([
      ev('message/user', { content: '命令' }),
      ev('command/run', { commandId: 'c1', name: 'compact', args: '--now', source: 'user' }),
      ev('command/done', { commandId: 'c1', outcome: { kind: 'ok', message: '已压缩' } }),
      ev('command/done', { commandId: 'ghost', outcome: { kind: 'error' } }),
    ])
    expect(html).toContain('class="sysline"')
    expect(html).toContain('斜杠命令')
    expect(html).toContain('/compact --now → 已压缩')
    expect(html).toContain('未配到命令行')
    expect(html).toContain('执行失败')
  })

  it('元数据事件画成一行 meta（目标变化）', () => {
    const html = streamOf([ev('goal/set', { objective: '把流做对', status: 'active' })])
    expect(html).toContain('class="meta"')
    expect(html).toContain('目标：把流做对（active）')
  })
})

describe('chrome：回合导航条 / 回到底部 / 任务 dock / 统计行', () => {
  it('导航条：一格一轮真实用户消息，aria-current 标当前；系统注入不占格', () => {
    const events = [
      ev('message/user', { content: '第一句' }),
      assistant([{ type: 'text', text: '第一答' }]),
      ev('message/user', { content: '[system 纠正]' }),
      ev('message/user', { content: '第二句' }),
    ]
    const html = render(createElement(TurnRail, { events }))
    expect(count(html, 'class="railmark"')).toBe(2)
    expect(html).toContain('aria-current="true"')
    expect(html).toContain('aria-current="false"')
    expect(html).toContain('第一句 — 第一答')
    expect(html).toContain('跳到第 1 轮')
    expect(html).toContain('跳到第 2 轮')
  })

  it('导航条：没有真实回合时整条隐藏', () => {
    const html = render(createElement(TurnRail, { events: [] }))
    expect(html).toContain('class="rail"')
    expect(html).toContain('hidden=""')
    expect(html).not.toContain('class="railmark"')
  })

  it('回到底部：初始隐藏，文案有指路（显隐由滚动事件决定，静态渲染只验这两点）', () => {
    const html = render(createElement(JumpToBottom))
    expect(html).toContain('class="tobottom"')
    expect(html).toContain('hidden=""')
    expect(html).toContain('回到最新')
  })

  it('任务 dock：空清单不画；有清单给进度与条目标记（默认收起）', () => {
    expect(render(createElement(TodoDock, { events: [] }))).toBe('')
    const events = [
      ev('todo/update', {
        todos: [
          { id: '1', content: '写判据', status: 'completed' },
          { id: '2', content: '跑绿灯', status: 'in_progress' },
          { id: '3', content: '交给 Lead', status: 'pending' },
        ],
      }),
    ]
    const html = render(createElement(TodoDock, { events }))
    expect(html).toContain('class="tododock"')
    expect(html).toContain('class="tdprogress"')
    expect(html).toContain('1 已完成')
    expect(html).toContain('1 进行中')
    expect(html).toContain('1 待处理')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('class="tdlist"') // 默认收起
  })

  it('任务 dock 展开：条目按 data-status 分档', () => {
    const events = [
      ev('todo/update', {
        todos: [
          { id: '1', content: '写判据', status: 'completed' },
          { id: '2', content: '跑绿灯', status: 'in_progress' },
        ],
      }),
    ]
    const html = render(createElement(TodoDock, { events, defaultOpen: true }))
    expect(html).toContain('class="tdlist"')
    expect(html).toContain('data-status="completed"')
    expect(html).toContain('data-status="in_progress"')
    expect(html).toContain('aria-expanded="true"')
  })

  it('统计 dock：dsh StatsPills 的 anchor > pill > label；空会话整行隐藏', () => {
    const html = render(
      createElement(SessionStats, {
        events: [
          ev('message/user', { content: '问' }),
          ev('message/assistant', {
            content: [{ type: 'text', text: '答' }],
            usage: { promptTokens: 1200, completionTokens: 300 },
          }),
          result('ghost', '一步'),
        ],
      }),
    )
    expect(html).toContain('class="dsh-stat-dock"')
    expect(html).toContain('class="dsh-stat-anchor"')
    expect(html).toContain('class="dsh-stat-pill"')
    expect(html).toContain('class="dsh-stat-label"')
    expect(html).toContain('1 轮')
    expect(html).toContain('1 步')
    expect(html).toContain('tok')
    const empty = render(createElement(SessionStats, { events: [] }))
    expect(empty).toContain('hidden=""')
  })
})
