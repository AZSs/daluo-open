/**
 * 直播呈现判据（`renderToStaticMarkup`，不装 jsdom——判据是"画出来的结构/文字对得上"）。
 *
 * 两处接缝：
 *   ① `LiveStream` 气泡结构（`.msg.assistant.streaming` + `.statusline` 秒表 + 思维链块 + `.md`）；
 *      effect 不跑，状态用 `initialState` 直接喂（与浏览器里由 controller 推导出的同一份 `LiveState`）。
 *   ② 工具卡的 `.tcmdlive` 实时区：状态经 `live/registry.ts` 发布（浏览器里由 LiveStream 发布）。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { formatLiveClock, LiveStream } from '../../src/live/LiveStream.tsx'
import { publishLive, resetLive } from '../../src/live/registry.ts'
import { applyLiveFrame, emptyLiveState, markHandoff, type LiveState } from '../../src/live/state.ts'
import { ToolCard } from '../../src/stream/blocks.tsx'
import type { ToolCallBlock, ToolResultData } from '../../src/stream/stream-model.ts'

function render(node: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(node)
}

function bubble(state: LiveState): string {
  return render(createElement(LiveStream, { session: state.session ?? 's-1.jsonl', running: true, initialState: state }))
}

/** 一段"已经流了一半"的直播状态（正文 + 思维链 + 一条在跑的命令）。 */
function streamingState(): LiveState {
  let state = emptyLiveState('s-1.jsonl')
  state = applyLiveFrame(state, { kind: 'reasoning', text: '先看清楚再动手\n再核对一遍' })
  state = applyLiveFrame(state, { kind: 'delta', text: '我在读文件' })
  state = applyLiveFrame(state, { kind: 'command', frame: { phase: 'start', toolCallId: 't1', command: 'npm test', cwd: null, stream: null, text: '', tail: '', exitCode: null, stopped: null, note: null } })
  state = applyLiveFrame(state, { kind: 'command', frame: { phase: 'output', toolCallId: 't1', command: '', cwd: null, stream: 'stdout', text: 'PASS 一', tail: '', exitCode: null, stopped: null, note: null } })
  return state
}

beforeEach(() => {
  resetLive()
})

describe('LiveStream 气泡（/live 呈现侧）', () => {
  it('没在跑 / 没会话 ⇒ 什么都不画（占位不能再赖着）', () => {
    expect(render(createElement(LiveStream, { session: 's-1.jsonl', running: false }))).toBe('')
    expect(render(createElement(LiveStream, { session: null, running: true }))).toBe('')
  })

  it('在跑但还没有第一帧 ⇒「正在生成」状态行 + 秒表（会消失的那种线索）', () => {
    const html = render(createElement(LiveStream, { session: 's-1.jsonl', running: true }))
    expect(html).toContain('class="msg assistant streaming"')
    expect(html).toContain('正在生成')
    expect(html).toContain('class="statusclock"')
    expect(html).toContain('0s')
  })

  it('正文增量 ⇒ `.md` 纯文本（流式期间不做 Markdown 重解析），状态行还在', () => {
    const html = bubble(streamingState())
    expect(html).toContain('<div class="md">我在读文件</div>')
    expect(html).toContain('正在生成')
  })

  it('思维链 ⇒ dsh ReasoningRow：收起、标题「思考」、收尾后摘要取首行且不再扫光', () => {
    // 已有正文 ⇒ `answered`，不再是流式：data-state=ok、没有扫光装饰副本
    const html = bubble(streamingState())
    expect(html).toContain('class="dsh-think-root"')
    expect(html).toContain('data-state="ok"')
    expect(html).toContain('>思考<')
    expect(html).toContain('class="dsh-think-summary"')
    // 收尾态摘要 = firstLine（不是尾部截断）
    expect(html).toContain('>先看清楚再动手<')
    expect(html).not.toContain('class="dsh-shimmer-decoration"')
    // 收起态正文不挂载
    expect(html).not.toContain('thinkraw')
  })

  it('只有思维链、还没有正文 ⇒ 只有「思考」+扫光；没有完成段落时不给摘要（dsh 口径）', () => {
    const state = applyLiveFrame(emptyLiveState('s-1.jsonl'), { kind: 'reasoning', text: '在想' })
    const html = bubble(state)
    expect(html).toContain('data-state="running"')
    expect(html).toContain('>思考<')
    // dsh 用 CSS 的 [data-preview] 隐藏分隔点/摘要（DOM 在、视觉不在），不是不挂载
    expect(html).not.toContain('data-preview="true"')
    expect(html).not.toContain('class="md"')
  })

  it('交棒后（最终消息已到）⇒ 气泡不画，避免和正式消息重复', () => {
    expect(bubble(markHandoff(streamingState()))).toBe('')
  })

  it('done 的丢帧数如实说（最终文本以消息为准）', () => {
    let state = streamingState()
    state = applyLiveFrame(state, { kind: 'done', dropped: 4 })
    const html = bubble(state)
    expect(html).toContain('流式有丢帧（4）')
    expect(html).toContain('最终文本以消息为准')
  })

  it('秒表文案：0s / 12s / 1m05s', () => {
    expect(formatLiveClock(0)).toBe('0s')
    expect(formatLiveClock(12)).toBe('12s')
    expect(formatLiveClock(65)).toBe('1m5s')
  })
})

function card(result: ToolCallBlock['result'] = null): ToolCallBlock {
  return { kind: 'tool', toolCallId: 't1', toolName: 'shell', input: { command: 'npm test' }, result }
}

describe('工具卡上的 `.tcmdlive` 实时区（命令帧落到卡）', () => {
  it('没有直播状态 ⇒ 卡上没有实时区（既有渲染逐字不变）', () => {
    const html = render(createElement(ToolCard, { block: card() }))
    expect(html).not.toContain('tcmdlive')
    expect(html).not.toContain('tool-stop')
  })

  it('在跑的命令 ⇒ 实时区 + 「停止这条」按钮；实时区在折叠体之外（不展开也看得见）', () => {
    publishLive(streamingState())
    const html = render(createElement(ToolCard, { block: card() }))
    expect(html).toContain('<pre class="tcmdlive">')
    expect(html).toContain('PASS 一')
    expect(html).toContain('class="tool-stop"')
    expect(html).toContain('停止这条')
    // 实时区在 DisclosureRow 之外（折叠体不挂载正文时也在 DOM 里）：折叠也看得见
    expect(html.indexOf('class="tcmdlive"')).toBeGreaterThan(html.indexOf('class="dsh-dr-header"'))
    expect(html).not.toContain('class="dsh-tool-bodyWrap"')
  })

  it('命令收场 ⇒ 撤掉停止按钮，收场那行接在尾巴后面', () => {
    let state = streamingState()
    state = applyLiveFrame(state, { kind: 'command', frame: { phase: 'stop', toolCallId: 't1', command: '', cwd: null, stream: null, text: '', tail: '', exitCode: 1, stopped: '用户', note: null } })
    publishLive(state)
    const html = render(createElement(ToolCard, { block: card() }))
    expect(html).toContain('tcmdlive')
    expect(html).toContain('· 已停（你单独停的这一条）')
    expect(html).not.toContain('tool-stop')
  })

  it('结果已到 ⇒ 实时区收起（结果才是权威那份）', () => {
    publishLive(streamingState())
    const result: ToolResultData = { seq: 2, ts: new Date(0).toISOString(), output: 'PASS 一', failed: false, text: 'PASS 一' }
    const html = render(createElement(ToolCard, { block: card(result) }))
    expect(html).not.toContain('tcmdlive')
    expect(html).not.toContain('tool-stop')
  })
})
